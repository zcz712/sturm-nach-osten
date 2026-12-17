import { describe, expect, it } from 'vitest';
import {
  areAdjacent,
  EDGE_SIDES,
  hexDistance,
  hexNeighbors,
  neighborAt,
  parseHex,
} from '../src/core/hex.js';
import { loadRulesData, lookupCrt, validateMap } from '../src/core/rules-data.js';

const data = loadRulesData();
const map = data.map;

describe('core/hex 六角几何', () => {
  it('格号解析与范围', () => {
    expect(parseHex('1306')).toEqual({ col: 13, row: 6 });
    expect(parseHex('0101')).toEqual({ col: 1, row: 1 });
    expect(parseHex('0001')).toBeNull();
    expect(parseHex('4134')).toBeNull(); // 行越界（最大 33）
    expect(parseHex('abcd')).toBeNull();
  });

  it('邻接映射与网格公式一致（奇列上移半行）', () => {
    // 奇列（col+12 奇 ⇔ col 奇）：NE=(c+1,r-1)、SE=(c+1,r)
    expect(hexNeighbors(1, 8).NE).toEqual({ col: 2, row: 7 });
    expect(hexNeighbors(1, 8).SE).toEqual({ col: 2, row: 8 });
    // 偶列：NE=(c+1,r)、SE=(c+1,r+1)
    expect(hexNeighbors(2, 8).NE).toEqual({ col: 3, row: 8 });
    expect(hexNeighbors(2, 8).SE).toEqual({ col: 3, row: 9 });
  });

  it('相邻双向一致（抽样 100 条）', () => {
    let checked = 0;
    for (const [a, b, side] of map.riverEdges.slice(0, 100)) {
      expect(areAdjacent(a, b)).toBe(side);
      // b → a 也必须相邻（双向一致）
      const backSide = areAdjacent(b, a);
      expect(backSide, `${a}-${b} 双向`).not.toBeNull();
      expect(neighborAt(b, backSide!)).toBe(a);
      checked++;
    }
    expect(checked).toBe(100);
  });

  it('距离：相邻=1、对角=2、不变式（对称）', () => {
    expect(hexDistance('1306', '1307')).toBe(1);
    expect(hexDistance('1306', '1406')).toBe(1); // 偶列 NE
    expect(hexDistance('0101', '0202')).toBe(2); // 非相邻的对角
    for (const [a, b] of map.riverEdges.slice(0, 50)) {
      expect(hexDistance(a, b)).toBe(1);
      expect(hexDistance(b, a)).toBe(1);
    }
  });

  it('neighborAt：合法方向出界返回 null', () => {
    expect(neighborAt('0101', 'N')).toBeNull();
    expect(neighborAt('0101', 'S')).toBe('0102');
    expect(neighborAt('1306', 'NW')).toBe('1205');
    expect(neighborAt('1306', 'zz' as never)).toBeNull();
  });
});

