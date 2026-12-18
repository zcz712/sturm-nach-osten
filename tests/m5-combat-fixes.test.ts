/**
 * M5（C 组）原文规则书（Rules Rewrite）对拍修复回归：
 *   7.3.1 DX 攻方近值损 / 2X 守方全灭 / 7.3.2 超杀反转（ unreachable via column play，逻辑在位）/ 7.3.4 撤退不可→DD 遣散 /
 *   7.3.6 DR 恒分散 / 7.7.3.a DR 清格后推进 / 7.4.7 低于 1:6 自动 AE /
 *   6.4.1-6.4.2 天气列左移 / 5.6.4 跨河列左移 / 5.6.2 苏军城防 +1 / 5.6.3 山地攻防 /
 *   10.7.5 堡垒化防御加成 / DR/(DR) 城市豁免方向（≥1 步兵型）。
 * 全部用例固定骰（rng 常量）+ 清空剧本单位后投放合成单位（placePair 跳过已占用格），保证确定性。
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';
import { loadScenario, scenarioByName } from '../src/core/scenario-loader.js';
import { resolveCombat, type EngineContext } from '../src/core/engine.js';
import type { GameState, UnitInstance, PendingCombat } from '../src/core/state.js';
import * as R from '../src/core/rules.js';
import { parseHex, formatHex, hexNeighbors } from '../src/core/hex.js';
import type { EdgeSide } from '../src/core/hex.js';

const data = loadRulesData();
const barb = scenarioByName(data, '剧本1：巴巴罗萨行动');
const DIE3: EngineContext = { data, rng: () => 2 / 6 }; // 恒掷 3
const DIE6: EngineContext = { data, rng: () => 5 / 6 }; // 恒掷 6

let seq = 0;

function neighborsOf(hex: string): string[] {
  const p = parseHex(hex)!;
  const n = hexNeighbors(p.col, p.row);
  return (Object.keys(n) as EdgeSide[]).map((k) => formatHex(n[k]!.col, n[k]!.row));
}

function mkUnit(side: 'axis' | 'soviet', over: Partial<UnitInstance> = {}): UnitInstance {
  seq += 1;
  return {
    id: `t-${seq}`, name: '测试步兵军', side, cls: 'corps', combat: 3, move: null, largeScale: false,
    armor: false, noZoc: false, marker: false, hex: null, markers: [], alive: true,
    ...over,
  } as UnitInstance;
}

let s: GameState;
beforeAll(() => {
  s = loadScenario(data, barb, { seed: 42 });
  for (const u of Object.values(s.units)) u.alive = false; // 清空地图
});

function place(u: UnitInstance): UnitInstance {
  s.units[u.id] = u;
  return u;
}

function occupied(hex: string): boolean {
  return Object.values(s.units).some((u) => u.alive && u.hex === hex);
}

/** 合成一对相邻平地攻守（默认攻=axis 在 A、守=soviet 在 B），两格均未被占用；可要求跨河/不跨河 */
function placePair(
  attackerCombat: number,
  defenderCombat: number,
  opts: { river?: boolean; noRiver?: boolean; attackerSide?: 'axis' | 'soviet'; defenderSide?: 'axis' | 'soviet' } = {},
) {
  const atkSide = opts.attackerSide ?? 'axis';
  const defSide = opts.defenderSide ?? (atkSide === 'axis' ? 'soviet' : 'axis');
  for (const hex of Object.keys(data.map.hexes)) {
    if (data.map.hexes[hex]!.terrain !== 'clear' || occupied(hex)) continue;
    for (const n of neighborsOf(hex)) {
      const nh = data.map.hexes[n];
      if (!nh || nh.terrain !== 'clear' || occupied(n)) continue;
      const river = R.riverBetween(data, hex, n, s);
      if (opts.river && !river) continue;
      if (opts.noRiver && river) continue;
      const a = place(mkUnit(atkSide, { hex, combat: attackerCombat }));
      const d = place(mkUnit(defSide, { hex: n, combat: defenderCombat }));
      return { a, d, atkHex: hex, defHex: n };
    }
  }
  throw new Error('未找到符合条件的相邻平地格对');
}

