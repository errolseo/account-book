// 데이터 모델: 문서(거래) 정규화, 설정 기본값, 파일 <-> 데이터셋 변환, JSON 직렬화
//
// 저장소 구조 (데이터 저장소, private):
//   config.json      분류·계좌·카드·포인트·감춘 내역 설정
//   tx/2026.json     거래 문서 배열 (한 줄에 한 건). tx/ 아래 *.json 은 모두 읽는다.
//
// 거래 문서는 자유 형식이다. 아래 키만 앱이 해석하고, 나머지 키는 그대로 보존·표시한다.

import { normDate, hash64, stable, same, isObj, clone } from './util.ts';
import { parseAmount } from './expr.ts';
import type { Account, Category, Config, Dataset, DiscountField, PayEntry, Tx, TxLine, TxType } from './types.ts';

export const TX_KEYS = [
  'id', 'date', 'type', 'hidden', 'cat', 'amount', 'expr', 'store', 'item', 'items', 'discount', 'pay', 'installments', 'earn',
  'account', 'point', 'from', 'to', 'toAmount', 'card', 'balance', 'units', 'tags', 'memo', 'refundOf', 'enc',
] as const;
export const KNOWN_KEYS = new Set<string>(TX_KEYS);

/** newId() 가 만든 시각순 id (base36 시각 9자 + 4자). 예전 무작위 id 는 10자, 해시 id 는 'h' + 13자 */
const TIME_ID = /^[0-9a-z]{13}$/;
/**
 * 최신순: 날짜 내림차순, 같은 날짜(시각)면 시각순 id(이 앱이 새로 만든 것)가 먼저이고 그 안에서는 나중에 만든 것이 위,
 * 나머지(예전 무작위 id·해시 id)는 id 내림차순. 입력 순서와 무관하게 늘 같은 순서
 */
export function compareTx(a: { date?: unknown; id?: unknown }, b: { date?: unknown; id?: unknown }) {
  const da = String(a.date ?? ''), db = String(b.date ?? '');
  if (da !== db) return da < db ? 1 : -1;
  const ia = String(a.id ?? ''), ib = String(b.id ?? '');
  if (ia === ib) return 0;
  const ta = TIME_ID.test(ia), tb = TIME_ID.test(ib);
  if (ta !== tb) return ta ? -1 : 1;
  return ia < ib ? 1 : -1;
}
export const TYPE_LABEL: Record<TxType, string> = { expense: '지출', income: '수입', transfer: '이체', point: '포인트', balance: '잔액 설정', bill: '카드 청구액' };
export const txType = (t: { type?: unknown }): TxType | string => (t.type as string) || 'expense';
export const typeLabel = (type: string) => TYPE_LABEL[type as TxType] || type;

export const ACCOUNT_KINDS: Record<string, string> = { bank: '은행 계좌', cash: '현금', wallet: '페이머니·선불', saving: '예적금', invest: '투자', point: '포인트', other: '기타' };
export const CARD_KINDS: Record<string, string> = { credit: '신용카드', debit: '체크카드', pay: '간편결제' };
export const isPoint = (a: { kind?: unknown } | null | undefined) => a?.kind === 'point';

export interface PayItem { method: string; amount: number; units?: number; [k: string]: unknown }

/** 금액 칸 값 → 숫자. 글자면 계산한다 ('1,800', '=1900-100'), 읽을 수 없으면 0. round = false 면 소수 둘째 자리까지 (포인트) */
const amountOf = (v: unknown, round = true) => {
  if (typeof v !== 'string') return Number(v) || 0;
  const p = parseAmount(v, { round });
  return p.error == null ? p.value : 0;
};

/** pay 필드 → [{method, amount, units?}]. 문자열 / 배열 / {수단: 금액} 맵 모두 허용. 금액을 비운 항목 = 나머지 */
export function payList(tx: Pick<Tx, 'pay' | 'amount'>): PayItem[] {
  const p = tx.pay, total = amountOf(tx.amount);
  if (p == null || (p as unknown) === '') return [];
  if (typeof p === 'string') return [{ method: p, amount: total }];
  let list: PayEntry[];
  if (Array.isArray(p)) {
    list = p.map((e): PayEntry | null => (typeof e === 'string'
      ? { method: e }
      : isObj(e) ? { ...e, method: e.method ?? e.m ?? e.by, amount: e.amount ?? e.amt } : null)).filter((e): e is PayEntry => !!e);
  } else if (isObj(p)) {
    list = Object.entries(p).map(([method, v]) => (isObj(v) ? { ...(v as PayEntry), method } : { method, amount: v as number | string | null }));
  } else return [];
  const fixed = list.filter((e) => e.amount != null && e.amount !== '').reduce((s, e) => s + amountOf(e.amount), 0);
  const open = list.filter((e) => e.amount == null || e.amount === '');
  for (const e of open) e.amount = (total - fixed) / open.length; // 금액 없는 항목 = 나머지
  return list.filter((e) => e.method != null && e.method !== '')
    .map((e) => ({ ...e, method: String(e.method), amount: amountOf(e.amount) }) as PayItem);
}

