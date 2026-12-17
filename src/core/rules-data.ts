/**
 * rules-data：官方规则数据的类型、加载与校验（工程计划 §4）。
 *
 * 数据来源层级（source）：
 *   official-vmod    —— vmod 官方资产转录（辅助卡/回合记录表/.vsav 剧本），双卡交叉验证
 *   official-rulebook —— 规则书原文（到手后逐条升级）
 *   provisional      —— 转录 ⚠ 项/推断项，UI 调试角标保留
 *   research         —— 调研报告 02 公开汇编口径（占位，官方化前使用）
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { areAdjacent, EDGE_SIDES, parseHex, type EdgeSide } from './hex.js';

export type SourceTier =
  | 'official-vmod'
  | 'official-rulebook'
  | 'provisional'
  | 'research';

export interface Meta {
  source: SourceTier;
  sourceRef: string;
  notes?: string;
}

/* ---------------------------------- CRT ---------------------------------- */

/**
 * 战果代码。复合码以 '+' 连接（DRi+AL / DR+AL）；'-' 为无效；'DR*' 属进阶强袭表。
 */
export const COMBAT_RESULT_CODES = [
  'DE', 'DX', 'DR', 'DRi', 'DD', 'TX', 'AE', 'EX', '2X', 'AL', 'DR*',
  'DRi+AL', 'DR+AL', '-',
] as const;
export type CombatResultCode = (typeof COMBAT_RESULT_CODES)[number];

export interface CRTDocument {
  id: 'crt_a' | 'crt_b';
  meta: Meta;
  /** 比值列，从最差（1:6）到最好（7:1 / 9:1） */
  columns: string[];
  /** 骰点 → 各比值列战果 */
  rows: Record<string, string[]>;
  bounds: {
    minOdds: string;
    maxOdds: string;
    belowMinResult: 'AE';
    noAttackBelowMin: boolean;
  };
}

/* --------------------------------- 天气 ---------------------------------- */

export type Weather = 'clear' | 'rain' | 'snow';

export interface WeatherTransition {
  /** 触发月（01-12） */
  month: string;
  fromWeather: Weather;
  /** 骰点 → 新天气；null = 无骰直转 */
  rolls: Record<string, Weather> | null;
  to?: Weather;
  toMonth: string;
  confidence: 'official' | 'provisional';
  note?: string;
}

export interface WeatherException {
  id: string;
  text: string;
  confidence: SourceTier;
}

/** 转录缺口：变动月的判定来源缺失，待规则书/裁切复核后转正式转移项 */
export interface WeatherGap {
  id: string;
  month: string;
  question: string;
  confidence: SourceTier;
}

export interface WeatherDocument {
  id: 'weather';
  meta: Meta;
  fixedMonths: Partial<Record<Weather, string[]>>;
  variableMonths: string[];
  transitions: WeatherTransition[];
  gaps: WeatherGap[];
  effects: {
    movementHalved: Weather[];
    rounding: Record<'rain' | 'snow', { soviet: 'up' | 'down'; axis: 'up' | 'down' }>;
    movementCap: { weather: Weather[]; cap: number; includesStrategicMove: boolean };
    crtOverride: { weather: Weather[]; useTable: 'A' | 'B' };
    exceptions: WeatherException[];
  };
}

/* ------------------------------ 胜利条件 ---------------------------------- */

export interface VictoryCity {
  name: string;
  hex: string;
  originalSide: 'axis' | 'soviet';
  points: 1 | 2;
}

export interface VictoryCitiesDocument {
  id: 'victory_cities';
  meta: Meta;
  cities: VictoryCity[];
}

export interface VictoryThreshold {
  turn: number;
  year: number;
  month: number;
  axis: number;
  soviet: number;
}

export interface VictoryThresholdsDocument {
  id: 'victory_thresholds';
  meta: Meta;
  thresholds: VictoryThreshold[];
}

/* -------------------------------- 补员点 --------------------------------- */

export interface SpMonth {
  turn: number;
  year: number;
  month: number;
  axis: number;
  soviet: number;
  note?: string;
}

export interface SpTableDocument {
  id: 'sp_table';
  meta: Meta;
  monthly: SpMonth[];
}

/* ------------------------------- 算子目录 --------------------------------- */

export interface UnitCatalogEntry {
  gpid: string;
  entryName: string;
  /** VASSAL 窗口分组路径（如 ['基础规则','德军算子']） */
  groupPath: string[];
  prototypes: string[];
  layerImages: string[];
}

