/**
 * 纯逻辑交互控制器（FR-15/FR-16）：点选 → 命令 + 规则助手提示。
 *
 * 无 DOM（NFR-3）：Canvas 层把命中格喂给 clickHex，侧栏按钮调动作方法；
 * 全部裁决来自引擎（非法命令 → error 消息，附规则依据），寻路预览走
 * core/rules 同一套语义。自动化 UI 测试直接驱动本类。
 */

import type { GameEvent } from '../core/commands.js';
import type { GameState, UnitInstance } from '../core/state.js';
import type { RulesData } from '../core/rules-data.js';
import * as R from '../core/rules.js';
import { GameSession } from './session.js';
import { findPath, reachableSet } from './pathfind.js';

export interface UIMessage {
  kind: 'info' | 'warn' | 'error';
  text: string;
}

export interface CombatPreview {
  attackerHex: string;
  defenderHex: string;
  attack: number;
  defense: number;
  table: 'A' | 'B';
  column: string;
  /** CRT 预览：6 个骰点 → 战果 */
  results: { die: number; result: string }[];
  zhukov: boolean;
  /** DR/DRi 城市豁免提示（provisional 细则） */
  drExemptHint: string | null;
}

const PHASE_NAMES: Record<GameState['phase'], string> = {
  supply: '补员/增援',
  movement: '作战移动',
  recovery: '恢复',
  combat: '战斗',
};

const SIDE_NAMES: Record<'axis' | 'soviet', string> = {
  axis: '德军',
  soviet: '苏军',
};

export class UIController {
  selectedUnitId: string | null = null;
  /** 补员阶段：待重建单位（进入放置模式） */
  rebuildUnitId: string | null = null;
  /** 战斗阶段：选中的攻方格 */
  attackerHex: string | null = null;
  /** 战斗向导：试算守格 */
  wizardDefHex: string | null = null;
  /**
   * 命令出口钩子（M3 联机）：设置后全部命令经它发出（如 NetClient 转发服务器），
   * 不本地直应用——lockstep 中继下按服务器 seq 回显统一应用。
   * 返回 ok=true 表示「已受理发送」（结果经网络回显）。
   */
  commandSink: ((cmd: Parameters<GameSession['apply']>[0]) => { messages: UIMessage[]; ok: boolean }) | null = null;

  constructor(public session: GameSession) {}

  get state(): GameState {
    return this.session.state;
  }

  get data(): RulesData {
    return this.session.data;
  }

  get activeSide(): 'axis' | 'soviet' {
    return this.state.activeSide;
  }

  phaseLabel(): string {
    return `回合 ${this.state.turn} · ${SIDE_NAMES[this.activeSide]}轮 · ${PHASE_NAMES[this.state.phase]}`;
  }

  /** 当前选中单位 */
  selection(): UnitInstance | null {
    return this.selectedUnitId ? this.state.units[this.selectedUnitId] ?? null : null;
  }

  /** 选中单位的可达格（移动阶段） */
  reachable(): Set<string> | null {
    const u = this.selection();
    if (!u || this.state.phase !== 'movement' || u.side !== this.activeSide) return null;
    return reachableSet(this.state, this.data, u, u.markers.includes('strategic-declared'));
  }

  /** 重建池：当前行动方可重建的已灭单位 */
  rebuildPool(): UnitInstance[] {
    if (this.state.phase !== 'supply') return [];
    return Object.values(this.state.units).filter(
      (u) => u.side === this.activeSide && !u.alive && !u.marker && u.combat !== null && !u.markers.includes('out-of-supply'),
    );
  }

  private msg(kind: UIMessage['kind'], text: string): UIMessage {
    return { kind, text };
  }

  private apply(cmd: Parameters<GameSession['apply']>[0]): { messages: UIMessage[]; ok: boolean } {
    if (this.commandSink) return this.commandSink(cmd);
    const { events, illegal } = this.session.apply(cmd);
    return { messages: eventsToMessages(events), ok: illegal === null };
  }