/** earn 필드 → [{point, amount}]. {포인트: 적립량} 맵 또는 배열. 적립량이 글자면 계산한다 ('1,500'), 읽을 수 없으면 0 */
export function earnList(tx: Pick<Tx, 'earn'>): Array<{ point: string; amount: number }> {
  const e = tx.earn;
  if (!e) return [];
  if (Array.isArray(e)) {
    return e.filter(isObj).map((x) => ({ point: String(x.point ?? x.to ?? x.method ?? ''), amount: amountOf(x.amount ?? x.units, false) }))
      .filter((x) => x.point);
  }
  if (isObj(e)) return Object.entries(e).map(([point, v]) => ({ point, amount: amountOf(v, false) }));
  return [];
}

export interface Discount { name: string; amount: number }

/**
 * discount 필드(내역 줄·거래 전체) → [{name, amount}]. 금액 하나(이름 없음), {이름: 금액} 맵, [{name, amount} | 금액] 목록.
 * 금액이 글자면 계산하고('1,500'), 0원·읽을 수 없는 것은 뺀다
 */
export function discountList(v: unknown): Discount[] {
  if (v == null || v === '') return [];
  let list: Array<{ name: unknown; amount: unknown }>;
  if (Array.isArray(v)) list = v.map((x) => (isObj(x) ? { name: x.name, amount: x.amount } : { name: '', amount: x }));
  else if (isObj(v)) list = Object.entries(v).map(([name, amount]) => ({ name, amount }));
  else list = [{ name: '', amount: v }];
  return list.map((d) => ({ name: String(d.name ?? '').trim(), amount: amountOf(d.amount) })).filter((d) => d.amount);
}
const sumOf = (list: readonly Discount[]) => list.reduce((s, d) => s + d.amount, 0);
/** discount 필드의 할인 합계 */
export const discountTotal = (v: unknown) => sumOf(discountList(v));
/**
 * [{name, amount}] → discount 필드: 이름 없는 할인 하나면 금액만, 이름이 모두 있고 겹치지 않으면 {이름: 금액},
 * 아니면 [{name, amount}] 목록 (같은 이름이나 이름 없는 할인을 여럿 적어도 하나로 합치지 않는다). 없으면 undefined
 */
export function discountField(list: readonly Discount[]): DiscountField | undefined {
  if (!list.length) return undefined;
  if (list.length === 1 && !list[0].name) return list[0].amount;
  const names = list.map((d) => d.name);
  if (names.every(Boolean) && new Set(names).size === names.length) return Object.fromEntries(list.map((d) => [d.name, d.amount]));
  return list.map((d) => (d.name ? { name: d.name, amount: d.amount } : { amount: d.amount }));
}
/** discount 필드 안의 금액 글자 → 숫자 (모양은 그대로). num: 금액 하나를 바꾸는 함수 */
function numDiscount(v: unknown, num: (x: unknown) => unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => (isObj(x) ? ('amount' in x ? { ...x, amount: num(x.amount) } : x) : num(x)));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, num(x)]));
  return num(v);
}

/** items 필드 → [{item, amount, discount?, earn?}]. 금액·할인이 문자열이면 계산하고, 줄마다 앱이 모르는 키는 보존한다 */
export function lineList(t: { items?: unknown }): TxLine[] {
  if (!Array.isArray(t.items)) return [];
  return t.items.filter(isObj).map((raw) => {
    let amount: unknown = raw.amount;
    if (typeof amount === 'string') {
      const p = parseAmount(amount);
      amount = p.error == null ? p.value : 0;
    }
    const line: TxLine = { ...raw, amount: Number(amount) || 0 };
    const item = String(raw.item ?? '').trim();
    if (item) line.item = item; else delete line.item;
    const cat = typeof raw.cat === 'string' ? raw.cat.trim() : '';
    if (cat) line.cat = cat; else delete line.cat;
    if (raw.discount == null || raw.discount === '') delete line.discount;
    else line.discount = numDiscount(raw.discount, (x) => amountOf(x)) as DiscountField;
    return line;
  });
}

/** 줄의 분류: 줄에 적은 분류, 없으면 거래의 분류 */
export const lineCat = (l: Pick<TxLine, 'cat'>, t: { cat?: unknown }) => l.cat || (typeof t.cat === 'string' ? t.cat : '');
/** 거래의 분류들: 거래의 분류와 줄마다 적은 분류 (겹치지 않게, 빈 것은 빼고) */
export function txCats(t: { cat?: unknown; items?: unknown }): string[] {
  const own = typeof t.cat === 'string' && t.cat ? [t.cat] : [];
  return [...new Set([...own, ...lineList(t).map((l) => l.cat ?? '').filter(Boolean)])];
}
/** 분류 이름 바꾸기: 거래의 분류와 내역 줄마다 적은 분류에서 from → to. 바꿀 것이 없으면 null */
export function renameCat<T extends { cat?: unknown; items?: unknown }>(t: T, from: string, to: string): T | null {
  const items = Array.isArray(t.items) ? t.items : null;
  const inLines = !!items?.some((l) => isObj(l) && l.cat === from);
  if (t.cat !== from && !inLines) return null;
  const out: T = { ...t };
  if (t.cat === from) out.cat = to;
  if (inLines) out.items = items!.map((l) => (isObj(l) && l.cat === from ? { ...l, cat: to } : l));
  return out;
}
/** 줄에서 실제로 낸 금액: 할인 전 가격 - 이 줄의 할인 합계 */
export const linePaid = (l: Pick<TxLine, 'amount' | 'discount'>) => l.amount - discountTotal(l.discount);
/** 줄의 적립 [{point, amount}] */
export const lineEarnList = (l: Pick<TxLine, 'earn'>) => earnList({ earn: l.earn });
/** 한 줄뿐이어도 내역 줄로 남길 것이 있는 줄 (할인·적립) */
export const lineHasDetail = (l: TxLine) => discountList(l.discount).length > 0 || lineEarnList(l).length > 0;
/** 거래 전체 할인 [{name, amount}] (지출·수입만. 다른 유형에 적힌 discount 는 읽지 않는다) */
export const txDiscounts = (t: { type?: unknown; discount?: unknown }) => (usesLines(t) ? discountList(t.discount) : []);
/**
 * 내역 줄로 나뉜 거래인지: 두 줄 이상이거나, 할인·적립이 있는 줄이 있거나, 거래 전체 할인이 있다
 * (시트에서는 칸 대신 자세히 편집으로 고친다)
 */
