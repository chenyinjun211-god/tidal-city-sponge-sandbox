// 城市程序化布局：渲染层（CityBuilder）与模拟层（Simulation）共用这一份确定性数据。
// 所有坐标单位约等于“米”，整座城 80m × 80m，呈微缩沙盘比例。

import { mulberry32, hashSeed, range, intRange, pick, type Rng } from '../core/rng';

export const WORLD = 80;
export const HALF = WORLD / 2;
export const GRID = 56; // 模拟网格 56×56
export const CELL = WORLD / GRID; // ≈1.43m
export const PITCH = 10; // 街区格子间距
export const BLOCK_CENTERS = [-35, -25, -15, -5, 5, 15, 25, 35] as const;
export const ROAD_COORDS = [-40, -30, -20, -10, 0, 10, 20, 30, 40] as const;
export const ROAD_W = 3.0;
export const RIVER_Z = 10;
export const RIVER_HALF = 2.8; // 河面半宽
export const RIVER_Y = 0.32; // 正常水位

export type BuildingType = 'residential' | 'office' | 'civic';

export interface BuildingSpec {
  id: number;
  blockI: number;
  blockJ: number;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  type: BuildingType;
  color: number;
  roofColor: number;
  roofKind: 0 | 1 | 2; // 0 平屋顶 / 1 设备屋顶 / 2 坡屋顶
  greenEligible: boolean;
  name: string;
  year: number;
  floors: number;
}

export interface TreeSpec {
  x: number;
  z: number;
  s: number;
  tint: number;
}
export interface LampSpec {
  x: number;
  z: number;
  rot: number;
}
export interface TankPad {
  x: number;
  z: number;
  name: string;
  capacity: number; // m³
}
export interface LowSpot {
  x: number;
  z: number;
  r: number;
  depth: number;
  name: string;
}
export interface ParkedCar {
  x: number;
  z: number;
  rot: number;
  color: number;
}
export interface Route {
  name: string;
  points: { x: number; z: number }[];
  lengths: number[]; // 每段长度
  total: number;
}
export interface MovingCar {
  route: number;
  offset: number; // 弧长起点
  speedMul: number;
  color: number;
}

export interface CityLayout {
  seed: number;
  buildings: BuildingSpec[];
  trees: TreeSpec[];
  lamps: LampSpec[];
  tanks: TankPad[];
  lowSpots: LowSpot[];
  parking: ParkedCar[];
  routes: Route[];
  cars: MovingCar[];
  bridges: { x: number; z: number }[];
}

const RES_NAMES_A = ['云栖', '梧桐', '望潮', '观澜', '听涛', '锦书', '同安', '春晓', '柳岸', '星河'];
const RES_NAMES_B = ['苑', '里', '公寓', '小区', '华庭'];
const OFFICE_NAMES = ['汇智中心', '创想大厦', '云谷广场', '潮鸣中心', '滨江壹号', '未来港', '智库大厦', '领航中心'];
const CIVIC_NAMES = ['滨河实验小学', '社区文体中心', '潮汐图书馆', '市民驿站', '海绵展示馆', '第二幼儿园'];

const RES_COLORS = [0xe7b29c, 0xf0d6ad, 0xd98e73, 0xe9c497, 0xd6c2a2, 0xe3b7a0];
const OFFICE_COLORS = [0x9fb8c9, 0x7f9db5, 0xb9cad6, 0x8aa6bd, 0xa9bfd0];
const CIVIC_COLORS = [0xf3efe4, 0xe4dcc6, 0xdde6d6, 0xefe6d8];

export const TANK_PADS: TankPad[] = [
  { x: -24.5, z: 4.6, name: '1号调蓄池', capacity: 45 },
  { x: -5.5, z: 4.4, name: '2号调蓄池', capacity: 45 },
  { x: 12.5, z: 15.6, name: '3号调蓄池', capacity: 55 },
  { x: 26.5, z: 15.4, name: '4号调蓄池', capacity: 55 },
  { x: 2.5, z: -24.5, name: '5号调蓄池', capacity: 40 },
  { x: -22.5, z: 25.5, name: '6号调蓄池', capacity: 40 }
];

