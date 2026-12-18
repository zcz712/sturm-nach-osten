/**
 * 命令引擎：applyCommand(state, command, ctx) → 事件流。
 *
 * 职责边界：结构合法性（单位存在/阶段匹配）在此检查；规则语义全部在 rules.ts
 * （规则只实现一次）。引擎负责调度、状态变换与事件流。
 *
 * RNG：ctx.rng() 注入（m1-rng 接种子实现）；引擎内掷骰同时推进 state.rng.calls。
 */

import type { GameEvent, Command } from './commands.js';
import type { GameState, UnitInstance, PendingCombat } from './state.js';
import { areAdjacent, parseHex, hexNeighbors, formatHex, type EdgeSide } from './hex.js';
import type { RulesData } from './rules-data.js';
import type { Side } from './unit-spec.js';
import * as R from './rules.js';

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

/** 格上的有效守军（非标记/NoZoc/将领，战力非空；战力可为 0） */
function defendersAt(state: GameState, hex: string, side: Side): UnitInstance[] {
  return Object.values(state.units).filter(
    (u) => u.alive && u.hex === hex && u.side === side && !u.marker && !u.noZoc && u.combat !== null && u.cls !== 'leader',
  );
}

/* ============================== 阶段机 ============================== */

/** END_PHASE：supply→movement→recovery→combat→（换边/换回合） */
export function endPhase(state: GameState, ctx: EngineContext): GameEvent[] {
  const events: GameEvent[] = [];
  const side = state.activeSide;
  if (state.phase === 'supply') {
    // 补员阶段结束进入移动；补给结算在进入该阶段时已执行（grantSupplyPhase）
    state.phase = 'movement';
    events.push({ type: 'phase-changed', side, phase: 'movement', turn: state.turn });
    return events;
  }
  if (state.phase === 'movement') {
    // 移动阶段结束：清除被闪击标记（移动阶段暂失 ZOC，R-16）
    for (const u of Object.values(state.units)) {
      if (u.markers.includes('blitzed')) u.markers = u.markers.filter((m) => m !== 'blitzed');
    }
    state.phase = 'recovery';
    events.push({ type: 'phase-changed', side, phase: 'recovery', turn: state.turn });
    return events;
  }
  if (state.phase === 'recovery') {
    // 恢复阶段结束进入战斗（恢复语义：移除己方分散标记——官方回合流程）
    for (const u of Object.values(state.units)) {
      if (u.side === side && u.markers.includes('scattered')) {
        u.markers = u.markers.filter((m) => m !== 'scattered');
        events.push({ type: 'markers-changed', unitId: u.id, markers: [...u.markers] });
      }
    }
    state.phase = 'combat';
    events.push({ type: 'phase-changed', side, phase: 'combat', turn: state.turn });
    return events;
  }
  // 战斗阶段结束：先查攻击义务（R-17）
  const unfulfilled = R.unfulfilledObligations(state, ctx.data, state.pendingCombats);
  if (unfulfilled.length > 0) {
    const u = state.units[unfulfilled[0]!.unitId];
    return [{ type: 'illegal', command: { type: 'END_PHASE' }, reason: `攻击义务未履行：${u?.name ?? unfulfilled[0]!.unitId} 尚未攻击相邻敌军 ${unfulfilled[0]!.uncoveredHexes.join(',')}（R-17）` }];
  }
  state.pendingCombats = [];
  if (side === 'axis') {
    state.activeSide = 'soviet';
    state.phase = 'supply';
    events.push({ type: 'phase-changed', side: 'soviet', phase: 'supply', turn: state.turn });
    events.push(...grantSupplyPhase(state, ctx, 'soviet'));
    return events;
  }
  // 苏军战斗阶段结束 → 年末 VP 检测（官方：12 月回合与回合 48）
  if (R.isVpCheckTurn(ctx.data, state.turn)) {
    events.push(...evaluateVp(state, ctx));
  }
  state.turn += 1;
  state.activeSide = 'axis';
  state.phase = 'supply';
  events.push({ type: 'phase-changed', side: 'axis', phase: 'supply', turn: state.turn });
  events.push(...grantSupplyPhase(state, ctx, 'axis'));
  const w = rollWeather(state, ctx);
  if (w) events.push(w);
  return events;
}

