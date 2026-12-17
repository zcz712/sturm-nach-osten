# -*- coding: utf-8 -*-
"""调试：华沙/基辅格边像素颜色取样。"""
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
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


for (c, r, sides) in [(9, 22, 'all'), (18, 16, 'all'), (9, 21, 'all')]:
    cx, cy = center(c, r)
    print(f'--- hex {c:02d}{r:02d} center=({cx:.0f},{cy:.0f})')
    for dy in range(-95, 96, 10):
        row = ''
        for dx in range(-100, 101, 10):
            xx, yy = int(cx + dx), int(cy + dy)
            r_, g_, b_ = px[xx, yy]
            if b_ - max(r_, g_) > 18 and b_ > 90:
                ch = 'B'   # 亮蓝
            elif b_ - r_ > 18 and b_ - g_ > 10 and (r_ + g_ + b_) / 3 < 135:
                ch = 'n'   # 深海军蓝
            elif r_ > 120 and r_ > g_ + 25 and r_ > b_ + 25:
                ch = 'R'
            elif (r_ + g_ + b_) / 3 < 165:
                ch = '#'
            elif (r_ + g_ + b_) / 3 < 224:
                ch = '+'
            else:
                ch = '.'
            row += ch
        print(f'{dy:+4d} {row}')
