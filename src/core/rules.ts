/**
 * 规则语义层（规则只实现一次）。
 *
 * 来源分层：official（vmod 官方卡转录）> provisional（转录笔记口径，原文待核）> research。
 * 每个函数标注口径；原文到手后只改这里。
 *
 * 已知缺口（如实隔离，不编造）：
 *   - 单位印面移动力未转录 → move=null 时用 PROVISIONAL_MOVE 占位（research）
 *   - 战略移动 +2 数值为调研口径（provisional，R-10）
 *   - 补给源/补给线距离上限未转录 → supplySources 空集时全员视为有补给（缺口上报），
 *     机制函数支持注入源与上限做语义测试（R-05/R-06/R-07）
 *   - CRT 复合战果 AL/部分 DD 细则原文待核 → AL 按进攻方损失 1 点战力处理（provisional）
 *   - DR/DRi 城市豁免细则为转录笔记新细则（provisional）
 *   - 罗匈互斥「违反即灭」具体后果待原文 → 只记录不执行（gap）
 *   - 工厂疏散（拆除→疏散→恢复）→ M1 只实现「被占即毁」（R-03），疏散留 M6
 */

import type { GameState, UnitInstance } from './state.js';
import type { RulesData } from './rules-data.js';
import { parseHex, hexNeighbors, formatHex, type EdgeSide } from './hex.js';
import { provisionalMove, type Side, type UnitSpec } from './unit-spec.js';

export type Legality = { ok: true } | { ok: false; reason: string; rule: string };

const ok: Legality = { ok: true };
const bad = (rule: string, reason: string): Legality => ({ ok: false, rule, reason });

/* ============================== 地形与费用 ============================== */

export function hexTerrain(data: RulesData, hex: string): string | null {
  return data.map.hexes[hex]?.terrain ?? null;
}

/** 格内移动费用（official 地形效果表 facts）；water=不可进入返回 null */
export function terrainCost(data: RulesData, hex: string, u: Pick<UnitInstance, 'armor' | 'side'>, state: GameState): number | null {
  const t = hexTerrain(data, hex);
  if (t === null || t === 'water') return null;
  const row = data.terrain.hexTerrain.find((h) => h.id === t);
  const facts = (row?.facts ?? {}) as Record<string, number>;
  // 降雪回合沼泽封冻视为平地（official 地形表 other 栏）
  if (t === 'swamp' && state.weather === 'snow') return 1;
  if (t === 'mountain') return u.armor ? (facts.moveCostArmor ?? 2) : (facts.moveCostOther ?? 1);
  if (t === 'swamp') {
    if (u.side === 'axis' && u.armor) return facts.moveCostAxisArmor ?? 2;
    return facts.moveCostOther ?? 1;
  }
  return facts.moveCost ?? 1;
}

/** 两格间是否跨河（含化雪期湖岸=河边，provisional R-23 化雪规则） */
export function riverBetween(data: RulesData, a: string, b: string, state?: GameState): boolean {
  const key1 = `${a}|${b}`;
  const key2 = `${b}|${a}`;
  if (data.map.riverEdges.some((e) => (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a))) return true;
  if (state && isThawMonth(state, data)) {
    return data.map.lakeEdges.some((e) => (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a));
  }
  void key1; void key2;
  return false;
}

/** 化雪月（3 月湖泊向陆地、湖边视为河边；provisional 转录笔记） */
export function isThawMonth(state: GameState, data: RulesData): boolean {
  const row = data.spTable.monthly[state.turn - 1];
  return row?.month === 3;
}

/* ============================== ZOC ============================== */

/** 有控制区的单位（army/corps/front/cluster；卫戍/将领/游击队/火箭炮/标记 No ZOC——游击/火箭炮 provisional） */
export function hasZoc(u: UnitInstance): boolean {
  return u.alive && !u.noZoc && !u.marker
    && (u.cls === 'army' || u.cls === 'corps' || u.cls === 'front' || u.cls === 'cluster');
}

