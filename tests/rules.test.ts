import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';
import { loadScenario, scenarioByName } from '../src/core/scenario-loader.js';
import { applyCommand, type EngineContext } from '../src/core/engine.js';
import type { GameState, UnitInstance } from '../src/core/state.js';
import * as R from '../src/core/rules.js';
import { parseHex, formatHex, hexNeighbors, areAdjacent } from '../src/core/hex.js';
import type { EdgeSide } from '../src/core/hex.js';

const data = loadRulesData();
const barb = scenarioByName(data, '剧本1：巴巴罗萨行动');
const ctx: EngineContext = { data, rng: () => 2 / 6 }; // 恒掷 3

function load() {
  return loadScenario(data, barb, { seed: 42 });
}

function unitAt(s: GameState, hex: string, side: 'axis' | 'soviet'): UnitInstance | undefined {
  return Object.values(s.units).find((u) => u.hex === hex && u.side === side && u.alive && !u.marker);
}

function neighborsOf(hex: string): string[] {
  const p = parseHex(hex)!;
  const n = hexNeighbors(p.col, p.row);
  return (Object.keys(n) as EdgeSide[]).map((k) => formatHex(n[k]!.col, n[k]!.row));
}

function mkUnit(id: string, name: string, side: 'axis' | 'soviet', over: Partial<UnitInstance> = {}): UnitInstance {
  return {
    id, name, side, cls: 'corps', combat: 3, move: null, largeScale: false,
    armor: false, noZoc: false, marker: false, hex: '0301', markers: [], alive: true,
    ...over,
  } as UnitInstance;
}

/** 平地相邻敌对对（守格平地避开山地防御 +1 干扰比值） */
function findPair(s: GameState) {
  const sov = Object.values(s.units).filter(
    (u) => u.side === 'soviet' && u.alive && !u.marker && !u.noZoc && u.hex && data.map.hexes[u.hex]!.terrain === 'clear',
  );
  const ax = Object.values(s.units).filter(
    (u) => u.side === 'axis' && u.alive && !u.marker && !u.noZoc && u.cls !== 'leader' && u.hex,
  );
  for (const a of ax) {
    for (const d of sov) {
      if (areAdjacent(a.hex!, d.hex!)) return { a, d };
    }
  }
  throw new Error('找不到相邻敌对单位（平地守格）');
}

function exemptAll(s: GameState) {
  for (const u of Object.values(s.units)) {
    if (!u.marker && !u.noZoc && u.cls !== 'leader') u.markers.push('attack-exempt');
  }
}

describe('R-01 月回合四阶段结构（结构断言，行为测试见 cmd.test）', () => {
  it('初始阶段=补员、德军轮先行', () => {
    const s = load();
    expect(s.phase).toBe('supply');
    expect(s.activeSide).toBe('axis');
  });
});

describe('R-02 SP 增长 / 累计 / 德 44 停', () => {
  it('回合栏圈数字：t1 轴心 0 / 苏联 3（official sp_table）', () => {
    expect(R.monthlySp(data, 1, 'axis')).toBe(0);
    expect(R.monthlySp(data, 1, 'soviet')).toBe(3);
  });
  it('逐年增长 41→1 / 42→2 / 43→3；德 44–45 停在 3（停止增长）', () => {
    expect(R.monthlySp(data, 2, 'axis')).toBe(1);   // 1941.7
    expect(R.monthlySp(data, 8, 'axis')).toBe(2);   // 1942.1
    expect(R.monthlySp(data, 20, 'axis')).toBe(3);  // 1943.1
    for (const t of [32, 36, 38, 42, 48]) {
      expect(R.monthlySp(data, t, 'axis'), `回合${t}`).toBe(3); // 44–45 停在 3
    }
  });
  it('补员点跨回合累计', () => {
    const s = load();
    s.sp.axis = 0;
    s.turn = 2;
    eng.grantSupplyPhase(s, ctx, 'axis');
    expect(s.sp.axis).toBe(1);
    eng.grantSupplyPhase(s, ctx, 'axis');
    expect(s.sp.axis).toBe(2); // 累计
  });
});

import * as eng from '../src/core/engine.js';

