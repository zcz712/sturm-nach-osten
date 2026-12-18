/**
 * Canvas 渲染层（自绘矢量风，§08 D5）：六角地图 + 算子堆叠 + 状态标。
 *
 * 只做绘制：一切数据来自 RulesData/GameState 快照；不持有状态、不产命令。
 * 世界坐标 = core/hex.ts 网格公式（印刷格号为权威身份，网格公式仅渲染）。
 */

import { MAP_COLS, MAP_ROWS, S, HH, VERTICES, hexCenter } from '../core/hex.js';
import type { MapDocument } from '../core/rules-data.js';
import type { GameState, UnitInstance } from '../core/state.js';

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

/** 世界→屏幕 */
export function worldToScreen(cam: Camera, x: number, y: number): { x: number; y: number } {
  return { x: (x - cam.x) * cam.scale, y: (y - cam.y) * cam.scale };
}

/** 屏幕→世界 */
export function screenToWorld(cam: Camera, x: number, y: number): { x: number; y: number } {
  return { x: x / cam.scale + cam.x, y: y / cam.scale + cam.y };
}

/** 地图世界包围盒（40×31 全图） */
export function mapBounds(): { minX: number; minY: number; maxX: number; maxY: number } {
  const tl = hexCenter(`0101`)!;
  const br = hexCenter(`${MAP_COLS.max}${String(MAP_ROWS.max).padStart(2, '0')}`)!;
  return { minX: tl.x - S, minY: tl.y - HH, maxX: br.x + S, maxY: br.y + HH };
}

/** 视口自适应：整图入画 */
export function fitCamera(width: number, height: number): Camera {
  const b = mapBounds();
  const scale = Math.min(width / (b.maxX - b.minX), height / (b.maxY - b.minY)) * 0.98;
  return { x: (b.minX + b.maxX) / 2 - width / (2 * scale), y: (b.minY + b.maxY) / 2 - height / (2 * scale), scale };
}

const TERRAIN_FILL: Record<string, string> = {
  clear: '#e8e4d4',
  water: '#9db9d4',
  swamp: '#cfd3ae',
  mountain: '#c8b8a8',
};

const TERRAIN_STROKE: Record<string, string> = {
  clear: '#d5cfba',
  water: '#8aa9c6',
  swamp: '#bcc29a',
  mountain: '#b3a08e',
};

const AXIS_COLOR = '#4a5568';
const SOVIET_COLOR = '#b03a2e';

export function sideColor(side: 'axis' | 'soviet'): string {
  return side === 'axis' ? AXIS_COLOR : SOVIET_COLOR;
}

const MARKER_BADGES: Record<string, { ch: string; color: string }> = {
  scattered: { ch: '散', color: '#8a6d3b' },
  blitzed: { ch: '闪', color: '#c05621' },
  'out-of-supply': { ch: '断', color: '#9b2c2c' },
  'attack-exempt': { ch: '免', color: '#276749' },
  fortified: { ch: '阵', color: '#553c9a' },
  'strategic-declared': { ch: '略', color: '#2b6cb0' },
};

