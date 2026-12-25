// SceneManager：唯一的 Three.js 渲染入口。
// 负责渲染器/光照/天气氛围、城市与水面/雨幕的每帧同步、
// 干预前后 scissor 分屏、建筑拾取、坐标投影与自适应画质。
import * as THREE from 'three';
import { CityBuilder } from './CityBuilder';
import { WaterSystem } from './WaterSystem';
import { RainSystem } from './Rain';
import { CameraRig } from './CameraRig';
import type { Simulation, Frame, SimParams } from '../sim/Simulation';

export interface ViewSide {
  frame: Frame;
  params: SimParams;
}

export interface SceneViewState {
  /** 右侧（或普通模式）当前画面 */
  current: ViewSide;
  /** 非空时进入左右分屏，左侧渲染 before */
  before: ViewSide | null;
  time: number;
}

const SKY_SUN = new THREE.Color(0xcfe2ef);
const SKY_RAIN = new THREE.Color(0x778899);
const FOG_NEAR_SUN = 130;
const FOG_FAR_SUN = 260;
const FOG_NEAR_RAIN = 70;
const FOG_FAR_RAIN = 170;

const QUALITY_NAMES = ['高画质', '均衡画质', '流畅画质'];

export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly city: CityBuilder;
  readonly water: WaterSystem;
  readonly rain: RainSystem;
  readonly rig: CameraRig;
  quality = 0;
  onQualityChange: ((label: string) => void) | null = null;

  private sim: Simulation;
  private container: HTMLElement;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private fog: THREE.Fog;
  private weatherCur = 0;
  private resizeObs: ResizeObserver;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private projectVec = new THREE.Vector3();
  // 投影复用：标注每帧调用多次 project，缓存画布 rect 与返回对象，
  // 避免每帧 N 次 getBoundingClientRect 强制布局和 N 个小对象分配。
  private viewRect: DOMRect | null = null;
  private projectOut = { x: 0, y: 0, visible: false };
  // tank 容量来自静态 layout，只需映射一次
  private tankCapacities: number[] | null = null;
  private frameAcc = 0;
  private frameCount = 0;
  private slowWindows = 0;

  constructor(container: HTMLElement, sim: Simulation) {
    this.container = container;
    this.sim = sim;

    const coarse = typeof navigator !== 'undefined' && /Mobi|Android/i.test(navigator.userAgent);
    const cores = navigator.hardwareConcurrency || 8;
    this.quality = coarse || cores <= 4 ? 1 : 0;

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.quality === 0,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(this.pixelRatioCap());
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    // three r188 已移除 PCFSoftShadowMap 常量，使用 PCFShadowMap（软阴影由采样偏置近似）
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.style.display = 'block';
    container.appendChild(this.renderer.domElement);

    this.fog = new THREE.Fog(SKY_SUN.getHex(), FOG_NEAR_SUN, FOG_FAR_SUN);
    this.scene.background = SKY_SUN.clone();
    this.scene.fog = this.fog;

    this.hemi = new THREE.HemisphereLight(0xdfeeff, 0x8a9478, 0.95);
    this.scene.add(this.hemi);
    const amb = new THREE.AmbientLight(0xffffff, 0.16);
    this.scene.add(amb);

    this.sun = new THREE.DirectionalLight(0xfff2d8, 1.75);
    this.sun.position.set(38, 56, 26);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(this.quality === 2 ? 1024 : 2048, this.quality === 2 ? 1024 : 2048);
    this.sun.shadow.camera.near = 5;
    this.sun.shadow.camera.far = 150;
    const sc = this.sun.shadow.camera as THREE.OrthographicCamera;
    sc.left = -50;
    sc.right = 50;
    sc.top = 50;
    sc.bottom = -50;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.city = new CityBuilder(sim.layout);
    this.scene.add(this.city.group);

    this.water = new WaterSystem();
    this.scene.add(this.water.group);

    this.rain = new RainSystem();
    this.scene.add(this.rain.points);
    this.rain.setQualityScale(this.quality === 0 ? 1 : this.quality === 1 ? 0.6 : 0.35);

    this.rig = new CameraRig(container.clientWidth / container.clientHeight, this.renderer.domElement);

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
  }

  get qualityLabel(): string {
    return QUALITY_NAMES[this.quality];
  }

  private pixelRatioCap(): number {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    if (this.quality === 0) return Math.min(dpr, 2);
    if (this.quality === 1) return Math.min(dpr, 1.5);
    return 1;
  }

  resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setPixelRatio(this.pixelRatioCap());
    this.renderer.setSize(w, h);
    this.rig.resize(w / h);
  }

  /** 把某一侧的模拟状态同步到场景（不执行绘制） */
  private applySide(side: ViewSide, time: number): void {
    const { frame, params } = side;
    const rain01 = params.rain / 100;
    this.water.update(frame, this.sim.terrain, this.sim.isRiver, time, rain01);
    this.city.cars.update(frame);
    this.city.setGreenRatio(params.greenRoof);
    if (!this.tankCapacities) {
      this.tankCapacities = this.sim.layout.tanks.map((t) => t.capacity);
    }
    this.city.setTanks(params.tanks, frame.tankLevels, this.tankCapacities);
    this.rain.setIntensity(params.rain);
    this.rain.update(time);
    this.city.updateClouds(time, this.weatherCur);
  }

  render(state: SceneViewState): void {
    // 天气氛围平滑过渡，避免拖动雨量滑块时背景突变
    const target = state.current.params.rain / 100;
    this.weatherCur += (target - this.weatherCur) * 0.06;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    // 每帧只查询一次画布位置，供本帧所有标注投影复用
    this.viewRect = this.renderer.domElement.getBoundingClientRect();

    const bg = this.scene.background as THREE.Color;
    bg.copy(SKY_SUN).lerp(SKY_RAIN, this.weatherCur);
    this.fog.color.copy(bg);
    this.fog.near = FOG_NEAR_SUN + (FOG_NEAR_RAIN - FOG_NEAR_SUN) * this.weatherCur;
    this.fog.far = FOG_FAR_SUN + (FOG_FAR_RAIN - FOG_FAR_SUN) * this.weatherCur;
    this.hemi.intensity = 0.95 - 0.4 * this.weatherCur;
    this.sun.intensity = 1.75 - 1.1 * this.weatherCur;

    // 分屏时每个视口只有一半宽，相机宽高比必须按半屏计算，
    // 否则两侧画面会像被横向裁切放大（关键帧 05 发现的问题）。
    const targetAspect = state.before ? w / 2 / h : w / h;
    if (Math.abs(this.rig.camera.aspect - targetAspect) > 1e-5) {
      this.rig.camera.aspect = targetAspect;
      this.rig.camera.updateProjectionMatrix();
    }

    this.renderer.setScissorTest(true);
    if (state.before) {
      const half = Math.floor(w / 2);
      // 左：干预前
      this.renderer.setViewport(0, 0, half, h);
      this.renderer.setScissor(0, 0, half, h);
      this.applySide(state.before, state.time);
      this.renderer.render(this.scene, this.rig.camera);
      // 右：当前（干预后）
      this.renderer.setViewport(half, 0, w - half, h);
      this.renderer.setScissor(half, 0, w - half, h);
      this.applySide(state.current, state.time);
      this.renderer.render(this.scene, this.rig.camera);
    } else {
      this.renderer.setViewport(0, 0, w, h);
      this.renderer.setScissor(0, 0, w, h);
      this.applySide(state.current, state.time);
      this.renderer.render(this.scene, this.rig.camera);
    }
    this.renderer.setScissorTest(false);
  }

  /** 屏幕坐标拾取建筑，返回 BuildingSpec.id */
  pick(clientX: number, clientY: number): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.rig.camera);
    return this.city.pickBuilding(this.raycaster);
  }

  /**
   * 世界坐标 → 屏幕像素（用于中文标注），返回是否在相机前方。
   * 注意：返回值为复用对象，调用方必须在同一次调用后立即读取，
   * 不要跨 project 调用保存引用（当前唯一调用方 updateAnnotations 满足）。
   */
  project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = this.projectVec.set(x, y, z).project(this.rig.camera);
    const rect = this.viewRect ?? this.renderer.domElement.getBoundingClientRect();
    this.projectOut.x = (v.x * 0.5 + 0.5) * rect.width;
    this.projectOut.y = (-v.y * 0.5 + 0.5) * rect.height;
    this.projectOut.visible = v.z < 1 && v.z > -1;
    return this.projectOut;
  }

  /** 主循环上报帧耗时（秒），连续卡顿则自动降一档画质 */
  reportFrame(dt: number): void {
    this.frameAcc += dt;
    this.frameCount++;
    if (this.frameCount < 120) return;
    const avg = this.frameAcc / this.frameCount;
    this.frameAcc = 0;
    this.frameCount = 0;
    // 需要连续 2 个慢窗口才降档，避免单次分屏双渲染 / 后台切换造成误降画质
    if (avg > 0.024 && this.quality < 2) {
      this.slowWindows++;
      if (this.slowWindows >= 2) {
        this.quality++;
        this.applyQuality();
        this.slowWindows = 0;
      }
    } else {
      this.slowWindows = 0;
    }
  }

  private applyQuality(): void {
    this.renderer.setPixelRatio(this.pixelRatioCap());
    this.rain.setQualityScale(this.quality === 0 ? 1 : this.quality === 1 ? 0.6 : 0.35);
    const s = this.quality === 2 ? 1024 : 2048;
    this.sun.shadow.mapSize.set(s, s);
    if (this.sun.shadow.map) {
      this.sun.shadow.map.dispose();
      this.sun.shadow.map = null as unknown as THREE.WebGLRenderTarget;
    }
    this.onQualityChange?.(this.qualityLabel);
  }

  dispose(): void {
    this.resizeObs.disconnect();
    this.rig.dispose();
    this.rain.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