/** hex 是否在 side 的敌军 ZOC 内；被闪击单位移动阶段暂失 ZOC（R-16） */
export function inEnemyZoc(state: GameState, data: RulesData, hex: string, side: Side): boolean {
  return zocProjectors(state, data, hex, side).length > 0;
}

/** 投影 ZOC 到 hex 的敌单位集合（被闪击单位暂失 ZOC） */
function zocProjectors(state: GameState, data: RulesData, hex: string, side: Side): UnitInstance[] {
  const p = parseHex(hex);
  if (!p) return [];
  const neighbors = hexNeighbors(p.col, p.row);
  const out: UnitInstance[] = [];
  for (const dir of Object.keys(neighbors) as EdgeSide[]) {
    const n = neighbors[dir]!;
    const key = formatHex(n.col, n.row);
    for (const u of Object.values(state.units)) {
      if (u.side === side || !u.alive || u.hex !== key) continue;
      if (!hasZoc(u)) continue;
      if (u.markers.includes('blitzed')) continue; // 被闪击暂失 ZOC
      out.push(u);
    }
  }
  void data;
  return out;
}

/** 单位当前是否与敌军相邻（战略移动「全程不与敌相邻」判定，工厂格算敌方单位 official R-10） */
export function adjacentToEnemy(state: GameState, hex: string, side: Side): boolean {
  return inEnemyZoc(state, {} as RulesData, hex, side) ||
    Object.values(state.units).some((u) => u.alive && u.hex === hex && u.side !== side);
}

/* ============================== 移动力 ============================== */

/**
 * 单位本回合可用移动力：
 *   基础 = 印面（未转录→占位 research）；雨雪减半（official effects，取整口径 per side）；
 *   上限 3（雨雪，official movementCap）；战略移动 +2（provisional R-10）；缺油 4/3（勘误 R-11）。
 */
export function availableMp(state: GameState, data: RulesData, u: UnitInstance, strategic: boolean): number {
  const eff = data.weather.effects;
  let mp = u.move ?? provisionalMove({ name: u.name, cls: u.cls } as UnitSpec);
  if (u.markers.includes('low-fuel')) {
    mp = u.side === 'axis' ? 4 : 3; // 勘误 IV C4
  }
  if ((eff.movementHalved as readonly string[]).includes(state.weather)) {
    const round = eff.rounding[state.weather as 'rain' | 'snow'][u.side];
    mp = round === 'up' ? Math.ceil(mp / 2) : Math.floor(mp / 2);
    const cap = eff.movementCap.cap; // official：雨雪上限 3
    if ((eff.movementCap.weather as readonly string[]).includes(state.weather)) mp = Math.min(mp, cap);
  }
  if (strategic) mp += 2; // provisional R-10（数值待原文）
  return mp;
}

export interface MoveCheck {
  path: string[];
  strategic: boolean;
}

/**
 * 完整移动合法性（R-08 ZOC 必停 / R-09 跨河惩罚时机 / R-10 战略移动 / R-16 被闪击格 2 倍费用）。
 * 返回 {ok} 或 {ok:false, rule, reason}；rule 为对应勘误/条款编号，供 UI 提示。
 */
