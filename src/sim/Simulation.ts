// 轻量、可解释、确定性的城市水文—交通—能耗模拟。
// 不使用任何外部物理引擎：在 56×56 网格上做“降雨 → 截留/下渗 → 坡向汇流 →
// 管网/调蓄 → 河道水位 → 低洼积水 → 道路水深 → 通行效率 → 能耗”的简化守恒计算。
// 所有随机只来自固定种子的布局模块；step() 内不使用 Math.random / Date。

import {
  GRID, CELL, HALF, WORLD, RIVER_Z, RIVER_HALF,
  generateCityLayout, type CityLayout
} from './layout';

export interface SimParams {
  rain: number;        // 降雨强度 0..100 (%)
  impervious: number;  // 不透水地表比例 0..100 (%)
  greenRoof: number;   // 绿色屋顶比例 0..100 (%)
  tanks: number;       // 启用调蓄池数量 0..6
  permeable: boolean;  // 透水铺装
}

export interface Metrics {
  t: number;
  floodArea: number;  // m²
  maxDepth: number;   // m
  traffic: number;    // %
  energy: number;     // 指数
  riverLevel: number; // m（水面高程）
  runoff: number;     // m³/s
  tankStored: number; // m³
}

export interface SimEvent {
  seq: number;
  t: number;
  type: 'rain' | 'flood' | 'traffic' | 'energy' | 'action' | 'system';
  message: string;
}

export interface Frame {
  t: number;
  rain: number; // 该帧产生时的降雨强度（回放时还原雨幕）
  depths: Float32Array; // 网格水深（河道单元也包含河道水深）
  riverLevel: number;
  tankLevels: number[];
  m: Metrics;
}

export interface Snapshot {
  label: string;
  params: SimParams;
  frame: Frame;
}

export const DEFAULT_PARAMS: SimParams = {
  rain: 0,
  impervious: 82,
  greenRoof: 10,
  tanks: 0,
  permeable: false
};

const N = GRID * GRID;
const DT = 0.1; // 固定模拟步长（秒）
const HISTORY_LIMIT = 300; // 300 × 0.1s = 30s 可回溯
const RIVER_BED = -1.1;
const RIVER_BASE = 0.32;

// —— 沙盘化水文参数（刻意夸张以便在 30 秒内看到因果链，并非工程率定值）——
const RAIN_RATE = 0.016;    // 雨强 100% 时等效降雨水深速度 m/s
const EXCHANGE_BASE = 2.6;  // 相邻网格水量交换基础系数
const EXCHANGE_COEF = 8.0;  // 地表汇流系数权重（越硬化汇流越快）
const ROAD_DRAIN_K = 0.05;  // 道路雨水口线性水库出流系数 1/s（水深越大、淹没口越多，排水越快）
const ROOF_DRAIN_K = 0.1;   // 建筑屋面雨水斗线性出流系数 1/s
const RIVER_OUT_K = 2.2;    // 河道超出正常水位后的出流（下游闸泵）系数 1/s
const RIVER_OUT_BASE = 0.05;// 河道基流出流速度系数 m/s 量级
const RIVER_STAGE_K = 0.012;// 管网流量(m³/s) → 河道水位抬升(m) 的沙盘换算系数
const RIVER_STAGE_LAG = 2.0;// 河道汇流涨落的滞后时间常数 s

function idx(ix: number, iz: number): number {
  return iz * GRID + ix;
}

export class Simulation {
  readonly layout: CityLayout;
  params: SimParams;

  // 对渲染层只读开放：积水网格需要地形高度与河道掩膜
  terrain = new Float32Array(N);
  private baseImperv = new Float32Array(N);
  private isRoad = new Uint8Array(N);
  isRiver = new Uint8Array(N);
  private isBuilding = new Uint8Array(N);
  private roofCap = new Float32Array(N);
  private roofStore = new Float32Array(N);

  private depth = new Float32Array(N);
  private tankVol: number[];
  private riverDrainAcc = 0;
  private riverCount = 0;
  // 由管网/汇流流量滞后演算的“河道水位”（物理河道网格本身保持基流，作为出流边界）
  private riverStage = RIVER_BASE;

