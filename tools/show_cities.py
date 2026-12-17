# -*- coding: utf-8 -*-
"""打印城市候选红色占比分布。"""
import json
from pathlib import Path

d = json.loads(Path(r'C:\Users\14931\Desktop\z-game\sturm-nach-osten\tools\out\map_candidates.json')
               .read_text(encoding='utf-8'))
cands = sorted(d['cityCandidates'], key=lambda z: -z['red'])
print(' '.join(f"{c['hex']}:{c['red']}" for c in cands))
