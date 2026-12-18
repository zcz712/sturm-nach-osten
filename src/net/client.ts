/**
 * 联机客户端（M3 / FR-12）：传输层 + 会话同步 + 哈希防漂移 + 快照重同步 + 断线重连。
 *
 * 同步模型（确定性 lockstep 中继，§3.3）：
 *   命令一律不本地先行应用——发给服务器取 seq，回显时（全端同序）应用；
 *   每条命令应用后互发状态哈希逐条比对（D 组：逐命令一致）；
 *   不一致 → 非主机方请求快照 → 主机 toSave → fromSave 重放重建；
 *   断线 → 指数退避重连 → 重进房间拿全量命令日志重放追平（<5s）。
 *
 * 权限隔离（FR-12）：controller.commandSink 全部命令走本类；观战只读；
 *   非己方轮拒绝发送；引擎仍为最终裁决（回显命令非法 → 提示且状态不变）。
 */

import type { Command } from '../core/commands.js';
import type { RulesData } from '../core/rules-data.js';
import { GameSession } from '../ui/session.js';
import { UIController, type UIMessage } from '../ui/controller.js';
import { fromSave, toSave, type SaveDocument } from '../ui/persist.js';
import type { ClientToServer, ClientRole, RoomMeta, ServerToClient } from './protocol.js';
import { WebSocketTransport, type Transport } from './transport.js';

export type NetStatus =
  | 'idle'
  | 'connecting'
  | 'waiting-peer'
  | 'connected'
  | 'reconnecting'
  | 'desync'
  | 'error'
  | 'closed';

export interface NetClientOpts {
  /** rules-data 版本哈希（与服务器握手同源） */
  dataVersion: string;
  serverUrl: string;
  onStatus?: (status: NetStatus, detail: string) => void;
  /** 状态变化（回显应用/重建完成）——UI 重绘 */
  onRefresh?: () => void;
  /** 规则助手消息（网络命令被拒等） */
  onMessage?: (m: UIMessage) => void;
  /** 会话被替换（加入/重连追平/快照重同步）——UI 重绑与战报重置 */
  onRebuilt?: () => void;
}

const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 2000;

export class NetClient {
  session: GameSession | null = null;
  controller: UIController | null = null;
  mySide: 'axis' | 'soviet' | null = null;
  role: ClientRole | null = null;
  roomCode: string | null = null;
  status: NetStatus = 'idle';
  lastError: string | null = null;
  /** 服务器地址（UI 可在连接前更新） */
  serverUrl: string;
  /** 防漂移统计 */
  desyncCount = 0;
  resyncCount = 0;
  reconnectCount = 0;
  /** 最近一次重连耗时（ms；D 组过线 <5000） */
  lastReconnectMs: number | null = null;

  private transport: Transport | null = null;
  private clientId: string | null = null;
  private ownHash = new Map<number, string>();
  private peerHash = new Map<number, Map<string, string>>();
  private sentCount = 0;
  private echoCount = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  private reconnectDelay = RECONNECT_BASE_MS;
  private reconnectStartedAt = 0;
  private autoResolve = false;
  private pendingSnap = false;

  constructor(
    private readonly data: RulesData,
    private readonly opts: NetClientOpts,
  ) {
    this.serverUrl = opts.serverUrl;
  }

  /* ------------------------------- 建房/加入 ------------------------------ */

  /** 主机：接入既有热座会话建房（session/controller 已由 newGame 建好） */
  async host(session: GameSession, controller: UIController, mySide: 'axis' | 'soviet'): Promise<void> {
    this.session = session;
    this.controller = controller;
    this.mySide = mySide;
    this.role = 'host';
    controller.commandSink = (cmd) => this.sendCommand(cmd);
    const meta: RoomMeta = {
      scenario: session.scenarioId,
      seed: session.seed,
      startTurn: session.startTurn,
      startWeather: session.startWeather,
      dataVersion: this.opts.dataVersion,
      hostSide: mySide,
    };
    await this.connectAnd({ t: 'create', meta });
  }

