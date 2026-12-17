# -*- coding: utf-8 -*-
"""用剧本1官方摆位（px, hex）拟合 地图像素→六角 的正向中心公式。"""
import json
from pathlib import Path

ROOT = Path(r'C:\Users\14931\Desktop\z-game\sturm-nach-osten')
sc = json.loads((ROOT / 'src/rules-data/scenarios/剧本1：巴巴罗萨行动.scenario.json')
                .read_text(encoding='utf-8'))

DX, DY = 146.7, 168.5
units = [u for u in sc['units'] if u['hex']]


def center(col: int, row: int, y0: float, mode: str) -> tuple[float, float]:
    vc = col + 12
    x = -9.0 + vc * DX
    if mode == 'none':
        y = y0 + row * DY
    elif mode == 'odd+half':      # 奇 vassal 列下移半格
        y = y0 + (row + (0.5 if vc % 2 == 1 else 0.0)) * DY
    elif mode == 'even+half':     # 偶 vassal 列下移半格
        y = y0 + (row + (0.5 if vc % 2 == 0 else 0.0)) * DY
    return x, y


for mode in ['none', 'odd+half', 'even+half']:
    for y0 in [23.0, 43.0, 108.5, -61.25]:
        errs = []
        for u in units:
            c = int(u['hex'][:2]); r = int(u['hex'][2:])
            cx, cy = center(c, r, y0, mode)
            px, py = u['px']
            errs.append(((cx - px) ** 2 + (cy - py) ** 2) ** 0.5)
        mean = sum(errs) / len(errs)
        good = sum(1 for e in errs if e < 75)
        print(f'{mode:9s} y0={y0:7.1f}  mean={mean:6.1f}px  <75px: {good}/{len(units)}')
