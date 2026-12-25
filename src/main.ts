// ============================================================
// 潮汐城市 · 应用入口
// 职责：创建确定性模拟与 Three 场景、接线全部 UI 控件、
// 固定步长主循环、30 秒回放、三步演示脚本、分屏对比、
// 确定性自检、数据导出，以及 Puppeteer 关键帧截图模式。
// ============================================================
import './style.css';
import {
  Simulation,
  DEFAULT_PARAMS,
  STEP_DT,
  type SimParams,
  type Frame,
  type Snapshot
} from './sim/Simulation';
import { SceneManager } from './three/SceneManager';
import { drawSparkline } from './ui/charts';
import { exportParamsJSON, exportMetricsCSV, exportEventsJSONL } from './ui/exporter';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少必需的 DOM 元素：#${id}`);
  return el as T;
};

// ------------------------------------------------------------
// 启动失败兜底：WebGL 不可用或初始化异常时给出可操作提示，
// 避免 #loading 永久停留；同时通知截图脚本的错误钩子。
// ------------------------------------------------------------
function showFatalError(err: unknown): void {
  console.error('[潮汐城市] 启动失败：', err);
  const overlay = document.getElementById('fatal-error');
  const detail = overlay?.querySelector<HTMLElement>('.fatal-detail');
  const loading = document.getElementById('loading');
  if (detail) {
    detail.textContent = err instanceof Error ? (err.stack ?? err.message) : String(err);
  }
  if (loading) loading.style.display = 'none';
  if (overlay) overlay.classList.add('show');
  const w = window as unknown as { __SHOT_ERROR__?: string };
  w.__SHOT_ERROR__ = err instanceof Error ? err.message : String(err);
}

// 启动完成前的未捕获错误 / Promise 异常也走统一兜底；
// 启动完成后（__APP_READY__）不再用全屏遮罩打断正常演示。
window.addEventListener('error', (e) => {
  if ((window as unknown as { __APP_READY__?: boolean }).__APP_READY__ !== true) {
    showFatalError(e.error ?? e.message);
  }
});
window.addEventListener('unhandledrejection', (e) => {
  if ((window as unknown as { __APP_READY__?: boolean }).__APP_READY__ !== true) {
    showFatalError(e.reason);
  }
});
document.getElementById('fatal-reload')?.addEventListener('click', () => window.location.reload());

// ------------------------------------------------------------
// 启动核心
// ------------------------------------------------------------
const sim = new Simulation();
const viewport = $('viewport');
let scene: SceneManager;
try {
  scene = new SceneManager(viewport, sim);
} catch (err) {
  showFatalError(err);
  throw err;
}

const qualityBadge = $<HTMLSpanElement>('quality-badge');
const Q_NAMES = ['高', '均衡', '流畅'];
qualityBadge.textContent = `画质：${Q_NAMES[scene.quality] ?? '高'}`;
scene.onQualityChange = (label) => {
  qualityBadge.textContent = `画质：${label.replace('画质', '')}`;
};

// ------------------------------------------------------------
// DOM 引用
// ------------------------------------------------------------
const slRain = $<HTMLInputElement>('sl-rain');
const slImp = $<HTMLInputElement>('sl-imp');
const slGreen = $<HTMLInputElement>('sl-green');
const slTank = $<HTMLInputElement>('sl-tank');
const ckPerm = $<HTMLInputElement>('ck-perm');
const valRain = $('val-rain');
const valImp = $('val-imp');
const valGreen = $('val-green');
const valTank = $('val-tank');
const btnWeather = $<HTMLButtonElement>('btn-weather');

const btnDemo = $<HTMLButtonElement>('btn-demo');
const btnRain = $<HTMLButtonElement>('btn-rain');
const btnIntervene = $<HTMLButtonElement>('btn-intervene');
const btnCompare = $<HTMLButtonElement>('btn-compare');
const btnSnapshot = $<HTMLButtonElement>('btn-snapshot');
const btnExitCompare = $<HTMLButtonElement>('btn-exit-compare');

const mFlood = $('m-flood');
const mDepth = $('m-depth');
const mTraffic = $('m-traffic');
const mEnergy = $('m-energy');
const mRiver = $('m-river');
const mRunoff = $('m-runoff');
const mTank = $('m-tank');
const barFlood = $<HTMLElement>('bar-flood');
const barTraffic = $<HTMLElement>('bar-traffic');
const barEnergy = $<HTMLElement>('bar-energy');
const cardFlood = $('m-flood-card');
const cardDepth = $('m-depth-card');
const cardTraffic = $('m-traffic-card');
const cardEnergy = $('m-energy-card');
const chainList = $<HTMLOListElement>('chain-list');
const chainItems = Array.from(chainList.querySelectorAll<HTMLLIElement>('li[data-k]'));
const spark = $<HTMLCanvasElement>('spark');
const eventLog = $<HTMLUListElement>('event-log');
const selfcheckOut = $<HTMLPreElement>('selfcheck-out');