  /** 加入/重进房间（重连走同一入口；asHost=房主重连保侧） */
  async join(code: string, spectate = false, asHost = false): Promise<void> {
    this.role = spectate ? 'spectator' : asHost ? 'host' : 'guest';
    await this.connectAnd({ t: 'join', code, dataVersion: this.opts.dataVersion, spectate, asHost });
  }

  private async connectAnd(first: ClientToServer): Promise<void> {
    this.setStatus('connecting', `连接 ${this.serverUrl}…`);
    const transport = new WebSocketTransport(this.serverUrl);
    this.transport = transport;
    transport.onMessage((m) => this.onServer(m));
    transport.onClose(() => this.onDown());
    transport.onOpen(() => this.sendRaw(first));
    try {
      await transport.opened;
    } catch (err) {
      this.transport = null;
      this.setStatus('error', String(err instanceof Error ? err.message : err));
      throw err;
    }
  }

  /* ------------------------------ 服务器消息 ----------------------------- */

  private onServer(m: ServerToClient): void {
    switch (m.t) {
      case 'created': {
        this.clientId = m.clientId;
        this.roomCode = m.code;
        this.setStatus('waiting-peer', `房间 ${m.code} 已创建 · 等待对方加入…（把房间码告诉对方）`);
        break;
      }
      case 'joined': {
        this.clientId = m.clientId;
        this.roomCode = m.code;
        this.role = m.role;
        this.buildFromMeta(m.meta, m.commands.map((x) => x.cmd));
        this.mySide = m.role === 'host' ? m.meta.hostSide : m.meta.hostSide === 'axis' ? 'soviet' : 'axis';
        // 追平校验：与房间基准哈希比对（不一致 → 快照重同步）
        if (m.lastHash && this.session && this.session.hash() !== m.lastHash) {
          this.setStatus('desync', '重连追平后哈希不一致，请求快照重同步…');
          this.requestSnapshot();
        } else {
          this.afterSynced();
        }
        break;
      }
      case 'peer': {
        if (m.count >= 2 || this.role === 'spectator') {
          this.afterSynced(`房间 ${this.roomCode} · ${m.count} 人在线`);
        } else {
          this.setStatus('waiting-peer', `房间 ${this.roomCode} · 等待对方加入…`);
        }
        break;
      }
      case 'cmd': {
        // 所有回显（含自身）都按 seq 应用——所有端同一顺序，杜绝 RNG 分歧；
        // inflight 只统计自己发出的命令的回显
        this.applyEcho(m.seq, m.cmd, m.from === this.clientId);
        break;
      }
      case 'hash': {
        this.checkPeerHash(m.seq, m.hash);
        break;
      }
      case 'snap_req': {
        if (this.role === 'host' && this.session) {
          this.sendRaw({ t: 'snap', target: m.from, doc: toSave(this.session, this.opts.dataVersion) });
        }
        break;
      }
      case 'snap': {
        this.loadSnapshot(m.doc as SaveDocument);
        break;
      }
      case 'error': {
        this.onServerError(m.code, m.message);
        break;
      }
      default:
        break;
    }
  }

  private onServerError(code: string, message: string): void {
    this.lastError = message;
    // 房间不存在（服务器重启/房间码错）与版本不符：终态，停止重连
    if (code === 'room_not_found' || code === 'version_mismatch') {
      this.transport?.close();
      this.transport = null;
      this.setStatus('error', message);
      return;
    }
    this.opts.onMessage?.({ kind: 'error', text: `联机：${message}` });
  }

  /* --------------------------- 命令回显与哈希比对 -------------------------- */

