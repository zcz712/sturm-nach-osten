/**
 * M5（C 组对拍）：1941 剧本前 6 回合逐事件审计输出。
 */
import { loadRulesData } from '../src/core/rules-data.js';
import { runHeadless } from '../src/core/headless.js';

const data = loadRulesData();
const rec = runHeadless(data, '剧本1：巴巴罗萨行动', 19410622, 6);
const byType = new Map<string, number>();
for (const e of rec.events) byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
console.log(`命令 ${rec.commands.length} 条 / 事件 ${rec.events.length} 条 / 终局回合 ${rec.finalState.turn}`);
console.log('事件分布:', [...byType.entries()].map(([k, v]) => `${k}×${v}`).join(' '));
const illegal = rec.events.filter((e) => e.type === 'illegal');
console.log(`非法事件: ${illegal.length}`);
const weatherEv = rec.events.filter((e) => e.type.includes('weather'));
console.log('天气事件:', JSON.stringify(weatherEv));
const vpEv = rec.events.filter((e) => e.type.includes('vp') || e.type.includes('sp'));
console.log(`VP/SP 事件 ${vpEv.length} 条（前 3 条）:`, JSON.stringify(vpEv.slice(0, 3)));
const combatEv = rec.events.filter((e) => (e as { result?: string }).result);
const results = new Map<string, number>();
for (const e of combatEv) {
  const r = (e as { result: string }).result;
  results.set(r, (results.get(r) ?? 0) + 1);
}
console.log('6 回合战果分布:', [...results.entries()].map(([k, v]) => `${k}×${v}`).join(' '));
const sp = rec.finalState.sp;
console.log(`终局 SP: 轴 ${sp.axis} 苏 ${sp.soviet}`);
console.log(`终局哈希: ${rec.hashChain[rec.hashChain.length - 1].slice(0, 16)}…`);
