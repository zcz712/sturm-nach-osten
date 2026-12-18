/**
 * M3 联机验收（D 组 / FR-12 / NFR-4）：
 *   D-1 握手：数据表版本哈希不符的客户端被拒绝加入房间
 *   D-2 12 回合双方驱动：状态哈希逐命令一致，desync = 0
 *   D-3 断线自动重连 <5s，全量命令日志重放追平且哈希一致
 *   D-4 越权 100% 被拒（客户端权限门 + 引擎裁决 + 观战只读）
 *   D-5 人为漂移 → 哈希比对发现 → 快照重同步恢复一致
 *
 * 真实进程联测：fork server/main.mjs（PORT=0 随机口），两个 NetClient 经
 * Node 内置 WebSocket 客户端走完整协议。
 */

import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { fork, type ChildProcess } from 'node:child_process';
import { loadRulesData } from '../src/core/rules-data.js';
import { dataVersionHash } from '../src/app/data.js';
import { GameSession } from '../src/ui/session.js';
import { UIController } from '../src/ui/controller.js';
import { NetClient } from '../src/net/client.js';
import type { Command } from '../src/core/commands.js';

const data = loadRulesData();
const DV = dataVersionHash(data);
const SCEN = '剧本1：巴巴罗萨行动';
const TIMEOUT = 180_000;

let child: ChildProcess;
let url: string;

beforeAll(async () => {
  child = fork('server/main.mjs', [], { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  url = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('服务器启动超时')), 15_000);
    child.stdout!.on('data', (d: Buffer) => {
      const m = String(d).match(/LISTEN (\d+)/);
      if (m) {
        clearTimeout(t);
        resolve(`ws://127.0.0.1:${m[1]}`);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(t);
      reject(new Error(`服务器提前退出: ${code}`));
    });
  });
}, 20_000);

afterAll(() => {
  child.kill();
});

let lastDump: (() => string) | null = null;

function until(cond: () => boolean, timeoutMs = 8000, what = '条件'): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      let ok = false;
      try {
        ok = cond();
      } catch {
        ok = false;
      }
      if (ok) {
        clearInterval(iv);
        resolve();
        return;
      }
      if (Date.now() - t0 > timeoutMs) {
        clearInterval(iv);
        reject(new Error(`等待超时: ${what} | ${typeof netDump === 'function' && lastDump ? lastDump() : ''}`));
      }
    }, 25);
  });
}

/** 全端追平：全部命令已回显应用 + 命令数一致，再等哈希消息落定后复核 */
function netDump(nets: NetClient[]): () => string {
  return () =>
    nets
      .map(
        (n) =>
          `{status=${n.status} len=${n.session?.commands.length ?? 'null'} inflight=${n.inflight} role=${n.role} side=${n.mySide} err=${n.lastError ?? '-'}}`,
      )
      .join(' ');
}

async function syncAll(...nets: NetClient[]): Promise<void> {
  const settled = () =>
    new Set(nets.map((n) => n.session!.commands.length)).size === 1 && nets.every((n) => n.inflight <= 0);
  lastDump = netDump(nets);
  await until(settled, 15_000, '全端追平');
  // 防漂移哈希比对在哈希消息到达时触发——落定后再复核一次
  await new Promise((r) => setTimeout(r, 200));
  await until(settled, 8000, '哈希落定复核');
}

async function makeRoom(seed = 42): Promise<{
  hostNet: NetClient;
  guestNet: NetClient;
  hostCtrl: UIController;
  guestCtrl: UIController;
}> {
  const hostSession = new GameSession(data, SCEN, { seed });
  const hostCtrl = new UIController(hostSession);
  const hostNet = new NetClient(data, { dataVersion: DV, serverUrl: url });
  await hostNet.host(hostSession, hostCtrl, 'axis');
  await until(() => hostNet.roomCode !== null, 8000, '建房回执');
  const guestNet = new NetClient(data, { dataVersion: DV, serverUrl: url });
  await guestNet.join(hostNet.roomCode!);
  await until(() => guestNet.session !== null && guestNet.role === 'guest', 8000, '加入回执');
  await syncAll(hostNet, guestNet);
  return { hostNet, guestNet, hostCtrl, guestCtrl: guestNet.controller! };
}

