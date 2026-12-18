/**
 * M5（B 组）：生成 golden 回放回归资产——3 局完整对局（覆盖 1941/1942/1942 末三个剧本）。
 * 产物 tests/fixtures/golden-replay-{n}.json：{ scenario, seed, turns, commands, finalHash }。
 * tests/golden-replay.test.ts 重放命令日志并断言末态哈希不变（改引擎后哈希漂移即回归）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRulesData } from '../src/core/rules-data.js';
import { runHeadless } from '../src/core/headless.js';
import { stateHash } from '../src/core/hash.js';

const data = loadRulesData();
const CASES = [
  { file: 'golden-replay-1.json', scenario: '剧本1：巴巴罗萨行动', seed: 19410622, turns: 19 },
  { file: 'golden-replay-2.json', scenario: '剧本2：蓝色行动', seed: 19420628, turns: 12 },
  { file: 'golden-replay-3.json', scenario: '剧本3：天王星行动', seed: 19421119, turns: 8 },
];
mkdirSync('tests/fixtures', { recursive: true });
for (const c of CASES) {
  const rec = runHeadless(data, c.scenario, c.seed, c.turns);
  const finalHash = stateHash(rec.finalState);
  writeFileSync(
    join('tests/fixtures', c.file),
    JSON.stringify({ scenario: c.scenario, seed: c.seed, turns: c.turns, commands: rec.commands, finalHash }, null, 1),
  );
  console.log(`${c.file}: ${c.scenario} seed=${c.seed} turns=${c.turns} 命令=${rec.commands.length} 事件=${rec.events.length} 终态哈希=${finalHash.slice(0, 16)}…`);
}
console.log('done');
