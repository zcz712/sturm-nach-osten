# -*- coding: utf-8 -*-
"""v7 河流：膨胀重连河段 → 每组件 PCA 主轴细长度筛选 → river_mask（原始像素）→ 带状覆盖率判格边。"""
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
mask = (g >= r - 2) & (b >= g - 3) & (b - r >= 4) & (b - r <= 34) & (avg > 110) & (avg < 228) & (r - g < 12)

st = np.ones((3, 3), bool)
dil = ndimage.binary_dilation(mask, st, iterations=3)
lab, n = ndimage.label(dil)
print('dilated components:', n)
sizes = ndimage.sum(dil, lab, range(1, n + 1))
objs = ndimage.find_objects(lab)

river_ids = []
for cid in range(1, n + 1):
    sl = objs[cid - 1]
    if sl is None or sizes[cid - 1] < 900:
        continue
    ys, xs = np.nonzero((lab[sl] == cid) & mask[sl])
    if len(xs) < 400:
        continue
    xs = xs.astype(np.float64)
    ys = ys.astype(np.float64)
    xs -= xs.mean()
    ys -= ys.mean()
    cov = np.array([[np.mean(xs * xs), np.mean(xs * ys)], [np.mean(xs * ys), np.mean(ys * ys)]])
    ev, _ = np.linalg.eigh(cov)
    l1, l2 = ev[1], ev[0]
    if l2 <= 1e-6:
        continue
    ratio = (l1 / l2) ** 0.5
    axis = 2 * (l1) ** 0.5 * 2  # ~4 sigma
    if ratio >= 3.2 and 2 * (l1 ** 0.5) * 2 >= 110:
        river_ids.append(cid)
print('river components:', len(river_ids))

river_mask = np.isin(lab, river_ids) & mask
print('river mask px:', int(river_mask.sum()))
ys, xs = np.nonzero(river_mask)
pts_x = xs.astype(np.float32)
pts_y = ys.astype(np.float32)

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
        px_ = pts_x - mx
        py_ = pts_y - my
        along = px_ * tx + py_ * ty
        perp = px_ * nxs + py_ * nys
        in_band = (np.abs(along) <= 0.45 * S) & (np.abs(perp) <= 13)
        frac = int(in_band.sum()) / (0.9 * S * 26)
        if frac >= 0.12:
            edges.setdefault(key, []).append((side, round(frac, 3)))

n_riv = sum(len(v) for v in edges.values())
print('river edges:', n_riv, 'hexes:', len(edges))
for h, s in [('0922', 'NE'), ('1816', 'NE'), ('1816', 'SE'), ('2804', 'SE'), ('2804', 'NE')]:
    v = dict(edges.get(h, []))
    print('anchor', h, s, v.get(s, 'MISS'))

base = np.asarray(img, dtype=np.uint8).copy()
base[river_mask] = (255, 0, 90)
ov = Image.fromarray(base).resize((W // 2, H // 2))
dr = ImageDraw.Draw(ov)
for key, sides in edges.items():
    c, rr = int(key[:2]), int(key[2:])
    for side, frac in sides:
        mx, my = edge_mid(c, rr, side)
        if side in ('N', 'S'):
            ex, ey = mx + S / 2, my
        else:
            nc, nr = nb(c, rr)[side]
            ex, ey = center(nc, nr) if (1 <= nc <= 41 and 1 <= nr <= 33) else (mx, my)
        dr.line([(mx / 2, my / 2), (ex / 2, ey / 2)], fill=(0, 255, 120), width=3)
ov.save(CROPS / 'rivers_overlay4.png')
(OUT / 'river_candidates.json').write_text(
    json.dumps({'rivers': {k: dict(v) for k, v in edges.items()}}, ensure_ascii=False), encoding='utf-8')
print('overlay4 saved')
