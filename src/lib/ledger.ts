// 장부 엔진: 결제수단 → 출금처 해석, 카드 청구서(결제일·이용기간·할부), 계좌/포인트 잔액 계산
//
// 잔액 = 마지막 '잔액 설정'(type: balance) 값 + 그 이후 발생한 변동의 합
//   날짜만 적은 잔액 설정은 그날 마감 잔액이다 (그날의 다른 변동 뒤, at = 'YYYY-MM-DD 23:59').
// 신용카드 사용분은 이용기간별 청구서로 묶여 결제일에 연결 계좌에서 빠져나간다.
// 결제일이 아직 안 온 청구서는 '예정 출금'으로 잡혀 예상 잔액(미리보기)에 반영된다.
//   실제 청구액(bill): 결제일 4일 전~10일 뒤 안의 같은 카드 청구서 총액을 바꾼다 (선결제는 따로 뺀다).
//   카드로 들어온 돈(이체): 결제일 당일~10일 뒤에 남은 청구액과 같은 금액이면 그 청구서의 결제 기록
//     (계산된 출금 대신), 아니면 결제일이 남은 청구서의 선결제.
//   환불(금액이 음수인 지출, refundOf = 원래 거래 id): 할부 거래면 아직 청구 안 된 회차부터 지운다.
// 날짜·종류·금액을 읽을 수 없는 문서는 계산에서 빼고 issues 에 남긴다.

import { txType, payList, earnList, allEarns, isPoint } from './model.ts';
import { parseYmd, ymd, lastDay, addMonths, addMonthsDate, addDays, dayDiff, nowStr, pad, normStore, storePrefix, same, isDataDate } from './util.ts';
import type { Account, Card, Config, Entity, Tx } from './types.ts';

/* ---------- 엔티티 조회 (id → 이름 → 별칭 순) ---------- */
export type EntityRef = { t: 'account'; v: Account } | { t: 'card'; v: Card };
const ixCache = new WeakMap<Config, Map<string, EntityRef>>();
function entityIndex(cfg: Config) {
  let ix = ixCache.get(cfg);
  if (ix) return ix;
  const m = new Map<string, EntityRef>();
  const put = (k: unknown, v: EntityRef) => { if (k != null && k !== '' && !m.has(String(k))) m.set(String(k), v); };
  for (const a of cfg.accounts) put(a.id, { t: 'account', v: a });
  for (const c of cfg.cards) put(c.id, { t: 'card', v: c });
  for (const a of cfg.accounts) { put(a.name, { t: 'account', v: a }); (a.aliases || []).forEach((x) => put(x, { t: 'account', v: a })); }
  for (const c of cfg.cards) { put(c.name, { t: 'card', v: c }); (c.aliases || []).forEach((x) => put(x, { t: 'card', v: c })); }
  ixCache.set(cfg, m);
  return m;
}
export const findEntity = (cfg: Config, ref: unknown): EntityRef | null => (ref == null || ref === '' ? null : entityIndex(cfg).get(String(ref)) || null);
export const getAccount = (cfg: Config, ref: unknown): Account | null => { const e = findEntity(cfg, ref); return e && e.t === 'account' ? e.v : null; };
export const getCard = (cfg: Config, ref: unknown): Card | null => { const e = findEntity(cfg, ref); return e && e.t === 'card' ? e.v : null; };
export const entityName = (cfg: Config, ref: unknown) => findEntity(cfg, ref)?.v.name ?? String(ref ?? '');

/**
 * 둘 이상의 계좌·카드를 가리키는 참조 글자(id·이름·별칭) → 그 계좌·카드 id (설정 순서: 계좌 다음 카드).
 * findEntity 는 그중 하나만 고르므로, 그 이름으로 적은 기록은 다른 쪽에 붙을 수 있다 (이름을 바꾸며 남긴 별칭과 새 이름 등)
 */
export function ambiguousKeys(cfg: Config): Map<string, string[]> {
  const owners = new Map<string, Entity[]>();
  for (const e of [...cfg.accounts, ...cfg.cards] as Entity[]) {
    for (const k of [e.id, e.name, ...(Array.isArray(e.aliases) ? e.aliases : [])]) {
      if (k == null || k === '') continue;
      const list = owners.get(String(k)) ?? [];
      if (!list.includes(e)) list.push(e);
      owners.set(String(k), list);
    }
  }
  const out = new Map<string, string[]>();
  for (const [k, list] of owners) if (list.length > 1) out.set(k, list.map((e) => String(e.id)));
  return out;
}

