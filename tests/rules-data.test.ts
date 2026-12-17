import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';

describe('rules-data 加载与校验', () => {
  const data = loadRulesData();

  it('全部文档通过校验（loadRulesData 不抛错）', () => {
    expect(data).toBeTruthy();
  });

  it('CRT A/B 结构正确', () => {
    expect(data.crtA.columns).toHaveLength(13);
    expect(data.crtB.columns).toHaveLength(14);
    expect(Object.keys(data.crtA.rows)).toHaveLength(6);
    expect(Object.keys(data.crtB.rows)).toHaveLength(6);
  });

  it('算子目录 454 条、29 原型', () => {
    expect(data.unitsCatalog.count).toBe(454);
    expect(data.unitsCatalog.units).toHaveLength(454);
    expect(data.unitsCatalog.prototypeNames.length).toBeGreaterThanOrEqual(29);
  });

  it('剧本 16 个、全部 official-vmod', () => {
    expect(data.scenarios).toHaveLength(16);
    for (const s of data.scenarios) {
      expect(s.source).toBe('official-vmod');
      expect(s.units.length).toBeGreaterThan(0);
    }
  });

  it('天气转移全部 6 分支或直转', () => {
    for (const tr of data.weather.transitions) {
      if (tr.rolls) expect(Object.keys(tr.rolls)).toHaveLength(6);
    }
  });
});
