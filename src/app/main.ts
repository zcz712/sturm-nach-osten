/**
 * 热座主入口（FR-13/FR-15/FR-16）：Canvas 地图 + 侧栏面板 + 战报/存读档/调试。
 *
 * 壳只做三件事：把命中格喂给控制器、把事件流画成战报、把状态画成面板；
 * 一切裁决走 core（命令生产者/事件消费者，§3.2 分层纪律）。
 */

import './style.css';
import { loadRulesDataForBrowser, dataVersionHash } from './data.js';
import { GameSession } from '../ui/session.js';
import { UIController } from '../ui/controller.js';
import { renderAll, fitCamera, pickHex, type Camera, type RenderSelection } from '../ui/render.js';
import { formatLog } from '../ui/log-format.js';
import { toSave, fromSave, serializeSave, parseSave, saveToSlot, loadFromSlot, type SaveDocument } from '../ui/persist.js';
import { findPath } from '../ui/pathfind.js';
import { NetClient, type NetStatus } from '../net/client.js';
import { AIAgent } from '../ai/agent.js';
import type { AIConfig } from '../ai/agent.js';

const data = loadRulesDataForBrowser();
const DATA_VERSION = dataVersionHash(data);

let session: GameSession | null = null;
let controller: UIController | null = null;
let net: NetClient | null = null;
let cam: Camera = { x: 0, y: 0, scale: 1 };
let hoverPath: string[] | null = null;
let renderedEventCount = 0;

const app = document.getElementById('app')!;
app.innerHTML = `
  <div class="topbar">
    <span class="title">突击东方</span>
    <select id="scenario"></select>
    <label>种子 <input id="seed" value="19410622" size="10" /></label>
    <label>模式
      <select id="mode">
        <option value="hotseat">双人热座</option>
        <option value="ai-axis">人机 · AI 执德军</option>
        <option value="ai-soviet">人机 · AI 执苏军</option>
        <option value="ai-demo">AI 演示（双方 AI）</option>
      </select>
    </label>
    <label>难度
      <select id="ai-diff">
        <option value="1">难度一</option>
        <option value="2">难度二</option>
        <option value="3">难度三</option>
      </select>
    </label>
    <button id="new">新对局</button>
    <button id="net">联机</button>
    <span class="spacer"></span>
    <button id="save-file">存档↓</button>
    <button id="load-file">读档↑</button>
    <input type="file" id="file" accept=".json" style="display:none" />
    <span class="databadge" id="databadge"></span>
    <button id="toggle-debug">调试</button>
  </div>
  <div class="mainrow">
    <div class="canvas-wrap">
      <canvas id="map"></canvas>
      <div class="canvas-hint">滚轮缩放 · 右键/中键拖拽平移 · 左键选子与移动 · Esc 取消</div>
    </div>
    <div class="sidebar">
      <div class="banner axis" id="banner">—</div>
      <div class="panel">
        <div class="row">
          <button id="end-phase" class="primary">结束阶段 ⇥</button>
          <button id="btn-strategic">战略移动</button>
          <button id="btn-disband">遣散</button>
        </div>
        <div class="row" id="combat-actions" style="margin-top:6px">
          <button id="btn-resolve">结算全部战斗 ⚔</button>
          <button id="btn-debug-exempt">调试：免除义务</button>
        </div>
      </div>
      <div class="panel" id="selection-panel"><h3>选中单位</h3><div class="kv"><span class="k">—</span><span class="v">未选中</span></div></div>
      <div class="panel" id="pool-panel"><h3>重建池</h3><div class="pool" id="pool"></div></div>
      <div class="panel" id="wizard-panel"><h3>战斗向导</h3><div id="wizard">战斗阶段点选己方堆叠开始</div></div>
      <div class="panel" id="oblig-panel"><h3>攻击义务</h3><div id="oblig" class="oblig ok">—</div></div>
      <div class="panel"><h3>规则助手</h3><div class="msgs" id="msgs"></div></div>
      <div class="panel" id="debug-panel" style="display:none">
        <h3>调试面板（暂定值角标）</h3>
        <div class="kv"><span class="k">状态哈希</span><span class="v" id="dbg-hash">—</span></div>
        <div class="kv"><span class="k">SP 轴/苏</span><span class="v" id="dbg-sp">—</span></div>
        <div class="kv"><span class="k">VP 轴/苏</span><span class="v" id="dbg-vp">—</span></div>
        <div class="kv"><span class="k">RNG 调用</span><span class="v" id="dbg-rng">—</span></div>
        <div class="prov" id="dbg-prov"></div>
      </div>
      <div class="panel">
        <h3>战报</h3>
        <div class="log" id="log"></div>
      </div>
      <div class="panel"><h3>本地存档槽</h3>
        <div class="row">
          <button data-slot="1" class="slot-save">存1</button>
          <button data-slot="2" class="slot-save">存2</button>
          <button data-slot="3" class="slot-save">存3</button>
          <button data-slot="1" class="slot-load">读1</button>
          <button data-slot="2" class="slot-load">读2</button>
          <button data-slot="3" class="slot-load">读3</button>
        </div>
      </div>
    </div>
  </div>
  <div class="overlay" id="net-overlay" style="display:none">
    <div class="card net-card">
      <h2>联机对战</h2>
      <div class="kv"><span class="k">服务器</span><span class="v"><input id="net-url" value="ws://localhost:8787" size="26" /></span></div>
      <div class="row">
        <label>执手 <select id="net-side"><option value="axis">德军</option><option value="soviet">苏军</option></select></label>
        <button id="net-create" class="primary">创建房间（用当前对局）</button>
      </div>
      <div class="row">
        <input id="net-code" placeholder="房间码" size="8" maxlength="4" style="text-transform:uppercase" />
        <label><input type="checkbox" id="net-spectate" /> 观战</label>
        <button id="net-join">加入房间</button>
      </div>
      <div class="net-status" id="net-status">未连接</div>
      <div class="kv"><span class="k">说明</span><span class="v">房主创建后把房间码告诉对方；对方在同一服务器上加入。断线自动重连追平。</span></div>
      <div class="row" style="margin-top:8px">
        <button id="net-leave">退出房间</button>
        <button id="net-close-panel">关闭</button>
      </div>
    </div>
  </div>
`;