  /** 主入口：Canvas 点击命中格 */
  clickHex(hex: string): UIMessage[] {
    const phase = this.state.phase;
    if (phase === 'movement') return this.clickMovement(hex);
    if (phase === 'combat') return this.clickCombat(hex);
    if (phase === 'supply') return this.clickSupply(hex);
    return [this.msg('info', `${PHASE_NAMES[phase]}阶段无地图操作`)];
  }

  private ownUnitAt(hex: string, movableOnly: boolean): UnitInstance | null {
    return (
      Object.values(this.state.units).find(
        (u) =>
          u.alive &&
          u.hex === hex &&
          u.side === this.activeSide &&
          (!movableOnly || (!u.marker && u.cls !== 'leader' && !u.noZoc)),
      ) ?? null
    );
  }

  private clickMovement(hex: string): UIMessage[] {
    const sel = this.selection();
    // 无选中：尝试选中己方可动单位
    if (!sel || sel.side !== this.activeSide) {
      const u = this.ownUnitAt(hex, true);
      if (!u) return [this.msg('info', `${hex}：无己方可移动单位（${PHASE_NAMES.movement}阶段）`)];
      this.selectedUnitId = u.id;
      this.attackerHex = null;
      const mp = R.availableMp(this.state, this.data, u, u.markers.includes('strategic-declared'));
      const moveBadge = u.move === null ? `（印面未转录，占位⚠）` : '';
      return [this.msg('info', `选中 ${u.name} · 移动力 ${mp}${moveBadge} · 点击目标格移动`)];
    }
    if (sel.hex === hex) {
      this.selectedUnitId = null;
      return [this.msg('info', '取消选择')];
    }
    // 点击己方单位 → 换选
    const targetOwn = this.ownUnitAt(hex, true);
    if (targetOwn && targetOwn.id !== sel.id) {
      this.selectedUnitId = targetOwn.id;
      return [this.msg('info', `选中 ${targetOwn.name}`)];
    }
    // 寻路 + 移动（FR-16：发送前用 rules 同源函数预检，引擎仍为最终裁决）
    const strategic = sel.markers.includes('strategic-declared');
    const path = findPath(this.state, this.data, sel, hex, strategic);
    if (!path) {
      return [this.msg('error', `不可达：${hex} 超出移动力或被拦截（ZOC/敌占格/水面/堆叠）`)];
    }
    const check = R.validateMove(this.state, this.data, sel, { path: path.path, strategic });
    if (!check.ok) return [this.msg('error', `${check.rule}: ${check.reason}`)];
    const { messages, ok } = this.apply({ type: 'MOVE', unitId: sel.id, path: path.path });
    if (ok) this.selectedUnitId = null;
    return messages.length > 0 ? messages : [this.msg('info', `移动完成（耗 ${path.cost} MP）`)];
  }

