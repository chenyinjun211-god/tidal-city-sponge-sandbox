// GPU 雨幕：3800 个池化粒子，下落完全在 vertex shader 中计算。
// CPU 每帧只更新一个 uTime；雨量通过 drawRange 与透明度控制，零对象分配。
import * as THREE from 'three';
import { makeRainTexture } from './textures';

const RAIN_COUNT = 3800;

const VERT = /* glsl */ `
  attribute float aSpeed;
  attribute float aPhase;
  uniform float uTime;
  uniform float uSize;
  varying float vFade;
  void main() {
    vec3 p = position;
    float span = 46.0;
    float fall = mod(aPhase * span - uTime * aSpeed, span);
    p.y = 44.0 - fall;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = min(uSize * (110.0 / max(1.0, -mv.z)), 40.0);
    vFade = smoothstep(0.0, 5.0, p.y);
  }
`;

const FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uMap;
  uniform float uOpacity;
  varying float vFade;
  void main() {
    vec4 tex = texture2D(uMap, gl_PointCoord);
    float a = tex.a * uOpacity * vFade;
    if (a < 0.01) discard;
    gl_FragColor = vec4(0.78, 0.88, 1.0, a);
  }
`;

export class RainSystem {
  readonly points: THREE.Points;
  private mat: THREE.ShaderMaterial;
  private intensity = 0;
  private qualityScale = 1;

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
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uTime: { value: 0 },
        uSize: { value: 15 },
        uOpacity: { value: 0.35 },
        uMap: { value: makeRainTexture() }
      },
      transparent: true,
      depthWrite: false
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.points.visible = false;
  }

  /** rainPct 0..100 */
  setIntensity(rainPct: number): void {
    this.intensity = rainPct;
    const n = Math.floor((RAIN_COUNT * rainPct) / 100 * this.qualityScale);
    this.points.geometry.setDrawRange(0, n);
    this.mat.uniforms.uOpacity.value = 0.1 + 0.3 * (rainPct / 100);
    this.points.visible = rainPct > 0.5;
  }

  setQualityScale(s: number): void {
    this.qualityScale = s;
    this.setIntensity(this.intensity);
  }

  update(time: number): void {
    this.mat.uniforms.uTime.value = time;
  }
}