const btnResetSim = $<HTMLButtonElement>('btn-reset-sim');
const btnPlay = $<HTMLButtonElement>('btn-play');
const btnReplay = $<HTMLButtonElement>('btn-replay');
const speedGroup = $('speed-group');
const tlMode = $('tl-mode');
const tlTime = $('tl-time');
const tlSlider = $<HTMLInputElement>('tl-slider');

const compareOverlay = $('compare-overlay');
const cmpBeforeSub = $('cmp-before-sub');
const cmpAfterSub = $('cmp-after-sub');

const annotationsLayer = $('annotations');
const buildingCard = $('building-card');
const bcClose = $('bc-close');
const bcName = $('bc-name');
const bcBody = $('bc-body');
const toastEl = $('toast');
const loadingEl = $('loading');
const btnChrome = $<HTMLButtonElement>('btn-chrome');

// 窄屏（≤1024px）抽屉控件；桌面端由 CSS 隐藏，不参与布局
const panelLeft = $('panel-left');
const panelRight = $('panel-right');
const fabLeft = $<HTMLButtonElement>('fab-left');
const fabRight = $<HTMLButtonElement>('fab-right');
const panelScrim = $('panel-scrim');
const mobileQuery = window.matchMedia('(max-width: 1024px)');

function closeMobilePanels(): void {
  panelLeft.classList.remove('open');
  panelRight.classList.remove('open');
  panelScrim.classList.remove('show');
  fabLeft.setAttribute('aria-expanded', 'false');
  fabRight.setAttribute('aria-expanded', 'false');
}

function toggleMobilePanel(which: 'left' | 'right'): void {
  const target = which === 'left' ? panelLeft : panelRight;
  const other = which === 'left' ? panelRight : panelLeft;
  const fab = which === 'left' ? fabLeft : fabRight;
  const otherFab = which === 'left' ? fabRight : fabLeft;
  const willOpen = !target.classList.contains('open');
  other.classList.remove('open');
  otherFab.setAttribute('aria-expanded', 'false');
  target.classList.toggle('open', willOpen);
  fab.setAttribute('aria-expanded', String(willOpen));
  panelScrim.classList.toggle('show', willOpen);
}

fabLeft.addEventListener('click', () => toggleMobilePanel('left'));
fabRight.addEventListener('click', () => toggleMobilePanel('right'));
panelScrim.addEventListener('click', closeMobilePanels);
// 跨回桌面断点时清理抽屉状态，避免残留 open 影响桌面布局
mobileQuery.addEventListener('change', (e) => {
  if (!e.matches) closeMobilePanels();
});

// ------------------------------------------------------------
// 全局界面状态
// ------------------------------------------------------------
type Mode = 'live' | 'replay';
let mode: Mode = 'live';
let playing = true;
let replayIdx = 0;
let replayPlaying = false;
let speed = 1;
let compareSnapshot: Snapshot | null = null;
let compareActive = false;
let lastRainTarget = 65;
let demoTimers: number[] = [];
let demoRunning = false;
let toastTimer = 0;
let lastEventSignature = '';

const HEAVY_PARAMS: SimParams = { rain: 85, impervious: 82, greenRoof: 10, tanks: 0, permeable: false };
const SPONGE_PARAMS: SimParams = { rain: 85, impervious: 52, greenRoof: 72, tanks: 4, permeable: true };

// ------------------------------------------------------------
// 小工具
// ------------------------------------------------------------
function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