export function validateMove(state: GameState, data: RulesData, u: UnitInstance, check: MoveCheck): Legality & { mpLeft?: number; cost?: number } {
  if (u.markers.includes('scattered')) return bad('FR-7', '分散单位本回合不可移动');
  if (u.markers.includes('fortified')) return bad('FR-7/15', '阵地状态单位禁移动');
  const mp = availableMp(state, data, u, check.strategic);
  let used = 0;
  if (check.strategic) {
    // 战略移动：全程不经过敌 ZOC 且不与敌相邻（工厂格算敌方单位），含终点
    for (const h of check.path) {
      if (inEnemyZoc(state, data, h, u.side)) return bad('R-10', `战略移动经过敌 ZOC（${h}）`);
      if (adjacentToEnemyStrategic(state, data, h, u.side)) return bad('R-10', `战略移动贴近敌军（${h}）`);
    }
  }
  for (let i = 1; i < check.path.length; i++) {
    const from = check.path[i - 1]!;
    const to = check.path[i]!;
    const cost = terrainCost(data, to, u, state);
    if (cost === null) return bad('FR-3', `不可进入水面格 ${to}`);
    let c = cost;
    // 被闪击格穿过费用 ×2（official 4.5.1）；敌占格仅当全部守军被闪击才可入（否则拒）
    const enemiesThere = Object.values(state.units).filter((x) => x.alive && x.hex === to && x.side !== u.side && !x.marker);
    if (enemiesThere.length > 0) {
      if (!enemiesThere.every((x) => x.markers.includes('blitzed'))) return bad('R-08', `不可进入敌方占据格 ${to}`);
      c *= 2;
    }
    const isFinal = i === check.path.length - 1;
    const toZoc = zocProjectors(state, data, to, u.side);
    const fromZoc = zocProjectors(state, data, from, u.side);
    const entersZoc = toZoc.length > 0;
    // ZOC 必停：原本不在任何敌 ZOC，第一步进敌 ZOC 必须收尾（official）
    if (toZoc.length > 0 && fromZoc.length === 0 && !isFinal) return bad('R-08', `进入敌 ZOC 必须停止移动（${to}）`);
    // 敌 ZOC 内不得跨入另一敌军的 ZOC（调研口径「不能从同一敌军的 ZOC 内再移入敌 ZOC」）:
    // 本步进入了上一格未覆盖的新敌军 ZOC → 拒绝（原文含糊，provisional 待规则书）
    if (fromZoc.length > 0) {
      const fromIds = new Set(fromZoc.map((x) => x.id));
      if (toZoc.some((x) => !fromIds.has(x.id))) return bad('R-08', `不能从敌 ZOC（${from}）跨入另一敌军的 ZOC（${to}）`);
    }
    // 跨河惩罚仅在「进入敌 ZOC 结束移动」时结算（official R-09）
    if (isFinal && entersZoc && riverBetween(data, from, to, state)) c += 1;
    used += c;
    if (used > mp) return bad('FR-3', `移动力不足（需 ${used}，可用 ${mp}）`);
  }
  // 终点堆叠检查
  const dest = check.path[check.path.length - 1]!;
  const destStack = Object.values(state.units).filter((x) => x.alive && x.hex === dest && x.side === u.side && !x.marker);
  const incomingPoints = stackPoints([u]);
  const existingPoints = stackPoints(destStack.filter((x) => x.id !== u.id));
  const anyArmor = destStack.some((x) => x.armor) || u.armor;
  const limit = onMapStackLimit(anyArmor);
  if (existingPoints + incomingPoints > limit) return bad('R-26', `堆叠超限（${existingPoints + incomingPoints}/${limit}）`);
  return { ok: true, mpLeft: mp - used, cost: used };
}

/** 战略移动贴近判定：终点不得与敌军相邻（工厂格 marker 算敌方） */
function adjacentToEnemyStrategic(state: GameState, data: RulesData, hex: string, side: Side): boolean {
  void data;
  const p = parseHex(hex);
  if (!p) return true;
  const neighbors = hexNeighbors(p.col, p.row);
  for (const dir of Object.keys(neighbors) as EdgeSide[]) {
    const n = neighbors[dir]!;
    const key = formatHex(n.col, n.row);
    if (Object.values(state.units).some((u) => u.alive && u.hex === key && u.side !== side && (hasZoc(u) || u.marker))) return true;
    if (Object.values(state.units).some((u) => u.alive && u.hex === hex && u.side !== side)) return true;
  }
  return false;
}

/** 堆叠计值：战力 + 装甲 +2（R-26 provisional 计值口径；无战力单位按 1） */
export function stackPoints(units: UnitInstance[]): number {
  return units.reduce((s, u) => s + Math.max(1, u.combat ?? 1) + (u.armor ? 2 : 0), 0);
}