const canvas = document.getElementById('map') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const scenarioSel = document.getElementById('scenario') as HTMLSelectElement;
const seedInput = document.getElementById('seed') as HTMLInputElement;
const banner = document.getElementById('banner')!;
const msgsEl = document.getElementById('msgs')!;
const logEl = document.getElementById('log')!;
const selectionPanel = document.getElementById('selection-panel')!;
const poolEl = document.getElementById('pool')!;
const wizardEl = document.getElementById('wizard')!;
const obligEl = document.getElementById('oblig')!;
const debugPanel = document.getElementById('debug-panel')!;
const combatActions = document.getElementById('combat-actions')!;
const btnStrategic = document.getElementById('btn-strategic') as HTMLButtonElement;
const btnDisband = document.getElementById('btn-disband') as HTMLButtonElement;
const btnResolve = document.getElementById('btn-resolve') as HTMLButtonElement;

document.getElementById('databadge')!.textContent = `数据版本 ${DATA_VERSION}`;

// 剧本下拉
for (const s of data.scenarios) {
  const opt = document.createElement('option');
  opt.value = s.id;
  opt.textContent = s.id;
  scenarioSel.appendChild(opt);
}

/** 错误边界：前端异常可见化（M2 无崩溃要求的兜底层） */
function showErrorOverlay(title: string, detail: string): void {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="card"><h2>${title}</h2>${escapeHtml(detail)}<div style="margin-top:10px"><button onclick="this.closest('.overlay').remove()">关闭</button></div></div>`;
  document.body.appendChild(ov);
}
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
window.addEventListener('error', (e) => showErrorOverlay('前端异常已捕获', e.message + '\n' + (e.error?.stack ?? '')));
window.addEventListener('unhandledrejection', (e) => showErrorOverlay('未处理的 Promise 异常', String(e.reason)));

/* ------------------------------ AI（M4/FR-14） ------------------------------ */

const modeSel = document.getElementById('mode') as HTMLSelectElement;
const aiDiffSel = document.getElementById('ai-diff') as HTMLSelectElement;
let aiTimer: number | null = null;

/** 当前模式下的 AI 执手配置；hotseat = 无 AI */
function aiConfigs(): { axis?: AIConfig; soviet?: AIConfig } {
  const d = Number(aiDiffSel.value) as 1 | 2 | 3;
  const mode = modeSel.value;
  if (mode === 'hotseat') return {};
  if (mode === 'ai-axis') return { axis: { side: 'axis', difficulty: d } };
  if (mode === 'ai-soviet') return { soviet: { side: 'soviet', difficulty: d } };
  return { axis: { side: 'axis', difficulty: d }, soviet: { side: 'soviet', difficulty: d } };
}

/** AI 行动泵：AI 执手轮到行动时逐命令执行（70ms/命令，战斗结算 350ms 便于观看）。
 *  全部命令经 session.apply 由引擎终裁——与 UI/联机同一命令通道（§3.2）。 */
function pumpAi(): void {
  if (aiTimer !== null) return; // 已在泵中
  if (!session || net?.roomCode) return; // 联机模式禁 AI（互斥）
  const cfgs = aiConfigs();
  const cfg = session.state.activeSide === 'axis' ? cfgs.axis : cfgs.soviet;
  if (!cfg) return;
  const agent = new AIAgent(session, cfg, 25_000);
  const step = (): void => {
    if (!session) return;
    if (session.state.activeSide !== cfg.side) {
      aiTimer = null;
      refresh(); // 行动权移交 → 触发下一侧（AI 演示模式）或交还玩家
      return;
    }
    const cmd = agent.nextCommand();
    if (!cmd) {
      aiTimer = null;
      refresh();
      return;
    }
    const { illegal } = session.apply(cmd);
    if (illegal) pushMessages([{ kind: 'error', text: `AI 非法命令被引擎拒绝：${cmd.type}` }]);
    refresh();
    aiTimer = window.setTimeout(step, cmd.type === 'RESOLVE_COMBAT' ? 350 : 70);
  };
  aiTimer = window.setTimeout(step, 120);
}

modeSel.onchange = () => {
  if (aiTimer !== null) {
    window.clearTimeout(aiTimer);
    aiTimer = null;
  }
  pumpAi();
};
aiDiffSel.onchange = () => {
  pushMessages([{ kind: 'info', text: `AI 难度已设为难度${aiDiffSel.value}（下次 AI 行动生效）` }]);
};

/* ------------------------------ 联机（M3/FR-12） ------------------------------ */

const netOverlay = document.getElementById('net-overlay')!;
const netUrlInput = document.getElementById('net-url') as HTMLInputElement;
const netSideSel = document.getElementById('net-side') as HTMLSelectElement;
const netCodeInput = document.getElementById('net-code') as HTMLInputElement;
const netSpectateCb = document.getElementById('net-spectate') as HTMLInputElement;
const netStatusEl = document.getElementById('net-status')!;

const STATUS_LABELS: Record<NetStatus, string> = {
  idle: '未连接',
  connecting: '连接中…',
  'waiting-peer': '等待对方加入',
  connected: '已连接',
  reconnecting: '重连中…',
  desync: '状态分叉 → 重同步',
  error: '错误',
  closed: '已断开',
};

function refreshNetPanel(): void {
  netStatusEl.textContent = net ? `${STATUS_LABELS[net.status]} · ${net.statusDetail}` : '未连接';
  document.getElementById('net')!.textContent = net?.roomCode ? `联机 ${net.roomCode}` : '联机';
}

function normalizeUrl(u: string): string {
  const v = u.trim();
  return v.startsWith('ws://') || v.startsWith('wss://') ? v : `ws://${v}`;
}