  private clickCombat(hex: string): UIMessage[] {
    // 已选攻方格：点击相邻敌格 → 宣言战斗
    if (this.attackerHex) {
      if (hex === this.attackerHex) {
        this.attackerHex = null;
        this.wizardDefHex = null;
        return [this.msg('info', '取消攻方选择')];
      }
      const enemyHexes = R.adjacentEnemyHexes(this.state, this.attackerHex, this.activeSide);
      if (!enemyHexes.includes(hex)) {
        // 攻方格切换：点了自己的另一堆叠
        const own = this.ownUnitAt(hex, true);
        if (own && R.adjacentEnemyHexes(this.state, hex, this.activeSide).length > 0) {
          this.attackerHex = hex;
          this.wizardDefHex = null;
          return [this.msg('info', `攻方格切换 ${hex}（${own.name}）`)];
        }
        return [this.msg('error', `守格必须与攻方格 ${this.attackerHex} 相邻且为敌军`)];
      }
      this.wizardDefHex = hex;
      const { messages, ok } = this.apply({
        type: 'DECLARE_COMBAT',
        attackerHex: this.attackerHex,
        defenderHex: hex,
        unitIds: Object.values(this.state.units)
          .filter((u) => u.alive && u.hex === this.attackerHex && u.side === this.activeSide && !u.marker && !u.noZoc && u.cls !== 'leader' && u.combat !== null)
          .map((u) => u.id),
      });
      if (!ok) this.wizardDefHex = null;
      return messages.length > 0 ? messages : [this.msg('info', `战斗宣言 ${this.attackerHex}→${hex}`)];
    }
    // 未选攻方格：选己方堆叠（须有相邻敌军）
    const own = this.ownUnitAt(hex, true);
    if (!own) return [this.msg('info', `${hex}：选择己方进攻堆叠（须与敌军相邻）`)];
    const enemies = R.adjacentEnemyHexes(this.state, hex, this.activeSide);
    if (enemies.length === 0) return [this.msg('warn', `${own.name} 无相邻敌军（无攻击目标）`)];
    this.attackerHex = hex;
    this.selectedUnitId = null;
    return [this.msg('info', `攻方格 ${hex}（${own.name}）· 相邻敌格：${enemies.join(' ')} · 点击敌格宣言战斗`)];
  }

  private clickSupply(hex: string): UIMessage[] {
    // 重建放置模式（FR-16：先预检再发命令；引擎仍为最终裁决）
    if (this.rebuildUnitId) {
      const u = this.state.units[this.rebuildUnitId];
      if (!u) {
        this.rebuildUnitId = null;
        return [this.msg('error', '待重建单位不存在')];
      }
      const leg = R.validateRebuild(this.state, this.data, hex);
      if (!leg.ok) return [this.msg('error', `${leg.rule}: ${leg.reason}`)];
      if (this.state.sp[u.side] < (u.combat ?? 0)) {
        return [this.msg('error', `R-04: 补员点不足（需 ${u.combat}，有 ${this.state.sp[u.side]}）`)];
      }
      const limit = R.deploymentLimit(this.data, hex);
      const existing = Object.values(this.state.units).filter((x) => x.alive && x.hex === hex && !x.marker);
      const points = R.stackPoints(existing) + R.stackPoints([u]);
      if (limit !== null && points > limit) {
        return [this.msg('error', `R-26: 登场上限 ${limit}（现有+新入计值 ${points}）`)];
      }
      const { messages, ok } = this.apply({ type: 'REBUILD', unitId: u.id, hex });
      if (ok) this.rebuildUnitId = null;
      return messages.length > 0 ? messages : [this.msg('info', `${u.name} 于 ${hex} 重建入场（散乱）`)];
    }
    const own = this.ownUnitAt(hex, false);
    if (!own) return [this.msg('info', `${hex}：补员阶段（从右侧重建池选择单位，或点选单位遣散）`)];
    this.selectedUnitId = own.id;
    return [this.msg('info', `选中 ${own.name}（可遣散回 SP）`)];
  }

  /** 战略移动宣言开关（选中单位） */
  toggleStrategic(): UIMessage[] {
    const sel = this.selection();
    if (!sel) return [this.msg('warn', '先选中单位')];
    if (this.state.phase !== 'movement' || sel.side !== this.activeSide) {
      return [this.msg('warn', '战略移动只能在己方移动阶段宣言')];
    }
    if (sel.markers.includes('strategic-declared')) {
      const { messages, ok } = this.apply({ type: 'SET_MARKERS', unitId: sel.id, add: [], remove: ['strategic-declared'] });
      return ok ? [this.msg('info', `${sel.name} 取消战略移动`), ...messages] : messages;
    }
    const { messages, ok } = this.apply({ type: 'DECLARE_STRATEGIC', unitId: sel.id });
    return ok
      ? [this.msg('info', `${sel.name} 宣言战略移动（+2⚠ 数值待原文，全程不得贴敌）`), ...messages]
      : messages;
  }

