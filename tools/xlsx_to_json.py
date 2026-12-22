#!/usr/bin/env python3
"""엑셀 가계부(.xlsx) → 이 앱의 JSON 으로 옮기는 일회성 도구.

읽는 시트 (이름은 옵션으로 바꿀 수 있음)
  분류  : 1행에 대분류 이름, 그 아래 열마다 소분류
  데이터: 날짜 | 비용 | 분류 | 정렬 | 내역(=소분류) | 상세 내역("[가게] 내용")
  비밀  : 날짜 | 비용 | 내역 | 상세 내역  → 감춘 내역(hidden)으로 변환
  날짜는 앱과 같이 'YYYY-MM-DD HH:MM', 시각이 없거나 00:00 이면 'YYYY-MM-DD' 로 쓴다.

만드는 파일 (기본 import/ 폴더, 공개 저장소에서는 .gitignore 로 제외됨)
  bundle.json : {"config": ..., "txs": [...]}  일반 내역 + 분류
  hidden.json : {"txs": [...]}  감춘 내역 **평문**. 앱에서 암호를 설정한 뒤
                설정 → 데이터 → 가져오기 로 넣으면 브라우저에서 암호화된다.
                이 파일은 어떤 저장소에도 커밋하지 말 것.

사용법
  python3 tools/xlsx_to_json.py "2026 가계부.xlsx"
  npm run data:write -- import/bundle.json --out data   # 데이터 저장소 파일 생성 (선택)

openpyxl 이 필요하다: pip install openpyxl
"""
import argparse
import datetime as dt
import hashlib
import json
import math
import os
import re
import subprocess
import sys

try:
    import openpyxl
except ImportError:  # pragma: no cover
    sys.exit('openpyxl 이 필요합니다: pip install openpyxl')

ICONS = [('food', '🍚'), ('good', '🧺'), ('fix', '🏠'), ('medic', '💊'), ('travel', '✈️'),
         ('fashion', '👕'), ('beauty', '💄'), ('date', '💕'), ('etc', '📦')]
ARITH = re.compile(r'^[0-9+\-*/().,\s%]+$')
STORE = re.compile(r'^\s*\[([^\]]*)\]\s*(.*)$', re.S)
# 2026-12-17, 2026.12.17, 2026/12/17 (+ 선택: ' 13:05', 'T13:05:59'). 그 뒤의 글자는 무시한다.
DATE = re.compile(r'^(\d{4})[-./](\d{1,2})[-./](\d{1,2})\.?(?:[ T]+(\d{1,2}):(\d{2})(?::\d{2})?)?')


def js_round(x):
    """JavaScript Math.round 과 같은 반올림 (.5 는 +∞ 쪽)."""
    return int(math.floor(x + 0.5))


def fmt_date(v, where):
    """날짜 칸 → 'YYYY-MM-DD HH:MM', 시각이 없거나 00:00 이면 'YYYY-MM-DD' (앱과 같은 형식).

    엑셀 날짜 칸은 시각이 없어도 00:00 으로 읽히므로 00:00 은 '시각 없음'으로 본다.
    """
    if isinstance(v, dt.datetime):
        return v.strftime('%Y-%m-%d' if (v.hour, v.minute) == (0, 0) else '%Y-%m-%d %H:%M')
    if isinstance(v, dt.date):
        return v.strftime('%Y-%m-%d')
    s = str(v or '').strip()
    m = DATE.match(s)
    try:
        if not m:
            raise ValueError
        day = dt.date(int(m[1]), int(m[2]), int(m[3])).isoformat()
        if m[4] is None or (int(m[4]), int(m[5])) == (0, 0):
            return day
        return f'{day} {dt.time(int(m[4]), int(m[5])):%H:%M}'
    except ValueError:
        raise ValueError(f'{where}: 날짜를 해석할 수 없습니다 ({s!r})') from None


def id_date(v, date):
    """id 를 만들 때 쓰는 예전 날짜 형식 ('YYYY-MM-DD HH:MM', 글자 칸은 시각을 버리고 00:00).

    예전 변환과 같은 id 가 나와야 다시 변환해 가져와도 같은 내역으로 알아보고 중복되지 않는다.
    """
    return date if isinstance(v, dt.datetime) and len(date) > 10 else date[:10] + ' 00:00'


