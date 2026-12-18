/**
 * rules-data：Node 端装载入口（fs 读取 → rules-assemble 纯装配）。
 * 浏览器端走 src/app/data.ts 静态 import，两端共用同一装配与校验。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assembleRulesData,
  type CRTDocument,
  type MapDocument,
  type ReinforcementsDocument,
  type RulesData,
  type RulesDataFiles,
  type ScenarioDocument,
  type SpTableDocument,
  type StackingDocument,
  type TerrainDocument,
  type UnitCatalogDocument,
  type VictoryCitiesDocument,
  type VictoryThresholdsDocument,
  type WeatherDocument,
} from './rules-assemble.js';

export * from './rules-assemble.js';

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
  const files: RulesDataFiles = {
    crtA: loadJson<CRTDocument>('crt_a.json'),
    crtB: loadJson<CRTDocument>('crt_b.json'),
    weather: loadJson<WeatherDocument>('weather.json'),
    victoryCities: loadJson<VictoryCitiesDocument>('victory_cities.json'),
    victoryThresholds: loadJson<VictoryThresholdsDocument>('victory_thresholds.json'),
    spTable: loadJson<SpTableDocument>('sp_table.json'),
    reinforcements: loadJson<ReinforcementsDocument>('reinforcements.json'),
    terrain: loadJson<TerrainDocument>('terrain.json'),
    stacking: loadJson<StackingDocument>('stacking.json'),
    map: loadJson<MapDocument>('map.json'),
    unitsCatalog: loadJson<UnitCatalogDocument>('units_catalog.json'),
    scenarios: readdirSync(SCENARIOS_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(SCENARIOS_DIR, f), 'utf-8')) as ScenarioDocument),
  };
  cached = assembleRulesData(files);
  return cached;
}

/** 清除缓存（测试用）。 */
export function resetRulesDataCache(): void {
  cached = null;
}
