/**
 * 浏览器端 rules-data 装载：静态 import 全部官方 JSON → assembleRulesData。
 *
 * 与 Node 端 loadRulesData() 共用同一装配与校验（数据即合同）；数据表版本哈希
 * 供存档/联机握手用（FR-12 前置）。
 */

import crtA from '../rules-data/crt_a.json' with { type: 'json' };
import crtB from '../rules-data/crt_b.json' with { type: 'json' };
import weather from '../rules-data/weather.json' with { type: 'json' };
import victoryCities from '../rules-data/victory_cities.json' with { type: 'json' };
import victoryThresholds from '../rules-data/victory_thresholds.json' with { type: 'json' };
import spTable from '../rules-data/sp_table.json' with { type: 'json' };
import reinforcements from '../rules-data/reinforcements.json' with { type: 'json' };
import terrain from '../rules-data/terrain.json' with { type: 'json' };
import stacking from '../rules-data/stacking.json' with { type: 'json' };
import map from '../rules-data/map.json' with { type: 'json' };
import unitsCatalog from '../rules-data/units_catalog.json' with { type: 'json' };

import s1 from '../rules-data/scenarios/剧本1：巴巴罗萨行动.scenario.json' with { type: 'json' };
import s2 from '../rules-data/scenarios/剧本2：蓝色行动.scenario.json' with { type: 'json' };
import s3 from '../rules-data/scenarios/剧本3：天王星行动.scenario.json' with { type: 'json' };
import s4 from '../rules-data/scenarios/剧本4：堡垒行动.scenario.json' with { type: 'json' };
import s5 from '../rules-data/scenarios/剧本5：巴格拉季昂行动.scenario.json' with { type: 'json' };
import s6 from '../rules-data/scenarios/可选规则：不进行巴尔干作战.scenario.json' with { type: 'json' };
import s7 from '../rules-data/scenarios/巴巴罗萨提前剧本.scenario.json' with { type: 'json' };
import s8 from '../rules-data/scenarios/新增剧本：台风行动.scenario.json' with { type: 'json' };
import s9 from '../rules-data/scenarios/进阶剧本1：巴巴罗萨行动.scenario.json' with { type: 'json' };
import s10 from '../rules-data/scenarios/进阶剧本2：蓝色行动.scenario.json' with { type: 'json' };
import s11 from '../rules-data/scenarios/进阶剧本3：天王星行动.scenario.json' with { type: 'json' };
import s12 from '../rules-data/scenarios/进阶剧本4：堡垒行动.scenario.json' with { type: 'json' };
import s13 from '../rules-data/scenarios/进阶剧本5：巴格拉季昂行动.scenario.json' with { type: 'json' };
import s14 from '../rules-data/scenarios/进阶巴巴罗萨提前剧本.scenario.json' with { type: 'json' };
import s15 from '../rules-data/scenarios/进阶新增剧本：台风行动.scenario.json' with { type: 'json' };
import s16 from '../rules-data/scenarios/选规：提前进行巴巴罗萨.scenario.json' with { type: 'json' };

import { assembleRulesData, type RulesData, type RulesDataFiles, type ScenarioDocument } from '../core/rules-assemble.js';
import { canonicalJson, fnv1a } from '../core/hash.js';

const files: RulesDataFiles = {
  crtA: crtA as unknown as RulesDataFiles['crtA'],
  crtB: crtB as unknown as RulesDataFiles['crtB'],
  weather: weather as unknown as RulesDataFiles['weather'],
  victoryCities: victoryCities as unknown as RulesDataFiles['victoryCities'],
  victoryThresholds: victoryThresholds as unknown as RulesDataFiles['victoryThresholds'],
  spTable: spTable as unknown as RulesDataFiles['spTable'],
  reinforcements: reinforcements as unknown as RulesDataFiles['reinforcements'],
  terrain: terrain as unknown as RulesDataFiles['terrain'],
  stacking: stacking as unknown as RulesDataFiles['stacking'],
  map: map as unknown as RulesDataFiles['map'],
  unitsCatalog: unitsCatalog as unknown as RulesDataFiles['unitsCatalog'],
  scenarios: [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15, s16].map(
    (s) => s as unknown as ScenarioDocument,
  ),
};

let assembled: RulesData | null = null;

/** 装载并校验全部官方数据（浏览器入口；校验失败抛聚合错误）。 */
export function loadRulesDataForBrowser(): RulesData {
  if (!assembled) assembled = assembleRulesData(files);
  return assembled;
}

/** 数据表版本哈希：全部表规范化 JSON 的 FNV-1a（存档记录 + M3 联机握手用）。 */
export function dataVersionHash(data: RulesData): string {
  return fnv1a(canonicalJson({
    crtA: data.crtA,
    crtB: data.crtB,
    weather: data.weather,
    victoryCities: data.victoryCities,
    victoryThresholds: data.victoryThresholds,
    spTable: data.spTable,
    reinforcements: data.reinforcements,
    terrain: data.terrain,
    stacking: data.stacking,
    map: data.map,
    unitsCatalog: data.unitsCatalog,
    scenarioIds: data.scenarios.map((s) => s.id),
  }));
}