export interface UnitCatalogDocument {
  id: 'units_catalog';
  meta: Meta;
  prototypeNames: string[];
  units: UnitCatalogEntry[];
  count: number;
}

/* ------------------------------- 地形 ------------------------------------- */

export interface TerrainRow {
  id: string;
  name: string;
  nameEn?: string;
  movement: string[];
  combat: string[];
  other: string[];
  facts: Record<string, unknown>;
}

export interface TerrainDocument {
  id: 'terrain';
  meta: Meta;
  hexTerrain: TerrainRow[];
  edgeTerrain: TerrainRow[];
  annotations: { id: string; text: string }[];
}

export interface StackingDocument {
  id: 'stacking';
  meta: Meta;
  maxStackPoints: number;
  maxArmorStackPoints: number;
  checkPoints: string[];
  deploymentExemptFromExistingStack: boolean;
}

/* --------------------------------- 地图 ----------------------------------- */

export type HexTerrain = 'clear' | 'water' | 'swamp' | 'mountain';
/** 城市分档：vp=胜利点城（堆叠7） metro=大城市（5） city=小城市（4） town=城镇（3） */
export type CityTier = 'vp' | 'metro' | 'city' | 'town';

export interface MapCity {
  name: string;
  tier: CityTier;
  /** 胜利点分值（仅 tier=vp） */
  vp?: 1 | 2;
  factory?: boolean;
  /** vmod「顿涅茨克」marker 位于罗斯托夫格：工厂旗待规则书核验 */
  factoryProvisional?: boolean;
  port?: boolean;
  oil?: boolean;
}

export interface MapHex {
  terrain: HexTerrain;
  city?: MapCity;
  source: string;
}

/** 河流格边 [hexA, hexB, side]：side 是从 hexA 看 hexB 的方向；两端各自存储视为同一条 */
export type RiverEdge = [string, string, EdgeSide];

/** 湖岸/海岸边 [hexA, hexB]（恰一端为 water 格），化雪/两栖规则用 */
export type ShoreEdge = [string, string];

export interface MapDocument {
  id: 'map';
  meta: Meta & {
    grid: { x0: number; y0: number; dx: number; dy: number; oddColShiftRows: number; note: string };
    terrainSource: string;
    citySource: string;
    riverSource: string;
    notes: string[];
  };
  hexes: Record<string, MapHex>;
  riverEdges: RiverEdge[];
  lakeEdges: ShoreEdge[];
  frozenEdges: ShoreEdge[];
  stalinLine: ShoreEdge[];
  supplySources: { axis: string[]; soviet: string[] };
}

/* ------------------------------- 增援标记 --------------------------------- */

export type ReinforcementSide = 'axis' | 'soviet' | 'minor';
export type ReinforcementKind = 'reinforce' | 'withdraw' | 'rebuild';

export interface ReinforcementMarker {
  turn: number;
  year: number;
  month: number;
  side: ReinforcementSide;
  kind: ReinforcementKind;
  confidence: SourceTier;
}

export interface ReinforcementsDocument {
  id: 'reinforcements';
  meta: Meta;
  markers: ReinforcementMarker[];
  gaps: { id: string; question: string; confidence: SourceTier }[];
}

/* -------------------------------- 剧本 ----------------------------------- */

export interface ScenarioUnit {
  gpid: string;
  name: string;
  /** 印刷六角编号（如 '1306'）；六角印刷区之外（面板/边沿标记）为 null */
  hex: string | null;
  px: [number, number];
  stackSize: number;
}

export interface ScenarioDocument {
  id: string;
  source: SourceTier;
  sourceRef: string;
  gridCalibration: {
    colOff: number; rowOff: number; y0: number; delta: number;
    dx: number; dy: number; x0: number;
  };
  /** 剧本官方初始全局属性（含各阵营城市分数初始值） */
  globalProperties: Record<string, string>;
  unitCount: number;
  units: ScenarioUnit[];
}

/* ------------------------------- 数据包 ---------------------------------- */

export interface RulesData {
  crtA: CRTDocument;
  crtB: CRTDocument;
  weather: WeatherDocument;
  victoryCities: VictoryCitiesDocument;
  victoryThresholds: VictoryThresholdsDocument;
  spTable: SpTableDocument;
  reinforcements: ReinforcementsDocument;
  terrain: TerrainDocument;
  stacking: StackingDocument;
  map: MapDocument;
  unitsCatalog: UnitCatalogDocument;
  scenarios: ScenarioDocument[];
}

