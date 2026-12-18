# 突击东方（电子化）

千伏工作室《突击东方》（Lou Coatney, *Sturm nach Osten*, 1980）中文重制版的电子化实现：
TypeScript + Vite + Canvas 六角兵棋，确定性引擎（种子 RNG + 状态哈希 + 命令日志重放）。

## 运行

```bash
npm install
npm run dev        # 本地热座：浏览器访问 http://localhost:5173
```

## 联机对战（双人）

```bash
npm run server     # 联机服务器（单 Node 进程，默认 ws://localhost:8787，PORT 可改）
npm run dev        # 两台机器各开一个客户端
```

1. 房主：选剧本/种子 → 「新对局」→「联机」→ 填服务器地址 → 选执手 → 「创建房间」；
2. 对方：打开「联机」→ 填同一服务器地址 → 输入房间码 → 「加入房间」（可勾选观战）；
3. 各执一方轮流操作；命令经服务器按序中继，逐命令比对状态哈希，漂移自动快照重同步；
   断线自动重连（<5s 追平）。

## 工程命令

```bash
npm run typecheck  # tsc --noEmit（strict）
npm run lint       # eslint
npm test           # vitest（引擎规则矩阵 + 界面 + 联机 D 组验收）
npm run ci         # 以上三条
npm run build      # vite build → dist/（纯静态，可直接托管）
```

## 架构（§3.2 分层纪律）

- `src/core/` 纯引擎：状态模型、命令回合机、全部规则裁决、种子 RNG、状态哈希——无 DOM/网络；
- `src/ui/` 界面层：Canvas 渲染、纯逻辑控制器（自动化测试直接驱动）、寻路预览、存读档；
- `src/net/` 联机层：协议、传输抽象、NetClient（命令按服务器 seq 回显应用 + 逐命令哈希防漂移 + 快照重同步 + 断线重连）；
- `server/` 中继服务器：房间码建房/加入、握手校验数据表版本哈希、命令与哈希消息中继——**不做任何规则裁决**（唯一裁决点是 core）；
- `src/rules-data/` 官方数据（JSON，带 source 来源分级：official-vmod / provisional / research）。

规则实现唯一化：UI 规则助手、联机两端、未来的 AI 共用同一套 `core/rules` 合法性检查。