export function isLined(t: { type?: unknown; items?: unknown; discount?: unknown }) {
  const lines = lineList(t);
  return lines.length >= 2 || lines.some(lineHasDetail) || txDiscounts(t).length > 0;
}
/**
 * 거래의 내역 줄 (편집 창·시트): items 가 있으면 그 줄, 없으면 내역·금액 한 줄.
 * 내역 줄 없이 거래 전체 할인만 적힌 문서는 할인 전 가격(금액 + 할인 합계)을 그 줄의 금액으로
 */
export function txLines(t: Pick<Tx, 'type' | 'items' | 'item' | 'amount' | 'discount'>): TxLine[] {
  const lines = lineList(t);
  if (lines.length) return lines;
  const line: TxLine = { amount: (Number(t.amount) || 0) + sumOf(txDiscounts(t)) };
  if (t.item) line.item = t.item;
  return [line];
}

/**
 * 거래 전체의 적립(earn)과 내역 줄마다 적은 적립을 포인트별로 합친 것. 포인트 잔액·환불의 적립 되돌리기·검색이 쓴다.
 * 적립 자동 계산(결제수단·가게 규칙)과 편집 창의 적립 칸은 거래 전체의 earn 만 본다 (earnList)
 */
export function allEarns(t: Pick<Tx, 'earn' | 'items'>): Array<{ point: string; amount: number }> {
  const sum = new Map<string, number>();
  for (const e of [...earnList(t), ...lineList(t).flatMap(lineEarnList)]) sum.set(e.point, (sum.get(e.point) || 0) + e.amount);
  return [...sum].map(([point, amount]) => ({ point, amount }));
}

/** 내역 이름을 이어 붙인 요약 (목록·검색·표 복사에 쓰인다) */
export const lineSummary = (lines: Array<{ item?: string }>) => lines.map((l) => l.item).filter(Boolean).join(', ');

/** 내역 줄 합계와 실제 낸 금액의 차이를 맞추는 줄 (영수증에 없는 할인·쿠폰·배송비 등) */
export const BALANCE_LINE = '할인·배송비 등';
function usesLines(t: { type?: unknown }) { const type = t.type || 'expense'; return type === 'expense' || type === 'income'; }
/** 낸 금액의 합계: 줄마다 할인 전 가격 - 줄 할인, 거기서 거래 전체 할인을 뺀다 */
const lineTotal = (lines: TxLine[], t: { type?: unknown; discount?: unknown }) =>
  Math.round(lines.reduce((s, l) => s + linePaid(l), 0) - sumOf(txDiscounts(t)));

/**
 * 지출·수입의 여러 내역 정리. 금액(실제 낸 돈)이 기준이라 바꾸지 않는다:
 * 낸 금액의 합계(줄마다 할인 전 가격 - 줄 할인, 그리고 거래 전체 할인)가 금액과 다르면 차액 줄(BALANCE_LINE)을 맞추고,
 * 금액이 없을 때만 금액 = 그 합계. 내역 = 실제 줄 이름 요약(차액 줄 제외).
 * 금액과 같은 한 줄뿐이고 할인·적립이 없으면 보통 거래로 되돌린다
 */
