// 程序化微缩城市：8×8 街区、道路网、穿城河流与桥梁、车辆、行道树、路灯、
// 停车场、调蓄池、云层。建筑/树木/车辆/灯具均使用 InstancedMesh 控制 draw call。
import * as THREE from 'three';
import {
  WORLD, BLOCK_CENTERS, RIVER_Z, RIVER_HALF,
  generateCityLayout, sampleRoute,
  type CityLayout
} from '../sim/layout';
import { makeFacadeTexture } from './textures';

// 兼容 Simulation.Frame 的最小结构
export interface FrameLike {
  t: number;
  m: { traffic: number };
}

const dummy = new THREE.Object3D();
const tmpM = new THREE.Matrix4();
const rootM = new THREE.Matrix4();

/** 三角形坡屋顶的单位棱柱几何体（屋脊沿 X 方向） */
function makePrismGeometry(): THREE.BufferGeometry {
  const h = 0.42;
  const v: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => v.push(...a, ...b, ...c);
  const A = [-0.5, 0, -0.5], B = [0.5, 0, -0.5], C = [0.5, 0, 0.5], D = [-0.5, 0, 0.5];
  const E = [-0.5, h, 0], F = [0.5, h, 0];
  tri(A, B, F); tri(A, F, E);   // 南坡
  tri(C, D, E); tri(C, E, F);   // 北坡
  tri(A, E, D);                 // 西山墙
  tri(B, C, F);                 // 东山墙
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

/** 巡航车辆系统：车身 + 玻璃座舱两个 InstancedMesh，位置是模拟时间的纯函数 */
export class CarSystem {
  readonly body: THREE.InstancedMesh;
  readonly cabin: THREE.InstancedMesh;
  private layout: CityLayout;
  private movingCount: number;

  constructor(layout: CityLayout) {
    this.layout = layout;
    this.movingCount = layout.cars.length;
    const total = layout.cars.length + layout.parking.length;
    this.body = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.28 }),
      total
    );
    this.cabin = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x26384a, roughness: 0.18, metalness: 0.45 }),
      total
    );
    this.body.castShadow = true;
    this.body.receiveShadow = true;
    this.cabin.castShadow = true;
    layout.cars.forEach((c, i) => this.body.setColorAt(i, new THREE.Color(c.color)));
    layout.parking.forEach((c, i) => this.body.setColorAt(this.movingCount + i, new THREE.Color(c.color)));
    if (this.body.instanceColor) this.body.instanceColor.needsUpdate = true;
    // 停放车辆位置来自静态 layout，矩阵只需烘焙一次，避免每帧重复计算
    this.bakeParkedMatrices();
    this.update({ t: 0, m: { traffic: 100 } });
  }

  /** 将全部静止停放车辆的车身/座舱矩阵写入实例缓冲（仅构造时调用一次） */
  private bakeParkedMatrices(): void {
    const L = this.layout;
    L.parking.forEach((pc, i) => {
      const k = this.movingCount + i;
      dummy.position.set(pc.x, 0.12, pc.z);
      dummy.rotation.set(0, pc.rot, 0);
      dummy.scale.set(0.82, 0.4, 1.7);
      dummy.updateMatrix();
      this.body.setMatrixAt(k, dummy.matrix);
      dummy.position.set(pc.x, 0.42, pc.z);
      dummy.scale.set(0.68, 0.34, 0.85);
      dummy.updateMatrix();
      this.cabin.setMatrixAt(k, dummy.matrix);
    });
    this.body.instanceMatrix.needsUpdate = true;
    this.cabin.instanceMatrix.needsUpdate = true;
  }

  update(frame: FrameLike): void {
    const L = this.layout;
    const speedFactor = 0.22 + 0.78 * (frame.m.traffic / 100); // 拥堵时趋近蠕动
    for (let i = 0; i < L.cars.length; i++) {
      const c = L.cars[i];
      const route = L.routes[c.route];
      const s = frame.t * 2.3 * c.speedMul * speedFactor + c.offset;
      const p = sampleRoute(route, s);
      const yaw = Math.atan2(p.tx, p.tz);
      dummy.position.set(p.x, 0, p.z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      rootM.copy(dummy.matrix);

      dummy.position.set(0, 0.3, 0);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(0.82, 0.4, 1.7);
      dummy.updateMatrix();
      tmpM.multiplyMatrices(rootM, dummy.matrix);
      this.body.setMatrixAt(i, tmpM);

      dummy.position.set(0, 0.6, -0.12);
      dummy.scale.set(0.68, 0.34, 0.85);
      dummy.updateMatrix();
      tmpM.multiplyMatrices(rootM, dummy.matrix);
      this.cabin.setMatrixAt(i, tmpM);
    }
    this.body.instanceMatrix.needsUpdate = true;
    this.cabin.instanceMatrix.needsUpdate = true;
  }
}

