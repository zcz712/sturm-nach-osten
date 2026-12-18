/**
 * M5（C 组对拍）：AI 自对弈 1941 前 6 回合——含战斗/闪击/义务完整链路的事件审计。
 */
import { loadRulesData } from '../src/core/rules-data.js';
import { GameSession } from '../src/ui/session.js';
import { runSelfPlay } from '../src/ai/agent.js';
import type { GameEvent } from '../src/core/commands.js';

const data = loadRulesData();
for (const seed of [19410622, 19410623, 19410624]) {
  const s = new GameSession(data, '剧本1：巴巴罗萨行动', { seed });
  const all: GameEvent[] = [];
  const orig = s.apply.bind(s);
  s.apply = ((cmd: never) => {
    const evs = orig(cmd);
    all.push(...evs.events);
    return evs;
  }) as typeof s.apply;
  const r = runSelfPlay(s, { axis: { side: 'axis', difficulty: 2 }, soviet: { side: 'soviet', difficulty: 2 } }, { horizonTurn: 6, budgetMs: 25000 });
  const byType = new Map<string, number>();
  const results = new Map<string, number>();
  for (const e of all) {
    byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
    const res = (e as { result?: string }).result;
    if (res) results.set(res, (results.get(res) ?? 0) + 1);
  }
  const illegal = all.filter((e) => e.type === 'illegal').length;
  console.log(
    `seed=${seed}: 命令${r.commands.length} 非法${illegal} 战斗${r.combatsResolved} | ${[...byType.entries()].filter(([k]) => !['markers-changed', 'phase-changed'].includes(k)).map(([k, v]) => `${k}×${v}`).join(' ')} | 战果: ${[...results.entries()].map(([k, v]) => `${k}×${v}`).join(' ') || '无'}`,
  );
}
