import { describe, expect, it } from 'vitest';
import { loadRulesData, lookupCrt, parseOdds } from '../src/core/rules-data.js';

describe('CRT 数值级断言（官方转录，双卡交叉验证）', () => {
  const data = loadRulesData();

  it('表 A 关键格抽查', () => {
    // 3:2 / 骰1 = DR（转录笔记 §3.3）
    expect(lookupCrt(data.crtA, '3:2', 1)).toBe('DR');
    // 2:1 / 骰1 = DE
    expect(lookupCrt(data.crtA, '2:1', 1)).toBe('DE');
    // 1:6 / 骰1 = DRi+AL
    expect(lookupCrt(data.crtA, '1:6', 1)).toBe('DRi+AL');
    // 7:1 / 骰6 = DE（上限列全 DE）
    expect(lookupCrt(data.crtA, '7:1', 6)).toBe('DE');
    // 4:1 / 骰5 = DX
    expect(lookupCrt(data.crtA, '4:1', 5)).toBe('DX');
    // 1:1 / 骰6 = -（无效）
    expect(lookupCrt(data.crtA, '1:1', 6)).toBe('-');
  });

  it('表 B 关键格抽查', () => {
    // 2:1 / 骰1 = DX（表 B 特有）
    expect(lookupCrt(data.crtB, '2:1', 1)).toBe('DX');
    // 9:1 全列 DE（上限 9:1）
    for (let d = 1; d <= 6; d++) {
      expect(lookupCrt(data.crtB, '9:1', d)).toBe('DE');
    }
    // 3:1 / 骰2 = DX
    expect(lookupCrt(data.crtB, '3:1', 2)).toBe('DX');
    // 6:1 / 骰6 = DX
    expect(lookupCrt(data.crtB, '6:1', 6)).toBe('DX');
  });

  it('超上限截到末列，低于下限 AE', () => {
    expect(lookupCrt(data.crtA, '8:1', 3)).toBe('DE');
    expect(lookupCrt(data.crtB, '12:1', 5)).toBe('DE');
    expect(lookupCrt(data.crtA, '1:7', 2)).toBe('AE');
  });

  it('1:6 列低骰绝不出现 DE（结构不变式）', () => {
    for (const crt of [data.crtA, data.crtB]) {
      const col = crt.columns.indexOf('1:6');
      for (let d = 1; d <= 6; d++) {
        const r = crt.rows[String(d)]![col];
        expect(['DE', 'DX', 'EX', '2X']).not.toContain(r);
      }
    }
  });

  it('比值解析', () => {
    expect(parseOdds('3:2')).toBeCloseTo(1.5);
    expect(parseOdds('1:1')).toBeCloseTo(1);
    expect(parseOdds('9:1')).toBeCloseTo(9);
  });

  it('两表 DE 右移单调（DE 之右全 DE）', () => {
    // 由 validateCrt 保证；此处再显式抽查骰 6 行
    const a6 = data.crtA.rows['6']!;
    const firstDe = a6.indexOf('DE');
    expect(a6.slice(firstDe).every((c) => c === 'DE')).toBe(true);
    const b6 = data.crtB.rows['6']!;
    const firstDeB = b6.indexOf('DE');
    expect(b6.slice(firstDeB).every((c) => c === 'DE')).toBe(true);
  });
});
