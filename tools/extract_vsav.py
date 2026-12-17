# -*- coding: utf-8 -*-
"""从 VASSAL .vsav 提取剧本初设（正式版）。

格式依据 VASSAL 3.7 遗留存档（DeobfuscatingInputStream.java, LGPL）：
  .vsav = ZIP 内 savedGame 条目 = '!VCSK' + hex 对编码 + 单字节 XOR 钥
  明文命令流：ESC(0x1B) 分隔；piece 块 '+/<id>/<序列化>'；stack 块 '+/<id>/stack/<map>;<x>;<y>;<成员id...>;@@<n>'
  全局属性 'GlobalProperty\\t;<名>;<值>;Module'

六角号：buildFile HexGrid dx=146.7 dy=168.5 x0=-9 y0=43（Main Map 主板）；
印刷编号规则用已知锚点标定（莫斯科卫戍部队@1306 等，来源 辅助卡初设转录笔记 §10）。

用法: python tools/extract_vsav.py <vsav路径> [--build buildFile.xml]
输出: tools/out/<剧本名>.scenario.json
"""
import io
import json
import re
import sys
import zipfile
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent / 'out'
DEFAULT_BUILD = r'C:\Users\14931\Desktop\z-game\vmod_extract\buildFile.xml'

# 已知锚点：piece 名称（精确匹配）→ 印刷六角号（转录笔记 §10 辅助卡初设，official-vmod）
ANCHORS = {
    '德国第16步兵集团军': '0418',
    '德国第24坦克军': '1121',
    '德国第7步兵军': '0921',
    '德国第13步兵军': '1021',
    '德国第53步兵军': '1021',
    '德国第2坦克集团军': '1121',
    '德国第56坦克军': '0619',
    '德国第17步兵集团军': '2122',
    '德国第48坦克军': '2122',
    '德国第54步兵军': '2323',
    '德国第4步兵集团军': '0921',
    '苏联第8步兵集团军': '0417',
    '苏联第10步兵集团军': '0920',
    '苏联第21步兵集团军': '1514',
    '苏联第19步兵集团军': '2214',
}


def read_saved_game(path: Path) -> tuple[str, str]:
    raw = path.read_bytes()
    if raw[:2] == b'PK':
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            names = z.namelist()
            target = 'savedGame' if 'savedGame' in names else names[0]
            entry = z.read(target)
            container = f'zip entry={target}'
    else:
        entry = raw
        container = 'raw'
    if not entry.startswith(b'!VCSK'):
        return entry.decode('utf-8', errors='replace'), container
    hx = entry[5:].decode('ascii')
    if len(hx) % 2:
        hx = hx[:-1]
    raw2 = bytes.fromhex(hx)
    key = raw2[0]
    return (bytes(b ^ key for b in raw2[1:])).decode('utf-8', errors='replace'), container


def piece_name(serial: str) -> str:
    """piece 序列化里取算子名：优先 PieceSlot 路径名（标记类真名），
    否则第一个图片字段（emb2 首层，去扩展名/尾空格）。"""
    m = re.search(r'PieceSlot:([^;\\/]+)', serial)
    if m and m.group(1).strip():
        return m.group(1).strip()
    m = re.search(r'([^;\\/\t]+?)\.(?:png|gif|jpg)', serial)
    if m:
        return m.group(1).strip()
    m = re.search(r'piece\\*;\\*;\\*;([^;\\/]+)', serial)
    return m.group(1).strip() if m else '(未知)'