function ensureNet(): NetClient {
  if (!net) {
    net = new NetClient(data, {
      dataVersion: DATA_VERSION,
      serverUrl: normalizeUrl(netUrlInput.value),
      onStatus: () => {
        refreshNetPanel();
        updatePanels();
      },
      onRefresh: () => refresh(),
      onMessage: (m) => pushMessages([m]),
      onRebuilt: () => {
        // 加入/重连追平/快照重同步：会话被替换 → 重绑壳层与战报
        if (net?.session && net?.controller) {
          if (aiTimer !== null) {
            window.clearTimeout(aiTimer);
            aiTimer = null;
          }
          session = net.session;
          controller = net.controller;
          renderedEventCount = 0;
          logEl.innerHTML = '';
          hoverPath = null;
        }
      },
    });
  }
  net.serverUrl = normalizeUrl(netUrlInput.value);
  return net;
}

document.getElementById('net')!.onclick = () => {
  refreshNetPanel();
  netOverlay.style.display = netOverlay.style.display === 'none' ? 'flex' : 'none';
};
document.getElementById('net-close-panel')!.onclick = () => {
  netOverlay.style.display = 'none';
};
document.getElementById('net-create')!.onclick = () => {
  if (!session || !controller) newGame();
  if (!session || !controller) return;
  if (session.commands.length > 0) {
    pushMessages([{ kind: 'warn', text: '当前对局已有操作记录，对方加入将缺失历史命令——请先开新对局再创建房间' }]);
    return;
  }
  const n = ensureNet();
  void n.host(session, controller, netSideSel.value as 'axis' | 'soviet').catch(() => {
    pushMessages([{ kind: 'error', text: `建房失败：${n.lastError ?? '无法连接服务器'}` }]);
  });
  refreshNetPanel();
};
document.getElementById('net-join')!.onclick = () => {
  const code = netCodeInput.value.trim().toUpperCase();
  if (!code) {
    pushMessages([{ kind: 'warn', text: '请输入房间码' }]);
    return;
  }
  const n = ensureNet();
  void n.join(code, netSpectateCb.checked).catch(() => {
    pushMessages([{ kind: 'error', text: `加入失败：${n.lastError ?? '无法连接服务器'}` }]);
  });
  refreshNetPanel();
};
document.getElementById('net-leave')!.onclick = () => {
  if (net) {
    net.leave();
    net = null;
  }
  refreshNetPanel();
  updatePanels();
  render();
  pushMessages([{ kind: 'info', text: '已退出房间，回到本地热座（当前局面保留）' }]);
};

