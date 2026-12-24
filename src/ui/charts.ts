// 30 秒趋势火花线：在单个 Canvas 上绘制 5 条归一化曲线。
// 每帧重绘但不分配长期对象；数据直接读取 Simulation.history。
import type { Frame } from '../sim/Simulation';

interface SeriesDef {
  key: string;
  color: string;
  /** 把指标归一化到 0..1 */
  norm: (f: Frame) => number;
}

// 固定量程：避免自适应缩放在回放时造成“曲线跳动”，也便于跨次对比
const SERIES: SeriesDef[] = [
  { key: 'flood', color: '#38bdf8', norm: (f) => Math.min(1, f.m.floodArea / 10000 / 0.7) },
  { key: 'depth', color: '#f59e0b', norm: (f) => Math.min(1, f.m.maxDepth / 1.0) },
  { key: 'traffic', color: '#34d399', norm: (f) => Math.min(1, f.m.traffic / 100) },
  { key: 'energy', color: '#f87171', norm: (f) => Math.min(1, Math.max(0, (f.m.energy - 55) / 110)) },
  { key: 'river', color: '#a78bfa', norm: (f) => Math.min(1, Math.max(0, (f.riverLevel - 0.15) / 2.3)) }
];

export function drawSparkline(canvas: HTMLCanvasElement, history: Frame[], cursor = -1): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 440;
  const cssH = canvas.clientHeight || 180;
  const pw = Math.round(cssW * dpr);
  const ph = Math.round(cssH * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = cssW;
  const H = cssH;
  ctx.clearRect(0, 0, W, H);

  // 网格
  ctx.strokeStyle = 'rgba(148,197,255,0.10)';
  ctx.lineWidth = 1;
  ctx.font = '9px "Cascadia Code", Consolas, monospace';
  ctx.fillStyle = 'rgba(157,183,201,0.75)';
  for (let g = 0; g <= 4; g++) {
    const y = 8 + ((H - 22) * g) / 4;
    ctx.beginPath();
    ctx.moveTo(26, y);
    ctx.lineTo(W - 8, y);
    ctx.stroke();
    ctx.fillText(`${100 - g * 25}`, 4, y + 3);
  }

  const n = history.length;
  if (n < 2) return;
  const padL = 28;
  const padR = 8;
  const top = 8;
  const bottom = H - 14;
  const plotW = W - padL - padR;
  const plotH = bottom - top;
  const xAt = (i: number): number => padL + (i / Math.max(1, n - 1)) * plotW;
  const yAt = (v: number): number => bottom - v * plotH;

  // 时间轴两端标签
  ctx.fillStyle = 'rgba(157,183,201,0.6)';
  ctx.fillText('-30s', padL, H - 3);
  ctx.fillText('现在', W - 26, H - 3);

  for (const s of SERIES) {
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const v = s.norm(history[i]);
      const x = xAt(i);
      const y = yAt(v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.7;
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.92;
    ctx.stroke();
    // 末端点
    const lastV = s.norm(history[n - 1]);
    ctx.beginPath();
    ctx.arc(xAt(n - 1), yAt(lastV), 2.2, 0, Math.PI * 2);
    ctx.fillStyle = s.color;
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 回放游标
  if (cursor >= 0 && cursor < n) {
    const x = xAt(cursor);
    ctx.strokeStyle = 'rgba(234,247,255,0.75)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(x, yAt(SERIES[0].norm(history[cursor])), 3.4, 0, Math.PI * 2);
    ctx.fillStyle = '#eaf7ff';
    ctx.fill();
  }
}
