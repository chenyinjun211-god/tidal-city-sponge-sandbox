// 数据导出：参数 JSON / 指标历史 CSV / 事件 JSONL，全部在浏览器本地生成下载。
import type { SimParams, Frame, SimEvent } from '../sim/Simulation';

function download(filename: string, content: string, mime: string): void {
  const blob = new Blob(['﻿' + content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 稍后回收，确保下载已开始
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function stamp(): string {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function exportParamsJSON(params: SimParams, extra?: Record<string, unknown>): void {
  const payload = {
    app: '潮汐城市：可回溯的海绵城市沙盘',
    seed: 20261223,
    exportedAt: new Date().toISOString(),
    params,
    ...extra
  };
  download(`潮汐城市-参数-${stamp()}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
}

export function exportMetricsCSV(history: Frame[]): void {
  const header = [
    'time_s',
    'flood_area_m2',
    'flood_area_wan_m2',
    'max_depth_m',
    'traffic_efficiency_pct',
    'energy_index',
    'river_level_m',
    'runoff_m3s',
    'tank_stored_m3'
  ];
  const rows = history.map((f) => [
    f.t.toFixed(1),
    f.m.floodArea.toFixed(2),
    (f.m.floodArea / 10000).toFixed(4),
    f.m.maxDepth.toFixed(3),
    f.m.traffic.toFixed(2),
    f.m.energy.toFixed(2),
    f.m.riverLevel.toFixed(3),
    f.m.runoff.toFixed(3),
    f.m.tankStored.toFixed(2)
  ]);
  const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
  download(`潮汐城市-指标-${stamp()}.csv`, csv, 'text/csv;charset=utf-8');
}

export function exportEventsJSONL(events: SimEvent[]): void {
  const jsonl = events
    .map((e) => JSON.stringify({ seq: e.seq, t: Number(e.t.toFixed(2)), type: e.type, message: e.message }))
    .join('\n');
  download(`潮汐城市-事件-${stamp()}.jsonl`, jsonl, 'application/x-ndjson;charset=utf-8');
}
