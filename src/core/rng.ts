// 固定种子伪随机：整个 Demo 的程序化生成与模拟都走这里，保证可复现。

/** mulberry32 —— 小巧、快速、确定性的 32bit PRNG */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 字符串/数字混合哈希为 uint32 种子 */
export function hashSeed(...parts: (string | number)[]): number {
  const str = parts.join('|');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export type Rng = () => number;

/** [min,max) 浮点 */
export function range(rng: Rng, min: number, max: number): number {
  return min + rng() * (max - min);
}

/** [min,max] 整数 */
export function intRange(rng: Rng, min: number, max: number): number {
  return Math.floor(range(rng, min, max + 1));
}

/** 从数组中取一项 */
export function pick<T>(rng: Rng, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}
