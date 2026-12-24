/* 临时数值调参脚本：用 rolldown 打包后在 Node 直接跑，不进浏览器截图回路。 */
import { Simulation, STEP_DT } from '../src/sim/Simulation';
import { GRID, CELL } from '../src/sim/layout';

const HEAVY = { rain: 85, impervious: 82, greenRoof: 10, tanks: 0, permeable: false };
const SPONGE = { rain: 85, impervious: 52, greenRoof: 72, tanks: 4, permeable: true };

interface Priv {
  depth: Float32Array;
  isRoad: Uint8Array;
  isBuilding: Uint8Array;
  isRiver: Uint8Array;
}
function priv(sim: Simulation): Priv {
  return sim as unknown as Priv;
}

function stats(sim: Simulation): string {
  const { depth: d, isRoad, isBuilding, isRiver } = priv(sim);
  const a = CELL * CELL;
  let volLand = 0, roadWet = 0, roadN = 0, roadDepthSum = 0;
  let c05 = 0, c15 = 0, ground = 0;
  for (let i = 0; i < d.length; i++) {
    if (isRiver[i]) continue;
    volLand += d[i] * a;
    if (isBuilding[i]) continue;
    ground++;
    if (d[i] > 0.05) c05++;
    if (d[i] > 0.15) c15++;
    if (isRoad[i]) {
      roadN++;
      roadDepthSum += d[i];
      if (d[i] > 0.06) roadWet++;
    }
  }
  const m = sim.metrics;
  return `t=${m.t.toFixed(0).padStart(2)} 积水${(m.floodArea / 10000).toFixed(3)}万㎡ ` +
    `最深${m.maxDepth.toFixed(2)} 交通${m.traffic.toFixed(0).padStart(3)}% ` +
    `能耗${m.energy.toFixed(0).padStart(3)} 河${m.riverLevel.toFixed(2)} ` +
    `径流${m.runoff.toFixed(0).padStart(3)} 蓄水${m.tankStored.toFixed(0).padStart(3)} | ` +
    `陆面蓄水${volLand.toFixed(0).padStart(4)}m³ 道路均深${(roadDepthSum / Math.max(1, roadN)).toFixed(3)} ` +
    `淹路${roadWet}/${roadN} >5cm格${c05} >15cm格${c15}`;
}

const step = (sim: Simulation, n: number): void => { for (let i = 0; i < n; i++) sim.step(STEP_DT); };

console.log('=== HEAVY 时间序列（每 2s）===');
const s1 = new Simulation();
s1.reset({ ...HEAVY });
for (let t = 2; t <= 60; t += 2) {
  step(s1, 20);
  console.log(stats(s1));
}

console.log('\n=== 22s HEAVY → SPONGE 恢复序列（每 2s）===');
const s2 = new Simulation();
s2.reset({ ...HEAVY });
step(s2, 220);
console.log('BEFORE', stats(s2));
s2.setParams({ ...SPONGE });
for (let t = 2; t <= 30; t += 2) {
  step(s2, 20);
  console.log(`+${t < 10 ? '0' : ''}${t}s`, stats(s2));
}

console.log('\n=== 自检脚本序列 ===');
const r = Simulation.runDeterministicScript();
console.log('checksum', r.checksum);
console.log('final', JSON.stringify(r.final));
console.log('GRID', GRID, 'CELL', CELL.toFixed(4));
