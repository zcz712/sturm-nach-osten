# -*- coding: utf-8 -*-
"""v5 河流检测：青灰掩码 → 连通域 → 细长特征（长度/宽度）筛选 → 河网掩码 → 格边命中。
输出河网叠加图与 riverEdges 候选。"""
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(r'C:\Users\14931\Desktop\z-game')
CROPS = ROOT / 'vmod_extract' / 'images_split' / 'crops'
OUT = ROOT / 'sturm-nach-osten' / 'tools' / 'out'
img = Image.open(ROOT / 'vmod_extract' / 'images' / '地图.jpg').convert('RGB')
arr = np.asarray(img, dtype=np.int16)
H, W = arr.shape[:2]
r = arr[..., 0]; g = arr[..., 1]; b = arr[..., 2]
avg = (r + g + b) / 3

# 1) 青灰掩码（河流颜色，含淡青）
mask = (g >= r - 2) & (b >= g - 3) & (b - r >= 4) & (b - r <= 34) & (avg > 110) & (avg < 228) & (r - g < 12)
print('slate pixels:', int(mask.sum()))

# 2) 连通域
lab, n = ndimage.label(mask)
print('components:', n)
sizes = ndimage.sum(mask, lab, range(1, n + 1))
objs = ndimage.find_objects(lab)

# 3) 细长特征筛选：bbox 长边>=180px 且 (面积/长边) 平均宽 <=42px，且 bbox 不在面板区
river_ids = []
for i, sl in enumerate(objs):
    if sl is None:
        continue
    y0, y1 = sl[0].start, sl[0].stop
    x0, x1 = sl[1].start, sl[1].stop
    bw, bh = x1 - x0, y1 - y0
    long_side = max(bw, bh)
    area = sizes[i]
    mean_w = area / max(long_side, 1)
    if long_side >= 180 and mean_w <= 42 and x0 > 1700:
        river_ids.append(i + 1)
print('river-like components:', len(river_ids))

river_mask = np.isin(lab, river_ids)
print('river mask px:', int(river_mask.sum()))

# 河网叠加图（红色半透明）
vis = np.asarray(img, dtype=np.uint8).copy()
vis[river_mask] = (255, 0, 90)
Image.fromarray(vis).resize((W // 2, H // 2)).save(CROPS / 'river_mask_half.png')

# 4) 格边命中：每条格边取 7 个采样点，法向 ±9px 内命中河网掩码 >=4 个 → 河
DX, DY, X0, Y0 = 146.7, 168.5, -9.0, 23.0
S = DX * 2 / 3
HH = DY / 2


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


def edge_mid(c, rr, side):
    x, y = center(c, rr)
    if side == 'N':
        return x, y - HH
    if side == 'S':
        return x, y + HH
    nc, nr = nb(c, rr)[side]
    if not (1 <= nc <= 41 and 1 <= nr <= 33):
        return x, y
    nx, ny = center(nc, nr)
    return (x + nx) / 2, (y + ny) / 2


cand = json.loads((OUT / 'map_candidates.json').read_text(encoding='utf-8'))
hexes = cand['hexes']
water = {k for k, v in hexes.items() if v['terrain'] == 'water'}


def hit(nx_, ny_) -> bool:
    x, y = int(nx_), int(ny_)
    if 0 <= x < W and 0 <= y < H:
        return bool(river_mask[y, x])
    return False


edges = {}
for key in hexes:
    if hexes[key]['terrain'] == 'water':
        continue
    c, rr = int(key[:2]), int(key[2:])
    for side, (nc, nr) in nb(c, rr).items():
        nk = f'{nc:02d}{nr:02d}'
        if nk in water or nk not in hexes:
            continue
        mx, my = edge_mid(c, rr, side)
        cx, cy = center(c, rr)
        if side in ('N', 'S'):
            tx, ty, nxs, nys = 1.0, 0.0, 0.0, 1.0
        else:
            dx_, dy_ = mx - cx, my - cy
            L = (dx_ * dx_ + dy_ * dy_) ** 0.5
            tx, ty = -dy_ / L, dx_ / L
            nxs, nys = dx_ / L, dy_ / L
        hits = 0
        for t in (-0.33, -0.22, -0.11, 0.0, 0.11, 0.22, 0.33):
            ex, ey = mx + tx * S * t, my + ty * S * t
            if any(hit(ex + nxs * o, ey + nys * o) for o in (-9, -5, 0, 5, 9)):
                hits += 1
        if hits >= 4:
            edges.setdefault(key, []).append(side)

n_riv = sum(len(v) for v in edges.values())
print('river edges:', n_riv, 'hexes:', len(edges))

# 叠加核验图：河网掩码暗化底 + 品红检测边
base = np.asarray(img, dtype=np.uint8).copy()
base[river_mask] = (255, 0, 90)
ov = Image.fromarray(base).resize((W // 2, H // 2))
dr = ImageDraw.Draw(ov)
for key, sides in edges.items():
    c, rr = int(key[:2]), int(key[2:])
    for side in sides:
        mx, my = edge_mid(c, rr, side)
        if side in ('N', 'S'):
            ex, ey = mx + S / 2, my
        else:
            nc, nr = nb(c, rr)[side]
            ex, ey = center(nc, nr) if (1 <= nc <= 41 and 1 <= nr <= 33) else (mx, my)
        dr.line([(mx / 2, my / 2), (ex / 2, ey / 2)], fill=(0, 255, 120), width=3)
ov.save(CROPS / 'rivers_overlay2.png')

# 锚点核验
for h, s in [('0922', 'NE'), ('1816', 'NE'), ('1816', 'SE'), ('2804', 'SE'), ('2804', 'NE')]:
    print('anchor', h, s, 'ok' if s in edges.get(h, []) else 'MISS')

(OUT / 'river_candidates.json').write_text(
    json.dumps({'rivers': edges}, ensure_ascii=False), encoding='utf-8')