def parse_stream(text: str) -> dict:
    parts = text.split('\x1b')
    pieces: dict[str, dict] = {}
    stacks: list[dict] = []
    globals_: dict[str, str] = {}
    for p in parts:
        if p.startswith('+/'):
            body = p[2:]
            slash = body.find('/')
            pid = body[:slash]
            rest = body[slash + 1:]
            if rest.startswith('stack/'):
                # stack/<map>;<x>;<y>;<id1>;<id2>...;@@<n>
                m = re.match(r'stack/([^;]+);(-?\d+);(-?\d+);(.*?);@@\d+\\?$', rest, re.S)
                if m:
                    members = [x for x in m.group(4).split(';') if x]
                    stacks.append({'map': m.group(1), 'x': int(m.group(2)),
                                   'y': int(m.group(3)), 'members': members})
            elif rest.startswith('deck;'):
                continue
            else:
                pieces[pid] = {'name': piece_name(rest), 'serialLen': len(rest)}
        elif p.startswith('GlobalProperty\t'):
            segs = p.split('\t')[1].split(';')
            if len(segs) >= 3:
                globals_[segs[1]] = segs[2]
    # 单 piece（不在 stack 里）的位置：块尾 'Main Map;x;y;...'
    tails: dict[str, tuple[int, int]] = {}
    for p in parts:
        if p.startswith('+/'):
            body = p[2:]
            slash = body.find('/')
            pid = body[:slash]
            rest = body[slash + 1:]
            if rest.startswith('stack/') or rest.startswith('deck;'):
                continue
            m = re.search(r'(Main Map);(-?\d+);(-?\d+);', rest[-400:])
            if m:
                tails[pid] = (int(m.group(2)), int(m.group(3)))
    return {'pieces': pieces, 'stacks': stacks, 'globals': globals_, 'singlePositions': tails}


def calibrate(stack_map: dict, pieces: dict) -> dict | None:
    """基于 HexGrid 物理参数（dx=146.7 dy=168.5 x0=-9 y0=43，buildFile 官方值）精确换算：
      col_vassal = round((x - x0) / dx)
      row_vassal = round((y - y0 - delta*(col_vassal % 2)) / dy)   （奇数列六角中心交错）
    印刷编号 offset（colOff/rowOff）与交错参数 delta 由锚点多数投票定。
    返回 {'colOff','rowOff','y0','delta','dx','dy','consistent','inconsistent'}。"""
    dx, dy, x0 = 146.7, 168.5, -9.0
    hits: list[tuple[str, int, int, int, int]] = []  # (name, expCol, expRow, x, y)
    for st in stack_map.values():
        for pid in st['members']:
            name = pieces.get(pid, {}).get('name', '')
            if name in ANCHORS:
                hx = ANCHORS[name]
                hits.append((name, int(hx[:2]), int(hx[2:]), st['x'], st['y']))
    print(f'锚点命中 {len(hits)} 个')
    if len(hits) < 2:
        return None

    for h in hits:
        colv = round((h[3] - x0) / dx)
        h_col = (h[1], colv)
    # col offset 多数投票
    from collections import Counter
    coloffs = Counter(h[1] - round((h[3] - x0) / dx) for h in hits)
    colOff, n_col = coloffs.most_common(1)[0]
    print(f'col offset 候选: {dict(coloffs)}  -> 选 {colOff} ({n_col}/{len(hits)})')

    # row: 搜索 y0 与奇列交错 delta
    best = None
    for y0 in [43.0 + d for d in range(-20, 22, 2)]:
        for delta in (0.0, dy / 2, -dy / 2):
            rowoffs = Counter(
                h[2] - round((h[4] - y0 - delta * (round((h[3] - x0) / dx) % 2)) / dy)
                for h in hits)
            rowOff, n_row = rowoffs.most_common(1)[0]
            if best is None or n_row > best[3]:
                best = (y0, delta, rowOff, n_row)
    y0, delta, rowOff, n_row = best
    print(f'row: y0={y0} delta={delta} offset={rowOff}  一致 {n_row}/{len(hits)}')

    consistent, inconsistent = [], []
    for name, expC, expR, x, y in hits:
        colv = round((x - x0) / dx)
        rowv = round((y - y0 - delta * (colv % 2)) / dy)
        got = f'{colv + colOff:02d}{rowv + rowOff:02d}'
        exp = f'{expC:02d}{expR:02d}'
        (consistent if got == exp else inconsistent).append((name, exp, got))
    for name, exp, got in inconsistent:
        print(f'  不一致锚点 {name}: 辅助卡={exp} 存档换算={got}')
    return {'colOff': colOff, 'rowOff': rowOff, 'y0': y0, 'delta': delta,
            'dx': dx, 'dy': dy, 'x0': x0,
            'consistent': consistent, 'inconsistent': inconsistent}


