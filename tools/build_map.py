# -*- coding: utf-8 -*-
"""生成 src/rules-data/map.json：terrain 采样 + 城市/工厂/港口/产油 + 河流边（人工转录）
数据档：terrain=provisional-photointerp；VP/工厂=official；城市tier/河流=provisional-manual"""
import json
from pathlib import Path

ROOT = Path(r'C:\Users\14931\Desktop\z-game')
OUT = ROOT / 'sturm-nach-osten' / 'tools' / 'out'
SRC = ROOT / 'sturm-nach-osten' / 'src' / 'rules-data'

cand = json.loads((OUT / 'map_candidates.json').read_text(encoding='utf-8'))
hexes = cand['hexes']

DX, DY = 146.7, 168.5


def nb(c, r):
    vc = c + 12
    if vc % 2:
        return {'N': (c, r - 1), 'S': (c, r + 1), 'NE': (c + 1, r - 1), 'SE': (c + 1, r),
                'NW': (c - 1, r - 1), 'SW': (c - 1, r)}
    return {'N': (c, r - 1), 'S': (c, r + 1), 'NE': (c + 1, r), 'SE': (c + 1, r + 1),
            'NW': (c - 1, r), 'SW': (c - 1, r + 1)}


# ---------- 城市清单（2026-12-17 四象限读图+满分辨率复核；VP=官方辅助卡、工厂=官方 marker/剧本初设） ----------
# (hex, name, tier, flags)
CITIES = [
    # VP 14 城（official-vmod 玩家辅助卡2）
    ('0327', '柏林', 'vp', 'vp2'), ('1130', '维也纳', 'vp', 'vp1'), ('0729', '布拉格', 'vp', 'vp1'),
    ('1428', '布达佩斯', 'vp', 'vp1'), ('2425', '布加勒斯特', 'vp', 'vp1'), ('0922', '华沙', 'vp', 'vp1'),
    ('1306', '莫斯科', 'vp', 'vp2|factory'), ('0308', '列宁格勒', 'vp', 'vp1|port|factory'), ('1816', '基辅', 'vp', 'vp1'),
    ('3018', '塞瓦斯托波尔', 'vp', 'vp1|port'), ('2911', '罗斯托夫', 'vp', 'vp1|port|factory'),
    ('2804', '斯大林格勒', 'vp', 'vp1|factory'), ('2108', '沃罗涅日', 'vp', 'vp1'), ('3907', '格罗兹尼', 'vp', 'vp1|oil'),
    ('2211', '哈尔科夫', 'metro', 'factory'),
    # 大城市（非 VP）
    ('1211', '斯摩棱斯克', 'metro', ''), ('0225', '斯德丁', 'metro', 'port'), ('0528', '德累斯顿', 'metro', ''),
    ('0429', '莱比锡', 'metro', ''), ('0228', '马格德堡', 'metro', ''), ('1125', '克拉科夫', 'metro', ''),
    ('1126', '卡托维采', 'metro', ''), ('2414', '第聂伯罗彼得罗夫斯克', 'metro', 'factory'),
    ('2611', '斯大林诺', 'metro', 'factory'), ('1708', '图拉', 'metro', 'factory'),
    ('1501', '高尔基', 'metro', 'factory'), ('1203', '雅罗斯拉夫尔', 'metro', ''),
    ('0520', '柯尼斯堡', 'metro', 'port'), ('2630', '索菲亚', 'metro', ''), ('1730', '贝尔格莱德', 'metro', ''),
    # 小城市
    ('0924', '罗兹', 'city', ''), ('0525', '波兹南', 'city', ''), ('0522', '但泽', 'city', 'port'),
    ('0422', '格丁尼亚', 'city', 'port'), ('1122', '卢布林', 'city', ''), ('0916', '维尔纽斯', 'city', ''),
    ('0717', '考纳斯', 'city', ''), ('0721', '阿伦施泰因', 'city', ''), ('0312', '塔林', 'city', 'port'),
    ('1029', '布尔诺', 'city', ''), ('0927', '俄斯特拉发', 'city', ''), ('0513', '塔尔图', 'city', ''),
    ('1213', '维捷布斯克', 'city', ''), ('1214', '莫吉廖夫', 'city', ''), ('1514', '戈梅利', 'city', ''),
    ('1315', '博布鲁伊斯克', 'city', ''), ('1510', '布良斯克', 'city', ''), ('1609', '奥廖尔', 'city', ''),
    ('1810', '库尔斯克', 'city', ''), ('2005', '坦波夫', 'city', ''), ('1605', '梁赞', 'city', ''),
    ('1608', '卡卢加', 'city', ''), ('2213', '波尔塔瓦', 'city', ''), ('2116', '克列缅丘格', 'city', ''),
    ('2121', '基什尼奥夫', 'city', ''), ('2222', '雅西', 'city', ''), ('2323', '加拉茨', 'city', 'port'),
    ('2624', '康斯坦察', 'city', 'port'), ('2325', '普洛耶什蒂', 'city', 'oil'), ('2818', '辛菲罗波尔', 'city', ''),
    ('3313', '克拉斯诺达尔', 'city', ''), ('3615', '新罗西斯克', 'city', 'port'), ('4012', '巴统', 'city', 'port'),
    ('2102', '奔萨', 'city', ''), ('2502', '萨拉托夫', 'city', ''), ('2610', '伏罗希洛夫格勒', 'city', ''),
    ('3116', '刻赤', 'city', 'port'), ('2713', '马里乌波尔', 'city', 'port'), ('2812', '塔甘罗格', 'city', 'port'),
    ('1919', '文尼察', 'city', ''), ('1723', '切尔诺夫策', 'city', ''), ('2318', '尼古拉耶夫', 'city', 'port'),
    ('1107', '加里宁', 'city', ''), ('1004', '雷宾斯克', 'city', ''), ('1108', '勒热夫', 'city', ''),
    ('2729', '普罗夫迪夫', 'city', ''),
    # 城镇
    ('0311', '纳尔瓦', 'town', ''), ('0511', '普斯科夫', 'town', ''), ('0413', '派尔努', 'town', ''),
    ('0911', '大卢基', 'town', ''), ('0708', '沃尔霍夫', 'town', ''), ('0507', '季赫温', 'town', ''),
    ('1303', '伊万诺沃', 'town', ''), ('1506', '科洛姆纳', 'town', ''), ('1907', '利佩茨克', 'town', ''),
    ('1908', '叶列茨', 'town', ''), ('1707', '斯大林诺戈尔斯克', 'town', ''), ('1912', '苏梅', 'town', ''),
    ('1813', '科诺托普', 'town', ''), ('1113', '奥尔沙', 'town', ''), ('1719', '别尔季切夫', 'town', ''),
    ('1718', '日托米尔', 'town', ''), ('1617', '科罗斯坚', 'town', ''), ('1918', '乌曼', 'town', ''),
    ('2417', '赫尔松', 'town', ''), ('2810', '沙赫特', 'town', ''), ('1520', '罗夫诺', 'town', ''),
    ('1320', '平斯克', 'town', ''), ('1420', '科韦利', 'town', ''), ('1120', '布列斯特-立陶夫斯克', 'town', ''),
    ('0920', '比亚韦斯托克', 'town', ''), ('1218', '巴拉诺维奇', 'town', ''), ('0517', '希奥利艾', 'town', ''),
    ('0718', '蒂尔西特', 'town', ''), ('1023', '拉多姆', 'town', ''), ('3708', '莫兹多克', 'town', ''),
    ('3609', '皮亚季戈尔斯克', 'town', ''), ('3714', '索契', 'town', ''), ('3412', '迈科普', 'town', 'oil'),
    ('3307', '埃利斯塔', 'town', ''), ('2511', '斯拉维扬斯克', 'town', ''), ('2210', '别尔哥罗德', 'town', ''),
    ('0914', '波洛茨克', 'town', ''), ('0510', '卢加', 'town', ''), ('1311', '叶利尼亚', 'town', ''),
]

