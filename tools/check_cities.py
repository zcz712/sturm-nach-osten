# -*- coding: utf-8 -*-
"""满分辨率复核 4 个存疑城市：基辅、塞瓦斯托波尔、斯德丁、柯尼斯堡。"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(r'C:\Users\14931\Desktop\z-game')
CROPS = ROOT / 'vmod_extract' / 'images_split' / 'crops'
img = Image.open(ROOT / 'vmod_extract' / 'images' / '地图.jpg').convert('RGB')
W, H = img.size
DX, DY, X0, Y0 = 146.7, 168.5, -9.0, 23.0
S = DX * 2 / 3
HH = DY / 2


def center(c, r):
    vc = c + 12
    return X0 + vc * DX, Y0 + (r - (0.5 if vc % 2 else 0.0)) * DY


V = {'NE': (S / 2, -HH), 'E': (S, 0), 'SE': (S / 2, HH), 'SW': (-S / 2, HH), 'W': (-S, 0), 'NW': (-S / 2, -HH)}


def tile(c, r, name):
    cx, cy = center(c, r)
    t = img.crop((int(cx) - 90, int(cy) - 90, int(cx) + 90, int(cy) + 90))
    t = t.resize((360, 360))
    dr = ImageDraw.Draw(t)
    dr.polygon([(180 + V['NW'][0] * 1.85, 180 + V['NW'][1] * 1.85), (180 + V['NE'][0] * 1.85, 180 + V['NE'][1] * 1.85),
                (180 + V['E'][0] * 1.85, 180 + V['E'][1] * 1.85), (180 + V['SE'][0] * 1.85, 180 + V['SE'][1] * 1.85),
                (180 + V['SW'][0] * 1.85, 180 + V['SW'][1] * 1.85), (180 + V['W'][0] * 1.85, 180 + V['W'][1] * 1.85)],
               outline=(255, 0, 0), width=3)
    t.save(CROPS / name)
    print(name, f'hex={c:02d}{r:02d} center=({cx:.0f},{cy:.0f})')


tile(16, 16, 'chk_kiev_1616.png')
tile(18, 16, 'chk_kiev_1816.png')
tile(17, 16, 'chk_kiev_1716.png')
tile(30, 18, 'chk_sev_3018.png')
tile(30, 19, 'chk_sev_3019.png')
tile(1, 28, 'chk_stettin_0128.png')
tile(3, 30, 'chk_stettin_0330.png')
tile(6, 20, 'chk_konigs_0620.png')
tile(6, 21, 'chk_konigs_0621.png')
tile(4, 22, 'chk_danzig_0422.png')
