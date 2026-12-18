/**
 * 战报格式化（FR-15）：引擎事件流 → 中文战报（含骰点可视化）。
 *
 * 一致性合同（M2 退出标准③）：每条非 illegal 事件恰产一行，按事件序排列；
 * illegal 事件不进战报（走规则助手消息）。本模块为纯函数，测试直接断言
 * 「行数=事件数」与关键载荷在行内出现。
 */

import type { GameEvent } from '../core/commands.js';
import type { GameState } from '../core/state.js';

const DIE_PIPS = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'] as const;

const WEATHER_NAMES: Record<GameState['weather'], string> = {
  clear: '晴朗',
  rain: '降雨',
  snow: '降雪',
};

const SIDE_NAMES: Record<'axis' | 'soviet', string> = { axis: '德军', soviet: '苏军' };

const PHASE_NAMES: Record<GameState['phase'], string> = {
  supply: '补员/增援',
  movement: '作战移动',
  recovery: '恢复',
  combat: '战斗',
};

const MARKER_NAMES: Record<string, string> = {
  scattered: '分散',
  blitzed: '被闪击',
  'out-of-supply': '断补',
  'attack-exempt': '免除义务',
  fortified: '阵地',
  'strategic-declared': '战略移动宣言',
};

/** 事件 → 战报行（illegal 返回 null）；unitName 提供单位名解析上下文 */
export function formatEvent(e: GameEvent, unitName: (id: string) => string): string | null {
  switch (e.type) {
    case 'phase-changed':
      return `—— 回合 ${e.turn} ${SIDE_NAMES[e.side]}轮 · ${PHASE_NAMES[e.phase]}阶段 ——`;
    case 'weather-changed':
      return e.roll === null
        ? `天气变为${WEATHER_NAMES[e.weather]}（状态机转位）`
        : `天气判定 掷骰${DIE_PIPS[e.roll - 1]} → ${WEATHER_NAMES[e.weather]}`;
    case 'unit-moved':
      return `${unitName(e.unitId)} 移动 ${e.from}→${e.to}`;
    case 'strategic-declared':
      return `${unitName(e.unitId)} 宣言战略移动`;
    case 'combat-declared':
      return `宣言战斗：${e.attackerHex} → ${e.defenderHex}`;
    case 'combat-resolved':
      return e.die === undefined
        ? `⚔ 战斗 ${e.odds}｜自动裁定 → ${e.result}`
        : `⚔ 战斗 ${e.odds}｜掷骰 ${DIE_PIPS[e.die - 1]}（${e.die}）→ ${e.result}`;
    case 'unit-eliminated':
      return `☠ ${unitName(e.unitId)} 于 ${e.hex} 被消灭`;
    case 'unit-scattered':
      return `${unitName(e.unitId)} 于 ${e.hex} 打散`;
    case 'unit-retreated':
      return `${unitName(e.unitId)} 撤退 ${e.from}→${e.to}`;
    case 'advance-after-combat':
      return `${unitName(e.unitId)} 战后推进 ${e.from}→${e.to}`;
    case 'markers-changed': {
      const names = e.markers.map((m) => MARKER_NAMES[m] ?? m);
      return `${unitName(e.unitId)} 状态：${names.length > 0 ? names.join('、') : '无标记'}`;
    }
    case 'control-changed':
      return e.side === null ? `${e.hex} 控制解除` : `${e.hex} 控制 → ${SIDE_NAMES[e.side]}`;
    case 'factory-destroyed':
      return `🏭 工厂 ${e.hex} 被毁`;
    case 'disbanded':
      return `${unitName(e.unitId)} 遣散（回补 SP ${e.spGained}）`;
    case 'sp-granted':
      return e.amount >= 0
        ? `${SIDE_NAMES[e.side]} 获得 SP +${e.amount}（${e.detail}）`
        : `${SIDE_NAMES[e.side]} 支出 SP ${e.amount}（${e.detail}）`;
    case 'vp-updated':
      return `年末胜利点结算：轴心 ${e.axis} / 苏联 ${e.soviet}`;
    case 'illegal':
      return null; // 非法命令不进战报（进规则助手）
    default:
      return null;
  }
}

/** 事件流 → 战报行序列（过滤 null，保持顺序） */
export function formatLog(events: GameEvent[], unitName: (id: string) => string): string[] {
  const lines: string[] = [];
  for (const e of events) {
    const line = formatEvent(e, unitName);
    if (line !== null) lines.push(line);
  }
  return lines;
}