/* ------------------------------- 校验器 ---------------------------------- */

export function validateCrt(doc: CRTDocument): string[] {
  const errs: string[] = [];
  const n = doc.columns.length;
  for (const [die, cells] of Object.entries(doc.rows)) {
    const d = Number(die);
    if (!(d >= 1 && d <= 6)) errs.push(`crt ${doc.id}: 骰点行 ${die} 越界`);
    if (cells.length !== n) errs.push(`crt ${doc.id}: 骰点 ${die} 行列数 ${cells.length} ≠ ${n}`);
    for (const cell of cells) {
      if (!COMBAT_RESULT_CODES.includes(cell as CombatResultCode)) {
        errs.push(`crt ${doc.id}: 骰点 ${die} 含未知战果码 ${cell}`);
      }
    }
  }
  if (doc.bounds.maxOdds !== doc.columns[doc.columns.length - 1]) {
    errs.push(`crt ${doc.id}: bounds.maxOdds 与末列不一致`);
  }
  // 结构不变式：每行一旦出现 DE，其右侧必全为 DE（守灭后无更差战果）
  for (const [die, cells] of Object.entries(doc.rows)) {
    let sawDe = false;
    for (const cell of cells) {
      if (cell === 'DE') sawDe = true;
      else if (sawDe) errs.push(`crt ${doc.id}: 骰点 ${die} DE 之右出现 ${cell}`);
    }
  }
  return errs;
}

export function validateWeather(doc: WeatherDocument): string[] {
  const errs: string[] = [];
  const varMonths = new Set(doc.variableMonths);
  const fixedAll = Object.values(doc.fixedMonths).flat();
  if (fixedAll.some((m) => varMonths.has(m))) {
    errs.push('weather: 固定月与变动月重叠');
  }
  const fixedWeather = new Map<string, Weather>();
  for (const [w, months] of Object.entries(doc.fixedMonths)) {
    for (const m of months ?? []) fixedWeather.set(m, w as Weather);
  }
  const targeted = new Set<string>();
  for (const tr of doc.transitions) {
    const label = `${tr.month}(${tr.fromWeather})→${tr.toMonth}`;
    if (fixedWeather.has(tr.toMonth)) {
      errs.push(`weather: ${label} 目标月 ${tr.toMonth} 是固定天气月，无需判定`);
    } else if (!varMonths.has(tr.toMonth)) {
      errs.push(`weather: ${label} 目标月 ${tr.toMonth} 不在变动月清单`);
    }
    targeted.add(tr.toMonth);
    const fixedFrom = fixedWeather.get(tr.month);
    if (fixedFrom && fixedFrom !== tr.fromWeather) {
      errs.push(`weather: ${label} 触发月固定天气 ${fixedFrom} 与 fromWeather ${tr.fromWeather} 不符`);
    }
    if (tr.rolls) {
      for (const [k, v] of Object.entries(tr.rolls)) {
        const d = Number(k);
        if (!(d >= 1 && d <= 6)) errs.push(`weather: ${label} 骰点 ${k} 越界`);
        if (!['clear', 'rain', 'snow'].includes(v)) errs.push(`weather: ${label} 未知天气 ${v}`);
      }
      if (Object.keys(tr.rolls).length !== 6) {
        errs.push(`weather: ${label} 骰点分支数 ≠ 6`);
      }
    } else if (!tr.to) {
      errs.push(`weather: ${label} 无骰点也无直转目标`);
    } else if (!['clear', 'rain', 'snow'].includes(tr.to)) {
      errs.push(`weather: ${label} 直转目标天气非法`);
    }
  }
  const gapMonths = new Set(doc.gaps.map((g) => g.month));
  for (const m of varMonths) {
    if (!targeted.has(m) && !gapMonths.has(m)) {
      errs.push(`weather: 变动月 ${m} 无天气判定来源（转移或缺口）`);
    }
  }
  return errs;
}