  /** 闪击宣言（移动阶段；对向导守格） */
  declareBlitz(defHex: string): UIMessage[] {
    const sel = this.selection();
    if (!sel || !sel.hex) return [this.msg('warn', '先选中进攻单位（移动阶段）')];
    const { messages, ok } = this.apply({
      type: 'DECLARE_BLITZ',
      attackerHex: sel.hex,
      defenderHex: defHex,
      unitIds: [sel.id],
    });
    return ok ? [this.msg('info', `闪击宣言：${defHex} 守军失 ZOC（可花 2 倍移动力穿过）`), ...messages] : messages;
  }

  /** 战斗阶段：结算全部待结算战斗 */
  resolveAll(): UIMessage[] {
    if (this.state.phase !== 'combat') return [this.msg('warn', '非战斗阶段')];
    // 联机（sink）模式：状态经回显推进，本地循环会空转——发一条，
    // NetClient 回显后自动续发直至结算完
    if (this.commandSink) {
      if (this.state.pendingCombats.length === 0) return [this.msg('info', '无待结算战斗')];
      const id = this.state.pendingCombats[0]!.id;
      const { messages } = this.apply({ type: 'RESOLVE_COMBAT', combatId: id });
      return [...messages, this.msg('info', '结算命令已发送，结果经网络回显…')];
    }
    const messages: UIMessage[] = [];
    while (this.state.pendingCombats.length > 0) {
      const id = this.state.pendingCombats[0]!.id;
      const { messages: ms } = this.apply({ type: 'RESOLVE_COMBAT', combatId: id });
      messages.push(...ms);
    }
    return messages.length > 0 ? messages : [this.msg('info', '无待结算战斗')];
  }

  /** 补员阶段：选择待重建单位 */
  selectRebuild(unitId: string): UIMessage[] {
    if (this.state.phase !== 'supply') return [this.msg('warn', '重建只能在补员阶段')];
    const u = this.state.units[unitId];
    if (!u) return [this.msg('error', '单位不存在')];
    this.rebuildUnitId = unitId;
    this.selectedUnitId = null;
    return [this.msg('info', `重建 ${u.name}（SP 花费 ${u.combat}）· 点击城市/城镇/地图边缘入场`)];
  }

  /** 遣散选中单位 */
  disbandSelected(): UIMessage[] {
    const sel = this.selection();
    if (!sel) return [this.msg('warn', '先选中单位')];
    const { messages, ok } = this.apply({ type: 'DISBAND', unitId: sel.id });
    if (ok) this.selectedUnitId = null;
    return messages;
  }

  /** 结束阶段（义务门由引擎裁决） */
  endPhase(): UIMessage[] {
    const { messages, ok } = this.apply({ type: 'END_PHASE' });
    if (ok) {
      this.selectedUnitId = null;
      this.attackerHex = null;
      this.wizardDefHex = null;
      this.rebuildUnitId = null;
    }
    return messages;
  }

  /** 调试面板：全部作战单位加免除义务标记（脚本对局/测试用） */
  debugExemptAll(): UIMessage[] {
    const messages: UIMessage[] = [];
    for (const u of Object.values(this.state.units)) {
      if (!u.marker && !u.noZoc && u.cls !== 'leader') {
        const { messages: ms } = this.apply({ type: 'SET_MARKERS', unitId: u.id, add: ['attack-exempt'], remove: [] });
        messages.push(...ms);
      }
    }
    return [this.msg('warn', `调试：${this.activeSide} 全部单位免除攻击义务`)];
  }

