/**
 * AI 智能体（M4 / FR-14 / E 组）：合法走子 → 评估 → 前瞻 → 风格分档。
 *
 * 难度阶梯（E 组：3 档难度 × 德/苏执手）：
 *   难度一 —— 贪心：位置打分选格，无前瞻，攻击门槛 3:1（轴）/4:1（苏）；
 *   难度二 —— L1 全评估驱动，攻击门槛 2:1（轴）/3:1（苏）；
 *   难度三 —— L2 走廊剪枝 + 1 层前瞻（结构化克隆逐候选推演）+ 闪击宣言 +
 *             战略移动，攻击门槛 1.5:1（轴）/2.5:1（苏）。
 * 基线对手（E 组强度对照）：
 *   'random'    —— 随机合法走子（种子化确定性，可复现）；
 *   'rule-only' —— 纯规则法：不动/不重建，只履行攻击义务（只防守不规划）。
 *
 * 合法性纪律（E 组 0 违规）：候选先经 rules / pathfind 同源预检再出命令；
 * 攻击义务兜底链：覆盖宣言 →（不战则）官方 15.4 免除标记（本回合移动过的
 * 单位自我约束不豁免）→ 引擎终裁。决策限时超时自动降级，绝不超 30s/回合。
 *
 * 驱动模型：nextCommand() 每次基于**实时状态**产出一条命令（调用方 apply 后
 * 再询问）——保证 MOVE 依赖前面移动后的局面、RESOLVE 使用引擎生成的实时
 * combatId，自对弈与 UI 回放共用同一驱动器。
 */

import type { Command } from '../core/commands.js';
import type { RulesData } from '../core/rules-data.js';
import type { GameState, UnitInstance, Phase } from '../core/state.js';
import type { Side } from '../core/unit-spec.js';
import * as R from '../core/rules.js';
import { GameSession } from '../ui/session.js';
import { findPath, reachableSet } from '../ui/pathfind.js';
import { applyCommand } from '../core/engine.js';
import { hexDistance } from '../core/hex.js';
import {
  STYLE_BY_SIDE,
  buildEvalCache,
  combatUnitsAt,
  oddsOf,
  objectivePull,
  scoreMoveDest,
  evaluateState,
  type AIStyle,
  type EvalCache,
} from './evaluate.js';

export type AIDifficulty = 'random' | 'rule-only' | 1 | 2 | 3;

export interface AIConfig {
  side: Side;
  difficulty: AIDifficulty;
}

export interface AiTurnResult {
  commands: Command[];
  illegalCount: number;
  ms: number;
}

interface AIEnv {
  data: RulesData;
  style: AIStyle;
  deadline: number;
  /** 本回合移动阶段已移动的单位（免除标记的自我约束：移动过的不能免） */
  movedUnits: Set<string>;
  /** 确定性 PRNG（random 基线；由状态派生，重放可复现） */
  rand: () => number;
  /** 每命令重建的评估缓存（敌 ZOC/战力场/目标表/byHex 索引） */
  cache: EvalCache | null;
  /** 本移动阶段已宣言闪击的守格（防重复宣言浪费命令） */
  blitzedDeclared: Set<string>;
}

/* ------------------------------ 确定性 PRNG ------------------------------ */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------ 过滤与阈值 ------------------------------ */

/** 可动单位（与引擎/控制器同源：标记/将领/卫戍/分散/阵地不可动） */
function movableUnits(state: GameState, side: Side): UnitInstance[] {
  return Object.values(state.units)
    .filter(
      (u) =>
        u.alive &&
        u.hex &&
        u.side === side &&
        !u.marker &&
        u.cls !== 'leader' &&
        !u.noZoc &&
        !u.markers.includes('scattered') &&
        !u.markers.includes('fortified'),
    )
    .sort((a, b) => (b.armor ? 1 : 0) - (a.armor ? 1 : 0) || a.id.localeCompare(b.id));
}

/**
 * 各难度攻击比值双阈值（CRT 经济：2:1 多为 DR/第6行 2X 净亏；野战 ≥4:1 才净赚，
 * 城市战 3:1 换取 VP 推进可接受；苏军固守更保守）：
 *   field = 结算野战攻击所需比值；city = 结算对城市守军攻击所需比值。
 * 宣言仍全覆盖（义务），结算只打达阈值的好仗——未结算 pc 由 END_PHASE 清空。
 */