export function validateVictory(
  cities: VictoryCitiesDocument,
  thresholds: VictoryThresholdsDocument,
  spTable: SpTableDocument,
): string[] {
  const errs: string[] = [];
  if (cities.cities.length !== 14) errs.push('victory_cities: 城市数 ≠ 14');
  const total = cities.cities.reduce((s, c) => s + c.points, 0);
  if (total !== 16) errs.push(`victory_cities: 总分 ${total} ≠ 16（轴心侧 7 + 苏侧 9）`);
  const axisTotal = cities.cities.filter((c) => c.originalSide === 'axis').reduce((s, c) => s + c.points, 0);
  const sovietTotal = cities.cities.filter((c) => c.originalSide === 'soviet').reduce((s, c) => s + c.points, 0);
  if (axisTotal !== 7) errs.push(`victory_cities: 轴心侧分值 ${axisTotal} ≠ 7`);
  if (sovietTotal !== 9) errs.push(`victory_cities: 苏侧分值 ${sovietTotal} ≠ 9`);
  // 阈值回合必须是 12 月回合或回合 48，且与 SP 表存在
  const turns = new Set(spTable.monthly.map((m) => m.turn));
  for (const th of thresholds.thresholds) {
    if (!turns.has(th.turn)) errs.push(`victory_thresholds: 回合 ${th.turn} 不在日历`);
    if (th.month !== 12 && th.turn !== 48) errs.push(`victory_thresholds: 回合 ${th.turn} 非 12 月/终局`);
    const cal = spTable.monthly.find((m) => m.turn === th.turn);
    if (cal && (cal.month !== th.month || cal.year !== th.year)) {
      errs.push(`victory_thresholds: 回合 ${th.turn} 年月与日历不符`);
    }
  }
  return errs;
}

export function validateSpTable(doc: SpTableDocument): string[] {
  const errs: string[] = [];
  if (doc.monthly.length !== 48) errs.push('sp_table: 回合数 ≠ 48');
  doc.monthly.forEach((m, i) => {
    if (m.turn !== i + 1) errs.push(`sp_table: 第 ${i} 行回合号 ${m.turn} 非连续`);
  });
  const t1 = doc.monthly[0];
  if (t1 && (t1.axis !== 0 || t1.soviet !== 3)) {
    errs.push('sp_table: 回合 1 应为 轴心 0 / 苏联 3');
  }
  const t48 = doc.monthly[47];
  if (t48 && (t48.year !== 1945 || t48.month !== 5)) {
    errs.push('sp_table: 回合 48 应为 1945.5');
  }
  return errs;
}

export function validateTerrain(doc: TerrainDocument): string[] {
  const errs: string[] = [];
  const ids = new Set<string>();
  for (const row of [...doc.hexTerrain, ...doc.edgeTerrain]) {
    if (ids.has(row.id)) errs.push(`terrain: 地形 id ${row.id} 重复`);
    ids.add(row.id);
    if (row.movement.length === 0) errs.push(`terrain: ${row.id} 缺移动影响`);
  }
  const clear = doc.hexTerrain.find((r) => r.id === 'clear');
  if (!clear || clear.facts['moveCost'] !== 1) errs.push('terrain: 平地基础进入费用应为 1');
  if (doc.annotations.length === 0) errs.push('terrain: 注释区为空');
  return errs;
}

export function validateStacking(doc: StackingDocument): string[] {
  const errs: string[] = [];
  if (doc.maxArmorStackPoints <= 0 || doc.maxStackPoints < doc.maxArmorStackPoints) {
    errs.push('stacking: 装甲堆叠上限应 ≤ 总堆叠上限且为正');
  }
  return errs;
}

export function validateReinforcements(
  doc: ReinforcementsDocument,
  calendar: SpMonth[],
): string[] {
  const errs: string[] = [];
  const byTurn = new Map(calendar.map((m) => [m.turn, m]));
  const seen = new Set<string>();
  for (const mk of doc.markers) {
    const key = `${mk.turn}/${mk.side}/${mk.kind}`;
    if (seen.has(key)) errs.push(`reinforcements: 标记 ${key} 重复`);
    seen.add(key);
    if (!(mk.turn >= 1 && mk.turn <= 48)) errs.push(`reinforcements: 回合 ${mk.turn} 越界`);
    const cal = byTurn.get(mk.turn);
    if (cal && (cal.year !== mk.year || cal.month !== mk.month)) {
      errs.push(`reinforcements: 回合 ${mk.turn} 年月与日历不符`);
    }
    if (!['axis', 'soviet', 'minor'].includes(mk.side)) errs.push(`reinforcements: 未知阵营 ${mk.side}`);
    if (!['reinforce', 'withdraw', 'rebuild'].includes(mk.kind)) errs.push(`reinforcements: 未知类型 ${mk.kind}`);
  }
  return errs;
}