  private applyEcho(seq: number, cmd: Command, isOwn: boolean): void {
    if (!this.session || !this.controller) return;
    const { events } = this.session.apply(cmd);
    const illegalEv = events.find((e) => e.type === 'illegal');
    const illegal = illegalEv && illegalEv.type === 'illegal' ? illegalEv : null;
    if (isOwn) this.echoCount += 1;
    const own = this.session.hash();
    this.ownHash.set(seq, own);
    // 互发哈希（逐命令防漂移，D 组：状态哈希逐命令一致）
    this.sendRaw({ t: 'hash', seq, hash: own });
    this.compareAt(seq);
    this.trimHashMemory();
    if (illegal) {
      // 非法不改状态、不影响哈希：回显非法意味着发送端预检/两端状态已分裂，
      // 属于值得警惕的信号，但不构成漂移（哈希逐条比对会兜底）
      this.opts.onMessage?.({ kind: 'error', text: `网络命令被引擎拒绝：${illegal.reason}` });
    }
    if (this.autoResolve && !illegal) {
      const pending = this.controller.state.pendingCombats;
      if (pending.length > 0) {
        this.sendRaw({ t: 'cmd', cmd: { type: 'RESOLVE_COMBAT', combatId: pending[0]!.id } as Command });
      } else {
        this.autoResolve = false;
      }
    }
    this.opts.onRefresh?.();
  }

  checkPeerHash(seq: number, hash: string): void {
    const own = this.ownHash.get(seq);
    if (own === undefined) {
      // 自端还没应用到该 seq：先缓存，回显到达时比对
      const perSeq = this.peerHash.get(seq) ?? new Map<string, string>();
      perSeq.set('peer', hash);
      this.peerHash.set(seq, perSeq);
      return;
    }
    if (own !== hash) this.onDesync(seq);
    else if (this.status === 'desync') this.afterSynced('哈希比对恢复一致');
  }

  private compareAt(seq: number): void {
    const stash = this.peerHash.get(seq);
    if (!stash) return;
    const own = this.ownHash.get(seq);
    if (own !== undefined && stash.get('peer') !== undefined) {
      if (stash.get('peer') !== own) this.onDesync(seq);
      else if (this.status === 'desync') this.afterSynced('哈希比对恢复一致');
    }
  }

  private trimHashMemory(): void {
    if (this.ownHash.size > 512) {
      const keys = [...this.ownHash.keys()].sort((a, b) => a - b);
      for (const k of keys.slice(0, keys.length - 256)) this.ownHash.delete(k);
    }
    if (this.peerHash.size > 512) {
      const keys = [...this.peerHash.keys()].sort((a, b) => a - b);
      for (const k of keys.slice(0, keys.length - 256)) this.peerHash.delete(k);
    }
  }

  private onDesync(seq: number): void {
    this.desyncCount += 1;
    this.setStatus('desync', `状态哈希不一致（命令 #${seq}），请求快照重同步…`);
    this.requestSnapshot();
  }

  private requestSnapshot(): void {
    if (this.role === 'host') {
      // 主机是快照源：等待其他端重同步（对端会自行请求）
      return;
    }
    if (this.pendingSnap) return;
    this.pendingSnap = true;
    this.sendRaw({ t: 'snap_req' });
  }

  private loadSnapshot(doc: SaveDocument): void {
    this.pendingSnap = false;
    const session = fromSave(this.data, doc); // 哈希不符会抛错 → 错误边界
    this.session = session;
    this.controller = new UIController(session);
    this.controller.commandSink = (cmd) => this.sendCommand(cmd);
    this.resyncCount += 1;
    this.resetSyncBaseline();
    // 补发当前哈希：让检测到分叉的对端（含主机）立即比对恢复
    this.sendRaw({ t: 'hash', seq: session.commands.length, hash: session.hash() });
    this.setStatus('connected', `快照重同步完成（房间 ${this.roomCode}），哈希已一致`);
    this.opts.onRebuilt?.();
    this.opts.onRefresh?.();
  }

  private buildFromMeta(meta: RoomMeta, commands: Command[]): void {
    const session = new GameSession(this.data, meta.scenario, {
      seed: meta.seed,
      turn: meta.startTurn,
      weather: meta.startWeather,
    });
    for (const cmd of commands) session.apply(cmd);
    this.session = session;
    this.controller = new UIController(session);
    this.controller.commandSink = (cmd) => this.sendCommand(cmd);
    this.resetSyncBaseline();
    // 补发当前哈希（重连追平后对端可比对确认）
    this.sendRaw({ t: 'hash', seq: session.commands.length, hash: session.hash() });
    this.opts.onRebuilt?.();
    this.opts.onRefresh?.();
  }