/** 当前行动方移动 n 个单位到可达空格（经 controller → sink → 网络回显） */
function driveMoves(net: NetClient, n: number): number {
  const ctrl = net.controller!;
  let moved = 0;
  for (const u of Object.values(ctrl.state.units)) {
    if (moved >= n) break;
    if (u.side !== net.mySide || !u.alive || !u.hex || u.marker || u.cls === 'leader' || u.noZoc) continue;
    if (u.markers.includes('scattered')) continue;
    ctrl.clickHex(u.hex!);
    const reach = ctrl.reachable();
    if (!reach || reach.size === 0) continue;
    const dest = [...reach].find((h) => !Object.values(ctrl.state.units).some((x) => x.alive && x.hex === h));
    if (!dest) continue;
    ctrl.clickHex(dest);
    moved += 1;
  }
  return moved;
}

/** 结束阶段直至 next 获得行动权（每条命令追平后再判，避免多发越权命令） */
async function endPhaseUntil(net: NetClient, ctrl: UIController, next: NetClient): Promise<void> {
  for (let i = 0; i < 6; i++) {
    if (next.isMyTurn()) return;
    ctrl.endPhase();
    await until(() => net.inflight === 0, 8000, '回显应用');
    await until(() => next.session!.commands.length === net.session!.commands.length, 8000, '对端追平');
  }
  throw new Error('阶段推进超限（对方始终未获得行动权）');
}