/**
 * 孤立守军豁免：守格敌军 2 格内无任何友军（渗入腹地的游荡单位）→ 宣言阈值放宽 1.5。
 * 围歼孤立乱兵收益高（其每回合翻 VP 城是批量实测主要败因），值得冒险打低比值。
 */
function loneDefenderRelief(
  state: GameState,
  defHex: string,
  attacker: Side,
  cache?: EvalCache,
): number {
  const defender: Side = attacker === 'axis' ? 'soviet' : 'axis';
  const unitsAt = cache?.byHex.get(defHex) ?? Object.values(state.units).filter((x) => x.alive && x.hex === defHex);
  if (!unitsAt.some((x) => x.side === defender && !x.marker && x.combat !== null)) return 0;
  const list =
    cache?.enemyHexList ??
    Object.values(state.units)
      .filter((x) => x.alive && x.hex && x.side === defender && !x.marker)
      .map((x) => x.hex!);
  return list.some((h) => h !== defHex && hexDistance(h, defHex) <= 2) ? 0 : 1.5;
}

function attackOddsThresholds(cfg: AIConfig): { field: number; city: number } {
  if (cfg.difficulty === 'random' || cfg.difficulty === 'rule-only') return { field: 0, city: 0 };
  if (cfg.side === 'axis') {
    // 三档同经济阈值：CRT 3:1 列期望≈0 且带 1/6 全灭（2X）风险——白打局平局与
    // 2X 送 AL 的批量实测根源；难度表达决策力（前瞻/闪击/战略），不表达莽撞
    return { field: 4.5, city: 3.5 };
  }
  return cfg.difficulty === 1
    ? { field: 5, city: 4 }
    : { field: 4.5, city: 3.5 };
}

function nearestDist(hex: string, targets: string[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const t of targets) {
    const d = hexDistance(hex, t);
    if (d < best) best = d;
  }
  return targets.length === 0 ? 99 : best;
}

/* ================================ 智能体 ================================ */

interface Cursor {
  phase: Phase;
  /** movement：单位队列游标 */
  unitIdx: number;
  units: UnitInstance[];
  /** 当前单位待发命令队列（闪击/战略宣言先于 MOVE） */
  queue: Command[];
  /** supply：已重建数 */
  rebuilt: number;
  /** combat：宣言未发堆叠游标 / 结算中 */
  stacks: string[];
  stackIdx: number;
  resolving: boolean;
  /** combat：义务再收敛循环轮次（限次防死循环） */
  combatCycle: number;
  /** supply：盈余定向驻防已投放（每阶段至多 1） */
  surplusGarrison: number;
}

export class AIAgent {
  private env: AIEnv;
  private cursor: Cursor;

  constructor(
    private readonly session: GameSession,
    public readonly cfg: AIConfig,
    public readonly budgetMs = 25000,
  ) {
    const st = session.state;
    this.env = {
      data: session.data,
      style: STYLE_BY_SIDE[cfg.side],
      deadline: Date.now() + budgetMs,
      movedUnits: new Set<string>(),
      rand: mulberry32((st.rng.seed ^ Math.imul(st.turn, 2654435761) ^ st.rng.calls) >>> 0),
      cache: null,
      blitzedDeclared: new Set<string>(),
    };
    this.cursor = { phase: '' as Phase, unitIdx: 0, units: [], queue: [], rebuilt: 0, stacks: [], stackIdx: 0, resolving: false, combatCycle: 0, surplusGarrison: 0 };
  }

  /**
   * 下一命令（实时状态驱动）。返回 null = 行动权已移交（回合结束）。
   * 调用方 apply 返回的命令后再调用本方法。
   */
  nextCommand(): Command | null {
    const st = this.session.state;
    if (st.activeSide !== this.cfg.side) return null;
    if (st.phase !== this.cursor.phase) {
      // 阶段切换：重置游标
      this.cursor = { phase: st.phase, unitIdx: 0, units: [], queue: [], rebuilt: 0, stacks: [], stackIdx: 0, resolving: false, combatCycle: 0, surplusGarrison: 0 };
      this.env.blitzedDeclared.clear();
      if (st.phase === 'movement') this.cursor.units = movableUnits(st, this.cfg.side);
      if (st.phase === 'combat') this.cursor.stacks = [...this.collectStackHexes(st)];
    }
    // 评估缓存：每命令基于实时状态重建（O(单位数)，毫秒级）
    this.env.cache =
      st.phase === 'movement' || st.phase === 'combat' ? buildEvalCache(this.env.data, st, this.cfg.side) : null;
    switch (st.phase) {
      case 'supply':
        return this.nextSupply();
      case 'movement':
        return this.nextMovement();
      case 'recovery':
        return { type: 'END_PHASE' };
      case 'combat':
        return this.nextCombat();
      default:
        return null;
    }
  }

