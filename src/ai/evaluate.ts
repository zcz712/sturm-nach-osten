/**
 * AI 评估函数（M4 / L1）：物质 + 城市 VP + 推进/驻防 + 风险启发。
 *
 * 纯函数无 DOM/网络（NFR-3）；风格（axis 闪击 / soviet 固守）以权重注入（L3）。
 * 全部语义调 core/rules 同一套函数——规则只实现一次（§3.2）。
 */

import type { RulesData } from '../core/rules-data.js';
import type { GameState, UnitInstance } from '../core/state.js';
import type { Side } from '../core/unit-spec.js';
import * as R from '../core/rules.js';
import { hexDistance, hexNeighbors, parseHex, formatHex, type EdgeSide } from '../core/hex.js';

export type AIStyle = 'blitz' | 'fortress';

/** 风格随阵营：德军闪击型 / 苏军固守型（G3） */
export const STYLE_BY_SIDE: Record<Side, AIStyle> = { axis: 'blitz', soviet: 'fortress' };

/**
 * 每阶段评估缓存（M4 性能）：敌 ZOC 覆盖格、2 格半径战力场、目标表。
 * 语义与逐格全量扫描一致；移动阶段内敌军位置不变 → ZOC/敌战力/VP 在
 * 己方移动前后不变，缓存全阶段有效（闪击宣言改变 ZOC → 需重建）。
 */
export interface EvalCache {
  side: Side;
  objectives: Objective[];
  /** 相对 side 的敌军 ZOC 覆盖格（被闪击者已排除，同 rules.zocProjectors） */
  zocHexes: Set<string>;
  /** 相对对方（敌军视角）的敌 ZOC 覆盖格——即己方投影，供 vpFromCache 双向使用 */
  enemyZocHexes: Set<string>;
  /** hex → 2 格内敌方战力 */
  enemyStrength: Map<string, number>;
  /** hex → 2 格内己方战力 */
  ownStrength: Map<string, number>;
  /** hex → 该格存活单位（含标记型；过滤在用时做） */
  byHex: Map<string, UnitInstance[]>;
  /** 敌方作战单位所在格（去重；家园守备威胁判定用） */
  enemyHexList: string[];
}

export function buildEvalCache(data: RulesData, state: GameState, side: Side): EvalCache {
  const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
  const objectives = objectiveCities(data, state, side);
  const zocHexes = new Set<string>();
  const enemyZocHexes = new Set<string>();
  const enemyStrength = new Map<string, number>();
  const ownStrength = new Map<string, number>();
  const addStrength = (map: Map<string, number>, hex: string, v: number): void => {
    map.set(hex, (map.get(hex) ?? 0) + v);
  };
  const byHex = new Map<string, UnitInstance[]>();
  const enemyHexList = new Set<string>();
  for (const u of Object.values(state.units)) {
    if (!u.alive || !u.hex) continue;
    if (u.side !== side && !u.marker) enemyHexList.add(u.hex);
    const arr = byHex.get(u.hex);
    if (arr) arr.push(u);
    else byHex.set(u.hex, [u]);
    if (u.marker || u.combat === null) continue;
    const str = u.combat;
    const field = u.side === side ? ownStrength : enemyStrength;
    // 2 格半径（六角环 1+6+12）
    const ring = ringHexes(u.hex, 2);
    for (const h of ring) addStrength(field, h, str);
    // ZOC 投影（敌军；hasZoc + 非被闪击，与 rules.zocProjectors 同过滤）
    if (u.side === enemy && R.hasZoc(u) && !u.markers.includes('blitzed')) {
      for (const h of ringHexes(u.hex, 1)) zocHexes.add(h);
    }
    // 己方投影（对方视角的敌 ZOC）
    if (u.side === side && R.hasZoc(u) && !u.markers.includes('blitzed')) {
      for (const h of ringHexes(u.hex, 1)) enemyZocHexes.add(h);
    }
  }
  return { side, objectives, zocHexes, enemyZocHexes, enemyStrength, ownStrength, byHex, enemyHexList: [...enemyHexList] };
}