  /** 重置哈希比对基线（重建会话后旧映射失效） */
  private resetSyncBaseline(): void {
    this.ownHash.clear();
    this.peerHash.clear();
    this.sentCount = 0;
    this.echoCount = 0;
    this.autoResolve = false;
    this.pendingSnap = false;
  }

  private afterSynced(detail?: string): void {
    const base = detail ?? `房间 ${this.roomCode} · 对端在线`;
    const side = this.role === 'spectator' ? '观战' : this.mySide === 'axis' ? '你执德军' : '你执苏军';
    this.setStatus('connected', `${base} · ${side}`);
  }

  /* ------------------------------- 命令通道 ------------------------------ */

  /** controller.commandSink：联机模式下全部命令的唯一出口 */
  private sendCommand(cmd: Command): { messages: UIMessage[]; ok: boolean } {
    if (this.role === 'spectator') {
      return { messages: [{ kind: 'warn', text: '观战模式只读，无法操作' }], ok: false };
    }
    if (!this.isMyTurn()) {
      return { messages: [{ kind: 'warn', text: '联机：等待对方行动…' }], ok: false };
    }
    if (cmd.type === 'RESOLVE_COMBAT') this.autoResolve = true;
    this.sentCount += 1;
    this.sendRaw({ t: 'cmd', cmd });
    return { messages: [], ok: true };
  }

  isMyTurn(): boolean {
    if (this.role === 'spectator') return false;
    if (!this.controller) return false;
    return this.controller.activeSide === this.mySide;
  }

  /** 发送协议层消息（越权/协议测试与调试用；正常操作走 controller.commandSink） */
  sendRaw(msg: ClientToServer): void {
    this.transport?.send(msg);
  }

  /* --------------------------------- 重连 -------------------------------- */

  private onDown(): void {
    if (this.status === 'error' || this.status === 'closed') return; // 终态不被 close 事件覆盖
    if (!this.roomCode) {
      this.setStatus('closed', '连接已关闭');
      return;
    }
    this.reconnectDelay = RECONNECT_BASE_MS;
    this.reconnectStartedAt = Date.now();
    this.setStatus('reconnecting', '连接断开，自动重连中…');
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      const transport = new WebSocketTransport(this.serverUrl);
      this.transport = transport;
      transport.onMessage((m) => this.onServer(m));
      transport.onClose(() => {
        // 还没加入成功就又断了：退避重试
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
        this.setStatus('reconnecting', `重连失败，${this.reconnectDelay}ms 后重试…`);
        this.scheduleReconnect();
      });
      transport.onOpen(() => {
        this.reconnectCount += 1;
        this.lastReconnectMs = Date.now() - this.reconnectStartedAt;
        this.sendRaw({
          t: 'join',
          code: this.roomCode ?? '',
          dataVersion: this.opts.dataVersion,
          spectate: this.role === 'spectator',
          asHost: this.role === 'host',
          reclaim: true, // 踢掉同角色的陈旧连接（旧 socket 可能尚未被服务器清理）
        });
      });
      void transport.opened.catch(() => {
        /* onClose 会触发重试 */
      });
    }, this.reconnectDelay);
  }

  /* --------------------------------- 其他 -------------------------------- */

  /** 主动退出房间（UI「退出房间」）；回到纯热座（解除命令出口钩子） */
  leave(): void {
    clearTimeout(this.reconnectTimer);
    this.sendRaw({ t: 'leave' });
    this.transport?.close();
    this.transport = null;
    this.roomCode = null;
    this.role = null;
    this.mySide = null;
    if (this.controller) this.controller.commandSink = null;
    this.setStatus('closed', '已退出房间');
  }

  /** 测试辅助：模拟网络断开（触发自动重连流程） */
  simulateDrop(): void {
    this.transport?.close();
  }

  /** 在途命令数（已发送未回显；测试等待追平用） */
  get inflight(): number {
    return this.sentCount - this.echoCount;
  }

  statusDetail = '';

  private setStatus(status: NetStatus, detail: string): void {
    this.status = status;
    this.statusDetail = detail;
    this.opts.onStatus?.(status, detail);
  }
}