/** 실제 청구액(bill)을 적는 신용카드인지: 종류가 credit 이거나 비어 있는 카드. 체크카드·간편결제는 쓸 때 이미 빠져나간다 */
export const isCreditCard = (c: Card | null | undefined): boolean => !!c && (c.kind || 'credit') === 'credit';
/** 신용카드가 아닌 카드의 청구액 (검사 오류·장부 문제 공용 문구) */
export const BILL_NOT_CREDIT = '청구액(bill)은 신용카드에만 적습니다';

export type ResolveKind = 'credit' | 'debit' | 'account' | 'point' | 'unknown' | 'none';
export interface Resolved {
  kind: ResolveKind;
  ref?: unknown;
  chain: Entity[];
  account?: Account | null;
  card?: Card;
  via?: Card;
}

/**
 * 결제수단 해석. 간편결제(pay)는 via 를 따라가고, 카드는 연결 계좌까지 체인을 만든다.
 * kind: credit | debit | account | point | unknown | none
 */
export function resolve(cfg: Config, ref: unknown, depth = 0): Resolved {
  const e = findEntity(cfg, ref);
  if (!e) return { kind: ref == null || ref === '' ? 'none' : 'unknown', ref, chain: [] };
  if (e.t === 'account') return { kind: isPoint(e.v) ? 'point' : 'account', account: e.v, chain: [e.v] };
  const c = e.v;
  if (c.kind === 'pay') {
    if (depth > 5 || c.via == null || c.via === '') return { kind: 'unknown', ref, chain: [c] };
    const r = resolve(cfg, c.via, depth + 1);
    return { ...r, via: c, chain: [c, ...r.chain] };
  }
  const account = c.account != null && c.account !== '' ? getAccount(cfg, c.account) : null;
  return { kind: c.kind === 'debit' ? 'debit' : 'credit', card: c, account, chain: account ? [c, account] : [c] };
}

/**
 * 적립 규칙으로 계산한 예상 적립 → [{ point, amount }] (소수점 버림, 0 제외)
 * pays: [{ method, amount(원) }] — 결제수단 체인(간편결제 → 카드 → 계좌)의 earn 비율과
 * 포인트의 가게 규칙(stores/storeRate)을 모두 더한다. 포인트로 낸 금액에는 적립하지 않는다.
 */
export function earnFor(cfg: Config, pays: Array<{ method: string; amount: number }>, store: unknown, total: number) {
  const out = new Map<string, number>();
  let byPoint = 0;
  for (const p of pays) {
    const r = resolve(cfg, p.method);
    if (r.kind === 'point') byPoint += Number(p.amount) || 0;
    if (r.kind === 'point' || r.kind === 'unknown' || r.kind === 'none') continue;
    for (const ent of r.chain) for (const [pt, rate] of Object.entries(ent.earn || {})) out.set(pt, (out.get(pt) || 0) + (Number(p.amount) || 0) * Number(rate || 0));
  }
  const base = (Number(total) || 0) - byPoint; // 가게 적립도 포인트로 낸 부분은 빼고
  const hit = storeRule(store);
  if (base > 0 && hit) {
    for (const a of cfg.accounts) {
      if (isPoint(a) && Number(a.storeRate) > 0 && (a.stores || []).some(hit)) {
        out.set(a.id, (out.get(a.id) || 0) + base * Number(a.storeRate));
      }
    }
  }
  return [...out].map(([point, v]) => ({ point, amount: Math.floor(v + 1e-9) })).filter((e) => e.amount > 0);
}

