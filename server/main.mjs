/**
 * 突击东方联机服务器（M3 / FR-12 / NFR-6）：单 Node 进程的房间注册与命令中继。
 *
 * 职责边界（§3.2 分层）：服务器不载引擎、不做任何规则裁决——它只做
 *   ① 房间码建房/加入（加入时校验数据表版本哈希，不一致拒绝）
 *   ② 命令加服务器序号（seq）后按序中继（全房广播，含发送者回显）
 *   ③ 状态哈希消息中继（各端自行比对，防漂移）
 *   ④ 快照重同步请求/应答中继（主机是快照源）
 *   ⑤ 成员在线状态广播 + 断开清理（房间保留，支持重连追平）
 *
 * 运行：node server/main.mjs（PORT 环境变量，默认 8787；PORT=0 用于测试取随机口）
 */

import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 去易混字符

function genCode() {
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

/** @param {{port?: number}} opts */
export function createGameServer(opts = {}) {
  const wss = new WebSocketServer({ port: opts.port ?? 8787 });
  /** @type {Map<string, any>} code -> room */
  const rooms = new Map();

  function send(ws, msg) {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function broadcastPresence(room) {
    for (const mem of room.members) send(mem.ws, { t: 'peer', count: room.members.length });
  }

  function joinRoom(room, client) {
    client.room = room;
    room.members.push(client);
  }

  /** 重连 reclaim：踢掉指定角色的陈旧成员（其 socket 已死但 close 事件未到） */
  function kickRole(room, role) {
    const stale = room.members.find((x) => x.role === role);
    if (!stale) return;
    stale.room = null;
    room.members = room.members.filter((x) => x !== stale);
    try {
      stale.ws.close();
    } catch {
      /* 已死 */
    }
  }

  function detach(client) {
    const room = client.room;
    if (!room) return;
    client.room = null;
    room.members = room.members.filter((x) => x !== client);
    broadcastPresence(room);
  }

  wss.on('connection', (ws) => {
    const client = { ws, id: randomUUID(), room: null, role: null };
    ws.on('message', (buf) => {
      let m;
      try {
        m = JSON.parse(String(buf));
      } catch {
        send(ws, { t: 'error', code: 'bad_json', message: '消息不是合法 JSON' });
        return;
      }
      try {
        handle(client, m);
      } catch (err) {
        send(ws, { t: 'error', code: 'server_error', message: String(err?.message ?? err) });
      }
    });
    ws.on('close', () => detach(client));
    ws.on('error', () => {});
  });

  /**
   * @param {{ws: any; id: string; room: any; role: string|null}} client
   * @param {any} m
   */
  function handle(client, m) {
    switch (m.t) {
      case 'create': {
        if (client.room) detach(client);
        const meta = m.meta;
        if (!meta || typeof meta.dataVersion !== 'string' || typeof meta.scenario !== 'string') {
          send(client.ws, { t: 'error', code: 'bad_meta', message: '建房元数据不完整' });
          return;
        }
        let code;
        do {
          code = genCode();
        } while (rooms.has(code));
        const room = {
          code,
          meta,
          seq: 0,
          commands: [],
          members: [],
          lastHash: null,
          createdAt: Date.now(),
        };
        rooms.set(code, room);
        client.role = 'host';
        joinRoom(room, client);
        send(client.ws, { t: 'created', code, clientId: client.id });
        broadcastPresence(room);
        break;
      }

      case 'join': {
        if (client.room) detach(client);
        const code = String(m.code ?? '').toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          send(client.ws, { t: 'error', code: 'room_not_found', message: `房间不存在: ${code}` });
          return;
        }
        if (String(m.dataVersion) !== room.meta.dataVersion) {
          send(client.ws, {
            t: 'error',
            code: 'version_mismatch',
            message: `数据表版本不符：房间 ${room.meta.dataVersion} ≠ 客户端 ${m.dataVersion}，拒绝加入`,
          });
          return;
        }
        // 角色分配：观战始终 spectator；重连（reclaim）踢掉同角色陈旧连接占位；
        // 房主重连保持 host；首个加入者执 guest（房主对面）；其余观战
        let role;
        if (m.spectate) {
          role = 'spectator';
        } else if (m.asHost) {
          if (m.reclaim) kickRole(room, 'host');
          role = room.members.some((x) => x.role === 'host') ? 'spectator' : 'host';
        } else if (m.reclaim) {
          kickRole(room, 'guest');
          role = room.members.some((x) => x.role === 'guest') ? 'spectator' : 'guest';
        } else {
          role = room.members.some((x) => x.role === 'guest') ? 'spectator' : 'guest';
        }
        client.role = role;
        joinRoom(room, client);
        send(client.ws, {
          t: 'joined',
          clientId: client.id,
          code: room.code,
          meta: room.meta,
          role: client.role,
          commands: room.commands,
          lastSeq: room.seq,
          lastHash: room.lastHash,
          peerCount: room.members.length,
        });
        broadcastPresence(room);
        break;
      }

      case 'cmd': {
        const room = client.room;
        if (!room) {
          send(client.ws, { t: 'error', code: 'no_room', message: '未加入房间' });
          return;
        }
        if (client.role === 'spectator') {
          send(client.ws, { t: 'error', code: 'spectator_readonly', message: '观战者只读，不能发送命令' });
          return;
        }
        room.seq += 1;
        const entry = { seq: room.seq, cmd: m.cmd, from: client.id };
        room.commands.push(entry);
        for (const mem of room.members) {
          send(mem.ws, { t: 'cmd', seq: entry.seq, cmd: entry.cmd, from: entry.from });
        }
        break;
      }

      case 'hash': {
        const room = client.room;
        if (!room || typeof m.seq !== 'number' || typeof m.hash !== 'string') return;
        // 房主的哈希视为房间基准（重连追平校验用）
        if (client.role === 'host') room.lastHash = m.hash;
        for (const mem of room.members) {
          if (mem !== client) send(mem.ws, { t: 'hash', from: client.id, seq: m.seq, hash: m.hash });
        }
        break;
      }

      case 'snap_req': {
        const room = client.room;
        if (!room) return;
        for (const mem of room.members) {
          if (mem.role === 'host') send(mem.ws, { t: 'snap_req', from: client.id });
        }
        break;
      }

      case 'snap': {
        const room = client.room;
        if (!room || client.role !== 'host' || !m.doc) return;
        const target = room.members.find((x) => x.id === m.target);
        if (target) send(target.ws, { t: 'snap', doc: m.doc });
        break;
      }

      case 'leave': {
        detach(client);
        send(client.ws, { t: 'left' });
        break;
      }

      default:
        send(client.ws, { t: 'error', code: 'unknown_type', message: `未知消息类型: ${m.t}` });
    }
  }

  return {
    wss,
    rooms,
    /** 关闭服务器（测试收尾用） */
    close() {
      return new Promise((res) => wss.close(() => res(undefined)));
    },
  };
}

/* CLI 入口（被 import 时不自动监听） */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT ?? 8787);
  const server = createGameServer({ port });
  server.wss.on('listening', () => {
    const actual = server.wss.address();
    const shown = typeof actual === 'object' && actual ? actual.port : port;
    console.log(`LISTEN ${shown}`);
    console.log(`突击东方联机服务器已启动：ws://localhost:${shown}（Ctrl+C 退出）`);
  });
  server.wss.on('error', (err) => {
    console.error(`服务器错误: ${err.message}`);
    process.exit(1);
  });
}