/** 图上堆叠上限：含装甲 5、否则 7（official stacking.json） */
export function onMapStackLimit(anyArmor: boolean): number {
  return anyArmor ? 5 : 7;
}

/** 增援登场上限：城镇3/小城4/大城市5/VP7/地图边缘7（official R-26） */
export function deploymentLimit(data: RulesData, hex: string): number | null {
  const h = data.map.hexes[hex];
  if (!h) return null;
  const edge = parseHex(hex)!.col <= 2 || parseHex(hex)!.col >= 39;
  if (edge) return 7;
  const city = h.city;
  if (!city) return 7; // 非城市格不可作为登场格 → 调用处另行限制；此处返回图上上限
  if (city.tier === 'vp') return 7;
  if (city.tier === 'metro') return 5;
  if (city.tier === 'city') return 4;
  if (city.tier === 'town') return 3;
  return 7;
}

/* ============================== 战斗 ============================== */

/** 结算用 CRT 表选择（R-12）：
 *  默认轴A苏B；雨雪 → 轴用 B（official）；守方沼泽 → 轴用 B（official terrain facts）；
 *  第一个冬天（41/42 年冬，回合 7–9 provisional）苏军攻击不在城市中的轴心单位 → 用 A（official 勘误例外）。
 */
export function pickCombatTable(state: GameState, data: RulesData, attacker: Side, defenderHex: string): 'A' | 'B' {
  const defTerrain = hexTerrain(data, defenderHex);
  const inCity = !!data.map.hexes[defenderHex]?.city;
  if (attacker === 'soviet') {
    const winterTurns = [7, 8, 9]; // 1941.12–1942.2 provisional
    if (winterTurns.includes(state.turn) && !inCity) return 'A';
    return 'B';
  }
  if (state.weather === 'rain' || state.weather === 'snow') return 'B';
  if (defTerrain === 'swamp') return 'B'; // 降雪回合沼泽封冻视为平地（上一行已拦截雪）
  return 'A';
}

/** 山地步兵判定（算子名含「山地」provisional） */
export function isMountainInfantry(u: UnitInstance): boolean {
  return u.name.includes('山地');
}

/** 朱可夫修正：苏方参战堆叠含朱可夫 → 比值向苏方偏移一列（official 9.3「左右修正」，方向 provisional 左=利于苏） */
export function zhukovShift(units: UnitInstance[]): boolean {
  return units.some((u) => u.name.includes('朱可夫'));
}

/** 比值列：实际比值向防方取列（official 7.2 STEP FOUR）；朱可夫修正一列；
 *  extraLeft＝天气/跨河等额外左移列数（rewrite 6.4.1/6.4.2/5.6.4，修正累进 7.2 STEP FIVE）。
 *  上限截断由列清单天然实现（7.4.8：超上限取最大列后再修正）。 */
export function pickOddsColumn(
  columns: string[],
  attack: number,
  defense: number,
  zhukov: boolean,
  attackerIsSoviet: boolean,
  extraLeft = 0,
): string {
  const ratio = defense === 0 ? Number.POSITIVE_INFINITY : attack / defense;
  let best = columns[0]!;
  for (const c of columns) {
    const v = parseOdds(c);
    if (v <= ratio) best = c;
  }
  if (zhukov) {
    // 向苏方有利方向移一列
    const idx = columns.indexOf(best);
    const sovietBetter = attackerIsSoviet ? idx + 1 : idx - 1;
    if (sovietBetter >= 0 && sovietBetter < columns.length) best = columns[sovietBetter]!;
  }
  if (extraLeft > 0) {
    const idx = columns.indexOf(best);
    best = columns[Math.max(0, idx - extraLeft)]!;
  }
  return best;
}

function parseOdds(col: string): number {
  const [a, b] = col.split(':').map(Number) as [number, number];
  return a / b;
}