def hex_of(x: int, y: int, cal: dict) -> str | None:
    colv = round((x - cal['x0']) / cal['dx'])
    rowv = round((y - cal['y0'] - cal['delta'] * (colv % 2)) / cal['dy'])
    col = colv + cal['colOff']
    if col < 1:  # 六角印刷区之外（地图边沿标记/面板）
        return None
    return f'{col:02d}{rowv + cal["rowOff"]:02d}'


def main() -> None:
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    vsav = Path(sys.argv[1])
    build = Path(sys.argv[sys.argv.index('--build') + 1]) if '--build' in sys.argv else Path(DEFAULT_BUILD)

    text, container = read_saved_game(vsav)
    data = parse_stream(text)

    # 只取 Main Map 的 stack
    main_stacks = [s for s in data['stacks'] if s['map'] == 'Main Map']
    stack_map = {f'stack{i}': s for i, s in enumerate(main_stacks)}

    # 地图换算常量：同一张地图，全部剧本共用。
    # 首选本剧本内锚点重标定（多锚点多数投票）；投票涣散（剧本 2-5 中 1941 锚点不在初设位）
    # 则回退到剧本 1 定案的常量（colOff=-12 rowOff=0 y0=23.0 delta=0.0，15 锚点 10 独立一致）。
    cal = calibrate(stack_map, data['pieces'])
    if cal is None or len(cal['consistent']) < len(cal['inconsistent']):
        cal = {'colOff': -12, 'rowOff': 0, 'y0': 23.0, 'delta': 0.0,
               'dx': 146.7, 'dy': 168.5, 'x0': -9.0,
               'consistent': [], 'inconsistent': []}
        print('回退全局常量（剧本1 定案）')
    hexed = sum(1 for s in main_stacks for m in s['members']) if cal else 0
    print('锚点标定:', cal)

    units = []
    for sid, st in stack_map.items():
        hexid = hex_of(st['x'], st['y'], cal) if cal else None
        for pid in st['members']:
            units.append({
                'gpid': pid,
                'name': data['pieces'].get(pid, {}).get('name', '(未在piece块)'),
                'hex': hexid,
                'px': [st['x'], st['y']],
                'stackSize': len(st['members']),
            })
    # 不在 stack 的单 piece
    stacked_ids = {m for s in main_stacks for m in s['members']}
    for pid, (x, y) in data['singlePositions'].items():
        if pid in stacked_ids:
            continue
        units.append({
            'gpid': pid,
            'name': data['pieces'].get(pid, {}).get('name', '(未在piece块)'),
            'hex': hex_of(x, y, cal) if cal else None,
            'px': [x, y],
            'stackSize': 1,
        })

    doc = {
        'id': vsav.stem,
        'source': 'official-vmod',
        'sourceRef': f'{vsav.name}（tools/extract_vsav.py 提取）',
        'gridCalibration': {k: cal[k] for k in ('colOff', 'rowOff', 'y0', 'delta', 'dx', 'dy', 'x0')},
        'globalProperties': data['globals'],
        'unitCount': len(units),
        'units': units,
    }
    OUT_DIR.mkdir(exist_ok=True)
    out = OUT_DIR / (vsav.stem + '.scenario.json')
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f"pieces: {len(data['pieces'])}  main stacks: {len(main_stacks)}  units: {len(units)}")
    print('global properties:', data['globals'])
    from collections import Counter
    cnt = Counter(u['hex'] for u in units if u['hex'])
    print('hex 分布（前 20）:', cnt.most_common(20))
    print(f"-> {out}")


if __name__ == '__main__':
    main()