function fmtTime(t: number): string {
  const tt = Math.max(0, t);
  const m = Math.floor(tt / 60);
  const s = Math.floor(tt % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function setSliderFill(input: HTMLInputElement): void {
  const min = Number(input.min);
  const max = Number(input.max);
  const pct = ((Number(input.value) - min) / (max - min)) * 100;
  input.style.setProperty('--fill', `${clamp(pct, 0, 100)}%`);
}

// HUD 约 10Hz 刷新：缓存上次写入值，数值未变化时跳过 DOM 写入与样式失效
const hudTextCache = new WeakMap<HTMLElement, string>();
const hudWidthCache = new WeakMap<HTMLElement, string>();
function setHudText(el: HTMLElement, value: string): void {
  if (hudTextCache.get(el) !== value) {
    hudTextCache.set(el, value);
    el.textContent = value;
  }
}
function setHudWidth(el: HTMLElement, value: string): void {
  if (hudWidthCache.get(el) !== value) {
    hudWidthCache.set(el, value);
    el.style.width = value;
  }
}

function toast(message: string, kind: '' | 'good' | 'warn' = ''): void {
  window.clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.className = kind;
  toastEl.hidden = false;
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 3200);
}

function describeParams(p: SimParams): string {
  return `雨强 ${p.rain}% · 硬化 ${p.impervious}% · 绿顶 ${p.greenRoof}% · 调蓄池 ${p.tanks} 座 · 透水铺装 ${p.permeable ? '开' : '关'}`;
}

// ------------------------------------------------------------
// 控件 ↔ 参数同步
// ------------------------------------------------------------
function syncControls(): void {
  const p = sim.params;
  slRain.value = String(p.rain);
  slImp.value = String(p.impervious);
  slGreen.value = String(p.greenRoof);
  slTank.value = String(p.tanks);
  ckPerm.checked = p.permeable;
  valRain.textContent = `${p.rain}%`;
  valImp.textContent = `${p.impervious}%`;
  valGreen.textContent = `${p.greenRoof}%`;
  valTank.textContent = `${p.tanks} 座`;
  setSliderFill(slRain);
  setSliderFill(slImp);
  setSliderFill(slGreen);
  setSliderFill(slTank);
  btnWeather.classList.toggle('active', p.rain > 0);
  btnWeather.textContent = p.rain > 0 ? '🌧 切换晴天' : '☀ 切换降雨';
}

function commitParams(patch: Partial<SimParams>): void {
  // 用户手动改参数即接管场景：终止自动演示，避免旧定时器随后覆盖用户操作
  if (demoRunning) {
    clearDemoTimers();
    resetDemoButton();
  }
  exitReplay(true); // 改参数即回到实时，让新参数立刻参与模拟
  sim.setParams(patch);
  syncControls();
}

slRain.addEventListener('input', () => {
  const v = Number(slRain.value);
  valRain.textContent = `${v}%`;
  setSliderFill(slRain);
  if (v > 0) lastRainTarget = v;
  commitParams({ rain: v });
});
slImp.addEventListener('input', () => {
  const v = Number(slImp.value);
  valImp.textContent = `${v}%`;
  setSliderFill(slImp);
  commitParams({ impervious: v });
});
slGreen.addEventListener('input', () => {
  const v = Number(slGreen.value);
  valGreen.textContent = `${v}%`;
  setSliderFill(slGreen);
  commitParams({ greenRoof: v });
});
slTank.addEventListener('input', () => {
  const v = Number(slTank.value);
  valTank.textContent = `${v} 座`;
  setSliderFill(slTank);
  commitParams({ tanks: v });
});
ckPerm.addEventListener('change', () => {
  commitParams({ permeable: ckPerm.checked });
  toast(ckPerm.checked ? '透水铺装已启用：道路与停车场下渗速率提高' : '透水铺装已关闭', 'good');
});

btnWeather.addEventListener('click', () => {
  if (sim.params.rain > 0) {
    commitParams({ rain: 0 });
    toast('已切换为晴天，积水将逐渐退去');
  } else {
    commitParams({ rain: lastRainTarget });
    toast(`已切换为降雨（${lastRainTarget}%）`, 'warn');
  }
});

// ------------------------------------------------------------
// 三步演示流程
// ------------------------------------------------------------
function clearDemoTimers(): void {
  demoTimers.forEach((id) => window.clearTimeout(id));
  demoTimers = [];
}

function resetDemoButton(): void {
  demoRunning = false;
  btnDemo.classList.remove('running');
  btnDemo.textContent = '▶ 一键演示 60 秒因果链';
}

function startDemo(): void {
  if (demoRunning) {
    clearDemoTimers();
    resetDemoButton();
    toast('已停止自动演示，当前场景保留');
    return;
  }
  clearDemoTimers();
  resetCompare(false);
  exitReplay(true);
  demoRunning = true;
  btnDemo.classList.add('running');
  btnDemo.textContent = '⏳ 演示进行中… 点击停止';

  // 0s：干净基线直接进入暴雨情景
  sim.reset({ ...HEAVY_PARAMS });
  syncControls();
  scene.rig.flyTo('pano');
  toast('第 1 步｜暴雨情景：85% 强降雨叠加 82% 硬化地表', 'warn');

  demoTimers.push(window.setTimeout(() => {
    scene.rig.flyTo('river');
    toast('硬化地面快速形成径流，雨水汇入潮鸣河，水位抬升');
  }, 9000));

  demoTimers.push(window.setTimeout(() => {
    scene.rig.flyTo('pano');
  }, 16000));

  demoTimers.push(window.setTimeout(() => {
    // 干预前自动留证，供第 3 步分屏
    compareSnapshot = sim.captureSnapshot('干预前');
    sim.setParams({ ...SPONGE_PARAMS });
    syncControls();
    scene.rig.flyTo('top');
    toast('第 2 步｜海绵干预：绿色屋顶 72% + 调蓄池 4 座 + 透水铺装', 'good');
  }, 22000));

  demoTimers.push(window.setTimeout(() => {
    scene.rig.flyTo('pano');
    toast('屋顶滞留、透水入渗、调蓄削峰共同作用，积水与能耗回落', 'good');
  }, 33000));

  demoTimers.push(window.setTimeout(() => {
    enterCompare();
    toast('第 3 步｜左右分屏：同一暴雨下，干预前 vs 海绵方案', 'good');
  }, 42000));

  demoTimers.push(window.setTimeout(() => {
    resetDemoButton();
  }, 60000));
}
btnDemo.addEventListener('click', startDemo);

btnRain.addEventListener('click', () => {
  clearDemoTimers();
  resetDemoButton();
  resetCompare(false);
  exitReplay(true);
  sim.reset({ ...HEAVY_PARAMS });
  syncControls();
  scene.rig.flyTo('pano');
  toast('已进入暴雨情景：强降雨 + 高比例硬化地表，观察 20 秒积水发展', 'warn');
});

btnIntervene.addEventListener('click', () => {
  // 用户手动干预即接管场景，终止自动演示的后续脚本
  if (demoRunning) {
    clearDemoTimers();
    resetDemoButton();
  }
  // 干预前自动留证，保证「1 暴雨 → 2 干预 → 3 对比」三步闭环
  compareSnapshot = sim.captureSnapshot('干预前');
  exitReplay(true);
  sim.setParams({ ...SPONGE_PARAMS });
  syncControls();
  scene.rig.flyTo('pano');
  cmpBeforeSub.textContent = describeParams(compareSnapshot.params);
  cmpAfterSub.textContent = describeParams(sim.params);
  toast('海绵措施已生效，并已自动记录「干预前」快照，可点击 ③ 分屏对比', 'good');
});

btnSnapshot.addEventListener('click', () => {
  compareSnapshot = sim.captureSnapshot('手动快照');
  cmpBeforeSub.textContent = describeParams(compareSnapshot.params);
  toast('已记录当前画面为「干预前」快照，实施干预后即可分屏对比', 'good');
});

function enterCompare(): void {
  if (!compareSnapshot) {
    toast('缺少「干预前」快照：请先点 ① 暴雨情景，再点 ② 海绵干预', 'warn');
    return;
  }
  compareActive = true;
  compareOverlay.hidden = false;
  btnExitCompare.hidden = false;
  btnCompare.classList.add('active');
  cmpBeforeSub.textContent = describeParams(compareSnapshot.params);
  cmpAfterSub.textContent = describeParams(sim.params);
  exitReplay(true);
  scene.rig.flyTo('pano');
}

function resetCompare(showToast = true): void {
  compareActive = false;
  compareOverlay.hidden = true;
  btnExitCompare.hidden = true;
  btnCompare.classList.remove('active');
  if (showToast) toast('已退出分屏对比');
}

btnCompare.addEventListener('click', () => {
  if (compareActive) resetCompare();
  else enterCompare();
});
btnExitCompare.addEventListener('click', () => resetCompare());

// ------------------------------------------------------------
// 镜头预设
// ------------------------------------------------------------
$('cam-pano').addEventListener('click', () => scene.rig.flyTo('pano'));
$('cam-river').addEventListener('click', () => scene.rig.flyTo('river'));
$('cam-top').addEventListener('click', () => scene.rig.flyTo('top'));
$('cam-street').addEventListener('click', () => {
  scene.rig.flyTo('street');
  toast('街景漫游：沿中轴路自动步行，按住拖动可环视');
});
$('cam-orbit').addEventListener('click', () => {
  scene.rig.exitStreet();
  scene.rig.flyTo('pano');
});

// 沉浸模式
function toggleChrome(): void {
  document.body.classList.toggle('chrome-hidden');
}
btnChrome.addEventListener('click', toggleChrome);
window.addEventListener('keydown', (e) => {
  // 带修饰键的组合键（如 Ctrl+R / Ctrl+S）交给浏览器，不拦截
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  const target = e.target as HTMLElement | null;
  const tag = target?.tagName;
  const typing =
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target?.isContentEditable === true;

  if (e.key === 'h' || e.key === 'H') {
    if (!typing) toggleChrome();
  }

  if (e.code === 'Space' && !typing && tag !== 'BUTTON') {
    e.preventDefault();
    togglePlay();
  }

  // Esc 按层级关闭：建筑信息卡 → 移动抽屉 → 分屏对比
  if (e.key === 'Escape') {
    if (!buildingCard.hidden) {
      buildingCard.hidden = true;
    } else if (panelLeft.classList.contains('open') || panelRight.classList.contains('open')) {
      closeMobilePanels();
    } else if (compareActive) {
      resetCompare();
    }
  }
});

// ------------------------------------------------------------
// 时间轴 / 回放
// ------------------------------------------------------------
function updatePlayButton(): void {
  if (mode === 'replay') {
    btnPlay.textContent = replayPlaying ? '⏸' : '▶';
    btnPlay.title = replayPlaying ? '暂停回放' : '继续回放';
  } else {
    btnPlay.textContent = playing ? '⏸' : '▶';
    btnPlay.title = playing ? '暂停模拟' : '继续模拟';
  }
}

function enterReplay(): void {
  mode = 'replay';
  replayIdx = 0;
  replayPlaying = true;
  tlMode.textContent = '回放最近 30 秒';
  updatePlayButton();
  toast('正在回放最近 30 秒，拖动时间轴可定位任意瞬间');
}

function exitReplay(silent = false): void {
  if (mode !== 'replay' && silent) return;
  mode = 'live';
  replayPlaying = false;
  tlMode.textContent = '实时模拟';
  tlSlider.value = String(sim.history.length - 1);
  updatePlayButton();
}

function togglePlay(): void {
  if (mode === 'replay') {
    if (!replayPlaying && replayIdx >= sim.history.length - 1) replayIdx = 0;
    replayPlaying = !replayPlaying;
  } else {
    playing = !playing;
  }
  updatePlayButton();
}

btnPlay.addEventListener('click', togglePlay);
btnReplay.addEventListener('click', enterReplay);
btnResetSim.addEventListener('click', () => {
  // 以当前参数重开一局确定性模拟
  sim.reset({ ...sim.params });
  compareSnapshot = null;
  resetCompare(false);
  exitReplay();
  playing = true;
  updatePlayButton();
  toast('模拟时钟已重置，参数保持不变');
});

speedGroup.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.sp-btn[data-speed]');
  if (!btn) return;
  speed = Number(btn.dataset.speed);
  speedGroup.querySelectorAll('.sp-btn').forEach((b) => b.classList.toggle('active', b === btn));
});

