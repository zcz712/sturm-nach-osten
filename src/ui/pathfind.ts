/**
 * 移动寻路（UI 预览专用）：Dijkstra 预算内最短路。
 *
 * 语义全部调用 core/rules.ts 同一套函数（规则只实现一次）：
 * 地形费用/被闪击×2/跨河收尾+1/ZOC 必停/敌占格拦截/战略移动贴敌。
 * 引擎 validateMove 是最终裁决；本模块只为点选目标时给出可达路径预览。
 */

import { hexNeighbors, parseHex, formatHex, type EdgeSide } from '../core/hex.js';
import type { RulesData } from '../core/rules-data.js';
import type { GameState, UnitInstance } from '../core/state.js';
import * as R from '../core/rules.js';

export interface PathResult {
  path: string[];
  cost: number;
}

/** 目标格堆叠可行性（R-26；路径中转格不限，仅终点） */
function destStackFeasible(state: GameState, unit: UnitInstance, hex: string): boolean {
  const others = Object.values(state.units).filter(
    (x) => x.alive && x.hex === hex && x.side === unit.side && !x.marker && x.id !== unit.id,
  );
  const anyArmor = others.some((x) => x.armor) || unit.armor;
  return R.stackPoints(others) + R.stackPoints([unit]) <= R.onMapStackLimit(anyArmor);
}

/**
 * ZOC 转移判定（与 rules.validateMove 同语义）：从 cur 的 ZOC 投影集合 S
 * 移动到 to，若 to 存在 S 之外的新投影者（另一敌军）→ 拒绝。
 */
function zocCross(state: GameState, unit: UnitInstance, from: string, to: string): boolean {
  const fromZoc = R.inEnemyZoc(state, {} as RulesData, from, unit.side)
    ? zocIds(state, from, unit.side)
    : new Set<string>();
  const toIds = zocIds(state, to, unit.side);
  for (const id of toIds) {
    if (!fromZoc.has(id)) return true;
  }
  return false;
}

function zocIds(state: GameState, hex: string, side: 'axis' | 'soviet'): Set<string> {
  const out = new Set<string>();
  const p = parseHex(hex)!;
  const neighbors = hexNeighbors(p.col, p.row);
  for (const dir of Object.keys(neighbors) as EdgeSide[]) {
    const key = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
    for (const u of Object.values(state.units)) {
      if (u.side === side || !u.alive || u.hex !== key) continue;
      if (!R.hasZoc(u) || u.markers.includes('blitzed')) continue;
      out.add(u.id);
    }
  }
  return out;
}