const wordsOf = (s: unknown) => String(s ?? '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/**
 * 가게 적립 규칙(stores 의 한 이름)이 이 가게에 맞는지 보는 함수. 가게가 비면 null.
 * 정규화한 이름이 규칙으로 시작하거나('CU 역삼점', 'CU역삼점') 규칙이 낱말로 들어 있을 때('편의점 CU').
 * 글자 일부만 겹치는 것은 아니다 ('SECURITY 주차장' ≠ CU), 영문 이름이 영문으로 이어지는 것도 ('CUCKOO' ≠ CU).
 */
function storeRule(store: unknown): ((rule: unknown) => boolean) | null {
  const key = normStore(store);
  if (!key) return null;
  const words = wordsOf(store);
  return (rule) => {
    const r = normStore(rule);
    if (!r) return false;
    if (storePrefix(key, r)) return true;
    const rw = wordsOf(rule);
    for (let i = 0; i + rw.length <= words.length; i++) if (rw.every((w, j) => words[i + j] === w)) return true;
    return false;
  };
}

/**
 * 저장된 적립이 결제수단·가게 규칙으로 계산한 값과 같은지 (자동 적립인지). 편집 창과 시트가 같은 답을 쓴다:
 * 같으면 금액·결제수단·가게를 고칠 때 적립도 다시 계산한다. 적립이 없으면 {} 로 보고, 0 은 없는 것,
 * 포인트·결제수단을 이름·별칭으로 적었거나 목록 모양이어도 id 로 맞춰 본다
 */
export function earnIsAuto(cfg: Config, t: Partial<Tx>) {
  const map = (list: Array<{ point: string; amount: number }>) => {
    const m: Record<string, number> = {};
    for (const e of list) {
      const id = findEntity(cfg, e.point)?.v.id ?? e.point;
      m[id] = (m[id] || 0) + e.amount;
    }
    for (const k of Object.keys(m)) if (!m[k]) delete m[k];
    return m;
  };
  return same(map(earnList(t)), map(earnFor(cfg, payList(t), t.store, Number(t.amount) || 0)));
}

/**
 * 환불에 붙일 적립 되돌리기 제안 → [{ point, amount(음수) }]
 * 원래 거래의 적립(내역 줄의 적립 포함) × (환불 금액 / 원래 금액), 소수점 버림. amount 는 환불 금액 (음수든 양수든 크기만 본다)
 */
export function refundEarn(orig: Pick<Tx, 'amount' | 'earn' | 'items'>, amount: number) {
  const total = Number(orig.amount) || 0;
  if (total <= 0) return [];
  const part = Math.min(Math.abs(Number(amount) || 0), total);
  return allEarns(orig).map((e) => ({ point: e.point, amount: -Math.floor((e.amount * part) / total + 1e-9) })).filter((e) => e.amount < 0);
}

/* ---------- 카드 이용기간 / 결제일 ---------- */
export interface Cycle { key: string; start: string | null; close: string | null; due: string }

// closeDay: 이용기간 마감일(1~31, 31=말일), payDay: 결제일, payMonthOffset: 마감월 기준 결제월(기본 1 = 다음 달)
export function cycleAt(card: Card, cy: number, cm: number): Cycle & { start: string; close: string } {
  const cd = Number(card.closeDay) || 31;
  const pd = Number(card.payDay) || 14;
  const close = ymd(cy, cm, Math.min(cd, lastDay(cy, cm)));
  const [py, pm] = addMonths(cy, cm, -1);
  const start = addDays(ymd(py, pm, Math.min(cd, lastDay(py, pm))), 1);
  let [dy, dm] = addMonths(cy, cm, Number(card.payMonthOffset ?? 1));
  let due = ymd(dy, dm, Math.min(pd, lastDay(dy, dm)));
  if (due <= close) {
    [dy, dm] = addMonths(dy, dm, 1);
    due = ymd(dy, dm, Math.min(pd, lastDay(dy, dm)));
  }
  return { key: `${cy}-${pad(cm)}`, start, close, due };
}
/** 사용일이 속한 청구 주기 */
export function cycleOf(card: Card, date: string) {
  const [y, m, d] = parseYmd(date);
  const cd = Number(card.closeDay) || 31;
  const [cy, cm] = d > Math.min(cd, lastDay(y, m)) ? addMonths(y, m, 1) : [y, m];
  return cycleAt(card, cy, cm);
}
/**
 * 사람이 읽는 이용기간 설명: "전월 1일 ~ 전월 말일 사용분 → 14일 결제".
 * '마감한 달'(payMonthOffset 0)인데 결제일이 마감일보다 앞이거나 같으면 cycleAt 처럼 다음 달 결제로 설명한다
 */
export function cycleText(card: Card) {
  const cd = Number(card.closeDay) || 31;
  const pd = Number(card.payDay) || 14;
  let off = Number(card.payMonthOffset ?? 1);
  if (off === 0 && (cd >= 31 || pd <= cd)) off = 1;
  const mon = (k: number) => (k === 0 ? '당월' : k === 1 ? '전월' : `${k}개월 전`);
  const startDay = cd >= 31 ? 1 : cd + 1;
  const startOff = cd >= 31 ? off : off + 1;
  return `${mon(startOff)} ${startDay}일 ~ ${mon(off)} ${cd >= 31 ? '말일' : cd + '일'} 사용분 → ${pd}일 결제`;
}

/**
 * 결제 기록·실제 청구액을 계산된 결제일에 맞출 때 허용하는 날짜 차이.
 * 휴일은 결제일을 늦추기만 하고 설·추석 연휴에는 5~7일까지 밀리므로 뒤쪽을 넓게 둔다
 * (앞쪽은 카드 설정의 결제일이 실제와 조금 다를 때)
 */
export const BILL_EARLY_DAYS = 4, BILL_LATE_DAYS = 10;
/** 날짜 − 계산한 결제일(일)이 같은 청구서로 볼 수 있는 범위인지 */
export const inBillWindow = (gap: number) => gap >= -BILL_EARLY_DAYS && gap <= BILL_LATE_DAYS;

/**
 * 카드 청구액(bill) 문서의 날짜 − 그 카드의 계산한 결제일(일, 뒤면 양수). 결제일은 창(inBillWindow) 안의 가장 가까운 것,
 * 없으면 가장 가까운 것. 청구액이 아니거나, 날짜를 읽을 수 없거나, 카드를 모르거나 결제일(payDay)이 없으면 null.
 * 창 밖이면 장부는 이 청구액을 따로 된 청구서로 보고 연결 계좌에서 한 번 더 뺀다 (명세서 메일 날짜를 적은 경우 등)
 */
export function billDueGap(cfg: Config, t: Partial<Tx>): { gap: number; due: string } | null {
  if (txType(t) !== 'bill' || !isDataDate(t.date)) return null;
  const card = getCard(cfg, t.card);
  if (!card || !(Number(card.payDay) >= 1)) return null;
  const date = t.date.slice(0, 10);
  const off = Number(card.payMonthOffset ?? 1);
  // 결제일이 그달 앞뒤인 이용기간(마감 달): 청구 달에서 결제 달 차이만큼 앞, 다음 달로 밀리는 경우까지
  const [by, bm] = addMonths(+date.slice(0, 4), +date.slice(5, 7), -(Number.isFinite(off) ? off : 1));
  let best: { gap: number; due: string } | null = null;
  const rank = (g: number) => (inBillWindow(g) ? 0 : 1e6) + Math.abs(g); // 창 안의 결제일 먼저, 그다음 가까운 것
  for (let k = -2; k <= 1; k++) {
    const due = cycleAt(card, ...addMonths(by, bm, k)).due;
    const gap = dayDiff(due, date);
    if (Number.isFinite(gap) && (!best || rank(gap) < rank(best.gap))) best = { gap, due };
  }
  return best;
}

export type StatementStatus = 'paid' | 'billed' | 'open';
/** 청구서의 한 줄. 할부면 inst = [회차, 개월] (할부 취소분은 환불 거래가 음수로 같은 회차에 붙는다) */
export interface StatementItem { tx: Tx; amount: number; inst: [number, number] | null }
export interface Statement extends Cycle {
  card: Card;
  items: StatementItem[];
  /** 이용 금액 합계 (계산값) */
  charges: number;
  /** 청구서 총액 = 실제 청구액(override) ?? charges */
  total: number;
  /** 결제일 전에 낸 선결제 + 결제 기록 */
  paid: number;
  /** settle: 결제일 무렵의 결제 기록(계산된 출금을 대신함), 아니면 선결제 */
  payments: Array<{ tx: Tx; amount: number; settle: boolean }>;
  override: number | null;
  overrideTx?: Tx;
  /** 결제일에 연결 계좌에서 빠질 금액 = total − paid */
  amount: number;
  status: StatementStatus;
}
export interface LedgerEvent {
  /** 'YYYY-MM-DD' 또는 'YYYY-MM-DD HH:MM'. 날짜만 적은 잔액 설정은 'YYYY-MM-DD 23:59' (eod) */
  at: string;
  delta?: number;
  anchor?: number;
  /** 날짜만 적은 잔액 설정 = 그날 마감 잔액. 그날이 오늘이거나 그 전이면 지난 일로 본다 */
  eod?: boolean;
  tx?: Tx;
  via?: Card | null;
  stmt?: Statement;
  /** 이 변동을 만든 문서의 칸: 적립(earn, 환불의 되돌리기 포함) 또는 결제(pay, 환불로 돌려받은 결제 포함). 포인트 적립·사용 집계용 */
  role?: 'earn' | 'pay';
}
export interface HistoryEntry extends LedgerEvent { delta: number; balance: number; firstAnchor?: boolean }
export interface AccountState {
  account: Account;
  /** 지금 잔액. anchored 가 false 면 기록된 변동의 합일 뿐 실제 잔액이 아니다 */
  current: number;
  /** 마지막 잔액 설정 이후(없으면 처음부터) 지금까지 기록된 변동 */
  recorded: number;
  /** 가까운 예정(ledger.horizon 까지)만 반영한 예상 잔액 — 카드·목록 표시용 */
  soon: number;
  /** 지금부터 horizon 까지 가장 낮은 잔액 (지금 잔액 포함) — 잔액 부족 표시용: 결제일에 모자라면 뒤에 채워져도 출금은 실패한다 */
  low: number;
  /** low 가 된 변동의 시각 (at). 지금 잔액이 가장 낮으면 null */
  lowAt: string | null;
  /** 모든 예정(할부 끝까지) 반영한 잔액 */
  projected: number;
  /** 지금 이후의 변동 (전부, horizon 너머 포함) */
  upcoming: HistoryEntry[];
  history: HistoryEntry[];
  /** 지금 이전의 잔액 설정이 있어 잔액을 안다 */
  anchored: boolean;
  lastAnchor: LedgerEvent | null;
}
export interface CardState {
  card: Card;
  statements: Statement[];
  unpaid: Statement[];
  outstanding: number;
  next: Statement | null;
  current: Statement | null;
}
/** field: 계산에서 뺀 문서의 문제 키 (date·type·amount·toAmount·units·balance·card) — 문서 검사와 겹치는 것을 거르는 데 쓴다 */
export interface LedgerIssue { tx?: Tx; message: string; field?: string }
export interface Ledger {
  now: string;
  today: string;
  /** 예상 잔액(soon)에 넣을 예정의 마지막 날 (오늘부터 한 달 뒤, 포함) */
  horizon: string;
  accounts: Map<string, AccountState>;
  cards: Map<string, CardState>;
  issues: LedgerIssue[];
}

const byAt = (a: { at: string }, b: { at: string }) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
const byDue = (a: { due: string }, b: { due: string }) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0);
const TYPES = new Set(['expense', 'income', 'transfer', 'point', 'balance', 'bill']);
/** 금액 칸 → 숫자. 비었으면 0, 읽을 수 없으면 NaN */
const numOf = (v: unknown) => (v == null || v === '' ? 0 : typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN);
type AmountKey = 'amount' | 'toAmount' | 'units' | 'balance';
const AMOUNT_LABEL: Record<AmountKey, string> = { amount: '금액', toAmount: '받는 금액', units: '수량', balance: '잔액' };
/** 종류마다 장부가 읽는 금액 칸 (다른 칸에 무엇이 있든 계산에는 상관없다) */
const amountKeys = (type: string, t: Tx): AmountKey[] =>
  type === 'transfer' ? ['amount', 'toAmount', 'units'] : type === 'balance' && t.balance != null ? ['balance'] : ['amount'];

