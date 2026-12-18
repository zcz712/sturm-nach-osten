/**
 * 命令集（可序列化）——一切状态变化都由命令驱动（FR-11 命令日志回放）。
 *
 * 合法性检查在 rules 模块（m1-rules，规则只实现一次）；engine.applyCommand 只负责
 * 调度与事件流。命令必须是纯数据（无函数/类实例），日志重放 = seed + commands[]。
 */

import type { Phase } from './state.js';

/** 阶段语义：补员/增援(supply) → 作战移动(movement) → 恢复(recovery) → 战斗(combat) */
export interface EndPhaseCommand {
  type: 'END_PHASE';
}

/** 战略移动宣言（移动阶段开始时声明，本回合该单位 +2 移动力且全程不得贴近敌军） */
export interface DeclareStrategicCommand {
  type: 'DECLARE_STRATEGIC';
  unitId: string;
}

/** 单位移动（路径为格号序列，首格=起点；合法性由 rules 检查） */
export interface MoveCommand {
  type: 'MOVE';
  unitId: string;
  path: string[];
}

/** 宣言战斗（攻方格 vs 守方格；比值/拆分在战斗结算命令里细化） */
export interface DeclareCombatCommand {
  type: 'DECLARE_COMBAT';
  attackerHex: string;
  defenderHex: string;
  /** 参与进攻的单位（同一攻方格可拆分攻击，R-13） */
  unitIds: string[];
}

/** 结算一场已宣言的战斗（消耗 1d6；RNG 由引擎注入） */
export interface ResolveCombatCommand {
  type: 'RESOLVE_COMBAT';
  combatId: string;
}

/** 闪击/突破宣言（移动阶段，5:1(A)/6:1(B)；被闪击单位移动阶段暂失 ZOC〔4.5.1〕） */
export interface DeclareBlitzCommand {
  type: 'DECLARE_BLITZ';
  attackerHex: string;
  defenderHex: string;
  unitIds: string[];
}

/** 重建（补员阶段；SP 花费=战力；散乱进场；城市/城镇/地图边缘） */
export interface RebuildCommand {
  type: 'REBUILD';
  unitId: string;
  hex: string;
}

/** 打散/解散（遣散=战力-1 回池；大规模-2） */
export interface DisbandCommand {
  type: 'DISBAND';
  unitId: string;
}

/** 状态标记变更（分散/阵地/被闪击/断补/免除标记…） */
export interface SetMarkersCommand {
  type: 'SET_MARKERS';
  unitId: string;
  add: string[];
  remove: string[];
}

/** 设置城市控制（占领/战后推进；规则引擎内部亦用） */
export interface SetControlCommand {
  type: 'SET_CONTROL';
  hex: string;
  side: 'axis' | 'soviet' | null;
}

export type Command =
  | EndPhaseCommand
  | DeclareStrategicCommand
  | MoveCommand
  | DeclareCombatCommand
  | ResolveCombatCommand
  | DeclareBlitzCommand
  | RebuildCommand
  | DisbandCommand
  | SetMarkersCommand
  | SetControlCommand;

export type CommandType = Command['type'];

/** 事件流（UI/AI/日志消费；纯数据） */
export type GameEvent =
  | { type: 'phase-changed'; side: 'axis' | 'soviet'; phase: Phase; turn: number }
  | { type: 'weather-changed'; weather: 'clear' | 'rain' | 'snow'; turn: number; roll: number | null }
  | { type: 'unit-moved'; unitId: string; from: string; to: string; costMp: number }
  | { type: 'strategic-declared'; unitId: string }
  | { type: 'combat-declared'; combatId: string; attackerHex: string; defenderHex: string }
  | { type: 'combat-resolved'; combatId: string; die?: number; odds: string; result: string }
  | { type: 'unit-eliminated'; unitId: string; hex: string }
  | { type: 'unit-scattered'; unitId: string; hex: string }
  | { type: 'unit-retreated'; unitId: string; from: string; to: string }
  | { type: 'advance-after-combat'; unitId: string; from: string; to: string }
  | { type: 'markers-changed'; unitId: string; markers: string[] }
  | { type: 'control-changed'; hex: string; side: 'axis' | 'soviet' | null }
  | { type: 'factory-destroyed'; hex: string }
  | { type: 'disbanded'; unitId: string; spGained: number }
  | { type: 'sp-granted'; side: 'axis' | 'soviet'; amount: number; detail: string }
  | { type: 'vp-updated'; axis: number; soviet: number }
  | { type: 'illegal'; command: Command; reason: string };