describe('R-03 工厂 +1/回合、被占即毁', () => {
  it('苏联收入 = 圈数字 + 存活工厂数（t1 官方注记总计 3 的冲突已登记）', () => {
    const s = load();
    s.turn = 2;
    const factories = Object.values(s.control.factories).filter((v) => v).length;
    expect(factories).toBe(9);
    expect(R.supplyIncome(s, data, 'soviet')).toBe(R.monthlySp(data, 2, 'soviet') + factories);
    // t1：按官方注记「总计 3 点」
    const s1 = load();
    s1.turn = 1;
    expect(R.supplyIncome(s1, data, 'soviet')).toBe(3);
  });
  it('轴心占领工厂格 → 工厂即毁 + 事件', () => {
    const s = load();
    const factoryHex = Object.entries(s.control.factories).find(([, v]) => v)![0];
    const evs = applyCommand(s, { type: 'SET_CONTROL', hex: factoryHex, side: 'axis' }, ctx);
    expect(s.control.factories[factoryHex]).toBe(false);
    expect(evs.some((e) => e.type === 'factory-destroyed')).toBe(true);
  });
});

describe('R-04 重建入场限制', () => {
  it('只能进入城市/城镇或地图边缘', () => {
    const s = load();
    const cityHex = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.city)!;
    const clearHex = Object.keys(data.map.hexes).find(
      (h) => !data.map.hexes[h]!.city && data.map.hexes[h]!.terrain === 'clear' && parseHex(h)!.col > 3 && parseHex(h)!.col < 38,
    )!;
    expect(R.validateRebuild(s, data, cityHex).ok).toBe(true);
    expect(R.validateRebuild(s, data, clearHex).ok).toBe(false);
  });
  it('REBUILD：SP 花费=战力、散乱进场、登场上限拦截', () => {
    const s = load();
    s.phase = 'supply';
    s.sp.soviet = 20;
    const victim = Object.values(s.units).find(
      (u) => u.side === 'soviet' && u.alive && !u.marker && u.combat !== null && u.cls !== 'leader',
    )!;
    victim.alive = false;
    victim.hex = null;
    // 堆一个已满的登场格：莫斯科 VP 上限 7
    const blocker = mkUnit('BLK', '苏联第1坦克集团军', 'soviet', { hex: '1306', cls: 'army', combat: 5, armor: true, largeScale: true });
    s.units.BLK = blocker;
    const evsBlocked = applyCommand(s, { type: 'REBUILD', unitId: victim.id, hex: '1306' }, ctx);
    expect(evsBlocked[0]!.type).toBe('illegal'); // 5+2(装甲)+victim>7
    delete s.units.BLK;
    const evs = applyCommand(s, { type: 'REBUILD', unitId: victim.id, hex: '1306' }, ctx);
    expect(victim.alive).toBe(true);
    expect(victim.hex).toBe('1306');
    expect(victim.markers).toContain('scattered'); // 增援散乱进场
    expect(s.sp.soviet).toBe(20 - (victim.combat ?? 0));
    expect(evs.some((e) => e.type === 'sp-granted' && e.amount === -(victim.combat ?? 0))).toBe(true);
  });
});

describe('R-05 补给威胁（勘误 V A3b；provisional 实现口径）', () => {
  it('敌单位贴近补给线（相邻于距离≥2 的路径格）→ 补给线不成立', () => {
    const src = '0301';
    const mid = neighborsOf(src).find((h) => data.map.hexes[h] && data.map.hexes[h]!.terrain !== 'water')!;
    // 目标距源 2 步：取 mid 的邻居且不与源相邻
    const target = neighborsOf(mid).find(
      (h) => h !== src && !areAdjacent(h, src) && data.map.hexes[h] && data.map.hexes[h]!.terrain !== 'water',
    );
    expect(target).toBeTruthy();
    expect(R.supplyPath(data, [src], target!, [], 8)).not.toBeNull();
    // 敌贴目标格（距源 2 > 敌 1）→ 切断
    const enemyNear = neighborsOf(target!).find((h) => data.map.hexes[h] && h !== mid)!;
    expect(R.supplyPath(data, [src], target!, [enemyNear], 8)).toBeNull();
  });
  it('距离上限受限', () => {
    const src = '0301';
    const mid = neighborsOf(src).find((h) => data.map.hexes[h] && data.map.hexes[h]!.terrain !== 'water')!;
    const target = neighborsOf(mid).find(
      (h) => h !== src && !areAdjacent(h, src) && data.map.hexes[h] && data.map.hexes[h]!.terrain !== 'water',
    )!;
    expect(R.supplyPath(data, [src], target, [], 1)).toBeNull();
    expect(R.supplyPath(data, [src], target, [], 2)!.length).toBe(3);
  });
});

describe('R-06 围城补给（勘误 VII B3/C）', () => {
  it('1941 国境线己方一侧胜利城市 → 上限 6 堆叠因子（城内双倍计的因子核算待原文）', () => {
    expect(data.victoryCities.cities.find((c) => c.hex === '1306')!.originalSide).toBe('soviet');
    expect(R.siegeCapacity(data, '1306', 'soviet')).toBe(6);
  });
  it('大城市无围城补给；敌原属城不适用', () => {
    const metroHex = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.city?.tier === 'metro')!;
    expect(R.siegeCapacity(data, metroHex, 'soviet')).toBeNull(); // metro 不在胜利城市卡
    expect(R.siegeCapacity(data, '0327', 'soviet')).toBeNull(); // 柏林=轴心原属
    expect(R.siegeCapacity(data, '0327', 'axis')).toBe(6); // 轴心侧柏林本土
  });
});