function resolve(a: UnitInstance, d: UnitInstance, rng: EngineContext = DIE3, unitIds?: string[]) {
  const pc: PendingCombat = { id: `t-c${seq}`, attackerHex: a.hex!, defenderHex: d.hex!, unitIds: unitIds ?? [a.id] };
  const evs = resolveCombat(s, pc, rng);
  const resolved = evs.find((e) => e.type === 'combat-resolved') as
    | { type: 'combat-resolved'; die?: number; odds: string; result: string }
    | undefined;
  return { evs, resolved };
}

describe('M5 修复：7.4.7 低于 1:6 自动 AE', () => {
  it('1:8 → 无掷骰自动 AE，攻方全灭守方无损', () => {
    const { a, d } = placePair(1, 8);
    const { evs, resolved } = resolve(a, d);
    expect(resolved!.result).toBe('AE');
    expect(resolved!.die).toBeUndefined();
    expect(a.alive).toBe(false);
    expect(d.alive).toBe(true);
    expect(evs.some((e) => e.type === 'unit-eliminated' && e.unitId === a.id)).toBe(true);
  });
});

describe('M5 修复：7.3.1 换损语义（2X/DX/EX）', () => {
  it('2X：守方全灭 + 攻方损失=守方×2（表A die6 2:1=2X）', () => {
    const { a, d } = placePair(4, 2);
    const { resolved } = resolve(a, d, DIE6);
    expect(resolved!.result).toBe('2X');
    expect(d.alive).toBe(false); // 原实现漏灭守军——已修
    expect(a.alive).toBe(false); // 攻方须消 ≥ 2×2=4 → 唯一 4 战力单位被消
  });
  it('DX：守方全灭 + 攻方损失 ≤ 守方战力且尽量接近（表A die6 5:1=DX）', () => {
    const { a, d } = placePair(20, 4);
    a.combat = 3;
    const a2 = place(mkUnit('axis', { hex: a.hex!, combat: 9 }));
    const a3 = place(mkUnit('axis', { hex: a.hex!, combat: 8 }));
    const { resolved } = resolve(a, d, DIE6, [a.id, a2.id, a3.id]);
    expect(resolved!.result).toBe('DX'); // 20:4=5:1
    expect(d.alive).toBe(false);
    expect(a.alive).toBe(false); // 3 ≤ 4 被消（尽量接近 4）
    expect(a2.alive).toBe(true); // 9 > 4 跳过
    expect(a3.alive).toBe(true); // 8 > 4 跳过
  });
  it('EX：守方全灭 + 攻方损失 ≥ 守方战力（表A die6 4:1=EX）', () => {
    const { a, d } = placePair(8, 2);
    const { resolved } = resolve(a, d, DIE6);
    expect(resolved!.result).toBe('EX');
    expect(d.alive).toBe(false);
    expect(a.alive).toBe(false); // 攻方唯一单位 8 ≥ 2 被消
  });
});

describe('M5 修复：7.3.4 撤退不可 → DD 遣散（回收 SP）', () => {
  it('DR 且守方无路可退 → 遣散（战力-1 回池），不再就地消灭', () => {
    const { a, d, defHex } = placePair(6, 2);
    for (const n of neighborsOf(defHex)) {
      if (n === a.hex) continue;
      if (data.map.hexes[n]) place(mkUnit('axis', { hex: n, combat: 1 }));
    }
    const spBefore = s.sp.soviet;
    const { evs, resolved } = resolve(a, d);
    expect(resolved!.result).toBe('DR');
    expect(d.alive).toBe(false);
    expect(evs.some((e) => e.type === 'disbanded' && e.unitId === d.id && e.spGained === 1)).toBe(true);
    expect(s.sp.soviet).toBe(spBefore + 1); // 战力 2 - 1（非大规模）
  });
  it('大规模单位遣散回收 = 战力 -2（转录 §2.3〔7.9〕）', () => {
    const { a, d, defHex } = placePair(9, 5);
    for (const n of neighborsOf(defHex)) {
      if (n === a.hex) continue;
      if (data.map.hexes[n]) place(mkUnit('axis', { hex: n, combat: 1 }));
    }
    d.largeScale = true;
    const spBefore = s.sp.soviet;
    const { evs } = resolve(a, d);
    expect(evs.some((e) => e.type === 'disbanded' && e.unitId === d.id && e.spGained === 3)).toBe(true);
    expect(s.sp.soviet).toBe(spBefore + 3); // 5 - 2
  });
});