tlSlider.addEventListener('input', () => {
  mode = 'replay';
  replayPlaying = false;
  replayIdx = Number(tlSlider.value);
  tlMode.textContent = '拖动回溯';
  updatePlayButton();
});

// ------------------------------------------------------------
// 导出与自检
// ------------------------------------------------------------
function safeExport(label: string, doExport: () => void, successMsg: string): void {
  try {
    doExport();
    toast(successMsg, 'good');
  } catch (err) {
    console.error(`[潮汐城市] ${label}导出失败：`, err);
    toast(`${label}导出失败，请重试或更换浏览器`, 'warn');
  }
}

$('exp-json').addEventListener('click', () => {
  safeExport('参数 JSON', () => {
    exportParamsJSON(sim.params, {
      当前模拟时间_s: Number(sim.t.toFixed(2)),
      当前指标: sim.metrics
    });
  }, '参数 JSON 已导出');
});
$('exp-csv').addEventListener('click', () => {
  safeExport('指标 CSV', () => exportMetricsCSV(sim.history), `已导出最近 ${sim.history.length} 帧指标 CSV`);
});
$('exp-jsonl').addEventListener('click', () => {
  safeExport('事件 JSONL', () => exportEventsJSONL(sim.events), `已导出 ${sim.events.length} 条事件 JSONL`);
});