  /** 战斗向导预览（比值试算/CRT 预览） */
  combatPreview(attackerHex: string, defenderHex: string): CombatPreview | null {
    const attackers = Object.values(this.state.units).filter(
      (u) => u.alive && u.hex === attackerHex && u.side === this.activeSide && !u.marker && !u.noZoc && u.cls !== 'leader' && u.combat !== null,
    );
    if (attackers.length === 0) return null;
    const defSide = this.activeSide === 'axis' ? 'soviet' : 'axis';
    const defenders = Object.values(this.state.units).filter(
      (u) => u.alive && u.hex === defenderHex && u.side === defSide && !u.marker && !u.noZoc && u.cls !== 'leader' && u.combat !== null,
    );
    if (defenders.length === 0) return null;
    const attack = attackers.reduce((s, u) => s + (u.combat ?? 0), 0);
    const defense = defenders.reduce((s, u) => s + R.defenseStrength(this.data, u), 0);
    const tableId = R.pickCombatTable(this.state, this.data, this.activeSide, defenderHex);
    const table = tableId === 'A' ? this.data.crtA : this.data.crtB;
    const zhukov = R.zhukovShift(this.activeSide === 'soviet' ? attackers : defenders);
    const column = R.pickOddsColumn(table.columns, attack, defense, zhukov, this.activeSide === 'soviet');
    const rows = table.rows as Record<string, string[]>;
    const colIdx = table.columns.indexOf(column);
    const results = [1, 2, 3, 4, 5, 6].map((die) => ({ die, result: rows[String(die)]![colIdx]! }));
    let drExemptHint: string | null = null;
    if (R.drExempt(this.data, defenders)) drExemptHint = '大城市+全步兵守军：DR 无效（⚠ 细则 provisional）';
    else if (R.driExempt(this.data, defenders)) drExemptHint = '大城/小城+全非步兵守军：DRi 无效（⚠ 细则 provisional）';
    return {
      attackerHex,
      defenderHex,
      attack,
      defense,
      table: tableId,
      column,
      results,
      zhukov,
      drExemptHint,
    };
  }

  /** 义务检查摘要（战斗阶段；未覆盖格列表） */
  obligationSummary(): { unitId: string; unitName: string; uncovered: string[] }[] {
    return R.unfulfilledObligations(this.state, this.data, this.state.pendingCombats).map((x) => ({
      unitId: x.unitId,
      unitName: this.state.units[x.unitId]?.name ?? x.unitId,
      uncovered: x.uncoveredHexes,
    }));
  }

  /** 闪击可用性提示（移动阶段选中单位 vs 相邻敌格） */
  blitzCandidates(): { defHex: string; ratio: number; eligible: boolean; need: number; table: 'A' | 'B' }[] {
    const sel = this.selection();
    if (!sel || !sel.hex || this.state.phase !== 'movement' || sel.side !== this.activeSide) return [];
    const out: { defHex: string; ratio: number; eligible: boolean; need: number; table: 'A' | 'B' }[] = [];
    for (const defHex of R.adjacentEnemyHexes(this.state, sel.hex, this.activeSide)) {
      const th = R.blitzThreshold(this.state, this.data, this.activeSide, defHex);
      const defSide = this.activeSide === 'axis' ? 'soviet' : 'axis';
      const defenders = Object.values(this.state.units).filter(
        (u) => u.alive && u.hex === defHex && u.side === defSide && !u.marker && !u.noZoc && u.cls !== 'leader',
      );
      if (defenders.length === 0) continue;
      const attack = sel.combat ?? 0;
      const defense = defenders.reduce((s, u) => s + R.defenseStrength(this.data, u), 0);
      const ratio = defense === 0 ? Number.POSITIVE_INFINITY : attack / defense;
      out.push({ defHex, ratio, eligible: defense > 0 && ratio >= th.ratio, need: th.ratio, table: th.table });
    }
    return out;
  }

  /** 格号城市名（消息增强用） */
  cityName(hex: string): string | null {
    const c = this.data.map.hexes[hex]?.city;
    return c ? c.name : null;
  }
}

/** 事件 → 消息（非法事件进规则助手；其余给战报，另由 log-format 产行） */
export function eventsToMessages(events: GameEvent[]): UIMessage[] {
  const out: UIMessage[] = [];
  for (const e of events) {
    if (e.type === 'illegal') {
      out.push({ kind: 'error', text: e.reason });
    }
  }
  return out;
}
