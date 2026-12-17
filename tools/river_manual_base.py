# -*- coding: utf-8 -*-
"""河流人工转录底图：网格线+格心点+格号叠加，4 象限 JPG。"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(r'C:\Users\14931\Desktop\z-game')
CROPS = ROOT / 'vmod_extract' / 'images_split' / 'crops'
img = Image.open(ROOT / 'vmod_extract' / 'images' / '地图.jpg').convert('RGB')
W, H = img.size
DX, DY, X0, Y0 = 146.7, 168.5, -9.0, 23.0
S = DX * 2 / 3
HH = DY / 2
scale = 0.55
ov = img.resize((int(W * scale), int(H * scale))).convert('RGBA')
layer = Image.new('RGBA', ov.size, (0, 0, 0, 0))
dr = ImageDraw.Draw(layer)


def center(c, r):
    vc = c + 12
    return X0 + vc * DX, Y0 + (r - (0.5 if vc % 2 else 0.0)) * DY


# 顶点连线：六条边方向（画淡网格线）
for c in range(1, 41):
    for r in range(1, 34):
        cx, cy = center(c, r)
        if not (0 <= cx < W and 0 <= cy < H):
            continue
        cx, cy = cx * scale, cy * scale
        V = {'NE': (S / 2, -HH), 'E': (S, 0), 'SE': (S / 2, HH), 'SW': (-S / 2, HH), 'W': (-S, 0), 'NW': (-S / 2, -HH)}
        for v1, v2 in [('NW', 'NE'), ('NE', 'E'), ('SE', 'SW'), ('SW', 'W'), ('E', 'SE'), ('W', 'NW')]:
            ax, ay = V[v1]
            bx, by = V[v2]
            dr.line([(cx + ax * scale, cy + ay * scale), (cx + bx * scale, cy + by * scale)],
                    fill=(120, 120, 120, 90), width=1)
try:
    font = ImageFont.truetype('C:\\Windows\\Fonts\\consola.ttf', 13)
except OSError:
    font = ImageFont.load_default()
for c in range(1, 41):
    for r in range(1, 34):
        cx, cy = center(c, r)
        if not (0 <= cx < W and 0 <= cy < H):
            continue
        dr.ellipse([cx * scale - 2, cy * scale - 2, cx * scale + 2, cy * scale + 2], fill=(255, 0, 0, 200))
        dr.text((cx * scale + 4, cy * scale - 15), f'{c:02d}{r:02d}', fill=(0, 90, 220, 220), font=font)
out = Image.alpha_composite(ov, layer).convert('RGB')
w2, h2 = out.size
q = w2 // 2
for i, (x0, y0, x1, y1) in enumerate([(0, 0, q, h2 // 2), (q, 0, w2, h2 // 2),
                                      (0, h2 // 2, q, h2), (q, h2 // 2, w2, h2)]):
    out.crop((x0, y0, x1, y1)).save(CROPS / f'river_manual_{i}.jpg', quality=90)
print('saved river_manual_0..3.jpg', out.size)
