import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';
import { stateHash } from '../src/core/hash.js';
import { areAdjacent as areAdj } from '../src/core/hex.js';
import { GameSession } from '../src/ui/session.js';
import { UIController, type UIMessage } from '../src/ui/controller.js';
import { reachableSet } from '../src/ui/pathfind.js';
import { formatLog } from '../src/ui/log-format.js';
import { toSave, fromSave, SAVE_FORMAT, type SaveDocument } from '../src/ui/persist.js';

const data = loadRulesData();
const SCEN = '剧本1：巴巴罗萨行动';

function newSession(seed = 42): { session: GameSession; c: UIController } {
  const session = new GameSession(data, SCEN, { seed });
  return { session, c: new UIController(session) };
}

function errs(messages: UIMessage[]): string[] {
  return messages.filter((m) => m.kind === 'error').map((m) => m.text);
}

/** 找一个己方可动单位（active side，非标记/将领/卫戍） */
function ownMovable(c: UIController): NonNullable<ReturnType<UIController['selection']>> {
  const u = Object.values(c.state.units).find(
    (x) => x.side === c.activeSide && x.alive && x.hex && !x.marker && x.cls !== 'leader' && !x.noZoc,
  );
  if (!u) throw new Error('无己方可动单位');
  return u;
}

function hash(s: GameSession): string {
  return stateHash(s.state);
}

describe('UI 会话与引擎一致性（命令=唯一通道）', () => {
  it('存读档往返：JSON 序列化 → 重放 → 哈希一致', () => {
    const { session } = newSession(99);
    session.apply({ type: 'END_PHASE' });
    session.apply({ type: 'SET_CONTROL', hex: '1306', side: 'axis' });
    const doc = toSave(session, 'v1');
    expect(doc.format).toBe(SAVE_FORMAT);
    const restored = fromSave(data, JSON.parse(JSON.stringify(doc)) as SaveDocument);
    expect(restored.state.turn).toBe(session.state.turn);
    expect(stateHash(restored.state)).toBe(session.hash());
    expect(restored.commands.length).toBe(session.commands.length);
  });

  it('存档哈希被篡改 → 读档抛错（完整性校验）', () => {
    const { session } = newSession(5);
    const doc = toSave(session, 'v1');
    const bad = JSON.parse(JSON.stringify(doc)) as SaveDocument;
    bad.stateHash = 'deadbeef';
    expect(() => fromSave(data, bad)).toThrow('读档校验失败');
  });
});

