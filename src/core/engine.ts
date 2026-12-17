/**
 * 命令引擎：applyCommand(state, command, ctx) → 事件流。
 *
 * 职责边界（m1-cmd）：结构合法性（单位存在/阶段匹配/相邻）在此检查；
 * 规则语义（移动力消耗/ZOC/堆叠/比值向防方取列/表A表B选择/战后推进）在
 * rules 模块（m1-rules）细化——引擎只做调度与状态变换，事件流是唯一输出。
 *
 * RNG：ctx.rng() 注入（m1-rng 接种子实现）；引擎内掷骰同时推进 state.rng.calls。
 */

import type { GameEvent, Command } from './commands.js';
import type { GameState, UnitInstance, PendingCombat } from './state.js';
import { areAdjacent, hexNeighbors, parseHex, formatHex, type EdgeSide } from './hex.js';
import type { RulesData } from './rules-data.js';
import type { Side } from './unit-spec.js';

export interface EngineContext {
  data: RulesData;
  /** 均匀 [0,1) 随机源（种子 RNG 在 m1-rng 接入；测试可注入确定性桩） */
  rng: () => number;
}

let combatSeq = 0;

function newCombatId(): string {
  return `C${++combatSeq}`;
}

/** 掷 1d6（记录 calls，保证回放一致性） */
function rollD6(state: GameState, ctx: EngineContext): number {
  state.rng.calls += 1;
  return 1 + Math.floor(ctx.rng() * 6);
}

function unit(state: GameState, id: string): UnitInstance | undefined {
  return state.units[id];
}

function liveCombatUnitsAt(state: GameState, hex: string, side: Side): UnitInstance[] {
  return Object.values(state.units).filter(
    (u) => u.alive && u.hex === hex && u.side === side && !u.marker && !u.noZoc && u.combat !== null,
  );
}

/** END_PHASE：supply→movement→recovery→combat→（换边/换回合） */
export function endPhase(state: GameState, ctx: EngineContext): GameEvent[] {
  const events: GameEvent[] = [];
  const side = state.activeSide;
  if (state.phase !== 'combat') {
    const order = ['supply', 'movement', 'recovery', 'combat'] as const;
    const next = order[state.phase === 'supply' ? 1 : state.phase === 'movement' ? 2 : 3]!;
    state.phase = next;
    events.push({ type: 'phase-changed', side, phase: next, turn: state.turn });
    return events;
  }
  // 战斗阶段结束 → 换边或换回合
  state.pendingCombats = [];
  if (side === 'axis') {
    state.activeSide = 'soviet';
    state.phase = 'supply';
    events.push({ type: 'phase-changed', side: 'soviet', phase: 'supply', turn: state.turn });
    return events;
  }
  // 苏军战斗阶段结束 → 新回合：轴心补员阶段 + 天气结算
  state.turn += 1;
  state.activeSide = 'axis';
  state.phase = 'supply';
  events.push({ type: 'phase-changed', side: 'axis', phase: 'supply', turn: state.turn });
  const w = rollWeather(state, ctx);
  if (w) events.push(w);
  return events;
}

/**
 * 天气状态机（weather.json transitions，官方直读）：
 * 进入新回合月份时：固定月直接置位；可变月查「源月+源天气」转移行
 * （transition.month=源月、toMonth=新月），有骰表掷 1d6，无骰直转。
 */
export function rollWeather(state: GameState, ctx: EngineContext): GameEvent | null {
  const monthly = ctx.data.spTable.monthly;
  const row = monthly[state.turn - 1];
  if (!row) return null;
  const month = String(row.month).padStart(2, '0');
  const fixedEntry = Object.entries(ctx.data.weather.fixedMonths).find(
    ([, months]) => months?.includes(month),
  );
  if (fixedEntry) {
    const w = fixedEntry[0] as GameState['weather'];
    if (state.weather !== w) {
      state.weather = w;
      return { type: 'weather-changed', weather: w, turn: state.turn, roll: null };
    }
    return null;
  }
  const prevRow = monthly[state.turn - 2];
  const prevMonth = prevRow ? String(prevRow.month).padStart(2, '0') : null;
  const t = ctx.data.weather.transitions.find(
    (tr) => tr.toMonth === month && (prevMonth === null || tr.month === prevMonth) && tr.fromWeather === state.weather,
  );
  if (!t) return null; // 无转移行（数据缺口）：维持原天气，m1-rules 报告
  if (t.rolls) {
    const die = rollD6(state, ctx);
    const w = t.rolls[String(die)];
    if (w && w !== state.weather) {
      state.weather = w;
      return { type: 'weather-changed', weather: w, turn: state.turn, roll: die };
    }
    return { type: 'weather-changed', weather: state.weather, turn: state.turn, roll: die };
  }
  // 无掷骰直转（10月/11月/4月等）
  if (t.to && t.to !== state.weather) {
    state.weather = t.to;
    return { type: 'weather-changed', weather: t.to, turn: state.turn, roll: null };
  }
  return null;
}

