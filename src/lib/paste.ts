// 엑셀에서 복사한 표(탭 구분 텍스트) → 거래 문서. 열의 뜻은 내용과 머리글로 추측하고, 사용자가 고칠 수 있다.
import { parseDateInput, nowStr, ymd, pad, addMonthsDate } from './util.ts';
import { parseAmount, type AmountResult } from './expr.ts';
import { catIndex, canonicalTx } from './model.ts';
import { findEntity, earnFor } from './ledger.ts';
import { inferTx } from './infer.ts';
import { matchEach, type MatchHit } from './match.ts';
import type { Config, Tx } from './types.ts';

/** 시트(내역 → 시트 보기)의 열 순서 */
export const SHEET_COLS = ['date', 'store', 'cat', 'amount', 'item', 'pay', 'memo'] as const;
export type SheetCol = (typeof SHEET_COLS)[number];

export const FIELDS = {
  date: '날짜', amount: '금액', cat: '분류', store: '가게', item: '내역',
  detail: '상세 내역 ([가게] 내용)', pay: '결제', memo: '메모', skip: '무시',
} as const;
export type PasteField = keyof typeof FIELDS;

/** 엑셀 클립보드 형식(TSV, 따옴표로 감싼 칸 안의 줄바꿈/탭 허용) → 2차원 배열. 빈 줄은 뺀다 */
export function parseTSV(text: unknown): string[][] {
  const s = String(text ?? '').replace(/\r\n?/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

/** 붙여넣은 내용이 여러 칸인지 (한 칸짜리는 그냥 입력란에 붙여넣는다) */
export const isMultiCell = (text: unknown) => /[\t\n]/.test(String(text ?? '').replace(/\r?\n$/, ''));

const HEADER: Array<[RegExp, PasteField]> = [
  [/^(날짜|일자|일시|거래일|date)$/i, 'date'],
  [/^(비용|금액|가격|지출|amount|price)$/i, 'amount'],
  [/^(소분류|카테고리|category|cat)$/i, 'cat'],
  [/^(가게|상점|가맹점|사용처|store|shop)$/i, 'store'],
  [/^(상세\s*내역|상세)$/i, 'detail'],
  [/^(내용|품목|항목|item)$/i, 'item'],
  [/^(결제|결제수단|카드|pay|payment)$/i, 'pay'],
  [/^(메모|비고|note|memo)$/i, 'memo'],
];
const headerField = (s: unknown) => HEADER.find(([re]) => re.test(String(s).trim()))?.[1] || null;

/** 엑셀 날짜 일련번호(1900 체계) → 'YYYY-MM-DD HH:MM' */
function excelSerial(v: unknown) {
  const n = Number(v);
  if (!(n > 20000 && n < 80000)) return null;
  const ms = Math.round((n - 25569) * 86400000);
  const d = new Date(ms);
  const date = ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  const mins = Math.round((n % 1) * 1440);
  return mins ? `${date} ${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)}` : date;
}

const cleanAmount = (s: unknown) => String(s ?? '').replace(/[₩\s]/g, '').replace(/원$/, '');
export function readAmount(s: unknown): AmountResult {
  const v = cleanAmount(s);
  if (!v) return { error: '금액이 비어 있습니다' };
  const p = parseAmount(v);
  // 오류는 적은 그대로(띄어쓰기 포함) 인용한다. 값과 식(expr)은 정리한 글자로 읽은 그대로
  return p.error != null ? { error: parseAmount(String(s ?? '').replace(/₩/g, '')).error ?? p.error } : p;
}
/**
 * 연도 없이 적은 날짜('12/28')로 읽을 가장 늦은 날: 오늘부터 2개월 뒤 ('YYYY-MM-DD').
 * 붙여넣기·시트 새 줄은 보고 있는 기간이 아니라 오늘 기준으로 연도를 고른다: 이 날 이전(포함) 1년 안의 날.
 * 1월 초에 붙여넣은 12/28 은 지난해, 12월 말에 적은 1-5 는 다음 해 (다음 달 예정)
 */
export const undatedLatest = (now: string) => addMonthsDate(now.slice(0, 10), 2);
type DateOpts = { now?: string; year?: string; month?: string; latest?: string };
/** serial: 엑셀 날짜 일련번호(46373.5 같은 숫자)도 받을지 — 금액과 헷갈리므로 날짜 열로 정해진 뒤에만 */
export function readDate(s: unknown, opts: DateOpts, { serial = false } = {}) {
  const v = String(s ?? '').trim();
  if (!v) return null;
  return parseDateInput(v, opts) || (serial && /^\d+(\.\d+)?$/.test(v) ? excelSerial(v) : null);
}

/** '[가게] 내용' → { store, item } */
export function splitDetail(s: unknown) {
  const m = String(s ?? '').match(/^\s*\[([^\]]*)\]\s*(.*)$/s);
  return m ? { store: m[1].trim(), item: m[2].trim() } : { store: '', item: String(s ?? '').trim() };
}

/**
 * 열 뜻 추측. 반환: { header: 첫 줄이 머리글인지, map: [필드…] }
 * 내용으로 먼저 판단하고(날짜·금액·대분류·소분류·[가게] 형식·결제수단), 나머지는 머리글·순서로 정한다.
 */
export function guessMapping(cfg: Config, rows: string[][], { year, month, startCol = null }: { year?: string; month?: string; startCol?: number | null } = {}) {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const first = rows[0] || [];
  const hdr = first.map(headerField);
  const header = hdr.filter(Boolean).length >= 2 || (rows.length > 1 && hdr.filter(Boolean).length >= 1 && !first.some((c) => readDate(c, { year, month }) || (c && !readAmount(c).error)));
  const body = header ? rows.slice(1) : rows;
  const cats = catIndex(cfg);
  const majors = new Set([...cfg.categories, ...cfg.incomeCategories].map((c) => c.name));
  const kinds: string[] = [];
  for (let c = 0; c < width; c++) {
    const vals = body.map((r) => r[c] ?? '').filter((v) => v !== '');
    const frac = (fn: (v: string) => unknown) => (vals.length ? vals.filter(fn).length / vals.length : 0);
    let k = 'text';
    if (!vals.length) k = 'empty';
    else if (frac((v) => readDate(v, { year, month }) && !/^\d{1,2}$/.test(v)) >= 0.8) k = 'date';
    else if (frac((v) => !readAmount(v).error) >= 0.8) k = 'amount';
    else if (frac((v) => majors.has(v) || /^\d+\.\s*\S.*\s-\s.+$/.test(v)) >= 0.8) k = 'major';
    else if (frac((v) => cats.has(v)) >= 0.6) k = 'cat';
    else if (frac((v) => /^\s*\[[^\]]+\]/.test(v)) >= 0.5) k = 'detail';
    else if (frac((v) => findEntity(cfg, v)) >= 0.6) k = 'pay';
    kinds.push(k);
  }
  const map: PasteField[] = new Array(width).fill('skip');
  const used = new Set<PasteField>();
  const take = (c: number, f: PasteField) => { if (!used.has(f)) { map[c] = f; used.add(f); return true; } return false; };
  // 1) 내용이 확실한 열. 같은 종류가 여럿이면 머리글이 맞는 열, 금액은 값이 큰 열(번호 열 제외)을 고른다
  const median = (c: number) => {
    const v = body.map((r) => Math.abs(readAmount(r[c]).value || 0)).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)] || 0;
  };
  for (const f of ['date', 'amount', 'cat', 'detail', 'pay'] as const) {
    const cols = kinds.map((k, c) => (k === f ? c : -1)).filter((c) => c >= 0);
    if (!cols.length) continue;
    const byHeader = header ? cols.find((c) => hdr[c] === f) : undefined;
    const best = byHeader ?? (f === 'amount' ? cols.reduce((a, c) => (median(c) > median(a) ? c : a)) : cols[0]);
    take(best, f);
  }
  // 1-1) 머리글이 날짜·금액인 열: 내용으로 정한 열이 없으면 그 열 (값을 못 읽는 줄은 rowsToTxs 가 줄마다 오류로 알린다)
  if (header) {
    for (const f of ['date', 'amount'] as const) {
      const c = hdr.findIndex((h, i) => h === f && map[i] === 'skip');
      if (c >= 0) take(c, f);
    }
  }
  // 2) 글자 열: 머리글 → 붙여넣은 칸 위치(시트 열 순서) → 남은 열 순서대로.
  //    글자 열이 하나뿐이면 내역, 여럿이면 시트처럼 가게 → 내역 → 메모
  const TEXT: PasteField[] = ['cat', 'store', 'item', 'pay', 'memo'];
  const textCount = kinds.filter((k, c) => k === 'text' && map[c] === 'skip').length;
  const order: PasteField[] = used.has('detail') ? ['memo'] : textCount > 1 ? ['store', 'item', 'memo'] : ['item', 'store', 'memo'];
  // 붙여넣은 칸 위치는 내용으로 정한 열(날짜·금액·분류)이 시트의 그 자리와 맞을 때만 본다 (다른 순서로 복사한 표는 보지 않는다)
  const at = (c: number) => (startCol != null && startCol >= 0 ? SHEET_COLS[startCol + c] : undefined);
  const aligned = map.every((f, c) => !(f === 'date' || f === 'amount' || f === 'cat') || at(c) === f);
  kinds.forEach((k, c) => {
    if (k !== 'text' || map[c] !== 'skip') return;
    const h = header ? hdr[c] : null;
    if (h && h !== 'date' && h !== 'amount' && take(c, h)) return;
    const pos = aligned ? at(c) : undefined;
    // 분류는 붙여넣은 칸이 분류 칸일 때만 위치로 (가게 칸에 붙여넣은 '가게·내역' 두 열의 내역을 분류로 보지 않게. 분류 이름이면 1)에서 정해진다)
    if (pos && TEXT.includes(pos) && (pos !== 'cat' || c === 0) && take(c, pos)) return;
    for (const f of order) if (take(c, f)) return;
  });
  return { header, map };
}

