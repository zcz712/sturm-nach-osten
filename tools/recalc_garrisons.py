# -*- coding: utf-8 -*-
"""用新网格公式重算剧本1 里工厂卫戍/关键单位的格号（M0 旧公式 delta=0 奇列差半行）。"""
import json
from pathlib import Path

p = Path(r'C:\Users\14931\Desktop\z-game\sturm-nach-osten\src\rules-data\scenarios\剧本1：巴巴罗萨行动.scenario.json')
d = json.loads(p.read_text(encoding='utf-8'))
DX, DY, X0, Y0 = 146.7, 168.5, -9.0, 23.0


def hexof(px):
    x, y = px
    vc = round((x - X0) / DX)
    col = vc - 12
    rf = (y - Y0) / DY + (0.5 if vc % 2 else 0.0)
    return f'{col:02d}{round(rf):02d}', round(rf, 2)


n = 0
for u in d['units']:
    if '卫戍' in u['name'] or '工厂' in u['name'] or u['name'] == '朱可夫':
        h, rf = hexof(u['px'])
        flag = '' if h == u['hex'] else '  <<< CHANGED'
        print(f"{u['name']:22s} old={u['hex']} px={u['px']} -> new={h} rowf={rf}{flag}")
        n += 1
print('checked', n)