/** CRT 比值列解析："3:2"→1.5、"9:1"→9 */
function parseOdds(col: string): number {
  const [a, b] = col.split(':').map(Number) as [number, number];
  return a / b;
}

/** 从列名数组选比值列：取 ≤ 实际比值的最大列（比值向防方取列） */
function pickColumn(columns: string[], ratio: number): string {
  let best = columns[0]!;
  for (const c of columns) {
    if (parseOdds(c) <= ratio) best = c;
  }
  return best;
}

/** 表选择：轴心默认 A，苏军默认 B；雨雪回合轴心用 B（official，CRT meta 记载） */
function pickTable(data: RulesData, attacker: Side, weather: string) {
  if (attacker === 'soviet') return data.crtB;
  if (weather === 'rain' || weather === 'snow') return data.crtB;
  return data.crtA;
}

/** 战斗结算（DE 灭 / DR 撤退：撤退目标=相邻无单位格，无则灭——细则 m1-rules 替换） */
export function resolveCombat(state: GameState, pc: PendingCombat, ctx: EngineContext): GameEvent[] {
  const events: GameEvent[] = [];
  const attackers = pc.unitIds
    .map((id) => unit(state, id))
    .filter((u): u is UnitInstance => !!u && u.alive && u.combat !== null);
  if (attackers.length === 0) return [{ type: 'illegal', command: { type: 'RESOLVE_COMBAT', combatId: pc.id }, reason: '无有效进攻单位' }];
  const attackerSide = attackers[0]!.side;
  const defenders = liveCombatUnitsAt(state, pc.defenderHex, attackerSide === 'axis' ? 'soviet' : 'axis');
  const attack = attackers.reduce((s, u) => s + (u.combat ?? 0), 0);
  const defense = defenders.reduce((s, u) => s + (u.combat ?? 0), 0);
  const table = pickTable(ctx.data, attackerSide, state.weather);
  const ratio = defense === 0 ? 99 : attack / defense;
  const col = pickColumn(table.columns, ratio);
  const die = rollD6(state, ctx);
  const result = (table.rows as Record<string, string[]>)[String(die)]![table.columns.indexOf(col)]!;
  events.push({ type: 'combat-resolved', combatId: pc.id, die, odds: col, result });

  if (result.includes('DE') || result === 'DX' || result === '2X') {
    for (const d of defenders) {
      d.alive = false;
      d.hex = null;
      events.push({ type: 'unit-eliminated', unitId: d.id, hex: pc.defenderHex });
      if (result === 'DX') {
        // 互换：进攻方退回原格（已在原格则不动），守格被占
        events.push({ type: 'control-changed', hex: pc.defenderHex, side: attackerSide });
        state.control.cities[pc.defenderHex] = attackerSide;
      }
    }
    if (result === 'DE') {
      // DE 后攻方战后推进（默认 1 格，装甲 2 格——细则 m1-rules；此处直接占守格）
      for (const a of attackers) {
        const from = a.hex;
        a.hex = pc.defenderHex;
        events.push({ type: 'advance-after-combat', unitId: a.id, from: from!, to: pc.defenderHex });
      }
      events.push({ type: 'control-changed', hex: pc.defenderHex, side: attackerSide });
      state.control.cities[pc.defenderHex] = attackerSide;
    }
  } else if (result.includes('DR')) {
    for (const d of defenders) {
      const from = d.hex!;
      // 撤退目标：与守格相邻、无任何存活单位、不是攻方格（细则 m1-rules 全量替换）
      const p = parseHex(from)!;
      const neighbors = hexNeighbors(p.col, p.row);
      const options: string[] = [];
      for (const dir of Object.keys(neighbors) as EdgeSide[]) {
        const n = neighbors[dir];
        const key = formatHex(n.col, n.row);
        if (
          key !== pc.attackerHex &&
          ctx.data.map.hexes[key] &&
          ctx.data.map.hexes[key]!.terrain !== 'water' &&
          !Object.values(state.units).some((u) => u.alive && u.hex === key)
        ) {
          options.push(key);
        }
      }
      if (options.length === 0) {
        d.alive = false;
        d.hex = null;
        events.push({ type: 'unit-eliminated', unitId: d.id, hex: from });
      } else {
        d.hex = options[0]!;
        events.push({ type: 'unit-retreated', unitId: d.id, from, to: options[0]! });
      }
    }
  }
  // AE/AL/EX 等其余战果：守方不动；攻方战损 m1-rules 全量实现
  state.combatsResolved += 1;
  return events;
}

