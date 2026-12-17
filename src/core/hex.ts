/**
 * 六角网格几何（flat-top，奇列上移半行）。
 *
 * 网格公式（fit_grid.py 98 摆位拟合，mean≈19.7px）：
 *   x = -9 + (col+12) * 146.7
 *   y =  23 + (row - (col+12 为奇 ? 0.5 : 0)) * 168.5
 * 官方 buildFile HexGrid y0=43 与拟合不符，以拟合为准（见 map.json meta.grid）。
 *
 * 邻接（奇 vc 列）：N=(c,r-1) S=(c,r+1) NE=(c+1,r-1) SE=(c+1,r) NW=(c-1,r-1) SW=(c-1,r)
 * 邻接（偶 vc 列）：N=(c,r-1) S=(c,r+1) NE=(c+1,r)   SE=(c+1,r+1) NW=(c-1,r) SW=(c-1,r+1)
 */

export const GRID = {
  x0: -9.0,
  y0: 23.0,
  dx: 146.7,
  dy: 168.5,
} as const;

export const MAP_COLS = { min: 1, max: 40 } as const;
export const MAP_ROWS = { min: 1, max: 31 } as const;

export type EdgeSide = 'N' | 'NE' | 'SE' | 'S' | 'SW' | 'NW';
export const EDGE_SIDES: readonly EdgeSide[] = ['N', 'NE', 'SE', 'S', 'SW', 'NW'];

/** '1306' → { col: 13, row: 6 }；格式非法返回 null */
export function parseHex(hex: string): { col: number; row: number } | null {
  if (!/^\d{4}$/.test(hex)) return null;
  const col = Number(hex.slice(0, 2));
  const row = Number(hex.slice(2));
  if (col < MAP_COLS.min || col > MAP_COLS.max) return null;
  if (row < MAP_ROWS.min || row > MAP_ROWS.max) return null;
  return { col, row };
}

/** 格号打印格式：两位列 + 两位行 */
export function formatHex(col: number, row: number): string {
  return `${String(col).padStart(2, '0')}${String(row).padStart(2, '0')}`;
}

/** 六方向邻居；越出地图范围仍返回坐标（调用方按需过滤） */
export function hexNeighbors(
  col: number,
  row: number,
): Record<EdgeSide, { col: number; row: number }> {
  const vc = col + 12;
  if (vc % 2 === 1) {
    return {
      N: { col, row: row - 1 },
      S: { col, row: row + 1 },
      NE: { col: col + 1, row: row - 1 },
      SE: { col: col + 1, row },
      NW: { col: col - 1, row: row - 1 },
      SW: { col: col - 1, row },
    };
  }
  return {
    N: { col, row: row - 1 },
    S: { col, row: row + 1 },
    NE: { col: col + 1, row },
    SE: { col: col + 1, row: row + 1 },
    NW: { col: col - 1, row },
    SW: { col: col - 1, row: row + 1 },
  };
}

/** a 的 side 方向是否是 b（含边界内判断） */
export function areAdjacent(a: string, b: string): EdgeSide | null {
  const pa = parseHex(a);
  const pb = parseHex(b);
  if (!pa || !pb) return null;
  const nbs = hexNeighbors(pa.col, pa.row);
  for (const side of EDGE_SIDES) {
    const n = nbs[side];
    if (n.col === pb.col && n.row === pb.row) return side;
  }
  return null;
}

/** side 方向的邻居格号；越界或非法方向返回 null */
export function neighborAt(hex: string, side: EdgeSide): string | null {
  const p = parseHex(hex);
  if (!p || !EDGE_SIDES.includes(side)) return null;
  const n = hexNeighbors(p.col, p.row)[side];
  if (n.col < MAP_COLS.min || n.col > MAP_COLS.max) return null;
  if (n.row < MAP_ROWS.min || n.row > MAP_ROWS.max) return null;
  return formatHex(n.col, n.row);
}

/** 六个顶点相对格心的坐标（平顶六角：S=dx*2/3，HH=dy/2） */
export const S = (GRID.dx * 2) / 3;
export const HH = GRID.dy / 2;
export const VERTICES = {
  NE: { x: S / 2, y: -HH },
  E: { x: S, y: 0 },
  SE: { x: S / 2, y: HH },
  SW: { x: -S / 2, y: HH },
  W: { x: -S, y: 0 },
  NW: { x: -S / 2, y: -HH },
} as const;

/** 每条格边由哪两个顶点构成 */
export const EDGE_VERTICES: Record<EdgeSide, [keyof typeof VERTICES, keyof typeof VERTICES]> = {
  N: ['NW', 'NE'],
  NE: ['NE', 'E'],
  SE: ['E', 'SE'],
  S: ['SE', 'SW'],
  SW: ['SW', 'W'],
  NW: ['W', 'NW'],
};

/** 格心像素坐标 */
export function hexCenter(hex: string): { x: number; y: number } | null {
  const p = parseHex(hex);
  if (!p) return null;
  const vc = p.col + 12;
  return {
    x: GRID.x0 + vc * GRID.dx,
    y: GRID.y0 + (p.row - (vc % 2 === 1 ? 0.5 : 0.0)) * GRID.dy,
  };
}

/** 六角格间距离（格数；对向相邻=1） */
export function hexDistance(a: string, b: string): number {
  const pa = parseHex(a);
  const pb = parseHex(b);
  if (!pa || !pb) throw new Error(`hexDistance: 非法格号 ${a}/${b}`);
  // flat-top odd-q（奇列上移半行）的 axial 换算：r = row - floor((col-1)/2)
  // （0101↔0201=1、0101↔0102=1、0101↔0202=2 —— 与 hexNeighbors 定义一致，测试覆盖）
  const toAxial = (col: number, row: number) => {
    const r = row - Math.floor((col - 1) / 2);
    return { q: col, r, s: -col - r };
  };
  const ca = toAxial(pa.col, pa.row);
  const cb = toAxial(pb.col, pb.row);
  return Math.max(Math.abs(ca.q - cb.q), Math.abs(ca.r - cb.r), Math.abs(ca.s - cb.s));
}