/** hex 的 ≤depth 六角环（含自身；出图格自动剔除——调用方按需查表） */
function ringHexes(hex: string, depth: number): string[] {
  const out = new Set<string>([hex]);
  let frontier = new Set<string>([hex]);
  for (let d = 0; d < depth; d++) {
    const next = new Set<string>();
    for (const h of frontier) {
      const p = parseHex(h);
      if (!p) continue;
      const neighbors = hexNeighbors(p.col, p.row);
      for (const dir of Object.keys(neighbors) as EdgeSide[]) {
        const key = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
        if (!out.has(key)) next.add(key);
      }
    }
    for (const h of next) out.add(h);
    frontier = next;
  }
  return [...out];
}

/** 缓存版 computeVp（与 rules.computeVp 同语义：ZOCA 不计分勘误）。
 *  side=cache.side 用缓存 zoc；对方视角反向迭代敌投影（用 ownStrength 不可行，
 *  故敌 ZOC 由 buildEvalCache 一并产出双份）。 */
export function vpFromCache(cache: EvalCache, state: GameState, data: RulesData, side: Side): number {
  const zoc = side === cache.side ? cache.zocHexes : cache.enemyZocHexes;
  let vp = 0;
  for (const c of data.victoryCities.cities) {
    if (state.control.cities[c.hex] !== side) continue;
    if (zoc.has(c.hex)) continue; // ZOCA 不计分（勘误）
    vp += c.points ?? 1;
  }
  return vp;
}

export interface Objective {
  hex: string;
  weight: number;
}

/**
 * 目标城市清单：
 *   axis  —— 敌控（含中立摇摆）胜利城市，VP 越高权重越大（莫斯科 2 分）；
 *   soviet—— 全部己方城市为防守标的（丢城即丢 VP）。
 */
export function objectiveCities(data: RulesData, state: GameState, side: Side, cache?: EvalCache): Objective[] {
  if (cache && cache.side === side) return cache.objectives;
  return data.victoryCities.cities
    .filter((c) => (side === 'axis' ? state.control.cities[c.hex] !== 'axis' : state.control.cities[c.hex] === side))
    .map((c) => ({ hex: c.hex, weight: c.points ?? 1 }));
}

/** 目标牵引力：max(weight / (1 + hexDistance))——越近目标越有价值 */
export function objectivePull(data: RulesData, state: GameState, side: Side, hex: string, cache?: EvalCache): number {
  let best = 0;
  for (const o of objectiveCities(data, state, side, cache)) {
    const v = o.weight / (1 + hexDistance(hex, o.hex));
    if (v > best) best = v;
  }
  return best;
}

/** 敌占格判据：有敌方作战单位驻守 */
export function enemyOccupies(state: GameState, hex: string, side: Side, cache?: EvalCache): boolean {
  const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
  if (cache) return (cache.byHex.get(hex) ?? []).some((u) => u.side === enemy && !u.marker);
  return Object.values(state.units).some((u) => u.alive && u.hex === hex && u.side === enemy && !u.marker);
}

/** 战斗堆叠清单（可宣言进攻的单位；与引擎 DECLARE_COMBAT 过滤同源） */
export function combatUnitsAt(state: GameState, hex: string, side: Side, cache?: EvalCache): UnitInstance[] {
  const pool = cache ? (cache.byHex.get(hex) ?? []) : Object.values(state.units).filter((u) => u.alive && u.hex === hex);
  return pool.filter((u) => u.side === side && !u.marker && !u.noZoc && u.cls !== 'leader' && u.combat !== null);
}

/** 攻方战力和 */
export function attackStrength(units: UnitInstance[]): number {
  return units.reduce((s, u) => s + (u.combat ?? 0), 0);
}

/** 守方防御和（含地形/阵地修正，同引擎） */
export function defenseStrengthAt(data: RulesData, state: GameState, hex: string, defenderSide: Side, cache?: EvalCache): number {
  return combatUnitsAt(state, hex, defenderSide, cache).reduce((s, u) => s + R.defenseStrength(data, u), 0);
}

/** 比值 H→E（守格 E 的防御侧=side 的对面） */
export function oddsOf(data: RulesData, state: GameState, attackerHex: string, defenderHex: string, side: Side, cache?: EvalCache): number {
  const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
  const defense = defenseStrengthAt(data, state, defenderHex, enemy, cache);
  if (defense <= 0) return Number.POSITIVE_INFINITY;
  return attackStrength(combatUnitsAt(state, attackerHex, side, cache)) / defense;
}

