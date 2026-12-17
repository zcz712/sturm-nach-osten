import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';
import { loadScenario, scenarioByName } from '../src/core/scenario-loader.js';
import { applyCommand, rollWeather, type EngineContext } from '../src/core/engine.js';
import { cloneState } from '../src/core/state.js';
import * as R8 from '../src/core/rules.js';
import type { Command, GameEvent } from '../src/core/commands.js';

const data = loadRulesData();
const barb = scenarioByName(data, '剧本1：巴巴罗萨行动');

/** 确定性 RNG 桩：给定骰点序列（1-6），循环取用 */
function riggedRng(rolls: number[]): () => number {
  let i = 0;
  return () => {
    const r = rolls[i % rolls.length]!;
    i += 1;
    return (r - 1) / 6;
  };
}

const ctx: EngineContext = { data, rng: riggedRng([3]) };

function load() {
  return loadScenario(data, barb, { seed: 42 });
}

/** 找一对相邻敌对单位（轴心行动时进攻苏军；守格限平地避免山地防御 +1 干扰比值） */
function findAttackPair(state: ReturnType<typeof load>) {
  const soviet = Object.values(state.units).filter((u) => u.side === 'soviet' && u.alive && !u.marker && !u.noZoc && u.combat !== null
    && u.hex && data.map.hexes[u.hex]!.terrain === 'clear');
  const axis = Object.values(state.units).filter((u) => u.side === 'axis' && u.alive && !u.marker && !u.noZoc && u.combat !== null);
  for (const a of axis) {
    for (const d of soviet) {
      if (a.hex && d.hex && areAdj(a.hex, d.hex)) return { attacker: a, defender: d };
    }
  }
  throw new Error('找不到相邻敌对单位（平地守格）');
}

/** 给全部作战单位加免除标记（阶段机测试跳过攻击义务门） */
function exemptAll(state: ReturnType<typeof load>) {
  for (const u of Object.values(state.units)) {
    if (!u.marker && !u.noZoc && u.cls !== 'leader') u.markers.push('attack-exempt');
  }
}

import { areAdjacent as areAdj } from '../src/core/hex.js';

function runCommands(state: ReturnType<typeof load>, cmds: Command[]): GameEvent[] {
  const all: GameEvent[] = [];
  for (const c of cmds) all.push(...applyCommand(state, c, ctx));
  return all;
}

