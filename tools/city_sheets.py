# -*- coding: utf-8 -*-
"""城市/城镇候选拼图：城市=红色占比>0.02；城镇/井架=格心暗点。输出两张接触表供目检。"""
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

d = json.loads(Path(ROOT / 'sturm-nach-osten/tools/out/map_candidates.json').read_text(encoding='utf-8'))['hexes']


def center(col: int, row: int) -> tuple[float, float]:
    vc = col + 12
    return X0 + vc * DX, Y0 + (row - (0.5 if vc % 2 == 1 else 0.0)) * DY


def tile(key: str, label: str) -> Image.Image | None:
    c, r = int(key[:2]), int(key[2:])
    cx, cy = center(c, r)
    if not (80 <= cx < W - 80 and 80 <= cy < H - 80):
        return None
    t = img.crop((int(cx) - 75, int(cy) - 75, int(cx) + 75, int(cy) + 75)).resize((150, 150))
    dr = ImageDraw.Draw(t)
    dr.polygon([(75 - S * 0.92, 75), (75 - S * 0.46, 75 - HH * 0.92), (75 + S * 0.46, 75 - HH * 0.92),
                (75 + S * 0.92, 75), (75 + S * 0.46, 75 + HH * 0.92), (75 - S * 0.46, 75 + HH * 0.92)],
               outline=(255, 0, 0), width=2)
    dr.text((4, 2), f'{key} {label}', fill=(200, 0, 0))
    return t


def sheet(tiles: list[Image.Image], cols: int, name: str) -> None:
    rows = (len(tiles) + cols - 1) // cols
    sh = Image.new('RGB', (cols * 155 + 10, rows * 155 + 10), (240, 240, 240))
    for i, t in enumerate(tiles):
        sh.paste(t, (10 + (i % cols) * 155, 10 + (i // cols) * 155))
    sh.save(CROPS / name)
    print(name, len(tiles), 'tiles')


# 城市候选（含 14 VP 城 + 9 工厂格保底）
VP = ['0327', '1130', '0729', '1428', '2425', '0922', '1306', '0308', '1816', '3018', '2911', '2804', '2108', '3907']
FACT = ['1306', '0308', '1501', '2211', '2414', '2804', '2611', '1607', '2911']
city_keys = sorted({c['hex'] for c in json.loads(
    (ROOT / 'sturm-nach-osten/tools/out/map_candidates.json').read_text(encoding='utf-8'))['cityCandidates']
    if c['red'] >= 0.02} | set(VP) | set(FACT))
tiles = []
for k in city_keys:
    info = d.get(k, {})
    t = tile(k, f"r{info.get('red', 0)}")
    if t:
        tiles.append(t)
sheet(tiles, 7, 'cities_sheet.png')

# 城镇候选：格心下方暗点
town_tiles = []
town_keys = []
for key, info in d.items():
    c, r = int(key[:2]), int(key[2:])
    cx, cy = center(c, r)
    if info['terrain'] == 'water' or info.get('red', 0) >= 0.02:
        continue
    dark = blue = n = 0
    for dy in range(5, 55, 3):
        for dx in range(-22, 23, 3):
            xx, yy = int(cx + dx), int(cy + dy)
            if not (0 <= xx < W and 0 <= yy < H):
                continue
            r_, g_, b_ = px[xx, yy]
            n += 1
            if r_ < 100 and g_ < 100 and b_ < 100:
                dark += 1
    if n and dark / n > 0.12:
        town_keys.append((key, round(dark / n, 2)))
town_keys.sort(key=lambda z: -z[1])
for k, fr in town_keys[:120]:
    t = tile(k, f'd{fr}')
    if t:
        town_tiles.append(t)
sheet(town_tiles, 8, 'towns_sheet.png')
print('town candidates', len(town_keys))
