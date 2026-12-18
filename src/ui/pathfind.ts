/**
 * 移动寻路（UI 预览 / AI 候选生成共用）：Dijkstra 预算内最短路。
 *
 * 语义全部调用 core/rules.ts 同一套函数（规则只实现一次）：
 * 地形费用/被闪击×2/跨河收尾+1/ZOC 必停/敌占格拦截/战略移动贴敌。
 * 引擎 validateMove 是最终裁决；本模块只给出可达集与路径。
 *
 * 性能（M4）：每次调用一次性构建 单位-格 索引与敌军 ZOC 投影表（O(单位数)），
 * 搜索中全部 O(1) 查询——语义与逐格全量扫描完全一致，1941 大剧本
 * （169 算子）单次寻路从秒级降到毫秒级。
 */

import { hexNeighbors, parseHex, formatHex, type EdgeSide } from '../core/hex.js';
import type { RulesData } from '../core/rules-data.js';
import type { GameState, UnitInstance } from '../core/state.js';
import * as R from '../core/rules.js';

export interface PathResult {
  path: string[];
  cost: number;
}

/** 邻接格清单 */
function neighborHexes(hex: string): string[] {
  const p = parseHex(hex);
  if (!p) return [];
  const neighbors = hexNeighbors(p.col, p.row);
  const out: string[] = [];
  for (const dir of Object.keys(neighbors) as EdgeSide[]) {
    out.push(formatHex(neighbors[dir]!.col, neighbors[dir]!.row));
  }
  return out;
}

/** 单次搜索的共享缓存：单位-格索引 + 敌军 ZOC 投影表（与 rules.zocProjectors 同语义） */
interface SearchCache {
  /** hex → 该格存活单位（含标记型，!marker 过滤在用时做） */
  byHex: Map<string, UnitInstance[]>;
  /** hex → 向该格投影敌 ZOC 的单位 id（相对移动方；被闪击者已排除） */
  zocIdsByHex: Map<string, string[]>;
}

function buildCache(state: GameState, side: Side_ofUnit): SearchCache {
  const byHex = new Map<string, UnitInstance[]>();
  const zocIdsByHex = new Map<string, string[]>();
  for (const u of Object.values(state.units)) {
    if (!u.alive || !u.hex) continue;
    const arr = byHex.get(u.hex);
    if (arr) arr.push(u);
    else byHex.set(u.hex, [u]);
    // 敌军 ZOC 投影（与 rules.zocProjectors 同过滤：hasZoc + 非被闪击）
    if (u.side !== side && R.hasZoc(u) && !u.markers.includes('blitzed')) {
      for (const nb of neighborHexes(u.hex)) {
        const ids = zocIdsByHex.get(nb);
        if (ids) ids.push(u.id);
        else zocIdsByHex.set(nb, [u.id]);
      }
    }
  }
  return { byHex, zocIdsByHex };
}

type Side_ofUnit = 'axis' | 'soviet';

/** 目标格堆叠可行性（R-26；路径中转格不限，仅终点） */
function destStackFeasible(cache: SearchCache, unit: UnitInstance, hex: string): boolean {
  const others = (cache.byHex.get(hex) ?? []).filter(
    (x) => x.side === unit.side && !x.marker && x.id !== unit.id,
  );
  const anyArmor = others.some((x) => x.armor) || unit.armor;
  return R.stackPoints(others) + R.stackPoints([unit]) <= R.onMapStackLimit(anyArmor);
}

/**
 * ZOC 转移判定（与 rules.validateMove 同语义）：from 的投影集合 S 之外，
 * to 若存在新的投影者（另一敌军）→ 拒绝。
 */
function zocCross(cache: SearchCache, from: string, to: string): boolean {
  const fromIds = cache.zocIdsByHex.get(from);
  const toIds = cache.zocIdsByHex.get(to);
  if (!toIds) return false;
  if (!fromIds || fromIds.length === 0) return toIds.length > 0;
  const set = new Set(fromIds);
  for (const id of toIds) {
    if (!set.has(id)) return true;
  }
  return false;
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
  const cache = buildCache(state, unit.side);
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
    const curZoc = cache.zocIdsByHex.has(cur);
    for (const to of neighborHexes(cur)) {
      if (!data.map.hexes[to]) continue;
      const terrainCost = R.terrainCost(data, to, unit, state);
      if (terrainCost === null) continue; // 水面
      let step = terrainCost;
      const enemiesThere = (cache.byHex.get(to) ?? []).filter((x) => x.side !== unit.side && !x.marker);
      if (enemiesThere.length > 0) {
        if (!enemiesThere.every((x) => x.markers.includes('blitzed'))) continue; // 敌占格拦截
        step *= 2; // 被闪击格 2 倍
      }
      // ZOC 必停：进敌 ZOC 只能收尾（终点即本步则允许继续评估为终点）
      const toZoc = cache.zocIdsByHex.has(to);
      if (strategic && (toZoc || curZoc)) continue; // 战略移动全程不贴敌
      if (toZoc && to !== dest) continue; // 中途进 ZOC 不允许（预览层）；终点允许
      if (curZoc && toZoc && zocCross(cache, cur, to)) continue; // 跨入另一敌军 ZOC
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
  if (!destStackFeasible(cache, unit, dest)) return null;
  const path: string[] = [];
  let cur: string | undefined = dest;
  while (cur !== undefined) {
    path.unshift(cur);
    cur = prev.get(cur);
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
  const cache = buildCache(state, unit.side);
  const mp = R.availableMp(state, data, unit, strategic);
  const costOf = new Map<string, number>([[unit.hex, 0]]);
  const queue: string[] = [unit.hex];
  while (queue.length > 0) {
    let bi = 0;
    for (let i = 1; i < queue.length; i++) {
      if (costOf.get(queue[i]!)! < costOf.get(queue[bi]!)!) bi = i;
    }
    const cur = queue.splice(bi, 1)[0]!;
    const curZoc = cache.zocIdsByHex.has(cur);
    for (const to of neighborHexes(cur)) {
      if (!data.map.hexes[to]) continue;
      const terrainCost = R.terrainCost(data, to, unit, state);
      if (terrainCost === null) continue;
      let step = terrainCost;
      const enemiesThere = (cache.byHex.get(to) ?? []).filter((x) => x.side !== unit.side && !x.marker);
      if (enemiesThere.length > 0) {
        if (!enemiesThere.every((x) => x.markers.includes('blitzed'))) continue;
        step *= 2;
      }
      const toZoc = cache.zocIdsByHex.has(to);
      if (strategic && (toZoc || curZoc)) continue;
      if (toZoc) {
        // ZOC 必停：可达但不可穿过（作为终点预算内且堆叠可行即可）
        if (costOf.get(cur)! + step <= mp && destStackFeasible(cache, unit, to) && !zocCross(cache, cur, to)) {
          out.add(to);
        }
        continue;
      }
      const nc = costOf.get(cur)! + step;
      if (nc > mp) continue;
      if (nc < (costOf.get(to) ?? Number.POSITIVE_INFINITY)) {
        costOf.set(to, nc);
        queue.push(to);
        if (destStackFeasible(cache, unit, to)) out.add(to);
      }
    }
  }
  out.delete(unit.hex);
  return out;
}