  /* ------------------------------- 补员阶段 ------------------------------- */

  private nextSupply(): Command {
    const st = this.session.state;
    const side = this.cfg.side;
    if (this.cfg.difficulty === 'rule-only') return { type: 'END_PHASE' };
    const maxRebuilds = this.cfg.difficulty === 'random' ? 1 : this.cfg.difficulty === 1 ? 1 : 3;
    while (this.cursor.rebuilt < maxRebuilds) {
      if (Date.now() > this.env.deadline) break;
      if (this.cfg.difficulty === 'random' && this.env.rand() < 0.5) break;
      const pool = Object.values(st.units)
        .filter(
          (u) =>
            u.side === side &&
            !u.alive &&
            !u.marker &&
            u.combat !== null &&
            !u.markers.includes('out-of-supply') &&
            (u.combat ?? 0) <= st.sp[side],
        )
        .sort((a, b) => (b.combat ?? 0) - (a.combat ?? 0) || a.id.localeCompare(b.id));
      const u = pool[0];
      if (!u) break;
      const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
      const enemyHexes = Object.values(st.units)
        .filter((x) => x.alive && x.hex && x.side === enemy && !x.marker)
        .map((x) => x.hex!);
      const ownCities = Object.keys(this.env.data.map.hexes)
        .filter((h) => this.env.data.map.hexes[h]!.city && st.control.cities[h] === side)
        .sort((a, b) => nearestDist(a, enemyHexes) - nearestDist(b, enemyHexes));
      const placed = false;
      for (const hex of ownCities.slice(0, 6)) {
        const leg = R.validateRebuild(st, this.env.data, hex);
        if (!leg.ok) continue;
        const limit = R.deploymentLimit(this.env.data, hex);
        const existing = Object.values(st.units).filter((x) => x.alive && x.hex === hex && !x.marker);
        const points = R.stackPoints(existing) + R.stackPoints([u]);
        if (limit !== null && points > limit) continue;
        this.cursor.rebuilt += 1;
        return { type: 'REBUILD', unitId: u.id, hex };
      }
      if (!placed) break;
    }
    // 战役级补强（盈余定向驻防）：正常配额用尽且 SP 仍有盈余时，每阶段额外重建
    // 1 个单位直接投放「受威胁（敌 6 格内）且无守军」的己控胜利城——纯增量、
    // 不占前线重建配额（防敌军游荡单位占领后方空城；批量实测轴心侧主要败因）
    if (this.cfg.difficulty !== 'random' && this.cursor.surplusGarrison === 0 && Date.now() <= this.env.deadline) {
      const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
      const enemyHexes = Object.values(st.units)
        .filter((x) => x.alive && x.hex && x.side === enemy && !x.marker)
        .map((x) => x.hex!);
      const pool = Object.values(st.units).filter(
        (u) => u.side === side && !u.alive && !u.marker && u.combat !== null && !u.markers.includes('out-of-supply') && (u.combat ?? 0) <= st.sp[side],
      );
      if (pool.length > 0) {
        const u = pool.sort((a, b) => (b.combat ?? 0) - (a.combat ?? 0) || a.id.localeCompare(b.id))[0]!;
        const targets = this.env.data.victoryCities.cities
          .filter((c) => st.control.cities[c.hex] === side)
          .filter(
            (c) =>
              !(this.env.cache?.byHex.get(c.hex) ?? Object.values(st.units).filter((x) => x.alive && x.hex === c.hex)).some(
                (x) => x.side === side && !x.marker && !x.noZoc && x.combat !== null && x.cls !== 'leader',
              ) && enemyHexes.some((h) => hexDistance(h, c.hex) <= 6),
          )
          .sort((a, b) => (b.points ?? 1) - (a.points ?? 1) || nearestDist(a.hex, enemyHexes) - nearestDist(b.hex, enemyHexes));
        for (const c of targets) {
          const leg = R.validateRebuild(st, this.env.data, c.hex);
          if (!leg.ok) continue;
          const limit = R.deploymentLimit(this.env.data, c.hex);
          const existing = Object.values(st.units).filter((x) => x.alive && x.hex === c.hex && !x.marker);
          if (limit !== null && R.stackPoints(existing) + R.stackPoints([u]) > limit) continue;
          this.cursor.surplusGarrison = 1;
          return { type: 'REBUILD', unitId: u.id, hex: c.hex };
        }
      }
    }
    return { type: 'END_PHASE' };
  }

