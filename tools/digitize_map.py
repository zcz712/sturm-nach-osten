# -*- coding: utf-8 -*-
"""v3：水域判据修正（含深海军蓝）+ 城市候选放宽 + 城镇候选（排除山地/水）→ 三张接触表。"""
import json
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(r'C:\Users\14931\Desktop\z-game')
CROPS = ROOT / 'vmod_extract' / 'images_split' / 'crops'
OUT = ROOT / 'sturm-nach-osten' / 'tools' / 'out'
img = Image.open(ROOT / 'vmod_extract' / 'images' / '地图.jpg').convert('RGB')
px = img.load()
W, H = img.size
DX, DY, X0, Y0 = 146.7, 168.5, -9.0, 23.0
S = DX * 2 / 3
HH = DY / 2


def center(c: int, r: int) -> tuple[float, float]:
    vc = c + 12
    return X0 + vc * DX, Y0 + (r - (0.5 if vc % 2 else 0.0)) * DY


def nb(c: int, r: int) -> dict:
    vc = c + 12
    if vc % 2:
        return {'N': (c, r - 1), 'S': (c, r + 1), 'NE': (c + 1, r - 1), 'SE': (c + 1, r),
                'NW': (c - 1, r - 1), 'SW': (c - 1, r)}
    return {'N': (c, r - 1), 'S': (c, r + 1), 'NE': (c + 1, r), 'SE': (c + 1, r + 1),
            'NW': (c - 1, r), 'SW': (c - 1, r + 1)}


def edge_mid(c, r, side):
    x, y = center(c, r)
    if side == 'N':
        return x, y - HH
    if side == 'S':
        return x, y + HH
    nc, nr = nb(c, r)[side]
    if not (1 <= nc <= 41 and 1 <= nr <= 33):
        return x, y
    nx, ny = center(nc, nr)
    return (x + nx) / 2, (y + ny) / 2


def is_blue(x: int, y: int) -> bool:
    if not (0 <= x < W and 0 <= y < H):
        return False
    r, g, b = px[x, y]
    if b - max(r, g) > 18 and b > 90:
        return True  # 亮蓝（波罗的海/河流）
    return (b - r > 18 and b - g > 10 and (r + g + b) / 3 < 135)  # 深海军蓝（黑海）


def blk(x, y, rr=5):
    rs = gs = bs = n = 0
    for dy in range(-rr, rr + 1, 2):
        for dx in range(-rr, rr + 1, 2):
            xx, yy = int(x + dx), int(y + dy)
            if 0 <= xx < W and 0 <= yy < H:
                p = px[xx, yy]
                rs += p[0]; gs += p[1]; bs += p[2]; n += 1
    return (rs / n, gs / n, bs / n) if n else (0.0, 0.0, 0.0)


hexinfo = {}
for c in range(1, 41):
    for r in range(1, 34):
        cx, cy = center(c, r)
        if not (40 <= cx < W - 40 and 40 <= cy < H - 40):
            continue
        key = f'{c:02d}{r:02d}'
        red = blue = total = 0
        for dy in range(-70, 71, 5):
            halfw = int(S * (1 - abs(dy) / (HH + 40)) + 20)
            for dx in range(-min(halfw, 90), min(halfw, 90) + 1, 5):
                xx, yy = int(cx + dx), int(cy + dy)
                if not (0 <= xx < W and 0 <= yy < H):
                    continue
                r_, g_, b_ = px[xx, yy]
                total += 1
                if r_ > 120 and r_ > g_ + 25 and r_ > b_ + 25:
                    red += 1
                if is_blue(xx, yy):
                    blue += 1
        hexinfo[key] = {'cx': cx, 'cy': cy, 'red': red / total, 'blue': blue / total}