function withLines<T extends Record<string, unknown>>(t: T): T {
  if (!Array.isArray(t.items) || !usesLines(t)) return t;
  const lines = lineList(t);
  const out: Record<string, unknown> = { ...t };
  const missing = t.amount == null || t.amount === '';
  const diff = missing || !lines.length ? 0 : Math.round(Number(t.amount) - lineTotal(lines, t)) || 0;
  if (diff) {
    const i = lines.findLastIndex((l) => l.item === BALANCE_LINE);
    if (i < 0) lines.push({ item: BALANCE_LINE, amount: diff });
    else if (lines[i].amount + diff) lines[i] = { ...lines[i], amount: lines[i].amount + diff };
    else lines.splice(i, 1);
  }
  // 분류: 거래의 분류가 없으면 첫 줄의 분류, 줄이 모두 같은 분류면 그 분류. 줄의 분류는 거래의 분류와 다를 때만 남긴다
  let cat = (typeof t.cat === 'string' && t.cat.trim()) || lines.find((l) => l.cat)?.cat;
  const cats = new Set(lines.map((l) => l.cat || cat));
  if (cats.size === 1) cat = [...cats][0];
  if (cat) out.cat = cat;
  for (const l of lines) if (l.cat === cat) delete l.cat;
  if (lines.length >= 2 || lines.some(lineHasDetail) || (lines.length && txDiscounts(t).length)) {
    out.items = lines;
    if (missing) out.amount = lineTotal(lines, t);
    out.item = lineSummary(lines.filter((l) => l.item !== BALANCE_LINE)) || undefined;
    delete out.expr;
  } else {
    delete out.items;
    if (lines.length === 1) {
      out.amount = lines[0].amount;
      out.item = lines[0].item;
      out.expr = lines[0].expr;
    }
  }
  return out as T;
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' ||
  (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0);

/** 키 순서 정리 + 기본값/빈 값 제거 (알 수 없는 키는 뒤에 보존) */
export function canonicalTx<T extends Record<string, unknown>>(raw: T): Tx {
  const t = withLines(raw);
  const out: Record<string, unknown> = {};
  for (const k of TX_KEYS) if (k in t && !isEmpty(t[k])) out[k] = t[k];
  for (const k of Object.keys(t)) if (!(k in out) && !KNOWN_KEYS.has(k) && !isEmpty(t[k])) out[k] = t[k];
  if (out.type === 'expense') delete out.type;
  if (out.hidden !== true) delete out.hidden;
  if (Number(out.installments) <= 1) delete out.installments;
  return out as Tx;
}

export const extraKeys = (t: Record<string, unknown>) => Object.keys(t).filter((k) => !KNOWN_KEYS.has(k));

/** 거래 한 줄 요약 (커밋 메시지·알림용). 감춘 내역은 내용을 드러내지 않는다 */
export function describeTx(t: Partial<Tx>) {
  if (t.hidden) return '감춘 내역';
  const type = txType(t);
  const what = t.store ? `[${t.store}] ${t.item ?? ''}`.trim() : t.item || t.memo || t.cat || '';
  const amt = t.amount != null ? `${Math.round(Number(t.amount)).toLocaleString('ko-KR')}` : '';
  return `${typeLabel(type)} ${amt} ${what}`.replace(/\s+/g, ' ').trim();
}

/* ---------- 설정 ---------- */
export function defaultConfig(): Config {
  return {
    version: 1,
    categories: [
      { name: '1. Food', icon: '🍚', color: 1, subs: ['식품', '외식', '회사', '아침', '간식', '음료', '과일', '유제품', '즉석밥'] },
      { name: '2. Goods', icon: '🧺', color: 2, subs: ['생활잡화', '생활용품', '주방용품', '세탁용품', '샤워용품', '생활가전'] },
      { name: '3. Fixed', icon: '🏠', color: 3, subs: ['월세', '관리', '전기', '가스', '통신', '보험', '구독', '대중교통'] },
      { name: '4. Medical', icon: '💊', color: 4, subs: ['병원', '조제약', '상비약', '영양제'] },
      { name: '5. Travel', icon: '✈️', color: 5, subs: ['항공', '호텔', '해외교통', '해외 식음료', '여행'] },
      { name: '6. Fashion', icon: '👕', color: 6, subs: ['의류', '신발', '잡화', '세탁'] },
      { name: '7. Beauty', icon: '💄', color: 7, subs: ['헤어', '화장품', '피부과'] },
      { name: '8. Date', icon: '💕', color: 8, subs: ['식사', '카페바', '디저트', '공간'] },
      { name: '9. Etc.', icon: '📦', color: 0, subs: ['서비스', '교통', '선물', '패키지', '온라인', '문화', '기타'] },
    ],
    incomeCategories: [
      { name: '수입', icon: '💰', color: 6, subs: ['급여', '상여', '이자', '환급', '용돈', '기타수입'] },
    ],
    accounts: [{ id: 'cash', name: '현금', kind: 'cash' }],
    cards: [],
  };
}

const CONFIG_ORDER = ['version', 'settings', 'categories', 'incomeCategories', 'catAliases', 'accounts', 'cards', 'vault'];
const normCat = (c: Record<string, unknown>): Category => ({
  ...c,
  name: String(c.name ?? ''),
  subs: Array.isArray(c.subs) ? c.subs.filter((s) => s != null && s !== '').map(String) : [],
});
const hasId = (a: unknown): a is { id: string; name: string } => isObj(a) && a.id != null && a.id !== '';
/** 별칭: 글자 → 글자 맵 */
const strMap = (v: unknown): Record<string, string> =>
  (isObj(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => !!e[0] && typeof e[1] === 'string' && !!e[1])) : {});
/** 글자 → 글자 맵인 설정 (비면 키를 뺀다) */
export const ALIAS_MAPS = ['catAliases'] as const;

