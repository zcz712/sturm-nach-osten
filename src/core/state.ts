/**
 * 对局状态模型（纯数据，JSON 可序列化——种子 RNG + 命令日志回放的基础，FR-11）。
 *
 * 设计约束（NFR-3）：无 DOM / 无网络 / 无随机副作用；一切变化由命令产生，
 * 状态本身只是可快照的值对象。单位印面移动力未转录（move=null，见 unit-spec）。
 */

import type { MapDocument } from './rules-data.js';
import type { Side, UnitClass } from './unit-spec.js';

export type Phase = 'supply' | 'movement' | 'recovery' | 'combat';

export const PHASES: readonly Phase[] = ['supply', 'movement', 'recovery', 'combat'];

export type UnitId = string;

/** 单位实例：规格 + 当局状态 */
export interface UnitInstance {
  id: UnitId;
  /** 算子名（=规格键；规则只实现一次） */
  name: string;
  side: Side;
  cls: UnitClass;
  combat: number | null;
  move: number | null;
  largeScale: boolean;
  armor: boolean;
  noZoc: boolean;
  marker: boolean;
  /** 当前所在格（'1306'）；null=不在图上（重建池/疏散格） */
  hex: string | null;
  /** 状态标记：'scattered' 分散 / 'blitzed' 被闪击 / 'out-of-supply' 断补 / 'fortified' 阵地 … */
  markers: string[];
  /** 存活（false=已灭，进重建池） */
  alive: boolean;
}

/** 城市/工厂控制与存活（以格号为键） */
export interface ControlState {
  /** 城市控制：格号 → 控制方；VP 城初始=辅助卡 originalSide，其余由剧本摆位推断 */
  cities: Record<string, Side>;
  /** 工厂存活（false=被拆） */
  factories: Record<string, boolean>;
  /** 苏方大城市清单（metro 级且开局苏控，轴心占领计 SP 用，provisional 口径） */
  sovietMetros?: string[];
}

/** 已宣言待结算的战斗（纯数据，随状态序列化） */
export interface PendingCombat {
  id: string;
  attackerHex: string;
  defenderHex: string;
  /** 参与进攻的单位（同一攻方格可拆分攻击） */
  unitIds: UnitId[];
}

export interface GameState {
  /** 回合 1..48 */
  turn: number;
  phase: Phase;
  activeSide: Side;
  weather: 'clear' | 'rain' | 'snow';
  /** 种子 RNG 状态（由 core/rng 驱动；状态里只存可序列化的计数器/种子） */
  rng: { seed: number; calls: number };
  /** 单位表（含已灭单位，保证 id 稳定可回放） */
  units: Record<UnitId, UnitInstance>;
  /** 城市控制与工厂存活 */
  control: ControlState;
  /** 双方补员点池（向下取整） */
  sp: Record<Side, number>;
  /** 双方累计胜利点 */
  vp: Record<Side, number>;
  /** 全局标志（匈牙利/罗马尼亚激活等），随状态序列化 */
  flags: { hungaryActive?: boolean; romaniaActive?: boolean };
  /** 已宣言待结算战斗（战斗阶段逐场 RESOLVE） */
  pendingCombats: PendingCombat[];
  /** 战斗阶段结算计数（战斗阶段宣言了多少场；义务检查在 rules） */
  combatsResolved: number;
}

/**
 * 初始控制：VP 城按辅助卡 originalSide（official）；工厂全部存活。
 * 非 VP 城市由剧本摆位推断（loader 完成，见 scenario-loader.ts）。
 */
export function initialControl(map: MapDocument, victoryOriginalSide: Map<string, Side>): ControlState {
  const cities: Record<string, Side> = {};
  const factories: Record<string, boolean> = {};
  for (const [hex, h] of Object.entries(map.hexes)) {
    const c = h.city;
    if (!c) continue;
    if (c.tier === 'vp') {
      const side = victoryOriginalSide.get(hex);
      if (side) cities[hex] = side;
    }
    if (c.factory) factories[hex] = true;
  }
  return { cities, factories };
}

/** 深拷贝（回放/快照用；无循环引用） */
export function cloneState(s: GameState): GameState {
  return structuredClone(s);
}