/**
 * 全局评估（L2 前瞻打分；side 视角，越大越好）。
 * 组成：物质差 + VP 差 + SP 差 + 推进/驻防 + 状态风险。
 */
export function evaluateState(data: RulesData, state: GameState, side: Side, style: AIStyle, cache?: EvalCache): number {
  const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
  let s = 0;
  const mine: UnitInstance[] = [];
  const theirs: UnitInstance[] = [];
  for (const u of Object.values(state.units)) {
    if (!u.alive || u.marker || u.combat === null) continue;
    (u.side === side ? mine : theirs).push(u);
  }
  const mat = (list: UnitInstance[]) => list.reduce((sum, u) => sum + (u.combat ?? 0) + (u.armor ? 2 : 0), 0);
  s += 1.0 * (mat(mine) - mat(theirs));
  s += 8.0 * (cache ? vpFromCache(cache, state, data, side) - vpFromCache(cache, state, data, enemy)
                    : R.computeVp(state, data, side) - R.computeVp(state, data, enemy));
  s += 0.15 * (state.sp[side] - state.sp[enemy]);

  for (const u of mine) {
    if (!u.hex) continue;
    if (side === 'axis') {
      // 闪击推进：靠近敌控城市（装甲加权）
      s += 0.35 * objectivePull(data, state, side, u.hex, cache) * (u.armor ? 1.5 : 1);
      // 停在敌 ZOC 内有被反打风险（除非山地/阵地豁免）
      if (cache ? cache.zocHexes.has(u.hex!) : R.inEnemyZoc(state, data, u.hex!, u.side)) {
        if (!R.attackExempt(state, data, u)) s -= 0.5;
      }
    } else {
      // 固守驻防：己方 VP 城周围有守军
      for (const o of objectiveCities(data, state, side, cache)) {
        const d = hexDistance(u.hex, o.hex);
        if (d === 0) s += 0.8 * o.weight;
        else if (d === 1) s += 0.3 * o.weight;
      }
    }
    if (u.markers.includes('scattered')) s -= 0.8;
    if (u.markers.includes('out-of-supply')) s -= 1.5;
    if (u.markers.includes('blitzed')) s -= 1.0;
    // 孤军惩罚（全局层，供 L2 推演感知被歼风险——1 层前瞻看不到敌方回应）：
    // 单位在敌 ZOC 内且 2 格友军战斗战力明显低于其相邻敌军防御合计
    if (u.hex && (cache ? cache.zocHexes.has(u.hex) : R.inEnemyZoc(state, data, u.hex, u.side))) {
      const up2 = parseHex(u.hex);
      if (up2) {
        const seen = new Set<string>([u.hex!]);
        const ring1 = hexNeighbors(up2.col, up2.row);
        for (const dir of Object.keys(ring1) as EdgeSide[]) {
          const h = formatHex(ring1[dir]!.col, ring1[dir]!.row);
          seen.add(h);
          const r2 = hexNeighbors(ring1[dir]!.col, ring1[dir]!.row);
          for (const d2 of Object.keys(r2) as EdgeSide[]) seen.add(formatHex(r2[d2]!.col, r2[d2]!.row));
        }
        let near = 0;
        for (const h of seen) {
          for (const x of cache ? (cache.byHex.get(h) ?? []) : []) {
            if (x.side === side && !x.marker && x.combat !== null) near += x.combat ?? 0;
          }
        }
        if (!cache) {
          near = Object.values(state.units)
            .filter((x) => x.alive && x.hex && x.side === side && !x.marker && x.combat !== null && hexDistance(x.hex, u.hex!) <= 2)
            .reduce((sum, x) => sum + (x.combat ?? 0), 0);
        }
        let defSum2 = 0;
        for (const dir of Object.keys(ring1) as EdgeSide[]) {
          defSum2 += defenseStrengthAt(data, state, formatHex(ring1[dir]!.col, ring1[dir]!.row), enemy, cache);
        }
        if (near * 1.25 < defSum2) s -= 1.0;
      }
    }
  }
  // 敌军压境惩罚（己方城市 3 格内的敌方战力）
  for (const o of objectiveCities(data, state, side, cache)) {
    for (const u of theirs) {
      if (!u.hex) continue;
      const d = hexDistance(u.hex, o.hex);
      if (d <= 3) s -= 0.12 * (u.combat ?? 0) * (4 - d) * 0.25;
    }
  }
  if (style === 'fortress' && side === 'soviet') s += 0.5 * mat(mine) * 0.05; // 固守风格更惜兵
  return s;
}