/** 操作权限门：联机非己方轮（含观战）+ 人机模式 AI 执手轮，拒绝手动操作入口 */
function netGate(): { kind: string; text: string }[] | null {
  if (net && net.role && !net.isMyTurn()) {
    return [{ kind: 'warn', text: net.role === 'spectator' ? '观战模式只读' : '联机：等待对方行动…' }];
  }
  if (!session || net?.roomCode) return null; // 联机模式无 AI
  const cfgs = aiConfigs();
  if (Object.keys(cfgs).length === 0) return null;
  const side = session.state.activeSide;
  if ((side === 'axis' && cfgs.axis) || (side === 'soviet' && cfgs.soviet)) {
    return [{ kind: 'warn', text: `人机模式：${side === 'axis' ? '德军' : '苏军'}由 AI 执手（难度${aiDiffSel.value}），等待 AI 行动…` }];
  }
  return null;
}

function logUnitName(id: string): string {
  const u = session?.state.units[id];
  return u ? u.name : id;
}

function pushMessages(list: { kind: string; text: string }[]): void {
  for (const m of list) {
    const div = document.createElement('div');
    div.className = `msg ${m.kind}`;
    div.textContent = m.text;
    msgsEl.prepend(div);
  }
  while (msgsEl.children.length > 6) msgsEl.removeChild(msgsEl.lastChild!);
}

