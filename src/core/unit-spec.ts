/**
 * 算子档案：从算子名 + units_catalog 原型解析单位规格。
 *
 * 规则只实现一次：状态模型/规则引擎/AI 共用同一份 UnitSpec，不各自解析。
 *
 * 数据来源：
 *   - 算子名（剧本 vsav 提取，PieceSlot 修复后 94.7% 与目录条目同名）
 *   - units_catalog.json 的 prototypes（『德军4战力』→ 战力 4，official-vmod）
 *   - 移动力印在算子上，尚未转录（规则书到手补）——move=null 表示未转录，
 *     provisional 表仅用于测试占位（research 档）。
 */

import type { RulesData } from './rules-data.js';

export type Side = 'axis' | 'soviet';

/** 单位类别（从算子名解析；marker 为非战斗单位） */
export type UnitClass =
  | 'army'        // 集团军（步兵/坦克/突击/装甲集团军）
  | 'corps'       // 军（步兵/坦克/山地/机械化军）
  | 'front'       // 方面军（1942+，大规模）
  | 'cluster'     // 机械/骑兵集群（KV/BA/DO/GO/MS/Ms/Od/OS/PL/WE）
  | 'garrison'    // 城市/工厂卫戍部队（No ZOC）
  | 'leader'      // 将领标记（No ZOC）
  | 'guerrilla'   // 游击队
  | 'rocket'      // 火箭炮
  | 'marker';     // 其他标记（工厂格/制海权/冰冻线/补员点/城市分数标记等）

export interface UnitSpec {
  name: string;
  side: Side;
  cls: UnitClass;
  /** 战力（prototypes『X战力』解析；marker=null） */
  combat: number | null;
  /** 基础移动力（算子印面数值，未转录=null；缺油裁决轴4/苏3） */
  move: number | null;
  /** 大规模单位（集团军/方面军；可翻面、遣散战力-1（大规模-2）） */
  largeScale: boolean;
  /** 装甲/坦克/机械化/摩托（地形进山 2MP、战后推进 2 格资格、冬季例外判定） */
  armor: boolean;
  /** No ZOC（卫戍/将领/工厂格） */
  noZoc: boolean;
  /** 非战斗标记（不参与堆叠战力/ZOC/战斗） */
  marker: boolean;
  /** 目录匹配未果（provisional：战力未知） */
  unresolved: boolean;
}

/** 德/苏军战力原型 → 战力 */
const COMBAT_RE = /(?:德军|苏军)(\d+)战力/;

const AXIS_NAME_HINTS = ['德国', '德军', '轴心', '罗马尼亚', '匈牙利', '意大利'] as const;
const SOVIET_NAME_HINTS = ['苏联', '苏军', '近卫'] as const;

/** 机械/骑兵集群名（1941 年机械化军）——KV/BA/... 后可接任意短前缀（机械/骑兵）再接集群 */
const CLUSTER_RE = /^(KV|BA|DO|GO|MS|Ms|Od|OS|PL|WE)\s*\S{0,6}集群/;

/** 装甲类关键词（ armor=true：山地除外） */
const ARMOR_HINTS = ['坦克', '装甲', '机械', '摩托'] as const;

function sideOf(name: string): Side {
  if (AXIS_NAME_HINTS.some((h) => name.includes(h))) return 'axis';
  if (SOVIET_NAME_HINTS.some((h) => name.includes(h))) return 'soviet';
  // 簇名（KV/BA/...）为苏军
  if (CLUSTER_RE.test(name)) return 'soviet';
  // 将领（朱可夫/华西列夫斯基/科涅夫/罗科索夫斯基/铁木辛哥/曼施坦因/古德里安/克鲁格/莫德尔）
  if (LEADER_NAMES.some((h) => name.includes(h))) return name.includes('曼') || name.includes('古德里安') || name.includes('克鲁格') || name.includes('莫德尔') ? 'axis' : 'soviet';
  return 'soviet'; // 默认（provisional；未识别名按苏军，装载时 unresolved=true）
}

export const LEADER_NAMES = [
  '朱可夫', '华西列夫斯基', '科涅夫', '罗科索夫斯基', '铁木辛哥',
  '曼施坦因', '古德里安', '克鲁格', '莫德尔',
] as const;

function classOf(name: string): UnitClass {
  if (LEADER_NAMES.some((h) => name.includes(h))) return 'leader';
  if (name.includes('卫戍')) return 'garrison';
  if (name.includes('游击队')) return 'guerrilla';
  if (name.includes('火箭炮')) return 'rocket';
  if (name.includes('方面军')) return 'front';
  if (CLUSTER_RE.test(name)) return 'cluster';
  if (name.includes('集团军')) return 'army';
  if (name.includes('军') && !name.includes('标记')) return 'corps';
  if (name.endsWith('守备队')) return 'garrison';
  return 'marker';
}

/** 算子名是否为非战斗标记 */
export function isMarkerName(name: string): boolean {
  const cls = classOf(name);
  if (cls === 'leader' || cls === 'garrison' || cls === 'guerrilla' || cls === 'rocket') return false;
  if (cls === 'marker') return true;
  return false;
}

/**
 * 构建算子档案。
 * @param name 算子名（剧本单位名/目录条目名）
 * @param catalog rules-data（用其 unitsCatalog.prototypes 查战力）
 */
export function makeUnitSpec(name: string, catalog: RulesData): UnitSpec {
  const cls = classOf(name);
  const side = sideOf(name);
  const marker = cls === 'marker';
  // 目录同名条目 → 战力原型
  const entry = catalog.unitsCatalog.units.find((u) => u.entryName === name);
  let combat: number | null = null;
  if (entry) {
    for (const p of entry.prototypes) {
      const m = COMBAT_RE.exec(p);
      if (m) {
        combat = Number(m[1]);
        break;
      }
    }
  }
  const largeScale = cls === 'army' || cls === 'front';
  const armor = !marker && ARMOR_HINTS.some((h) => name.includes(h)) && !name.includes('山地');
  const noZoc = cls === 'garrison' || cls === 'leader' || marker;
  return {
    name,
    side,
    cls,
    combat,
    move: null, // 印面移动力待规则书转录（见文件头注释）
    largeScale,
    armor,
    noZoc,
    marker,
    unresolved: entry === undefined && !marker,
  };
}

/** 测试占位的 provisional 移动力表（research 档，官方印面数值到手后替换） */
export const PROVISIONAL_MOVE: Partial<Record<UnitClass, number>> = {
  army: 4,
  corps: 4,
  front: 4,
  cluster: 4,
  garrison: 0,
  leader: 0,
};

/** 档案缺移动力时的回退值（provisional；仅测试/调试用） */
export function provisionalMove(spec: UnitSpec): number {
  return PROVISIONAL_MOVE[spec.cls] ?? 0;
}
