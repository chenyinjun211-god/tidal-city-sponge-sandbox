// 相机装置：OrbitControls 轨道 + 四个预设机位缓动 + 街景步行模式。
// 预设：城市全景 / 河流近景 / 街区俯视 / 街景漫游。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export type CameraPresetName = 'pano' | 'river' | 'top' | 'street';

interface Preset {
  pos: [number, number, number];
  target: [number, number, number];
}

const PRESETS: Record<Exclude<CameraPresetName, 'street'>, Preset> = {
  pano: { pos: [50, 44, 57], target: [0, 1, 2] },
  river: { pos: [1.5, 7.2, -5.5], target: [0, 0.7, 10] },
  top: { pos: [0.01, 90, 0.01], target: [0, 0, 0] }
};

interface Tween {
  t: number;
  dur: number;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
}

const STREET_Z = 0;
const STREET_MIN_X = -36;
const STREET_MAX_X = 36;
const STREET_SPEED = 5.2;
const EYE_Y = 2.7;

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  mode: 'orbit' | 'street' = 'orbit';

  private tween: Tween | null = null;
  private streetX = STREET_MIN_X;
  private streetDir = 1;
  private yaw = 0;
  private pitch = -0.04;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private disposers: (() => void)[] = [];

  constructor(aspect: number, dom: HTMLElement) {
    this.camera = new THREE.PerspectiveCamera(46, aspect, 0.1, 400);
    this.camera.position.set(...PRESETS.pano.pos);

    this.controls = new OrbitControls(this.camera, dom);
    this.controls.target.set(...PRESETS.pano.target);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 150;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.update();

    // 用户一旦手动操作，立即取消机位缓动
    const cancel = (): void => {
      this.tween = null;
    };
    this.controls.addEventListener('start', cancel);
    this.disposers.push(() => this.controls.removeEventListener('start', cancel));

    // 街景模式下的指针环视（轨道控制器此时禁用）
    const onDown = (e: PointerEvent): void => {
      if (this.mode !== 'street') return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    };
    const onMove = (e: PointerEvent): void => {
      if (!this.dragging || this.mode !== 'street') return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.yaw -= dx * 0.0042;
      this.pitch = Math.max(-0.5, Math.min(0.55, this.pitch + dy * 0.0032));
    };
    const onUp = (): void => {
      this.dragging = false;
    };
    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    this.disposers.push(() => {
      dom.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    });
  }

  /** 平滑飞到预设机位 */
  flyTo(name: CameraPresetName): void {
    if (name === 'street') {
      this.enterStreet();
      return;
    }
    this.mode = 'orbit';
    this.controls.enabled = true;
    const p = PRESETS[name];
    this.tween = {
      t: 0,
      dur: 1.15,
      fromPos: this.camera.position.clone(),
      toPos: new THREE.Vector3(...p.pos),
      fromTarget: this.controls.target.clone(),
      toTarget: new THREE.Vector3(...p.target)
    };
  }

  /** 立即落到任意机位（截图关键帧使用） */
  setView(pos: [number, number, number], target: [number, number, number]): void {
    this.mode = 'orbit';
    this.controls.enabled = true;
    this.tween = null;
    this.camera.position.set(...pos);
    this.controls.target.set(...target);
    this.controls.update();
  }

  /** 立即落到预设（截图模式使用，不做动画） */
  snapTo(name: CameraPresetName): void {
    if (name === 'street') {
      this.enterStreet();
      return;
    }
    this.mode = 'orbit';
    this.controls.enabled = true;
    this.tween = null;
    const p = PRESETS[name];
    this.camera.position.set(...p.pos);
    this.controls.target.set(...p.target);
    this.controls.update();
  }

  private enterStreet(): void {
    this.mode = 'street';
    this.tween = null;
    this.controls.enabled = false;
    this.streetX = STREET_MIN_X;
    this.streetDir = 1;
    this.yaw = 0;
    this.pitch = -0.03;
  }

  exitStreet(): void {
    if (this.mode === 'orbit') return;
    this.mode = 'orbit';
    // 把轨道焦点放到视线前方，避免恢复旋转时镜头跳回旧焦点
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    this.controls.target.copy(this.camera.position).addScaledVector(dir, 10);
    this.controls.enabled = true;
    this.controls.update();
  }

  update(dt: number): void {
    if (this.mode === 'street') {
      this.streetX += this.streetDir * STREET_SPEED * dt;
      if (this.streetX > STREET_MAX_X) {
        this.streetX = STREET_MAX_X;
        this.streetDir = -1;
        this.yaw += Math.PI; // 折返时转身
      } else if (this.streetX < STREET_MIN_X) {
        this.streetX = STREET_MIN_X;
        this.streetDir = 1;
        this.yaw += Math.PI;
      }
      const dirX = Math.sin(this.yaw);
      const dirZ = Math.cos(this.yaw);
      this.camera.position.set(this.streetX, EYE_Y, STREET_Z);
      this.camera.lookAt(
        this.streetX + dirX * 12,
        EYE_Y + this.pitch * 12,
        STREET_Z + dirZ * 12
      );
      return;
    }

    if (this.tween) {
      const tw = this.tween;
      tw.t += dt;
      const k = Math.min(1, tw.t / tw.dur);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; // easeInOutCubic
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, e);
      this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, e);
      if (k >= 1) this.tween = null;
    }
    this.controls.update();
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.disposers.forEach((d) => d());
    this.controls.dispose();
  }
}
