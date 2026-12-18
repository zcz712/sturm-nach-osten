/**
 * M5（B 组）：golden 回放回归资产——改引擎后重放哈希必须不变。
 * 资产由 tools/gen-golden.ts 生成（3 局覆盖 1941/1942/1942 末三个剧本）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRulesData } from '../src/core/rules-data.js';
import { replay } from '../src/core/headless.js';
import type { Command } from '../src/core/commands.js';

const data = loadRulesData();
const FIX = join(import.meta.dirname, 'fixtures');

describe('M5 B 组：golden 回放回归', () => {
  for (const f of ['golden-replay-1.json', 'golden-replay-2.json', 'golden-replay-3.json']) {
    it(`${f}：重放命令日志 → 末态哈希与入库值一致`, () => {
      const g = JSON.parse(readFileSync(join(FIX, f), 'utf-8')) as {
        scenario: string;
        seed: number;
        turns: number;
        commands: Command[];
        finalHash: string;
      };
      const rec = replay(data, g.scenario, g.seed, g.commands, 1, 'clear');
      expect(rec.commands.length).toBe(g.commands.length);
      expect(rec.finalState.turn).toBe(g.turns + 1); // 跑满 turns 个整回合后停在下一回合的补员阶段
      expect(rec.hashChain[rec.hashChain.length - 1]).toBe(g.finalHash);
    });
  }
});