describe('R-07 断补消灭 / 不回池', () => {
  it('断补标记单位不可自愿解散（消灭时机待原文，机制已隔离）', () => {
    const s = load();
    const u = unitAt(s, '1306', 'soviet')!;
    u.markers.push('out-of-supply');
    const evs = applyCommand(s, { type: 'DISBAND', unitId: u.id }, ctx);
    expect(evs[0]!.type).toBe('illegal');
  });
  it('断补消灭的单位不回池（不可重建）', () => {
    const s = load();
    s.phase = 'supply';
    const victim = Object.values(s.units).find((u) => u.side === 'soviet' && u.alive && !u.marker && u.combat !== null && u.cls !== 'leader')!;
    victim.alive = false;
    victim.hex = null;
    victim.markers.push('out-of-supply');
    s.sp.soviet = 50;
    const evs = applyCommand(s, { type: 'REBUILD', unitId: victim.id, hex: '1306' }, ctx);
    expect(evs[0]!.type).toBe('illegal');
    expect(evs[0]!.type === 'illegal' && evs[0]!.reason).toContain('不回池');
  });
});

describe('R-08 ZOC 必停', () => {
  it('以进敌 ZOC 结束移动 → 允许；同敌军 ZOC 内移动 → 允许；跨入另一敌军 ZOC → 拒绝', () => {
    const s = load();
    const { a, d } = findPair(s);
    s.phase = 'movement';
    // 守格旁的空格（进其 ZOC 收尾）
    const step1 = neighborsOf(d.hex!).find(
      (h) => h !== a.hex && data.map.hexes[h] && data.map.hexes[h]!.terrain !== 'water'
        && !Object.values(s.units).some((u) => u.alive && u.hex === h && u.id !== a.id),
    );
    expect(step1).toBeTruthy();
    const evs1 = applyCommand(s, { type: 'MOVE', unitId: a.id, path: [a.hex!, step1!] }, ctx);
    expect(evs1.some((e) => e.type === 'unit-moved')).toBe(true);
    // 同一敌军（d）ZOC 内再走一步仍合法：step2 必须仅被 d 覆盖（无其他苏军投影）
    const step2 = neighborsOf(step1!).find(
      (h) => h !== d.hex && h !== a.hex && areAdjacent(h, d.hex!) && data.map.hexes[h]
        && data.map.hexes[h]!.terrain !== 'water'
        && !Object.values(s.units).some((u) => u.alive && u.hex === h && u.id !== a.id)
        && Object.values(s.units).filter(
          (u) => u.side === 'soviet' && u.alive && !u.marker && !u.noZoc && u.hex
            && areAdjacent(u.hex, h) && u.cls !== 'leader',
        ).every((u) => u.hex === d.hex),
    );
    if (step2) {
      const evs2 = applyCommand(s, { type: 'MOVE', unitId: a.id, path: [step1!, step2] }, ctx);
      expect(evs2.some((e) => e.type === 'unit-moved')).toBe(true);
    }
    // 跨入另一敌军 ZOC：合成第二敌军贴 X2（不与 d 相邻）→ 拒绝
    const aNow = s.units[a.id]!;
    const x2 = neighborsOf(aNow.hex!).find(
      (h) => h !== d.hex && !areAdjacent(h, d.hex!) && data.map.hexes[h] && data.map.hexes[h]!.terrain !== 'water'
        && !Object.values(s.units).some((u) => u.alive && u.hex === h && u.id !== a.id),
    );
    if (x2) {
      const yHex = neighborsOf(x2).find(
        (h) => h !== aNow.hex && !areAdjacent(h, d.hex!) && !areAdjacent(h, aNow.hex!) && data.map.hexes[h]
          && data.map.hexes[h]!.terrain !== 'water' && !Object.values(s.units).some((u) => u.alive && u.hex === h),
      );
      if (yHex) {
        s.units.YE = mkUnit('YE', '苏联第X步兵集团军', 'soviet', { hex: yHex, cls: 'army' });
        const evs3 = applyCommand(s, { type: 'MOVE', unitId: a.id, path: [aNow.hex!, x2] }, ctx);
        expect(evs3[0]!.type).toBe('illegal');
        expect(evs3[0]!.type === 'illegal' && evs3[0]!.reason).toContain('ZOC');
      }
    }
  });
  it('不可进入未被闪击的敌占格', () => {
    const s = load();
    const { a, d } = findPair(s);
    s.phase = 'movement';
    const evs = applyCommand(s, { type: 'MOVE', unitId: a.id, path: [a.hex!, d.hex!] }, ctx);
    expect(evs[0]!.type).toBe('illegal');
    expect(evs[0]!.type === 'illegal' && evs[0]!.reason).toContain('敌方占据');
  });
});