# ---------- 河流（人工转录，格序列；2026-12-17 四象限读图 provisional） ----------
RIVER_SEQUENCES = {
    '伏尔加河 Volga (北段)': ['2804', '2803', '2902', '3002', '3102', '3101', '3201', '3301'],
    '伏尔加河 Volga (下游)': ['2804', '2805', '2906', '3007', '3107', '3208', '3309', '3409'],
    '奥卡河 Oka': ['1709', '1708', '1608', '1607', '1606', '1605', '1604', '1503', '1502', '1501'],
    '顿河 Don': ['2108', '2209', '2309', '2409', '2509', '2608', '2708', '2808', '2908', '2810', '2811', '2911'],
    '北顿涅茨河 Donets': ['2210', '2211', '2311', '2411', '2511', '2611', '2711', '2811', '2911'],
    '米乌斯河 Mius': ['2710', '2810', '2811'],
    '第聂伯河 Dnieper': ['0910', '1010', '1111', '1211', '1212', '1113', '1114', '1214', '1314', '1414',
                        '1514', '1615', '1715', '1816', '2016', '2116', '2216', '2316', '2415', '2414',
                        '2315', '2316', '2317', '2418'],
    '杰斯纳河 Desna': ['1510', '1511', '1611', '1711', '1811', '1912', '1913', '1814', '1815'],
    '别列津纳河 Berezina': ['1412', '1413', '1314', '1315'],
    '普肖尔河 Psel': ['1912', '1913', '2014', '2115', '2116'],
    '西德维纳河 W.Dvina': ['1213', '1113', '1014', '0914', '0814', '0713', '0613', '0513', '0413', '0314', '0214'],
    '涅曼河 Niemen': ['0916', '0817', '0717', '0617', '0517', '0418'],
    '维斯瓦河 Vistula': ['1126', '1125', '1025', '0924', '0923', '0922', '0822', '0722', '0622', '0522'],
    '桑河 San': ['1422', '1423', '1324', '1225', '1125'],
    '西布格河 Bug': ['0922', '0921', '1021', '1020', '1120', '1121', '1221', '1321', '1320'],
    '德涅斯特河 Dniester': ['1522', '1622', '1723', '1823', '1923', '2022', '2122', '2222', '2322', '2422'],
    '普鲁特河 Prut': ['1724', '1824', '1924', '2024', '2124', '2223', '2323'],
    '南布格河 S.Bug': ['1919', '2019', '2119', '2218', '2318'],
    '多瑙河 Danube': ['1130', '1230', '1330', '1430', '1529', '1629', '1729', '1730', '1829', '1929',
                     '2029', '2128', '2228', '2327', '2325', '2425'],
    '蒂萨河 Tisza': ['1428', '1529', '1528', '1628', '1729'],
    '沃尔霍夫河 Volkhov': ['0609', '0509', '0508', '0507', '0406', '0306', '0206'],
    '卢加河 Luga': ['0510', '0410', '0310', '0211', '0111'],
    '涅瓦河 Neva': ['0306', '0307', '0308'],
    '库班河 Kuban': ['3309', '3310', '3211', '3212', '3113'],
    '捷列克河 Terek': ['3707', '3807', '3907', '4008'],
}

