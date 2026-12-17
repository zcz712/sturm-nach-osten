# -*- coding: utf-8 -*-
"""沿已知河畔格边采样：华沙东(维斯瓦河)、基辅西(第聂伯河)、斯大林格勒西(伏尔加河)。"""
import math
from pathlib import Path

from PIL import Image

ROOT = Path(r'C:\Users\14931\Desktop\z-game')
img = Image.open(ROOT / 'vmod_extract' / 'images' / '地图.jpg').convert('RGB')
px = img.load()
W, H = img.size
DX, DY, X0, Y0 = 146.7, 168.5, -9.0, 23.0
S = DX * 2 / 3
HH = DY / 2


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


def blk(x, y, rr=6):
    rs = gs = bs = n = 0
    for dy in range(-rr, rr + 1, 2):
        for dx in range(-rr, rr + 1, 2):
            xx, yy = int(x + dx), int(y + dy)
            if 0 <= xx < W and 0 <= yy < H:
                p = px[xx, yy]
                rs += p[0]; gs += p[1]; bs += p[2]; n += 1
    return (rs / n, gs / n, bs / n) if n else (0, 0, 0)


for (c, r, side) in [(9, 22, 'NE'), (9, 22, 'E' if False else 'SE'), (9, 22, 'N'),
                     (18, 16, 'W' if False else 'NW'), (18, 16, 'SW'), (18, 16, 'N'),
                     (28, 4, 'W' if False else 'NW'), (28, 4, 'SW'),
                     (15, 22, 'NW'), (15, 22, 'NE')]:
    cx, cy = center(c, r)
    nc, nr = nb(c, r)[side]
    if not (1 <= nc <= 41 and 1 <= nr <= 33):
        continue
    nx, ny = center(nc, nr)
    mx, my = (cx + nx) / 2, (cy + ny) / 2
    print(f'--- {c:02d}{r:02d} {side} edge-mid=({mx:.0f},{my:.0f})')
    # 沿边切向取样（斜边方向 = nx-cx, ny-cy 的垂直向），再在法向扫 -18..18
    tx, ty = (nx - cx), (ny - cy)
    L = math.hypot(tx, ty)
    tx, ty = tx / L, ty / L
    for t in (0.3, 0.42, 0.5, 0.58, 0.7):
        bx, by = cx + tx * (L / 2) * (2 * t - 1) / 0.5 / 2 * 0, 0  # placeholder
    # 简化：沿边向 = 边中点连线方向；用边中点 ± 切向
    if side in ('N', 'S'):
        tang = (1.0, 0.0)
    else:
        tang = (-ty, tx)  # 垂直于中心连线 = 沿边方向
    for t in (-0.3, -0.15, 0, 0.15, 0.3):
        ex, ey = mx + tang[0] * S * t, my + tang[1] * S * t
        for o in (-15, -8, 0, 8, 15):
            r_, g_, b_ = blk(ex, ey + o) if side in ('N', 'S') else blk(ex + (-ty) * 0, ey)
            if side in ('N', 'S'):
                r_, g_, b_ = blk(ex, ey + o)
            else:
                r_, g_, b_ = blk(ex + (nx - cx) / L * o * 0.35, ey + (ny - cy) / L * o * 0.35)
            br = (r_ + g_ + b_) / 3
            tag = 'SLATE' if (b_ - g_ >= 6 and b_ - r_ >= 10 and 110 < br < 220) else '    '
            print(f'  t={t:+.2f} o={o:+3d}  rgb=({r_:5.1f},{g_:5.1f},{b_:5.1f}) {tag}')