/** 六角格路径 */
function hexPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, shrink = 1): void {
  ctx.beginPath();
  const keys = ['NE', 'E', 'SE', 'SW', 'W', 'NW'] as const;
  keys.forEach((k, i) => {
    const v = VERTICES[k];
    const x = cx + v.x * shrink;
    const y = cy + v.y * shrink;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
}

/** 绘制底图（地形/河/湖/城市/工厂/格号） */
export function drawMap(ctx: CanvasRenderingContext2D, data: MapDocument, cam: Camera, showLabels: boolean): void {
  ctx.save();
  ctx.fillStyle = '#d9d4c3';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.translate(0, 0);
  ctx.setTransform(cam.scale, 0, 0, cam.scale, -cam.x * cam.scale, -cam.y * cam.scale);
  ctx.lineJoin = 'round';

  const minCol = MAP_COLS.min;
  const maxCol = MAP_COLS.max;
  const minRow = MAP_ROWS.min;
  const maxRow = MAP_ROWS.max;
  ctx.lineWidth = 1.2;
  for (let col = minCol; col <= maxCol; col++) {
    for (let row = minRow; row <= maxRow; row++) {
      const hex = `${String(col).padStart(2, '0')}${String(row).padStart(2, '0')}`;
      const h = data.hexes[hex];
      if (!h) continue;
      const c = hexCenter(hex)!;
      const fill = TERRAIN_FILL[h.terrain] ?? '#e8e4d4';
      hexPath(ctx, c.x, c.y, 0.96);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = TERRAIN_STROKE[h.terrain] ?? '#ccc';
      ctx.stroke();
      // 山形符号
      if (h.terrain === 'mountain' && cam.scale > 0.35) {
        ctx.strokeStyle = '#7d6656';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(c.x - 22, c.y + 8);
        ctx.lineTo(c.x - 6, c.y - 14);
        ctx.lineTo(c.x + 10, c.y + 8);
        ctx.moveTo(c.x + 2, c.y + 8);
        ctx.lineTo(c.x + 14, c.y - 8);
        ctx.lineTo(c.x + 24, c.y + 8);
        ctx.stroke();
        ctx.lineWidth = 1.2;
      }
      // 沼泽纹
      if (h.terrain === 'swamp' && cam.scale > 0.5) {
        ctx.strokeStyle = '#a3ab74';
        ctx.beginPath();
        ctx.moveTo(c.x - 16, c.y + 4);
        ctx.quadraticCurveTo(c.x - 6, c.y - 6, c.x + 4, c.y + 2);
        ctx.quadraticCurveTo(c.x + 12, c.y + 6, c.x + 20, c.y - 2);
        ctx.stroke();
      }
    }
  }
  // 河流（蓝线压格边）
  ctx.strokeStyle = '#2f74b5';
  ctx.lineWidth = 4;
  for (const e of data.riverEdges) {
    const a = hexCenter(e[0]);
    const b = hexCenter(e[1]);
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  // 湖岸（细线）
  ctx.strokeStyle = '#4a90c2';
  ctx.lineWidth = 2;
  for (const e of data.lakeEdges) {
    const a = hexCenter(e[0]);
    const b = hexCenter(e[1]);
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  // 城市
  ctx.lineWidth = 1.5;
  for (const [hex, h] of Object.entries(data.hexes)) {
    const city = h.city;
    if (!city) continue;
    const c = hexCenter(hex)!;
    const isVp = city.tier === 'vp';
    const isMetro = city.tier === 'metro';
    const r = isVp ? 11 : isMetro ? 10 : city.tier === 'city' ? 7 : 4.5;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fillStyle = isVp ? '#f6e05e' : isMetro ? '#fbd38d' : city.tier === 'city' ? '#e2d7b8' : '#d8d2c4';
    ctx.fill();
    ctx.strokeStyle = '#5a5142';
    ctx.stroke();
    if (isVp) {
      // VP 城双圈
      ctx.beginPath();
      ctx.arc(c.x, c.y, r - 3.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (city.factory) {
      // 工厂齿轮方块
      ctx.fillStyle = '#2d3748';
      ctx.fillRect(c.x - 26, c.y - 6, 12, 12);
      ctx.fillStyle = '#f6e05e';
      ctx.fillRect(c.x - 23, c.y - 3, 6, 6);
    }
    if (showLabels && cam.scale > 0.42) {
      ctx.font = isVp || isMetro ? 'bold 13px "Microsoft YaHei"' : '11px "Microsoft YaHei"';
      ctx.fillStyle = '#2d2a24';
      ctx.textAlign = 'center';
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 3;
      ctx.strokeText(city.name, c.x, c.y + r + 13);
      ctx.fillText(city.name, c.x, c.y + r + 13);
    }
  }
  // 格号（大比例时）
  if (cam.scale > 0.85) {
    ctx.font = '9px Consolas, monospace';
    ctx.fillStyle = 'rgba(90,81,66,0.6)';
    ctx.textAlign = 'left';
    for (let col = minCol; col <= maxCol; col++) {
      for (let row = minRow; row <= maxRow; row++) {
        const hex = `${String(col).padStart(2, '0')}${String(row).padStart(2, '0')}`;
        if (!data.hexes[hex]) continue;
        const c = hexCenter(hex)!;
        ctx.fillText(hex, c.x - S / 2 + 2, c.y - HH + 11);
      }
    }
  }
  ctx.restore();
}

export interface RenderSelection {
  unitId: string | null;
  /** 选中的攻方格（战斗阶段） */
  attackerHex: string | null;
  /** 试算守格（战斗向导） */
  wizardDefHex: string | null;
  /** 移动路径预览 */
  path: string[] | null;
  /** 可达格集合（弱提示） */
  reachable: Set<string> | null;
  /** 免除义务格集合（调试） */
  pendingCombats: { attackerHex: string; defenderHex: string }[];
}

/** 单格堆叠绘制 */
function drawStack(ctx: CanvasRenderingContext2D, units: UnitInstance[], cx: number, cy: number, selectedId: string | null, scale: number): void {
  const shown = units.slice(0, 3);
  const w = 66;
  const h = 42;
  shown.forEach((u, i) => {
    const y = cy + 6 + i * 10;
    const x = cx - w / 2;
    const sel = u.id === selectedId;
    // 阴影
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    roundRect(ctx, x + 2, y + 3, w, h, 5);
    ctx.fill();
    // 底色
    roundRect(ctx, x, y, w, h, 5);
    ctx.fillStyle = '#f7f4ec';
    ctx.fill();
    ctx.lineWidth = sel ? 3 : 1.5;
    ctx.strokeStyle = sel ? '#d69e2e' : '#2d2a24';
    ctx.stroke();
    // 阵营色带（左侧）
    ctx.fillStyle = sideColor(u.side);
    ctx.fillRect(x, y, 10, h);
    // 战力
    ctx.font = 'bold 20px "Microsoft YaHei"';
    ctx.fillStyle = '#1d2430';
    ctx.textAlign = 'center';
    ctx.fillText(String(u.combat ?? '·'), x + 24, y + h / 2 + 7);
    // 名字缩写
    ctx.font = `${scale > 0.8 ? 11 : 10}px "Microsoft YaHei"`;
    ctx.textAlign = 'left';
    const short = shortName(u.name);
    ctx.fillText(short, x + 36, y + 15);
    // 类别符号（军=✚ 军团=■ 集群=◆ 将领=★ 标记=无）
    ctx.font = '10px "Microsoft YaHei"';
    ctx.fillStyle = '#56657a';
    ctx.fillText(classGlyph(u), x + 36, y + h - 6);
    // 状态标记徽章
    const badges = u.markers.map((m) => MARKER_BADGES[m]).filter((b): b is { ch: string; color: string } => !!b);
    badges.slice(0, 3).forEach((b, bi) => {
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(x + w - 8 - bi * 13, y + 8, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 8px "Microsoft YaHei"';
      ctx.textAlign = 'center';
      ctx.fillText(b.ch, x + w - 8 - bi * 13, y + 11);
    });
    // 大规模/装甲角标
    if (u.largeScale) {
      ctx.strokeStyle = '#1d2430';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + w - 1, y + 1);
      ctx.lineTo(x + w - 1, y + 10);
      ctx.lineTo(x + w - 10, y + 1);
      ctx.stroke();
    }
  });
  // 堆叠数
  if (units.length > 3) {
    ctx.fillStyle = '#1d2430';
    ctx.beginPath();
    ctx.arc(cx + w / 2 - 4, cy - 2, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px "Microsoft YaHei"';
    ctx.textAlign = 'center';
    ctx.fillText(String(units.length), cx + w / 2 - 4, cy + 2);
  }
}

function classGlyph(u: UnitInstance): string {
  if (u.cls === 'army') return '军';
  if (u.cls === 'front') return '方军';
  if (u.cls === 'corps') return '军';
  if (u.cls === 'cluster') return '群';
  if (u.cls === 'leader') return '★';
  if (u.cls === 'garrison') return 'G';
  if (u.marker) return '标';
  return '';
}

function shortName(name: string): string {
  return name
    .replace(/^(德国|苏联|罗马尼亚|匈牙利|意大利|轴心国)/, '')
    .replace(/(集团军|方面军|坦克集团军|机械化军|坦克军|步兵军|步兵集团军|骑兵军|机械集群|坦克集群|骑兵集群)/, (m) => m.slice(0, 2))
    .slice(0, 6);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 绘制算子层 */
export function drawUnits(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  data: MapDocument,
  cam: Camera,
  sel: RenderSelection,
): void {
  ctx.save();
  ctx.setTransform(cam.scale, 0, 0, cam.scale, -cam.x * cam.scale, -cam.y * cam.scale);
  // 按格聚合（将领/标记也画，压在作战单位下）
  const byHex = new Map<string, UnitInstance[]>();
  for (const u of Object.values(state.units)) {
    if (!u.alive || !u.hex) continue;
    if (!byHex.has(u.hex)) byHex.set(u.hex, []);
    byHex.get(u.hex)!.push(u);
  }
  for (const [hex, list] of byHex) {
    const c = hexCenter(hex);
    if (!c) continue;
    // 排序：标记在底、将领居中、作战单位在上
    const sorted = [...list].sort((a, b) => Number(a.marker) - Number(b.marker) || Number(a.cls === 'leader') - Number(b.cls === 'leader'));
    drawStack(ctx, sorted, c.x, c.y - 20, sel.unitId, cam.scale);
  }
  // 待结算战斗连线
  ctx.strokeStyle = '#c05621';
  ctx.lineWidth = 3;
  for (const pc of sel.pendingCombats) {
    const a = hexCenter(pc.attackerHex);
    const b = hexCenter(pc.defenderHex);
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  // 向导守格高亮
  if (sel.wizardDefHex) highlightHex(ctx, sel.wizardDefHex, '#c05621');
  // 攻方格高亮
  if (sel.attackerHex) highlightHex(ctx, sel.attackerHex, '#d69e2e');
  // 可达格弱提示
  if (sel.reachable) {
    ctx.fillStyle = 'rgba(43,108,176,0.18)';
    for (const hex of sel.reachable) {
      const c = hexCenter(hex);
      if (!c) continue;
      hexPath(ctx, c.x, c.y, 0.9);
      ctx.fill();
    }
  }
  // 路径预览
  if (sel.path && sel.path.length > 1) {
    ctx.strokeStyle = '#2b6cb0';
    ctx.lineWidth = 4;
    ctx.beginPath();
    sel.path.forEach((hex, i) => {
      const c = hexCenter(hex);
      if (!c) return;
      if (i === 0) ctx.moveTo(c.x, c.y);
      else ctx.lineTo(c.x, c.y);
    });
    ctx.stroke();
    const last = hexCenter(sel.path[sel.path.length - 1]!);
    if (last) highlightHex(ctx, sel.path[sel.path.length - 1]!, '#2b6cb0');
  }
  ctx.restore();
}

function highlightHex(ctx: CanvasRenderingContext2D, hex: string, color: string): void {
  const c = hexCenter(hex);
  if (!c) return;
  hexPath(ctx, c.x, c.y, 0.98);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3.5;
  ctx.stroke();
}

/** 命中测试：屏幕坐标 → 格号（无格返回 null） */
export function pickHex(cam: Camera, sx: number, sy: number, data: MapDocument): string | null {
  const w = screenToWorld(cam, sx, sy);
  // 找最近格心（距离阈值 = HH）
  let best: string | null = null;
  let bestD = HH;
  for (const hex of Object.keys(data.hexes)) {
    const c = hexCenter(hex);
    if (!c) continue;
    const d = Math.hypot(c.x - w.x, c.y - w.y);
    if (d < bestD) {
      bestD = d;
      best = hex;
    }
  }
  return best;
}

/** 全图绘制入口 */
export function renderAll(
  ctx: CanvasRenderingContext2D,
  data: MapDocument,
  state: GameState,
  cam: Camera,
  sel: RenderSelection,
  showLabels: boolean,
): void {
  drawMap(ctx, data, cam, showLabels);
  drawUnits(ctx, state, data, cam, sel);
}
