/**
 * 传输层抽象（FR-12）：NetClient 只依赖本接口，WebSocket 实现浏览器/Node 通用
 * （Node ≥22 内置全局 WebSocket，测试直接连真实服务器）。
 */

import type { ServerToClient } from './protocol.js';

export interface Transport {
  /** 连接建立（resolve）或失败（reject） */
  readonly opened: Promise<void>;
  send(msg: unknown): void;
  close(): void;
  onMessage(cb: (msg: ServerToClient) => void): void;
  onClose(cb: () => void): void;
  onOpen(cb: () => void): void;
}

export class WebSocketTransport implements Transport {
  readonly opened: Promise<void>;
  private ws: WebSocket;
  private msgCb: ((msg: ServerToClient) => void) | null = null;
  private closeCb: (() => void) | null = null;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.opened = new Promise<void>((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error(`WebSocket 连接失败: ${url}`));
    });
    this.ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        this.msgCb?.(JSON.parse(ev.data) as ServerToClient);
      } catch {
        // 非 JSON 消息忽略（服务器合同外输出）
      }
    };
    this.ws.onclose = () => this.closeCb?.();
  }

  send(msg: unknown): void {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // 已关闭
    }
  }

  onMessage(cb: (msg: ServerToClient) => void): void {
    this.msgCb = cb;
  }
  onClose(cb: () => void): void {
    this.closeCb = cb;
  }
  onOpen(cb: () => void): void {
    this.ws.addEventListener('open', () => cb(), { once: true });
  }
}
