import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';

describe('日历 / 补员 / 胜利条件（官方转录）', () => {
  const data = loadRulesData();

  it('48 回合日历：1941.6 至 1945.5（含首尾）', () => {
    expect(data.spTable.monthly[0]).toMatchObject({ turn: 1, year: 1941, month: 6 });
    expect(data.spTable.monthly[47]).toMatchObject({ turn: 48, year: 1945, month: 5 });
  });

  it('回合 1：轴心 0（41年6月不获得）、苏联 3（首回合总计）', () => {
    expect(data.spTable.monthly[0]).toMatchObject({ axis: 0, soviet: 3 });
  });

  it('逐年圈数字：41=1/1、42=2/2、43=3/3、44=3/4、45=3/5', () => {
    expect(data.spTable.monthly.find((m) => m.turn === 7)).toMatchObject({ axis: 1, soviet: 1 });
    expect(data.spTable.monthly.find((m) => m.turn === 8)).toMatchObject({ axis: 2, soviet: 2 });
    expect(data.spTable.monthly.find((m) => m.turn === 20)).toMatchObject({ axis: 3, soviet: 3 });
    expect(data.spTable.monthly.find((m) => m.turn === 32)).toMatchObject({ axis: 3, soviet: 4 });
    expect(data.spTable.monthly.find((m) => m.turn === 44)).toMatchObject({ axis: 3, soviet: 5 });
  });

  it('胜利阈值：轴心 10/12/10/7/3、苏联 8/6/8/11/14，判定回合为 12 月 + 回合 48', () => {
    expect(data.victoryThresholds.thresholds.map((t) => t.axis)).toEqual([10, 12, 10, 7, 3]);
    expect(data.victoryThresholds.thresholds.map((t) => t.soviet)).toEqual([8, 6, 8, 11, 14]);
    expect(data.victoryThresholds.thresholds.map((t) => t.turn)).toEqual([7, 19, 31, 43, 48]);
  });

  it('胜利城市 14 座、柏林/莫斯科 2 分、轴心侧 7 分 + 苏侧 9 分', () => {
    expect(data.victoryCities.cities).toHaveLength(14);
    const berlin = data.victoryCities.cities.find((c) => c.name === '柏林')!;
    const moscow = data.victoryCities.cities.find((c) => c.name === '莫斯科')!;
    expect(berlin).toMatchObject({ hex: '0327', points: 2 });
    expect(moscow).toMatchObject({ hex: '1306', points: 2 });
  });

  it('天气：6-9 月晴、12-2 月雪为固定；3/4/5/10/11 月掷骰变动', () => {
    expect(data.weather.fixedMonths.clear).toEqual(['06', '07', '08', '09']);
    expect(data.weather.fixedMonths.snow).toEqual(['12', '01', '02']);
    expect(data.weather.variableMonths).toEqual(['03', '04', '05', '10', '11']);
  });

  it('天气影响：雨雪双方用表 B、移动力上限 3、封冻与化雪例外条目齐备', () => {
    expect(data.weather.effects.crtOverride).toMatchObject({ useTable: 'B' });
    expect(data.weather.effects.movementCap.cap).toBe(3);
    const ids = data.weather.effects.exceptions.map((e) => e.id);
    expect(ids).toContain('first-winter-crt');
    expect(ids).toContain('swamp-lake-freeze');
    expect(ids).toContain('thaw');
  });

  it('天气判定表（回合记录表直读）：全链 official、冬季双路径、3月掷骰定4月', () => {
    const trs = data.weather.transitions;
    // 9月掷骰：1,2晴朗 / 3-6雨天 → 10月
    const sep = trs.find((t) => t.month === '09')!;
    expect(sep).toMatchObject({ fromWeather: 'clear', toMonth: '10', confidence: 'official' });
    expect(sep.rolls).toMatchObject({ '1': 'clear', '2': 'clear', '3': 'rain', '6': 'rain' });
    // 10月直转：晴朗→11月降雪；雨天→11月晴朗
    expect(trs.find((t) => t.month === '10' && t.fromWeather === 'clear')).toMatchObject({ to: 'snow', toMonth: '11' });
    expect(trs.find((t) => t.month === '10' && t.fromWeather === 'rain')).toMatchObject({ to: 'clear', toMonth: '11' });
    // 冬季双路径：11月降雪（早冬）→3月雨天；11月晴朗（晚冬）→3月降雪
    expect(trs.find((t) => t.month === '11' && t.fromWeather === 'snow')).toMatchObject({ to: 'rain', toMonth: '03' });
    expect(trs.find((t) => t.month === '11' && t.fromWeather === 'clear')).toMatchObject({ to: 'snow', toMonth: '03' });
    // 3月掷骰（两条路径同骰）：1,2,3晴朗 / 4,5,6雨天 → 4月
    const mar = trs.filter((t) => t.month === '03');
    expect(mar).toHaveLength(2);
    for (const m of mar) {
      expect(m.rolls).toMatchObject({ '1': 'clear', '3': 'clear', '4': 'rain', '6': 'rain' });
      expect(m.toMonth).toBe('04');
    }
    // 4月直转：晴朗→5月雨天；雨天→5月晴朗
    expect(trs.find((t) => t.month === '04' && t.fromWeather === 'clear')).toMatchObject({ to: 'rain', toMonth: '05' });
    expect(trs.find((t) => t.month === '04' && t.fromWeather === 'rain')).toMatchObject({ to: 'clear', toMonth: '05' });
    // 复核完成：无残留 provisional、无缺口
    expect(trs.every((t) => t.confidence === 'official')).toBe(true);
    expect(data.weather.gaps).toHaveLength(0);
  });

  it('增援回合标记：轴心✚ t12/t21/t29、苏联★ t2/t7-t11/t37、仆从国★绿 每年4月', () => {
    const by = (side: string) => data.reinforcements.markers.filter((m) => m.side === side && m.kind === 'reinforce').map((m) => m.turn);
    expect(by('axis')).toEqual([12, 21, 29]);
    expect(by('soviet')).toEqual([2, 7, 8, 9, 10, 11, 37]);
    const rebuild = data.reinforcements.markers.filter((m) => m.side === 'minor').map((m) => m.turn);
    expect(rebuild).toEqual([11, 23, 35, 47]);
    // 苏联 t7-t11 连续增援（第一个冬天反攻窗口）
    expect(by('soviet').filter((t) => t >= 7 && t <= 11)).toEqual([7, 8, 9, 10, 11]);
  });
});

