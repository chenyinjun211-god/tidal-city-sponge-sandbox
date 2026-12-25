// GPU 雨幕与落地涟漪：3800 个池化雨滴 + 280 个实例化地面涟漪。
// CPU 每帧只更新时间 uniform；下落、风偏移、循环回收和涟漪生命周期均在 shader 中计算。
// 雨量通过 drawRange/实例数与透明度控制，零逐帧对象分配，运动速度不依赖帧率。
import * as THREE from 'three';
import { LOW_SPOTS } from '../sim/layout';

const RAIN_COUNT = 3800;
const SPLASH_COUNT = 280;
const RAIN_SPAN = 44.0;
const RAIN_TOP = 43.0;
const RAIN_WRAP = 92.0;

const RAIN_VERT = /* glsl */ `
  attribute float aSpeed;
  attribute float aPhase;
  uniform float uTime;
  uniform float uSize;
  varying float vAlpha;
  varying float vShade;
  varying vec2 vDown;

  const float RAIN_SPAN = 44.0;
  const float RAIN_TOP = 43.0;
  const float RAIN_WRAP = 92.0;

  // 风只作为视觉层：低速阵风，垂直下落速度始终占主导。
  vec2 windAt(float t) {
    float gust = 0.55 * sin(t * 0.31) + 0.30 * sin(t * 0.113 + 1.7);
    return vec2(1.25 + gust, 0.28 + 0.22 * sin(t * 0.17 + 0.6));
  }

  void main() {
    // 关键方向：cycle 必须随 uTime 增大，p.y = TOP - cycle 才是自上而下。
    // 若写成 phase * span - uTime * speed，时间增大时 cycle 减小，雨滴会整体上飘。
    float cycle = mod(aPhase * RAIN_SPAN + uTime * aSpeed, RAIN_SPAN);
    float fallTime = cycle / aSpeed;
    vec2 wind = windAt(uTime);

    vec3 p = position;
    p.y = RAIN_TOP - cycle;
    p.x = mod(position.x + wind.x * fallTime + RAIN_WRAP * 0.5, RAIN_WRAP) - RAIN_WRAP * 0.5;
    p.z = mod(position.z + wind.y * fallTime + RAIN_WRAP * 0.5, RAIN_WRAP) - RAIN_WRAP * 0.5;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    float depth = max(1.0, -mv.z);
    float speedN = clamp((aSpeed - 17.0) / 11.0, 0.0, 1.0);
    float layer = fract(aPhase * 11.7);
    float sizeMul = mix(0.72, 1.32, layer) * mix(0.90, 1.12, speedN);
    gl_PointSize = clamp(uSize * sizeMul * (112.0 / depth), 2.0, 42.0);

    // 顶部淡入隐藏循环重生，底部淡出避免在地面/屋面上硬切。
    float topFade = smoothstep(0.0, 2.4, cycle);
    float bottomFade = smoothstep(0.0, 4.6, p.y);
    float distanceFade = 1.0 - smoothstep(120.0, 190.0, depth) * 0.55;
    vAlpha = topFade * bottomFade * distanceFade;
    vShade = 0.82 + 0.18 * speedN;

    // 用相隔很短时间的两个投影点求屏幕空间运动方向，使雨丝始终沿速度方向倾斜。
    vec3 velocity = vec3(wind.x, -aSpeed, wind.y);
    vec4 mvNext = mv + modelViewMatrix * vec4(velocity * 0.045, 0.0);
    vec4 clipHead = projectionMatrix * mv;
    vec4 clipNext = projectionMatrix * mvNext;
    vec2 ndcDelta = clipNext.xy / clipNext.w - clipHead.xy / clipHead.w;
    vDown = normalize(vec2(ndcDelta.x, -ndcDelta.y) + vec2(0.00001, 0.0));
  }
`;