describe('M3 联机验收（D 组）', () => {
  it(
    'D-1 握手：数据表版本哈希不符的客户端被拒绝加入',
    async () => {
      const { hostNet } = await makeRoom();
      const badNet = new NetClient(data, { dataVersion: 'WRONG-VERSION', serverUrl: url });
      await badNet.join(hostNet.roomCode!);
      await until(() => badNet.status === 'error', 8000, '版本校验拒绝');
      expect(badNet.lastError).toContain('版本不符');
      expect(badNet.session).toBeNull(); // 未获得房间数据
      // 房间不受影响
      expect(hostNet.status === 'connected' || hostNet.status === 'waiting-peer').toBe(true);
      hostNet.leave();
    },
    TIMEOUT,
  );

  it(
    'D-2 12 回合双方驱动：desync = 0，哈希逐命令一致，回合推进正确',
    async () => {
      const { hostNet, guestNet, hostCtrl, guestCtrl } = await makeRoom();
      expect(guestNet.session!.hash()).toBe(hostNet.session!.hash());

      for (let turn = 1; turn <= 12; turn++) {
        for (const [net, ctrl, other] of [
          [hostNet, hostCtrl, guestNet],
          [guestNet, guestCtrl, hostNet],
        ] as const) {
          await until(() => net.isMyTurn(), 15_000, `回合 ${turn} ${net.mySide} 行动权`);
          // 调试免除义务（合法命令，全端同步执行）
          ctrl.debugExemptAll();
          driveMoves(net, 2);
          await endPhaseUntil(net, ctrl, other);
          await syncAll(hostNet, guestNet);
        }
      }

      expect(hostNet.desyncCount).toBe(0);
      expect(guestNet.desyncCount).toBe(0);
      expect(hostNet.session!.state.turn).toBe(13);
      expect(guestNet.session!.state.turn).toBe(13);
      expect(hostNet.session!.hash()).toBe(guestNet.session!.hash());
      expect(hostNet.session!.commands.length).toBe(guestNet.session!.commands.length);
      // 联机走的是真实阶段机：战报含全部四类阶段行
      const kinds = hostNet.session!.events.filter((e) => e.type === 'phase-changed');
      expect(kinds.length).toBeGreaterThan(40);
    },
    240_000,
  );

  it(
    'D-3 断线自动重连 <5s：全量命令日志重放追平，哈希一致',
    async () => {
      const { hostNet, guestNet, hostCtrl } = await makeRoom();
      // 先走几条命令建立日志
      hostCtrl.debugExemptAll();
      await syncAll(hostNet, guestNet);

      // 模拟客户端断网
      guestNet.simulateDrop();
      await until(() => guestNet.status === 'reconnecting', 8000, '进入重连');
      // 断线期间主机继续推进（命令积累在服务器房间日志里）
      hostCtrl.endPhase();
      hostCtrl.endPhase();
      await until(() => hostNet.inflight === 0, 8000, '主机命令回显');

      // 自动重连 + 全量重放追平
      await until(() => guestNet.status === 'connected', 10_000, '重连追平');
      await syncAll(hostNet, guestNet);

      expect(guestNet.lastReconnectMs).not.toBeNull();
      expect(guestNet.lastReconnectMs!).toBeLessThan(5000); // D 组过线：<5s
      expect(guestNet.session!.commands.length).toBe(hostNet.session!.commands.length);
      expect(guestNet.session!.hash()).toBe(hostNet.session!.hash());
      expect(guestNet.desyncCount).toBe(0);
      expect(guestNet.role).toBe('guest'); // 重连保持原角色
      hostNet.leave();
    },
    60_000,
  );

  it(
    'D-4 越权 100% 被拒：权限门拦截 + 引擎裁决伪造命令 + 观战只读',
    async () => {
      const { hostNet, guestNet, guestCtrl } = await makeRoom();
      await until(() => hostNet.isMyTurn(), 8000, '轴心行动权');

      // ① 客户端权限门：guest 在轴心轮发命令 → warn，未上网
      const r = guestCtrl.endPhase();
      expect(r.some((m) => m.kind === 'warn' && m.text.includes('等待对方'))).toBe(true);
      expect(guestNet.inflight).toBe(0);

      // ② 协议层伪造（绕过权限门直发）：引擎拒绝，无状态变化，哈希仍一致
      const lenBefore = hostNet.session!.commands.length;
      const axisUnit = Object.values(hostNet.controller!.state.units).find(
        (u) => u.side === 'axis' && u.alive && u.hex && !u.marker,
      )!;
      guestNet.sendRaw({
        t: 'cmd',
        cmd: { type: 'MOVE', unitId: axisUnit.id, path: [axisUnit.hex!, axisUnit.hex!] } as Command,
      });
      await syncAll(hostNet, guestNet);
      expect(hostNet.session!.commands.length).toBe(lenBefore + 1); // 命令入流（中继层不裁决）
      expect(hostNet.session!.events.some((e) => e.type === 'illegal')).toBe(true); // 引擎拒绝
      expect(hostNet.desyncCount).toBe(0); // 状态未变 → 哈希一致 → 不算漂移
      expect(guestNet.desyncCount).toBe(0);
      expect(hostNet.session!.hash()).toBe(guestNet.session!.hash());

      // ③ 观战者：只读——收到全部命令、无法操作、服务器层拒绝伪造
      const specNet = new NetClient(data, { dataVersion: DV, serverUrl: url });
      await specNet.join(hostNet.roomCode!, true);
      await until(() => specNet.session !== null && specNet.role === 'spectator', 8000, '观战加入');
      await syncAll(hostNet, guestNet, specNet);
      expect(specNet.session!.hash()).toBe(hostNet.session!.hash());
      const rs = specNet.controller!.endPhase();
      expect(rs.some((m) => m.kind === 'warn' && m.text.includes('观战'))).toBe(true);
      expect(specNet.inflight).toBe(0);
      specNet.sendRaw({ t: 'cmd', cmd: { type: 'END_PHASE' } as Command });
      await until(() => specNet.lastError !== null && specNet.lastError.includes('观战'), 8000, '服务器层拒绝');
      await syncAll(hostNet, guestNet, specNet);
      expect(specNet.session!.commands.length).toBe(hostNet.session!.commands.length);
      hostNet.leave();
    },
    60_000,
  );

  it(
    'D-5 人为漂移：哈希比对发现 → 快照重同步 → 恢复一致',
    async () => {
      const { hostNet, guestNet, hostCtrl } = await makeRoom();
      hostCtrl.debugExemptAll();
      await syncAll(hostNet, guestNet);

      // 直接篡改 guest 本地状态（模拟内存损坏）
      guestNet.session!.state.sp.axis += 7;
      // 主机推进一条命令 → 双方逐命令哈希比对发现分叉
      hostCtrl.endPhase();
      await until(() => guestNet.desyncCount >= 1, 10_000, '发现漂移');
      await until(() => guestNet.resyncCount >= 1, 10_000, '快照重同步');
      await until(() => guestNet.status === 'connected', 10_000, '重同步回稳');
      await syncAll(hostNet, guestNet);

      expect(guestNet.session!.hash()).toBe(hostNet.session!.hash());
      expect(guestNet.session!.state.sp.axis).toBe(hostNet.session!.state.sp.axis);
      expect(guestNet.session!.commands.length).toBe(hostNet.session!.commands.length);
      // 主机侧也检测到了分叉（收到 guest 哈希不一致）并在 guest 重同步后恢复
      expect(hostNet.desyncCount).toBeGreaterThanOrEqual(1);
      await until(() => hostNet.status === 'connected', 10_000, '主机状态恢复');
      hostNet.leave();
    },
    60_000,
  );
});