export const LOW_SPOTS: LowSpot[] = [
  { x: -15, z: 4.4, r: 4.4, depth: 0.55, name: '南岸低洼绿地' },
  { x: 15, z: 15.8, r: 4.2, depth: 0.5, name: '北岸停车场洼地' },
  { x: 0, z: -25, r: 3.6, depth: 0.34, name: '中心公园雨水花园' },
  { x: 27, z: 4.8, r: 3.4, depth: 0.42, name: '东街下穿点' }
];

function makeRoute(name: string, pts: [number, number][]): Route {
  const points = pts.map(([x, z]) => ({ x, z }));
  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    lengths.push(len);
    total += len;
  }
  return { name, points, lengths, total };
}

/** 按弧长采样闭合路线，返回位置与单位切线 */
export function sampleRoute(route: Route, s: number): { x: number; z: number; tx: number; tz: number } {
  let dist = ((s % route.total) + route.total) % route.total;
  for (let i = 0; i < route.points.length; i++) {
    const len = route.lengths[i];
    if (dist <= len || i === route.points.length - 1) {
      const a = route.points[i];
      const b = route.points[(i + 1) % route.points.length];
      const t = len > 0 ? Math.min(1, dist / len) : 0;
      return {
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        tx: len > 0 ? (b.x - a.x) / len : 1,
        tz: len > 0 ? (b.z - a.z) / len : 0
      };
    }
    dist -= len;
  }
  const p = route.points[0];
  return { x: p.x, z: p.z, tx: 1, tz: 0 };
}

function rectOverlap(
  ax: number, az: number, aw: number, ad: number,
  bx: number, bz: number, bw: number, bd: number, pad = 0
): boolean {
  return Math.abs(ax - bx) < aw / 2 + bw / 2 + pad && Math.abs(az - bz) < ad / 2 + bd / 2 + pad;
}