export function validateMap(doc: MapDocument, victory: VictoryCitiesDocument): string[] {
  const errs: string[] = [];
  // 有效区 = col 01-40 × row 01-31（row 32-33 出图、面板区不含格）
  const expected = 40 * 31;
  if (Object.keys(doc.hexes).length !== expected) {
    errs.push(`map: 格数 ${Object.keys(doc.hexes).length} ≠ ${expected}`);
  }
  for (const [hex, h] of Object.entries(doc.hexes)) {
    if (!parseHex(hex)) errs.push(`map: 格号 ${hex} 非法`);
    if (!['clear', 'water', 'swamp', 'mountain'].includes(h.terrain)) {
      errs.push(`map: ${hex} 未知地形 ${h.terrain}`);
    }
    if (h.city) {
      const c = h.city;
      if (!['vp', 'metro', 'city', 'town'].includes(c.tier)) errs.push(`map: ${hex} 未知城市分档 ${c.tier}`);
      if (c.tier === 'vp' && !c.vp) errs.push(`map: ${hex} vp 城缺分值`);
      if (c.tier !== 'vp' && c.vp) errs.push(`map: ${hex} 非 vp 城带分值`);
    }
  }
  // 与官方辅助卡交叉：14 座 VP 城的格号/分值/归属必须一致
  for (const vc of victory.cities) {
    const mh = doc.hexes[vc.hex]?.city;
    if (!mh) {
      errs.push(`map: VP 城 ${vc.name}(${vc.hex}) 在地图上缺失`);
      continue;
    }
    if (mh.tier !== 'vp') errs.push(`map: ${vc.hex} ${vc.name} 应为 vp 分档，实为 ${mh.tier}`);
    if (mh.vp !== vc.points) errs.push(`map: ${vc.hex} ${vc.name} 分值 ${mh.vp} ≠ ${vc.points}`);
  }
  const vpCount = Object.values(doc.hexes).filter((h) => h.city?.tier === 'vp').length;
  if (vpCount !== victory.cities.length) {
    errs.push(`map: vp 城数 ${vpCount} ≠ 辅助卡 ${victory.cities.length}`);
  }
  const factories = Object.entries(doc.hexes).filter(([, h]) => h.city?.factory);
  if (factories.length !== 9) errs.push(`map: 工厂城数 ${factories.length} ≠ 9`);
  // 河边：格式/相邻/去重
  const seen = new Set<string>();
  for (const [a, b, side] of doc.riverEdges) {
    if (!parseHex(a) || !parseHex(b)) {
      errs.push(`map: 河边 ${a}-${b} 格号非法`);
      continue;
    }
    if (!EDGE_SIDES.includes(side)) errs.push(`map: 河边 ${a}-${b} 非法边向 ${side}`);
    if (areAdjacent(a, b) !== side) errs.push(`map: 河边 ${a}-${b}(${side}) 与邻接映射不符`);
    const key = [a, b].sort().join('-');
    if (seen.has(key)) errs.push(`map: 河边 ${key} 重复`);
    seen.add(key);
    const ta = doc.hexes[a]?.terrain;
    const tb = doc.hexes[b]?.terrain;
    if (ta === 'water' || tb === 'water') errs.push(`map: 河边 ${a}-${b} 端点为水面格`);
  }
  // 湖岸：恰一端 water
  const seenShore = new Set<string>();
  for (const [a, b] of [...doc.lakeEdges, ...doc.frozenEdges, ...doc.stalinLine]) {
    if (!parseHex(a) || !parseHex(b)) {
      errs.push(`map: 岸边 ${a}-${b} 格号非法`);
      continue;
    }
    if (!areAdjacent(a, b)) errs.push(`map: 岸边 ${a}-${b} 不相邻`);
    const key = [a, b].sort().join('-');
    if (seenShore.has(key)) errs.push(`map: 岸边 ${key} 重复`);
    seenShore.add(key);
  }
  for (const [a, b] of doc.lakeEdges) {
    const ta = doc.hexes[a]?.terrain;
    const tb = doc.hexes[b]?.terrain;
    if ((ta === 'water') === (tb === 'water')) errs.push(`map: 湖岸 ${a}-${b} 两端水体属性相同`);
  }
  for (const s of doc.supplySources.axis) {
    if (!doc.hexes[s]) errs.push(`map: 轴心补给源 ${s} 不在地图`);
  }
  for (const s of doc.supplySources.soviet) {
    if (!doc.hexes[s]) errs.push(`map: 苏联补给源 ${s} 不在地图`);
  }
  return errs;
}