/** 便宜版移动打分（L1/L2 候选预筛；不克隆状态） */
export function scoreMoveDest(
  data: RulesData,
  state: GameState,
  u: UnitInstance,
  dest: string,
  opts: { style: AIStyle; plannedAttackHexes?: Set<string>; cache?: EvalCache; minOdds?: number },
): number {
  const side = u.side;
  const from = u.hex!;
  const cache = opts.cache;
  let score = 0;
  // 目标牵引增量
  score += 0.5 * (objectivePull(data, state, side, dest, cache) - objectivePull(data, state, side, from, cache));
  // 夺城前景：进入无守军的敌控城市（控制翻转走战斗推进，但占住即形成威胁）
  const destCity = data.map.hexes[dest]?.city;
  if (destCity && state.control.cities[dest] !== side && !enemyOccupies(state, dest, side, cache)) {
    score += 3.0 * (destCity.vp ?? 0.5);
  }
  // 地形防御（山地/沼泽略优）
  const t = data.map.hexes[dest]?.terrain;
  if (t === 'mountain') score += 0.3;
  if (t === 'swamp') score += 0.15;
  // 苏军固守：入城加分、弃城重罚
  if (opts.style === 'fortress') {
    if (destCity && state.control.cities[dest] === side) score += 0.8;
    const fromCity = data.map.hexes[from]?.city;
    if (fromCity && state.control.cities[from] === side && hexDistance(dest, from) > 1) score -= 2.2;
    // 友军支援
    score += 0.1 * adjacentFriendlyCount(state, dest, side, cache);
  }
  // 驻防激励：进入「受威胁（敌 6 格内）且无守军」的己控城市 → 加分
  //（后方单位自动补位驻防；与盈余定向重建互补，不动前线）
  {
    const destCityObj = destCity;
    if (destCityObj && state.control.cities[dest] === side) {
      const hasGuard = (cache?.byHex.get(dest) ?? Object.values(state.units).filter((x) => x.alive && x.hex === dest)).some(
        (x) => x.side === side && !x.marker && !x.noZoc && x.combat !== null && x.cls !== 'leader',
      );
      if (!hasGuard) {
        const threatened = cache
          ? cache.enemyHexList.some((h) => hexDistance(h, dest) <= 6)
          : Object.values(state.units).some(
              (x) => x.alive && x.hex && x.side !== side && !x.marker && hexDistance(x.hex, dest) <= 6,
            );
        if (threatened) score += 2.5;
      }
    }
  }
  // 家园守备（双方通用；M4 批量实测轴心侧主要败因=倾巢而出后后方空城被
  // 敌军游荡单位占领）：离开己控城市且城周将无其他守军、且 6 格内有敌军
  // → 重罚（后方无敌时不受限，不影响推进）
  {
    const fromCityObj = data.map.hexes[from]?.city;
    if (fromCityObj && state.control.cities[from] === side && hexDistance(dest, from) > 1) {
      const threatened = cache
        ? cache.enemyHexList.some((h) => hexDistance(h, from) <= 6)
        : Object.values(state.units).some(
            (x) =>
              x.alive && x.hex && x.side !== side && !x.marker && hexDistance(x.hex, from) <= 6,
          );
      if (threatened) {
        const p = parseHex(from);
        const around = new Set<string>([from]);
        if (p) {
          const nbs = hexNeighbors(p.col, p.row);
          for (const dir of Object.keys(nbs) as EdgeSide[]) around.add(formatHex(nbs[dir]!.col, nbs[dir]!.row));
        }
        let guards = 0;
        for (const h of around) {
          const arr = cache
            ? (cache.byHex.get(h) ?? [])
            : Object.values(state.units).filter((x) => x.alive && x.hex === h);
          guards += arr.filter(
            (x) => x.id !== u.id && x.side === side && !x.marker && !x.noZoc && x.combat !== null && x.cls !== 'leader',
          ).length;
        }
        if (guards === 0) score -= 1.5;
      }
    }
  }
  // 交战寻位（M4 修正）：入敌 ZOC 本身即「与敌相邻」=下阶段攻击的攻击机会。
  // 相邻敌军比值 ≥1.5 → 加分寻战；≥ minOdds → 再加分；无攻击机会才罚
  //（义务风险：移动过的单位被迫以劣比值进攻）。
  const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
  const destZoc = cache ? cache.zocHexes.has(dest) : R.inEnemyZoc(state, data, dest, side);
  if (destZoc) {
    // 加入后攻击比（近似）：dest 2 格内友军战力（本单元已在其中则去重）+ 本单元
    // vs 相邻敌军防御——衡量「我到 dest 后该堆叠能否凑出攻击比」
    const dp = parseHex(dest);
    let bestOdds = 0;
    let bestPreyDef = Number.POSITIVE_INFINITY;
    let joined = 0;
    let defSum = 0;
    if (dp) {
      const from = u.hex!;
      let own = cache ? (cache.ownStrength.get(dest) ?? 0) : 0;
      if (!cache) {
        for (const x of Object.values(state.units)) {
          if (x.alive && x.hex && x.side === side && !x.marker && x.combat !== null && hexDistance(x.hex, dest) <= 2) {
            own += x.combat ?? 0;
          }
        }
      }
      if (hexDistance(from, dest) <= 2) own = Math.max(0, own - (u.combat ?? 0)); // 去重
      joined = own + (u.combat ?? 0);
      const neighbors = hexNeighbors(dp.col, dp.row);
      for (const dir of Object.keys(neighbors) as EdgeSide[]) {
        const nb = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
        const hasEnemy = (cache?.byHex.get(nb) ?? Object.values(state.units).filter((x) => x.alive && x.hex === nb)).some(
          (x) => x.side === enemy && !x.marker && !x.noZoc,
        );
        if (!hasEnemy) continue;
        const def = defenseStrengthAt(data, state, nb, enemy, cache);
        defSum += def;
        if (def < bestPreyDef) bestPreyDef = def;
        const odds = def > 0 ? joined / def : Number.POSITIVE_INFINITY;
        if (odds > bestOdds) bestOdds = odds;
      }
    }
    if (bestOdds >= 1.5) score += 0.5;
    if (bestOdds >= (opts.minOdds ?? 2)) score += 0.4;
    if (bestOdds < 1.5 && (opts.plannedAttackHexes?.size ?? 0) === 0) score -= 0.9;
    // 孤军深入：加入后战力仍明显低于邻敌防御合计（打不过还挨打）→ 重罚
    //（难度三批量败局=先锋装甲孤军被苏军反杀，净丢 8 点物质）
    if (bestOdds < 1.5 && joined * 1.25 < defSum) score -= 1.5;
    // 猎杀激励：相邻弱守敌军（防御 ≤6）且加入后比值 ≥2 → 攻击机会值得抢位
    if (bestPreyDef <= 6 && bestOdds >= 2) score += 1.2;
  }
  // 暴露度：dest 附近敌我力量差
  score -= 0.04 * threatAround(state, dest, side, cache);
  return score;
}