def unignored(paths, root=None):
    """paths 중 이 (공개) 저장소 안에 있으면서 .gitignore 되지 않은 것 (저장소 기준 경로). git 밖이면 빈 목록."""
    if root is None:
        here = os.path.dirname(os.path.abspath(__file__))
        try:
            root = subprocess.run(['git', 'rev-parse', '--show-toplevel'], cwd=here,
                                  capture_output=True, text=True, check=True).stdout.strip()
        except (OSError, subprocess.CalledProcessError):
            return []
    root = os.path.realpath(root)
    rel = [os.path.relpath(os.path.realpath(p), root) for p in paths]
    rel = [r.replace(os.sep, '/') for r in rel if r != '..' and not r.startswith('..' + os.sep) and not os.path.isabs(r)]
    if not rel:
        return []
    res = subprocess.run(['git', 'check-ignore', '-z', '--stdin'], cwd=root, input='\0'.join(rel),
                         capture_output=True, text=True)
    if res.returncode not in (0, 1):  # 확인하지 못하면 막는다
        return rel
    ignored = set(res.stdout.split('\0'))
    return [r for r in rel if r not in ignored]


def split_detail(text):
    """'[가게] 내용' → (가게, 내용). 대괄호가 없으면 (None, 전체)."""
    s = str(text or '').strip()
    m = STORE.match(s)
    if m:
        return (m[1].strip() or None), (m[2].strip() or None)
    return None, (s or None)


def find_header(ws, names):
    """names 를 모두 포함한 첫 행 → (행 번호, {이름: 열 번호})."""
    for r in range(1, min(ws.max_row, 30) + 1):
        row = {str(ws.cell(r, c).value).strip(): c for c in range(1, ws.max_column + 1) if ws.cell(r, c).value is not None}
        if all(n in row for n in names):
            return r, row
    raise SystemExit(f'"{ws.title}" 시트에서 머리글 {names} 를 찾지 못했습니다')


def make_id(prefix, key, seen):
    h = hashlib.sha1(key.encode('utf-8')).hexdigest()[:10]
    n = seen.get(h, 0) + 1
    seen[h] = n
    return f'{prefix}{h}' + (f'-{n}' if n > 1 else '')


def amount_of(raw, cached, where):
    """(값, 식) — 식은 숫자·사칙연산만 있는 수식일 때만 남긴다."""
    expr = None
    if isinstance(raw, str) and raw.startswith('='):
        body = raw[1:].strip()
        if ARITH.match(body):
            expr = body
        value = cached
    else:
        value = raw
    if isinstance(value, str):
        value = value.replace(',', '').replace('원', '').strip()
    try:
        value = float(value)
    except (TypeError, ValueError):
        raise ValueError(f'{where}: 금액을 읽을 수 없습니다 ({raw!r})')
    return js_round(value), expr


def read_categories(ws):
    cats = []
    for c in range(1, ws.max_column + 1):
        name = ws.cell(1, c).value
        if name is None or str(name).strip() == '':
            continue
        name = str(name).strip()
        subs = []
        for r in range(2, ws.max_row + 1):
            v = ws.cell(r, c).value
            if v is not None and str(v).strip() and str(v).strip() not in subs:
                subs.append(str(v).strip())
        cats.append({'name': name, 'subs': subs})
    n = 0
    for cat in cats:
        low = cat['name'].lower()
        icon = next((i for k, i in ICONS if k in low), '🏷️')
        cat['icon'] = icon
        if 'etc' in low or '기타' in low:
            cat['color'] = 0
        else:
            n += 1
            cat['color'] = n if n <= 8 else 0
        if 'fix' in low or '고정' in low:
            cat['fixed'] = True
        cat['subs'] = cat.pop('subs')  # 키 순서: name, icon, color, (fixed), subs
    return cats