function appendLog(): void {
  if (!session) return;
  const events = session.events.slice(renderedEventCount);
  const lines = formatLog(events, logUnitName);
  for (const line of lines) {
    const div = document.createElement('div');
    div.className = 'l';
    div.textContent = line;
    logEl.appendChild(div);
  }
  renderedEventCount = session.events.length;
  logEl.scrollTop = logEl.scrollHeight;
}

function updatePanels(): void {
  if (!session || !controller) return;
  const st = session.state;
  banner.className = `banner ${st.activeSide}`;
  const netLine =
    net?.roomCode && net.role
      ? `<div class="phase">${net.role === 'spectator' ? '观战中' : net.mySide === 'axis' ? '你执德军' : '你执苏军'} · 房间 ${net.roomCode} · ${STATUS_LABELS[net.status]}</div>`
      : '';
  banner.innerHTML = `${controller.phaseLabel()}<div class="phase">天气：${weatherName(st.weather)} · SP 轴 ${st.sp.axis}/苏 ${st.sp.soviet} · VP 轴 ${st.vp.axis}/苏 ${st.vp.soviet}</div>${netLine}`;
  btnStrategic.disabled = st.phase !== 'movement';
  btnDisband.disabled = st.phase !== 'supply' && st.phase !== 'movement';
  btnResolve.disabled = st.phase !== 'combat';
  btnDebugExempt.disabled = !!net?.roomCode; // 联机禁用本地调试作弊（会破坏对局公平）
  combatActions.style.display = st.phase === 'combat' ? 'flex' : 'flex';

  // 选中单位
  const sel = controller.selection();
  if (sel) {
    const mp = mpBadge(sel);
    const markers = sel.markers.length > 0 ? sel.markers.map(markerName).join('、') : '无';
    selectionPanel.innerHTML = `<h3>选中单位</h3>
      <div class="kv"><span class="k">单位</span><span class="v">${escapeHtml(sel.name)}</span></div>
      <div class="kv"><span class="k">战力/类别</span><span class="v">${sel.combat ?? '·'} / ${clsName(sel.cls)}${sel.largeScale ? '（大规模）' : ''}${sel.armor ? '（装甲）' : ''}</span></div>
      <div class="kv"><span class="k">位置</span><span class="v">${sel.hex ?? '不在图上'}</span></div>
      <div class="kv"><span class="k">移动力</span><span class="v">${mp}</span></div>
      <div class="kv"><span class="k">标记</span><span class="v">${escapeHtml(markers)}</span></div>`;
  } else {
    selectionPanel.innerHTML = `<h3>选中单位</h3><div class="kv"><span class="v">未选中（点击地图选子）</span></div>`;
  }

  // 重建池
  poolEl.innerHTML = '';
  if (st.phase === 'supply') {
    for (const u of controller.rebuildPool().slice(0, 40)) {
      const b = document.createElement('button');
      b.textContent = `${u.name} (${u.combat})`;
      if (controller.rebuildUnitId === u.id) b.className = 'pending';
      b.onclick = () => {
        if (!controller) return;
        pushMessages(controller.selectRebuild(u.id));
        updatePanels();
        render();
      };
      poolEl.appendChild(b);
    }
    if (poolEl.children.length === 0) poolEl.textContent = '（空）';
  } else {
    poolEl.textContent = '（补员阶段可用）';
  }

  // 战斗向导
  wizardEl.innerHTML = '';
  if (st.phase === 'combat') {
    if (controller.attackerHex) {
      wizardEl.innerHTML = `<div class="kv"><span class="k">攻方格</span><span class="v">${controller.attackerHex}（点击相邻敌格宣言/试算）</span></div>`;
      if (controller.wizardDefHex) {
        const p = controller.combatPreview(controller.attackerHex, controller.wizardDefHex);
        if (p) wizardEl.innerHTML += wizardHtml(p);
      }
    } else {
      wizardEl.innerHTML = `<div class="kv"><span class="v">点选己方进攻堆叠（须与敌军相邻）</span></div>`;
    }
  } else {
    wizardEl.innerHTML = `<div class="kv"><span class="v">战斗阶段可用</span></div>`;
  }

  // 义务
  if (st.phase === 'combat') {
    const un = controller.obligationSummary();
    obligEl.className = `oblig ${un.length === 0 ? 'ok' : ''}`;
    obligEl.textContent =
      un.length === 0
        ? '✓ 义务已履行（可结束阶段）'
        : `⚠ ${un.length} 个单位未履行：${un.slice(0, 3).map((x) => `${x.unitName}→${x.uncovered.join('/')}`).join('；')}`;
  } else {
    obligEl.className = 'oblig ok';
    obligEl.textContent = '—';
  }

  // 调试面板
  if (debugPanel.style.display !== 'none') {
    document.getElementById('dbg-hash')!.textContent = session.hash();
    document.getElementById('dbg-sp')!.textContent = `${st.sp.axis} / ${st.sp.soviet}`;
    document.getElementById('dbg-vp')!.textContent = `${st.vp.axis} / ${st.vp.soviet}`;
    document.getElementById('dbg-rng')!.textContent = String(st.rng.calls);
    document.getElementById('dbg-prov')!.innerHTML = PROVISIONAL_NOTES;
  }

  // 战略移动按钮文字
  btnStrategic.textContent = sel?.markers.includes('strategic-declared') ? '取消战略移动' : '战略移动';
}