function runSelfCheck(): { ok: boolean; runs: unknown[] } {
  const runs = [0, 1, 2].map(() => Simulation.runDeterministicScript());
  const first = runs[0];
  const ok = runs.every(
    (r) => r.checksum === first.checksum && JSON.stringify(r.sampled) === JSON.stringify(first.sampled)
  );
  return {
    ok,
    runs: runs.map((r, i) => ({
      run: i + 1,
      checksum: r.checksum,
      sampled: r.sampled,
      final: r.final
    }))
  };
}

$('btn-selfcheck').addEventListener('click', async () => {
  selfcheckOut.hidden = false;
  selfcheckOut.classList.remove('fail');
  selfcheckOut.textContent = '正在用固定操作序列连续运行 3 次…';
  await new Promise((r) => window.setTimeout(r, 40));
  const res = runSelfCheck();
  (window as unknown as Record<string, unknown>).__SELFCHECK__ = res;
  selfcheckOut.classList.toggle('fail', !res.ok);
  const lines = (res.runs as Array<{ run: number; checksum: string; final: Frame['m'] }>).map((r) => {
    const f = r.final;
    return `第 ${r.run} 次  checksum=${r.checksum}\n` +
      `  末帧：积水 ${(f.floodArea / 10000).toFixed(3)} 万㎡｜水深 ${f.maxDepth.toFixed(3)} m｜` +
      `通行 ${f.traffic.toFixed(1)}%｜能耗 ${f.energy.toFixed(1)}｜河水 ${f.riverLevel.toFixed(3)} m`;
  });
  selfcheckOut.textContent =
    (res.ok ? '✅ 三次运行校验值与关键指标完全一致（确定性通过）\n\n' : '❌ 三次运行结果不一致！\n\n') +
    lines.join('\n');
  toast(res.ok ? '确定性自检通过：3 次运行结果一致' : '自检发现不一致，请查看面板', res.ok ? 'good' : 'warn');
});
(window as unknown as Record<string, unknown>).__runSelfCheck = runSelfCheck;

$('btn-reset').addEventListener('click', () => {
  clearDemoTimers();
  resetDemoButton();
  compareSnapshot = null;
  resetCompare(false);
  exitReplay();
  sim.reset({ ...DEFAULT_PARAMS });
  syncControls();
  scene.rig.flyTo('pano');
  toast('已重置为默认场景：晴日、硬化地表为主', 'good');
});

// ------------------------------------------------------------
// 建筑点击信息卡
// ------------------------------------------------------------
const TYPE_NAMES: Record<string, string> = {
  residential: '居住建筑',
  office: '办公 / 商业建筑',
  civic: '公共建筑'
};

