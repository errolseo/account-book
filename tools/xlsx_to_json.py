#!/usr/bin/env python3
"""엑셀 가계부(.xlsx) → 이 앱의 JSON 으로 옮기는 일회성 도구.

읽는 시트 (이름은 옵션으로 바꿀 수 있음)
  분류  : 1행에 대분류 이름, 그 아래 열마다 소분류
  데이터: 날짜 | 비용 | 분류 | 정렬 | 내역(=소분류) | 상세 내역("[가게] 내용")
  비밀  : 날짜 | 비용 | 내역 | 상세 내역  → 감춘 내역(hidden)으로 변환

만드는 파일 (기본 import/ 폴더, 공개 저장소에서는 .gitignore 로 제외됨)
  bundle.json : {"config": ..., "txs": [...]}  일반 내역 + 분류
  hidden.json : {"txs": [...]}  감춘 내역 **평문**. 앱에서 암호를 설정한 뒤
                설정 → 데이터 → 가져오기 로 넣으면 브라우저에서 암호화된다.
                이 파일은 어떤 저장소에도 커밋하지 말 것.

사용법
  python3 tools/xlsx_to_json.py "2026 가계부.xlsx"
  node tools/write_data.mjs import/bundle.json data      # 데이터 저장소 파일 생성 (선택)

openpyxl 이 필요하다: pip install openpyxl
"""
import argparse
import datetime as dt
import hashlib
import json
import math
import os
import re
import sys

try:
    import openpyxl
except ImportError:  # pragma: no cover
    sys.exit('openpyxl 이 필요합니다: pip install openpyxl')

ICONS = [('food', '🍚'), ('good', '🧺'), ('fix', '🏠'), ('medic', '💊'), ('travel', '✈️'),
         ('fashion', '👕'), ('beauty', '💄'), ('date', '💕'), ('etc', '📦')]
ARITH = re.compile(r'^[0-9+\-*/().,\s%]+$')
STORE = re.compile(r'^\s*\[([^\]]*)\]\s*(.*)$', re.S)


def js_round(x):
    """JavaScript Math.round 과 같은 반올림 (.5 는 +∞ 쪽)."""
    return int(math.floor(x + 0.5))


def fmt_date(v):
    if isinstance(v, dt.datetime):
        return v.strftime('%Y-%m-%d %H:%M')
    if isinstance(v, dt.date):
        return v.strftime('%Y-%m-%d') + ' 00:00'
    s = str(v or '').strip()
    m = re.match(r'^(\d{4})[-./](\d{1,2})[-./](\d{1,2})', s)
    if not m:
        raise ValueError(f'날짜를 해석할 수 없습니다: {s!r}')
    return f'{m[1]}-{int(m[2]):02d}-{int(m[3]):02d} 00:00'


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
        date = fmt_date(d)
        t = {'id': make_id('x', f'{date}|{amount}|{sub}|{store}|{item}', seen), 'date': date}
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
            amount, expr = amount_of(a_raw, hsv.cell(r, hcol['비용']).value, f'{args.hidden_sheet}!{r}행')
            label = str(hsv.cell(r, hcol['내역']).value or '').strip() if '내역' in hcol else ''
            store, item = split_detail(hsv.cell(r, hcol['상세 내역']).value if '상세 내역' in hcol else '')
            store = store or label or None
            date = fmt_date(d)
            t = {'id': make_id('h', f'{date}|{amount}|{store}|{item}', seen), 'date': date, 'hidden': True, 'cat': args.hidden_cat, 'amount': amount}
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

    os.makedirs(args.out, exist_ok=True)
    bundle_path = os.path.join(args.out, 'bundle.json')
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
        hidden_path = os.path.join(args.out, 'hidden.json')
        fd = os.open(hidden_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump({'txs': hidden}, f, ensure_ascii=False, indent=1)
            f.write('\n')
        print(f'✓ {hidden_path}: 감춘 내역 {len(hidden)}건 (평문!) — 앱에서 암호 설정 후 가져오기, 그 다음 이 파일은 지우세요. 절대 커밋하지 마세요.')


if __name__ == '__main__':
    main()