  /* ------------------------------- 移动阶段 ------------------------------- */

  private nextMovement(): Command | null {
    const st = this.session.state;
    const side = this.cfg.side;
    // 当前单位的待发队列
    if (this.cursor.queue.length > 0) return this.cursor.queue.shift()!;
    if (this.cursor.unitIdx >= this.cursor.units.length || Date.now() > this.env.deadline) {
      return { type: 'END_PHASE' };
    }
    const u = this.cursor.units[this.cursor.unitIdx]!;
    if (!u.alive || !u.hex) {
      this.cursor.unitIdx += 1;
      return this.nextMovement();
    }

    if (this.cfg.difficulty === 'rule-only') {
      // 只防守不规划：直接结束移动阶段
      this.cursor.unitIdx = this.cursor.units.length;
      return { type: 'END_PHASE' };
    }

    const reach = reachableSet(st, this.env.data, u, false);
    if (reach.size === 0) {
      this.cursor.unitIdx += 1;
      return this.nextMovement();
    }

    // 难度3：凑出闪击阈值且**单侧邻敌**（干净突破）才宣言——多线邻敌时闪击后
    // 堆叠仍被义务/反打拖入劣比值消耗（实测 d3 败因）；同守格不重复宣言
    if (this.cfg.difficulty === 3) {
      const adjEnemies = R.adjacentEnemyHexes(st, u.hex, side);
      if (adjEnemies.length === 1) {
        const e = adjEnemies[0]!;
        if (!this.env.blitzedDeclared.has(e)) {
          const th = R.blitzThreshold(st, this.env.data, side, e);
          if (oddsOf(this.env.data, st, u.hex, e, side, this.env.cache ?? undefined) >= th.ratio) {
            this.cursor.queue.push({
              type: 'DECLARE_BLITZ',
              attackerHex: u.hex,
              defenderHex: e,
              unitIds: combatUnitsAt(st, u.hex, side).map((x) => x.id),
            });
            this.env.blitzedDeclared.add(e);
            return this.cursor.queue.shift()!; // 宣言后 ZOC 变化：下一调用重算可达
          }
        }
      }
    }

    // 选择目标格
    let chosen: string | null = null;
    if (this.cfg.difficulty === 'random') {
      if (this.env.rand() < 0.5) {
        const arr = [...reach];
        chosen = arr[Math.floor(this.env.rand() * arr.length)]!;
      }
    } else {
      const cands = [...reach]
        .map((dest) => ({
          dest,
          score: scoreMoveDest(this.env.data, st, u, dest, {
            style: this.env.style,
            minOdds: attackOddsThresholds(this.cfg).field,
            ...(this.env.cache ? { cache: this.env.cache } : {}),
          }),
        }))
        .sort((a, b) => b.score - a.score);
      const stayScore = 0.6 * (this.env.style === 'fortress' ? 1.2 : 0.4);
      // 已在攻击位（当前堆叠对某相邻敌军比值达标）→ 偏好原地开战（不挪窝）
      const th = attackOddsThresholds(this.cfg);
      const curBest = R.adjacentEnemyHexes(st, u.hex, side).reduce((m, e) => {
        const t = this.env.data.map.hexes[e]?.city ? th.city : th.field;
        return Math.max(m, oddsOf(this.env.data, st, u.hex!, e, side, this.env.cache ?? undefined) >= t ? 1 : 0);
      }, 0);
      const effectiveStay = curBest === 1 ? Math.max(stayScore, 1.4) : stayScore;
      if (this.cfg.difficulty === 3) {
        // L2 = 贪心优先 + 1 层前瞻否决（超时降级纯贪心）：默认采纳与难度二相同的
        // 贪心最优；仅当推演显示局面明显变差时否决。旧「推演择优制」被批量实测
        // 证伪——单单位移动一格的全局评估差（±0.1~0.3）被 effectiveStay 压过，
        // 约半数推进决策被毙（d3 零推进白打局的根源；阈值对齐对 d3 无效同因）。
        const c0 = cands[0];
        if (c0 && c0.score > effectiveStay) {
          const stayEval = evaluateState(this.env.data, st, side, this.env.style, this.env.cache ?? undefined);
          const path = Date.now() > this.env.deadline ? null : findPath(st, this.env.data, u, c0.dest, false);
          if (!path) {
            chosen = c0.dest; // 超时/寻路兜底：退化为纯贪心
          } else {
            const snap = structuredClone(st) as GameState;
            const ev = applyCommand(snap, { type: 'MOVE', unitId: u.id, path: path.path }, { data: this.env.data, rng: () => 0.5 });
            if (ev.some((e) => e.type === 'illegal')) {
              chosen = c0.dest; // 快照非法（不应发生）：退化为纯贪心，引擎终裁
            } else if (
              evaluateState(this.env.data, snap, side, this.env.style, this.env.cache ?? undefined) >=
              stayEval - 0.5
            ) {
              chosen = c0.dest;
            }
            // 否决（推演明显变差）→ chosen 保持 null，单位原地
          }
        }
      } else if (cands[0] && cands[0].score > effectiveStay) {
        chosen = cands[0].dest;
      }
    }

    this.cursor.unitIdx += 1;
    if (!chosen) return this.nextMovement();

    // 战略移动判定（难度3）：远离敌军的长途行军
    let strategic = false;
    if (this.cfg.difficulty === 3 && this.shouldStrategic(st, u, chosen)) {
      const sp = findPath(st, this.env.data, u, chosen, true);
      if (sp) {
        this.cursor.queue.push({ type: 'DECLARE_STRATEGIC', unitId: u.id });
        this.cursor.queue.push({ type: 'MOVE', unitId: u.id, path: sp.path });
        strategic = true;
      }
    }
    if (!strategic) {
      const path = findPath(st, this.env.data, u, chosen, false);
      if (!path) return this.nextMovement(); // 可达集与寻路语义不一致的兜底（不应发生）
      this.cursor.queue.push({ type: 'MOVE', unitId: u.id, path: path.path });
    }
    this.env.movedUnits.add(u.id);
    return this.cursor.queue.shift()!;
  }

