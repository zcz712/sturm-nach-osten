# -*- coding: utf-8 -*-
"""v4 河流检测：青灰带判据（g>=r-2, b>=g-3, 4<=b-r<=30, 亮度110-225, 非红），叠加图人工核验。"""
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

cand = json.loads((OUT / 'map_candidates.json').read_text(encoding='utf-8'))
hexinfo = cand['hexes']
water = {k for k, v in hexinfo.items() if v['terrain'] == 'water'}


def center(c, r):
    vc = c + 12
    return X0 + vc * DX, Y0 + (r - (0.5 if vc % 2 else 0.0)) * DY


def nb(c, r):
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


def slate(x, y) -> bool:
    if not (0 <= x < W and 0 <= y < H):
        return False
    r, g, b = px[int(x), int(y)]
    avg = (r + g + b) / 3
    return (g >= r - 2 and b >= g - 3 and 4 <= b - r <= 30 and 110 < avg < 225 and r - g < 12)


anchors = [('0922', 'NE'), ('1816', 'NE'), ('1816', 'SE'), ('2804', 'SE'), ('2804', 'NE')]

edges = {}
for key, info in hexinfo.items():
    if info['terrain'] == 'water':
        continue
    c, r = int(key[:2]), int(key[2:])
    for side, (nc, nr) in nb(c, r).items():
        nk = f'{nc:02d}{nr:02d}'
        if nk in water or nk not in hexinfo:
            continue
        mx, my = edge_mid(c, r, side)
        cx, cy = center(c, r)
        # 边切向
        if side in ('N', 'S'):
            tx, ty = 1.0, 0.0
        else:
            tx, ty = (my - cy), -(mx - cx)
            L = (tx * tx + ty * ty) ** 0.5
            tx, ty = tx / L, ty / L
        # 法向（指向边中线内外 ±10px 扫描找青灰带）
        if side in ('N', 'S'):
            nxs, nys = 0.0, 1.0
        else:
            nxs, nys = (mx - cx), (my - cy)
            Ln = (nxs * nxs + nys * nys) ** 0.5
            nxs, nys = nxs / Ln, nys / Ln
        hits = 0
        for t in (-0.32, -0.24, -0.16, -0.08, 0.0, 0.08, 0.16, 0.24, 0.32):
            ex, ey = mx + tx * S * t, my + ty * S * t
            ok = False
            for o in (-9, -6, -3, 0, 3, 6, 9):
                if slate(ex + nxs * o, ey + nys * o):
                    ok = True
                    break
            if ok:
                hits += 1
        if hits >= 5:
            edges.setdefault(key, []).append(side)

n_riv = sum(len(v) for v in edges.values())
print('river candidate edges:', n_riv, 'hexes:', len(edges))
for h, s in anchors:
    print('anchor', h, s, 'detected' if s in edges.get(h, []) else 'MISSED')

scale = 0.55
big = img.resize((int(W * scale), int(H * scale)))
dr = ImageDraw.Draw(big)
for key, sides in edges.items():
    c, r = int(key[:2]), int(key[2:])
    for side in sides:
        mx, my = edge_mid(c, r, side)
        if side in ('N', 'S'):
            ex, ey = mx + S / 2, my
        else:
            nc, nr = nb(c, r)[side]
            nx, ny = center(nc, nr) if (1 <= nc <= 41 and 1 <= nr <= 33) else (mx, my)
            ex, ey = nx, ny
        dr.line([(mx * scale, my * scale), (ex * scale, ey * scale)], fill=(255, 0, 255), width=4)
for h, side in anchors:
    c, r = int(h[:2]), int(h[2:])
    mx, my = edge_mid(c, r, side)
    dr.ellipse([mx * scale - 14, my * scale - 14, mx * scale + 14, my * scale + 14],
               outline=(0, 200, 0), width=4)
big.save(CROPS / 'rivers_overlay.png')

lake_edges = []
for key in water:
    c, r = int(key[:2]), int(key[2:])
    for side, (nc, nr) in nb(c, r).items():
        nk = f'{nc:02d}{nr:02d}'
        if nk not in water and nk in hexinfo:
            pair = sorted([key, nk])
            lake_edges.append(f'{pair[0]}-{pair[1]}')
lake_edges = sorted(set(lake_edges))
print('lake/shore edges (water-land):', len(lake_edges))
(OUT / 'river_candidates.json').write_text(
    json.dumps({'rivers': edges, 'shores': lake_edges}, ensure_ascii=False), encoding='utf-8')