describe('命令引擎（m1-cmd）', () => {
  it('四阶段推进：supply→movement→recovery→combat，战斗后换边轴→苏', () => {
    const s = load();
    exemptAll(s);
    expect(s.phase).toBe('supply');
    runCommands(s, [{ type: 'END_PHASE' }]);
    expect(s.phase).toBe('movement');
    expect(s.activeSide).toBe('axis');
    runCommands(s, [{ type: 'END_PHASE' }]);
    expect(s.phase).toBe('recovery');
    runCommands(s, [{ type: 'END_PHASE' }]);
    expect(s.phase).toBe('combat');
    runCommands(s, [{ type: 'END_PHASE' }]);
    expect(s.activeSide).toBe('soviet');
    expect(s.phase).toBe('supply');
    expect(s.turn).toBe(1);
  });

  it('苏军战斗阶段结束 → 回合 +1、轴心行动、天气按状态机结算', () => {
    const s = load();
    exemptAll(s);
    for (let i = 0; i < 8; i++) applyCommand(s, { type: 'END_PHASE' }, ctx);
    expect(s.turn).toBe(2);
    expect(s.activeSide).toBe('axis');
    // 6 月是固定晴月：天气应仍 clear
    expect(s.weather).toBe('clear');
  });

  it('天气可变月转移：10 月天气由 9 月晴朗掷骰定（掷 3 → rain，transitions 官方行）', () => {
    const s = load();
    s.turn = 5; // 回合 5 = 10 月（1941.6 起步）；9 月为固定晴月
    s.weather = 'clear';
    s.rng.calls = 0;
    const ev = rollWeather(s, { data, rng: riggedRng([3]) });
    expect(ev).toMatchObject({ type: 'weather-changed', weather: 'rain', roll: 3 });
    expect(s.weather).toBe('rain');
  });

  it('冬季固定月：12 月直接降雪无掷骰', () => {
    const s = load();
    s.turn = 7; // 1941.12
    s.weather = 'clear';
    s.rng.calls = 0;
    const ev = rollWeather(s, { data, rng: riggedRng([1]) });
    expect(ev).toMatchObject({ weather: 'snow', roll: null });
    expect(s.weather).toBe('snow');
  });

  it('宣言战斗 + 结算：DE 灭守、攻方战后推进占格、控制易手', () => {
    const s = load();
    const { attacker, defender } = findAttackPair(s);
    // 强制 DE：守方堆叠战力全置 0 → 比值封顶 7:1，表A行3 die3 = DE
    const originHex = defender.hex!;
    const stack = Object.values(s.units).filter(
      (u) => u.alive && u.hex === originHex && u.side === 'soviet' && !u.marker && !u.noZoc,
    );
    for (const u of stack) u.combat = 0;
    s.phase = 'combat';
    const declared = runCommands(s, [
      { type: 'DECLARE_COMBAT', attackerHex: attacker.hex!, defenderHex: originHex, unitIds: [attacker.id] },
    ]);
    expect(declared.some((e) => e.type === 'combat-declared')).toBe(true);
    const combatId = s.pendingCombats[0]!.id;
    const evs = runCommands(s, [{ type: 'RESOLVE_COMBAT', combatId }]);
    const resolved = evs.find((e) => e.type === 'combat-resolved')!;
    expect(resolved.type === 'combat-resolved' && resolved.result).toBe('DE');
    const defeated = s.units[defender.id]!;
    expect(defeated.alive).toBe(false);
    expect(s.units[attacker.id]!.hex).toBe(originHex); // 战后推进占守格
    const ctrl = evs.find((e) => e.type === 'control-changed');
    expect(ctrl).toBeTruthy();
  });

  it('DR 撤退：撤退后单位仍存活且位置合法', () => {
    const s = load();
    const { attacker, defender } = findAttackPair(s);
    // 精确 1:3：同格其余守军战力置 0，主守军 = 攻方战力×3 → 表A行3 die3 = DRi+AL
    const originHex = defender.hex!;
    const stack = Object.values(s.units).filter(
      (u) => u.alive && u.hex === originHex && u.side === 'soviet' && !u.marker && !u.noZoc && u.combat !== null,
    );
    for (const u of stack) u.combat = 0;
    const defs = s.units[defender.id]!;
    defs.combat = attacker.combat! * 3; // 平地守格无山地 +1（defenseStrength=combat）
    s.phase = 'combat';
    runCommands(s, [
      { type: 'DECLARE_COMBAT', attackerHex: attacker.hex!, defenderHex: originHex, unitIds: [attacker.id] },
    ]);
    const combatId = s.pendingCombats[0]!.id;
    const evs = runCommands(s, [{ type: 'RESOLVE_COMBAT', combatId }]);
    const resolved = evs.find((e) => e.type === 'combat-resolved');
    expect(resolved).toBeTruthy();
    expect(resolved!.type === 'combat-resolved' && resolved!.odds).toBe('1:3');
    expect(defs.alive).toBe(true); // 1:3 die3（桩恒 3）= DR
    expect(defs.hex).not.toBe(originHex); // 已撤出原格
  });

  it('非法命令：不改状态、返回 illegal 事件', () => {
    const s = load();
    const before = cloneState(s);
    const evs = runCommands(s, [
      { type: 'MOVE', unitId: 'U9999', path: ['1306', '1307'] },
      { type: 'DECLARE_COMBAT', attackerHex: '1306', defenderHex: '9999', unitIds: ['U0001'] },
    ]);
    expect(evs.every((e) => e.type === 'illegal')).toBe(true);
    expect(cloneState(s)).toEqual(before);
  });

  it('MOVE 路径应用：逐格相邻校验、末格=新位置', () => {
    const s = load();
    // 后方单位：起始不在敌 ZOC，目标格也远离敌 ZOC（避开跨敌 ZOC 拒绝——那是 R-08 正确行为）
    const u = Object.values(s.units).find((x) => x.side === 'axis' && !x.marker && !x.noZoc && x.hex
      && data.map.hexes[x.hex]!.terrain === 'clear'
      && !R8.inEnemyZoc(s, data, x.hex!, 'axis'))!;
    const from = u.hex!;
    let target: string | null = null;
    for (const key of Object.keys(data.map.hexes)) {
      if (areAdj(from, key) && data.map.hexes[key]!.terrain === 'clear'
        && !R8.inEnemyZoc(s, data, key, 'axis')
        && !Object.values(s.units).some((v) => v.alive && v.hex === key && v.id !== u.id)) { target = key; break; }
    }
    expect(target).not.toBeNull();
    s.phase = 'movement';
    const evs = runCommands(s, [{ type: 'MOVE', unitId: u.id, path: [from, target!] }]);
    expect(evs.some((e) => e.type === 'unit-moved')).toBe(true);
    expect(u.hex).toBe(target!);
  });

  it('遣散回池：普通单位 SP+=战力-1，大规模-2', () => {
    const s = load();
    const big = Object.values(s.units).find((u) => u.side === 'soviet' && u.largeScale && u.combat !== null && !u.marker)!;
    const before = s.sp.soviet;
    const evs = runCommands(s, [{ type: 'DISBAND', unitId: big.id }]);
    const disbanded = evs.find((e) => e.type === 'disbanded')!;
    expect(disbanded.type === 'disbanded' && disbanded.spGained).toBe(Math.max(0, big.combat! - 2));
    expect(s.sp.soviet).toBe(before + Math.max(0, big.combat! - 2));
    expect(big.alive).toBe(false);
    expect(big.hex).toBeNull();
  });

  it('SET_CONTROL 直接生效并可回放', () => {
    const s = load();
    const evs = runCommands(s, [{ type: 'SET_CONTROL', hex: '1306', side: 'axis' }]);
    expect(evs[0]).toMatchObject({ type: 'control-changed', hex: '1306', side: 'axis' });
    expect(s.control.cities['1306']).toBe('axis');
  });

  it('事件流纯数据可 JSON 序列化（日志回放前提）', () => {
    const s = load();
    const evs = runCommands(s, [
      { type: 'END_PHASE' },
      { type: 'SET_CONTROL', hex: '1306', side: 'axis' },
    ]);
    expect(JSON.parse(JSON.stringify(evs))).toEqual(evs);
  });
});