function adjacentFriendlyCount(state: GameState, hex: string, side: Side, cache?: EvalCache): number {
  const p = parseHex(hex);
  if (!p) return 0;
  const neighbors = hexNeighbors(p.col, p.row);
  let count = 0;
  for (const dir of Object.keys(neighbors) as EdgeSide[]) {
    const key = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
    if (cache) {
      if ((cache.byHex.get(key) ?? []).some((u) => u.side === side && !u.marker)) count += 1;
    } else if (Object.values(state.units).some((u) => u.alive && u.hex === key && u.side === side && !u.marker)) {
      count += 1;
    }
  }
  return count;
}


/** 敌我力量对比（dest 2 格内敌战力 − 己方战力） */
function threatAround(state: GameState, hex: string, side: Side, cache?: EvalCache): number {
  if (cache) return (cache.enemyStrength.get(hex) ?? 0) - (cache.ownStrength.get(hex) ?? 0);
  const enemy: Side = side === 'axis' ? 'soviet' : 'axis';
  let enemyStr = 0;
  let ownStr = 0;
  for (const u of Object.values(state.units)) {
    if (!u.alive || !u.hex || u.marker || u.combat === null) continue;
    const d = hexDistance(u.hex, hex);
    if (d > 2) continue;
    if (u.side === enemy) enemyStr += u.combat ?? 0;
    else ownStr += u.combat ?? 0;
  }
  return enemyStr - ownStr;
}