export function validateScenario(doc: ScenarioDocument): string[] {
  const errs: string[] = [];
  if (doc.unitCount !== doc.units.length) errs.push(`scenario ${doc.id}: unitCount 与 units 数不一致`);
  for (const u of doc.units) {
    if (u.hex !== null && !/^\d{4}$/.test(u.hex)) {
      errs.push(`scenario ${doc.id}: ${u.name} 六角号 ${u.hex} 格式非法`);
    }
  }
  return errs;
}

/* ------------------------------- 加载器 ---------------------------------- */

const HERE = dirname(fileURLToPath(import.meta.url));
export const RULES_DATA_DIR = join(HERE, '..', 'rules-data');
const SCENARIOS_DIR = join(RULES_DATA_DIR, 'scenarios');

function loadJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(RULES_DATA_DIR, file), 'utf-8')) as T;
}

let cached: RulesData | null = null;

/** 加载全部 rules-data 并跑校验；任何校验错误直接抛出（数据即合同）。 */
export function loadRulesData(): RulesData {
  if (cached) return cached;
  const crtA = loadJson<CRTDocument>('crt_a.json');
  const crtB = loadJson<CRTDocument>('crt_b.json');
  const weather = loadJson<WeatherDocument>('weather.json');
  const victoryCities = loadJson<VictoryCitiesDocument>('victory_cities.json');
  const victoryThresholds = loadJson<VictoryThresholdsDocument>('victory_thresholds.json');
  const spTable = loadJson<SpTableDocument>('sp_table.json');
  const reinforcements = loadJson<ReinforcementsDocument>('reinforcements.json');
  const terrain = loadJson<TerrainDocument>('terrain.json');
  const stacking = loadJson<StackingDocument>('stacking.json');
  const map = loadJson<MapDocument>('map.json');
  const unitsCatalog = loadJson<UnitCatalogDocument>('units_catalog.json');

  const scenarios: ScenarioDocument[] = readdirSync(SCENARIOS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(SCENARIOS_DIR, f), 'utf-8')) as ScenarioDocument);

  const errs = [
    ...validateCrt(crtA),
    ...validateCrt(crtB),
    ...validateWeather(weather),
    ...validateVictory(victoryCities, victoryThresholds, spTable),
    ...validateSpTable(spTable),
    ...validateReinforcements(reinforcements, spTable.monthly),
    ...validateTerrain(terrain),
    ...validateStacking(stacking),
    ...validateMap(map, victoryCities),
    ...scenarios.flatMap(validateScenario),
  ];
  if (errs.length) {
    throw new Error(`rules-data 校验失败：\n${errs.join('\n')}`);
  }

  cached = {
    crtA,
    crtB,
    weather,
    victoryCities,
    victoryThresholds,
    spTable,
    reinforcements,
    terrain,
    stacking,
    map,
    unitsCatalog,
    scenarios,
  };
  return cached;
}

/** 清除缓存（测试用）。 */
export function resetRulesDataCache(): void {
  cached = null;
}

/** CRT 查表：比值列 + 骰点 → 战果码。超出上限截到末列；低于下限 → 'AE'。 */
export function lookupCrt(doc: CRTDocument, oddsColumn: string, die: number): CombatResultCode | 'AE' {
  if (die < 1 || die > 6) throw new Error(`骰点越界: ${die}`);
  const row = doc.rows[String(die)];
  if (!row) throw new Error(`骰点行缺失: ${die}`);
  const idx = doc.columns.indexOf(oddsColumn);
  if (idx >= 0) return row[idx] as CombatResultCode;
  const maxIdx = doc.columns.length - 1;
  const maxOdds = doc.columns[maxIdx];
  if (maxOdds === undefined) throw new Error(`crt ${doc.id}: 空表`);
  return isOddsAbove(oddsColumn, maxOdds) ? (row[maxIdx] as CombatResultCode) : 'AE';
}

function isOddsAbove(a: string, b: string): boolean {
  return parseOdds(a) - parseOdds(b) > 1e-9;
}

/** "3:2" → 1.5 */
export function parseOdds(s: string): number {
  const parts = s.split(':');
  if (parts.length !== 2) throw new Error(`比值格式非法: ${s}`);
  const att = Number(parts[0]);
  const def = Number(parts[1]);
  if (!Number.isFinite(att) || !Number.isFinite(def) || def === 0) throw new Error(`比值格式非法: ${s}`);
  return att / def;
}
