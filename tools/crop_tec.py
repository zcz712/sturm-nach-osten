# -*- coding: utf-8 -*-
"""从地图切片裁出地形效果表 / 堆叠限制 / 轴心国增援表高清裁片。"""
from pathlib import Path
from PIL import Image

SPLIT = Path(r'C:\Users\14931\Desktop\z-game\vmod_extract\images_split')
OUT = SPLIT / 'crops'
OUT.mkdir(exist_ok=True)

# r2c3: 地形效果表（右侧竖排文字），裁 x1100-1939 y0-1150，顺时针转90°使文字水平
tec = Image.open(SPLIT / '地图_r2c3.jpg').crop((1100, 0, 1939, 1150))
tec = tec.transpose(Image.Transpose.ROTATE_270)  # 90° CW
w, h = tec.size  # ~1150 x 839
tec.crop((0, 0, 620, h)).save(OUT / 'tec_left.png')
tec.crop((560, 0, w, h)).save(OUT / 'tec_right.png')
print('tec size', tec.size)

# r2c1: 堆叠限制 + 轴心国增援表
stk = Image.open(SPLIT / '地图_r2c1.jpg').crop((750, 1150, 1500, 1900))
stk.save(OUT / 'stacking_reinforce.png')
print('stacking size', stk.size)
