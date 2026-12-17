/**
 * Headless 对局驱动 + 命令日志回放（FR-11 / M1 退出标准：同种子重放哈希一致）。
 *
 * 驱动器用「合法命令」走完回合机：开局注入 attack-exempt（跳过攻击义务门，
 * 虚拟对局无战斗宣言），之后逐阶段 END_PHASE 推进——天气/补员/VP 全部走真实规则路径。
 */

import type { Command, GameEvent } from './commands.js';
import type { GameState } from './state.js';
import { applyCommand, type EngineContext } from './engine.js';
import { createRng } from './rng.js';
import { stateHash } from './hash.js';
import { loadScenario } from './scenario-loader.js';
import type { RulesData } from './rules-data.js';

export interface HeadlessRecord {
  seed: number;
  scenario: string;
  commands: Command[];
  events: GameEvent[];
  /** 每条命令后的状态哈希链（与 commands 等长） */
  hashChain: string[];
  finalState: GameState;
}

/** 开局给全部作战单位注入免除标记（虚拟对局跳过义务门的合法命令） */
export function exemptCommands(state: GameState): Command[] {
  const cmds: Command[] = [];
  for (const u of Object.values(state.units)) {
    if (!u.marker && !u.noZoc && u.cls !== 'leader') {
      cmds.push({ type: 'SET_MARKERS', unitId: u.id, add: ['attack-exempt'], remove: [] });
    }
  }
  return cmds;
}

/** 回放命令日志到新状态（同种子同日志 → 同哈希链） */
export function replay(
  data: RulesData,
  scenarioId: string,
  seed: number,
  commands: Command[],
  turn = 1,
  weather: GameState['weather'] = 'clear',
): HeadlessRecord {
  const doc = data.scenarios.find((s) => s.id === scenarioId);
  if (!doc) throw new Error(`剧本不存在: ${scenarioId}`);
  const state = loadScenario(data, doc, { seed, turn, weather });
  const rng = createRng(seed);
  const ctx: EngineContext = { data, rng: rng.next.bind(rng) };
  const events: GameEvent[] = [];
  const hashChain: string[] = [];
  for (const cmd of commands) {
    events.push(...applyCommand(state, cmd, ctx));
    hashChain.push(stateHash(state));
  }
  return { seed, scenario: scenarioId, commands, events, hashChain, finalState: state };
}

/** Headless 跑 n 个整回合（双方全阶段），返回完整记录 */
export function runHeadless(data: RulesData, scenarioId: string, seed: number, turns: number, startTurn = 1): HeadlessRecord {
  const doc = data.scenarios.find((s) => s.id === scenarioId);
  if (!doc) throw new Error(`剧本不存在: ${scenarioId}`);
  const state = loadScenario(data, doc, { seed, turn: startTurn });
  const commands: Command[] = exemptCommands(state);
  // 阶段起点校正：从轴心补员阶段开始
  commands.push({ type: 'SET_MARKERS', unitId: Object.keys(state.units)[0]!, add: [], remove: [] });
  for (let t = 0; t < turns * 8; t++) commands.push({ type: 'END_PHASE' });
  const record = replay(data, scenarioId, seed, commands, startTurn);
  // 虚拟对局不允许出现 illegal 事件
  const illegal = record.events.filter((e) => e.type === 'illegal');
  if (illegal.length > 0) {
    throw new Error(`headless 出现非法事件: ${JSON.stringify((illegal[0] as { reason?: string }).reason ?? illegal[0])}`);
  }
  return record;
}