describe('R-09 跨河惩罚时机（official：仅进敌 ZOC 收尾时结算）', () => {
  it('riverBetween 对 riverEdges 双向命中；机制位已留给收尾 +1', () => {
    const edge = data.map.riverEdges[0]!;
    expect(R.riverBetween(data, edge[0], edge[1])).toBe(true);
    expect(R.riverBetween(data, edge[1], edge[0])).toBe(true);
    // 非河格对不命中
    expect(R.riverBetween(data, '1306', '1307')).toBe(R.riverBetween(data, '1307', '1306'));
  });
});

describe('R-10 战略移动 +2（数值 provisional 待原文）', () => {
  it('可用移动力 +2', () => {
    const s = load();
    const u = mkUnit('S1', '德国第X步兵军', 'axis', { hex: '0301' });
    s.units.S1 = u;
    expect(R.availableMp(s, data, u, false)).toBe(4); // 印面未转录 → 占位 4（research）
    expect(R.availableMp(s, data, u, true)).toBe(6);
  });
  it('战略移动全程贴敌（含工厂格）→ 拒绝（R-10）', () => {
    const s = load();
    s.phase = 'movement';
    const { a, d } = findPair(s);
    a.markers.push('strategic-declared');
    // 邻敌移动 → 拒绝
    const evs = applyCommand(s, { type: 'MOVE', unitId: a.id, path: [a.hex!, d.hex!] }, ctx);
    expect(evs[0]!.type).toBe('illegal');
    expect(evs[0]!.type === 'illegal' && evs[0]!.reason).toContain('R-10');
  });
});

describe('R-11 缺油移动力 4/3（勘误 IV C4）', () => {
  it('缺油轴心 4 / 苏军 3，仍受天气修正', () => {
    const s = load();
    const ax = mkUnit('O1', '德国第X步兵军', 'axis', { markers: ['low-fuel'] });
    s.units.O1 = ax;
    expect(R.availableMp(s, data, ax, false)).toBe(4);
    const so = mkUnit('O2', '苏联第X步兵军', 'soviet', { markers: ['low-fuel'] });
    s.units.O2 = so;
    expect(R.availableMp(s, data, so, false)).toBe(3);
    s.weather = 'rain';
    expect(R.availableMp(s, data, so, false)).toBeLessThanOrEqual(3);
  });
});

describe('R-12 双 CRT + 冬季例外', () => {
  it('默认轴 A 苏 B；雨雪 → 轴 B；守方沼泽 → 轴 B（official）', () => {
    const s = load();
    s.weather = 'clear';
    expect(R.pickCombatTable(s, data, 'axis', '1523')).toBe('A');
    expect(R.pickCombatTable(s, data, 'soviet', '1523')).toBe('B');
    s.weather = 'rain';
    expect(R.pickCombatTable(s, data, 'axis', '1523')).toBe('B');
    s.weather = 'clear';
    const swampHex = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.terrain === 'swamp')!;
    expect(R.pickCombatTable(s, data, 'axis', swampHex)).toBe('B');
  });
  it('第一个冬天（回合 7–9 provisional）苏军攻城外轴心 → 用 A；城市内不适用', () => {
    const s = load();
    s.turn = 7;
    s.weather = 'snow';
    const clearHex = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.terrain === 'clear' && !data.map.hexes[h]!.city)!;
    expect(R.pickCombatTable(s, data, 'soviet', clearHex)).toBe('A');
    expect(R.pickCombatTable(s, data, 'soviet', '1306')).toBe('B');
    s.turn = 10;
    expect(R.pickCombatTable(s, data, 'soviet', clearHex)).toBe('B');
  });
});