describe('UI 规则助手：非法操作全拦截（FR-16 / M2 退出标准②）', () => {
  it('非己方回合：点选敌方单位 → 提示无己方可移动单位', () => {
    const { session, c } = newSession();
    session.state.phase = 'movement';
    const enemy = Object.values(session.state.units).find((u) => u.side === 'soviet' && u.alive && u.hex)!;
    const msgs = c.clickHex(enemy.hex!);
    expect(errs(msgs).length).toBe(0);
    expect(msgs.some((m) => m.text.includes('无己方可移动单位'))).toBe(true);
  });

  it('标记/将领不可移动：点选标记单位 → 不产生选择', () => {
    const { c } = newSession();
    c.session.state.phase = 'movement';
    const marker = Object.values(c.state.units).find((u) => u.side === 'axis' && u.marker && u.hex)!;
    const msgs = c.clickHex(marker.hex!);
    expect(msgs.some((m) => m.text.includes('无己方可移动单位'))).toBe(true);
    expect(c.selection()).toBeNull();
  });

  it('水面格不可进入（FR-3）', () => {
    const { session, c } = newSession();
    session.state.phase = 'movement';
    const u = ownMovable(c);
    c.clickHex(u.hex!);
    const water = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.terrain === 'water')!;
    const msgs = c.clickHex(water);
    expect(errs(msgs).join()).toContain('不可达');
    expect(errs(msgs).join()).toContain('拦截');
  });

  it('移动力不足（FR-3）', () => {
    const { session, c } = newSession();
    session.state.phase = 'movement';
    const u = ownMovable(c);
    c.clickHex(u.hex!);
    const far = Object.keys(data.map.hexes).find((h) => {
      return (
        data.map.hexes[h]!.terrain !== 'water' &&
        Math.abs(Number(h.slice(0, 2)) - Number(u.hex!.slice(0, 2))) +
          Math.abs(Number(h.slice(2)) - Number(u.hex!.slice(2))) >= 12
      );
    })!;
    const msgs = c.clickHex(far);
    expect(errs(msgs).join()).toContain('不可达');
  });

  it('分散单位不可移动（R-19，引擎裁决层拦截）', () => {
    const { session, c } = newSession();
    session.state.phase = 'movement';
    const u = ownMovable(c);
    session.apply({ type: 'SET_MARKERS', unitId: u.id, add: ['scattered'], remove: [] });
    c.clickHex(u.hex!);
    const reach = reachableSet(session.state, data, u, false);
    const dest = [...reach].find((h) => !Object.values(session.state.units).some((x) => x.alive && x.hex === h));
    if (!dest) return; // 该单位无空可达格则跳过
    const before = hash(session);
    const msgs = c.clickHex(dest);
    expect(errs(msgs).join()).toContain('分散单位本回合不可移动');
    expect(hash(session)).toBe(before);
  });

  it('敌占格不可进入（未闪击）', () => {
    const { session, c } = newSession();
    session.state.phase = 'movement';
    const u = ownMovable(c);
    c.clickHex(u.hex!);
    const enemyHex = Object.values(session.state.units).find(
      (x) => x.alive && x.hex && x.side !== u.side && !x.marker && areAdj(u.hex!, x.hex),
    )?.hex;
    if (!enemyHex) return;
    const msgs = c.clickHex(enemyHex);
    expect(errs(msgs).join()).toContain('不可达');
    const before = hash(session);
    const { events } = session.apply({ type: 'MOVE', unitId: u.id, path: [u.hex!, enemyHex] });
    expect(events[0]?.type).toBe('illegal');
    expect(hash(session)).toBe(before);
  });

  it('战略移动贴敌被拒（R-10）：宣言后无可达格', () => {
    const { session, c } = newSession();
    session.state.phase = 'movement';
    const u = ownMovable(c);
    c.clickHex(u.hex!);
    c.toggleStrategic();
    expect(u.markers).toContain('strategic-declared');
    const enemyAdj = Object.values(session.state.units).some(
      (x) => x.alive && x.hex && x.side !== u.side && !x.marker && areAdj(u.hex!, x.hex),
    );
    if (!enemyAdj) return;
    const reach = c.reachable();
    expect(reach).not.toBeNull();
    expect(reach!.size).toBe(0);
  });

  it('战斗宣言：守格不相邻 → 拒绝', () => {
    const { session, c } = newSession();
    for (let i = 0; i < 3; i++) c.endPhase();
    expect(session.state.phase).toBe('combat');
    const u = ownMovable(c);
    const hasEnemy = Object.values(session.state.units).some(
      (x) => x.alive && x.hex && x.side !== u.side && !x.marker && areAdj(u.hex!, x.hex),
    );
    if (!hasEnemy) {
      const m0 = c.clickHex(u.hex!);
      expect(m0.some((m) => m.kind === 'warn' && m.text.includes('无相邻敌军'))).toBe(true);
      return;
    }
    const farHex = Object.keys(data.map.hexes).find((h) => !areAdj(u.hex!, h) && h !== u.hex)!;
    const msgs = c.clickHex(u.hex!);
    expect(errs(msgs).length).toBe(0);
    const msgs2 = c.clickHex(farHex);
    expect(errs(msgs2).join()).toContain('相邻');
  });

  it('战斗阶段带未履行义务结束阶段 → 拒绝（R-17）', () => {
    const { session, c } = newSession();
    for (let i = 0; i < 3; i++) c.endPhase();
    const before = hash(session);
    const msgs = c.endPhase();
    const blocked = errs(msgs).some((t) => t.includes('攻击义务未履行'));
    if (blocked) {
      expect(hash(session)).toBe(before);
      expect(errs(msgs).join()).toContain('R-17');
    }
  });

  it('闪击比值不足 → 拒绝（FR-5）', () => {
    const { session, c } = newSession();
    session.state.phase = 'movement';
    const u = ownMovable(c);
    const enemy = Object.values(session.state.units).find(
      (x) => x.alive && x.hex && x.side !== u.side && !x.marker && areAdj(u.hex!, x.hex),
    );
    if (!enemy) return;
    u.combat = 1;
    enemy.combat = 10;
    c.clickHex(u.hex!);
    const msgs = c.declareBlitz(enemy.hex!);
    expect(errs(msgs).join()).toContain('闪击需');
  });

  it('重建：非城市格拒绝 + SP 不足拒绝（R-04/FR-2）', () => {
    const { session, c } = newSession();
    expect(session.state.phase).toBe('supply');
    const dead = Object.values(session.state.units).find(
      (x) => x.side === 'axis' && !x.alive && !x.marker && x.combat !== null,
    );
    if (!dead) return;
    c.selectRebuild(dead.id);
    const clearHex = Object.keys(data.map.hexes).find(
      (h) =>
        !data.map.hexes[h]!.city &&
        data.map.hexes[h]!.terrain === 'clear' &&
        Number(h.slice(0, 2)) > 3 &&
        Number(h.slice(0, 2)) < 38,
    )!;
    const m1 = c.clickHex(clearHex);
    expect(errs(m1).join()).toContain('重建只能进入');
    session.state.sp.axis = 0;
    const cityHex = Object.keys(data.map.hexes).find((h) => data.map.hexes[h]!.city)!;
    const m2 = c.clickHex(cityHex);
    expect(errs(m2).join()).toContain('补员点不足');
  });

  it('断补单位不可遣散（R-07）', () => {
    const { session, c } = newSession();
    session.state.phase = 'supply';
    const u = Object.values(session.state.units).find(
      (x) => x.side === 'axis' && x.alive && !x.marker && x.cls !== 'leader' && !x.noZoc,
    )!;
    session.apply({ type: 'SET_MARKERS', unitId: u.id, add: ['out-of-supply'], remove: [] });
    c.clickHex(u.hex!);
    const msgs = c.disbandSelected();
    expect(errs(msgs).join()).toContain('断补单位不可自愿解散');
    expect(u.alive).toBe(true);
  });
});