/** 比值低于表最小列 → 自动 AE（rewrite 7.4.7：不足 1:6 不允许进攻，无法避免则开局即 AE） */
export function belowMinOdds(columns: string[], attack: number, defense: number): boolean {
  const ratio = defense === 0 ? Number.POSITIVE_INFINITY : attack / defense;
  return ratio < parseOdds(columns[0]!);
}

/** 步兵类型判定（rewrite 3.4.4：步兵/山地步兵/突击/方面军/装甲步兵；装甲/装甲骑兵除外；
 *  卫戍/工厂/将领/游击/火箭炮等非步兵类型不算） */
export function isInfantryType(u: UnitInstance): boolean {
  if (u.marker || u.combat === null) return false;
  if (u.cls === 'garrison' || u.cls === 'leader' || u.cls === 'guerrilla' || u.cls === 'rocket') return false;
  if (u.name.includes('装甲步兵')) return true; // 装甲步兵兼具两类（rewrite 3.4.4 注）
  return !u.armor;
}

/** DR 城市豁免（rewrite 7.3.1 DR + 转录 §3.5 一致）：守格为大城市/胜利城且守方至少 1 个步兵类型
 *  单位 → 免撤；7.3.6：仍放置分散标记。 */
export function drExempt(data: RulesData, defenders: UnitInstance[]): boolean {
  const hex = defenders[0]?.hex;
  if (!hex) return false;
  const city = data.map.hexes[hex]?.city;
  if (city?.tier !== 'metro' && city?.tier !== 'vp') return false;
  return defenders.some((u) => isInfantryType(u));
}

/** (DR) 城市豁免（rewrite 7.3.1 (DR)）：守格为任意城市（非城镇）且守方至少 1 个步兵类型单位 → 免撤。
 *  ⚠ 转录 §3.5 DRi 记「≥1 非步兵」，与原文「≥1 步兵类型」矛盾——判转录误读（结果越弱豁免应越宽：
 *  DR=大城/胜利城 → (DR)=任意城市，同一授予类型才自洽），以原文为准；冲突登记 m5-audit-report。 */
export function driExempt(data: RulesData, defenders: UnitInstance[]): boolean {
  const hex = defenders[0]?.hex;
  if (!hex) return false;
  const city = data.map.hexes[hex]?.city;
  if (!city || city.tier === 'town') return false;
  return defenders.some((u) => isInfantryType(u));
}

/** 苏联境内大城市/胜利城 hex 清单（rewrite 5.6.2 城防 +1；1941 国境线无地图数据字段 → provisional） */
const SOVIET_SIDE_CITIES = new Set([
  // 苏联胜利城（Appendix I：莫斯科/列宁格勒/基辅/塞瓦斯托波尔/罗斯托夫/斯大林格勒/沃罗涅日/格罗兹尼）
  '1306', '0308', '1816', '3018', '2911', '2804', '2108', '3907',
  // 苏联侧大城市（map.json metro：雅罗斯拉夫尔/斯摩棱斯克/高尔基/图拉/哈尔科夫/第聂伯罗/斯大林诺）
  '1203', '1211', '1501', '1708', '2211', '2414', '2611',
]);

/** 防御战力：山地（official 5.6.3 步兵+1/山地步兵×2，装甲不加）＋堡垒化（official 10.7.5：
 *  装甲/突击不变、德军步兵集团军+2、苏方面军+3、苏第42/62集团军+2、其余步兵类型+1）
 *  ＋苏军步兵于苏联境内大城市/胜利城（official 5.6.2 +1）。 */
export function defenseStrength(data: RulesData, u: UnitInstance): number {
  let c = u.combat ?? 0;
  const hex = u.hex ?? '';
  if (hexTerrain(data, hex) === 'mountain') {
    if (isMountainInfantry(u)) c *= 2;
    else if (isInfantryType(u)) c += 1;
  }
  if (u.markers.includes('fortified')) {
    if (u.side === 'soviet' && u.cls === 'front') c += 3;
    else if (u.side === 'soviet' && u.cls === 'army' && /第\s*42|第\s*62/.test(u.name)) c += 2;
    else if (u.side === 'axis' && u.cls === 'army' && !u.armor) c += 2;
    else if (isInfantryType(u)) c += 1;
  } else {
    const city = data.map.hexes[hex]?.city;
    if (
      u.side === 'soviet' &&
      isInfantryType(u) &&
      (city?.tier === 'metro' || city?.tier === 'vp') &&
      SOVIET_SIDE_CITIES.has(hex)
    ) {
      c += 1;
    }
  }
  return c;
}