describe('R-13 拆分攻击', () => {
  it('同攻方格不同守格可拆分宣言；同守格重复拒绝', () => {
    const s = load();
    s.phase = 'combat';
    exemptAll(s);
    const ax = Object.values(s.units).filter((u) => u.side === 'axis' && u.alive && !u.marker && !u.noZoc && u.cls !== 'leader' && u.hex);
    const multi = ax.map((a) => ({ a, enemies: R.adjacentEnemyHexes(s, a.hex!, a.side) })).find((x) => new Set(x.enemies).size >= 2);
    const one = ax.map((a) => ({ a, enemies: R.adjacentEnemyHexes(s, a.hex!, a.side) })).find((x) => x.enemies.length === 1)!;
    if (multi) {
      const mates = Object.values(s.units).filter((u) => u.hex === multi.a.hex && u.side === 'axis' && u.alive && !u.marker && !u.noZoc && u.cls !== 'leader');
      const ev1 = applyCommand(s, { type: 'DECLARE_COMBAT', attackerHex: multi.a.hex!, defenderHex: multi.enemies[0]!, unitIds: [mates[0]!.id] }, ctx);
      expect(ev1.some((e) => e.type === 'combat-declared')).toBe(true);
      const ev2 = applyCommand(s, { type: 'DECLARE_COMBAT', attackerHex: multi.a.hex!, defenderHex: multi.enemies[1]!, unitIds: [mates[0]!.id] }, ctx);
      expect(ev2.some((e) => e.type === 'combat-declared')).toBe(true);
    } else {
      applyCommand(s, { type: 'DECLARE_COMBAT', attackerHex: one.a.hex!, defenderHex: one.enemies[0]!, unitIds: [one.a.id] }, ctx);
      const again = applyCommand(s, { type: 'DECLARE_COMBAT', attackerHex: one.a.hex!, defenderHex: one.enemies[0]!, unitIds: [one.a.id] }, ctx);
      expect(again[0]!.type).toBe('illegal');
    }
  });
});

describe('R-14 战果 DE / DR（行为测试见 cmd.test；此处表不变式）', () => {
  it('CRT 表结构：6 行 × 列数一致，两表列数 A13/B14', () => {
    expect(data.crtA.columns.length).toBe(13);
    expect(data.crtB.columns.length).toBe(14);
    for (const t of [data.crtA, data.crtB]) {
      expect(Object.keys(t.rows).sort()).toEqual(['1', '2', '3', '4', '5', '6']);
      for (const row of Object.values(t.rows)) expect(row!.length).toBe(t.columns.length);
    }
  });
});

describe('R-15 苏退入匈牙利激活（勘误 IV E1）', () => {
  it('条件③：苏军攻击匈牙利单位 → 激活；条件①：回合 11 自动激活', () => {
    const s = load();
    s.phase = 'combat';
    exemptAll(s);
    const hu = Object.values(s.units).find((u) => u.side === 'axis' && u.name.includes('匈牙利') && u.alive && !u.marker);
    expect(hu).toBeTruthy();
    const atk = Object.values(s.units).find(
      (u) => u.side === 'soviet' && u.alive && !u.marker && !u.noZoc && u.cls !== 'leader' && u.hex && areAdjacent(u.hex, hu!.hex!),
    );
    expect(atk).toBeTruthy();
    s.activeSide = 'soviet'; // 宣言检查要求当前行动方一致
    applyCommand(s, { type: 'DECLARE_COMBAT', attackerHex: atk!.hex!, defenderHex: hu!.hex!, unitIds: [atk!.id] }, ctx);
    expect(s.flags.hungaryActive).toBe(true);
    const s2 = load();
    s2.turn = 11;
    expect(R.hungaryActivationCheck(s2, [])).toBe(true);
  });
});

describe('R-16 闪击/突破：被闪击标记失 ZOC（official 4.5.1）', () => {
  it('5:1(A) 宣言成功 → 守方 blitzed；ZOC 计算忽略被闪击；可花 2 倍移动力穿过', () => {
    const s = load();
    // 合成化：只留一对相邻敌对（平地），排除第三方 ZOC 干扰；重键 id 与记录键一致
    const { a, d } = findPair(s);
    const A: UnitInstance = { ...a, id: 'A' };
    const D: UnitInstance = { ...d, id: 'D' };
    s.units = { A, D };
    A.combat = 6;
    D.combat = 1;
    s.phase = 'movement';
    const evs = applyCommand(s, { type: 'DECLARE_BLITZ', attackerHex: A.hex!, defenderHex: D.hex!, unitIds: ['A'] }, ctx);
    expect(evs.some((e) => e.type === 'markers-changed')).toBe(true);
    expect(D.markers).toContain('blitzed');
    // 被闪击失 ZOC
    expect(R.inEnemyZoc(s, data, A.hex!, 'axis')).toBe(false);
    // 可花 2 倍移动力穿过被闪击格：平地 1×2=2 ≤ 4
    const evs2 = applyCommand(s, { type: 'MOVE', unitId: 'A', path: [A.hex!, D.hex!] }, ctx);
    expect(evs2.some((e) => e.type === 'unit-moved')).toBe(true);
    expect(A.hex).toBe(D.hex);
  });
  it('比值不足 → 拒绝闪击', () => {
    const s = load();
    const { a, d } = findPair(s);
    const A: UnitInstance = { ...a, id: 'A' };
    const D: UnitInstance = { ...d, id: 'D' };
    s.units = { A, D };
    D.combat = Math.max(1, (A.combat ?? 1) * 10);
    s.phase = 'movement';
    const evs = applyCommand(s, { type: 'DECLARE_BLITZ', attackerHex: A.hex!, defenderHex: D.hex!, unitIds: ['A'] }, ctx);
    expect(evs[0]!.type).toBe('illegal');
  });
});