describe('map.json 数据完整性', () => {
  it('校验器全绿（加载时已跑一遍，此处防回归）', () => {
    expect(validateMap(map, data.victoryCities)).toEqual([]);
  });

  it('1240 格全解析（有效区 40x31），地形四类分布', () => {
    const terrains = new Set(Object.values(map.hexes).map((h) => h.terrain));
    expect(terrains).toEqual(new Set(['clear', 'water', 'swamp', 'mountain']));
    expect(Object.keys(map.hexes).length).toBe(40 * 31);
    // 矩形完整性：40x31 无缺格
    for (let c = 1; c <= 40; c++) {
      for (let r = 1; r <= 31; r++) {
        const hex = `${String(c).padStart(2, '0')}${String(r).padStart(2, '0')}`;
        expect(map.hexes[hex], hex).toBeDefined();
      }
    }
  });

  it('VP 14 城与官方辅助卡一致（数据交叉，R-20）', () => {
    const vpCities = Object.entries(map.hexes)
      .filter(([, h]) => h.city?.tier === 'vp')
      .map(([hex, h]) => ({ hex, name: h.city!.name, vp: h.city!.vp, factory: h.city!.factory ?? false }));
    expect(vpCities.length).toBe(14);
    const byCard = new Map(data.victoryCities.cities.map((c) => [c.hex, c]));
    for (const c of vpCities) {
      const card = byCard.get(c.hex);
      expect(card, `${c.name}(${c.hex}) 应在辅助卡`).toBeDefined();
      expect(c.vp).toBe(card!.points);
    }
    expect(vpCities.filter((c) => c.hex === '0327')).toHaveLength(1); // 柏林
    expect(vpCities.find((c) => c.hex === '0327')!.vp).toBe(2);
    expect(vpCities.find((c) => c.hex === '1306')!.vp).toBe(2);
  });

  it('9 座工厂城（R-02 依据；2911 为 provisional 例外）', () => {
    const factories = Object.entries(map.hexes).filter(([, h]) => h.city?.factory);
    expect(factories.length).toBe(9);
    const hexes = factories.map(([h]) => h).sort();
    expect(hexes).toContain('1306'); // 莫斯科
    expect(hexes).toContain('0308'); // 列宁格勒
    expect(hexes).toContain('1708'); // 图拉（满分辨率复核修正，M0 旧 1607 为奇列偏移误差）
    expect(hexes).toContain('2414'); // 第聂伯罗彼得罗夫斯克（剧本初设印刷格号）
    const rostov = map.hexes['2911']!.city!;
    expect(rostov.factory).toBe(true);
    expect(rostov.factoryProvisional).toBe(true); // vmod「顿涅茨克」marker 位置疑点
  });

  it('R-22 勘误：0521-0522 格边全海（0521 为水面格、0522 为但泽城岸格）', () => {
    // 勘误口径：0521-0522 之间的 hexside 被标为全海（海岸线）；
    // 0521 本体水面、0522 为但泽（城市在岸上，v1 数据 0521 water / 0522 city）
    expect(map.hexes['0521']!.terrain).toBe('water');
    expect(map.hexes['0522']!.city?.name).toBe('但泽');
    expect(map.hexes['0522']!.city?.port).toBe(true);
    expect(map.hexes['0522']!.terrain).not.toBe('water');
  });

  it('河流边全合法：相邻、去重、端点非水面', () => {
    const seen = new Set<string>();
    for (const [a, b, side] of map.riverEdges) {
      expect(EDGE_SIDES).toContain(side);
      expect(areAdjacent(a, b)).toBe(side);
      const key = [a, b].sort().join('-');
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      expect(map.hexes[a]!.terrain).not.toBe('water');
      expect(map.hexes[b]!.terrain).not.toBe('water');
    }
    expect(map.riverEdges.length).toBeGreaterThan(150);
  });

  it('湖岸恰一端为 water', () => {
    for (const [a, b] of map.lakeEdges) {
      const ta = map.hexes[a]!.terrain === 'water';
      const tb = map.hexes[b]!.terrain === 'water';
      expect(ta !== tb).toBe(true);
    }
    expect(map.lakeEdges.length).toBeGreaterThan(200);
  });

  it('堆叠上限映射与 R-26 抽查（vp7/metro5/city4/town3）', () => {
    const stackCap = (tier: string): number =>
      ({ vp: 7, metro: 5, city: 4, town: 3 })[tier] ?? 0;
    const kiev = map.hexes['1816']!.city!; // 基辅
    const smolensk = map.hexes['1211']!.city!; // 斯摩棱斯克
    const lublin = map.hexes['1122']!.city!; // 卢布林
    const pinsk = map.hexes['1320']!.city!; // 平斯克
    expect(kiev.tier).toBe('vp');
    expect(smolensk.tier).toBe('metro');
    expect(lublin.tier).toBe('city');
    expect(pinsk.tier).toBe('town');
    expect(stackCap(kiev.tier)).toBe(7);
    expect(stackCap(smolensk.tier)).toBe(5);
    expect(stackCap(lublin.tier)).toBe(4);
    expect(stackCap(pinsk.tier)).toBe(3);
  });

  it('城市格不允许落在水面格上', () => {
    for (const [hex, h] of Object.entries(map.hexes)) {
      if (h.city) expect(h.terrain, `${hex} ${h.city.name}`).not.toBe('water');
    }
  });

  it('地图 edge 向链引用数据齐备（CRT/天气/VP 联合加载仍全绿）', () => {
    expect(lookupCrt(data.crtA, '7:1', 6)).toBe('DE');
    expect(data.spTable.monthly.length).toBe(48);
  });
});