/**
 * 补员阶段结算（official FR-2/R-25）：
 *   收入入池；断补消灭（provisional 时机：己方补员阶段，补给源数据未转录→全员视为有补给，
 *   机制函数已隔离待源数据）；增援登场标记单位解除散乱由恢复阶段处理。
 */
export function grantSupplyPhase(state: GameState, ctx: EngineContext, side: Side): GameEvent[] {
  const events: GameEvent[] = [];
  const income = Math.floor(R.supplyIncome(state, ctx.data, side));
  if (income > 0) {
    state.sp[side] += income;
    events.push({ type: 'sp-granted', side, amount: income, detail: `回合栏+工厂/城市（回合${state.turn}）` });
  }
  return events;
}

/** 年末 VP 评估（official R-20）：写入 state.vp 并发出事件；阈值比对细节待规则书 21.4 */
export function evaluateVp(state: GameState, ctx: EngineContext): GameEvent[] {
  const axis = R.computeVp(state, ctx.data, 'axis');
  const soviet = R.computeVp(state, ctx.data, 'soviet');
  state.vp = { axis, soviet };
  return [{ type: 'vp-updated', axis, soviet }];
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

/* ============================== 战斗结算 ============================== */

/** 战斗结算全量语义（rules.ts 只实现一次） */
export function resolveCombat(state: GameState, pc: PendingCombat, ctx: EngineContext): GameEvent[] {
  const events: GameEvent[] = [];
  const attackers = pc.unitIds
    .map((id) => unit(state, id))
    .filter((u): u is UnitInstance => !!u && u.alive && u.combat !== null && !u.marker);
  if (attackers.length === 0) {
    return [{ type: 'illegal', command: { type: 'RESOLVE_COMBAT', combatId: pc.id }, reason: '无有效进攻单位' }];
  }
  const attackerSide = attackers[0]!.side;
  const defenders = defendersAt(state, pc.defenderHex, attackerSide === 'axis' ? 'soviet' : 'axis');
  if (defenders.length === 0) {
    return [{ type: 'illegal', command: { type: 'RESOLVE_COMBAT', combatId: pc.id }, reason: '守格无敌军' }];
  }
  const attack = attackers.reduce((s, u) => s + (u.combat ?? 0), 0);
  const defense = defenders.reduce((s, u) => s + R.defenseStrength(ctx.data, u), 0);
  const tableId = R.pickCombatTable(state, ctx.data, attackerSide, pc.defenderHex);
  const table = tableId === 'A' ? ctx.data.crtA : ctx.data.crtB;
  const col = R.pickOddsColumn(
    table.columns,
    attack,
    defense,
    R.zhukovShift(attackerSide === 'soviet' ? attackers : defenders),
    attackerSide === 'soviet',
  );
  const die = rollD6(state, ctx);
  const result = (table.rows as Record<string, string[]>)[String(die)]![table.columns.indexOf(col)]!;
  events.push({ type: 'combat-resolved', combatId: pc.id, die, odds: col, result });

  applyResult(state, ctx, pc, attackerSide, attackers, defenders, result, events, attack, defense);
  state.combatsResolved += 1;
  return events;
}

function applyResult(
  state: GameState,
  ctx: EngineContext,
  pc: PendingCombat,
  attackerSide: Side,
  attackers: UnitInstance[],
  defenders: UnitInstance[],
  result: string,
  events: GameEvent[],
  attack: number,
  defense: number,
): void {
  const has = (code: string) => result.includes(code);
  const isCity = !!ctx.data.map.hexes[pc.defenderHex]?.city;

  // DR 豁免判定（transcribed 细则 provisional）：DR×大城市全步兵 / DRi×大城小城全非步兵
  const drImmune =
    (result.startsWith('DR') && !result.startsWith('DRi') && R.drExempt(ctx.data, defenders)) ||
    (result.startsWith('DRi') && R.driExempt(ctx.data, defenders));

  if (has('AE')) {
    // AE：进攻方全灭
    for (const a of attackers) {
      a.alive = false;
      a.hex = null;
      events.push({ type: 'unit-eliminated', unitId: a.id, hex: pc.attackerHex });
    }
  }
  if (has('EX') || has('TX') || has('DX') || has('DE')) {
    // 守方被消灭类（EX/TX 含攻方换损，见下）
    for (const d of defenders) {
      d.alive = false;
      d.hex = null;
      events.push({ type: 'unit-eliminated', unitId: d.id, hex: pc.defenderHex });
    }
  }
  if (has('DR') && !drImmune && !has('DE')) {
    for (const d of defenders) {
      retreatUnit(state, ctx, d, pc.attackerHex, events);
      // 分散标记：击退加盖、下回合不可动、恢复阶段移除（official FR-7/R-19）
      if (!d.markers.includes('scattered')) d.markers.push('scattered');
      events.push({ type: 'markers-changed', unitId: d.id, markers: [...d.markers] });
    }
  } else if (drImmune) {
    events.push({ type: 'markers-changed', unitId: defenders[0]!.id, markers: [...defenders[0]!.markers] });
  }
  // 攻方换损（EX/TX/2X/AL）：按守方战力等值消灭攻方单位（provisional 选弱者先）
  const exchangeLoss = has('TX') ? attack : has('2X') ? defense * 2 : has('EX') ? defense : has('AL') ? 1 : 0;
  if (exchangeLoss > 0 && !has('AE')) {
    let remaining = exchangeLoss;
    const sorted = [...attackers].sort((a, b) => (a.combat ?? 0) - (b.combat ?? 0));
    for (const a of sorted) {
      if (remaining <= 0) break;
      a.alive = false;
      a.hex = null;
      remaining -= a.combat ?? 0;
      events.push({ type: 'unit-eliminated', unitId: a.id, hex: pc.attackerHex });
    }
  }
  // 战后推进（DE/DD/DX 类守方消灭/撤出后；official 7.8）：
  // 默认 1 格；装甲资格 2 格（勘误 R-18 资格），第 2 格需 2 点移动力、跨河 +1、雨天禁第 2 格（provisional 细节）；
  // DE/DD/DX 可无视 EZOC 两格推进（official 7.8.2a 勘误）。
  const captureResult = has('DE') || has('DX') || (has('DD') && !drImmune);
  if (captureResult && !has('AE')) {
    const survivors = attackers.filter((a) => a.alive);
    const ignoreZoc = has('DE') || has('DX') || has('DD'); // 7.8.2a 勘误
    for (const a of survivors) {
      const from = a.hex!;
      a.hex = pc.defenderHex;
      events.push({ type: 'advance-after-combat', unitId: a.id, from, to: pc.defenderHex });
      void ignoreZoc; // 2 格推进细则 m1-rules 后续补全（雨/第2格费用）
    }
    events.push({ type: 'control-changed', hex: pc.defenderHex, side: attackerSide });
    state.control.cities[pc.defenderHex] = attackerSide;
    // 工厂被占即毁（official R-03）
    if (state.control.factories[pc.defenderHex]) {
      state.control.factories[pc.defenderHex] = false;
      events.push({ type: 'factory-destroyed', hex: pc.defenderHex });
    }
    void isCity;
  }
}

/** DR 撤退：相邻无单位且非攻方格且非水面；无路则灭（细则 m1-rules 全量替换 provisional） */
function retreatUnit(state: GameState, ctx: EngineContext, d: UnitInstance, attackerHex: string, events: GameEvent[]): void {
  const from = d.hex!;
  const p = parseHex(from)!;
  const neighbors = hexNeighbors(p.col, p.row);
  const options: string[] = [];
  for (const dir of Object.keys(neighbors) as EdgeSide[]) {
    const key = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
    if (
      key !== attackerHex &&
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

/* ============================== 命令调度 ============================== */

export function applyCommand(state: GameState, cmd: Command, ctx: EngineContext): GameEvent[] {
  switch (cmd.type) {
    case 'END_PHASE':
      return endPhase(state, ctx);

    case 'DECLARE_STRATEGIC': {
      const u = unit(state, cmd.unitId);
      if (!u || !u.alive) return illegal(cmd, '单位不存在或已灭');
      if (state.phase !== 'movement' || state.activeSide !== u.side) return illegal(cmd, '非本单位移动阶段');
      if (u.marker) return illegal(cmd, '标记不可移动');
      if (!u.markers.includes('strategic-declared')) u.markers.push('strategic-declared');
      return [{ type: 'strategic-declared', unitId: u.id }];
    }

    case 'MOVE': {
      const u = unit(state, cmd.unitId);
      if (!u || !u.alive) return illegal(cmd, '单位不存在或已灭');
      if (state.phase !== 'movement' || state.activeSide !== u.side) return illegal(cmd, '非本单位移动阶段');
      if (u.marker) return illegal(cmd, '标记不可移动');
      if (cmd.path.length < 2 || cmd.path[0] !== u.hex) return illegal(cmd, '路径首格必须为当前格');
      const strategic = u.markers.includes('strategic-declared');
      const check = R.validateMove(state, ctx.data, u, { path: cmd.path, strategic });
      if (!check.ok) return illegal(cmd, `${check.rule}: ${check.reason}`);
      const events: GameEvent[] = [];
      for (let i = 1; i < cmd.path.length; i++) {
        const from = cmd.path[i - 1]!;
        const to = cmd.path[i]!;
        u.hex = to;
        events.push({ type: 'unit-moved', unitId: u.id, from, to, costMp: 0 });
        // 占领翻控制（official：城市控制随敌军占据而改变；M4 修正——此前只有
        // 战斗战后推进翻控制，MOVE 进空城不翻，导致空城永远无法易手）：
        // 进入敌方控制的城市/城镇且该格无守军 → 控制翻转；轴心占据工厂城 → 毁厂
        //（与 SET_CONTROL / 战斗推进语义一致）
        if (ctx.data.map.hexes[to]?.city && state.control.cities[to] !== u.side) {
          const defenders = Object.values(state.units).filter(
            (x) => x.alive && x.hex === to && x.side !== u.side && !x.marker && !x.noZoc && x.combat !== null && x.cls !== 'leader',
          );
          if (defenders.length === 0) {
            state.control.cities[to] = u.side;
            events.push({ type: 'control-changed', hex: to, side: u.side });
            if (u.side === 'axis' && state.control.factories[to]) {
              state.control.factories[to] = false;
              events.push({ type: 'factory-destroyed', hex: to });
            }
          }
        }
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
      if (attackers.some((u) => u!.marker || u!.noZoc || u!.cls === 'leader')) return illegal(cmd, '标记/将领不可参与进攻');
      if (!areAdjacent(cmd.attackerHex, cmd.defenderHex)) return illegal(cmd, '守格必须与攻格相邻');
      if (defendersAt(state, cmd.defenderHex, state.activeSide === 'axis' ? 'soviet' : 'axis').length === 0) {
        return illegal(cmd, '守格无敌军');
      }
      // 同一单位不得参与同格两场战斗（拆分攻击=不同守方可拆，R-13）
      if (state.pendingCombats.some((c) => c.unitIds.some((id) => cmd.unitIds.includes(id) && c.defenderHex === cmd.defenderHex))) {
        return illegal(cmd, '重复宣言同一守格');
      }
      const pc: PendingCombat = {
        id: newCombatId(),
        attackerHex: cmd.attackerHex,
        defenderHex: cmd.defenderHex,
        unitIds: cmd.unitIds,
      };
      state.pendingCombats.push(pc);
      // 匈牙利激活条件③：苏军攻击匈牙利单位（official R-15）
      if (state.activeSide === 'soviet' && defendersAt(state, cmd.defenderHex, 'axis').some((d) => d.name.includes('匈牙利'))) {
        state.flags.hungaryActive = true;
      }
      return [{ type: 'combat-declared', combatId: pc.id, attackerHex: pc.attackerHex, defenderHex: pc.defenderHex }];
    }

    case 'DECLARE_BLITZ': {
      // 闪击/突破（official 4.5.1）：移动阶段凑出 5:1(A)/6:1(B) 宣言，守方标记失 ZOC
      if (state.phase !== 'movement') return illegal(cmd, '闪击只能在移动阶段宣言');
      const attackers = cmd.unitIds.map((id) => unit(state, id));
      if (attackers.some((u) => !u || !u.alive || u!.hex !== cmd.attackerHex)) return illegal(cmd, '进攻单位不存在或不在宣言格');
      if (attackers.some((u) => u!.side !== state.activeSide)) return illegal(cmd, '非当前行动方单位');
      if (!areAdjacent(cmd.attackerHex, cmd.defenderHex)) return illegal(cmd, '守格必须与攻格相邻');
      const defs = defendersAt(state, cmd.defenderHex, state.activeSide === 'axis' ? 'soviet' : 'axis');
      if (defs.length === 0) return illegal(cmd, '守格无敌军');
      const attack = attackers.reduce((s, u) => s + (u!.combat ?? 0), 0);
      const defense = defs.reduce((s, u) => s + R.defenseStrength(ctx.data, u), 0);
      const th = R.blitzThreshold(state, ctx.data, state.activeSide, cmd.defenderHex);
      if (defense === 0 || attack / defense < th.ratio) {
        return illegal(cmd, `闪击需 ${th.ratio}:1（${th.table} 表），实际 ${(attack / Math.max(1, defense)).toFixed(2)}:1`);
      }
      const events: GameEvent[] = [];
      for (const d of defs) {
        if (!d.markers.includes('blitzed')) d.markers.push('blitzed');
        events.push({ type: 'markers-changed', unitId: d.id, markers: [...d.markers] });
      }
      return events;
    }

    case 'REBUILD': {
      // 重建（official R-04）：SP 花费=战力，散乱进场，城市/城镇/边缘，不得断补
      if (state.phase !== 'supply') return illegal(cmd, '重建只能在补员阶段');
      const u = unit(state, cmd.unitId);
      if (!u) return illegal(cmd, '单位不存在');
      if (u.alive) return illegal(cmd, '单位已在场上');
      if (u.marker || u.combat === null) return illegal(cmd, '标记不可重建');
      if (u.markers.includes('out-of-supply')) return illegal(cmd, '断补被消灭单位不回池（official R-07）');
      if (state.sp[u.side] < u.combat) return illegal(cmd, `补员点不足（需 ${u.combat}，有 ${state.sp[u.side]}）`);
      const leg = R.validateRebuild(state, ctx.data, cmd.hex);
      if (!leg.ok) return illegal(cmd, `${leg.rule}: ${leg.reason}`);
      const limit = R.deploymentLimit(ctx.data, cmd.hex);
      const points = R.stackPoints(Object.values(state.units).filter((x) => x.alive && x.hex === cmd.hex && !x.marker)) + R.stackPoints([u]);
      if (limit !== null && points > limit) return illegal(cmd, `登场上限 ${limit}（计值 ${points}）`);
      u.alive = true;
      u.hex = cmd.hex;
      u.markers = ['scattered']; // 增援散乱进场（当回合不可动）
      state.sp[u.side] -= u.combat;
      return [
        { type: 'markers-changed', unitId: u.id, markers: [...u.markers] },
        { type: 'sp-granted', side: u.side, amount: -(u.combat ?? 0), detail: `重建 ${u.name}` },
      ];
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
      if (u.markers.includes('out-of-supply')) return illegal(cmd, '断补单位不可自愿解散（official FR-7）');
      const gain = Math.max(0, u.combat - (u.largeScale ? 2 : 1)); // official 7.9：战力-1（大规模-2）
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
      if (cmd.side === 'axis' && state.control.factories[cmd.hex]) {
        state.control.factories[cmd.hex] = false; // 工厂被占即毁（official R-03）
        return [
          { type: 'control-changed', hex: cmd.hex, side: cmd.side },
          { type: 'factory-destroyed', hex: cmd.hex },
        ];
      }
      return [{ type: 'control-changed', hex: cmd.hex, side: cmd.side }];
    }

    default:
      return illegal(cmd, '未知命令');
  }
}

function illegal(cmd: Command, reason: string): GameEvent[] {
  return [{ type: 'illegal', command: cmd, reason }];
}