const RAIN_FRAG = /* glsl */ `
  precision highp float;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vShade;
  varying vec2 vDown;

  void main() {
    vec2 q = gl_PointCoord - 0.5;
    vec2 down = normalize(vDown);
    vec2 side = vec2(-down.y, down.x);

    // 沿速度方向拉长，垂直方向做软边和轻微辉光，形成运动模糊雨丝。
    float along = dot(q, down);
    float across = dot(q, side);
    float tailFade = smoothstep(-0.50, -0.16, along);
    float headFade = 1.0 - smoothstep(0.26, 0.50, along);
    float envelope = tailFade * headFade;
    float core = 1.0 - smoothstep(0.018, 0.070, abs(across));
    float halo = 1.0 - smoothstep(0.050, 0.230, abs(across));

    float alpha = envelope * (core * 0.82 + halo * 0.18) * uOpacity * vAlpha;
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(vec3(0.76, 0.87, 1.0) * vShade, alpha);
  }
`;

const SPLASH_VERT = /* glsl */ `
  attribute vec3 aOffset;
  attribute float aPhase;
  attribute float aRate;
  attribute float aSize;
  uniform float uTime;
  varying vec2 vUv;
  varying float vLife;

  void main() {
    float age = fract(uTime * aRate + aPhase);
    float grow = mix(0.55, 1.45, age);
    float worldSize = aSize * 0.045 * grow;

    // 平面在 CPU 侧旋转到 XZ，让涟漪作为地面贴花参与深度测试，
    // 避免相机朝向点精灵下半部被近处地面遮挡后只剩半圆弧。
    vec3 p = position * worldSize + aOffset;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);

    vUv = uv;
    vLife = smoothstep(0.0, 0.06, age) * pow(1.0 - age, 1.7);
  }
`;

const SPLASH_FRAG = /* glsl */ `
  precision highp float;
  uniform float uOpacity;
  varying vec2 vUv;
  varying float vLife;

  void main() {
    vec2 q = vUv - 0.5;
    float radius = length(q) * 2.0;

    // 扩散圆环 + 中心微弱水花；全部程序化生成，不增加图片资源。
    float ring = 1.0 - smoothstep(0.045, 0.120, abs(radius - 0.72));
    float droplet = (1.0 - smoothstep(0.04, 0.22, radius)) * 0.14;
    float alpha = (ring * 0.62 + droplet) * vLife * uOpacity;
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(0.78, 0.90, 1.0, alpha);
  }
`;

export class RainSystem {
  readonly points: THREE.Points;
  private readonly mat: THREE.ShaderMaterial;
  private readonly splash: THREE.InstancedMesh;
  private readonly splashMat: THREE.ShaderMaterial;
  private intensity = 0;
  private qualityScale = 1;
  private rainCount = -1;
  private splashCount = -1;

  constructor() {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(RAIN_COUNT * 3);
    const speed = new Float32Array(RAIN_COUNT);
    const phase = new Float32Array(RAIN_COUNT);
    let seed = 987654321;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < RAIN_COUNT; i++) {
      pos[i * 3] = -44 + rnd() * 88;
      pos[i * 3 + 1] = 0; // 实际高度由 shader 用 aPhase 计算
      pos[i * 3 + 2] = -44 + rnd() * 88;
      speed[i] = 17 + rnd() * 11;
      phase[i] = rnd();
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uSize: { value: 16 },
        uOpacity: { value: 0 }
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.NormalBlending
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.points.visible = false;

    const splashGeo = this.createSplashGeometry();
    this.splashMat = new THREE.ShaderMaterial({
      vertexShader: SPLASH_VERT,
      fragmentShader: SPLASH_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 }
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      blending: THREE.NormalBlending
    });
    this.splash = new THREE.InstancedMesh(splashGeo, this.splashMat, SPLASH_COUNT);
    this.splash.frustumCulled = false;
    this.splash.renderOrder = 7;
    this.splash.visible = false;
    this.points.add(this.splash);