/** 进攻战力：攻入山地时步兵类型 +1、山地步兵 ×2（official 5.6.3，per unit） */
export function attackStrength(data: RulesData, u: UnitInstance, defenderHex: string): number {
  let c = u.combat ?? 0;
  if (hexTerrain(data, defenderHex) === 'mountain') {
    if (isMountainInfantry(u)) c *= 2;
    else if (isInfantryType(u)) c += 1;
  }
  return c;
}

/**
 * 战后推进资格（勘误 R-18）：只有装甲与装甲骑兵有资格 2 格推进；装甲步兵/机械化步兵不行。
 */
export function twoHexAdvanceEligible(u: UnitInstance): boolean {
  if (u.name.includes('骑兵')) return u.name.includes('装甲'); // 装甲骑兵有资格，普通骑兵无
  return u.armor && !u.name.includes('步兵'); // 装甲集团军/坦克军有；装甲步兵/机械步兵无
}

/* ============================== 攻击义务 ============================== */

/** 单位免除攻击义务的条件：山地格（official terrain）/ 免除标记 / 阵地状态（official 15.4） */
export function attackExempt(state: GameState, data: RulesData, u: UnitInstance): boolean {
  if (hexTerrain(data, u.hex ?? '') === 'mountain') return true; // official：山地单位免除攻击义务
  if (u.markers.includes('attack-exempt')) return true;
  if (u.markers.includes('fortified')) return true; // official 15.4
  return false;
}

/**
 * 战斗阶段结束时的义务核查（R-17）：每个与敌相邻的己方作战单位必须参与覆盖
 * 其全部相邻敌占格的宣言战斗（发起攻击须攻击相邻全部敌军）；免除单位除外。
 * 返回未履行义务的单位与缺口格。
 */
export function unfulfilledObligations(
  state: GameState,
  data: RulesData,
  pending: { attackerHex: string; defenderHex: string; unitIds: string[] }[],
): { unitId: string; uncoveredHexes: string[] }[] {
  const out: { unitId: string; uncoveredHexes: string[] }[] = [];
  for (const u of Object.values(state.units)) {
    if (u.side !== state.activeSide || !u.alive || u.marker || !u.hex || u.noZoc) continue;
    if (u.cls === 'leader' || u.cls === 'garrison') continue;
    if (attackExempt(state, data, u)) continue;
    const enemyHexes = adjacentEnemyHexes(state, u.hex, u.side);
    if (enemyHexes.length === 0) continue;
    const myCombats = pending.filter((c) => c.unitIds.includes(u.id));
    const covered = new Set(myCombats.map((c) => c.defenderHex));
    const uncovered = enemyHexes.filter((h) => !covered.has(h));
    if (uncovered.length > 0) out.push({ unitId: u.id, uncoveredHexes: uncovered });
  }
  return out;
}

export function adjacentEnemyHexes(state: GameState, hex: string, side: Side): string[] {
  const p = parseHex(hex)!;
  const neighbors = hexNeighbors(p.col, p.row);
  const out: string[] = [];
  for (const dir of Object.keys(neighbors) as EdgeSide[]) {
    const key = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
    if (Object.values(state.units).some((u) => u.alive && u.hex === key && u.side !== side && !u.marker && !u.noZoc)) {
      out.push(key);
    }
  }
  return out;
}

/* ============================== 闪击 / 突破 ============================== */

