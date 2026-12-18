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

## 人机对战与 AI（M4/FR-14）

主界面顶栏「模式」下拉：**双人热座 / 人机·AI 执德军 / 人机·AI 执苏军 / AI 演示（双方 AI）**，
「难度」下拉选 AI 难度（一/二/三）。AI 行动逐命令回放（70ms/命令，战斗结算 350ms），
可在任意时刻切回热座接管。人机模式与联机互斥（联机房间中 AI 不启用）。

难度阶梯（攻击比值门槛按 CRT 经济设定：野战 ≥4:1 净赚、城市 ≥3:1 换 VP）：

- **难度一** 贪心：位置打分选格，无前瞻；
- **难度二** L1 全评估：物质 + VP + 推进/驻防 + 风险的加权评估驱动；
- **难度三** L2 前瞻：结构化克隆逐候选推演一层 + 闪击宣言（5:1/6:1 单侧邻敌干净突破）+ 战略移动。

风格固定：德军闪击型 / 苏军固守型（G3）。攻击义务链：覆盖宣言 →（不战则）官方 15.4
免除标记 → 引擎终裁；所有候选先经 `core/rules` 同源预检（E 组 0 违规的根本保证）。

夜间批量自对弈（不进常规 CI）：

```bash
npm run selfplay                        # 12 组合 × 10 局
SNO_SELFPLAY_GAMES=100 npm run selfplay # 12 组合 × 100 局（E 组口径）
```

结果写入 `docs/ai-selfplay-report.md`（胜率 = 物质差改善 + 8×VP 差改善的复合分，
口径与已知局限见报告内说明）。验收测试在 `tests/ai.test.ts`（合法性 0 违规、
限时 ≤30s/回合、强度 smoke，随 `npm test` 运行）。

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