for key, info in hexinfo.items():
    cx, cy = info['cx'], info['cy']
    if info['blue'] > 0.30:
        info['terrain'] = 'water'
        continue
    pts = [(cx + dx, cy + dy) for dy in (-8, 20, 48, 62) for dx in (-45, 0, 45)]
    pts += [(cx - 60, cy + 30), (cx + 60, cy + 30), (cx - 30, cy + 40), (cx + 30, cy + 40)]
    bright = []
    for x, y in pts:
        r, g, b = blk(x, y)
        if r > 120 and r > g + 25 and r > b + 25:
            continue
        bright.append((r + g + b) / 3)
    bright.sort()
    p50 = bright[len(bright) // 2] if bright else 255.0
    info['terrain'] = 'mountain' if p50 < 165 else ('swamp' if p50 < 224 else 'clear')
    info['p50'] = round(p50)

water = {k for k, v in hexinfo.items() if v['terrain'] == 'water'}

# 河流/湖泊格边
edges = {}
for key, info in hexinfo.items():
    c, r = int(key[:2]), int(key[2:])
    hits = []
    for side, (nc, nr) in nb(c, r).items():
        nk = f'{nc:02d}{nr:02d}'
        if nk in water or nk not in hexinfo:
            continue
        mx, my = edge_mid(c, r, side)
        cnt = 0
        for t in (0.28, 0.36, 0.44, 0.5, 0.56, 0.64, 0.72):
            if side in ('N', 'S'):
                ex, ey = mx + (t - 0.5) * 2 * S * 0.6, my
            else:
                ex, ey = info['cx'] + (mx - info['cx']) * 2 * t, info['cy'] + (my - info['cy']) * 2 * t
            if any(is_blue(int(ex), int(ey) + o) for o in (-4, 0, 4)):
                cnt += 1
        if cnt >= 2:
            # 蓝 run 宽度：湖（宽）vs 河（细）——沿垂直方向数连续蓝点
            run = 0
            best = 0
            for o in range(-24, 25, 3):
                if side in ('N', 'S'):
                    bx, by = mx + (0.5 - 0.5) * S, my + o
                else:
                    bx, by = mx, my + o
                if is_blue(int(bx), int(by)):
                    run += 1
                    best = max(best, run)
                else:
                    run = 0
            hits.append((side, 'lake' if best >= 5 else 'river'))
    if hits:
        edges[key] = hits

river_n = sum(1 for v in edges.values() for _, t in v if t == 'river')
lake_n = sum(1 for v in edges.values() for _, t in v if t == 'lake')
print('hexes', len(hexinfo), 'water', len(water), 'river', river_n, 'lake', lake_n)

cities = sorted(({'hex': k, 'red': round(v['red'], 3)} for k, v in hexinfo.items() if v['red'] > 0.015),
                key=lambda z: -z['red'])
print('city cand', len(cities))

# 城镇候选 v3：非水非山非城市、格心暗点（含偏移）
towns = []
for key, info in hexinfo.items():
    if info['terrain'] in ('water', 'mountain') or info['red'] > 0.015:
        continue
    c, r = int(key[:2]), int(key[2:])
    cx, cy = center(c, r)
    dark = n = 0
    for dy in range(0, 52, 3):
        for dx in range(-24, 25, 3):
            xx, yy = int(cx + dx), int(cy + dy)
            if not (0 <= xx < W and 0 <= yy < H):
                continue
            r_, g_, b_ = px[xx, yy]
            n += 1
            if r_ < 100 and g_ < 100 and b_ < 100:
                dark += 1
    if n and dark / n > 0.10:
        towns.append((key, round(dark / n, 2)))
towns.sort(key=lambda z: -z[1])
print('town cand', len(towns))

out = {'hexes': {k: {'terrain': v['terrain'], 'red': round(v['red'], 3), 'blue': round(v['blue'], 3),
                     **({'p50': v['p50']} if 'p50' in v else {})}
                 for k, v in sorted(hexinfo.items())},
       'edges': {k: v for k, v in sorted(edges.items())},
       'cityCandidates': cities, 'townCandidates': towns}
(OUT / 'map_candidates.json').write_text(json.dumps(out, ensure_ascii=False), encoding='utf-8')


def sheet(keys_labels, cols, name, size=150):
    tiles = []
    for k, lab in keys_labels:
        c, r = int(k[:2]), int(k[2:])
        cx, cy = center(c, r)
        if not (80 <= cx < W - 80 and 80 <= cy < H - 80):
            continue
        t = img.crop((int(cx) - 70, int(cy) - 70, int(cx) + 70, int(cy) + 70)).resize((size, size))
        dr = ImageDraw.Draw(t)
        dr.polygon([(size / 2 - S * .92, size / 2), (size / 2 - S * .46, size / 2 - HH * .92),
                    (size / 2 + S * .46, size / 2 - HH * .92), (size / 2 + S * .92, size / 2),
                    (size / 2 + S * .46, size / 2 + HH * .92), (size / 2 - S * .46, size / 2 + HH * .92)],
                   outline=(255, 0, 0), width=2)
        dr.text((4, 2), f'{k} {lab}', fill=(200, 0, 0))
        tiles.append(t)
    rows = (len(tiles) + cols - 1) // cols
    sh = Image.new('RGB', (cols * (size + 5) + 10, rows * (size + 5) + 10), (240, 240, 240))
    for i, t in enumerate(tiles):
        sh.paste(t, (10 + (i % cols) * (size + 5), 10 + (i // cols) * (size + 5)))
    sh.save(CROPS / name)
    print(name, len(tiles))


sheet([(c['hex'], str(c['red'])) for c in cities[:70]], 8, 'cities3_a.png')
sheet([(c['hex'], str(c['red'])) for c in cities[70:140]], 8, 'cities3_b.png')
sheet(towns[:70], 9, 'towns3_a.png')
sheet(towns[70:140], 9, 'towns3_b.png')
sheet(towns[140:210], 9, 'towns3_c.png')