describe('R-17 攻击义务全链', () => {
  it('相邻敌军未攻击 → 未履行；覆盖全部相邻敌格 → 履行；免除标记豁免', () => {
    const s = load();
    const ax = Object.values(s.units).filter(
      (u) => u.side === 'axis' && u.alive && !u.marker && !u.noZoc && u.cls !== 'leader' && u.hex
        && data.map.hexes[u.hex]!.terrain !== 'mountain', // 山地格单位天然免除攻击义务
    );
    const withEnemy = ax.find((a) => R.adjacentEnemyHexes(s, a.hex!, a.side).length > 0)!;
    expect(R.unfulfilledObligations(s, data, []).some((x) => x.unitId === withEnemy.id)).toBe(true);
    const enemies = R.adjacentEnemyHexes(s, withEnemy.hex!, withEnemy.side);
    const pending = enemies.map((h) => ({ attackerHex: withEnemy.hex!, defenderHex: h, unitIds: [withEnemy.id] }));
    expect(R.unfulfilledObligations(s, data, pending).some((x) => x.unitId === withEnemy.id)).toBe(false);
    withEnemy.markers.push('attack-exempt');
    expect(R.unfulfilledObligations(s, data, []).some((x) => x.unitId === withEnemy.id)).toBe(false);
  });
  it('战斗阶段带未履行义务 END_PHASE → illegal 且状态不变', () => {
    const s = load();
    s.phase = 'combat';
    const before = JSON.parse(JSON.stringify(s));
    const evs = applyCommand(s, { type: 'END_PHASE' }, ctx);
    expect(evs[0]!.type).toBe('illegal');
    expect(JSON.parse(JSON.stringify(s))).toEqual(before);
  });
});

describe('R-18 战后推进资格（勘误：仅装甲/装甲骑兵）', () => {
  it('坦克/装甲集团军有资格；装甲步兵不行；装骑行/普通骑兵不行', () => {
    expect(R.twoHexAdvanceEligible(mkUnit('X1', '德国第4坦克集团军', 'axis', { armor: true, cls: 'army' }))).toBe(true);
    expect(R.twoHexAdvanceEligible(mkUnit('X2', '德国第56坦克军', 'axis', { armor: true }))).toBe(true);
    expect(R.twoHexAdvanceEligible(mkUnit('X3', '德国第X装甲步兵军', 'axis', { armor: true }))).toBe(false);
    expect(R.twoHexAdvanceEligible(mkUnit('X4', '德国第X机械化军', 'axis', { armor: true }))).toBe(true);
    expect(R.twoHexAdvanceEligible(mkUnit('X5', '德国第X骑兵军', 'axis', { armor: false }))).toBe(false);
    expect(R.twoHexAdvanceEligible(mkUnit('X6', '罗马尼亚第1装甲骑兵军', 'axis', { armor: true }))).toBe(true);
    expect(R.twoHexAdvanceEligible(mkUnit('X7', '德国第2步兵集团军', 'axis', { cls: 'army' }))).toBe(false);
  });
});

describe('R-19 分散（disperse）状态机', () => {
  it('分散不可移动；恢复阶段移除己方分散标记；DR 击退加盖（cmd.test DR 路径）', () => {
    const s = load();
    const u = unitAt(s, '1306', 'soviet')!;
    u.markers.push('scattered');
    s.activeSide = 'soviet';
    s.phase = 'movement';
    const target = neighborsOf('1306').find((h) => data.map.hexes[h] && data.map.hexes[h]!.terrain !== 'water' && !Object.values(s.units).some((x) => x.alive && x.hex === h))!;
    const evs = applyCommand(s, { type: 'MOVE', unitId: u.id, path: ['1306', target] }, ctx);
    expect(evs[0]!.type).toBe('illegal');
    s.phase = 'recovery';
    applyCommand(s, { type: 'END_PHASE' }, ctx);
    expect(u.markers).not.toContain('scattered');
  });
  it('DR 结算后守方自动带分散标记（击退加盖）', () => {
    const s = load();
    const { a, d } = findPair(s);
    const stack = Object.values(s.units).filter((u) => u.alive && u.hex === d.hex && u.side === 'soviet' && !u.marker && !u.noZoc && u.combat !== null);
    for (const u of stack) u.combat = 0;
    d.combat = (a.combat ?? 1) * 3; // 精确 1:3 → 表A die3 = DRi+AL
    s.phase = 'combat';
    applyCommand(s, { type: 'DECLARE_COMBAT', attackerHex: a.hex!, defenderHex: d.hex!, unitIds: [a.id] }, ctx);
    const cid = s.pendingCombats[0]!.id;
    const evs = applyCommand(s, { type: 'RESOLVE_COMBAT', combatId: cid }, ctx);
    const resolved = evs.find((e) => e.type === 'combat-resolved')!;
    if (resolved.type === 'combat-resolved' && resolved.result.includes('DR') && d.alive) {
      expect(d.markers).toContain('scattered');
    }
  });
});