export interface TankView {
  group: THREE.Group;
  water: THREE.Mesh;
}

export class CityBuilder {
  readonly group = new THREE.Group();
  readonly buildingMesh: THREE.InstancedMesh;
  readonly buildingIds: number[] = [];
  readonly cars: CarSystem;
  readonly tankViews: TankView[] = [];
  private greenRoofMesh: THREE.InstancedMesh;
  private greenOrder: number[] = [];
  private clouds: THREE.Group[] = [];
  private layout: CityLayout;

  constructor(layout?: CityLayout) {
    this.layout = layout ?? generateCityLayout();
    const L = this.layout;

    this.buildBase();
    this.buildRoads();
    this.buildBlocks();
    this.buildBridges();
    this.buildParkingLots();
    this.buildLowSpots();

    // ---- 建筑主体（InstancedMesh + 实例色 + 程序立面贴图）----
    const facade = makeFacadeTexture();
    const bodyMat = new THREE.MeshStandardMaterial({ map: facade, roughness: 0.78, metalness: 0.04 });
    this.buildingMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bodyMat, L.buildings.length);
    this.buildingMesh.castShadow = true;
    this.buildingMesh.receiveShadow = true;

    const roofMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.9 }),
      L.buildings.length
    );
    roofMesh.castShadow = true;
    const equipList = L.buildings.filter((b) => b.roofKind === 1);
    const equipMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x9aa7b2, roughness: 0.7, metalness: 0.2 }),
      Math.max(1, equipList.length)
    );
    equipMesh.castShadow = true;
    const prismList = L.buildings.filter((b) => b.roofKind === 2);
    const prismMesh = new THREE.InstancedMesh(
      makePrismGeometry(),
      new THREE.MeshStandardMaterial({ roughness: 0.85, side: THREE.DoubleSide }),
      Math.max(1, prismList.length)
    );
    prismMesh.castShadow = true;

    L.buildings.forEach((b, i) => {
      const baseY = 0.12;
      dummy.position.set(b.x, baseY + b.h / 2, b.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(b.w, b.h, b.d);
      dummy.updateMatrix();
      this.buildingMesh.setMatrixAt(i, dummy.matrix);
      this.buildingMesh.setColorAt(i, new THREE.Color(b.color));
      this.buildingIds[i] = b.id;

      if (b.roofKind === 2) {
        const pi = prismList.indexOf(b);
        dummy.position.set(b.x, baseY + b.h, b.z);
        // 单位棱柱：x/z 为跨度，y 为固定坡高（0.42），形成统一的微缩坡屋顶
        dummy.scale.set(b.w * 1.06, 1, b.d * 1.06);
        dummy.updateMatrix();
        prismMesh.setMatrixAt(pi, dummy.matrix);
        prismMesh.setColorAt(pi, new THREE.Color(b.roofColor));
      } else {
        dummy.position.set(b.x, baseY + b.h + 0.09, b.z);
        dummy.scale.set(b.w * 1.05, 0.18, b.d * 1.05);
        dummy.updateMatrix();
        roofMesh.setMatrixAt(i, dummy.matrix);
        roofMesh.setColorAt(i, new THREE.Color(b.roofColor));
      }
    });
    equipList.forEach((b, i) => {
      dummy.position.set(b.x + b.w * 0.2, 0.12 + b.h + 0.32, b.z - b.d * 0.15);
      dummy.scale.set(0.8, 0.45, 0.7);
      dummy.updateMatrix();
      equipMesh.setMatrixAt(i, dummy.matrix);
    });
    if (this.buildingMesh.instanceColor) this.buildingMesh.instanceColor.needsUpdate = true;
    if (roofMesh.instanceColor) roofMesh.instanceColor.needsUpdate = true;
    if (prismMesh.instanceColor) prismMesh.instanceColor.needsUpdate = true;
    this.group.add(this.buildingMesh, roofMesh, prismMesh, equipMesh);

    // ---- 绿色屋顶（按可绿化建筑 id 排序，count 随比例变化）----
    this.greenOrder = L.buildings.filter((b) => b.greenEligible).sort((a, b) => a.id - b.id).map((b) => b.id);
    this.greenRoofMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x63b34e, roughness: 0.95 }),
      Math.max(1, this.greenOrder.length)
    );
    this.greenRoofMesh.castShadow = true;
    this.greenOrder.forEach((id, i) => {
      const b = L.buildings[id];
      dummy.position.set(b.x, 0.12 + b.h + 0.22, b.z);
      dummy.scale.set(b.w * 0.9, 0.14, b.d * 0.9);
      dummy.updateMatrix();
      this.greenRoofMesh.setMatrixAt(i, dummy.matrix);
    });
    this.greenRoofMesh.count = 0;
    this.group.add(this.greenRoofMesh);

    this.buildTrees();
    this.buildLamps();
    this.buildTanks();
    this.buildClouds();

    this.cars = new CarSystem(L);
    this.group.add(this.cars.body, this.cars.cabin);
  }

  // ---------- 基底 / 道路 / 街区 ----------
  private buildBase(): void {
    const plinth = new THREE.Mesh(
      new THREE.BoxGeometry(88, 2.2, 88),
      new THREE.MeshStandardMaterial({ color: 0xe7ddc8, roughness: 0.92 })
    );
    plinth.position.y = -1.25;
    plinth.receiveShadow = true;
    this.group.add(plinth);

    const foot = new THREE.Mesh(
      new THREE.BoxGeometry(88.6, 0.35, 88.6),
      new THREE.MeshStandardMaterial({ color: 0xc7bba2, roughness: 0.95 })
    );
    foot.position.y = -2.45;
    this.group.add(foot);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(WORLD, WORLD),
      new THREE.MeshStandardMaterial({ color: 0xb3c29e, roughness: 1 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    ground.receiveShadow = true;
    this.group.add(ground);

    // 河道硬质河底
    const riverBed = new THREE.Mesh(
      new THREE.PlaneGeometry(WORLD, RIVER_HALF * 2),
      new THREE.MeshStandardMaterial({ color: 0x7d8b86, roughness: 1 })
    );
    riverBed.rotation.x = -Math.PI / 2;
    riverBed.position.set(0, -1.08, RIVER_Z);
    riverBed.receiveShadow = true;
    this.group.add(riverBed);

    // 两岸驳岸
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xb7b0a0, roughness: 0.9 });
    for (const z of [RIVER_Z - RIVER_HALF - 0.18, RIVER_Z + RIVER_HALF + 0.18]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(WORLD, 0.7, 0.36), wallMat);
      wall.position.set(0, -0.18, z);
      wall.castShadow = true;
      wall.receiveShadow = true;
      this.group.add(wall);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(WORLD, 0.12, 0.5), wallMat);
      cap.position.set(0, 0.2, z);
      cap.receiveShadow = true;
      this.group.add(cap);
    }
  }

  private addPlane(w: number, d: number, x: number, z: number, y: number, mat: THREE.Material): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    m.receiveShadow = true;
    this.group.add(m);
    return m;
  }

  private buildRoads(): void {
    const roadMat = new THREE.MeshStandardMaterial({ color: 0x525d6b, roughness: 0.96 });
    const R = 1.5; // 道路半宽
    // 纵向道路（沿 z），在河道处断开为南北两段，由桥梁连接
    for (const x of [-40, -30, -20, -10, 0, 10, 20, 30, 40]) {
      const southLen = RIVER_Z - RIVER_HALF - 0.1 - (-40);
      this.addPlane(R * 2, southLen, x, -40 + southLen / 2, 0.02, roadMat);
      const northStart = RIVER_Z + RIVER_HALF + 0.1;
      const northLen = 40 - northStart;
      this.addPlane(R * 2, northLen, x, northStart + northLen / 2, 0.02, roadMat);
    }
    // 横向道路（沿 x），z=10 被河道取代
    for (const z of [-40, -30, -20, -10, 0, 20, 30, 40]) {
      this.addPlane(80, R * 2, 0, z, 0.021, roadMat);
    }

    // 车道虚线（InstancedMesh）
    const dashGeo = new THREE.PlaneGeometry(0.16, 1.5);
    dashGeo.rotateX(-Math.PI / 2);
    const dashMat = new THREE.MeshBasicMaterial({ color: 0xf2efe2, transparent: true, opacity: 0.82 });
    const positions: { x: number; z: number; rot: number; y: number }[] = [];
    for (const x of [-30, -20, -10, 0, 10, 20, 30]) {
      for (let z = -38; z <= 38; z += 3.4) {
        if (Math.abs(z - RIVER_Z) < RIVER_HALF + 0.8) continue;
        positions.push({ x, z, rot: 0, y: 0.045 });
      }
    }
    for (const z of [-30, -20, -10, 0, 20, 30]) {
      for (let x = -38; x <= 38; x += 3.4) {
        positions.push({ x, z, rot: Math.PI / 2, y: 0.046 });
      }
    }
    // 桥面虚线
    for (const bx of [-30, -10, 10, 30]) {
      for (let z = RIVER_Z - 2.6; z <= RIVER_Z + 2.6; z += 1.7) {
        positions.push({ x: bx, z, rot: 0, y: 0.62 });
      }
    }
    const dashes = new THREE.InstancedMesh(dashGeo, dashMat, positions.length);
    positions.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.rot, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      dashes.setMatrixAt(i, dummy.matrix);
    });
    this.group.add(dashes);
  }

  private buildBlocks(): void {
    // 64 个街区底板（滨河两排收缩）
    const slabGeo = new THREE.BoxGeometry(1, 1, 1);
    const slabMat = new THREE.MeshStandardMaterial({ color: 0xd2cbb9, roughness: 0.95 });
    const slabs = new THREE.InstancedMesh(slabGeo, slabMat, 64);
    slabs.receiveShadow = true;
    let n = 0;
    for (let j = 0; j < 8; j++) {
      for (let i = 0; i < 8; i++) {
        const depth = j === 4 || j === 5 ? 5.7 : 7.4;
        const z = j === 4 ? 4.2 : j === 5 ? 15.8 : BLOCK_CENTERS[j];
        dummy.position.set(BLOCK_CENTERS[i], 0, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(7.4, 0.24, depth);
        dummy.updateMatrix();
        slabs.setMatrixAt(n++, dummy.matrix);
      }
    }
    this.group.add(slabs);

    // 滨河步道（两条浅色带）
    const walkMat = new THREE.MeshStandardMaterial({ color: 0xe6e0cf, roughness: 0.9 });
    this.addPlane(80, 1.1, 0, RIVER_Z - RIVER_HALF - 0.85, 0.13, walkMat);
    this.addPlane(80, 1.1, 0, RIVER_Z + RIVER_HALF + 0.85, 0.13, walkMat);
  }

  private buildBridges(): void {
    const deckMat = new THREE.MeshStandardMaterial({ color: 0xcfc7b4, roughness: 0.85 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x8a94a3, roughness: 0.55, metalness: 0.35 });
    for (const b of this.layout.bridges) {
      const g = new THREE.Group();
      const deck = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.32, RIVER_HALF * 2 + 1.8), deckMat);
      deck.position.set(b.x, 0.42, b.z);
      deck.castShadow = true;
      deck.receiveShadow = true;
      g.add(deck);
      for (const sx of [-1.75, 1.75]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.55, RIVER_HALF * 2 + 1.8), steelMat);
        rail.position.set(b.x + sx, 0.82, b.z);
        rail.castShadow = true;
        g.add(rail);
      }
      for (const sz of [-2.1, 2.1]) {
        const pier = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.7, 0.55), deckMat);
        pier.position.set(b.x, -0.35, b.z + sz);
        pier.castShadow = true;
        g.add(pier);
      }
      this.group.add(g);
    }
  }

  private buildParkingLots(): void {
    const mat = new THREE.MeshStandardMaterial({ color: 0x6a7280, roughness: 0.98 });
    for (const lot of [{ x: -35, z: -15, rot: 0 }, { x: 35, z: 25, rot: Math.PI / 2 }]) {
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(7, 5.2), mat);
      plane.rotation.x = -Math.PI / 2;
      plane.rotation.z = lot.rot;
      plane.position.set(lot.x, 0.135, lot.z);
      plane.receiveShadow = true;
      this.group.add(plane);
    }
  }

  private buildTrees(): void {
    const L = this.layout;
    const trunk = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.09, 0.14, 0.75, 6),
      new THREE.MeshStandardMaterial({ color: 0x7a5a3c, roughness: 1 }),
      L.trees.length
    );
    const crown = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(0.62, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true }),
      L.trees.length
    );
    crown.castShadow = true;
    L.trees.forEach((t, i) => {
      dummy.position.set(t.x, 0.38 * t.s + 0.12, t.z);
      dummy.rotation.set(0, i * 1.7, 0);
      dummy.scale.setScalar(t.s);
      dummy.updateMatrix();
      trunk.setMatrixAt(i, dummy.matrix);
      dummy.position.set(t.x, 1.05 * t.s + 0.12, t.z);
      dummy.scale.set(t.s, t.s * 1.05, t.s);
      dummy.updateMatrix();
      crown.setMatrixAt(i, dummy.matrix);
      crown.setColorAt(i, new THREE.Color(t.tint));
    });
    if (crown.instanceColor) crown.instanceColor.needsUpdate = true;
    this.group.add(trunk, crown);
  }

  private buildLamps(): void {
    const L = this.layout;
    const poles = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.05, 0.08, 2.7, 6),
      new THREE.MeshStandardMaterial({ color: 0x3c4654, roughness: 0.6, metalness: 0.5 }),
      L.lamps.length
    );
    const heads = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.17, 10, 8),
      new THREE.MeshStandardMaterial({
        color: 0xfff1c4,
        emissive: 0xffcf7a,
        emissiveIntensity: 1.3,
        roughness: 0.4
      }),
      L.lamps.length
    );
    L.lamps.forEach((lp, i) => {
      dummy.position.set(lp.x, 1.35, lp.z);
      dummy.rotation.set(0, lp.rot, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);
      dummy.position.set(lp.x, 2.75, lp.z);
      dummy.updateMatrix();
      heads.setMatrixAt(i, dummy.matrix);
    });
    this.group.add(poles, heads);
  }

  /**
   * 低洼点的可视化“舞台”：下凹式雨水花园/浅草洼/下穿洼地。
   * 圆盘顶点按与 Simulation 完全相同的高斯洼地公式位移，贴合地形；
   * 再用一个 InstancedMesh 布置丛生挺水植物，全部程序化生成。
   */
  private buildLowSpots(): void {
    const L = this.layout;
    const reedPer = 16;
    const reeds = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.16, 0.72, 5),
      new THREE.MeshStandardMaterial({ color: 0x4f8f4a, roughness: 1 }),
      L.lowSpots.length * reedPer
    );
    reeds.castShadow = true;
    let reedIdx = 0;

    L.lowSpots.forEach((low, li) => {
      const sigma = low.r * 0.55;
      const depression = (x: number, z: number): number => {
        const dx = x - low.x;
        const dz = z - low.z;
        return low.depth * Math.exp(-(dx * dx + dz * dz) / (2 * sigma * sigma));
      };
      // 名称决定地表质感：下穿点偏灰色硬质，其余为下凹绿地/雨水花园
      const isUnderpass = low.name.includes('下穿');
      const isParking = low.name.includes('停车场');
      const surfaceColor = isUnderpass ? 0x8b9299 : isParking ? 0x86a86e : 0x6fae62;

      const geo = new THREE.CircleGeometry(low.r * 0.98, 48);
      geo.rotateX(-Math.PI / 2);
      const pa = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pa.count; i++) {
        const wx = pa.getX(i) + low.x;
        const wz = pa.getZ(i) + low.z;
        pa.setY(i, 0.12 - depression(wx, wz) + 0.025);
      }
      geo.computeVertexNormals();
      const disc = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({ color: surfaceColor, roughness: 1, metalness: 0 })
      );
      disc.position.set(low.x, 0, low.z);
      disc.receiveShadow = true;
      this.group.add(disc);

      // 洼地边缘一圈浅色卵石/收边环，强化“海绵设施”的可读轮廓
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(low.r * 0.92, low.r * 1.0, 48),
        new THREE.MeshStandardMaterial({ color: 0xc9c2ae, roughness: 1, side: THREE.DoubleSide })
      );
      ring.rotation.x = -Math.PI / 2;
      // 环位于洼地边缘，此处高斯下凹已较弱；0.06 贴近地面又避免 z-fighting
      ring.position.set(low.x, 0.06, low.z);
      ring.receiveShadow = true;
      this.group.add(ring);

      // 确定性散布的挺水植物（用序号哈希，不消耗模拟随机数）
      for (let k = 0; k < reedPer; k++) {
        const a = ((k * 2.399963) + li * 1.7) % (Math.PI * 2);
        const rr = low.r * (0.22 + 0.62 * (((k * 37 + li * 11) % 100) / 100));
        const x = low.x + Math.cos(a) * rr;
        const z = low.z + Math.sin(a) * rr;
        const y = 0.12 - depression(x, z) + 0.36;
        const s = 0.75 + (((k * 53 + li * 29) % 100) / 100) * 0.7;
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, a, 0);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        reeds.setMatrixAt(reedIdx, dummy.matrix);
        const green = new THREE.Color(0x4f8f4a).lerp(new THREE.Color(0x86c06c), ((k * 17 + li * 7) % 100) / 100);
        reeds.setColorAt(reedIdx, green);
        reedIdx++;
      }
    });
    reeds.instanceMatrix.needsUpdate = true;
    if (reeds.instanceColor) reeds.instanceColor.needsUpdate = true;
    this.group.add(reeds);
  }

  private buildTanks(): void {
    this.layout.tanks.forEach((t) => {
      const g = new THREE.Group();
      const concrete = new THREE.MeshStandardMaterial({ color: 0x9aa6b2, roughness: 0.85 });
      // 开敞式池壁（无顶盖），让内部水位成为视觉主体而不是一块白色圆盖
      const body = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.5, 1.7, 24, 1, true), concrete);
      body.position.y = 0.85;
      body.castShadow = true;
      body.receiveShadow = true;
      g.add(body);
      const bottom = new THREE.Mesh(new THREE.CircleGeometry(1.46, 24), concrete);
      bottom.rotation.x = -Math.PI / 2;
      bottom.position.y = 0.04;
      bottom.receiveShadow = true;
      g.add(bottom);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.09, 8, 28), concrete);
      rim.rotation.x = Math.PI / 2;
      rim.position.y = 1.7;
      rim.castShadow = true;
      g.add(rim);
      // 水体：几何体原点平移到底部，用 scale.y 直接表示蓄水比例
      const waterGeo = new THREE.CylinderGeometry(1.2, 1.26, 1.3, 24);
      waterGeo.translate(0, 0.65, 0);
      const water = new THREE.Mesh(
        waterGeo,
        new THREE.MeshStandardMaterial({
          color: 0x2aa7d8, transparent: true, opacity: 0.88,
          roughness: 0.15, metalness: 0.15, emissive: 0x0b3d5c, emissiveIntensity: 0.25
        })
      );
      water.position.y = 0.12;
      water.scale.y = 0.04;
      g.add(water);
      const house = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.85, 0.95), new THREE.MeshStandardMaterial({ color: 0x7f8c9b }));
      house.position.set(1.9, 0.43, 0);
      house.castShadow = true;
      g.add(house);
      const vent = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.7, 8), new THREE.MeshStandardMaterial({ color: 0x6b7785 }));
      vent.position.set(-1.7, 1.9, 0);
      g.add(vent);
      g.position.set(t.x, 0.12, t.z);
      g.visible = false;
      this.group.add(g);
      this.tankViews.push({ group: g, water });
    });
  }

  private buildClouds(): void {
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true });
    for (let c = 0; c < 7; c++) {
      const g = new THREE.Group();
      const blobs = 3 + (c % 3);
      for (let i = 0; i < blobs; i++) {
        const s = 1.6 + ((c * 7 + i * 3) % 10) / 6;
        const m = new THREE.Mesh(new THREE.SphereGeometry(s, 12, 10), mat);
        m.position.set(i * 2.1 - blobs, ((i * 5) % 3) * 0.4, ((c + i * 3) % 5) - 2);
        m.scale.y = 0.62;
        g.add(m);
      }
      g.position.set(-38 + c * 13, 26 + (c % 3) * 3, -30 + ((c * 17) % 60));
      g.userData.speed = 0.25 + (c % 3) * 0.12;
      this.clouds.push(g);
      this.group.add(g);
    }
  }

  updateClouds(time: number, rain01: number): void {
    for (const g of this.clouds) {
      g.position.x += Math.sin(time * 0.02 + g.position.z) * 0.002 + g.userData.speed * 0.016;
      if (g.position.x > 46) g.position.x = -46;
      const targetY = 26 + rain01 * -3;
      g.position.y += (targetY - g.position.y) * 0.02;
    }
  }

  /** 设置绿色屋顶实例数量（0..eligibleCount） */
  setGreenCount(count: number): void {
    this.greenRoofMesh.count = Math.max(0, Math.min(this.greenOrder.length, count));
  }

  /** 按比例（0..100）设置绿色屋顶，与 Simulation 的掩膜排序保持一致 */
  setGreenRatio(pct: number): void {
    this.setGreenCount(Math.round((Math.max(0, Math.min(100, pct)) / 100) * this.greenOrder.length));
  }

  /** 设置启用的调蓄池数量与各自水位 */
  setTanks(active: number, levels: number[], capacities: number[]): void {
    this.tankViews.forEach((tv, i) => {
      tv.group.visible = i < active;
      if (i < active) {
        const frac = Math.max(0.03, Math.min(1, (levels[i] ?? 0) / capacities[i]));
        // 水体原点已在底部：缩放高度并保持底面坐在池底
        tv.water.scale.y = frac;
        tv.water.position.y = 0.12;
      }
    });
  }

  /** 射线拾取建筑，返回 layout 中的 BuildingSpec id；未命中返回 null */
  pickBuilding(raycaster: THREE.Raycaster): number | null {
    const hits = raycaster.intersectObject(this.buildingMesh, false);
    if (hits.length === 0 || hits[0].instanceId === undefined) return null;
    return this.buildingIds[hits[0].instanceId] ?? null;
  }
}
