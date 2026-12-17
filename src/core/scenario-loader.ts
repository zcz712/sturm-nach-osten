/**
 * 剧本装载：scenario.json（vsav 提取）→ GameState 初始态。
 *
 * 装载规则：
 *   - 单位：name + hex → UnitInstance（marker 类不参与战斗堆叠，仍入 units 表保 id 稳定）
 *   - 战力：名字与 units_catalog.entryName 匹配 → prototypes『X战力』；未匹配 unresolved
 *   - 控制：VP 城=辅助卡 originalSide；其余城市按初始摆位（该城有己方单位→己控，双方都无→
 *     按 1941.6 战线近似 provisional）
 *   - 工厂：map.json factory 格全部存活
 *   - 全局属性：剧本 globalProperties（轴心国城市分数=7 / 苏联城市分数=9）
 */

import type { GameState, UnitId, UnitInstance } from './state.js';
import { initialControl, type ControlState } from './state.js';
import { makeUnitSpec, type Side } from './unit-spec.js';
import type { RulesData, ScenarioDocument } from './rules-data.js';

export interface LoadOptions {
  /** RNG 种子（默认固定，回放可重现） */
  seed?: number;
  /** 初始回合（默认 1） */
  turn?: number;
  /** 初始天气（默认晴） */
  weather?: GameState['weather'];
}

export function loadScenario(
  data: RulesData,
  scenario: ScenarioDocument,
  opts: LoadOptions = {},
): GameState {
  const victorySide = new Map<string, Side>(
    data.victoryCities.cities.map((c) => [c.hex, c.originalSide]),
  );
  const control: ControlState = initialControl(data.map, victorySide);

  // 推断非 VP 城市初始控制：第一层 = 摆位（该城有己方单位）；第二层 = 1941.6 战线近似
  const cityHexes = Object.entries(data.map.hexes)
    .filter(([, h]) => h.city)
    .map(([hex]) => hex);
  const hexSideVote = new Map<string, Set<Side>>();
  for (const u of scenario.units) {
    if (u.hex === null) continue;
    const side = inferUnitSide(u.name);
    if (!side) continue;
    if (!hexSideVote.has(u.hex)) hexSideVote.set(u.hex, new Set());
    hexSideVote.get(u.hex)!.add(side);
  }
  for (const hex of cityHexes) {
    if (control.cities[hex]) continue;
    const votes = hexSideVote.get(hex);
    if (votes?.size === 1) {
      control.cities[hex] = [...votes][0]!;
    } else if (votes?.size === 2) {
      // 同城双方单位（开局不应出现）：苏控 provisional
      control.cities[hex] = 'soviet';
    } else if (AXIS_START_1941.has(hex)) {
      control.cities[hex] = 'axis';
    }
    // 双方都无且不在战线集合：保持缺失（引擎查不到视为苏控，M1-rules 定语义）
  }

  // 苏方大城市清单（metro 级且开局苏控）：轴心 SP +0.5/每2城 计数用
  control.sovietMetros = cityHexes.filter((hex) => data.map.hexes[hex]?.city?.tier === 'metro' && control.cities[hex] === 'soviet');

  // 单位实例
  const units: Record<UnitId, UnitInstance> = {};
  let seq = 0;
  for (const u of scenario.units) {
    const spec = makeUnitSpec(u.name, data);
    const id = `U${String(++seq).padStart(4, '0')}`;
    units[id] = {
      id,
      name: u.name,
      side: spec.side,
      cls: spec.cls,
      combat: spec.combat,
      move: spec.move,
      largeScale: spec.largeScale,
      armor: spec.armor,
      noZoc: spec.noZoc,
      marker: spec.marker,
      hex: u.hex,
      markers: [],
      alive: true,
    };
  }

  // 全局属性 → VP 初始（轴心国城市分数 7 / 苏联城市分数 9 官方）
  const vp = { axis: 0, soviet: 0 };
  for (const [k, v] of Object.entries(scenario.globalProperties)) {
    if (k === '轴心国城市分数') vp.axis = Number(v);
    if (k === '苏联城市分数') vp.soviet = Number(v);
  }

  const state: GameState = {
    turn: opts.turn ?? 1,
    phase: 'supply',
    activeSide: 'axis',
    weather: opts.weather ?? 'clear',
    rng: { seed: opts.seed ?? 19410622, calls: 0 },
    units,
    control,
    sp: { axis: 0, soviet: 0 },
    vp,
    flags: {},
    pendingCombats: [],
    combatsResolved: 0,
  };
  return state;
}

/** 从算子名推断阵营（与 unit-spec.sideOf 一致；供控制推断复用） */
function inferUnitSide(name: string): Side | null {
  const axisHints = ['德国', '德军', '轴心', '罗马尼亚', '匈牙利', '意大利', '曼施坦因', '古德里安', '克鲁格', '莫德尔'];
  const sovietHints = ['苏联', '苏军', '近卫', '朱可夫', '华西列夫斯基', '科涅夫', '罗科索夫斯基', '铁木辛哥'];
  if (axisHints.some((h) => name.includes(h))) return 'axis';
  if (sovietHints.some((h) => name.includes(h))) return 'soviet';
  if (/^(KV|BA|DO|GO|MS|Ms|Od|OS|PL|WE)\s*[集群]/.test(name)) return 'soviet';
  return null;
}

/** 从 rules-data 按剧本名取剧本文档（找不到抛错） */
export function scenarioByName(data: RulesData, name: string): ScenarioDocument {
  const doc = data.scenarios.find((s) => s.id === name);
  if (!doc) throw new Error(`剧本不存在: ${name}`);
  return doc;
}

/**
 * 1941.6.22 轴心初始控制城市（provisional 近似，待剧本级控制面精化）：
 * 德国本土/波兰占领区/东普鲁士/波罗的海三国/罗马尼亚/匈牙利/保加利亚及其占领城。
 */
const AXIS_START_1941: ReadonlySet<string> = new Set([
  '0225', '0325', '0422', '0522', '0520', '0516', '0416', '0418', '0317',
  '0528', '0429', '0228', '0729', '1130', '1430', '1428',
  '0922', '0924', '0525', '1125', '1126', '1122', '1023', '1029', '0927',
  '0916', '0717', '0721', '0312', '0513', '0413', '0517', '0718',
  '2425', '2325', '2323', '2624',
  '2222', '2121', '1723',
  '2630', '2729', '1730',
  '0920', '1120', '1320', '1420',
  '1520', '1718', '1719',
]);