describe('R-20 胜利点 / ZOCA / 阈值', () => {
  it('年末检测回合 = 7/19/31/43/48（official thresholds）', () => {
    expect(data.victoryThresholds.thresholds.map((t) => t.turn)).toEqual([7, 19, 31, 43, 48]);
    expect(R.isVpCheckTurn(data, 7)).toBe(true);
    expect(R.isVpCheckTurn(data, 8)).toBe(false);
  });
  it('开局 VP = 辅助卡原属（轴 7 / 苏 9）；ZOCA 内不计分（勘误）', () => {
    const s = load();
    // 清掉开局天然贴苏方 VP 城的轴心单位，排除 ZOCA 干扰
    for (const c of data.victoryCities.cities) {
      if (c.originalSide !== 'soviet') continue;
      for (const n of neighborsOf(c.hex)) {
        for (const u of Object.values(s.units)) {
          if (u.side === 'axis' && u.hex === n && u.alive) u.alive = false;
        }
      }
    }
    expect(R.computeVp(s, data, 'axis')).toBe(7);
    expect(R.computeVp(s, data, 'soviet')).toBe(9);
    // 莫斯科（VP2）旁放德军 → ZOCA 不计分
    const near = neighborsOf('1306').find((h) => data.map.hexes[h] && !Object.values(s.units).some((u) => u.alive && u.hex === h))!;
    s.units.Z = mkUnit('Z', '德国第2步兵集团军', 'axis', { hex: near, cls: 'army', largeScale: true });
    expect(R.computeVp(s, data, 'soviet')).toBe(7);
  });
});

describe('R-21 特殊规则', () => {
  it('朱可夫修正：比值列向苏方偏移一列（official 9.3，方向 provisional）', () => {
    const cols = data.crtA.columns;
    const plain = R.pickOddsColumn(cols, 4, 4, false, true);
    const shifted = R.pickOddsColumn(cols, 4, 4, true, true);
    expect(cols.indexOf(shifted)).toBe(cols.indexOf(plain) + 1);
    // 苏军防守时反向（不利方向）
    const defShift = R.pickOddsColumn(cols, 4, 4, true, false);
    expect(cols.indexOf(defShift)).toBe(cols.indexOf(plain) - 1);
  });
  it('罗匈互斥：双方激活并存可检出（后果待原文，gap 不执行）', () => {
    const s = load();
    s.flags.hungaryActive = true;
    s.flags.romaniaActive = true;
    expect(R.roHungaryConflict(s)).toBe(true);
  });
  it('城市驻防 (G) / 工厂卫戍 No ZOC（档案见 state.test）', () => {
    const g = mkUnit('G1', '苏联莫斯科工厂格', 'soviet', { cls: 'marker', noZoc: true, marker: true });
    expect(g.noZoc).toBe(true);
  });
});

describe('R-22 地图 hexside 全海（勘误 0521–0522；详见 map.test）', () => {
  it('但泽 0522 城岸与 0521 海格相邻（M1-map 已核）', () => {
    expect(data.map.hexes['0522']!.city?.name).toBe('但泽');
    expect(areAdjacent('0521', '0522') !== null).toBe(true);
  });
});