  /** 战略移动判定：远离敌军的长途增援（R-10：全程不贴敌） */
  private shouldStrategic(st: GameState, u: UnitInstance, dest: string): boolean {
    if (!u.hex) return false;
    const enemy: Side = u.side === 'axis' ? 'soviet' : 'axis';
    const nearEnemy = Object.values(st.units).some(
      (x) => x.alive && x.hex && x.side === enemy && !x.marker && hexDistance(x.hex, u.hex!) <= 5,
    );
    if (nearEnemy) return false;
    return (
      hexDistance(u.hex, dest) >= 6 &&
      objectivePull(this.env.data, st, u.side, u.hex, this.env.cache ?? undefined) <
      objectivePull(this.env.data, st, u.side, dest, this.env.cache ?? undefined)
    );
  }

  /* ------------------------------- 战斗阶段 ------------------------------- */

  /** 己方战斗堆叠格（义务主体；与引擎 DECLARE_COMBAT 过滤同源） */
  private collectStackHexes(st: GameState): string[] {
    const out = new Set<string>();
    for (const u of Object.values(st.units)) {
      if (u.alive && u.hex && u.side === this.cfg.side && !u.marker && !u.noZoc && u.cls !== 'leader' && u.combat !== null) {
        out.add(u.hex);
      }
    }
    return [...out];
  }

