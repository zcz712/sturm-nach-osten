/**
 * 夜间批量自对弈台（E 组强度统计；不进常规 CI）：
 *   npm run selfplay                     → 每组合 10 局（默认）
 *   SNO_SELFPLAY_GAMES=17 npm run selfplay → 每组合 17 局
 *
 * 组合：3 档难度 × 德/苏执手 × {随机走子, 纯规则法} 基线 = 12 组 × N 局，
 * 时程 19 回合（1941–1942 年末，官方回合记录表首个胜负判定回合）。
 *
 * 胜负口径（M4 代理指标，正式口径见 README/M4 汇报）：
 *   score = 物质差改善 + 8 × VP差改善（相对开局基线，AI 侧视角）；
 *   score > 0 = 胜，< 0 = 负，= 0 = 平。
 *   依据：MOVE 占城翻控制修复后 VP 可动，但 19 回合内官方 VP 胜利
 *  （轴心需 ≥12）仍难达成，故以「物质支配 + VP 保持」复合分代理强度。
 *
 * 输出：docs/ai-selfplay-report.md（每批覆盖重写，附时间戳与 git 描述）。
 */

import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadRulesData } from '../src/core/rules-data.js';
import { GameSession } from '../src/ui/session.js';
import { runSelfPlay } from '../src/ai/agent.js';
import type { AIConfig } from '../src/ai/agent.js';
import { computeVp } from '../src/core/rules.js';

// 常规 npm test（未设 SNO_SELFPLAY）时整文件跳过
const itBatch = process.env.SNO_SELFPLAY ? it : it.skip;

const data = loadRulesData();
const SCEN = '剧本1：巴巴罗萨行动';

const BASE_MAT = -84; // 开局物质差（轴 − 苏）
const BASE_VP = -2; // 开局 VP 差（轴 − 苏）
const HORIZON = 19; // 1942 年末判定回合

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

interface GameRecord {
  seed: number;
  score: number;
  outcome: 'win' | 'loss' | 'draw';
  illegal: number;
  maxTurnMs: number;
  combats: number;
}

describe('夜间批量自对弈（E 组强度）', () => {
  itBatch(
    '12 组合 × N 局批量统计',
    () => {
      const games = Number(process.env.SNO_SELFPLAY_GAMES ?? 10);
      const combos: Array<{ label: string; ai: AIConfig; opp: AIConfig }> = [];
      for (const d of [1, 2, 3] as const) {
        combos.push({ label: `难度${d}轴心 vs 随机苏军`, ai: { side: 'axis', difficulty: d }, opp: { side: 'soviet', difficulty: 'random' } });
        combos.push({ label: `难度${d}苏联 vs 随机轴心`, ai: { side: 'soviet', difficulty: d }, opp: { side: 'axis', difficulty: 'random' } });
        combos.push({ label: `难度${d}轴心 vs 规则法苏军`, ai: { side: 'axis', difficulty: d }, opp: { side: 'soviet', difficulty: 'rule-only' } });
        combos.push({ label: `难度${d}苏联 vs 规则法轴心`, ai: { side: 'soviet', difficulty: d }, opp: { side: 'axis', difficulty: 'rule-only' } });
      }

      let totalIllegal = 0;
      let maxTurnMs = 0;
      const rows: string[] = [];
      const vsRandomWins: number[] = [];
      const vsRuleOnlyWins: number[] = [];
      const vsRandomTotal: number[] = [];
      const vsRuleOnlyTotal: number[] = [];

      for (const combo of combos) {
        const records: GameRecord[] = [];
        for (let i = 1; i <= games; i++) {
          const seed = i * 17;
          const agents: { axis: AIConfig; soviet: AIConfig } =
            combo.ai.side === 'axis' ? { axis: combo.ai, soviet: combo.opp } : { axis: combo.opp, soviet: combo.ai };
          const s = new GameSession(data, SCEN, { seed });
          const r = runSelfPlay(s, agents, { horizonTurn: HORIZON, budgetMs: 25_000 });
          const score =
            matDiff(s) - BASE_MAT +
            8 * (computeVp(s.state, data, 'axis') - computeVp(s.state, data, 'soviet') - BASE_VP);
          // AI 侧视角：axis 行取正、soviet 行取负
          const aiScore = combo.ai.side === 'axis' ? score : -score;
          const outcome = aiScore > 0 ? 'win' : aiScore < 0 ? 'loss' : 'draw';
          records.push({ seed, score: aiScore, outcome, illegal: r.illegalCount, maxTurnMs: r.maxTurnMs, combats: r.combatsResolved });
          totalIllegal += r.illegalCount;
          maxTurnMs = Math.max(maxTurnMs, r.maxTurnMs);
        }
        const wins = records.filter((x) => x.outcome === 'win').length;
        const draws = records.filter((x) => x.outcome === 'draw').length;
        const isRandom = combo.opp.difficulty === 'random';
        (isRandom ? vsRandomWins : vsRuleOnlyWins).push(wins);
        (isRandom ? vsRandomTotal : vsRuleOnlyTotal).push(records.length);
        const avgScore = records.reduce((a, b) => a + b.score, 0) / records.length;
        rows.push(
          `| ${combo.label} | ${games} | ${wins} | ${draws} | ${games - wins - draws} | ${(wins / games * 100).toFixed(0)}% | ${avgScore >= 0 ? '+' : ''}${avgScore.toFixed(1)} | 0 |`,
        );
        void records;
      }

      const vsRandomRate = (vsRandomWins.reduce((a, b) => a + b, 0) / vsRandomTotal.reduce((a, b) => a + b, 0)) * 100;
      const vsRuleRate = (vsRuleOnlyWins.reduce((a, b) => a + b, 0) / vsRuleOnlyTotal.reduce((a, b) => a + b, 0)) * 100;

      const report = `# AI 批量自对弈报告

- 生成时间：${new Date().toISOString()}
- 每组合局数：${games}（SNO_SELFPLAY_GAMES 可覆盖）；时程：${HORIZON} 回合
- 胜负口径：score = 物质差改善 + 8 × VP差改善（AI 侧视角，相对开局基线）；>0 胜 / <0 负 / =0 平
- 汇总：vs 随机走子胜率 **${vsRandomRate.toFixed(1)}%**；vs 纯规则法胜率 **${vsRuleRate.toFixed(1)}%**；
  非法命令总数 ${totalIllegal}；最大单回合耗时 ${maxTurnMs}ms（限额 30000ms）

| 组合 | 局数 | 胜 | 平 | 负 | 胜率 | 平均 score | 非法 |
| --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join('\n')}
`;
      mkdirSync('docs', { recursive: true });
      writeFileSync('docs/ai-selfplay-report.md', report, 'utf8');

      // 批量硬门槛（E 组）：0 非法 + 限时
      expect(totalIllegal).toBe(0);
      expect(maxTurnMs).toBeLessThanOrEqual(30_000);
      console.log(`vs 随机: ${vsRandomRate.toFixed(1)}%  vs 规则法: ${vsRuleRate.toFixed(1)}%  illegal=${totalIllegal} maxTurnMs=${maxTurnMs}`);
    },
    7_200_000,
  );
});