    this.applyVisual();
  }

  private createSplashGeometry(): THREE.BufferGeometry {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const offset = new Float32Array(SPLASH_COUNT * 3);
    const phase = new Float32Array(SPLASH_COUNT);
    const rate = new Float32Array(SPLASH_COUNT);
    const size = new Float32Array(SPLASH_COUNT);

    // 独立种子，避免改变原有 3800 个雨滴的确定性序列。
    let seed = 246813579;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // 只在路面和低洼海绵空间布点；建筑内部的点会被深度测试遮挡，但集中布点更省填充率。
    const verticalRoadX = [-40, -30, -20, -10, 0, 20, 30, 40];
    const horizontalRoadZ = [-40, -30, -20, -10, 0, 20, 30, 40];

    for (let i = 0; i < SPLASH_COUNT; i++) {
      let x = 0;
      let y = 0.058;
      let z = 0;

      if (rnd() < 0.72) {
        if (rnd() < 0.5) {
          x = verticalRoadX[Math.floor(rnd() * verticalRoadX.length)] + (rnd() - 0.5) * 1.4;
          z = rnd() < 0.5 ? -38.5 + rnd() * 44.2 : 13.2 + rnd() * 25.3;
          y = 0.058;
        } else {
          z = horizontalRoadZ[Math.floor(rnd() * horizontalRoadZ.length)] + (rnd() - 0.5) * 1.4;
          x = -38.5 + rnd() * 77.0;
          y = 0.059;
        }
      } else {
        const low = LOW_SPOTS[Math.floor(rnd() * LOW_SPOTS.length)];
        const angle = rnd() * Math.PI * 2;
        const radius = Math.sqrt(rnd()) * low.r * 0.72;
        const dx = Math.cos(angle) * radius;
        const dz = Math.sin(angle) * radius;
        // 与 CityBuilder 的低洼圆盘同一近似曲面，再抬高 0.04m 防止深度冲突。
        const sigma = low.r * 0.55;
        const depression = low.depth * Math.exp(-(dx * dx + dz * dz) / (2 * sigma * sigma));
        x = low.x + dx;
        z = low.z + dz;
        y = 0.12 - depression + 0.04;
      }

      offset[i * 3] = x;
      offset[i * 3 + 1] = y;
      offset[i * 3 + 2] = z;
      phase[i] = rnd();
      rate[i] = 0.55 + rnd() * 0.75;
      size[i] = 15 + rnd() * 17;
    }

    geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offset, 3));
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
    geo.setAttribute('aRate', new THREE.InstancedBufferAttribute(rate, 1));
    geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(size, 1));
    return geo;
  }

  /** rainPct 0..100 */
  setIntensity(rainPct: number): void {
    this.intensity = rainPct;
    this.applyVisual();
  }

  setQualityScale(s: number): void {
    this.qualityScale = s;
    this.applyVisual();
  }

  private applyVisual(): void {
    const pct = this.intensity / 100;
    const rainN = Math.min(RAIN_COUNT, Math.floor(RAIN_COUNT * pct * this.qualityScale));
    const splashN = Math.min(SPLASH_COUNT, Math.floor(SPLASH_COUNT * pct * this.qualityScale));
    const visible = this.intensity > 0.5;

    if (this.rainCount !== rainN) {
      this.points.geometry.setDrawRange(0, rainN);
      this.rainCount = rainN;
    }
    if (this.splashCount !== splashN) {
      this.splash.count = splashN;
      this.splashCount = splashN;
    }
    if (this.points.visible !== visible) this.points.visible = visible;
    if (this.splash.visible !== visible) this.splash.visible = visible;

    const rainOpacity = 0.15 + 0.27 * pct;
    const splashOpacity = 0.20 + 0.50 * pct;
    if (Math.abs(this.mat.uniforms.uOpacity.value - rainOpacity) > 0.0001) {
      this.mat.uniforms.uOpacity.value = rainOpacity;
    }
    if (Math.abs(this.splashMat.uniforms.uOpacity.value - splashOpacity) > 0.0001) {
      this.splashMat.uniforms.uOpacity.value = splashOpacity;
    }
  }

  update(time: number): void {
    this.mat.uniforms.uTime.value = time;
    this.splashMat.uniforms.uTime.value = time;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.mat.dispose();
    this.splash.geometry.dispose();
    this.splashMat.dispose();
    this.splash.dispose();
  }
}
