import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';
import { loadScenario, scenarioByName } from '../src/core/scenario-loader.js';
import { makeUnitSpec, provisionalMove } from '../src/core/unit-spec.js';
import { PHASES, cloneState } from '../src/core/state.js';

const data = loadRulesData();
const barb = scenarioByName(data, '剧本1：巴巴罗萨行动');
const state = loadScenario(data, barb);

describe('剧本装载（m1-state）', () => {
  it('剧本1 装载：单位数与 vsav 提取一致', () => {
    expect(Object.keys(state.units).length).toBe(barb.unitCount);
    expect(state.turn).toBe(1);
    expect(state.phase).toBe('supply');
    expect(state.activeSide).toBe('axis');
    expect(state.weather).toBe('clear');
    expect(state.rng.seed).toBe(19410622);
  });

  it('四阶段回合机阶段枚举（R-01 结构基础）', () => {
    expect(PHASES).toEqual(['supply', 'movement', 'recovery', 'combat']);
  });

  it('莫斯科工厂格与朱可夫在 1306 且 noZoc（真名含前缀/标记）', () => {
    const at1306 = Object.values(state.units).filter((u) => u.hex === '1306');
    const names = at1306.map((u) => u.name);
    expect(names.some((n) => n.includes('莫斯科工厂格'))).toBe(true);
    expect(names.some((n) => n.includes('朱可夫'))).toBe(true);
    const zhukov = at1306.find((u) => u.name.includes('朱可夫'))!;
    expect(zhukov.noZoc).toBe(true);
    expect(zhukov.marker).toBe(false); // 将领不是 marker
    expect(zhukov.cls).toBe('leader');
  });

  it('档案解析：德军步兵集团军=axis/army/largeScale，战力来自目录', () => {
    const spec = makeUnitSpec('德国第2步兵集团军', data);
    expect(spec.side).toBe('axis');
    expect(spec.cls).toBe('army');
    expect(spec.largeScale).toBe(true);
    expect(spec.combat).not.toBeNull();
    expect(spec.unresolved).toBe(false);
  });

  it('档案解析：苏联机械集群 KV=soviet/cluster/armor', () => {
    const spec = makeUnitSpec('KV 机械集群', data);
    expect(spec.side).toBe('soviet');
    expect(spec.cls).toBe('cluster');
    expect(spec.armor).toBe(true);
  });

  it('工厂格 marker：cls=marker、marker=true、不设 noZoc 之外的战斗字段', () => {
    const spec = makeUnitSpec('苏联斯大林诺工厂格', data);
    expect(spec.cls).toBe('marker');
    expect(spec.marker).toBe(true);
    expect(spec.noZoc).toBe(true);
  });

  it('工厂 9 座在 control.factories 全部存活', () => {
    const alive = Object.entries(state.control.factories).filter(([, v]) => v);
    expect(alive.length).toBe(9);
  });

  it('VP 初始 = 剧本官方全局属性（轴心 7 / 苏联 9）', () => {
    expect(state.vp.axis).toBe(7);
    expect(state.vp.soviet).toBe(9);
  });

  it('VP 城控制初始 = 辅助卡 originalSide（official 直证）', () => {
    for (const c of data.victoryCities.cities) {
      expect(state.control.cities[c.hex], `${c.name}(${c.hex})`).toBe(c.originalSide);
    }
  });

  it('非 VP 城市：柏林一带轴控、莫斯科以东苏控（1941.6 摆位推断）', () => {
    // 但泽 0522 有轴心初始驻军 → axis
    expect(state.control.cities['0522']).toBe('axis');
    // 莫斯科 1306 苏控（VP 卡）
    expect(state.control.cities['1306']).toBe('soviet');
  });

  it('状态深拷贝独立（回放快照前提）', () => {
    const c = cloneState(state);
    c.units.U0001!.hex = null;
    expect(state.units.U0001!.hex).not.toBeNull();
    c.vp.axis = 99;
    expect(state.vp.axis).toBe(7);
  });

  it('provisional 移动力表仅占位（官方印面待转录）', () => {
    const spec = makeUnitSpec('德国第2步兵集团军', data);
    expect(spec.move).toBeNull(); // 未转录
    expect(provisionalMove(spec)).toBe(4); // 测试占位值
  });

  it('剧本名查找：不存在时抛错', () => {
    expect(() => scenarioByName(data, '不存在的剧本')).toThrow('剧本不存在');
  });

  it('全部 16 剧本均可装载（装载即合同）', () => {
    for (const doc of data.scenarios) {
      const s = loadScenario(data, doc, { seed: 42 });
      expect(Object.keys(s.units).length, doc.id).toBe(doc.unitCount);
      expect(s.vp.axis, doc.id).toBe(Number(doc.globalProperties['轴心国城市分数'] ?? 0));
    }
  });
});