# ---------- 生成 ----------
def hex_ok(k):
    return k in hexes


river_edges = []
seen_river = set()
skipped = []


def hex_to_cr(k):
    return int(k[:2]), int(k[2:])


def neighbors_cr(c, r):
    return list(nb(c, r).values())


def bridging_path(a, b, max_depth=3):
    """六角网格上 BFS 找 a→b 的最短相邻格路径（含端点），找不到返回 None。"""
    from collections import deque
    if a == b:
        return [a]
    prev = {a: None}
    q = deque([a])
    while q:
        cur = q.popleft()
        if len(prev) > 400 or (prev.get(cur) is not None and len(bin(1)) > 0):
            pass
        cc, rr = hex_to_cr(cur)
        for nxt in neighbors_cr(cc, rr):
            nk = f'{nxt[0]:02d}{nxt[1]:02d}'
            if nk in prev or not (1 <= nxt[0] <= 41 and 1 <= nxt[1] <= 33) or nk not in hexes:
                continue
            prev[nk] = cur
            if nk == b:
                path = [b]
                while prev[path[-1]] is not None:
                    path.append(prev[path[-1]])
                return list(reversed(path))
            # 防爆：只扩 3 步
            depth = 0
            t = nk
            while prev[t] is not None:
                depth += 1
                t = prev[t]
            if depth >= max_depth:
                continue
            q.append(nk)
    return None


for name, seq in RIVER_SEQUENCES.items():
    expanded = [seq[0]]
    for a, b in zip(seq, seq[1:]):
        if not (hex_ok(a) and hex_ok(b)):
            skipped.append(f'{name}: {a}-{b} out of map')
            continue
        ca, ra = hex_to_cr(a)
        cb, rb = hex_to_cr(b)
        if (cb, rb) not in neighbors_cr(ca, ra):
            mid = bridging_path(a, b)
            if mid is None:
                skipped.append(f'{name}: {a}-{b} not adjacent')
                expanded.append(b)
                continue
            expanded.extend(mid[1:])
        else:
            expanded.append(b)
    for a, b in zip(expanded, expanded[1:]):
        ca, ra = hex_to_cr(a)
        cb, rb = hex_to_cr(b)
        side = next((s for s, n in nb(ca, ra).items() if n == (cb, rb)), None)
        if side is None:
            skipped.append(f'{name}: {a}-{b} unresolved')
            continue
        # 河链止于陆地格：入海/入湖段由岸线（lakeEdges）表达，不入 riverEdges
        if hexes[a]['terrain'] == 'water' or hexes[b]['terrain'] == 'water':
            continue
        key = '-'.join(sorted([a, b]))
        if key in seen_river:
            continue  # 多条河共用同一格边（汇流/共线）：跨河判定只看有无
        seen_river.add(key)
        river_edges.append([a, b, side])
if skipped:
    print('RIVER SKIPPED:')
    for s in skipped:
        print(' ', s)


