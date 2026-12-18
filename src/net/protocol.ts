/**
 * 联机协议消息类型（FR-12）：客户端 ↔ 服务器 JSON 消息合同。
 *
 * 服务器只中继不裁决；命令的合法性由各端同一 core 引擎裁决（§3.2）。
 */

import type { Command } from '../core/commands.js';
import type { GameState } from '../core/state.js';

/** 建房元数据（读档/快照同源：scenario/seed/startTurn/startWeather/dataVersion） */
export interface RoomMeta {
  scenario: string;
  seed: number;
  startTurn: number;
  startWeather: GameState['weather'];
  /** rules-data 版本哈希（握手校验同源 dataVersionHash()） */
  dataVersion: string;
  hostSide: 'axis' | 'soviet';
}

/** 带服务器序号的命令日志条目 */
export interface SeqCommand {
  seq: number;
  cmd: Command;
  from: string;
}

export type ClientRole = 'host' | 'guest' | 'spectator';

/** 客户端 → 服务器 */
export type ClientToServer =
  | { t: 'create'; meta: RoomMeta }
  | {
      t: 'join';
      code: string;
      dataVersion: string;
      spectate?: boolean;
      asHost?: boolean;
      /** 重连追平：踢掉同角色的陈旧连接（旧 socket 可能尚未被服务器清理） */
      reclaim?: boolean;
    }
  | { t: 'cmd'; cmd: Command }
  | { t: 'hash'; seq: number; hash: string }
  | { t: 'snap_req' }
  | { t: 'snap'; target: string; doc: unknown }
  | { t: 'leave' };

/** 服务器 → 客户端 */
export type ServerToClient =
  | { t: 'created'; code: string; clientId: string }
  | {
      t: 'joined';
      clientId: string;
      code: string;
      meta: RoomMeta;
      role: ClientRole;
      commands: SeqCommand[];
      lastSeq: number;
      lastHash: string | null;
      peerCount: number;
    }
  | { t: 'peer'; count: number }
  | { t: 'cmd'; seq: number; cmd: Command; from: string }
  | { t: 'hash'; from: string; seq: number; hash: string }
  | { t: 'snap_req'; from: string }
  | { t: 'snap'; doc: unknown }
  | { t: 'left' }
  | { t: 'error'; code: string; message: string };