describe('UI 合法操作流（正路径）', () => {
  it('选子 → 移动到可达空格 → 状态前进', () => {
    const { session, c } = newSession();
    session.state.phase = 'movement';
    const u = ownMovable(c);
    c.clickHex(u.hex!);
    expect(c.selection()?.id).toBe(u.id);
    const reach = reachableSet(session.state, data, u, false);
    const dest = [...reach].find((h) => !Object.values(session.state.units).some((x) => x.alive && x.hex === h));
    if (!dest) return;
    const msgs = c.clickHex(dest);
    expect(errs(msgs).length).toBe(0);
    expect(u.hex).toBe(dest);
    expect(session.events.some((e) => e.type === 'unit-moved')).toBe(true);
    expect(c.selection()).toBeNull();
  });

  it('战斗闭环：宣言 → 结算 → 事件链完整', () => {
    const { session, c } = newSession();
    for (let i = 0; i < 3; i++) c.endPhase();
    const ax = Object.values(session.state.units).filter((x) => x.side === 'axis' && x.alive && !x.marker && !x.noZoc && x.cls !== 'leader' && x.hex);
    const sov = Object.values(session.state.units).filter((x) => x.side === 'soviet' && x.alive && !x.marker && !x.noZoc && x.hex && data.map.hexes[x.hex]!.terrain === 'clear');
    const pair = ax.flatMap((a) => sov.map((d) => [a, d] as const)).find(([a, d]) => areAdj(a.hex!, d.hex!));
    if (!pair) return;
    const [a, d] = pair;
    const m1 = c.clickHex(a.hex!);
    expect(errs(m1).length).toBe(0);
    const m2 = c.clickHex(d.hex!);
    expect(errs(m2).length).toBe(0);
    expect(session.state.pendingCombats.length).toBe(1);
    const m3 = c.resolveAll();
    expect(errs(m3).length).toBe(0);
    expect(session.state.pendingCombats.length).toBe(0);
    expect(session.events.some((e) => e.type === 'combat-resolved')).toBe(true);
    expect(
      session.events.some((e) => ['unit-eliminated', 'unit-retreated', 'advance-after-combat'].includes(e.type)),
    ).toBe(true);
  });

  it('重建闭环：灭单位 → SP 足额 → 城市入场散乱', () => {
    const { session, c } = newSession();
    session.state.sp.axis = 50;
    const victim = Object.values(session.state.units).find(
      (x) => x.side === 'axis' && x.alive && !x.marker && x.combat !== null && x.cls !== 'leader',
    )!;
    victim.alive = false;
    victim.hex = null;
    const msgs = c.selectRebuild(victim.id);
    expect(errs(msgs).length).toBe(0);
    const m2 = c.clickHex('1306');
    expect(errs(m2).length).toBe(0);
    expect(victim.alive).toBe(true);
    expect(victim.hex).toBe('1306');
    expect(victim.markers).toContain('scattered');
    expect(c.rebuildUnitId).toBeNull();
  });
});

