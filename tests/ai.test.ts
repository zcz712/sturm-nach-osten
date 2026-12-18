/**
 * M4 AI 验收（E 组 / FR-14）——常规 CI 抽样：
 *   E-1 合法性：3 档难度 × 德/苏执手自对弈抽样（对规则法基线手），非法命令 = 0（>1000 步）；
 *   E-2 限时：难度三整回合决策 ≤ 30s（全程跟踪最大值）；
 *   E-3 强度 smoke：难度二/三 AI（执德）对随机走子——物质差不劣于开局基线、VP 差不崩；
 *   E-4 强度 smoke：难度二 AI（执苏）对纯规则法（德）——固守不失 VP。
 * 口径说明：VP 城易手依赖战斗战后推进（MOVE 进空城不翻控制是已记录的引擎缺口，
 * M5 人工对拍修复），故短时程强度以物质差为主代理；批量 100 局统计在
 * tests/ai-batch.test.ts（夜间任务：npm run selfplay）。
 */

import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';
import { GameSession } from '../src/ui/session.js';
import { runSelfPlay } from '../src/ai/agent.js';
import type { AIConfig } from '../src/ai/agent.js';
import { computeVp } from '../src/core/rules.js';

const data = loadRulesData();
const SCEN = '剧本1：巴巴罗萨行动';

const TURN_BUDGET_MS = 30_000;

/** 物质差（axis − soviet）：存活作战单位战力 + 装甲 2 */
function matDiff(s: GameSession): number {
  let axis = 0;
  let soviet = 0;
  for (const u of Object.values(s.state.units)) {
    if (!u.alive || u.marker || u.combat === null) continue;
    if (u.side === 'axis') axis += u.combat + (u.armor ? 2 : 0);
    else soviet += u.combat + (u.armor ? 2 : 0);
  }
  return axis - soviet;
}

/** 开局物质差基线（剧本1：轴 − 苏 = −84） */
const BASE_MAT = matDiff(new GameSession(data, SCEN, { seed: 1 }));
const BASE_VP_MARGIN = -2; // 开局 VP 差：轴 7 − 苏 9

describe('M4 AI 验收（E 组抽样）', () => {
  it(
    'E-1 合法性：3 档难度 × 德/苏，各 2 回合自对弈（对规则法基线手），非法命令 = 0 且 >1000 步',
    () => {
      const combos: AIConfig[] = [
        { side: 'axis', difficulty: 1 },
        { side: 'soviet', difficulty: 1 },
        { side: 'axis', difficulty: 2 },
        { side: 'soviet', difficulty: 2 },
        { side: 'axis', difficulty: 3 },
        { side: 'soviet', difficulty: 3 },
      ];
      let totalSteps = 0;
      for (const cfg of combos) {
        const opponent: AIConfig = { side: cfg.side === 'axis' ? 'soviet' : 'axis', difficulty: 'rule-only' };
        const agents = cfg.side === 'axis' ? { axis: cfg, soviet: opponent } : { axis: opponent, soviet: cfg };
        const s = new GameSession(data, SCEN, { seed: 42 });
        const r = runSelfPlay(s, agents, { horizonTurn: 4, budgetMs: TURN_BUDGET_MS });
        expect(r.illegalCount).toBe(0);
        totalSteps += r.commands;
      }
      expect(totalSteps).toBeGreaterThan(1000); // E 组抽样口径 ≥ 1000 步
    },
    300_000,
  );

  it(
    'E-2 限时：难度三(德) vs 难度二(苏) 10 回合全程，每回合决策 ≤ 30s',
    () => {
      const s = new GameSession(data, SCEN, { seed: 1941 });
      const r = runSelfPlay(
        s,
        { axis: { side: 'axis', difficulty: 3 }, soviet: { side: 'soviet', difficulty: 2 } },
        { horizonTurn: 10, budgetMs: TURN_BUDGET_MS },
      );
      expect(r.illegalCount).toBe(0);
      expect(s.state.turn).toBe(11);
      expect(r.maxTurnMs).toBeLessThanOrEqual(TURN_BUDGET_MS);
      expect(r.commands).toBeGreaterThan(200);
    },
    300_000,
  );

  it(
    'E-3 强度 smoke：难度二/三 AI（执德）对随机走子——VP 差逐局不崩，平均物质差不劣于基线',
    () => {
      const d2Mats: number[] = [];
      const d3Mats: number[] = [];
      for (const seed of [101, 202, 303]) {
        const s2 = new GameSession(data, SCEN, { seed });
        const r2 = runSelfPlay(
          s2,
          { axis: { side: 'axis', difficulty: 2 }, soviet: { side: 'soviet', difficulty: 'random' } },
          { horizonTurn: 12, budgetMs: TURN_BUDGET_MS },
        );
        expect(r2.illegalCount).toBe(0);
        expect(r2.maxTurnMs).toBeLessThanOrEqual(TURN_BUDGET_MS);
        // 阵地断言（硬）：随机对手不得从 AI 手里占到 VP 便宜
        expect(computeVp(s2.state, data, 'axis') - computeVp(s2.state, data, 'soviet')).toBeGreaterThanOrEqual(
          BASE_VP_MARGIN - 2,
        );
        d2Mats.push(matDiff(s2));

        const s3 = new GameSession(data, SCEN, { seed });
        const r3 = runSelfPlay(
          s3,
          { axis: { side: 'axis', difficulty: 3 }, soviet: { side: 'soviet', difficulty: 'random' } },
          { horizonTurn: 12, budgetMs: TURN_BUDGET_MS },
        );
        expect(r3.illegalCount).toBe(0);
        d3Mats.push(matDiff(s3));
      }
      // 物质断言（均值，容 CRT 第6行 2X/EX 的骰方差 + 家园守备的前线压力损失）：
      // 批量统计口径（含家园守备后的真实胜率）见夜间自对弈任务
      const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
      expect(avg(d2Mats)).toBeGreaterThanOrEqual(BASE_MAT - 6);
      expect(avg(d3Mats)).toBeGreaterThanOrEqual(BASE_MAT - 6);
    },
    600_000,
  );

  it(
    'E-4 强度 smoke：难度二 AI（执苏）对纯规则法（德）——固守不失 VP',
    () => {
      for (const seed of [202, 404]) {
        const s = new GameSession(data, SCEN, { seed });
        const r = runSelfPlay(
          s,
          { axis: { side: 'axis', difficulty: 'rule-only' }, soviet: { side: 'soviet', difficulty: 2 } },
          { horizonTurn: 6, budgetMs: TURN_BUDGET_MS },
        );
        expect(r.illegalCount).toBe(0);
        expect(computeVp(s.state, data, 'axis') - computeVp(s.state, data, 'soviet')).toBeGreaterThanOrEqual(
          BASE_VP_MARGIN - 0.5,
        );
      }
    },
    300_000,
  );
});