export function normalizeConfig(c: unknown): Config {
  if (!isObj(c)) return defaultConfig();
  const d: Record<string, unknown> = {};
  for (const k of CONFIG_ORDER) if (k in c) d[k] = c[k];
  for (const k of Object.keys(c)) if (!(k in d)) d[k] = c[k];
  d.version ??= 1;
  d.categories = Array.isArray(d.categories) ? d.categories.filter(isObj).map(normCat) : defaultConfig().categories;
  d.incomeCategories = Array.isArray(d.incomeCategories) ? d.incomeCategories.filter(isObj).map(normCat) : defaultConfig().incomeCategories;
  d.accounts = Array.isArray(d.accounts) ? d.accounts.filter(hasId) : [];
  d.cards = Array.isArray(d.cards) ? d.cards.filter(hasId) : [];
  // 별칭 맵. 비면 뺀다
  for (const k of ALIAS_MAPS) {
    const m = strMap(d[k]);
    if (Object.keys(m).length) d[k] = m; else delete d[k];
  }
  return d as Config;
}

/**
 * 가져온 설정(inc)을 지금 설정에 합친다 — 백업 가져오기·data:write 공통. 있는 값은 그대로 두고 없는 것만 더한다:
 * 분류(이름)·소분류, 계좌·카드(id), 별칭(없는 키), 그 밖에 없는 키(vault 포함).
 * cur 는 바꾸지 않는다 → { config: 정리한 새 설정, added: 더한 것 (사람이 읽는 말) }
 */
export function unionConfig(cur: Config, inc: unknown): { config: Config; added: string[] } {
  const out = clone(cur), added: string[] = [];
  if (!isObj(inc)) return { config: normalizeConfig(out), added };
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  for (const key of ['categories', 'incomeCategories'] as const) {
    for (const c of arr(inc[key])) {
      if (!isObj(c) || c.name == null || c.name === '') continue;
      const mine = out[key].find((x) => x.name === String(c.name));
      if (!mine) {
        out[key].push(normCat(clone(c)));
        added.push(`분류 ${c.name}`);
        continue;
      }
      for (const s of arr(c.subs)) {
        if (s == null || s === '' || mine.subs.includes(String(s))) continue;
        mine.subs.push(String(s));
        added.push(`소분류 ${c.name}/${s}`);
      }
    }
  }
  for (const key of ['accounts', 'cards'] as const) {
    const mine: Array<{ id: unknown }> = out[key];
    for (const a of arr(inc[key])) {
      if (!hasId(a) || mine.some((x) => x.id === a.id)) continue;
      mine.push(clone(a));
      added.push(`${key === 'accounts' ? '계좌' : '카드'} ${a.name ?? a.id}`);
    }
  }
  for (const k of ALIAS_MAPS) {
    const theirs = Object.entries(strMap(inc[k])).filter(([a]) => !(a in (out[k] || {})));
    if (!theirs.length) continue;
    out[k] = { ...out[k], ...Object.fromEntries(theirs) };
    added.push(`분류 별칭 ${theirs.length}개`);
  }
  const done = new Set<string>(['categories', 'incomeCategories', 'accounts', 'cards', ...ALIAS_MAPS]);
  for (const k of Object.keys(inc)) {
    if (done.has(k) || out[k] != null || inc[k] == null) continue;
    out[k] = clone(inc[k]);
    added.push(`설정 ${k}`);
  }
  return { config: normalizeConfig(out), added };
}

/* ---------- 분류 조회 ---------- */
export const UNCAT: Category = { name: '미분류', icon: '·', color: 0, subs: [] };
export interface CatHit { major: Category; sub: string; kind?: 'expense' | 'income' }
const catCache = new WeakMap<Config, Map<string, CatHit>>();
export function catIndex(cfg: Config) {
  let ix = catCache.get(cfg);
  if (ix) return ix;
  const m = new Map<string, CatHit>();
  const put = (key: string, v: CatHit) => { if (!m.has(key)) m.set(key, v); };
  (cfg.categories || []).forEach((major) => major.subs.forEach((sub) => put(sub, { major, sub, kind: 'expense' })));
  (cfg.incomeCategories || []).forEach((major) => major.subs.forEach((sub) => put(sub, { major, sub, kind: 'income' })));
  (cfg.categories || []).forEach((major) => put(major.name, { major, sub: major.name, kind: 'expense' }));
  (cfg.incomeCategories || []).forEach((major) => put(major.name, { major, sub: major.name, kind: 'income' }));
  catCache.set(cfg, m);
  return m;
}
/** cat 값(소분류명, '대분류/소분류', 예전 이름) → { major, sub } */
export function catInfo(cfg: Config, cat: unknown): CatHit {
  if (cat == null || cat === '') return { major: UNCAT, sub: '' };
  const ix = catIndex(cfg);
  let hit = ix.get(cat as string);
  if (!hit && typeof cat === 'string' && cat.includes('/')) hit = ix.get(cat.split('/').pop()!.trim());
  if (!hit && cfg.catAliases && cfg.catAliases[cat as string]) hit = ix.get(cfg.catAliases[cat as string]);
  return hit || { major: UNCAT, sub: String(cat) };
}

/* ---------- 파일 <-> 데이터셋 ---------- */
const TX_RE = /^tx\/[^/].*\.json$/;
export const CONFIG_FILE = 'config.json';
export const normPrefix = (p: unknown) => {
  const s = String(p || '').trim().replace(/^\/+|\/+$/g, '');
  return s ? s + '/' : '';
};
export const isDataPath = (path: string, prefix = '') =>
  path.startsWith(prefix) && (path.slice(prefix.length) === CONFIG_FILE || TX_RE.test(path.slice(prefix.length)));