/** 장부 계산 */
export function buildLedger(cfg: Config, txs: Tx[], now = nowStr()): Ledger {
  const today = now.slice(0, 10);
  const horizon = addMonthsDate(today, 1);
  const events = new Map<string, LedgerEvent[]>();
  const stmts = new Map<string, Map<string, Statement>>();
  const payments: Array<{ card: Card; at: string; amount: number; tx: Tx }> = [];
  const overrides: Array<{ card: Card; due: string; amount: number; tx: Tx }> = [];
  const refunds: Array<{ card: Card; at: string; amount: number; tx: Tx }> = [];
  /** 할부 거래 id → 회차별 청구 (환불이 아직 청구 안 된 회차를 지울 때) */
  const parts = new Map<string, Array<{ card: Card; st: Statement; left: number; inst: [number, number] }>>();
  const issues: LedgerIssue[] = [];

  const push = (acc: Account, e: LedgerEvent) => {
    let list = events.get(acc.id);
    if (!list) events.set(acc.id, (list = []));
    list.push(e);
  };
  const newStmt = (card: Card, cyc: Cycle): Statement => ({ card, ...cyc, items: [], charges: 0, total: 0, paid: 0, payments: [], override: null, amount: 0, status: 'open' });
  const stmtFor = (card: Card, cyc: Cycle) => {
    let m = stmts.get(card.id);
    if (!m) stmts.set(card.id, (m = new Map()));
    let s = m.get(cyc.key);
    if (!s) m.set(cyc.key, (s = newStmt(card, cyc)));
    return s;
  };
  // 이용기간은 카드·달마다 한 번만 계산 (거래마다 Date 를 만들지 않도록)
  const cycles = new Map<Card, Map<number, Cycle>>();
  const cycleFor = (card: Card, y: number, m: number) => {
    let byYm = cycles.get(card);
    if (!byYm) cycles.set(card, (byYm = new Map()));
    let c = byYm.get(y * 12 + m);
    if (!c) byYm.set(y * 12 + m, (c = cycleAt(card, y, m)));
    return c;
  };
  /** 사용일이 속한 이용기간의 [년, 월] (cycleOf 와 같음: 있는 날짜면 마감일 다음 날부터 다음 달) */
  const cycleYm = (card: Card, date: string): [number, number] => {
    const y = +date.slice(0, 4), m = +date.slice(5, 7);
    return +date.slice(8, 10) > (Number(card.closeDay) || 31) ? addMonths(y, m, 1) : [y, m];
  };
  const addCharge = (card: Card, tx: Tx, amount: number, inst: unknown) => {
    const [by, bm] = cycleYm(card, tx.date!);
    const n = Math.max(1, Math.min(60, parseInt(String(inst), 10) || 1));
    const per = n > 1 ? Math.floor(amount / n) : amount;
    const first = amount - per * (n - 1);
    for (let i = 0; i < n; i++) {
      const [y, m] = i ? addMonths(by, bm, i) : [by, bm];
      const st = stmtFor(card, cycleFor(card, y, m));
      const a = i ? per : first;
      const k: [number, number] | null = n > 1 ? [i + 1, n] : null;
      st.items.push({ tx, amount: a, inst: k });
      st.charges += a;
      if (k) {
        let list = parts.get(tx.id);
        if (!list) parts.set(tx.id, (list = []));
        list.push({ card, st, left: a, inst: k });
      }
    }
  };
  // 원래 거래를 가리키는 환불은 모든 사용분을 모은 뒤에 (원래 거래가 뒤에 나와도 되도록)
  const charge = (card: Card, tx: Tx, amount: number, inst: unknown) => {
    if (amount < 0 && tx.refundOf != null && tx.refundOf !== '') refunds.push({ card, at: tx.date!, amount, tx });
    else addCharge(card, tx, amount, inst);
  };
  const outflow = (tx: Tx, ref: unknown, amount: number, units?: number, role?: 'pay') => {
    const r = resolve(cfg, ref);
    if (r.kind === 'credit') charge(r.card!, tx, amount, tx.installments);
    else if (r.kind === 'debit' || r.kind === 'account') {
      if (r.account) push(r.account, { at: tx.date!, delta: -amount, tx, via: r.card || null, role });
      else issues.push({ tx, message: `'${r.card?.name}'에 연결된 계좌가 없습니다` });
    } else if (r.kind === 'point') {
      push(r.account!, { at: tx.date!, delta: -(units != null ? units : amount / (Number(r.account!.rate) || 1)), tx, role });
    } else if (r.kind === 'unknown') issues.push({ tx, message: `알 수 없는 결제수단: ${ref}` });
  };
  const inflow = (tx: Tx, ref: unknown, amount: number, role?: 'earn') => {
    const r = resolve(cfg, ref);
    if (r.kind === 'credit') payments.push({ card: r.card!, at: tx.date!, amount, tx });
    else if (r.account) push(r.account, { at: tx.date!, delta: amount, tx, role });
    else if (r.kind === 'unknown') issues.push({ tx, message: `알 수 없는 계좌/포인트: ${ref}` });
  };

  for (const tx of txs) {
    if (tx.enc && tx.amount == null) continue; // 금액까지 암호화된 감춘 내역(잠금 상태)
    // 읽을 수 없는 문서는 엉뚱한 청구서·날짜에 넣지 않고 확인 필요로
    if (!isDataDate(tx.date)) {
      issues.push({ tx, message: tx.date ? `날짜를 읽을 수 없습니다: ${tx.date}` : '날짜가 없습니다', field: 'date' });
      continue;
    }
    const type = txType(tx);
    if (!TYPES.has(type)) {
      issues.push({ tx, message: `알 수 없는 종류: ${type}`, field: 'type' });
      continue;
    }
    const bad = amountKeys(type, tx).find((k) => !Number.isFinite(numOf(tx[k])));
    if (bad) {
      const v: unknown = tx[bad];
      issues.push({ tx, message: `${AMOUNT_LABEL[bad]}을 읽을 수 없습니다: ${typeof v === 'string' ? v : JSON.stringify(v)}`, field: bad });
      continue;
    }
    const amt = numOf(tx.amount);
    switch (type) {
      case 'expense':
        for (const p of payList(tx)) outflow(tx, p.method, p.amount, p.units != null ? Number(p.units) : undefined, 'pay');
        for (const e of allEarns(tx)) inflow(tx, e.point, e.amount, 'earn');
        break;
      case 'income':
        inflow(tx, tx.to ?? tx.account, amt);
        for (const e of allEarns(tx)) inflow(tx, e.point, e.amount, 'earn');
        break;
      case 'transfer':
        outflow(tx, tx.from, amt, tx.units != null ? Number(tx.units) : undefined);
        inflow(tx, tx.to, tx.toAmount != null ? Number(tx.toAmount) : amt);
        break;
      case 'point':
        inflow(tx, tx.account ?? tx.point ?? tx.to, amt);
        break;
      case 'balance': {
        const a = getAccount(cfg, tx.account);
        const v: unknown = tx.balance ?? tx.amount;
        if (!a) issues.push({ tx, message: `알 수 없는 계좌: ${tx.account}` });
        else if (v == null || v === '') issues.push({ tx, message: '잔액 값이 없습니다', field: tx.balance != null || tx.amount == null ? 'balance' : 'amount' });
        // 날짜만 적었으면 그날 마감 잔액: 그날의 다른 변동 뒤에 둔다
        else if (tx.date.length === 10) push(a, { at: `${tx.date} 23:59`, anchor: numOf(v), eod: true, tx });
        else push(a, { at: tx.date, anchor: numOf(v), tx });
        break;
      }
      case 'bill': {
        // 체크카드·간편결제는 쓸 때 이미 빠져나갔다: 청구서를 만들면 연결 계좌에서 한 번 더 빠진다
        const c = getCard(cfg, tx.card);
        if (c && !isCreditCard(c)) issues.push({ tx, message: BILL_NOT_CREDIT, field: 'card' });
        else if (c) overrides.push({ card: c, due: tx.date.slice(0, 10), amount: amt, tx });
        break;
      }
    }
  }

  // 환불: 원래 거래가 이 카드의 할부면 아직 청구 안 된 회차(환불한 날의 이용기간부터)를
  // 마지막 회차부터 지우고, 남는 몫(이미 청구된 회차)만 환불한 달 청구서에서 뺀다
  for (const r of refunds.sort(byAt)) {
    const mine = (parts.get(String(r.tx.refundOf)) || []).filter((p) => p.card === r.card);
    if (!mine.length) { addCharge(r.card, r.tx, r.amount, r.tx.installments); continue; }
    const from = cycleFor(r.card, ...cycleYm(r.card, r.at)).key;
    let left = -r.amount;
    for (const p of mine.filter((x) => x.st.key >= from && x.left > 0).sort((a, b) => (a.st.key < b.st.key ? 1 : a.st.key > b.st.key ? -1 : 0))) {
      const x = Math.min(p.left, left);
      p.left -= x;
      left -= x;
      p.st.items.push({ tx: r.tx, amount: -x, inst: p.inst });
      p.st.charges -= x;
      if (left <= 0) break;
    }
    if (left > 0.001) addCharge(r.card, r.tx, -left, 1);
  }

  // 실제 청구액(bill): 같은 카드에서 결제일 4일 전~10일 뒤 안의 가장 가까운 청구서의 총액 (없으면 그 날짜로 따로)
  for (const o of overrides) {
    let m = stmts.get(o.card.id);
    if (!m) stmts.set(o.card.id, (m = new Map()));
    let st: Statement | undefined, gap = Infinity;
    for (const s of [...m.values()].sort(byDue)) {
      const g = dayDiff(s.due, o.due);
      if (inBillWindow(g) && Math.abs(g) < gap) { gap = Math.abs(g); st = s; }
    }
    if (!st) {
      st = newStmt(o.card, { key: 'due:' + o.due, start: null, close: null, due: o.due });
      m.set(st.key, st);
    }
    st.override = o.amount;
    st.overrideTx = o.tx;
  }
  // 카드로 들어온 돈: 결제일 당일~10일 뒤에 남은 청구액(±1원)만큼이면 그 청구서의 결제 기록 (계산된 출금 대신),
  // 아니면 선결제 — 결제일이 남은 가장 이른 청구서부터 차감
  const owe = (s: Statement) => (s.override ?? s.charges) - s.paid;
  for (const p of payments.sort(byAt)) {
    const day = p.at.slice(0, 10);
    const list = [...(stmts.get(p.card.id)?.values() || [])].sort(byDue);
    const due = list.filter((s) => s.due <= day && dayDiff(s.due, day) <= BILL_LATE_DAYS && owe(s) > 0 && Math.abs(owe(s) - p.amount) <= 1).pop();
    if (due) {
      due.payments.push({ tx: p.tx, amount: p.amount, settle: true });
      due.paid += owe(due);
      continue;
    }
    let left = p.amount;
    for (const s of list) {
      if (s.due <= day) continue;
      const o = owe(s);
      if (o <= 0) continue;
      const x = Math.min(o, left);
      s.paid += x;
      s.payments.push({ tx: p.tx, amount: x, settle: false });
      left -= x;
      if (left <= 0) break;
    }
    if (left > 0.5) issues.push({ tx: p.tx, message: `${p.card.name}: 청구 금액보다 많이 납부했습니다 (${Math.round(left)}원)` });
  }

  const cards = new Map<string, CardState>();
  for (const c of cfg.cards) {
    const list = [...(stmts.get(c.id)?.values() || [])].sort(byDue);
    for (const s of list) {
      s.total = s.override ?? s.charges;
      s.amount = s.total - s.paid;
      s.status = s.due <= today ? 'paid' : s.close && s.close < today ? 'billed' : 'open';
      if (Math.abs(s.amount) > 0.001) {
        const acc = c.account != null ? getAccount(cfg, c.account) : null;
        if (acc) push(acc, { at: `${s.due} 00:00`, delta: -s.amount, stmt: s });
        else if (c.kind !== 'pay') issues.push({ message: `'${c.name}' 카드의 출금 계좌가 지정되지 않았습니다` });
      }
    }
    const unpaid = list.filter((s) => s.status !== 'paid');
    cards.set(c.id, {
      card: c,
      statements: list,
      unpaid,
      outstanding: unpaid.reduce((t, s) => t + s.amount, 0),
      next: unpaid.find((s) => Math.abs(s.amount) > 0.001) || null,
      current: list.find((s) => s.start && s.close && s.start <= today && today <= s.close) || null,
    });
  }

  const accounts = new Map<string, AccountState>();
  const todayEnd = `${today} 23:59`, soonEnd = `${horizon} 23:59`;
  for (const a of cfg.accounts) {
    // 같은 시각이면 변동을 먼저, 잔액 설정을 나중에 (설정값이 그 시각까지를 이미 반영한 것으로 본다)
    const list = (events.get(a.id) || []).sort((x, y) => byAt(x, y) || Number(x.anchor != null) - Number(y.anchor != null));
    let bal = 0, current = 0, soon = 0, base = 0, seen = false, lastAnchor: LedgerEvent | null = null;
    let low = 0, lowAt: string | null = null;
    const history: HistoryEntry[] = [], upcoming: HistoryEntry[] = [];
    for (const e of list) {
      // 지난 일: 지금까지. 날짜만 적은 잔액 설정(그날 마감)은 그날이 오늘까지면 지난 일
      const past = e.at <= (e.eod ? todayEnd : now);
      let h: HistoryEntry;
      if (e.anchor != null) {
        h = { ...e, delta: seen ? e.anchor - bal : 0, balance: e.anchor, firstAnchor: !seen };
        bal = e.anchor;
        seen = true;
        if (past) { lastAnchor = e; base = bal; }
      } else {
        bal += e.delta!;
        h = { ...e, delta: e.delta!, balance: bal };
      }
      history.push(h);
      if (past) current = bal; else upcoming.push(h);
      if (past || e.at <= soonEnd) soon = bal;
      // 가장 낮은 잔액: 지난 일이 나오면 지금 잔액부터 다시 (그 앞의 예정은 그날 마감 잔액에 이미 들어 있다)
      if (past) [low, lowAt] = [bal, null];
      else if (e.at <= soonEnd && bal < low - 1e-9) [low, lowAt] = [bal, e.at];
    }
    accounts.set(a.id, {
      account: a,
      current,
      recorded: current - base,
      soon,
      low,
      lowAt,
      projected: bal,
      upcoming,
      history,
      anchored: lastAnchor != null,
      lastAnchor,
    });
  }
  return { now, today, horizon, accounts, cards, issues };
}

export type DiffLine =
  | { type: 'card'; card: Card; stmt: Statement; before: number; after: number }
  | { type: 'account'; account: Account; before: AccountState; after: AccountState; dCur: number; dProj: number };

/** 두 장부의 차이 → 미리보기 줄 목록 (입력 중인 거래가 어디에 어떻게 반영되는지) */
export function diffLedgers(before: Ledger, after: Ledger): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const [id, cs] of after.cards) {
    const prev = before.cards.get(id);
    for (const s of cs.statements) {
      const p = prev?.statements.find((x) => x.key === s.key);
      const was = p ? p.amount : 0;
      if (Math.abs(s.amount - was) > 0.001) lines.push({ type: 'card', card: cs.card, stmt: s, before: was, after: s.amount });
    }
  }
  for (const [id, as] of after.accounts) {
    const bs = before.accounts.get(id);
    if (!bs) continue;
    const dCur = as.current - bs.current, dProj = as.projected - bs.projected;
    if (Math.abs(dCur) > 0.001 || Math.abs(dProj) > 0.001) {
      lines.push({ type: 'account', account: as.account, before: bs, after: as, dCur, dProj });
    }
  }
  return lines;
}
