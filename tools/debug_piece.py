# -*- coding: utf-8 -*-
"""检查 German2/Red_star2 piece 的原始 serial 字段，寻找可识别名。"""
import glob
import re
import sys
import zipfile

from pathlib import Path

sys.path.insert(0, r'C:\Users\14931\Desktop\z-game\sturm-nach-osten\tools')
from extract_vsav import parse_stream, read_saved_game  # noqa: E402

vsav = glob.glob(r'C:\Users\14931\Desktop\z-game\vmod_extract\*.vsav')[0]
text, container = read_saved_game(Path(vsav))
d = parse_stream(text)
import collections

c = collections.Counter(x['name'] for x in d['pieces'].values())
print('top names:', c.most_common(6))

# 找一个 German2 piece 的原始块
targets = ('German2', 'Red_star2')
shown = 0
for p in text.split('\x1b'):
    if p.startswith('+/'):
        body = p[2:]
        slash = body.find('/')
        rest = body[slash + 1:]
        if rest.startswith('stack/') or rest.startswith('deck;'):
            continue
        nm = d['pieces'].get(body[:slash], {}).get('name', '')
        if nm in targets and 'PieceSlot' not in rest and shown < 2:
            shown += 1
            print('--- piece', body[:slash], nm, 'len', len(rest))
            print(repr(rest[:900]))
if shown == 0:
    print('no non-PieceSlot German2/Red_star2 pieces')