function weatherName(w: 'clear' | 'rain' | 'snow'): string {
  return w === 'clear' ? '晴朗' : w === 'rain' ? '降雨' : '降雪';
}
function clsName(cls: string): string {
  const map: Record<string, string> = {
    army: '集团军', front: '方面军', corps: '军', cluster: '集群',
    garrison: '卫戍', leader: '将领', guerrilla: '游击队', rocket: '火箭炮', marker: '标记',
  };
  return map[cls] ?? cls;
}
function markerName(m: string): string {
  const map: Record<string, string> = {
    scattered: '分散', blitzed: '被闪击', 'out-of-supply': '断补',
    'attack-exempt': '免除义务', fortified: '阵地', 'strategic-declared': '战略宣言',
  };
  return map[m] ?? m;
}
function mpBadge(u: { move: number | null; markers: string[] }): string {
  const strategic = u.markers.includes('strategic-declared');
  return u.move === null
    ? `4（印面未转录，占位⚠）${strategic ? ' +2⚠ = 6' : ''}`
    : `${u.move}${strategic ? ' +2⚠' : ''}`;
}

const PROVISIONAL_NOTES = `
<div>⚠ 单位印面移动力未转录：图上按占位值 4（research 档）</div>
<div>⚠ 战略移动 +2：调研口径，数值待规则书原文</div>
<div>⚠ 补给源/补给线距离未转录：当前全员视为有补给（机制已隔离）</div>
<div>⚠ DR/DRi 城市豁免细则：转录口径 provisional</div>
`;

function wizardHtml(p: NonNullable<ReturnType<UIController['combatPreview']>>): string {
  const rows = p.results.map((r) => `<td>${'⚀⚁⚂⚃⚄⚅'[r.die - 1]} ${r.result}</td>`).join('');
  return `
    <table class="preview-table">
      <tr><th>比值</th><td>${p.attack} : ${p.defense}</td></tr>
      <tr><th>表/列</th><td>表${p.table} · ${p.column}${p.zhukov ? '（朱可夫修正⚠）' : ''}</td></tr>
      <tr><th>CRT 预览</th><td><table class="preview-table"><tr>${rows}</tr></table></td></tr>
      ${p.drExemptHint ? `<tr><th>豁免</th><td class="prov">${p.drExemptHint}</td></tr>` : ''}
    </table>`;
}

