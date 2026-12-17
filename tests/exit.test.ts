import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadRulesData } from '../src/core/rules-data.js';
import { runHeadless } from '../src/core/headless.js';
import { stateHash } from '../src/core/hash.js';

const data = loadRulesData();

/**
 * M1 退出标准（工程计划 §05）：
 *   ① A 组追溯矩阵全绿：R-01…R-26 每行 ≥1 具名测试；
 *   ② 8 条勘误逐条有用例；
 *   ③ 同种子 100 次重放哈希一致；
 *   ④ v1 剧本集（大剧本）headless 跑通。
 */

/** 追溯矩阵行 → 测试锚（具名 describe 'R-xx'，rules.test.ts 为主体） */
const MATRIX_ROWS = Array.from({ length: 26 }, (_, i) => `R-${String(i + 1).padStart(2, '0')}`);

/** 调研报告 §05 八条官方勘误 → 矩阵行 → 测试锚 */
const ERRATA_8: { name: string; row: string; anchor: string }[] = [
  { name: '缺油移动力 4/3（IV C4）', row: 'R-11', anchor: 'R-11 缺油移动力 4/3' },
  { name: '苏退入匈牙利激活（IV E1）', row: 'R-15', anchor: 'R-15 苏退入匈牙利激活' },
  { name: '补给威胁措辞（VIII A3b Z 行）', row: 'R-05', anchor: 'R-05 补给威胁' },
  { name: '围城补给（VII B3/C）', row: 'R-06', anchor: 'R-06 围城补给' },
  { name: '胜利分澄清：ZOCA 内不计分', row: 'R-20', anchor: 'R-20 胜利点 / ZOCA' },
  { name: '装甲推进资格（仅装甲/装甲骑兵）', row: 'R-18', anchor: 'R-18 战后推进资格' },
  { name: '地图 0521–0522 hexside 全海', row: 'R-22', anchor: 'R-22 地图 hexside 全海' },
  { name: '算子补正（罗1装骑下划线 / 24装甲军 G）', row: 'R-24', anchor: 'R-24 算子补正' },
];

describe('M1 退出标准 ①：A 组追溯矩阵全绿', () => {
  it('R-01…R-26 每行都有具名 describe（rules.test.ts + map/state/cmd 辅助）', () => {
    const sources = [
      readFileSync(new URL('./rules.test.ts', import.meta.url), 'utf-8'),
      readFileSync(new URL('./map.test.ts', import.meta.url), 'utf-8'),
      readFileSync(new URL('./cmd.test.ts', import.meta.url), 'utf-8'),
      readFileSync(new URL('./state.test.ts', import.meta.url), 'utf-8'),
      readFileSync(new URL('./rng.test.ts', import.meta.url), 'utf-8'),
    ].join('\n');
    for (const row of MATRIX_ROWS) {
      expect(sources.includes(`'${row}`) || sources.includes(`R-${row.slice(2)}`), `${row} 缺少具名测试`).toBe(true);
    }
  });
});

describe('M1 退出标准 ②：8 条勘误逐条有用例', () => {
  it('勘误 → 矩阵行 → 具名测试锚全部存在', () => {
    const sources = [
      readFileSync(new URL('./rules.test.ts', import.meta.url), 'utf-8'),
      readFileSync(new URL('./map.test.ts', import.meta.url), 'utf-8'),
    ].join('\n');
    for (const e of ERRATA_8) {
      expect(sources.includes(e.anchor), `${e.name}（${e.row}）测试锚缺失`).toBe(true);
    }
    expect(ERRATA_8.length).toBe(8);
  });
});

describe('M1 退出标准 ③：同种子 100 次重放哈希一致', () => {
  it('剧本1 seed=19410622 重放 100 次（各 3 回合）哈希链逐位一致', () => {
    const first = runHeadless(data, '剧本1：巴巴罗萨行动', 19410622, 3);
    for (let i = 0; i < 100; i++) {
      const rec = runHeadless(data, '剧本1：巴巴罗萨行动', 19410622, 3);
      expect(stateHash(rec.finalState), `第 ${i + 1} 次`).toBe(stateHash(first.finalState));
      expect(rec.hashChain, `第 ${i + 1} 次`).toEqual(first.hashChain);
    }
  });
});

describe('M1 退出标准 ④：v1 剧本集 headless 跑通', () => {
  it('剧本1（大剧本）48 回合完整跑通', () => {
    const rec = runHeadless(data, '剧本1：巴巴罗萨行动', 19410622, 48);
    expect(rec.finalState.turn).toBe(49);
    expect(rec.events.filter((e) => e.type === 'illegal').length).toBe(0);
  });
  it('16 个剧本全部可装载并 headless 跑 4 回合', () => {
    for (const doc of data.scenarios) {
      const rec = runHeadless(data, doc.id, 42, 4);
      expect(rec.events.filter((e) => e.type === 'illegal').length, doc.id).toBe(0);
      expect(rec.finalState.turn, doc.id).toBe(5);
    }
  });
});
