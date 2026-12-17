/**
 * 回放器 CLI（FR-11）：
 *   npx tsx tools/replay.ts --scenario 剧本1：巴巴罗萨行动 --seed 19410622 --turns 48
 * 输出每条命令后的状态哈希链与终局摘要；--json 输出机器可读记录。
 */

import { loadRulesData } from '../src/core/rules-data.js';
import { runHeadless } from '../src/core/headless.js';
import { stateHash } from '../src/core/hash.js';

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  console.error(`缺少参数 --${name}`);
  process.exit(2);
}

const data = loadRulesData();
const scenario = arg('scenario', '剧本1：巴巴罗萨行动');
const seed = Number(arg('seed', '19410622'));
const turns = Number(arg('turns', '1'));
const json = process.argv.includes('--json');

const record = runHeadless(data, scenario, seed, turns);
const finalTurn = record.finalState.turn;
const weather = record.finalState.weather;
const alive = Object.values(record.finalState.units).filter((u) => u.alive).length;

if (json) {
  console.log(JSON.stringify({
    scenario, seed, turns, finalTurn, weather, alive,
    hash: stateHash(record.finalState),
    hashChain: record.hashChain,
    commandCount: record.commands.length,
    eventCount: record.events.length,
  }));
} else {
  console.log(`剧本=${scenario} seed=${seed} 回合数=${turns}`);
  console.log(`命令 ${record.commands.length} 条，事件 ${record.events.length} 条`);
  console.log(`终局：回合 ${finalTurn} 天气 ${weather} 存活单位 ${alive}`);
  console.log(`终局状态哈希 ${stateHash(record.finalState)}`);
  console.log('哈希链（每命令后）:');
  record.hashChain.forEach((h, i) => console.log(`  ${String(i).padStart(4, '0')} ${h}`));
}