/**
 * 읽은 문서 정규화 (파일·가져오기 공통): 날짜 형식(한국 시간), 문자열 금액 계산,
 * 지출·수입에 금액이 없고 내역 줄이 있으면 금액 = 낸 금액의 합계. id 는 손대지 않는다(없을 수 있음)
 */
export function normalizeTx(raw: Record<string, unknown>): Tx {
  const t: Record<string, unknown> = { ...raw };
  if (t.date != null) t.date = normDate(t.date);
  for (const k of ['amount', 'toAmount', 'balance', 'units']) {
    const v = t[k];
    if (typeof v === 'string' && v.trim() !== '') {
      const p = parseAmount(v);
      if (!p.error) {
        t[k] = p.value;
        if (k === 'amount' && p.expr && !t.expr) t.expr = p.expr;
      }
    }
  }
  // 할부는 정수 글자('3')만 숫자로. '2.5'·'=1+2' 는 반올림하지 않고 그대로 두어 검사가 알리게 한다
  if (typeof t.installments === 'string' && /^\s*\d+\s*$/.test(t.installments)) t.installments = Number(t.installments);
  if (t.pay != null) t.pay = numPay(t.pay);
  if (t.earn != null) t.earn = numEarn(t.earn);
  if (t.discount != null) t.discount = numDiscount(t.discount, (x) => numText(x));
  if ((t.amount == null || t.amount === '') && Array.isArray(t.items) && usesLines(t)) {
    const lines = lineList(t);
    if (lines.length) t.amount = lineTotal(lines, t);
  }
  return t as Tx;
}

/** 숫자 글자('1,800', '=2000-200') → 숫자. 빈 칸·숫자가 아닌 값·읽을 수 없는 글자는 그대로 (검사가 알린다). round = false 면 포인트처럼 소수 허용 */
function numText(v: unknown, round = true) {
  if (typeof v !== 'string' || v.trim() === '') return v;
  const p = parseAmount(v, { round });
  return p.error == null ? p.value : v;
}
/** 객체 안의 keys 를 numText 로. 바뀐 것이 없으면 같은 객체 (원래 객체는 바꾸지 않는다) */
function numKeys(o: Record<string, unknown>, keys: readonly string[], round = true) {
  let out: Record<string, unknown> | null = null;
  for (const k of keys) {
    if (!(k in o)) continue;
    const v = numText(o[k], round && k !== 'units');
    if (v !== o[k]) (out ||= { ...o })[k] = v;
  }
  return out || o;
}
const PAY_NUM = ['amount', 'amt', 'units'], EARN_NUM = ['amount', 'units'];
/** pay 의 모든 모양(payList 가 읽는 것) 안의 숫자 글자: 목록의 항목 객체, {수단: 금액 | 항목 객체} 맵 */
function numPay(p: unknown) {
  if (Array.isArray(p)) return p.map((e) => (isObj(e) ? numKeys(e, PAY_NUM) : e));
  if (!isObj(p)) return p;
  return Object.fromEntries(Object.entries(p).map(([m, v]) => [m, isObj(v) ? numKeys(v, PAY_NUM) : numText(v)]));
}
/** earn 의 {포인트: 적립량} 맵 또는 [{point, amount|units}] 목록 안의 숫자 글자 */
function numEarn(e: unknown) {
  if (Array.isArray(e)) return e.map((x) => (isObj(x) ? numKeys(x, EARN_NUM, false) : x));
  if (!isObj(e)) return e;
  return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, numText(v, false)]));
}

export interface FileError { path: string; message: string }
/** 파일 안의 항목 하나: 거래 문서(읽은 id + 원래 객체, renamed = 적힌 id 와 다르게 읽음) 또는 객체가 아닌 값 */
export type TxFileEntry = { id: string; raw: Record<string, unknown>; renamed?: boolean } | { value: unknown };
type DocEntry = Extract<TxFileEntry, { raw: unknown }>;
/** 원격 tx 파일의 원래 모습. wrapper = { ...meta, transactions } 형식이면 그 객체, 배열 파일이면 null */
export interface TxFileLayout { wrapper: Record<string, unknown> | null; entries: TxFileEntry[] }

const where = (a: string, b: string) => (a === b ? a : `${a}, ${b}`);

/**
 * { 경로: 텍스트 } → { config, hasConfig, rawConfig, txs, placement(id→경로), errors, warnings, raws, layout }
 * - config 는 기본값을 채운 것. config.json 이 없거나 객체가 아니면 hasConfig = false, rawConfig = null
 * - errors: JSON·최상위 형식 오류 (저장을 멈춘다). warnings: 중복 id, 객체가 아닌 항목 (저장은 계속)
 * - id 가 같은 문서: 내용도 같으면 하나만 읽고, 다르면 뒤의 것을 id-2 로 읽는다 (파일 경로·순서로 결정적)
 * - id 없는 문서: 'h' + 내용 해시(64bit). 내용이 같은 것은 서로 다른 거래로 보고 -2, -3 을 붙인다
 * - raws(id→원래 객체)·layout(파일별 항목·wrapper)은 buildFiles 가 바뀌지 않은 부분을 그대로 쓰는 데 쓴다
 */