/**
 * 应用命令（唯一入口）。非法命令返回 illegal 事件且不改动状态。
 */
export function applyCommand(state: GameState, cmd: Command, ctx: EngineContext): GameEvent[] {
  switch (cmd.type) {
    case 'END_PHASE':
      return endPhase(state, ctx);

    case 'DECLARE_STRATEGIC': {
      const u = unit(state, cmd.unitId);
      if (!u || !u.alive) return illegal(cmd, '单位不存在或已灭');
      if (state.phase !== 'movement' || state.activeSide !== u.side) return illegal(cmd, '非本单位移动阶段');
      if (!u.markers.includes('strategic-declared')) u.markers.push('strategic-declared');
      return [{ type: 'strategic-declared', unitId: u.id }];
    }

    case 'MOVE': {
      const u = unit(state, cmd.unitId);
      if (!u || !u.alive) return illegal(cmd, '单位不存在或已灭');
      if (state.phase !== 'movement' || state.activeSide !== u.side) return illegal(cmd, '非本单位移动阶段');
      if (cmd.path.length < 2 || cmd.path[0] !== u.hex) return illegal(cmd, '路径首格必须为当前格');
      // 逐格应用（移动力消耗/进出敌 ZOC 合法性在 m1-rules；此处校验格存在+相邻）
      const events: GameEvent[] = [];
      for (let i = 1; i < cmd.path.length; i++) {
        const from = cmd.path[i - 1]!;
        const to = cmd.path[i]!;
        if (!ctx.data.map.hexes[to]) return illegal(cmd, `目标格不存在 ${to}`);
        if (!areAdjacent(from, to)) return illegal(cmd, `格不相邻 ${from}->${to}`);
        u.hex = to;
        events.push({ type: 'unit-moved', unitId: u.id, from, to, costMp: 0 });
      }
      u.markers = u.markers.filter((m) => m !== 'strategic-declared');
      return events;
    }

    case 'DECLARE_COMBAT': {
      if (state.phase !== 'combat') return illegal(cmd, '非战斗阶段');
      const attackers = cmd.unitIds.map((id) => unit(state, id));
      if (attackers.some((u) => !u || !u.alive)) return illegal(cmd, '进攻单位不存在或已灭');
      if (attackers.some((u) => u!.hex !== cmd.attackerHex)) return illegal(cmd, '进攻单位不在宣言格');
      if (attackers.some((u) => u!.side !== state.activeSide)) return illegal(cmd, '非当前行动方单位');
      if (!areAdjacent(cmd.attackerHex, cmd.defenderHex)) return illegal(cmd, '守格必须与攻格相邻');
      const pc: PendingCombat = {
        id: newCombatId(),
        attackerHex: cmd.attackerHex,
        defenderHex: cmd.defenderHex,
        unitIds: cmd.unitIds,
      };
      state.pendingCombats.push(pc);
      return [{ type: 'combat-declared', combatId: pc.id, attackerHex: pc.attackerHex, defenderHex: pc.defenderHex }];
    }

    case 'RESOLVE_COMBAT': {
      if (state.phase !== 'combat') return illegal(cmd, '非战斗阶段');
      const pc = state.pendingCombats.find((c) => c.id === cmd.combatId);
      if (!pc) return illegal(cmd, '战斗未宣言或已结算');
      const events = resolveCombat(state, pc, ctx);
      state.pendingCombats = state.pendingCombats.filter((c) => c.id !== cmd.combatId);
      return events;
    }

    case 'DISBAND': {
      const u = unit(state, cmd.unitId);
      if (!u || !u.alive) return illegal(cmd, '单位不存在或已灭');
      if (u.marker || u.combat === null) return illegal(cmd, '标记/无战力单位不可遣散');
      const gain = Math.max(0, u.combat - (u.largeScale ? 2 : 1));
      u.alive = false;
      u.hex = null;
      state.sp[u.side] += gain;
      return [{ type: 'disbanded', unitId: u.id, spGained: gain }];
    }

    case 'SET_MARKERS': {
      const u = unit(state, cmd.unitId);
      if (!u) return illegal(cmd, '单位不存在');
      for (const m of cmd.add) if (!u.markers.includes(m)) u.markers.push(m);
      u.markers = u.markers.filter((m) => !cmd.remove.includes(m));
      return [{ type: 'markers-changed', unitId: u.id, markers: [...u.markers] }];
    }

    case 'SET_CONTROL': {
      if (cmd.side === null) delete state.control.cities[cmd.hex];
      else state.control.cities[cmd.hex] = cmd.side;
      return [{ type: 'control-changed', hex: cmd.hex, side: cmd.side }];
    }

    default:
      return illegal(cmd, '未知命令');
  }
}

function illegal(cmd: Command, reason: string): GameEvent[] {
  return [{ type: 'illegal', command: cmd, reason }];
}