describe('剧本数据（.vsav 官方提取）', () => {
  const data = loadRulesData();
  const s1 = data.scenarios.find((s) => s.id.includes('剧本1'))!;

  it('剧本 1 官方初始 VP：轴心 7 / 苏联 9（与城市表分值一致）', () => {
    expect(s1.globalProperties['轴心国城市分数']).toBe('7');
    expect(s1.globalProperties['苏联城市分数']).toBe('9');
    expect(s1.globalProperties['轴心国控制苏联城市分数']).toBe('0');
  });

  it('剧本 1 初设 169 算子', () => {
    expect(s1.units.length).toBe(169);
    expect(s1.unitCount).toBe(169);
  });

  it('初设含关键单位且六角号与辅助卡锚点一致', () => {
    const byName = (n: string) => s1.units.filter((u) => u.name === n);
    expect(byName('德国第16步兵集团军').length).toBeGreaterThan(0);
    expect(byName('苏联第8步兵集团军')![0]).toMatchObject({ hex: '0417' });
    expect(byName('苏联第10步兵集团军')![0]).toMatchObject({ hex: '0920' });
    expect(byName('德国第24坦克军')![0]).toMatchObject({ hex: '1121' });
  });

  it('莫斯科 1306 与柏林 0327 格上有算子/标记', () => {
    const moscow = s1.units.filter((u) => u.hex === '1306');
    expect(moscow.length).toBeGreaterThan(0);
    const berlin = s1.units.filter((u) => u.hex === '0327');
    expect(berlin.length).toBeGreaterThan(0);
  });

  it('剧本 3 天王星官方初始 VP：轴心 12 / 苏联 4', () => {
    const s3 = data.scenarios.find((s) => s.id.includes('剧本3'))!;
    expect(s3.globalProperties['轴心国城市分数']).toBe('12');
    expect(s3.globalProperties['苏联城市分数']).toBe('4');
  });
});