/* ------------------------------ 渲染与交互 ------------------------------ */

function render(): void {
  if (!session || !controller) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const selModel: RenderSelection = {
    unitId: controller.selectedUnitId,
    attackerHex: controller.attackerHex,
    wizardDefHex: controller.wizardDefHex,
    path: hoverPath,
    reachable: controller.reachable(),
    pendingCombats: session.state.pendingCombats.map((c) => ({ attackerHex: c.attackerHex, defenderHex: c.defenderHex })),
  };
  renderAll(ctx, data.map, session.state, cam, selModel, true);
}

function refresh(messages?: { kind: string; text: string }[]): void {
  if (messages && messages.length > 0) pushMessages(messages);
  appendLog();
  updatePanels();
  render();
  pumpAi(); // AI 轮次自动接管（泵内去重：已在泵中则忽略）
}

function newGame(): void {
  if (net?.roomCode) {
    pushMessages([{ kind: 'warn', text: '联机中：请先退出房间再开新对局' }]);
    return;
  }
  const scenarioId = scenarioSel.value;
  const seed = Number(seedInput.value) || 19410622;
  session = new GameSession(data, scenarioId, { seed });
  controller = new UIController(session);
  renderedEventCount = 0;
  logEl.innerHTML = '';
  msgsEl.innerHTML = '';
  hoverPath = null;
  const rect = canvas.getBoundingClientRect();
  cam = fitCamera(rect.width, rect.height);
  refresh();
  pushMessages([{ kind: 'info', text: `新对局：${scenarioId} · 种子 ${seed} · 数据版本 ${DATA_VERSION}` }]);
}

/* 画布交互 */
let dragging = false;
let dragButton = 0;
let dragStart = { x: 0, y: 0 };
let moved = false;

canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => {
  dragging = true;
  dragButton = e.button;
  moved = false;
  dragStart = { x: e.clientX, y: e.clientY };
});
canvas.addEventListener('mousemove', (e) => {
  if (dragging && (dragButton === 1 || dragButton === 2)) {
    cam.x -= e.movementX / cam.scale;
    cam.y -= e.movementY / cam.scale;
    moved = true;
    render();
    return;
  }
  if (dragging && e.buttons > 0) {
    if (Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 4) moved = true;
  }
  if (!moved && controller?.selection() && session && controller.selection()!.side === session.state.activeSide && session.state.phase === 'movement') {
    // 悬停路径预览
    const rect = canvas.getBoundingClientRect();
    const hex = pickHex(cam, e.clientX - rect.left, e.clientY - rect.top, data.map);
    const sel = controller.selection()!;
    if (hex && sel.hex && hex !== sel.hex) {
      const p = findPathSafe(sel.id, hex);
      hoverPath = p ? p.path : null;
    } else {
      hoverPath = null;
    }
    render();
  }
});
window.addEventListener('mouseup', (e) => {
  if (!dragging) return;
  dragging = false;
  if (!moved && e.button === 0 && controller && session) {
    const gate = netGate();
    if (gate) {
      pushMessages(gate);
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const hex = pickHex(cam, e.clientX - rect.left, e.clientY - rect.top, data.map);
    if (hex) {
      hoverPath = null;
      refresh(controller.clickHex(hex));
    }
  }
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const before = { x: mx / cam.scale + cam.x, y: my / cam.scale + cam.y };
  cam.scale = Math.min(4, Math.max(0.22, cam.scale * (e.deltaY < 0 ? 1.12 : 0.89)));
  cam.x = before.x - mx / cam.scale;
  cam.y = before.y - my / cam.scale;
  render();
}, { passive: false });
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && controller) {
    controller.selectedUnitId = null;
    controller.attackerHex = null;
    controller.wizardDefHex = null;
    hoverPath = null;
    refresh();
  }
  if (e.key === 'Enter' && controller) {
    const gate = netGate();
    if (gate) pushMessages(gate);
    else refresh(controller.endPhase());
  }
});
window.addEventListener('resize', () => render());