function showBuilding(id: number): void {
  const b = sim.layout.buildings.find((x) => x.id === id);
  if (!b) return;
  bcName.textContent = b.name;
  const roofName = b.roofKind === 2 ? '坡屋顶（瓦面）' : b.roofKind === 1 ? '设备平屋顶' : '平屋顶';
  const rows: Array<[string, string]> = [
    ['建筑类型', TYPE_NAMES[b.type] ?? b.type],
    ['建成年份', `${b.year} 年`],
    ['地上层数', `${b.floors} 层（高约 ${b.h.toFixed(1)} m）`],
    ['屋顶形式', roofName],
    ['绿色屋顶', b.greenEligible ? '具备荷载条件，可铺设' : '坡屋顶 / 设备占满，不适合']
  ];
  bcBody.innerHTML = rows
    .map(([k, v]) => `<div class="bc-row"><span>${k}</span><b>${v}</b></div>`)
    .join('');
  const explain = b.greenEligible
    ? '海绵说明：若为该建筑铺设绿色屋顶，降雨会先被基质与植物滞留，再缓慢释放，可推迟并削减小流域洪峰。'
    : '海绵说明：该建筑以硬质屋顶为主，雨水快速汇入地面径流；可通过周边透水铺装与低洼绿地消纳。';
  const p = document.createElement('p');
  p.className = 'bc-explain';
  p.textContent = explain;
  bcBody.appendChild(p);
  buildingCard.hidden = false;
}
bcClose.addEventListener('click', () => {
  buildingCard.hidden = true;
});

let downX = 0;
let downY = 0;
const canvas = scene.renderer.domElement;
canvas.addEventListener('pointerdown', (e) => {
  downX = e.clientX;
  downY = e.clientY;
});
canvas.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
  const id = scene.pick(e.clientX, e.clientY);
  if (id !== null) showBuilding(id);
  else buildingCard.hidden = true;
});

// ------------------------------------------------------------
// 3D 中文标注（位置每帧由世界坐标投影）
// ------------------------------------------------------------
interface Anno {
  el: HTMLDivElement;
  x: number;
  y: number;
  z: number;
  visible?: () => boolean;
}
const annos: Anno[] = [];

function makeAnno(html: string, cls: string, x: number, y: number, z: number, visible?: () => boolean): void {
  const el = document.createElement('div');
  el.className = `anno ${cls}`;
  const tag = document.createElement('div');
  tag.className = 'anno-tag';
  tag.innerHTML = html; // 内容全部来自本文件常量，无用户输入
  const dot = document.createElement('div');
  dot.className = 'anno-dot';
  el.appendChild(tag);
  el.appendChild(dot);
  annotationsLayer.appendChild(el);
  annos.push({ el, x, y, z, visible });
}

makeAnno('<b>潮鸣河</b> · 承接城市径流', '', 0, 2.0, 10);
for (const low of sim.layout.lowSpots) {
  makeAnno(`<b>${low.name}</b><br>低洼易涝点 · 水深显色`, 'flood', low.x, 1.1, low.z);
}
sim.layout.tanks.forEach((t, i) => {
  makeAnno(`<b>${t.name}</b><br>调蓄 ${t.capacity} m³`, 'good', t.x, 1.4, t.z, () => sim.params.tanks > i);
});

// 标注尺寸缓存：尺寸只在断点/字体就绪后变化，避免每帧读取 offsetWidth/Height 强制布局
const annoSizeCache = new WeakMap<HTMLElement, { halfW: number; h: number }>();
function invalidateAnnoSizeCache(): void {
  for (const a of annos) annoSizeCache.delete(a.el);
}
window.addEventListener('resize', invalidateAnnoSizeCache);
if (document.fonts) {
  void document.fonts.ready.then(() => invalidateAnnoSizeCache());
}

interface LaidAnno {
  a: Anno;
  x: number;
  y: number;
  halfW: number;
  h: number;
}

