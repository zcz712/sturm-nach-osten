# -*- coding: utf-8 -*-
"""v8 河流两遍法：原始青灰 mask 带状覆盖率出候选 → 顶点连通过滤（河=链、沼泽贴边=孤边）。
顶点几何：平顶六角 NE(48.9,-84.25) E(97.8,0) SE(48.9,84.25) SW(-48.9,84.25) W(-97.8,0) NW(-48.9,-84.25)
边端点：N=NW→NE, NE=NE→E, SE=E→SE, S=SE→SW, SW=SW→W, NW=W→NW"""
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(r'C:\Users\14931\Desktop\z-game')
CROPS = ROOT / 'vmod_extract' / 'images_split' / 'crops'
OUT = ROOT / 'sturm-nach-osten' / 'tools' / 'out'
img = Image.open(ROOT / 'vmod_extract' / 'images' / '地图.jpg').convert('RGB')
arr = np.asarray(img, dtype=np.int16)
H, W = arr.shape[:2]
r = arr[..., 0]; g = arr[..., 1]; b = arr[..., 2]
avg = (r + g + b) / 3
mask = (g >= r - 2) & (b >= g - 3) & (b - r >= 4) & (b - r <= 34) & (avg > 110) & (avg < 228) & (r - g < 12)
ys, xs = np.nonzero(mask)
pts_x = xs.astype(np.float32)
pts_y = ys.astype(np.float32)
print('slate px:', len(xs))

DX, DY, X0, Y0 = 146.7, 168.5, -9.0, 23.0
S = DX * 2 / 3
HH = DY / 2
VERT = {'NE': (S / 2, -HH), 'E': (S, 0), 'SE': (S / 2, HH), 'SW': (-S / 2, HH), 'W': (-S, 0), 'NW': (-S / 2, -HH)}
EDGES = {'N': ('NW', 'NE'), 'NE': ('NE', 'E'), 'SE': ('E', 'SE'), 'S': ('SE', 'SW'),
         'SW': ('SW', 'W'), 'NW': ('W', 'NW')}


def center(c, rr):
    vc = c + 12
    return X0 + vc * DX, Y0 + (rr - (0.5 if vc % 2 else 0.0)) * DY


def nb(c, rr):
    vc = c + 12
    if vc % 2:
        return {'N': (c, rr - 1), 'S': (c, rr + 1), 'NE': (c + 1, rr - 1), 'SE': (c + 1, rr),
                'NW': (c - 1, rr - 1), 'SW': (c - 1, rr)}
    return {'N': (c, rr - 1), 'S': (c, rr + 1), 'NE': (c + 1, rr), 'SE': (c + 1, rr + 1),
            'NW': (c - 1, rr), 'SW': (c - 1, rr + 1)}


cand = json.loads((OUT / 'map_candidates.json').read_text(encoding='utf-8'))
hexes = cand['hexes']
water = {k for k, v in hexes.items() if v['terrain'] == 'water'}

raw = {}
for key in hexes:
    if hexes[key]['terrain'] == 'water':
        continue
    c, rr = int(key[:2]), int(key[2:])
    cx, cy = center(c, rr)
    for side, (nc, nr) in nb(c, rr).items():
        nk = f'{nc:02d}{nr:02d}'
        if nk in water or nk not in hexes:
            continue
        ncx, ncy = center(nc, nr)
        mx, my = (cx + ncx) / 2, (cy + ncy) / 2
        if side in ('N', 'S'):
            tx, ty, nxs, nys = 1.0, 0.0, 0.0, 1.0
        else:
            dx_, dy_ = mx - cx, my - cy
            L = (dx_ * dx_ + dy_ * dy_) ** 0.5
            tx, ty = -dy_ / L, dx_ / L
            nxs, nys = dx_ / L, dy_ / L
        px_ = pts_x - mx
        py_ = pts_y - my
        along = px_ * tx + py_ * ty
        perp = px_ * nxs + py_ * nys
        in_band = (np.abs(along) <= 0.45 * S) & (np.abs(perp) <= 13)
        frac = int(in_band.sum()) / (0.9 * S * 26)
        if frac >= 0.10:
            raw[(key, side)] = frac

print('raw candidates:', len(raw))


def vkey(c, rr, vname):
    cx, cy = center(c, rr)
    vx, vy = VERT[vname]
    return (round(cx + vx), round(cy + vy))


def edge_ends(key, side):
    c, rr = int(key[:2]), int(key[2:])
    v1, v2 = EDGES[side]
    return vkey(c, rr, v1), vkey(c, rr, v2)


# 顶点连通过滤：两端点至少一端与其他候选边相接
cur = dict(raw)
for _ in range(2):
    vk_count = {}
    for (key, side) in cur:
        for v in edge_ends(key, side):
            vk_count.setdefault(v, set()).add((key, side))
    nxt = {}
    for (key, side), frac in cur.items():
        ends = edge_ends(key, side)
        deg = max(len(vk_count.get(ends[0], ())), len(vk_count.get(ends[1], ())))
        if deg >= 2:
            nxt[(key, side)] = frac
    cur = nxt
    print(f'after connectivity pass: {len(cur)}')

edges = {}
for (key, side), frac in cur.items():
    edges.setdefault(key, {})[side] = round(frac, 3)
n_riv = sum(len(v) for v in edges.values())
print('river edges:', n_riv, 'hexes:', len(edges))
for h, s in [('0922', 'NE'), ('1816', 'NE'), ('1816', 'SE'), ('2804', 'SE'), ('2804', 'NE'),
             ('0922', 'SE'), ('1816', 'NW'), ('1522', 'NW')]:
    v = edges.get(h, {})
    print('anchor', h, s, v.get(s, 'MISS'))

base = np.asarray(img, dtype=np.uint8).copy()
base[mask] = (210, 210, 235)
ov = Image.fromarray(base).resize((W // 2, H // 2))
dr = ImageDraw.Draw(ov)
for key, sides in edges.items():
    c, rr = int(key[:2]), int(key[2:])
    cx, cy = center(c, rr)
    for side in sides:
        v1, v2 = EDGES[side]
        (ax, ay), (bx, by) = VERT[v1], VERT[v2]
        dr.line([((cx + ax) / 2, (cy + ay) / 2), ((cx + bx) / 2, (cy + by) / 2)], fill=(0, 220, 60), width=3)
ov.save(CROPS / 'rivers_overlay5.png')
(OUT / 'river_candidates.json').write_text(
    json.dumps({'rivers': edges}, ensure_ascii=False), encoding='utf-8')
print('overlay5 saved')
