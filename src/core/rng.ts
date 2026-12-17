/**
 * 种子 RNG（计数器型，FR-11）。
 *
 * 设计：roll(i) = mulberry32 风格哈希 f(seed, i)，无内部可变状态——
 * state.rng.calls 就是全部随机状态，任意时刻可从 (seed, calls) 精确重建，
 * 命令日志回放天然一致（禁浮点随机漂移，NFR/风险 R4）。
 */

/** 从 (seed, 第 i 次调用) 派生均匀 [0,1) */
export function rngAt(seed: number, i: number): number {
  let t = (seed ^ 0x9e3779b9) + Math.imul(i + 1, 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** 会话包装：内部只推进 calls（与 state.rng.calls 同步由引擎维护） */
export interface SeededRng {
  seed: number;
  calls: number;
  next(): number;
}

export function createRng(seed: number, startCalls = 0): SeededRng {
  let calls = startCalls;
  return {
    seed,
    get calls() {
      return calls;
    },
    next(): number {
      return rngAt(seed, calls++);
    },
  };
}

/** 掷 1d6 */
export function rollD6(rng: SeededRng): number {
  return 1 + Math.floor(rng.next() * 6);
}