describe('M5 修复：7.3.6 DR 恒分散 + 7.7.3.a DR 清格推进 + 城市豁免', () => {
  it('非城市 DR：守方撤退+分散，攻方推进入守格', () => {
    const { a, d, defHex } = placePair(6, 2);
    const { resolved } = resolve(a, d);
    expect(resolved!.result).toBe('DR');
    expect(d.alive).toBe(true);
    expect(d.hex).not.toBe(defHex); // 已撤退
    expect(d.markers).toContain('scattered');
    expect(a.hex).toBe(defHex); // 攻方推进（原实现 DR 后不推进——已修）
  });
  it('大城市 DR 豁免：≥1 步兵型即免撤（原实现要求全步兵——方向已修），仍放分散标记', () => {
    const metro = Object.entries(data.map.hexes).find(([_k, v]) => v.city?.tier === 'metro' && v.terrain === 'clear')![0];
    const n = neighborsOf(metro).find((x) => data.map.hexes[x] && data.map.hexes[x]!.terrain !== 'water')!;
    const a = place(mkUnit('axis', { hex: n, combat: 6 }));
    const dInf = place(mkUnit('soviet', { hex: metro, combat: 1 }));
    const dArm = place(mkUnit('soviet', { hex: metro, combat: 1, armor: true, name: '测试装甲军' }));
    expect(R.drExempt(data, [dInf, dArm])).toBe(true); // 混编：有步兵型 → 免撤
    const { resolved } = resolve(a, dInf);
    expect(resolved!.result).toBe('DR'); // 6:(1+1)=3:1（首个 metro 可能是轴心侧，无城防加成）
    expect(dInf.hex).toBe(metro); // 未撤退
    expect(dArm.hex).toBe(metro);
    expect(dInf.markers).toContain('scattered'); // 7.3.6 恒分散
    expect(dArm.markers).toContain('scattered');
    expect(a.hex).toBe(n); // 未推进（守格未清空）
  });
  it('胜利城（vp 级）DR 豁免（原实现只认 metro——已修）', () => {
    const vp = Object.entries(data.map.hexes).find(([_k, v]) => v.city?.tier === 'vp' && v.terrain === 'clear')![0];
    const n = neighborsOf(vp).find((x) => data.map.hexes[x] && data.map.hexes[x]!.terrain !== 'water')!;
    const a = place(mkUnit('axis', { hex: n, combat: 6 }));
    const d = place(mkUnit('soviet', { hex: vp, combat: 1 })); // 城防+1 → 防御 2
    expect(R.drExempt(data, [d])).toBe(true);
    const { resolved } = resolve(a, d);
    expect(resolved!.result).toBe('DR'); // 6:2=3:1
    expect(d.hex).toBe(vp);
    expect(a.hex).toBe(n);
  });
  it('(DR) 小城豁免：任意城市（非城镇）≥1 步兵型 → 免撤（以原文为准，转录「非步兵」判误读）', () => {
    const city = Object.entries(data.map.hexes).find(([_k, v]) => v.city?.tier === 'city' && v.terrain === 'clear')![0];
    const n = neighborsOf(city).find((x) => data.map.hexes[x] && data.map.hexes[x]!.terrain !== 'water')!;
    const a = place(mkUnit('axis', { hex: n, combat: 3 }));
    const d = place(mkUnit('soviet', { hex: city, combat: 2 }));
    expect(R.driExempt(data, [d])).toBe(true);
    const { resolved } = resolve(a, d); // 3:2 die3 = DRi
    expect(resolved!.result).toBe('DRi');
    expect(d.hex).toBe(city);
    expect(d.markers).toContain('scattered');
  });
});