/** 预算内寻路：返回 null = 不可达/超预算/终点堆叠不可行 */
export function findPath(
  state: GameState,
  data: RulesData,
  unit: UnitInstance,
  dest: string,
  strategic: boolean,
): PathResult | null {
  if (!unit.hex) return null;
  const start = unit.hex;
  if (start === dest) return null;
  const mp = R.availableMp(state, data, unit, strategic);
  const costOf = new Map<string, number>([[start, 0]]);
  const prev = new Map<string, string>();
  const queue: string[] = [start];
  while (queue.length > 0) {
    // 线性取最小（图小，~1240 格）
    let bi = 0;
    for (let i = 1; i < queue.length; i++) {
      if (costOf.get(queue[i]!)! < costOf.get(queue[bi]!)!) bi = i;
    }
    const cur = queue.splice(bi, 1)[0]!;
    if (cur === dest) break;
    const p = parseHex(cur)!;
    const neighbors = hexNeighbors(p.col, p.row);
    for (const dir of Object.keys(neighbors) as EdgeSide[]) {
      const to = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
      if (!data.map.hexes[to]) continue;
      const terrainCost = R.terrainCost(data, to, unit, state);
      if (terrainCost === null) continue; // 水面
      let step = terrainCost;
      const enemiesThere = Object.values(state.units).filter(
        (x) => x.alive && x.hex === to && x.side !== unit.side && !x.marker,
      );
      if (enemiesThere.length > 0) {
        if (!enemiesThere.every((x) => x.markers.includes('blitzed'))) continue; // 敌占格拦截
        step *= 2; // 被闪击格 2 倍
      }
      // ZOC 必停：进敌 ZOC 只能收尾（终点即本步则允许继续评估为终点）
      const toZoc = R.inEnemyZoc(state, data, to, unit.side);
      const curZoc = R.inEnemyZoc(state, data, cur, unit.side);
      if (strategic && (toZoc || curZoc)) continue; // 战略移动全程不贴敌
      if (toZoc && to !== dest) continue; // 中途进 ZOC 不允许（预览层）；终点允许
      if (curZoc && toZoc && zocCross(state, unit, cur, to)) continue; // 跨入另一敌军 ZOC
      if (toZoc && to === dest && R.riverBetween(data, cur, to, state)) step += 1; // 跨河收尾
      const nc = costOf.get(cur)! + step;
      if (nc > mp) continue;
      if (nc < (costOf.get(to) ?? Number.POSITIVE_INFINITY)) {
        costOf.set(to, nc);
        prev.set(to, cur);
        queue.push(to);
      }
    }
  }
  if (!costOf.has(dest)) return null;
  if (!destStackFeasible(state, unit, dest)) return null;
  const path: string[] = [];
  let cur = dest;
  while (cur !== undefined) {
    path.unshift(cur);
    cur = prev.get(cur)!;
  }
  return { path, cost: costOf.get(dest)! };
}

/** 预算内可达格集合（弱提示层；不含起点） */
export function reachableSet(
  state: GameState,
  data: RulesData,
  unit: UnitInstance,
  strategic: boolean,
): Set<string> {
  const out = new Set<string>();
  if (!unit.hex) return out;
  const mp = R.availableMp(state, data, unit, strategic);
  const costOf = new Map<string, number>([[unit.hex, 0]]);
  const queue: string[] = [unit.hex];
  while (queue.length > 0) {
    let bi = 0;
    for (let i = 1; i < queue.length; i++) {
      if (costOf.get(queue[i]!)! < costOf.get(queue[bi]!)!) bi = i;
    }
    const cur = queue.splice(bi, 1)[0]!;
    const p = parseHex(cur)!;
    const neighbors = hexNeighbors(p.col, p.row);
    for (const dir of Object.keys(neighbors) as EdgeSide[]) {
      const to = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
      if (!data.map.hexes[to]) continue;
      const terrainCost = R.terrainCost(data, to, unit, state);
      if (terrainCost === null) continue;
      let step = terrainCost;
      const enemiesThere = Object.values(state.units).filter(
        (x) => x.alive && x.hex === to && x.side !== unit.side && !x.marker,
      );
      if (enemiesThere.length > 0) {
        if (!enemiesThere.every((x) => x.markers.includes('blitzed'))) continue;
        step *= 2;
      }
      const toZoc = R.inEnemyZoc(state, data, to, unit.side);
      const curZoc = R.inEnemyZoc(state, data, cur, unit.side);
      if (strategic && (toZoc || curZoc)) continue;
      if (toZoc) {
        // ZOC 必停：可达但不可穿过（作为终点预算内且堆叠可行即可）
        if (costOf.get(cur)! + step <= mp && destStackFeasible(state, unit, to) && !zocCross(state, unit, cur, to)) {
          out.add(to);
        }
        continue;
      }
      const nc = costOf.get(cur)! + step;
      if (nc > mp) continue;
      if (nc < (costOf.get(to) ?? Number.POSITIVE_INFINITY)) {
        costOf.set(to, nc);
        queue.push(to);
        if (destStackFeasible(state, unit, to)) out.add(to);
      }
    }
  }
  out.delete(unit.hex);
  return out;
}
