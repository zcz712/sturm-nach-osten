/**
 * 存读档（FR-11）：存档 = 元数据 + 种子 + 命令日志；读档 = 同种子重放日志。
 *
 * 纯序列化层（toSave/fromSave），DOM 下载/上传在 main.ts 壳里接。
 */

import type { Command } from '../core/commands.js';
import type { GameState } from '../core/state.js';
import type { RulesData } from '../core/rules-data.js';
import { GameSession } from './session.js';

export const SAVE_FORMAT = 'sno-save-v1';

export interface SaveDocument {
  format: typeof SAVE_FORMAT;
  scenario: string;
  seed: number;
  startTurn: number;
  startWeather: GameState['weather'];
  /** rules-data 版本哈希（存档兼容性记录；M3 联机握手同源） */
  dataVersion: string;
  savedAt: string;
  /** 读档时的状态哈希（重放完成后校验） */
  stateHash: string;
  commands: Command[];
}

export function toSave(session: GameSession, dataVersion: string): SaveDocument {
  return {
    format: SAVE_FORMAT,
    scenario: session.scenarioId,
    seed: session.seed,
    startTurn: session.startTurn,
    startWeather: session.startWeather,
    dataVersion,
    savedAt: new Date().toISOString(),
    stateHash: session.hash(),
    commands: session.commands,
  };
}

/**
 * 读档重放：同种子 + 命令日志 → 状态（哈希必须与存档一致，否则抛错）。
 */
export function fromSave(data: RulesData, doc: SaveDocument): GameSession {
  if (doc.format !== SAVE_FORMAT) throw new Error(`存档格式不符: ${doc.format}`);
  const session = new GameSession(data, doc.scenario, {
    seed: doc.seed,
    turn: doc.startTurn,
    weather: doc.startWeather,
  });
  for (const cmd of doc.commands) session.apply(cmd);
  const hash = session.hash();
  if (hash !== doc.stateHash) {
    throw new Error(`读档校验失败：重放哈希 ${hash} ≠ 存档 ${doc.stateHash}（数据表版本或引擎不一致）`);
  }
  return session;
}

/** localStorage 槽位存取（浏览器壳用；测试可绕过） */
const SLOT_PREFIX = 'sno-save-';

export function listSlots(): number[] {
  const out: number[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(SLOT_PREFIX)) {
        const n = Number(k.slice(SLOT_PREFIX.length));
        if (Number.isFinite(n)) out.push(n);
      }
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => a - b);
}

export function saveToSlot(doc: SaveDocument, slot: number): void {
  localStorage.setItem(`${SLOT_PREFIX}${slot}`, JSON.stringify(doc));
}

export function loadFromSlot(slot: number): SaveDocument | null {
  const raw = localStorage.getItem(`${SLOT_PREFIX}${slot}`);
  return raw ? (JSON.parse(raw) as SaveDocument) : null;
}

/** 存档 JSON 串（下载用） */
export function serializeSave(doc: SaveDocument): string {
  return JSON.stringify(doc, null, 1);
}

/** 解析存档 JSON 串（上传用） */
export function parseSave(text: string): SaveDocument {
  return JSON.parse(text) as SaveDocument;
}
