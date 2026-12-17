# -*- coding: utf-8 -*-
"""城镇候选拼图（两联）。"""
import json
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(r'C:\Users\14931\Desktop\z-game')
CROPS = ROOT / 'vmod_extract' / 'images_split' / 'crops'
img = Image.open(ROOT / 'vmod_extract' / 'images' / '地图.jpg').convert('RGB')
px = img.load()
W, H = img.size
DX, DY, X0, Y0 = 146.7, 168.5, -9.0, 23.0
S = DX * 2 / 3
HH = DY / 2
d = json.loads((ROOT / 'sturm-nach-osten/tools/out/map_candidates.json').read_text(encoding='utf-8'))['hexes']


def center(c: int, r: int) -> tuple[float, float]:
    vc = c + 12
    return X0 + vc * DX, Y0 + (r - (0.5 if vc % 2 else 0.0)) * DY


def tile(key: str, label: str):
    c, r = int(key[:2]), int(key[2:])
    cx, cy = center(c, r)
    if not (80 <= cx < W - 80 and 80 <= cy < H - 80):
        return None
    t = img.crop((int(cx) - 70, int(cy) - 70, int(cx) + 70, int(cy) + 70)).resize((150, 150))
    dr = ImageDraw.Draw(t)
    dr.polygon([(75 - S * .92, 75), (75 - S * .46, 75 - HH * .92), (75 + S * .46, 75 - HH * .92),
                (75 + S * .92, 75), (75 + S * .46, 75 + HH * .92), (75 - S * .46, 75 + HH * .92)],
               outline=(255, 0, 0), width=2)
    dr.text((4, 2), f'{key} {label}', fill=(200, 0, 0))
    return t


town = []
for key, info in d.items():
    if info['terrain'] == 'water' or info.get('red', 0) >= 0.02:
        continue
    c, r = int(key[:2]), int(key[2:])
    cx, cy = center(c, r)
    dark = n = 0
    for dy in range(5, 50, 3):
        for dx in range(-18, 19, 3):
            xx, yy = int(cx + dx), int(cy + dy)
            r_, g_, b_ = px[xx, yy]
            n += 1
            if r_ < 100 and g_ < 100 and b_ < 100:
                dark += 1
    if n and dark / n > 0.10:
        town.append((key, round(dark / n, 2)))
town.sort(key=lambda z: -z[1])
print('candidates', len(town))
for part in range(2):
    seg = town[part * 70:(part + 1) * 70]
    tiles = [t for t in (tile(k, str(f)) for k, f in seg) if t]
    cols = 10
    rows = (len(tiles) + cols - 1) // cols
    sh = Image.new('RGB', (cols * 155 + 10, rows * 155 + 10), (240, 240, 240))
    for i, t in enumerate(tiles):
        sh.paste(t, (10 + (i % cols) * 155, 10 + (i // cols) * 155))
    sh.save(CROPS / f'towns_sheet_{part + 1}.png')
    print('sheet', part + 1, len(tiles))