function updateAnnotations(): void {
  const edge = 6;
  const vw = window.innerWidth;
  const narrow = vw <= 1024;
  // 窄屏顶部让开 FAB/顶栏，底部让开加高的时间轴；桌面保持原有锚点位置
  const topLimit = narrow ? 120 : edge;
  const bottomLimit = narrow ? (vw <= 480 ? 128 : 118) : edge;
  const vh = window.innerHeight;
  const laid: LaidAnno[] = [];

  for (const a of annos) {
    if (a.visible && !a.visible()) {
      a.el.style.display = 'none';
      continue;
    }
    const p = scene.project(a.x, a.y, a.z);
    if (!p.visible) {
      a.el.style.opacity = '0';
      continue;
    }
    a.el.style.display = '';
    a.el.style.opacity = '1';
    let size = annoSizeCache.get(a.el);
    if (!size) {
      size = { halfW: a.el.offsetWidth / 2, h: a.el.offsetHeight };
      annoSizeCache.set(a.el, size);
    }
    // 标注以锚点为中心（translate -50%,-100%），靠近边缘时整体内收，避免被裁切或压住 FAB/时间轴
    const minX = size.halfW + edge;
    const x = Math.min(Math.max(p.x, minX), Math.max(minX, vw - size.halfW - edge));
    const minY = topLimit + size.h;
    const maxY = Math.max(minY, vh - bottomLimit);
    const y = Math.min(Math.max(p.y, minY), maxY);
    laid.push({ a, x, y, halfW: size.halfW, h: size.h });
  }

  // 窄屏相机取景内标注密度高，边缘钳制后可能互相压住；沿竖直方向做少量分离。
  // 仅在窄屏且确实相交时调整，桌面端坐标与历史版本完全一致。
  if (narrow) {
    const gap = 8;
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (let i = 0; i < laid.length; i++) {
        for (let j = i + 1; j < laid.length; j++) {
          const A = laid[i];
          const B = laid[j];
          const overlapX = Math.min(A.x + A.halfW, B.x + B.halfW) - Math.max(A.x - A.halfW, B.x - B.halfW);
          if (overlapX + gap <= 0) continue;
          // 元素矩形顶边 = y - h，底边 = y（CSS translate -100%）
          const overlapY = Math.min(A.y, B.y) - Math.max(A.y - A.h, B.y - B.h);
          if (overlapY + gap <= 0) continue;
          const shift = (overlapY + gap) / 2;
          if (A.y <= B.y) {
            A.y -= shift;
            B.y += shift;
          } else {
            A.y += shift;
            B.y -= shift;
          }
          for (const L of [A, B]) {
            L.y = Math.min(Math.max(L.y, topLimit + L.h), Math.max(topLimit + L.h, vh - bottomLimit));
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  for (const L of laid) {
    L.a.el.style.left = `${L.x}px`;
    L.a.el.style.top = `${L.y}px`;
  }
}

// ------------------------------------------------------------
// HUD 刷新（约 10Hz）
// ------------------------------------------------------------
const CHAIN_ORDER = ['rain', 'runoff', 'river', 'flood', 'traffic', 'energy'];

function updateChain(f: Frame): void {
  const m = f.m;
  let stage = -1;
  if (sim.params.rain > 3) stage = 0;
  if (sim.params.rain > 3 && m.runoff > 0.15) stage = 1;
  if ((sim.params.rain > 3 && m.riverLevel > 0.55) || (sim.params.tanks > 0 && sim.params.rain > 3)) stage = 2;
  if (m.floodArea > 200) stage = 3;
  if (m.traffic < 92) stage = 4;
  if (m.energy > 112) stage = 5;
  chainItems.forEach((li) => {
    const k = li.dataset.k as string;
    const idx = CHAIN_ORDER.indexOf(k);
    li.classList.toggle('active', idx === stage);
    li.classList.toggle('done', stage >= 0 && idx < stage);
  });
}

function renderEventLog(): void {
  const evs = sim.events;
  const sig = `${evs.length}:${evs.length ? evs[evs.length - 1].seq : -1}`;
  if (sig === lastEventSignature) return;
  lastEventSignature = sig;
  const frag = document.createDocumentFragment();
  evs
    .slice(-24)
    .reverse()
    .forEach((e) => {
      const li = document.createElement('li');
      li.className = e.type;
      const t = document.createElement('span');
      t.className = 'et';
      t.textContent = `T+${fmtTime(e.t)}`;
      li.appendChild(t);
      li.appendChild(document.createTextNode(e.message));
      frag.appendChild(li);
    });
  eventLog.replaceChildren(frag);
}

function updateHUD(f: Frame): void {
  const m = f.m;
  const floodWan = m.floodArea / 10000;
  setHudText(mFlood, floodWan.toFixed(2));
  setHudText(mDepth, m.maxDepth.toFixed(2));
  setHudText(mTraffic, String(Math.round(m.traffic)));
  setHudText(mEnergy, String(Math.round(m.energy)));
  setHudText(mRiver, `${m.riverLevel.toFixed(2)} m`);
  setHudText(mRunoff, `${m.runoff.toFixed(1)} m³/s`);
  setHudText(mTank, `${m.tankStored.toFixed(0)} m³`);

  setHudWidth(barFlood, `${clamp((floodWan / 0.7) * 100, 0, 100)}%`);
  setHudWidth(barTraffic, `${clamp(m.traffic, 0, 100)}%`);
  setHudWidth(barEnergy, `${clamp(((m.energy - 55) / 110) * 100, 0, 100)}%`);

  cardFlood.classList.toggle('alert', m.floodArea > 500);
  cardDepth.classList.toggle('alert', m.maxDepth > 0.35);
  cardTraffic.classList.toggle('alert', m.traffic < 75);
  cardTraffic.classList.toggle('good', m.traffic >= 92);
  cardEnergy.classList.toggle('alert', m.energy > 120);

  updateChain(f);
  renderEventLog();

  // 时间轴
  const maxIdx = Math.max(0, sim.history.length - 1);
  tlSlider.max = String(maxIdx);
  if (mode === 'replay') {
    const idx = clamp(Math.floor(replayIdx), 0, maxIdx);
    tlSlider.value = String(idx);
    const base = sim.history[0]?.t ?? 0;
    setHudText(tlTime, `回放 ${fmtTime(f.t - base)} / 00:30`);
  } else {
    tlSlider.value = String(maxIdx);
    setHudText(tlTime, `T+${fmtTime(sim.t)} / 滚动窗口 00:30`);
  }

  drawSparkline(spark, sim.history, mode === 'replay' ? clamp(Math.floor(replayIdx), 0, maxIdx) : -1);
}

// ------------------------------------------------------------
// 截图 / 自动化模式：?shot=panorama|rain|flood|after|compare
// ------------------------------------------------------------
const urlParams = new URLSearchParams(window.location.search);
const shotMode = urlParams.get('shot');
if (urlParams.has('chromeless') || shotMode !== null) {
  document.body.classList.add('chrome-hidden');
}

function runSteps(n: number): void {
  for (let i = 0; i < n; i++) sim.step(STEP_DT);
}

async function setupShot(modeName: string): Promise<void> {
  loadingEl.classList.add('hidden');
  playing = false; // 截图模式冻结模拟时钟，保证画面确定
  try {
    if (modeName === 'panorama') {
      sim.reset({ ...DEFAULT_PARAMS });
      scene.rig.snapTo('pano');
    } else if (modeName === 'rain') {
      sim.reset({ ...HEAVY_PARAMS });
      runSteps(70); // 7 秒：雨幕明显、径流初现
      scene.rig.snapTo('pano');
    } else if (modeName === 'flood') {
      sim.reset({ ...HEAVY_PARAMS });
      runSteps(240); // 24 秒：低洼点积水充分发展
      // 镜头对准南岸低洼绿地（-15, 4.4），让洼地积水与周边道路减速成为画面主体
      scene.rig.setView([-1.5, 19, -11], [-15, 0, 4.5]);
    } else if (modeName === 'after') {
      sim.reset({ ...HEAVY_PARAMS });
      runSteps(200);
      sim.setParams({ ...SPONGE_PARAMS });
      runSteps(300); // 30 秒海绵设施充分发挥作用，积水应明显消退
      scene.rig.snapTo('pano');
    } else if (modeName === 'compare') {
      sim.reset({ ...HEAVY_PARAMS });
      runSteps(220);
      compareSnapshot = sim.captureSnapshot('干预前');
      sim.setParams({ ...SPONGE_PARAMS });
      runSteps(300);
      compareActive = true;
      compareOverlay.hidden = false;
      cmpBeforeSub.textContent = describeParams(compareSnapshot.params);
      cmpAfterSub.textContent = describeParams(sim.params);
      // 半屏宽高比只有 0.8，全景机位需要拉远才能在每侧容纳整座城市
      scene.rig.setView([68, 58, 76], [0, 0, 4]);
    }
    syncControls();
    updateHUD(sim.latestFrame);
    const shotInfo: Record<string, unknown> = { mode: modeName, metrics: { ...sim.metrics } };
    if (compareSnapshot) shotInfo.beforeMetrics = { ...compareSnapshot.frame.m };
    console.log('SHOT_METRICS', JSON.stringify(shotInfo));
  } catch (err) {
    // 截图脚本会读取该标记并失败退出
    (window as unknown as Record<string, unknown>).__SHOT_ERROR__ = String(err);
    console.error('SHOT_SETUP_ERROR', err);
  }
  // 等待若干帧，确保 shader / 阴影 / 标注完成渲染
  await new Promise<void>((resolve) => {
    let n = 0;
    const tick = (): void => {
      n++;
      if (n >= 8) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  (window as unknown as Record<string, unknown>).__SHOT_READY__ = true;
}

// ------------------------------------------------------------
// 主循环：固定步长累加器 + 渲染 + HUD 节流
// ------------------------------------------------------------
let lastNow = performance.now();
let accumulator = 0;
let hudAccum = 0;
let elapsed = 0;

function frame(now: number): void {
  const dt = Math.min(0.05, (now - lastNow) / 1000);
  lastNow = now;
  elapsed += dt;

  scene.rig.update(dt);

  if (mode === 'live') {
    if (playing) {
      accumulator += dt * speed;
      let guard = 0;
      while (accumulator >= STEP_DT && guard < 10) {
        sim.step(STEP_DT);
        accumulator -= STEP_DT;
        guard++;
      }
      if (guard >= 10) accumulator = 0;
    }
  } else if (replayPlaying) {
    replayIdx += dt * 10 * speed; // 历史帧间距 0.1s，10 帧/秒即原速
    const maxIdx = sim.history.length - 1;
    if (replayIdx >= maxIdx) {
      replayIdx = maxIdx;
      replayPlaying = false;
      updatePlayButton();
    }
  }

  const viewFrame: Frame =
    mode === 'replay' ? sim.getFrameAt(clamp(Math.floor(replayIdx), 0, sim.history.length - 1)) : sim.latestFrame;

  scene.render({
    current: { frame: viewFrame, params: sim.params },
    before: compareActive && compareSnapshot ? { frame: compareSnapshot.frame, params: compareSnapshot.params } : null,
    time: elapsed
  });

  updateAnnotations();
  scene.reportFrame(dt);

  hudAccum += dt;
  if (hudAccum >= 0.1) {
    hudAccum = 0;
    updateHUD(viewFrame);
  }

  requestAnimationFrame(frame);
}

// ------------------------------------------------------------
// 启动
// ------------------------------------------------------------
syncControls();
updateHUD(sim.latestFrame);
updatePlayButton();
(window as unknown as Record<string, unknown>).__APP_READY__ = true;
requestAnimationFrame((t) => {
  lastNow = t;
  requestAnimationFrame(frame);
});
window.setTimeout(() => loadingEl.classList.add('hidden'), 600);

if (shotMode) {
  void setupShot(shotMode);
}