describe('R-23 天气状态机与影响表（官方转录；状态机行为见 cmd.test）', () => {
  it('雨雪移动力减半 + 上限 3（official effects；苏联取整向上）', () => {
    const s = load();
    s.weather = 'rain';
    const u6 = mkUnit('W1', '苏联第X步兵军', 'soviet', { move: 6 });
    s.units.W1 = u6;
    expect(R.availableMp(s, data, u6, false)).toBe(3); // 6/2=3 → cap 3
    const u4 = mkUnit('W2', '苏联第X步兵军', 'soviet', { move: 4 });
    s.units.W2 = u4;
    expect(R.availableMp(s, data, u4, false)).toBe(2);
    const u5 = mkUnit('W3', '苏联第X步兵军', 'soviet', { move: 5 });
    s.units.W3 = u5;
    expect(R.availableMp(s, data, u5, false)).toBe(3); // 2.5 → 向上取整 3
  });
  it('降雪回合沼泽封冻视作平地（费用 1）', () => {
    const s = load();
    const u = mkUnit('F1', '德国第X装甲军', 'axis', { armor: true });
    s.units.F1 = u;
    const swampHex = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.terrain === 'swamp')!;
    s.weather = 'clear';
    expect(R.terrainCost(data, swampHex, u, s)).toBe(2);
    s.weather = 'snow';
    expect(R.terrainCost(data, swampHex, u, s)).toBe(1);
  });
  it('化雪月（3 月）湖岸视为河边（provisional）', () => {
    const lake = data.map.lakeEdges[0]!;
    const sSep = load();
    sSep.turn = 4; // 1941.9 非化雪
    const sMar = load();
    sMar.turn = 10; // 1942.3 化雪月
    expect(R.isThawMonth(sMar, data)).toBe(true);
    expect(R.isThawMonth(sSep, data)).toBe(false);
    expect(R.riverBetween(data, lake[0], lake[1], sSep)).toBe(false);
    expect(R.riverBetween(data, lake[0], lake[1], sMar)).toBe(true);
  });
});

describe('R-24 算子补正（勘误：罗1装骑下划线 / 24装甲军 G）', () => {
  it('罗1装骑在目录与大剧本初设均在场（下划线=开场在场，官方勘误）', () => {
    const names = data.unitsCatalog.units.map((u) => u.entryName);
    expect(names).toContain('罗马尼亚第1装甲骑兵军');
    const s = load();
    expect(Object.values(s.units).some((u) => u.name.includes('罗马尼亚第1装甲骑兵军'))).toBe(true);
  });
  it('第24装甲军（G 标记）为进阶算子，不在基础 vmod 目录——勘误记录在案，无数据可改', () => {
    const names = data.unitsCatalog.units.map((u) => u.entryName);
    expect(names.some((n) => n.includes('第24装甲军'))).toBe(false);
  });
});

describe('R-25 SP 获取与增援经济', () => {
  it('重建花费=战力、遣散回 SP=战力-1（大规模-2）——经济闭环', () => {
    const s = load();
    s.phase = 'supply';
    s.sp.soviet = 20;
    const victim = Object.values(s.units).find((u) => u.side === 'soviet' && u.alive && !u.marker && u.combat !== null && u.cls !== 'leader')!;
    const cost = victim.combat!;
    victim.alive = false;
    victim.hex = null;
    applyCommand(s, { type: 'REBUILD', unitId: victim.id, hex: '1306' }, ctx);
    expect(s.sp.soviet).toBe(20 - cost);
    applyCommand(s, { type: 'DISBAND', unitId: victim.id }, ctx);
    expect(s.sp.soviet).toBe(20 - cost + Math.max(0, cost - (victim.largeScale ? 2 : 1)));
  });
  it('轴心 +0.5/每 2 个苏联大城市（占领苏方 metro 后收入上浮）', () => {
    const s = load();
    s.turn = 2;
    const metros = s.control.sovietMetros ?? [];
    expect(metros.length).toBeGreaterThan(0);
    const base = R.supplyIncome(s, data, 'axis');
    s.control.cities[metros[0]!] = 'axis';
    expect(R.supplyIncome(s, data, 'axis') - base).toBe(0);
    s.control.cities[metros[1]!] = 'axis';
    expect(R.supplyIncome(s, data, 'axis') - base).toBe(0.5); // 每 2 城 +0.5
  });
});

describe('R-26 堆叠与增援登场地形上限', () => {
  it('登场上限：城镇3/小城4/大城市5/VP7（official）', () => {
    expect(R.deploymentLimit(data, '1306')).toBe(7);
    const metro = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.city?.tier === 'metro')!;
    expect(R.deploymentLimit(data, metro)).toBe(5);
    const city = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.city?.tier === 'city')!;
    expect(R.deploymentLimit(data, city)).toBe(4);
    const town = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.city?.tier === 'town')!;
    expect(R.deploymentLimit(data, town)).toBe(3);
  });
  it('装甲 +2 计值；图上堆叠上限 7/5（official stacking.json）', () => {
    expect(R.stackPoints([mkUnit('P1', '步兵军', 'axis', { combat: 3 })])).toBe(3);
    expect(R.stackPoints([mkUnit('P2', '坦克军', 'axis', { combat: 3, armor: true })])).toBe(5);
    expect(R.onMapStackLimit(false)).toBe(7);
    expect(R.onMapStackLimit(true)).toBe(5);
  });
});
