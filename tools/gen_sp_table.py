# -*- coding: utf-8 -*-
"""生成 sp_table.json（48 回合逐月补员点，官方转录值）。"""
import json
from pathlib import Path

rows = []


def ym(turn: int) -> tuple[int, int]:
    t = turn - 1
    year = 1941 + t // 12
    month = 6 + t % 12
    if month > 12:
        month -= 12
        year += 1
    return year, month


def sp(year: int) -> tuple[int, int]:
    return {1941: (1, 1), 1942: (2, 2), 1943: (3, 3), 1944: (3, 4), 1945: (3, 5)}[year]


for t in range(1, 49):
    y, m = ym(t)
    a, s = sp(y)
    note = None
    if t == 1:
        a = 0
        s = 3
        note = '1941年6月轴心国不获得补员点；苏联首回合总计3点'
    rows.append({'turn': t, 'year': y, 'month': m, 'axis': a, 'soviet': s, **({'note': note} if note else {})})

doc = {
    'id': 'sp_table',
    'meta': {
        'source': 'official-vmod',
        'sourceRef': 'vmod_extract/规则转录笔记.md §2.1；回合记录表逐月圈数字',
        'notes': '回合栏圈数字（基础游戏）= 每回合固定补员点：蓝=轴心、红=苏联。轴心另有每控制2个苏联大城市+0.5；苏联另有存活工厂数；双方遣散/逃脱另有回收。',
    },
    'monthly': rows,
}
out = Path(__file__).resolve().parent.parent / 'src' / 'rules-data' / 'sp_table.json'
out.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding='utf-8')
print('sp_table.json written,', len(rows), 'entries')
print([f"t{r['turn']}:{r['year']}.{r['month']:02d}({r['axis']}/{r['soviet']})" for r in rows[:3]],
      '...',
      [f"t{r['turn']}:{r['year']}.{r['month']:02d}({r['axis']}/{r['soviet']})" for r in rows[-3:]])