export function parseFiles(files: Record<string, string>, prefix = '') {
  const paths = Object.keys(files).filter((p) => isDataPath(p, prefix)).sort();
  let config: unknown = null;
  const txs: Tx[] = [], placement = new Map<string, string>(), errors: FileError[] = [], warnings: FileError[] = [];
  const raws = new Map<string, Record<string, unknown>>(), layout = new Map<string, TxFileLayout>();
  const docs: Array<{ path: string; entry: DocEntry }> = [];
  const explicit = new Set<string>();
  const idOf = (raw: Record<string, unknown>) => (raw.id != null && raw.id !== '' ? String(raw.id) : null);
  for (const path of paths) {
    let json: unknown;
    try {
      json = JSON.parse(files[path]);
    } catch (e) {
      errors.push({ path, message: (e as Error).message });
      continue;
    }
    if (path.slice(prefix.length) === CONFIG_FILE) {
      if (isObj(json)) config = json;
      else errors.push({ path, message: '최상위가 객체({ })가 아닙니다' });
      continue;
    }
    const arr = Array.isArray(json) ? json : isObj(json) && Array.isArray(json.transactions) ? json.transactions : null;
    if (!arr) {
      errors.push({ path, message: '최상위가 배열([ ])이 아닙니다' });
      continue;
    }
    const entries: TxFileEntry[] = [];
    layout.set(path, { wrapper: Array.isArray(json) ? null : (json as Record<string, unknown>), entries });
    arr.forEach((raw: unknown, i: number) => {
      if (!isObj(raw)) {
        entries.push({ value: raw });
        warnings.push({ path, message: `${i + 1}번째 항목은 거래(객체)가 아니라서 읽지 않았습니다` });
        return;
      }
      const id = idOf(raw);
      if (id != null) explicit.add(id);
      const entry: DocEntry = { id: '', raw };
      entries.push(entry);
      docs.push({ path, entry });
    });
  }
  // 파일을 다 읽은 뒤 id 를 정한다: 새로 붙이는 -2 가 다른 문서에 적힌 id 와 겹치지 않도록
  const taken = new Set<string>(), sameId = new Map<string, Tx[]>(); // 적힌 id → 그 id 로 읽은 문서들
  const free = (base: string) => {
    let n = 2;
    while (taken.has(`${base}-${n}`) || explicit.has(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  };
  for (const { path, entry } of docs) {
    const { raw } = entry;
    const t = normalizeTx(raw);
    const given = idOf(raw);
    const base = given ?? 'h' + hash64(stable(raw));
    let id = base;
    if (given != null) {
      t.id = given;
      const prev = sameId.get(given) || [];
      const twin = prev.find((p) => same({ ...p, id: given }, t));
      if (twin) { // 같은 내용이 또 있다: 하나만 읽고, 파일 속 자리는 그대로 둔다
        entry.id = twin.id;
        if (twin.id !== given) entry.renamed = true;
        warnings.push({ path, message: `같은 내역(id ${given})이 두 번 있어 하나만 읽었습니다 (${where(placement.get(twin.id)!, path)})` });
        continue;
      }
      if (prev.length) {
        id = free(given);
        warnings.push({ path, message: `id ${given} 가 다른 내역과 겹쳐 뒤의 것을 ${id} 로 읽었습니다 (${where(placement.get(given)!, path)})` });
      }
      sameId.set(given, [...prev, t]);
    } else if (taken.has(id) || explicit.has(id)) id = free(id);
    t.id = id;
    taken.add(id);
    txs.push(t);
    placement.set(id, path);
    raws.set(id, raw);
    entry.id = id;
    if (id !== base) entry.renamed = true;
  }
  const rawConfig = config as Record<string, unknown> | null; // 정리 전 config.json (빠진 항목 확인용)
  return { config: normalizeConfig(config), hasConfig: config != null, rawConfig, txs, placement, errors, warnings, raws, layout };
}

const yearOf = (t: Tx) => (/^\d{4}/.test(t.date || '') ? t.date!.slice(0, 4) : 'misc');
const YEAR_FILE = /^tx\/(\d{4})\.json$/;
/** 새 문서가 들어갈 파일: tx/연도.json (날짜가 없으면 tx/misc.json) */
export const yearFile = (t: Tx, prefix = '') => `${prefix}tx/${yearOf(t)}.json`;

/**
 * 데이터셋 → { 경로: 텍스트 }. 바꾸지 않은 것은 건드리지 않는다:
 * - 문서가 하나도 안 바뀐 파일은 원래 텍스트 그대로. config.json 도 내용이 같으면 그대로.
 * - 다시 쓰는 파일에서도 안 바뀐 문서는 원래 객체(키 순서 그대로), 바뀐·새 문서만 canonicalTx.
 *   { ...meta, transactions } 형식은 그 모양과 meta 를 지키고, 객체가 아닌 항목도 버리지 않는다(맨 뒤).
 * - 원격에 있던 문서는 원래 파일에 둔다(사용자가 파일을 나눠 관리해도 존중). 단 tx/연도.json 의 문서는
 *   날짜의 연도가 바뀌면 그 연도 파일로 옮긴다. 새 문서는 tx/연도.json.
 * - hints(id → 경로): 원격에 없는 문서를 둘 파일 (지운 것이 올라간 뒤 되돌린 내역은 원래 파일로). 그 파일이 지금도 있을 때만.
 * - 읽을 때 -2 등으로 이름을 바꾼 문서가 있는 파일은 그 id 를 적어 다시 쓴다(다음에 읽어도 같은 id).
 * - 파일이 비면 빈 배열로 쓴다(삭제 반영).
 */
export function buildFiles(ds: Dataset, remoteFiles: Record<string, string> = {}, prefix = '', hints?: ReadonlyMap<string, string>) {
  const P = parseFiles(remoteFiles, prefix);
  const cfgPath = prefix + CONFIG_FILE;
  const out: Record<string, string> = {
    [cfgPath]: P.hasConfig && same(P.config, normalizeConfig(ds.config)) ? remoteFiles[cfgPath] : serializeConfig(ds.config),
  };
  const before = new Map(P.txs.map((t) => [t.id, t]));
  /** 바뀐·새 문서를 쓸 파일: 원래 파일(없으면 지금도 있는 hints 의 파일), 단 연도 파일에서 날짜의 연도가 (읽을 수 있게) 바뀌었으면 그 연도 파일 */
  const home = (t: Tx) => {
    const h = hints?.get(t.id);
    const p = P.placement.get(t.id) ?? (h && P.layout.has(h) ? h : undefined), y = yearOf(t);
    const m = p && YEAR_FILE.exec(p.slice(prefix.length));
    return !p || (m && y !== 'misc' && m[1] !== y) ? yearFile(t, prefix) : p;
  };
  const kept = new Set<string>(), fresh = new Map<string, Tx[]>();
  for (const t of ds.txs) {
    const b = before.get(t.id);
    if (b && same(b, t)) { kept.add(t.id); continue; } // 안 바뀐 문서는 제자리에 원래 모습 그대로
    const p = home(t);
    if (fresh.has(p)) fresh.get(p)!.push(t);
    else fresh.set(p, [t]);
  }
  for (const p of new Set([...P.layout.keys(), ...fresh.keys()])) {
    const L = P.layout.get(p) || { wrapper: null, entries: [] };
    const add = fresh.get(p) || [];
    const docs = L.entries.filter((e): e is DocEntry => 'raw' in e);
    if (P.layout.has(p) && !add.length && docs.every((e) => kept.has(e.id) && !e.renamed)) {
      out[p] = remoteFiles[p];
      continue;
    }
    const rows = [
      ...docs.filter((e) => kept.has(e.id)).map((e) => ({
        key: before.get(e.id)!,
        json: JSON.stringify(e.renamed ? ('id' in e.raw ? { ...e.raw, id: e.id } : { id: e.id, ...e.raw }) : e.raw),
      })),
      ...add.map((t) => ({ key: t, json: JSON.stringify(canonicalTx(t)) })),
    ].sort((a, b) => compareTx(a.key, b.key));
    const others = L.entries.filter((e) => !('raw' in e)).map((e) => JSON.stringify((e as { value: unknown }).value));
    out[p] = txFileText([...rows.map((r) => r.json), ...others], L.wrapper);
  }
  return out;
}

/* ---------- 직렬화 ---------- */
/** 한 줄에 한 건인 거래 파일 텍스트. wrapper 가 있으면 그 키 순서·meta 를 지키고 transactions 만 바꾼다 */
function txFileText(lines: string[], wrapper: Record<string, unknown> | null = null) {
  const arr = (ind: string) => (lines.length ? `[\n${lines.map((l) => ind + '  ' + l).join(',\n')}\n${ind}]` : '[]');
  if (!wrapper) return arr('') + '\n';
  const keys = Object.keys(wrapper).filter((k) => wrapper[k] !== undefined);
  return '{\n' + keys.map((k) => `  ${JSON.stringify(k)}: ${k === 'transactions' ? arr('  ') : prettyJSON(wrapper[k], '  ')}`).join(',\n') + '\n}\n';
}

/** 거래 파일: 최신순(compareTx), 한 줄에 한 건 (diff·직접 편집이 쉽도록) */
export function serializeTxFile(txs: Tx[]) {
  return txFileText([...txs].sort(compareTx).map((t) => JSON.stringify(canonicalTx(t))));
}

/** 짧은 배열/객체는 한 줄로, 긴 것은 펼쳐서 */
export function prettyJSON(v: unknown, ind = '', width = 100): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  const flat = JSON.stringify(v);
  if (ind && ind.length + flat.length <= width) return flat;
  const next = ind + '  ';
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    return '[\n' + v.map((x) => next + prettyJSON(x, next, width)).join(',\n') + '\n' + ind + ']';
  }
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined);
  if (!keys.length) return '{}';
  return '{\n' + keys.map((k) => next + JSON.stringify(k) + ': ' + prettyJSON(o[k], next, width - k.length - 4)).join(',\n') + '\n' + ind + '}';
}
export const serializeConfig = (cfg: Config) => prettyJSON(normalizeConfig(cfg)) + '\n';

export const pointAccounts = (cfg: Config): Account[] => cfg.accounts.filter((a) => a.kind === 'point');
export const cashAccounts = (cfg: Config): Account[] => cfg.accounts.filter((a) => a.kind !== 'point');