/** 生成整座城市布局；相同 seed 得到完全相同的结果 */
export function generateCityLayout(seed = 20261223): CityLayout {
  const rng = mulberry32(seed);
  const buildings: BuildingSpec[] = [];
  const trees: TreeSpec[] = [];
  const lamps: LampSpec[] = [];
  const parking: ParkedCar[] = [];
  let bid = 0;

  const inTankReserve = (x: number, z: number, w: number, d: number): boolean =>
    TANK_PADS.some((t) => rectOverlap(x, z, w, d, t.x, t.z, 3.4, 3.4, 0.6));

  // 低洼点是保留的开放海绵空间（雨水花园/滨河洼地/下穿点），
  // 建筑 footprint 与低洼圆相交时不生成，避免“洼地被楼压住”。
  const inLowSpotReserve = (x: number, z: number, w: number, d: number): boolean =>
    LOW_SPOTS.some((low) => {
      const nx = Math.max(x - w / 2, Math.min(low.x, x + w / 2));
      const nz = Math.max(z - d / 2, Math.min(low.z, z + d / 2));
      return Math.hypot(low.x - nx, low.z - nz) < low.r * 0.82 + 0.5;
    });

  for (let j = 0; j < 8; j++) {
    for (let i = 0; i < 8; i++) {
      const cx: number = BLOCK_CENTERS[i];
      let cz: number = BLOCK_CENTERS[j];
      // 河流穿过 z=10 的道路走廊，相邻两排街区向内收缩，腾出滨河空间
      let halfD = 3.7;
      if (j === 4) { cz = 4.2; halfD = 2.85; }
      if (j === 5) { cz = 15.8; halfD = 2.85; }
      const halfW = 3.7;
      const blockRng: Rng = mulberry32(hashSeed(seed, 'block', i, j));
      const roll = blockRng();

      const addBuilding = (
        x: number, z: number, w: number, d: number, h: number, type: BuildingType
      ): void => {
        if (inTankReserve(x, z, w, d)) return;
        if (inLowSpotReserve(x, z, w, d)) return;
        const floors = Math.max(1, Math.round(h / 1.18));
        let name: string;
        let color: number;
        let roofColor: number;
        if (type === 'residential') {
          name = `${pick(blockRng, RES_NAMES_A)}${pick(blockRng, RES_NAMES_B)}`;
          color = pick(blockRng, RES_COLORS);
          roofColor = new ColorShade(color, 0.82).value;
        } else if (type === 'office') {
          name = pick(blockRng, OFFICE_NAMES);
          color = pick(blockRng, OFFICE_COLORS);
          roofColor = 0x5d7183;
        } else {
          name = pick(blockRng, CIVIC_NAMES);
          color = pick(blockRng, CIVIC_COLORS);
          roofColor = 0x9aa68f;
        }
        const roofKind: 0 | 1 | 2 =
          type === 'office' ? (blockRng() < 0.7 ? 1 : 0)
          : type === 'civic' ? (blockRng() < 0.5 ? 2 : 0)
          : (blockRng() < 0.35 ? 2 : 0);
        const greenEligible = roofKind !== 2 && blockRng() < 0.78;
        buildings.push({
          id: bid++, blockI: i, blockJ: j,
          x, z, w, d, h, type, color, roofColor, roofKind, greenEligible,
          name, year: intRange(blockRng, 1992, 2024), floors
        });
      };

      if (roll < 0.13) {
        // 公共建筑：大体量低层 + 前广场
        const w = range(blockRng, 4.6, 5.8);
        const d = range(blockRng, 3.0, 4.0);
        const h = range(blockRng, 2.8, 4.4);
        addBuilding(cx + range(blockRng, -0.6, 0.6), cz + 0.5, w, d, h, 'civic');
      } else if (roll < 0.36) {
        // 商务办公：1~2 栋高层
        const n = blockRng() < 0.55 ? 1 : 2;
        for (let k = 0; k < n; k++) {
          const w = range(blockRng, 2.6, 3.4);
          const d = range(blockRng, 2.6, 3.6);
          const h = range(blockRng, 7.5, 15.5);
          const ox = n === 1 ? range(blockRng, -0.8, 0.8) : (k === 0 ? -1.7 : 1.7);
          addBuilding(cx + ox, cz + range(blockRng, -0.5, 0.5), w, d, h, 'office');
        }
      } else {
        // 居住街区：2~4 栋板楼
        const cols = blockRng() < 0.5 ? 2 : 2;
        const rows = blockRng() < 0.45 ? 2 : 1;
        const cellW = (halfW * 2) / cols;
        const cellD = (halfD * 2) / rows;
        for (let ix = 0; ix < cols; ix++) {
          for (let iz = 0; iz < rows; iz++) {
            if (blockRng() < 0.08) continue; // 留出绿地/空地
            const w = cellW * range(blockRng, 0.62, 0.86);
            const d = cellD * range(blockRng, 0.6, 0.85);
            const x = cx - halfW + cellW * (ix + 0.5) + range(blockRng, -0.25, 0.25);
            const z = cz - halfD + cellD * (iz + 0.5) + range(blockRng, -0.25, 0.25);
            const h = range(blockRng, 3.0, 7.2);
            addBuilding(x, z, w, d, h, 'residential');
          }
        }
      }

      // 街区内树木：随机撒点，避开建筑与调蓄池
      const treeTarget = intRange(blockRng, 3, 7);
      let placed = 0;
      let guard = 0;
      while (placed < treeTarget && guard++ < 40) {
        const x = cx + range(blockRng, -halfW + 0.4, halfW - 0.4);
        const z = cz + range(blockRng, -halfD + 0.4, halfD - 0.4);
        const hitB = buildings.some(
          (b) => b.blockI === i && b.blockJ === j &&
            rectOverlap(x, z, 0.7, 0.7, b.x, b.z, b.w, b.d, 0.5)
        );
        const hitT = TANK_PADS.some((t) => rectOverlap(x, z, 0.7, 0.7, t.x, t.z, 3.4, 3.4, 0.4));
        if (!hitB && !hitT) {
          trees.push({
            x, z,
            s: range(blockRng, 0.75, 1.35),
            tint: pick(blockRng, [0x5f9e57, 0x6fab5e, 0x4e8f4c, 0x7bb661])
          });
          placed++;
        }
      }
    }
  }

  // 道路行道树（沿部分路段等距布置）
  for (const z of [-30, -20, -10, 0, 20, 30]) {
    for (let x = -36; x <= 36; x += 6) {
      if (rng() < 0.55) {
        const side = rng() < 0.5 ? 1.95 : -1.95;
        trees.push({ x: x + range(rng, -0.4, 0.4), z: z + side, s: range(rng, 0.7, 1.1), tint: 0x6fab5e });
      }
    }
  }

  // 路灯：路口四角（河流走廊上的路口换成桥灯）
  for (const x of [-30, -20, -10, 0, 10, 20, 30]) {
    for (const z of [-30, -20, -10, 0, 20, 30]) {
      lamps.push({ x: x + 1.9, z: z + 1.9, rot: Math.atan2(-1, -1) });
      if (rng() < 0.7) lamps.push({ x: x - 1.9, z: z - 1.9, rot: Math.atan2(1, 1) });
    }
  }
  for (const bx of [-30, -10, 10, 30]) {
    lamps.push({ x: bx - 1.9, z: RIVER_Z - 3.4, rot: 0 });
    lamps.push({ x: bx + 1.9, z: RIVER_Z + 3.4, rot: Math.PI });
  }

  // 停车场车辆（两个停车场街区）
  const lots: { cx: number; cz: number; rot: number }[] = [
    { cx: -35, cz: -15, rot: 0 },
    { cx: 35, cz: 25, rot: Math.PI / 2 }
  ];
  const carColors = [0xd9534f, 0x3b7ddd, 0xf0ad4e, 0x5cb85c, 0xeeeeee, 0x444b58, 0x9b59b6];
  for (const lot of lots) {
    for (let k = 0; k < 7; k++) {
      const col = k % 4;
      const row = Math.floor(k / 4);
      parking.push({
        x: lot.cx - 2.4 + col * 1.6 + range(rng, -0.08, 0.08),
        z: lot.cz - 1.4 + row * 1.9 + range(rng, -0.08, 0.08),
        rot: lot.rot,
        color: pick(rng, carColors)
      });
    }
  }

  // 车辆巡航路线（沿道路中心线，含跨河大桥路线）
  const routes: Route[] = [
    makeRoute('北环环线', [[-30, 0], [30, 0], [30, -10], [-30, -10]]),
    makeRoute('西城环线', [[-30, -20], [30, -20], [30, -30], [-30, -30]]),
    makeRoute('东城环线', [[-30, 20], [30, 20], [30, 30], [-30, 30]]),
    makeRoute('跨河环线', [[-10, 0], [-10, 20], [10, 20], [10, 0]]),
    makeRoute('中轴环线', [[0, 0], [0, -30], [10, -30], [10, 0]])
  ];
  const cars: MovingCar[] = [];
  const CAR_COUNT = 26;
  for (let k = 0; k < CAR_COUNT; k++) {
    const ri = k % routes.length;
    cars.push({
      route: ri,
      offset: rng() * routes[ri].total,
      speedMul: range(rng, 0.85, 1.15),
      color: pick(rng, carColors)
    });
  }

  const bridges = [-30, -10, 10, 30].map((x) => ({ x, z: RIVER_Z }));

  return { seed, buildings, trees, lamps, tanks: TANK_PADS, lowSpots: LOW_SPOTS, parking, routes, cars, bridges };
}

// 仅用于在生成期把颜色压暗得到屋顶色，避免散落的颜色工具
class ColorShade {
  value: number;
  constructor(hex: number, factor: number) {
    const r = Math.round(((hex >> 16) & 255) * factor);
    const g = Math.round(((hex >> 8) & 255) * factor);
    const b = Math.round((hex & 255) * factor);
    this.value = (r << 16) | (g << 8) | b;
  }
}