/**
 * 표 → 거래 문서. 날짜·금액을 못 읽은 줄은 errors 로 돌려준다.
 * opts: { year, month, now, newId, history }. history(지금까지의 내역)를 주면 빈 분류를 같은 가게·내역의 기록으로 채운다 (결제수단은 추측하지 않는다)
 * 연도 없이 적은 날짜('12/28')는 now 기준 (undatedLatest), 일만 적은 날짜('17')는 month 의 그날
 */
export function rowsToTxs(cfg: Config, rows: string[][], map: PasteField[], { year, month, now = nowStr(), newId, history }: { year?: string; month?: string; now?: string; newId: () => string; history?: readonly Tx[] }) {
  const cats = catIndex(cfg);
  const latest = undatedLatest(now);
  const txs: Tx[] = [], errors: Array<{ row: number; message: string }> = [];
  rows.forEach((r, i) => {
    const get = (f: PasteField) => { const c = map.indexOf(f); return c >= 0 ? String(r[c] ?? '').trim() : ''; };
    const date = readDate(get('date'), { year, month, now, latest }, { serial: true });
    const amt = readAmount(get('amount'));
    if (!date || amt.error != null) {
      // 어느 쪽인지 알 수 없는 줄임('3만5')은 그 오류가 적은 글자를 인용하고 어떻게 적을지 알려 준다
      const why = !date ? `날짜를 읽을 수 없습니다 (${get('date') || '빈 칸'})`
        : amt.error?.startsWith("'") ? `금액: ${amt.error}` : `금액을 읽을 수 없습니다 (${get('amount') || '빈 칸'})`;
      errors.push({ row: i, message: why });
      return;
    }
    let store = get('store'), item = get('item');
    if (map.includes('detail')) {
      const d = splitDetail(get('detail'));
      store ||= d.store;
      item = item ? (d.item ? `${d.item} ${item}` : item) : d.item;
    } else if (!store && /^\s*\[/.test(item)) ({ store, item } = splitDetail(item));
    const cat = get('cat') || (history ? inferTx(cfg, history, { store, item, amount: amt.value }).cat ?? '' : '');
    const payRaw = get('pay');
    const ent = payRaw ? findEntity(cfg, payRaw) : null;
    const ref = ent ? ent.v.id : payRaw;
    const t: Record<string, unknown> = { id: newId(), date, cat, amount: amt.value, expr: amt.expr || undefined, store, item, memo: get('memo') };
    if (cats.get(cat)?.kind === 'income') {
      t.type = 'income';
      if (ref) t.to = ref;
    } else if (ref) {
      t.pay = ref;
      const earn = earnFor(cfg, [{ method: ref, amount: amt.value }], store, amt.value);
      if (earn.length) t.earn = Object.fromEntries(earn.map((e) => [e.point, e.amount]));
    } else {
      const earn = earnFor(cfg, [], store, amt.value);
      if (earn.length) t.earn = Object.fromEntries(earn.map((e) => [e.point, e.amount]));
    }
    txs.push(canonicalTx(t));
  });
  return { txs, errors };
}

/**
 * 붙여넣은 줄 중 이미 있는 내역과 같은 거래로 보이는 줄 → Map<줄 id, 같아 보이는 기존 내역(확실한 것부터)>.
 * 날짜(하루 차이까지)·금액(합계 또는 그 카드 몫)·결제수단·가게 이름으로 본다 (match.ts). 분류·내역·시각은 달라도 된다.
 * 기존 내역 하나는 한 줄에만 짝짓는다: 같은 버스비 두 줄을 붙여넣었는데 기존에 한 건뿐이면 한 줄만 같은 내역이다.
 */
export const findDups = (cfg: Config, existing: readonly Tx[], txs: readonly Tx[]): Map<string, MatchHit[]> => matchEach(cfg, existing, txs);

/** 날짜(분까지)·금액·분류·가게·내역이 모두 같은지 비교하는 열쇠. 너무 엄격해 같은 거래를 놓친다: 중복 찾기는 findDups */
export const dupKey = (t: Partial<Tx>) => [String(t.date || '').slice(0, 16), Math.round(Number(t.amount) || 0), t.cat || '', t.store || '', t.item || ''].join('|');
