import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';
import { runHeadless, exemptCommands } from '../src/core/headless.js';
import { loadScenario, scenarioByName } from '../src/core/scenario-loader.js';
import { createRng, rngAt } from '../src/core/rng.js';
import { stateHash, canonicalJson, fnv1a } from '../src/core/hash.js';
import { applyCommand, type EngineContext } from '../src/core/engine.js';
import type { GameState } from '../src/core/state.js';
import { PHASES } from '../src/core/state.js';

const data = loadRulesData();
const barb = scenarioByName(data, '剧本1：巴巴罗萨行动');

describe('种子 RNG（计数器型，可重建）', () => {
  it('createRng 序列 == rngAt(seed, i)（状态仅 seed+calls）', () => {
    const rng = createRng(42);
    const seq = [rng.next(), rng.next(), rng.next()];
    expect(seq).toEqual([rngAt(42, 0), rngAt(42, 1), rngAt(42, 2)]);
  });
  it('同种子重建：从 calls=3 续跑与一次性跑 6 步一致', () => {
    const a = createRng(19410622);
    for (let i = 0; i < 3; i++) a.next();
    const b = createRng(19410622, 3);
    expect([b.next(), b.next(), b.next()]).toEqual([
      rngAt(19410622, 3),
      rngAt(19410622, 4),
      rngAt(19410622, 5),
    ]);
  });
  it('不同种子序列不同（无碰撞抽查）', () => {
    expect(rngAt(1, 0)).not.toBe(rngAt(2, 0));
    expect(rngAt(1, 5)).not.toBe(rngAt(1, 6));
  });
});

describe('FNV-1a 状态哈希', () => {
  it('键序无关：同内容不同插入序 → 同哈希', () => {
    const a = { x: 1, y: { b: 2, a: [1, { z: 3, w: 4 }] } };
    const b = { y: { a: [1, { w: 4, z: 3 }], b: 2 }, x: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(stateHash(a)).toBe(stateHash(b));
  });
  it('FNV-1a 已知向量：""=811c9dc5（偏移基）', () => {
    expect(fnv1a('')).toBe('811c9dc5');
    expect(fnv1a('a')).toBe('e40c292c'); // 标准测试向量
  });
  it('状态差异必改哈希（desync 检测灵敏度）', () => {
    const s = { turn: 1, units: { U1: { hex: '1306' } } };
    const t = { turn: 1, units: { U1: { hex: '1307' } } };
    expect(stateHash(s)).not.toBe(stateHash(t));
  });
});

describe('Headless 驱动（FR-11/M1 退出标准）', () => {
  it('剧本1 headless 48 回合跑通：无 illegal 事件、天气/VP 全走真实路径', () => {
    const rec = runHeadless(data, '剧本1：巴巴罗萨行动', 19410622, 48);
    expect(rec.finalState.turn).toBe(49); // 48 回合走完
    expect(rec.commands.length).toBeGreaterThanOrEqual(48 * 8);
    const illegal = rec.events.filter((e) => e.type === 'illegal');
    expect(illegal.length).toBe(0);
    // 天气状态机走真实路径：出现降雪（12–2 月固定）与雨天事件
    const weatherEvents = rec.events.filter((e) => e.type === 'weather-changed');
    expect(weatherEvents.length).toBeGreaterThan(0);
    expect(weatherEvents.some((e) => e.type === 'weather-changed' && e.weather === 'snow')).toBe(true);
    // 年末 VP 检测发生过（回合 7/19/31/43/48）
    const vpEvents = rec.events.filter((e) => e.type === 'vp-updated');
    expect(vpEvents.length).toBe(5);
    const last = vpEvents.at(-1)!;
    expect(last.type === 'vp-updated' && rec.finalState.vp).toEqual(last.type === 'vp-updated' ? { axis: last.axis, soviet: last.soviet } : null);
  });

  it('同种子同日志 → 哈希链逐位一致（重放不变式）', () => {
    const a = runHeadless(data, '剧本1：巴巴罗萨行动', 7, 3);
    const b = runHeadless(data, '剧本1：巴巴罗萨行动', 7, 3);
    expect(b.hashChain).toEqual(a.hashChain);
    expect(stateHash(b.finalState)).toBe(stateHash(a.finalState));
  });

  it('不同种子 → 哈希不同（RNG 消费点生效）', () => {
    // 回合 4 起天气掷骰消费 RNG：种子不同 → 9 月天气结果可不同
    const a = runHeadless(data, '剧本1：巴巴罗萨行动', 11, 6);
    const b = runHeadless(data, '剧本1：巴巴罗萨行动', 12, 6);
    expect(stateHash(b.finalState)).not.toBe(stateHash(a.finalState));
  });

  it('命令日志回放：中断后续跑 == 一次跑完', () => {
    // 完整跑 5 回合
    const full = runHeadless(data, '剧本1：巴巴罗萨行动', 99, 5);
    // 分两段回放：前 2 回合（16 命令）+ 剩余
    const doc = barb;
    const s1 = loadScenario(data, doc, { seed: 99 });
    const ctx: EngineContext = { data, rng: (() => {
      let calls = 0;
      return () => rngAt(99, calls++);
    })() };
    const part1 = full.commands.slice(0, 16);
    const part2 = full.commands.slice(16);
    for (const cmd of part1) applyCommand(s1, cmd, ctx);
    for (const cmd of part2) applyCommand(s1, cmd, ctx);
    expect(stateHash(s1)).toBe(stateHash(full.finalState));
  });

  it('exemptCommands 覆盖全部作战单位', () => {
    const s: GameState = loadScenario(data, barb, { seed: 1 });
    const cmds = exemptCommands(s);
    const targets = new Set(cmds.map((c) => c.type === 'SET_MARKERS' && c.unitId));
    const combatUnits = Object.values(s.units).filter((u) => !u.marker && !u.noZoc && u.cls !== 'leader');
    expect(cmds.length).toBe(combatUnits.length);
    for (const u of combatUnits) expect(targets.has(u.id)).toBe(true);
  });

  it('16 剧本 headless 各跑 2 回合全通过', () => {
    for (const doc of data.scenarios) {
      const rec = runHeadless(data, doc.id, 42, 2);
      expect(rec.events.filter((e) => e.type === 'illegal').length, doc.id).toBe(0);
    }
  });
});

describe('阶段枚举与 PHASES（回放结构依赖）', () => {
  it('PHASES 顺序固定', () => {
    expect(PHASES).toEqual(['supply', 'movement', 'recovery', 'combat']);
  });
});