/** 闪击阈值：A 表 5:1 / B 表 6:1（official 4.5.1）；返回当前判定用的表与阈值 */
export function blitzThreshold(state: GameState, data: RulesData, attacker: Side, defenderHex: string): { table: 'A' | 'B'; ratio: number } {
  const table = pickCombatTable(state, data, attacker, defenderHex);
  return { table, ratio: table === 'A' ? 5 : 6 };
}

/* ============================== 补给 ============================== */

/**
 * 补给判定（机制实现，参数注入）：
 *   BFS 自补给源经「无敌方单位」的格到达单位所在格；距离 ≤ maxLen。
 *   威胁（勘误 V A3b）：敌方单位与路径格相邻且距补给线比补给源更近 → 补给线不成立
 *   （provisional 实现：敌单位相邻任一路径格且敌到该格距离 < 源到该格距离 → 切断）。
 */
export function supplyPath(
  data: RulesData,
  sources: string[],
  targetHex: string,
  enemyHexes: string[],
  maxLen: number,
): string[] | null {
  if (sources.length === 0) return null;
  const prev = new Map<string, string>();
  const dist = new Map<string, number>(sources.map((s) => [s, 0]));
  const queue = [...sources];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === targetHex) break;
    const p = parseHex(cur)!;
    const neighbors = hexNeighbors(p.col, p.row);
    for (const dir of Object.keys(neighbors) as EdgeSide[]) {
      const key = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
      if (!data.map.hexes[key]) continue;
      if (data.map.hexes[key]!.terrain === 'water') continue;
      if (enemyHexes.includes(key)) continue;
      const d = dist.get(cur)! + 1;
      if (d > maxLen) continue;
      if (!dist.has(key)) {
        dist.set(key, d);
        prev.set(key, cur);
        queue.push(key);
      }
    }
  }
  if (!dist.has(targetHex)) return null;
  // 威胁切断：路径上任一格，若有敌单位相邻且敌到该格距离 < 源到该格距离 → 切断
  const path: string[] = [];
  let cur = targetHex;
  while (cur !== undefined) {
    path.unshift(cur);
    cur = prev.get(cur)!;
  }
  for (const h of path) {
    const srcD = dist.get(h)!;
    const p = parseHex(h)!;
    const neighbors = hexNeighbors(p.col, p.row);
    for (const dir of Object.keys(neighbors) as EdgeSide[]) {
      const key = formatHex(neighbors[dir]!.col, neighbors[dir]!.row);
      if (enemyHexes.includes(key)) {
        // 敌到路径格的距离（敌单位所在格与路径格相邻 → 距离按 1 计）
        if (1 < srcD) return null;
      }
    }
  }
  return path;
}

/** 围城补给（勘误 VII B3/C，R-06）：断补单位位于 1941 国境线己方一侧胜利城市内/相邻 →
 *  可抽围城补给，上限 6 堆叠因子（城内单位双倍计）；大城市无围城补给（每回合灭半至清空）。
 *  返回该城可容纳的总堆叠因子数。 */
export function siegeCapacity(data: RulesData, cityHex: string, side: Side): number | null {
  const city = data.map.hexes[cityHex]?.city;
  const vc = data.victoryCities.cities.find((c) => c.hex === cityHex);
  if (!city || !vc) return null; // 大城市（metro）不在胜利城市卡 → 无围城补给
  if (vc.originalSide !== side) return null;
  if (!isOwnSideOf1941Border(cityHex, side)) return null;
  return 6;
}

function isOwnSideOf1941Border(hex: string, side: Side): boolean {
  if (side === 'axis') return true; // provisional：轴心本土侧城市全算
  // 苏方：1941 国境线以东（col >= 10 provisional 近似，待剧本级国境线数据）
  return parseHex(hex)!.col >= 10;
}

/* ============================== SP 与重建 ============================== */

/** 回合栏圈数字（official sp_table） */
export function monthlySp(data: RulesData, turn: number, side: Side): number {
  const row = data.spTable.monthly[turn - 1];
  return row ? row[side] : 0;
}