def main():
    ap = argparse.ArgumentParser(description='엑셀 가계부 → 가계부 앱 JSON')
    ap.add_argument('xlsx')
    ap.add_argument('--out', default='import', help='출력 폴더 (기본: import)')
    ap.add_argument('--cat-sheet', default='분류')
    ap.add_argument('--data-sheet', default='데이터')
    ap.add_argument('--hidden-sheet', default='비밀', help='감춘 내역으로 옮길 시트 (없으면 건너뜀)')
    ap.add_argument('--hidden-cat', default='온라인', help='감춘 내역에 붙일 소분류 (기본: 온라인)')
    ap.add_argument('--allow-unignored', action='store_true',
                    help='이 저장소 안의 .gitignore 되지 않은 폴더에도 쓴다 (커밋하면 개인 데이터가 공개됨)')
    args = ap.parse_args()

    wb = openpyxl.load_workbook(args.xlsx, data_only=False)
    wbv = openpyxl.load_workbook(args.xlsx, data_only=True)

    categories = read_categories(wbv[args.cat_sheet])
    sub_major = {s: c for c in categories for s in c['subs']}
    dup = sorted({s for c in categories for s in c['subs'] if sum(s in d['subs'] for d in categories) > 1})
    if dup:
        print(f'! 여러 대분류에 같은 소분류가 있어 첫 번째로 집계됩니다: {", ".join(dup)}')

    # 일반 내역
    ws, wsv = wb[args.data_sheet], wbv[args.data_sheet]
    hr, col = find_header(ws, ['날짜', '비용', '내역', '상세 내역'])
    major_col = col.get('분류')
    txs, seen, added_subs, exprs = [], {}, [], 0
    for r in range(hr + 1, ws.max_row + 1):
        d = wsv.cell(r, col['날짜']).value
        a_raw = ws.cell(r, col['비용']).value
        if d is None and a_raw is None:
            continue
        where = f'{args.data_sheet}!{r}행'
        amount, expr = amount_of(a_raw, wsv.cell(r, col['비용']).value, where)
        sub = str(wsv.cell(r, col['내역']).value or '').strip()
        if sub and sub not in sub_major:
            major = str(wsv.cell(r, major_col).value or '').strip() if major_col else ''
            target = next((c for c in categories if c['name'] == major), None)
            if target:
                target['subs'].append(sub)
                sub_major[sub] = target
                added_subs.append(f'{major}/{sub}')
        store, item = split_detail(wsv.cell(r, col['상세 내역']).value)
        date = fmt_date(d, where)
        t = {'id': make_id('x', f'{id_date(d, date)}|{amount}|{sub}|{store}|{item}', seen), 'date': date}
        if sub:
            t['cat'] = sub
        t['amount'] = amount
        if expr:
            t['expr'] = expr
            exprs += 1
        if store:
            t['store'] = store
        if item:
            t['item'] = item
        txs.append(t)

    # 감춘 내역
    hidden = []
    if args.hidden_sheet in wb.sheetnames:
        hs, hsv = wb[args.hidden_sheet], wbv[args.hidden_sheet]
        hr2, hcol = find_header(hs, ['날짜', '비용'])
        for r in range(hr2 + 1, hs.max_row + 1):
            d = hsv.cell(r, hcol['날짜']).value
            a_raw = hs.cell(r, hcol['비용']).value
            if d is None and a_raw is None:
                continue
            where = f'{args.hidden_sheet}!{r}행'
            amount, expr = amount_of(a_raw, hsv.cell(r, hcol['비용']).value, where)
            label = str(hsv.cell(r, hcol['내역']).value or '').strip() if '내역' in hcol else ''
            store, item = split_detail(hsv.cell(r, hcol['상세 내역']).value if '상세 내역' in hcol else '')
            store = store or label or None
            date = fmt_date(d, where)
            t = {'id': make_id('h', f'{id_date(d, date)}|{amount}|{store}|{item}', seen), 'date': date, 'hidden': True, 'cat': args.hidden_cat, 'amount': amount}
            if expr:
                t['expr'] = expr
            if store:
                t['store'] = store
            if item:
                t['item'] = item
            hidden.append(t)
        if hidden and args.hidden_cat not in sub_major:
            print(f'! 감춘 내역의 소분류 "{args.hidden_cat}" 가 분류에 없습니다. 앱에서 "미분류"로 보입니다.')

    config = {
        'version': 1,
        'categories': categories,
        'incomeCategories': [{'name': '수입', 'icon': '💰', 'color': 6, 'subs': ['급여', '상여', '이자', '환급', '용돈', '기타수입']}],
        'accounts': [{'id': 'cash', 'name': '현금', 'kind': 'cash'}],
        'cards': [],
    }

    bundle_path, hidden_path = os.path.join(args.out, 'bundle.json'), os.path.join(args.out, 'hidden.json')
    exposed = unignored([bundle_path] + ([hidden_path] if hidden else []))
    if exposed and not args.allow_unignored:
        sys.exit('이 공개 저장소 안의 .gitignore 되지 않은 곳이라 쓰지 않습니다 (커밋하면 개인 데이터가 공개됩니다):\n'
                 + ''.join(f'  {p}\n' for p in exposed)
                 + '기본 폴더(import/)에 쓰거나, 정말 여기에 쓰려면 --allow-unignored 를 붙이세요.')
    os.makedirs(args.out, exist_ok=True)
    with open(bundle_path, 'w', encoding='utf-8') as f:
        json.dump({'config': config, 'txs': txs}, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print(f'✓ {bundle_path}: 일반 내역 {len(txs)}건, 합계 {sum(t["amount"] for t in txs):,}원, 수식 보존 {exprs}건')
    years = {}
    for t in txs:
        years[t['date'][:4]] = years.get(t['date'][:4], 0) + 1
    print('  연도별:', ', '.join(f'{y} {n}건' for y, n in sorted(years.items())))
    if added_subs:
        print('  분류 시트에 없던 소분류를 추가함:', ', '.join(added_subs))
    if hidden:
        fd = os.open(hidden_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump({'txs': hidden}, f, ensure_ascii=False, indent=1)
            f.write('\n')
        print(f'✓ {hidden_path}: 감춘 내역 {len(hidden)}건 (평문!) — 앱에서 암호 설정 후 가져오기, 그 다음 이 파일은 지우세요. 절대 커밋하지 마세요.')


if __name__ == '__main__':
    main()