describe('M5 修复：6.4/5.6.4 战斗列左移', () => {
  it('泥泞（rain）：轴心 6:1 die6 由 DX 左移为 2X（表B 6:1=DX → 5:1=2X）', () => {
    const { a, d } = placePair(12, 2, { noRiver: true });
    s.weather = 'rain';
    const { resolved } = resolve(a, d, DIE6);
    expect(resolved!.result).toBe('2X');
    s.weather = 'clear';
  });
  it('泥泞同样左移苏军攻击（6.4.1 全体突击）', () => {
    const { a, d } = placePair(12, 2, { noRiver: true, attackerSide: 'soviet', defenderSide: 'axis' });
    s.weather = 'rain';
    const { resolved } = resolve(a, d, DIE6);
    expect(resolved!.result).toBe('2X'); // 苏攻表B 6:1=DX → 左移 5:1=2X
    s.weather = 'clear';
  });
  it('降雪：轴心攻击左移（6.4.2），苏军不受影响', () => {
    const { a, d } = placePair(12, 2, { noRiver: true });
    s.weather = 'snow';
    const { resolved } = resolve(a, d, DIE6);
    expect(resolved!.result).toBe('2X'); // 轴心雪天左移
    s.weather = 'clear';
    const { a: a2, d: d2 } = placePair(12, 2, { noRiver: true, attackerSide: 'soviet', defenderSide: 'axis' });
    s.weather = 'snow';
    const { resolved: r2 } = resolve(a2, d2, DIE6);
    expect(r2!.result).toBe('DX'); // 苏军雪天不左移（表B 6:1 die6=DX）
    s.weather = 'clear';
  });
  it('跨河攻击列左移（5.6.4；封冻河不移）', () => {
    const { a, d } = placePair(12, 2, { river: true });
    s.weather = 'clear';
    const { resolved } = resolve(a, d, DIE6);
    expect(resolved!.result).toBe('DX'); // 表A 6:1 die6=DE → 跨河左移 5:1=DX
  });
});

describe('M5 修复：5.6.2/5.6.3/10.7.5 战力修正', () => {
  it('苏军步兵于苏联境内大城市/胜利城防御 +1；轴心/装甲/轴心侧城市不加', () => {
    expect(R.defenseStrength(data, mkUnit('soviet', { hex: '1211', combat: 4 }))).toBe(5); // 斯摩棱斯克
    expect(R.defenseStrength(data, mkUnit('soviet', { hex: '1211', combat: 4, armor: true, name: '测试装甲军' }))).toBe(4);
    expect(R.defenseStrength(data, mkUnit('axis', { hex: '1211', combat: 4 }))).toBe(4);
    expect(R.defenseStrength(data, mkUnit('soviet', { hex: '2804', combat: 4 }))).toBe(5); // 斯大林格勒 vp
    expect(R.defenseStrength(data, mkUnit('soviet', { hex: '1125', combat: 4 }))).toBe(4); // 克拉科夫（轴心侧）
  });
  it('堡垒化防御加成（10.7.5）：苏方面军+3 / 德军步兵集团军+2 / 苏第42集团军+2 / 步兵+1 / 装甲+0', () => {
    expect(R.defenseStrength(data, mkUnit('soviet', { cls: 'front', combat: 8, markers: ['fortified'] }))).toBe(11);
    expect(R.defenseStrength(data, mkUnit('axis', { cls: 'army', combat: 8, markers: ['fortified'] }))).toBe(10);
    expect(R.defenseStrength(data, mkUnit('soviet', { cls: 'army', combat: 8, markers: ['fortified'], name: '苏军第42集团军' }))).toBe(10);
    expect(R.defenseStrength(data, mkUnit('soviet', { cls: 'corps', combat: 8, markers: ['fortified'] }))).toBe(9);
    expect(R.defenseStrength(data, mkUnit('soviet', { cls: 'corps', combat: 8, armor: true, markers: ['fortified'], name: '测试装甲军' }))).toBe(8);
  });
  it('山地：防守步兵+1/山地步兵×2（5.6.3），攻入山地同修；装甲不加（原实现 +1——已修）', () => {
    const mtn = '0305';
    expect(R.defenseStrength(data, mkUnit('soviet', { hex: mtn, combat: 4 }))).toBe(5);
    expect(R.defenseStrength(data, mkUnit('soviet', { hex: mtn, combat: 4, name: '测试山地军' }))).toBe(8);
    expect(R.defenseStrength(data, mkUnit('soviet', { hex: mtn, combat: 4, armor: true, name: '测试装甲军' }))).toBe(4);
    expect(R.attackStrength(data, mkUnit('soviet', { hex: '0304', combat: 4 }), mtn)).toBe(5);
    expect(R.attackStrength(data, mkUnit('soviet', { hex: '0304', combat: 4, name: '测试山地军' }), mtn)).toBe(8);
  });
});