/**
 * 补员阶段收入（official FR-2/R-25）：
 *   苏联 = 圈数字 + 存活工厂数（工厂 +1/回合，被占即毁 R-03）；
 *   轴心 = 圈数字 + 每控制 2 个苏联大城市 +0.5（累计小数，发放时向下取整入池）。
 */
export function supplyIncome(state: GameState, data: RulesData, side: Side): number {
  let income = monthlySp(data, state.turn, side);
  if (side === 'soviet') {
    if (state.turn > 1) {
      // 官方注记「苏联首回合总计 3 点」与公式（圈数字+工厂数）在 t1 冲突：按官方注记优先，
      // t1 不加工厂收入；原文到手校准（数据冲突已登记）。
      income += Object.values(state.control.factories).filter((v) => v).length;
    }
  } else {
    // 每控制 2 个苏联大城市 +0.5（official FR-2）：苏联大城市 = metro 级且开局苏控
    // （map.json metro 无原属字段，以剧本开局控制为准 provisional）
    const occupied = (state.control.sovietMetros ?? []).filter((hex) => state.control.cities[hex] === 'axis').length;
    income += Math.floor(occupied / 2) * 0.5;
  }
  return income;
}

/** 重建入场合法性（R-04）：城市/城镇/地图边缘；不得进入断补格；散乱进场（当回合不可动） */
export function validateRebuild(state: GameState, data: RulesData, hex: string): Legality {
  const h = data.map.hexes[hex];
  if (!h) return bad('R-04', `格不存在 ${hex}`);
  const city = h.city;
  const edge = parseHex(hex)!.col <= 2 || parseHex(hex)!.col >= 39;
  if (!city && !edge) return bad('R-04', '重建只能进入城市/城镇或地图边缘');
  void state;
  return ok;
}

/* ============================== 胜利判定 ============================== */

/** 年末 VP（official R-20）：14 座胜利城市各 1 分、柏林[0327]/莫斯科[1306] 各 2 分；
 *  ZOCA 澄清（勘误）：处于敌 ZOC 内的城市不计分（即使被己方占据）。 */
export function computeVp(state: GameState, data: RulesData, side: Side): number {
  let vp = 0;
  for (const c of data.victoryCities.cities) {
    if (state.control.cities[c.hex] !== side) continue;
    if (inEnemyZoc(state, data, c.hex, side)) continue; // ZOCA 不计分（勘误）
    vp += c.points ?? 1;
  }
  return vp;
}

/** 年末检测回合（official victory_thresholds） */
export function isVpCheckTurn(data: RulesData, turn: number): boolean {
  return data.victoryThresholds.thresholds.some((t) => t.turn === turn);
}

/* ============================== 特殊规则 ============================== */

/**
 * 匈牙利激活三条件（official R-15/R-21）：
 *   ① 1942 年 4 月（回合 11）自动激活；② 苏军单位入境（进入匈牙利本土城市 provisional=1428 布达佩斯）；
 *   ③ 苏军攻击匈牙利第 2 集团军（宣言战斗含匈牙利单位为守方）。
 *   勘误 IV E1：苏军单位撤入匈牙利即视为激活。
 */
export const HUNGARY_ACTIVATION_TURN = 11;

export function hungaryActivationCheck(
  state: GameState,
  events: { kind: 'soviet-entered-hungary' | 'soviet-attacked-hungary' }[],
): boolean {
  if (state.turn >= HUNGARY_ACTIVATION_TURN) return true;
  if (events.length > 0) return true;
  return state.flags.hungaryActive === true;
}

/** 罗匈互斥检查：返回 true=激活并存（后果待原文，gap 上报不执行） */
export function roHungaryConflict(state: GameState): boolean {
  return state.flags.hungaryActive === true && state.flags.romaniaActive === true;
}

/* ============================== 天气效果辅助 ============================== */

/** 封冻判定：降雪回合沼泽/湖泊封冻视作平地（official terrain other 栏） */
export function isFrozen(state: GameState): boolean {
  return state.weather === 'snow';
}