  private nextCombat(): Command {
    const st = this.session.state;
    const side = this.cfg.side;
    // 待发队列优先（宣言必须全部先于结算——先结算的战斗会推进/消耗攻方堆叠）
    if (this.cursor.queue.length > 0) return this.cursor.queue.shift()!;

    // 阶段一：全部宣言（覆盖义务 + 择优攻击）
    while (this.cursor.stackIdx < this.cursor.stacks.length) {
      const hex = this.cursor.stacks[this.cursor.stackIdx]!;
      this.cursor.stackIdx += 1;
      const enemies = R.adjacentEnemyHexes(st, hex, side);
      if (enemies.length === 0) continue;
      const units = combatUnitsAt(st, hex, side);
      if (units.length === 0) continue;
      const anyMoved = units.some((x) => this.env.movedUnits.has(x.id));
      const obligating = units.filter((x) => !R.attackExempt(st, this.env.data, x));
      if (obligating.length === 0) continue;
      const th = attackOddsThresholds(this.cfg);
      const bestOddsFor = (e: string): number =>
        oddsOf(this.env.data, st, hex, e, side, this.env.cache ?? undefined);
      const aggressive =
        this.cfg.difficulty !== 'rule-only' &&
        enemies.some(
          (e) =>
            bestOddsFor(e) >=
            (this.env.data.map.hexes[e]?.city ? th.city : th.field) -
              loneDefenderRelief(st, e, side, this.env.cache ?? undefined),
        );
      const forced = anyMoved || this.cfg.difficulty === 'random' || this.cfg.difficulty === 'rule-only';
      if (aggressive || forced) {
        // 义务：攻击相邻全部敌军（同一守格不重复宣言）
        for (const e of enemies) {
          this.cursor.queue.push({
            type: 'DECLARE_COMBAT',
            attackerHex: hex,
            defenderHex: e,
            unitIds: units.map((x) => x.id),
          });
        }
        return this.cursor.queue.shift()!;
      }
      // 低比值且未移动：整堆叠免除义务（官方 15.4 免除标记）
      for (const x of obligating) {
        if (!x.markers.includes('attack-exempt')) {
          this.cursor.queue.push({ type: 'SET_MARKERS', unitId: x.id, add: ['attack-exempt'], remove: [] });
        }
      }
      if (this.cursor.queue.length > 0) return this.cursor.queue.shift()!;
    }

    // 阶段二：结算全部待结算战斗（combatId 实时取；先做与 resolveCombat 同过滤的
    // 可结算预检——攻方全灭/守格已空的战斗跳过，END_PHASE 会清空 pendingCombats）
    const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
    const isResolvable = (c: { unitIds: string[]; defenderHex: string }): boolean => {
      const attackers = c.unitIds
        .map((id) => st.units[id])
        .filter((u) => u && u.alive && u.combat !== null && !u.marker);
      if (attackers.length === 0) return false;
      const defenders = (this.env.cache?.byHex.get(c.defenderHex) ?? []).filter(
        (u) => u.side === enemy && !u.marker && !u.noZoc && u.combat !== null && u.cls !== 'leader',
      );
      return defenders.length > 0;
    };
    const th = attackOddsThresholds(this.cfg);
    const baseline = this.cfg.difficulty === 'random' || this.cfg.difficulty === 'rule-only';
    // 结算择优：实时比值达标（野战/城市分档）的先打，按比值降序；不达标的 pc
    // 留在 pending 由 END_PHASE 清空（义务覆盖仍成立）
    const candidates = st.pendingCombats
      .filter((c) => isResolvable(c))
      .map((c) => ({ c, odds: oddsOf(this.env.data, st, c.attackerHex, c.defenderHex, side, this.env.cache ?? undefined) }))
      .filter((x) => baseline || x.odds >= (this.env.data.map.hexes[x.c.defenderHex]?.city ? th.city : th.field))
      .sort((a, b) => b.odds - a.odds);
    if (candidates.length > 0) {
      return { type: 'RESOLVE_COMBAT', combatId: candidates[0]!.c.id };
    }
    if (st.pendingCombats.length > 0) {
      // 全部不可结算（攻方推进/全灭、守方已灭）：pending 由 END_PHASE 清空；
      // 但先落阶段三——先前结算的推进可能产生新的相邻义务（覆盖不因跳过而免除）
      if (R.unfulfilledObligations(st, this.env.data, st.pendingCombats).length === 0) {
        return { type: 'END_PHASE' };
      }
    }
    // 阶段三：义务再收敛（引擎语义：覆盖=END_PHASE 时的 pendingCombats——
    // 结算后攻方仍与敌相邻（攻击无效果未推进）即失去覆盖，必须重新宣言再战）。
    // 限次再战循环防 "-" 结果死循环；超限后免除标记兜底（引擎合法；官方语义
    // 与引擎义务实现有出入——M5 人工对拍候选项）。
    const unfulfilled = R.unfulfilledObligations(st, this.env.data, st.pendingCombats);
    if (unfulfilled.length > 0) {
      if (this.cursor.combatCycle < 6 && Date.now() <= this.env.deadline) {
        this.cursor.combatCycle += 1;
        const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
        const queued = new Set<string>();
        for (const item of unfulfilled) {
          const u = st.units[item.unitId];
          if (!u || !u.alive || !u.hex) continue;
          const unitIds = combatUnitsAt(st, u.hex, side).map((x) => x.id);
          if (unitIds.length === 0) continue;
          for (const h of item.uncoveredHexes) {
            // 缺口格仍须有敌军（先前的结算可能已消灭/击退守军）
            const stillEnemy = (this.env.cache?.byHex.get(h) ?? []).some(
              (x) => x.side === enemy && !x.marker && !x.noZoc && x.combat !== null && x.cls !== 'leader',
            );
            if (!stillEnemy) continue;
            const key = `${u.hex}->${h}`;
            if (queued.has(key)) continue; // 同格堆叠多单位义务去重
            // 与待结算宣言同守格且单位重叠 → 引擎将拒（重复宣言同一守格）
            if (st.pendingCombats.some((c) => c.defenderHex === h && c.unitIds.some((id) => unitIds.includes(id)))) {
              continue;
            }
            queued.add(key);
            this.cursor.queue.push({ type: 'DECLARE_COMBAT', attackerHex: u.hex, defenderHex: h, unitIds });
          }
        }
        if (this.cursor.queue.length > 0) return this.cursor.queue.shift()!;
      }
      // 超限/无兵可战：免除标记收敛，保证 END_PHASE 可达
      const unfulfilledNow = R.unfulfilledObligations(st, this.env.data, st.pendingCombats);
      for (const item of unfulfilledNow) {
        const u = st.units[item.unitId];
        if (u && !u.markers.includes('attack-exempt')) {
          this.cursor.queue.push({ type: 'SET_MARKERS', unitId: u.id, add: ['attack-exempt'], remove: [] });
        }
      }
      if (this.cursor.queue.length > 0) return this.cursor.queue.shift()!;
    }
    // 阶段四：结束
    return { type: 'END_PHASE' };
  }
}

