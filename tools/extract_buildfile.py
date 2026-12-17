# -*- coding: utf-8 -*-
"""从 VASSAL buildFile.xml 提取算子目录（PieceSlot 清单 + 分组路径 + 原型引用 + 状态面）。

输出: src/rules-data/units_catalog.json  (source: official-vmod)
用法: python tools/extract_buildfile.py [buildFile 路径] [输出路径]
"""
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

DEFAULT_BUILD = r'C:\Users\14931\Desktop\z-game\vmod_extract\buildFile.xml'
DEFAULT_OUT = Path(__file__).resolve().parent.parent / 'src' / 'rules-data' / 'units_catalog.json'

SLOT_TAG = 'VASSAL.build.widget.PieceSlot'
LIST_TAG = 'VASSAL.build.widget.ListWidget'
TAB_TAG = 'VASSAL.build.widget.TabWidget'
PROTO_TAG = 'VASSAL.build.module.PrototypeDefinition'

# 算子定义文本里引用原型的写法: prototype;单位  /  prototype\;单位\
PROTO_REF_RE = re.compile(r'prototype\\*;([^\\/\t;]+)')
# 状态面（翻面/装饰层）图片引用: emb2;Activate;128;A;...;图片名.png
LAYER_RE = re.compile(r'emb2\\*;[^;]*\\*;[^;]*\\*;[^;]*\\*;[^;]*\\*;([^;\\/\t]+?\.(?:png|gif|jpg))')
# 卡片名剔除尾随空格
def clean(s: str) -> str:
    return s.strip()


def walk(elem: ET.Element, group_path: list[str], slots: list[dict], protos: list[str]) -> None:
    tag = elem.tag
    name = clean(elem.get('entryName') or elem.get('name') or '')
    if tag == PROTO_TAG:
        protos.append(name)
        return  # 原型不作为算子目录条目
    child_path = group_path
    if tag in (LIST_TAG, TAB_TAG) and name:
        child_path = group_path + [name]
    if tag == SLOT_TAG:
        entry = {
            'gpid': elem.get('gpid') or '',
            'entryName': clean(elem.get('entryName') or ''),
            'groupPath': group_path,
            'prototypes': sorted(set(PROTO_REF_RE.findall(elem.text or ''))),
            'layerImages': sorted(set(LAYER_RE.findall(elem.text or ''))),
        }
        slots.append(entry)
    for child in elem:
        walk(child, child_path, slots, protos)


def main() -> None:
    build_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(DEFAULT_BUILD)
    out_path = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUT
    tree = ET.parse(build_path)
    root = tree.getroot()

    slots: list[dict] = []
    protos: list[str] = []
    walk(root, [], slots, protos)

    doc = {
        'id': 'units_catalog',
        'meta': {
            'source': 'official-vmod',
            'sourceRef': '突击东方.vmod buildFile.xml（脚本化提取 tools/extract_buildfile.py）',
            'notes': '数值字段（战力/移动力/类型）未包含——印刷在算子图上，待逐图转录或规则书校准；本目录为身份与状态面清单。',
        },
        'prototypeNames': sorted(set(p for p in protos if p)),
        'units': slots,
        'count': len(slots),
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f"units: {len(slots)}  prototypes: {len(set(protos))}  -> {out_path}")
    # 分组统计概览
    from collections import Counter
    groups = Counter('/'.join(u['groupPath']) for u in slots)
    for g, n in sorted(groups.items()):
        print(f"  {n:4d}  {g}")


if __name__ == '__main__':
    main()