  t = 0;
  metrics: Metrics;
  history: Frame[] = [];
  events: SimEvent[] = [];
  private eventSeq = 0;

  // 事件迟滞状态，避免重复刷屏
  private flags = { rain: false, flood500: false, flood2000: false, traf80: false, traf50: false, energy120: false };

  constructor(params: SimParams = DEFAULT_PARAMS, layout?: CityLayout) {
    this.layout = layout ?? generateCityLayout();
    this.params = { ...params };
    this.tankVol = this.layout.tanks.map(() => 0);
    this.metrics = this.blankMetrics(0);
    this.buildTerrainAndSurface();
    this.rebuildGreenRoofs();
    this.reset(params);
  }

  private blankMetrics(t: number): Metrics {
    return { t, floodArea: 0, maxDepth: 0, traffic: 100, energy: 100, riverLevel: RIVER_BASE, runoff: 0, tankStored: 0 };
  }

  /** 依据布局栅格化地形、道路、河道、建筑与透水属性 */
  private buildTerrainAndSurface(): void {
    const L = this.layout;
    for (let iz = 0; iz < GRID; iz++) {
      for (let ix = 0; ix < GRID; ix++) {
        const x = -HALF + (ix + 0.5) * CELL;
        const z = -HALF + (iz + 0.5) * CELL;
        const k = idx(ix, iz);

        // 河道走廊
        if (Math.abs(z - RIVER_Z) <= RIVER_HALF) {
          this.isRiver[k] = 1;
          this.riverCount++;
          this.terrain[k] = RIVER_BED;
          this.baseImperv[k] = 0;
          continue;
        }

        // 道路：落在任意一条道路中心线 ROAD_W 范围内
        let nearRoad = false;
        for (const c of [-40, -30, -20, -10, 0, 10, 20, 30, 40]) {
          if (Math.abs(x - c) <= 1.5 || Math.abs(z - c) <= 1.5) { nearRoad = true; break; }
        }
        // z=10 的横向道路被河道取代（上面已 continue），这里 z 接近 10 的纵向路仍是桥接段
        if (nearRoad) {
          this.isRoad[k] = 1;
          this.terrain[k] = 0.02;
          this.baseImperv[k] = 1;
          continue;
        }

        // 街区底板
        let h = 0.12;
        let imperv = 0.5;

        // 低洼点（雨水花园 / 下穿点 / 滨河洼地）
        for (const low of L.lowSpots) {
          const dx = x - low.x;
          const dz = z - low.z;
          const g = Math.exp(-(dx * dx + dz * dz) / (2 * (low.r * 0.55) ** 2));
          h -= low.depth * g;
          if (g > 0.35) imperv = Math.min(imperv, 0.12);
        }

        // 滨河岸边放坡，让河水与陆地连通
        const dzr = Math.abs(z - RIVER_Z) - RIVER_HALF;
        if (dzr < 1.4) h = Math.min(h, 0.02 + dzr * 0.12);

        this.terrain[k] = h;
        this.baseImperv[k] = imperv;
      }
    }

    // 建筑 footprint 栅格化
    for (const b of L.buildings) {
      const ix0 = Math.max(0, Math.floor((b.x - b.w / 2 + HALF) / CELL));
      const ix1 = Math.min(GRID - 1, Math.floor((b.x + b.w / 2 + HALF) / CELL));
      const iz0 = Math.max(0, Math.floor((b.z - b.d / 2 + HALF) / CELL));
      const iz1 = Math.min(GRID - 1, Math.floor((b.z + b.d / 2 + HALF) / CELL));
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const k = idx(ix, iz);
          if (this.isRiver[k]) continue;
          this.isBuilding[k] = 1;
          this.baseImperv[k] = 1;
          this.terrain[k] = Math.max(this.terrain[k], 0.12);
        }
      }
    }

    // 两个停车场区域：整体硬化
    for (const lot of [{ x: -35, z: -15 }, { x: 35, z: 25 }]) {
      const ix0 = Math.floor((lot.x - 3.4 + HALF) / CELL);
      const ix1 = Math.floor((lot.x + 3.4 + HALF) / CELL);
      const iz0 = Math.floor((lot.z - 2.6 + HALF) / CELL);
      const iz1 = Math.floor((lot.z + 2.6 + HALF) / CELL);
      for (let iz = Math.max(0, iz0); iz <= Math.min(GRID - 1, iz1); iz++) {
        for (let ix = Math.max(0, ix0); ix <= Math.min(GRID - 1, ix1); ix++) {
          const k = idx(ix, iz);
          if (!this.isRiver[k]) this.baseImperv[k] = 1;
        }
      }
    }
  }

  /** 根据绿色屋顶比例，确定性地选取 id 最靠前的一批“可绿化平屋顶” */
  private rebuildGreenRoofs(): void {
    this.roofCap.fill(0);
    const eligible = this.layout.buildings.filter((b) => b.greenEligible).sort((a, b) => a.id - b.id);
    const count = Math.round((this.params.greenRoof / 100) * eligible.length);
    for (let n = 0; n < count; n++) {
      const b = eligible[n];
      const ix0 = Math.max(0, Math.floor((b.x - b.w / 2 + HALF) / CELL));
      const ix1 = Math.min(GRID - 1, Math.floor((b.x + b.w / 2 + HALF) / CELL));
      const iz0 = Math.max(0, Math.floor((b.z - b.d / 2 + HALF) / CELL));
      const iz1 = Math.min(GRID - 1, Math.floor((b.z + b.d / 2 + HALF) / CELL));
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const k = idx(ix, iz);
          if (!this.isRiver[k]) this.roofCap[k] = 0.28; // 屋顶滞水容量（m）
        }
      }
    }
  }

  setParams(patch: Partial<SimParams>): void {
    const prevGreen = this.params.greenRoof;
    this.params = { ...this.params, ...patch };
    if (patch.greenRoof !== undefined && patch.greenRoof !== prevGreen) this.rebuildGreenRoofs();
  }

  logEvent(type: SimEvent['type'], message: string): void {
    this.pushEvent(type, message);
  }

  private pushEvent(type: SimEvent['type'], message: string): void {
    this.events.push({ seq: this.eventSeq++, t: this.t, type, message });
    if (this.events.length > 240) this.events.shift();
  }

  /** 重置到指定参数（默认即“硬化灰城”基线），清空历史与事件 */
  reset(params: SimParams = DEFAULT_PARAMS): void {
    this.params = { ...params };
    this.t = 0;
    this.depth.fill(0);
    this.roofStore.fill(0);
    this.tankVol = this.layout.tanks.map(() => 0);
    this.riverDrainAcc = 0;
    this.riverStage = RIVER_BASE;
    this.flags = { rain: false, flood500: false, flood2000: false, traf80: false, traf50: false, energy120: false };
    this.eventSeq = 0;
    this.events = [];
    this.history = [];
    this.rebuildGreenRoofs();
    // 河道初始水深 = 正常水位 - 河底高程
    for (let k = 0; k < N; k++) {
      if (this.isRiver[k]) this.depth[k] = RIVER_BASE - RIVER_BED;
    }
    this.metrics = this.computeMetrics(0);
    this.history.push(this.cloneFrame());
    this.pushEvent('system', '场景已重置为默认参数：晴日、硬化地表为主');
  }

  private cloneFrame(): Frame {
    return {
      t: this.t,
      rain: this.params.rain,
      depths: Float32Array.from(this.depth),
      riverLevel: this.metrics.riverLevel,
      tankLevels: this.tankVol.slice(0, this.params.tanks),
      m: { ...this.metrics }
    };
  }

  get latestFrame(): Frame {
    return this.history[this.history.length - 1];
  }

  getFrameAt(i: number): Frame {
    const k = Math.max(0, Math.min(this.history.length - 1, i));
    return this.history[k];
  }

  captureSnapshot(label: string): Snapshot {
    return { label, params: { ...this.params }, frame: this.cloneFrame() };
  }

  /** 推进一个固定步长 */
  step(dt: number = DT): Frame {
    const p = this.params;
    const rainDepthPerSec = Math.pow(p.rain / 100, 1.05) * RAIN_RATE; // 夸张化的沙盘雨强
    const rainAdd = rainDepthPerSec * dt;
    let sewerVolume = 0;  // 本步管网/雨水口实际收集并排入河道的体积（m³）

    // 1) 降雨 + 绿色屋顶截留
    for (let k = 0; k < N; k++) {
      if (this.isRiver[k]) {
        // 河面直接承接降雨
        this.depth[k] += rainAdd;
        continue;
      }
      if (rainAdd > 0) {
        let q = rainAdd;
        if (this.roofCap[k] > 0) {
          const room = this.roofCap[k] - this.roofStore[k];
          const captured = Math.min(q, Math.max(0, room));
          this.roofStore[k] += captured;
          q -= captured;
        }
        this.depth[k] += q;
      }
      // 屋顶滞水缓慢释放（延缓洪峰：绿色屋顶的蓄滞水在整场降雨中只缓慢回排）
      if (this.roofStore[k] > 0) {
        const rel = Math.min(this.roofStore[k], (0.0012 + this.roofStore[k] * 0.012) * dt);
        this.roofStore[k] -= rel;
        this.depth[k] += rel;
      }
    }

    // 2) 下渗：透水铺装显著提高硬化地面下渗；区域不透水率参数整体抑制下渗。
    // 不透水率滑块通过 infilScale 同时作用于道路与街区单元：硬化率越高，
    // 下渗越弱、道路平衡水深越深（“不透水率↑ → 径流↑ → 积水↑”）。
    const infilScale = Math.max(0.15, 2.4 - 2.1 * (p.impervious / 100));
    for (let k = 0; k < N; k++) {
      if (this.isRiver[k] || this.isBuilding[k]) continue; // 河面与屋面不做土壤下渗
      const imperv = this.baseImperv[k];
      const rate = (imperv >= 0.9
        ? (p.permeable ? 0.014 : 0.004)
        : (p.permeable ? 0.018 : 0.0072)) * infilScale;
      const loss = Math.min(this.depth[k], rate * dt);
      this.depth[k] -= loss;
    }

    // 2.5) 道路雨水口 + 建筑屋面雨水斗 → 市政管网。采用线性水库出流：
    // 排水量与当前水深成正比（水深越大，参与进水的雨水口越多），因此暴雨时
    // 道路会在“降雨−下渗−管网”平衡水深附近形成稳定积水，而海绵措施（透水铺装
    // 提高下渗）可以把平衡水深拉回通行阈值以下。收集水量计入“管网径流”指标并
    // 演算为河道水位，形成“地表径流 → 管网径流 → 河流水位”的可见因果链。
    {
      // 降雨停止后管网仍继续排除路面积水，因此该步不依赖 p.rain>0。
      const roadFrac = Math.min(1, ROAD_DRAIN_K * dt);
      const roofFrac = Math.min(1, ROOF_DRAIN_K * dt);
      for (let k = 0; k < N; k++) {
        let frac = 0;
        if (this.isRoad[k]) frac = roadFrac;
        else if (this.isBuilding[k]) frac = roofFrac;
        if (frac === 0) continue;
        const remove = this.depth[k] * frac;
        if (remove <= 0) continue;
        this.depth[k] -= remove;
        sewerVolume += remove * CELL * CELL;
      }
    }

    // 3) 调蓄池：从周边汇水单元主动取水入池（削峰）
    for (let ti = 0; ti < p.tanks; ti++) {
      const tank = this.layout.tanks[ti];
      const cap = tank.capacity;
      let room = cap - this.tankVol[ti];
      if (room <= 0.001) continue;
      const radius = 3.4;
      const ix0 = Math.max(0, Math.floor((tank.x - radius + HALF) / CELL));
      const ix1 = Math.min(GRID - 1, Math.floor((tank.x + radius + HALF) / CELL));
      const iz0 = Math.max(0, Math.floor((tank.z - radius + HALF) / CELL));
      const iz1 = Math.min(GRID - 1, Math.floor((tank.z + radius + HALF) / CELL));
      const maxFill = 7.5 * dt; // 进水口限流
      let filled = 0;
      for (let iz = iz0; iz <= iz1 && filled < maxFill; iz++) {
        for (let ix = ix0; ix <= ix1 && filled < maxFill; ix++) {
          const k = idx(ix, iz);
          if (this.isRiver[k] || this.depth[k] <= 0.02) continue;
          const cx = -HALF + (ix + 0.5) * CELL;
          const cz = -HALF + (iz + 0.5) * CELL;
          if (Math.hypot(cx - tank.x, cz - tank.z) > radius) continue;
          const want = Math.min(this.depth[k] * 0.5, (maxFill - filled) / (CELL * CELL), room / (CELL * CELL));
          if (want <= 0) continue;
          this.depth[k] -= want;
          const vol = want * CELL * CELL;
          this.tankVol[ti] += vol;
          filled += vol;
          room -= vol;
        }
      }
    }

    // 4) 坡向汇流（确定性双向扩散，两个子步保证稳定）
    const sub = dt / 2;
    for (let pass = 0; pass < 2; pass++) {
      // 横向边
      for (let iz = 0; iz < GRID; iz++) {
        for (let ix = 0; ix < GRID - 1; ix++) {
          const a = idx(ix, iz);
          const b = idx(ix + 1, iz);
          this.exchange(a, b, sub, p.impervious);
        }
      }
      // 纵向边
      for (let iz = 0; iz < GRID - 1; iz++) {
        for (let ix = 0; ix < GRID; ix++) {
          const a = idx(ix, iz);
          const b = idx(ix, iz + 1);
          this.exchange(a, b, sub, p.impervious);
        }
      }
    }

    // 5) 河道作为下游出流边界：物理河道网格通过闸泵出流始终贴近基流水深，
    // 陆地汇流（exchange）可以排入河道，但河道不向城区倒灌（见 exchange）。
    // 管网收集的水量经“汇流演算”驱动一个滞后的河道水位状态，用于指标与水面渲染。
    this.riverDrainAcc += dt;
    const riverBaseDepth = RIVER_BASE - RIVER_BED;
    let riverSum = 0;
    for (let k = 0; k < N; k++) {
      if (this.isRiver[k]) {
        const excess = Math.max(0, this.depth[k] - riverBaseDepth);
        const outflow = Math.min(this.depth[k], (RIVER_OUT_BASE + RIVER_OUT_K * excess) * dt);
        this.depth[k] -= outflow;
        riverSum += this.depth[k];
      }
    }
    const riverDepthAvg = riverSum / Math.max(1, this.riverCount);
    if (riverDepthAvg < riverBaseDepth) {
      const top = (riverBaseDepth - riverDepthAvg) * Math.min(1, dt * 0.5);
      for (let k = 0; k < N; k++) if (this.isRiver[k]) this.depth[k] += top;
    }

    this.t += dt;
    // “管网径流”只统计雨水口/雨水斗实际收集的水量：海绵措施让雨水就地下渗/
    // 滞蓄时，管网径流与河道水位应同步下降，而不是用降雨总量兜底。
    const runoffRate = sewerVolume / dt;
    // 河道水位对管网洪峰做一阶滞后响应：涨水快、退水慢由统一时间常数近似
    const stageTarget = RIVER_BASE + Math.min(1.5, runoffRate * RIVER_STAGE_K);
    const stageAlpha = Math.min(1, dt / RIVER_STAGE_LAG);
    this.riverStage += (stageTarget - this.riverStage) * stageAlpha;
    this.metrics = this.computeMetrics(runoffRate);
    this.history.push(this.cloneFrame());
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.detectEvents();
    return this.latestFrame;
  }

  /** 相邻单元交换水量：坡度越大、地表越不透水，汇流越快 */
  private exchange(a: number, b: number, dt: number, impervPct: number): void {
    // 简化堤防：河道只承接陆地汇流，不向城区倒灌（河道高水位通过水位指标/渲染表达）
    if (this.isRiver[a] || this.isRiver[b]) {
      const r = this.isRiver[a] ? a : b;
      const land = r === a ? b : a;
      const headLand = this.terrain[land] + this.depth[land];
      const headRiver = this.terrain[r] + this.depth[r];
      if (headLand <= headRiver + 1e-5) return;
      const k = EXCHANGE_BASE + EXCHANGE_COEF * ((0.9 + this.runoffCoef(land, impervPct / 100)) / 2);
      const flow = Math.min(k * dt * (headLand - headRiver), this.depth[land]);
      if (flow > 0) {
        this.depth[land] -= flow;
        this.depth[r] += flow;
      }
      return;
    }
    const sa = this.terrain[a] + this.depth[a];
    const sb = this.terrain[b] + this.depth[b];
    const diff = sa - sb;
    if (Math.abs(diff) < 1e-5) return;
    const hi = diff > 0 ? a : b;
    const lo = diff > 0 ? b : a;
    const p = impervPct / 100;
    const coefA = this.isRiver[a] ? 0.9 : this.runoffCoef(a, p);
    const coefB = this.isRiver[b] ? 0.9 : this.runoffCoef(b, p);
    const k = EXCHANGE_BASE + EXCHANGE_COEF * ((coefA + coefB) / 2);
    let flow = k * dt * Math.abs(diff);
    flow = Math.min(flow, this.depth[hi]); // 守恒：不能拿走比现有水深更多的水
    if (flow > 0) {
      this.depth[hi] -= flow;
      this.depth[lo] += flow;
    }
  }

  private runoffCoef(k: number, p: number): number {
    const b = this.baseImperv[k];
    // 不透水比例参数对硬化/透水单元分别生效，整体单调
    return Math.min(1, 0.1 + b * (0.28 + 0.72 * p) + (1 - b) * 0.22 * p);
  }

  private computeMetrics(runoffRate = 0): Metrics {
    let floodArea = 0;
    let maxDepth = 0;
    let trafSum = 0;
    let trafCount = 0;
    for (let iz = 0; iz < GRID; iz++) {
      for (let ix = 0; ix < GRID; ix++) {
        const k = idx(ix, iz);
        const d = this.depth[k];
        // 河道与建筑 footprint 不计入“城市积水面积”：建筑网格上的是屋顶产流，
        // 视觉上也被楼体遮挡；积水指标只统计真实地面（道路/街区/低洼绿地）。
        if (this.isRiver[k] || this.isBuilding[k]) continue;
        // 与渲染端 VISIBLE_DEPTH 对齐：只统计肉眼可见（≥8cm）的积水
        if (d > 0.08) floodArea += CELL * CELL;
        if (d > maxDepth) maxDepth = d;
        if (this.isRoad[k]) {
          const waterSlow = Math.max(0, d - 0.045) * 3.0;
          const rainSlow = (this.params.rain / 100) * 0.06;
          const factor = Math.max(0.12, 1 - waterSlow - rainSlow);
          trafSum += factor * 100;
          trafCount++;
        }
      }
    }
    const traffic = trafCount > 0 ? trafSum / trafCount : 100;
    const tankStored = this.tankVol.slice(0, this.params.tanks).reduce((s, v) => s + v, 0);
    // 指标/渲染使用汇流演算后的河道水位（物理河道网格仅承担出流边界）
    const riverLevel = this.riverStage;

    // 能耗：拥堵损失 + 排涝泵送 - 绿色屋顶/透水铺装的降温与减负
    const congestion = (100 - traffic) * 1.55;
    const pumping = (floodArea / 10000) * 14 + tankStored * 0.02;
    const saving = (this.params.greenRoof / 100) * 7 + (this.params.permeable ? 2.5 : 0);
    const energy = Math.max(58, 100 + congestion + pumping - saving);

    return {
      t: this.t,
      floodArea,
      maxDepth,
      traffic,
      energy,
      riverLevel,
      runoff: runoffRate,
      tankStored
    };
  }

  private riverAverageDepth(): number {
    let sum = 0;
    let n = 0;
    for (let k = 0; k < N; k++) {
      if (this.isRiver[k]) { sum += this.depth[k]; n++; }
    }
    return n > 0 ? sum / n : RIVER_BASE - RIVER_BED;
  }

  /** 关键阈值跨越时写入中文事件，驱动右侧事件流与因果链高亮 */
  private detectEvents(): void {
    const m = this.metrics;
    const p = this.params;
    if (p.rain > 5 && !this.flags.rain) {
      this.flags.rain = true;
      this.pushEvent('rain', `降雨开始（强度 ${p.rain}%）：雨水落到屋顶、道路与绿地`);
    }
    if (p.rain <= 5 && this.flags.rain) {
      this.flags.rain = false;
      this.pushEvent('rain', '降雨减弱/停止，管网与绿地继续消纳积水');
    }
    if (m.floodArea > 500 && !this.flags.flood500) {
      this.flags.flood500 = true;
      this.pushEvent('flood', `低洼处出现明显积水（约 ${(m.floodArea / 10000).toFixed(2)} 万㎡），积水颜色随水深加深`);
    }
    if (m.floodArea > 2000 && !this.flags.flood2000) {
      this.flags.flood2000 = true;
      this.pushEvent('flood', `积水范围扩大到 ${(m.floodArea / 10000).toFixed(2)} 万㎡，滨河低洼点风险较高`);
    }
    if (m.floodArea <= 300) { this.flags.flood500 = false; this.flags.flood2000 = false; }

    if (m.traffic < 80 && !this.flags.traf80) {
      this.flags.traf80 = true;
      this.pushEvent('traffic', `道路积水超过通行阈值，平均通行效率降至 ${m.traffic.toFixed(0)}%，车辆明显减速`);
    }
    if (m.traffic < 50 && !this.flags.traf50) {
      this.flags.traf50 = true;
      this.pushEvent('traffic', `部分道路严重积水，通行效率仅 ${m.traffic.toFixed(0)}%，出现拥堵`);
    }
    if (m.traffic >= 85) { this.flags.traf80 = false; this.flags.traf50 = false; }

    if (m.energy > 120 && !this.flags.energy120) {
      this.flags.energy120 = true;
      this.pushEvent('energy', `拥堵与排涝泵送使区域能耗指数升至 ${m.energy.toFixed(0)}，海绵措施可同时减排`);
    }
    if (m.energy < 112) this.flags.energy120 = false;
  }

  /** 自检用：对一段固定操作序列跑一遍，返回可比较的校验值 */
  static runDeterministicScript(): { checksum: string; final: Metrics; sampled: number[] } {
    const sim = new Simulation();
    sim.reset({ rain: 85, impervious: 82, greenRoof: 10, tanks: 0, permeable: false });
    for (let i = 0; i < 180; i++) sim.step();
    sim.setParams({ impervious: 52, greenRoof: 72, tanks: 4, permeable: true });
    for (let i = 0; i < 180; i++) sim.step();
    const sampled: number[] = [];
    for (let i = 0; i < sim.history.length; i += 30) {
      const f = sim.history[i];
      sampled.push(
        Math.round(f.m.floodArea * 100) / 100,
        Math.round(f.m.maxDepth * 1000) / 1000,
        Math.round(f.m.traffic * 100) / 100,
        Math.round(f.m.energy * 100) / 100,
        Math.round(f.riverLevel * 1000) / 1000
      );
    }
    // 对最终网格水深做间隔采样哈希
    let h = 2166136261 >>> 0;
    const d = sim.latestFrame.depths;
    for (let i = 0; i < d.length; i += 7) {
      const v = Math.round(d[i] * 1000);
      h = Math.imul(h ^ (v & 255), 16777619);
      h = Math.imul(h ^ ((v >> 8) & 255), 16777619);
    }
    const final = { ...sim.metrics };
    return { checksum: (h >>> 0).toString(16), final, sampled };
  }
}

export { DT as STEP_DT, HISTORY_LIMIT, WORLD };