city_map = {}
dupes = []
for h, name, tier, flags in CITIES:
    if h in city_map:
        dupes.append(h)
        continue
    fl = flags.split('|') if flags else []
    d = {'name': name, 'tier': tier}
    vp = [f for f in fl if f.startswith('vp')]
    if vp:
        d['vp'] = int(vp[0][2:])
    for f, key in [('factory', 'factory'), ('port', 'port'), ('oil', 'oil')]:
        if f in fl:
            d[key] = True
    city_map[h] = d
if dupes:
    print('DUPLICATE city hexes:', dupes)

for h in ['1306', '0308', '1501', '1708', '2211', '2414', '2804', '2611', '2911']:
    if h not in city_map:
        print('FACTORY hex missing in city list:', h)
    elif not city_map[h].get('factory'):
        print('FACTORY flag missing:', h)

# 罗斯托夫 2911 的 factory 标 provisional（vmod 模块「顿涅茨克」marker 位置）
if city_map.get('2911', {}).get('factory'):
    city_map['2911']['factoryProvisional'] = True

out_hexes = {}
water_city_fixed = []
for k, v in sorted(hexes.items()):
    terrain = v['terrain']
    if k in city_map and terrain == 'water':
        # 城市格水色来自海湾/河湾溢色：城市在陆地上，强制 clear
        terrain = 'clear'
        water_city_fixed.append(k)
    hexes[k]['terrain'] = terrain  # 回写，后续 water 集合与岸线推导用修正后的地形
    e = {'terrain': terrain, 'source': 'provisional-photointerp'}
    if k in city_map:
        e['city'] = city_map[k]
        e['source'] = 'city-merged'
    out_hexes[k] = e
if water_city_fixed:
    print('water->clear for cities:', water_city_fixed)

# ---------- 岸线（water-land 边界）：在城市格修正之后推导 ----------
water = {k for k, v in hexes.items() if v['terrain'] == 'water'}
lake_edges = set()
for k in water:
    c, r = int(k[:2]), int(k[2:])
    for side, n in nb(c, r).items():
        nk = f'{n[0]:02d}{n[1]:02d}'
        if nk in hexes and nk not in water:
            lake_edges.add(tuple(sorted([k, nk])))

doc = {
    'id': 'map',
    'meta': {
        'source': 'official-vmod + provisional',
        'sourceRef': 'vmod_extract/images/地图.jpg 采样 + 2026-12-17 四象限人工转录；VP=玩家辅助卡2、工厂=vsav marker+剧本初设',
        'grid': {'x0': -9.0, 'y0': 23.0, 'dx': 146.7, 'dy': 168.5, 'oddColShiftRows': 0.5,
                 'note': 'fit_grid.py 98 摆位拟合 mean19.7px；官方 HexGrid y0=43 与拟合不符，以拟合为准'},
        'terrainSource': 'provisional-photointerp',
        'citySource': 'provisional-manual (VP/factory=official)',
        'riverSource': 'provisional-manual',
        'notes': [
            '印刷地图局部变形（柏林/加里宁/勒热夫一带约半格）：数据层以印刷格号与官方剧本格号为准，网格公式仅用于采样与渲染。',
            '「顿涅茨克」工厂 marker 位于 2911（罗斯托夫格）为 vmod 模块现状，与辅助卡罗斯托夫=VP 城冲突，工厂总数 9 以模块口径暂记，待规则书核验。',
            '封冻线/斯大林线/地图边缘补给源均为 provisional 空集或近似，待规则书与地图精读补齐。',
            '河流为自由曲线穿越格边的人工转录主链（±1 格边），部分跨格跳步由六角 BFS 桥接，桥接段可能有偏差；小河未收录（已知缺口：易北河、奥得河上游、维斯瓦河源头段、莫斯科河、卡马河等）。',
            '城市格若采样为水面则强制 clear（但泽/塔甘罗格等海湾城市的水色来自海湾溢色）。',
        ],
    },
    'hexes': out_hexes,
    'riverEdges': river_edges,
    'lakeEdges': [list(e) for e in sorted(lake_edges)],
    'frozenEdges': [],
    'stalinLine': [],
    'supplySources': {'axis': ['0131', '0231', '0331'], 'soviet': []},
}

(SRC / 'map.json').write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding='utf-8')
metro = sum(1 for c in city_map.values() if c['tier'] == 'metro')
vp = sum(1 for c in city_map.values() if c['tier'] == 'vp')
city = sum(1 for c in city_map.values() if c['tier'] == 'city')
town = sum(1 for c in city_map.values() if c['tier'] == 'town')
print(f'hexes={len(out_hexes)} cities vp={vp} metro={metro} city={city} town={town} '
      f'riverEdges={len(river_edges)} lakeEdges={len(lake_edges)}')
print('map.json written')
