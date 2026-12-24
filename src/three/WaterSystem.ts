// 积水场 + 河道水面：
// - 积水是一张 56×56 的动态网格，顶点高度=地形+水深，颜色/透明度按水深分级；
// - 波纹完全在 shader 中计算，不产生每帧 CPU 顶点动画之外的对象分配。
import * as THREE from 'three';
import { GRID, WORLD, RIVER_Z, RIVER_HALF } from '../sim/layout';
import type { Frame } from '../sim/Simulation';

// 水深超过该值才显示积水色（与指标统计阈值 0.05 不同：视觉上让薄层退水更干净）
const VISIBLE_DEPTH = 0.08;

// 水深分级色带（浅 → 深）；深色端刻意保留明度，避免整片城区被染成近黑色
const STOPS: [number, THREE.Color][] = [
  [0.08, new THREE.Color(0xc4f1ff)],
  [0.22, new THREE.Color(0x4cc6ff)],
  [0.5, new THREE.Color(0x2b86d8)],
  [0.9, new THREE.Color(0x155a9e)]
];

function depthColor(d: number, out: THREE.Color): THREE.Color {
  if (d <= STOPS[0][0]) return out.copy(STOPS[0][1]);
  for (let i = 0; i < STOPS.length - 1; i++) {
    const [d0, c0] = STOPS[i];
    const [d1, c1] = STOPS[i + 1];
    if (d <= d1) {
      const t = (d - d0) / (d1 - d0);
      return out.copy(c0).lerp(c1, t);
    }
  }
  return out.copy(STOPS[STOPS.length - 1][1]);
}

const FLOOD_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  uniform float uTime;
  varying vec3 vColor;
  varying float vAlpha;
  varying vec3 vWorld;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec3 p = position;
    float ripple = sin(p.x * 2.3 + uTime * 2.0) * sin(p.z * 2.1 - uTime * 1.6);
    p.y += ripple * 0.018 * aAlpha;
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FLOOD_FRAG = /* glsl */ `
  precision highp float;
  uniform float uTime;
  varying vec3 vColor;
  varying float vAlpha;
  varying vec3 vWorld;
  void main() {
    if (vAlpha < 0.01) discard;
    float r = 0.5 + 0.5 * sin(vWorld.x * 3.4 + uTime * 2.4) * sin(vWorld.z * 3.0 - uTime * 1.9);
    vec3 c = vColor * (0.9 + 0.18 * r);
    float a = vAlpha * (0.82 + 0.18 * r);
    gl_FragColor = vec4(c, a);
  }
`;

const RIVER_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uLevel;
  varying vec3 vWorld;
  varying float vWave;
  void main() {
    vec3 p = position;
    float w1 = sin(p.x * 1.1 - uTime * 1.1);
    float w2 = sin(p.x * 2.2 + p.z * 1.6 - uTime * 1.7);
    vWave = w1 * 0.6 + w2 * 0.4;
    p.y = uLevel + vWave * 0.03;
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const RIVER_FRAG = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uRain;
  varying vec3 vWorld;
  varying float vWave;
  void main() {
    vec3 shallow = vec3(0.22, 0.60, 0.78);
    vec3 deep = vec3(0.07, 0.30, 0.50);
    // 低频、柔和的顺流条纹，避免高频率嵌套 sin 形成刺眼的折线/W 形亮纹
    float flow = sin(vWorld.x * 0.85 - uTime * 1.05 + sin(vWorld.z * 1.25 + uTime * 0.55) * 0.55);
    float streak = smoothstep(0.965, 1.0, flow) * 0.05;
    vec3 c = mix(deep, shallow, 0.42 + vWave * 0.14) + streak;
    // 降雨时河面更碎、更亮（幅度收窄）
    c += uRain * 0.03 * sin(vWorld.x * 6.0 + uTime * 4.0) * sin(vWorld.z * 5.0 - uTime * 3.4);
    gl_FragColor = vec4(c, 0.9);
  }
`;

export class WaterSystem {
  readonly group = new THREE.Group();
  private floodMat: THREE.ShaderMaterial;
  private colorAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  private riverMat: THREE.ShaderMaterial;
  private tmpColor = new THREE.Color();

  constructor() {
    // ---- 积水网格（GRID×GRID 顶点，与模拟网格一一对应）----
    const geo = new THREE.PlaneGeometry(WORLD, WORLD, GRID - 1, GRID - 1);
    geo.rotateX(-Math.PI / 2);
    const vcount = geo.attributes.position.count;
    const colors = new Float32Array(vcount * 3);
    const alphas = new Float32Array(vcount);
    this.colorAttr = new THREE.BufferAttribute(colors, 3);
    this.alphaAttr = new THREE.BufferAttribute(alphas, 1);
    geo.setAttribute('aColor', this.colorAttr);
    geo.setAttribute('aAlpha', this.alphaAttr);
    this.floodMat = new THREE.ShaderMaterial({
      vertexShader: FLOOD_VERT,
      fragmentShader: FLOOD_FRAG,
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const flood = new THREE.Mesh(geo, this.floodMat);
    flood.renderOrder = 3;
    flood.frustumCulled = false;
    this.group.add(flood);

    // ---- 河道水面 ----
    const riverGeo = new THREE.PlaneGeometry(WORLD, RIVER_HALF * 2, 72, 6);
    riverGeo.rotateX(-Math.PI / 2);
    this.riverMat = new THREE.ShaderMaterial({
      vertexShader: RIVER_VERT,
      fragmentShader: RIVER_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uLevel: { value: 0.32 },
        uRain: { value: 0 }
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const river = new THREE.Mesh(riverGeo, this.riverMat);
    river.position.set(0, 0, RIVER_Z);
    river.renderOrder = 2;
    river.frustumCulled = false;
    this.group.add(river);
  }

  /** 用某一帧的水深更新积水网格；terrain/isRiver 由 Simulation 提供 */
  update(frame: Frame, terrain: Float32Array, isRiver: Uint8Array, time: number, rain01: number): void {
    const pos = (this.group.children[0] as THREE.Mesh).geometry.attributes.position as THREE.BufferAttribute;
    const depths = frame.depths;
    for (let k = 0; k < depths.length; k++) {
      const d = depths[k];
      pos.setY(k, terrain[k] + Math.max(0, d) + 0.035);
      if (isRiver[k] || d <= VISIBLE_DEPTH) {
        this.alphaAttr.setX(k, 0);
      } else {
        depthColor(d, this.tmpColor);
        this.colorAttr.setXYZ(k, this.tmpColor.r, this.tmpColor.g, this.tmpColor.b);
        // 10–25cm 的城市道路积水也要清晰可读：线性偏早的透明度曲线，
        // 深水（>0.6m）接近不透明，让路网积水与低洼深坑形成两级视觉层次。
        const t = Math.min(1, Math.max(0, (d - 0.06) / 0.6));
        const a = Math.min(0.8, 0.15 + Math.pow(t, 0.85) * 0.65);
        this.alphaAttr.setX(k, a);
      }
    }
    pos.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.floodMat.uniforms.uTime.value = time;

    this.riverMat.uniforms.uTime.value = time;
    this.riverMat.uniforms.uLevel.value = frame.riverLevel;
    this.riverMat.uniforms.uRain.value = rain01;
  }
}