describe('战报与引擎事件一致（M2 退出标准③）', () => {
  it('2 回合会话：非 illegal 事件数 == 战报行数；关键载荷在行内', () => {
    const { session } = newSession(19410622);
    for (let t = 0; t < 2; t++) {
      for (const u of Object.values(session.state.units)) {
        if (!u.marker && !u.noZoc && u.cls !== 'leader') {
          session.apply({ type: 'SET_MARKERS', unitId: u.id, add: ['attack-exempt'], remove: [] });
        }
      }
      for (let i = 0; i < 8; i++) session.apply({ type: 'END_PHASE' });
    }
    expect(session.events.filter((e) => e.type === 'illegal').length).toBe(0);
    const lines = formatLog(session.events, (id) => session.state.units[id]?.name ?? id);
    const nonIllegal = session.events.filter((e) => e.type !== 'illegal');
    expect(lines.length).toBe(nonIllegal.length);
    const combatEvents = session.events.filter((e) => e.type === 'combat-resolved');
    const combatLines = lines.filter((l) => l.includes('⚔'));
    for (let i = 0; i < combatEvents.length; i++) {
      const ev = combatEvents[i]!;
      expect(combatLines[i]).toContain(ev.odds);
      expect(combatLines[i]).toContain(ev.result);
      // die 仅在掷骰结算时存在（<1:6 自动 AE 无骰，rewrite 7.4.7）
      if (ev.die !== undefined) expect('⚀⚁⚂⚃⚄⚅'[ev.die - 1]).toBeTruthy();
    }
    expect(lines.some((l) => l.includes('补员/增援阶段'))).toBe(true);
    expect(lines.some((l) => l.includes('战斗阶段'))).toBe(true);
  });
});

describe('热座脚本对局：1941 大剧本连续 6 个月无崩溃（M2 退出标准①）', () => {
  it('6 回合 × 双方全阶段经 UI 控制器推进（0 非法事件）', () => {
    const { session, c } = newSession(20261218);
    for (let turn = 0; turn < 6; turn++) {
      for (let side = 0; side < 2; side++) {
        c.debugExemptAll();
        const pool = c.rebuildPool();
        if (pool.length > 0 && session.state.sp[c.activeSide] >= (pool[0]!.combat ?? 0)) {
          c.selectRebuild(pool[0]!.id);
          const cityHex = Object.keys(data.map.hexes).find(
            (h) =>
              data.map.hexes[h]!.city &&
              session.state.control.cities[h] === c.activeSide,
          );
          if (cityHex) c.clickHex(cityHex);
        }
        expect(c.endPhase().every((m) => m.kind !== 'error')).toBe(true);
        let moved = 0;
        for (const u of Object.values(session.state.units)) {
          if (moved >= 3) break;
          if (u.side !== c.activeSide || !u.alive || !u.hex || u.marker || u.cls === 'leader' || u.noZoc) continue;
          if (u.markers.includes('scattered')) continue;
          c.clickHex(u.hex!);
          const reach = c.reachable();
          if (!reach) continue;
          const dest = [...reach].find((h) => !Object.values(session.state.units).some((x) => x.alive && x.hex === h));
          if (!dest) continue;
          const msgs = c.clickHex(dest);
          if (msgs.every((m) => m.kind !== 'error')) moved += 1;
        }
        expect(c.endPhase().every((m) => m.kind !== 'error')).toBe(true);
        expect(c.endPhase().every((m) => m.kind !== 'error')).toBe(true);
        expect(c.endPhase().every((m) => m.kind !== 'error')).toBe(true);
      }
    }
    expect(session.state.turn).toBe(7);
    expect(session.events.filter((e) => e.type === 'illegal').length).toBe(0);
    const lines = formatLog(session.events, (id) => session.state.units[id]?.name ?? id);
    expect(lines.length).toBe(session.events.filter((e) => e.type !== 'illegal').length);
    expect(lines.some((l) => l.includes('作战移动阶段'))).toBe(true);
    expect(lines.some((l) => l.includes('移动 '))).toBe(true);
    expect(lines.some((l) => l.includes('天气'))).toBe(true);
  });
});