function findPathSafe(unitId: string, dest: string): { path: string[]; cost: number } | null {
  if (!controller) return null;
  const u = controller.state.units[unitId];
  if (!u || !u.hex) return null;
  return findPath(controller.state, data, u, dest, u.markers.includes('strategic-declared'));
}

/* 侧栏按钮 */
const btnDebugExempt = document.getElementById('btn-debug-exempt') as HTMLButtonElement;
document.getElementById('new')!.onclick = newGame;
document.getElementById('end-phase')!.onclick = () => {
  if (!controller) return;
  const gate = netGate();
  if (gate) pushMessages(gate);
  else refresh(controller.endPhase());
};
btnStrategic.onclick = () => {
  if (!controller) return;
  const gate = netGate();
  if (gate) pushMessages(gate);
  else refresh(controller.toggleStrategic());
};
btnDisband.onclick = () => {
  if (!controller) return;
  const gate = netGate();
  if (gate) pushMessages(gate);
  else refresh(controller.disbandSelected());
};
btnResolve.onclick = () => {
  if (!controller) return;
  const gate = netGate();
  if (gate) pushMessages(gate);
  else refresh(controller.resolveAll());
};
btnDebugExempt.onclick = () => {
  if (controller) refresh(controller.debugExemptAll());
};
document.getElementById('toggle-debug')!.onclick = () => {
  debugPanel.style.display = debugPanel.style.display === 'none' ? 'block' : 'none';
  updatePanels();
  render();
};

/* 存读档 */
document.getElementById('save-file')!.onclick = () => {
  if (!session) return;
  const doc = toSave(session, DATA_VERSION);
  const blob = new Blob([serializeSave(doc)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sno-${doc.scenario}-t${session.state.turn}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};
document.getElementById('load-file')!.onclick = () => {
  (document.getElementById('file') as HTMLInputElement).click();
};
document.getElementById('file')!.addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  void f.text().then((text) => {
    try {
      loadSaveDoc(parseSave(text));
    } catch (err) {
      showErrorOverlay('读档失败', String(err));
    }
    input.value = '';
  });
});
for (const b of Array.from(document.querySelectorAll('.slot-save'))) {
  b.addEventListener('click', () => {
    if (!session) return;
    const doc = toSave(session, DATA_VERSION);
    saveToSlot(doc, Number(b.getAttribute('data-slot')));
    pushMessages([{ kind: 'info', text: `已存入槽位 ${b.getAttribute('data-slot')}（回合 ${session.state.turn}）` }]);
  });
}
for (const b of Array.from(document.querySelectorAll('.slot-load'))) {
  b.addEventListener('click', () => {
    const slot = Number(b.getAttribute('data-slot'));
    const doc = loadFromSlot(slot);
    if (!doc) {
      pushMessages([{ kind: 'warn', text: `槽位 ${slot} 为空` }]);
      return;
    }
    try {
      loadSaveDoc(doc);
    } catch (err) {
      showErrorOverlay('读档失败', String(err));
    }
  });
}

function loadSaveDoc(doc: SaveDocument): void {
  if (net?.roomCode) {
    pushMessages([{ kind: 'warn', text: '联机中：不支持本地读档替换会话（会破坏同步）' }]);
    return;
  }
  if (doc.dataVersion !== DATA_VERSION) {
    pushMessages([{ kind: 'warn', text: `存档数据版本 ${doc.dataVersion} ≠ 当前 ${DATA_VERSION}（尝试重放）` }]);
  }
  session = fromSave(data, doc);
  controller = new UIController(session);
  renderedEventCount = 0;
  logEl.innerHTML = '';
  hoverPath = null;
  const rect = canvas.getBoundingClientRect();
  cam = fitCamera(rect.width, rect.height);
  refresh();
  pushMessages([{ kind: 'info', text: `读档完成：${doc.scenario} · 回合 ${session.state.turn} · 哈希校验一致` }]);
}

newGame();