/* ================================ 整回合驱动 ================================ */

/**
 * 整回合驱动（自对弈/测试/E 组限时）：循环至行动权移交。
 * 全部命令经 session.apply 应用（引擎终裁），统计非法数与耗时。
 */
export function runAiTurn(session: GameSession, cfg: AIConfig, budgetMs = 25000): AiTurnResult {
  const agent = new AIAgent(session, cfg, budgetMs);
  const t0 = Date.now();
  const commands: Command[] = [];
  let illegalCount = 0;
  let guard = 0;
  while (session.state.activeSide === cfg.side && guard < 5000) {
    const cmd = agent.nextCommand();
    if (!cmd) break;
    const { illegal } = session.apply(cmd);
    commands.push(cmd);
    if (illegal) illegalCount += 1;
    guard += 1;
  }
  return { commands, illegalCount, ms: Date.now() - t0 };
}

/** 对局驱动：两侧智能体轮流执行至给定回合上限（自对弈台/强度对照） */
export interface SelfPlayResult {
  commands: number;
  illegalCount: number;
  maxTurnMs: number;
  turns: number;
  vp: { axis: number; soviet: number };
  combatsResolved: number;
}

export function runSelfPlay(
  session: GameSession,
  agents: { axis: AIConfig; soviet: AIConfig },
  opts: { horizonTurn?: number; budgetMs?: number } = {},
): SelfPlayResult {
  const horizon = opts.horizonTurn ?? 48;
  const budget = opts.budgetMs ?? 25000;
  let commands = 0;
  let illegalCount = 0;
  let maxTurnMs = 0;
  while (session.state.turn <= horizon) {
    const cfg = session.state.activeSide === 'axis' ? agents.axis : agents.soviet;
    const r = runAiTurn(session, cfg, budget);
    commands += r.commands.length;
    illegalCount += r.illegalCount;
    maxTurnMs = Math.max(maxTurnMs, r.ms);
    if (r.commands.length === 0) break; // 防御：无进展即停
  }
  return {
    commands,
    illegalCount,
    maxTurnMs,
    turns: Math.min(session.state.turn, horizon + 1) - 1,
    vp: { axis: R.computeVp(session.state, session.data, 'axis'), soviet: R.computeVp(session.state, session.data, 'soviet') },
    combatsResolved: session.state.combatsResolved,
  };
}
