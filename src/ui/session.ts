/**
 * 对局会话：引擎绑定 + 命令日志（FR-11）。
 *
 * UI/AI/网络共用的唯一驱动器：一切状态变更经 session.apply(命令) 进 core；
 * 事件流与命令日志随时可导出（存档 = 元数据 + 种子 + 命令日志）。
 */

import type { Command, GameEvent } from '../core/commands.js';
import type { GameState } from '../core/state.js';
import { applyCommand, type EngineContext } from '../core/engine.js';
import { createRng } from '../core/rng.js';
import { stateHash } from '../core/hash.js';
import { loadScenario } from '../core/scenario-loader.js';
import type { RulesData } from '../core/rules-data.js';

export interface SessionOptions {
  seed?: number;
  turn?: number;
  weather?: GameState['weather'];
}

export class GameSession {
  readonly data: RulesData;
  readonly scenarioId: string;
  readonly seed: number;
  readonly startTurn: number;
  readonly startWeather: GameState['weather'];
  state: GameState;
  /** 命令日志（回放/存档） */
  commands: Command[] = [];
  /** 全部事件流（战报来源；含 illegal——战报层自行过滤） */
  events: GameEvent[] = [];
  private rng = null as unknown as ReturnType<typeof createRng>;
  private ctx: EngineContext;

  constructor(data: RulesData, scenarioId: string, opts: SessionOptions = {}) {
    this.data = data;
    this.scenarioId = scenarioId;
    this.seed = opts.seed ?? 19410622;
    this.startTurn = opts.turn ?? 1;
    this.startWeather = opts.weather ?? 'clear';
    const doc = data.scenarios.find((s) => s.id === scenarioId);
    if (!doc) throw new Error(`剧本不存在: ${scenarioId}`);
    this.state = loadScenario(data, doc, { seed: this.seed, turn: this.startTurn, weather: this.startWeather });
    this.rng = createRng(this.seed);
    this.ctx = { data, rng: () => this.rng.next() };
  }

  /** 应用命令；返回本次事件与非法事件（null=全部合法） */
  apply(cmd: Command): { events: GameEvent[]; illegal: GameEvent | null } {
    const events = applyCommand(this.state, cmd, this.ctx);
    this.commands.push(cmd);
    this.events.push(...events);
    const illegal = events.find((e) => e.type === 'illegal') ?? null;
    return { events, illegal };
  }

  /** 当前状态哈希（联机防漂移/回放校验） */
  hash(): string {
    return stateHash(this.state);
  }
}
