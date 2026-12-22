// 편집기 입력값(문자열 위주) ↔ 거래 문서
//
// 저장은 불러온 문서(base)에서 시작해 입력 화면이 다루는 키만 다시 쓴다. 화면에 없는 키
// (내역 줄·결제의 추가 키, 수입의 가게·적립, 이체의 units 등)는 그대로 남는다.
import { num, nowStr, readDateText, isDataDate, clone, isObj, same } from '../../lib/util.ts';
import { parseAmount, type AmountResult } from '../../lib/expr.ts';
import {
  txType, payList, earnList, canonicalTx, txLines, lineEarnList, isLined, lineSummary, linePaid, discountList, discountField, txDiscounts, catInfo, normalizeTx,
  type Discount,
} from '../../lib/model.ts';
import { resolve, getAccount, getCard, earnFor, earnIsAuto, findEntity, refundEarn, isCreditCard, BILL_NOT_CREDIT, type DiffLine } from '../../lib/ledger.ts';
import { inferTx } from '../../lib/infer.ts';
import { validateTx } from '../../lib/validate.ts';
import { isShort } from '../assets/view.ts';
import type { Card, Config, Tx, TxLine } from '../../lib/types.ts';

export const MAIN_TYPES = ['expense', 'income', 'transfer', 'point'] as const;
export const INSTALLMENTS = [1, 2, 3, 4, 5, 6, 10, 12, 18, 24];
export const AMOUNT_LABEL: Record<string, string> = { expense: '금액', income: '금액', transfer: '보내는 금액', point: '포인트', balance: '현재 잔액', bill: '실제 청구액' };

/** 여러 내역을 적을 수 있는 유형 */
export const LINE_TYPES: readonly string[] = ['expense', 'income'];

/** 줄 하나에서 입력 화면이 모르는 키 (저장할 때 그대로 돌려 놓는다) */
type Rest = Record<string, unknown>;
/** 내역 줄: 금액은 할인 전 가격, discounts 는 이 줄의 할인들, earns 는 이 줄의 적립. cat 은 이 줄의 분류 (비우면 거래의 분류 d.cat) */
export interface LineRow { item: string; amount: string; cat?: string; discounts?: DiscountRow[]; earns?: EarnRow[]; rest?: Rest }
/** 할인 한 건: 이름(쿠폰·카드할인 등, 비워도 됨)과 금액 */
export interface DiscountRow { name: string; amount: string }
export interface PayRow { method: string; amount: string; rest?: Rest }
export interface EarnRow { point: string; amount: string }
/** 저장을 막는 문제. field: 고칠 칸 ('date', 'amount', 'to', 'lines.1.amount', 'pays.0.method' …). warn: 막지는 않는 주의 (JSON 탭) */
export interface FormErr { field: string; message: string; warn?: boolean }
export interface Draft {
  type: string;
  id: string;
  date: string;
  dateOnly: boolean;
  amount: string;
  pointMode: 'earn' | 'use';
  cat: string;
  store: string;
  item: string;
  /** 지출·수입의 내역 줄 (항상 1줄 이상). 금액 = 줄마다 금액 - 줄 할인의 합계에서 거래 전체 할인을 뺀 것. 다른 유형은 빈 배열 */
  lines: LineRow[];
  /** 거래(결제) 전체 할인 */
  discounts: DiscountRow[];
  memo: string;
  /** 결제 줄. 금액을 비워 둔 줄은 나머지 금액을 낸다 */
  pays: PayRow[];
  payTouched: boolean;
  inst: number;
  earns: EarnRow[];
  /** 적립을 직접 정했는지 (false 면 결제수단·가게 규칙으로 계속 다시 계산) */
  earnTouched: boolean;
  account: string;
  from: string;
  to: string;
  toAmount: string;
  card: string;
  tags: string;
  hidden: boolean;
  /** 불러온 문서. 저장할 때 여기서 시작한다 */
  base: Record<string, unknown>;
  /** 환불(refundOf)이면 원래 결제: 적립 자동 계산이 원래 적립을 환불 비율만큼 되돌린다 */
  original?: Pick<Tx, 'amount' | 'earn' | 'items'> | null;
}

/** 모든 유형의 입력 화면이 다루는 키 */
const COMMON_KEYS = ['id', 'date', 'type', 'memo', 'tags', 'hidden', 'enc'];
/** 유형마다 입력 화면이 다루는 키. 저장할 때 원래 문서에서 이 키만 지우고 입력값으로 다시 쓴다 */
const OWNED: Record<string, readonly string[]> = {
  expense: ['cat', 'amount', 'expr', 'store', 'item', 'items', 'discount', 'pay', 'installments', 'earn'],
  income: ['cat', 'amount', 'expr', 'to', 'item', 'items', 'discount'],
  transfer: ['amount', 'expr', 'from', 'to', 'toAmount'],
  point: ['account', 'amount', 'expr'],
  balance: ['account', 'balance', 'expr'],
  bill: ['card', 'amount', 'expr'],
};
const owned = (type: string) => OWNED[type] ?? ['amount', 'expr'];
/** 다른 이름으로 적힌 키 → 화면 칸의 키 (장부가 읽는 순서대로). 원래 키가 비어 있을 때만 옮긴다 */
const ALIASES: Record<string, Array<[string, string]>> = {
  income: [['account', 'to']],
  point: [['point', 'account'], ['to', 'account']],
  balance: [['amount', 'balance']],
};
const PAY_KEYS = ['method', 'm', 'by', 'amount', 'amt'];

const str = (v: unknown) => (v == null ? '' : String(v));
const filled = (v: unknown) => v != null && v !== '';
/** keys 를 뺀 나머지 (없으면 undefined) */
function restOf(o: Rest, keys: readonly string[]): Rest | undefined {
  const rest = Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
  return Object.keys(rest).length ? rest : undefined;
}
const withRest = <T extends object>(row: T, rest: Rest | undefined): T & { rest?: Rest } => (rest ? { ...row, rest } : row);
const amountOf = (s: string) => { const p = parseAmount(s); return p.error == null ? p.value : NaN; };

function unalias(t: Rest, type: string): Rest {
  const out = { ...t };
  for (const [from, to] of ALIASES[type] || []) {
    if (!filled(out[to]) && filled(out[from])) { out[to] = out[from]; delete out[from]; }
  }
  return out;
}

const discountRow = (x: Discount): DiscountRow => ({ name: x.name, amount: String(x.amount) });

/**
 * 내역 줄: 저장된 줄(차액 줄 포함)이 2개 이상이거나 할인·적립·거래 전체 할인이 있으면 그 줄들
 * (내역 줄 없이 전체 할인만 적힌 문서는 할인 전 가격 한 줄), 아니면 거래의 내역·금액(식) 한 줄
 */
function toLines(c: Tx): LineRow[] {
  if (!isLined(c)) return [{ item: str(c.item), amount: c.expr ? String(c.expr) : str(c.amount) }];
  return txLines(c).map(({ item, amount, expr, discount, earn, cat, ...rest }) => {
    const row: LineRow = { item: str(item), amount: expr ? String(expr) : String(amount) };
    if (cat) row.cat = String(cat);
    const discounts = discountList(discount);
    if (discounts.length) row.discounts = discounts.map(discountRow);
    const earns = lineEarnList({ earn });
    if (earns.length) row.earns = earns.map((e) => ({ point: e.point, amount: String(e.amount) }));
    return withRest(row, restOf(rest, []));
  });
}

/**
 * pay 필드 → 결제 줄. 금액을 비워 둔 줄(나머지)은 비워 둔 채로, 줄마다 모르는 키(units, 승인번호 등)는 rest 로.
 * 모든 줄에 금액이 있고 합계가 총액과 같으면 마지막 줄을 나머지로 열어 둔다 (총액을 고쳐도 맞춰지게)
 */
function payRows(pay: unknown, total: number): PayRow[] {
  if (typeof pay === 'string') return pay ? [{ method: pay, amount: '' }] : [];
  const raw: Rest[] = Array.isArray(pay) ? pay.map((e) => (typeof e === 'string' ? { method: e } : e)).filter(isObj)
    : isObj(pay) ? Object.entries(pay).map(([method, v]) => (isObj(v) ? { ...v, method } : { method, amount: v })) : [];
  const rows: PayRow[] = raw.map((e) => withRest({ method: str(e.method ?? e.m ?? e.by), amount: str(e.amount ?? e.amt).trim() }, restOf(e, PAY_KEYS)))
    .filter((r) => r.method);
  const open = rows.filter((r) => !r.amount);
  const fixed = rows.reduce((s, r) => s + (r.amount ? amountOf(r.amount) : 0), 0);
  if (open.length > 1) { // 나머지 줄은 하나만: 마지막 것만 비우고 앞의 것은 나눈 금액으로
    const share = String(Math.round((total - fixed) / open.length));
    open.slice(0, -1).forEach((r) => { r.amount = share; });
  } else if (!open.length && rows.length && Math.abs(fixed - total) < 0.5) {
    rows[rows.length - 1] = { ...rows[rows.length - 1], amount: '' };
  }
  return rows;
}

/** 거래 문서 → 입력값 (참조 이름·적립 자동 여부는 그대로. 편집기는 initDraft 로 시작한다) */
export function toDraft(raw: Partial<Tx>): Draft {
  const type = txType(raw);
  const t = clone(unalias(raw, type)) as Partial<Tx>;
  const c = canonicalTx(t);
  const amt = type === 'balance' ? t.balance : t.amount;
  const amount = t.expr ? String(t.expr) : filled(amt) ? String(type === 'point' ? Math.abs(Number(amt)) : amt) : '';
  const hasLines = LINE_TYPES.includes(type);
  const pays = payRows(t.pay, Number(c.amount) || 0);
  return {
    type,
    id: str(t.id),
    date: t.date || nowStr(),
    dateOnly: !!t.date && t.date.length === 10,
    amount,
    pointMode: type === 'point' && Number(t.amount) < 0 ? 'use' : 'earn',
    cat: str(t.cat),
    store: str(t.store),
    item: hasLines ? '' : str(t.item),
    lines: hasLines ? toLines(c) : [],
    discounts: hasLines ? txDiscounts(c).map(discountRow) : [],
    memo: str(t.memo),
    pays: pays.length ? pays : [{ method: '', amount: '' }],
    payTouched: pays.length > 0,
    inst: Number(t.installments) || 1,
    earns: earnList(t).map((e) => ({ point: e.point, amount: String(e.amount) })),
    earnTouched: t.earn != null,
    account: str(t.account),
    from: str(t.from),
    to: str(t.to),
    toAmount: t.toAmount != null ? String(t.toAmount) : '',
    card: str(t.card),
    tags: Array.isArray(t.tags) ? t.tags.join(' ') : str(t.tags),
    hidden: !!t.hidden,
    base: t,
  };
}

const earnMap = (list: Array<{ point: string; amount: number }>) => {
  const m: Record<string, number> = {};
  for (const e of list) m[e.point] = (m[e.point] || 0) + e.amount;
  return m;
};

/** 계좌·카드·포인트의 이름·별칭 → id (모르는 이름은 그대로) */
const refId = (cfg: Config, ref: string) => (ref && findEntity(cfg, ref)?.v.id) || ref;

/** 환불의 적립 되돌리기: 원래 적립 × 환불 비율 (음수, 버림). 포인트는 id 로 */
const refundEarnOf = (cfg: Config, orig: Pick<Tx, 'amount' | 'earn' | 'items'>, total: number) =>
  refundEarn(orig, total).map((e) => ({ point: refId(cfg, e.point), amount: e.amount }));

export interface InitOpts {
  /** 새 기록·복제·환불 (저장된 적립이 없으면 규칙대로 계산) */
  isNew?: boolean;
  /** 새 지출의 결제수단이 비어 있을 때 넣을 것 */
  lastPay?: string;
  /** id → 문서. 환불(refundOf)의 원래 결제를 찾는다 */
  find?: (id: string) => Tx | null;
}

/**
 * 편집기의 시작 상태 (수정·새 기록·복제·JSON → 입력 모두).
 * 이름·별칭·'대분류/소분류'로 적힌 참조를 id(분류는 소분류 이름)로 바꾸고, 적립을 자동 계산할지 정한다:
 * 저장된 적립이 규칙대로이거나, 새 기록인데 적립이 없을 때만 자동. 적립 없는 예전 기록은 그대로 둔다.
 * 환불(refundOf)은 원래 결제를 찾으면 적립 규칙이 '원래 적립을 비율만큼 되돌리기'다
 */
export function initDraft(cfg: Config, t: Partial<Tx>, { isNew = false, lastPay = '', find }: InitOpts = {}): Draft {
  const d = toDraft(t);
  const id = (ref: string) => refId(cfg, ref);
  d.cat = catInfo(cfg, d.cat).sub;
  d.pays = d.pays.map((p) => ({ ...p, method: id(p.method) }));
  if (isNew && d.type === 'expense' && !d.pays[0].method && lastPay) d.pays[0] = { ...d.pays[0], method: id(lastPay) };
  d.earns = d.earns.map((e) => ({ ...e, point: id(e.point) }));
  d.lines = d.lines.map((l) => (l.earns ? { ...l, earns: l.earns.map((e) => ({ ...e, point: id(e.point) })) } : l))
    .map((l) => (l.cat ? { ...l, cat: catInfo(cfg, l.cat).sub } : l));
  Object.assign(d, { to: id(d.to), from: id(d.from), account: id(d.account), card: id(d.card) });
  const orig = typeof t.refundOf === 'string' && t.refundOf ? find?.(t.refundOf) : null;
  if (orig) d.original = { amount: orig.amount, earn: orig.earn, items: orig.items };
  const saved = fromDraft(cfg, d).tx;
  const auto = orig
    ? same(earnMap(earnList(saved)), earnMap(refundEarnOf(cfg, orig, Number(saved.amount) || 0)))
    : earnIsAuto(cfg, saved);
  d.earnTouched = !((isNew && t.earn == null) || auto);
  return withAutoEarn(cfg, d);
}

export const usesLines = (d: Pick<Draft, 'type'>) => LINE_TYPES.includes(d.type);

/** 할인 줄 → [{name, amount}]. 이름도 금액도 없는 줄은 건너뛰고 0원은 뺀다. 오류는 '{field}.{j}.amount' 칸에 */
function parseDiscounts(rows: readonly DiscountRow[] | undefined, field: string, where: string, errors: FormErr[]): Discount[] {
  const out: Discount[] = [];
  (rows ?? []).forEach((r, j) => {
    const name = r.name.trim(), raw = String(r.amount).trim();
    if (!name && !raw) return;
    const p = raw ? parseAmount(raw) : { error: '금액을 입력하세요' };
    if (p.error != null) errors.push({ field: `${field}.${j}.amount`, message: `${where}할인${name ? ` ${name}` : ''}: ${p.error}` });
    else if (p.value) out.push({ name, amount: p.value });
  });
  return out;
}
const filledDiscount = (r: DiscountRow) => !!(r.name.trim() || String(r.amount).trim());

/**
 * 내역 줄·거래 전체 할인 → 저장할 줄·할인·합계·오류. 아무것도 적지 않은 줄은 건너뛴다. 줄 금액의 식은 줄의 expr 로 남긴다.
 * cat: 분류를 비운 줄의 분류 (거래의 분류). 줄마다 분류를 적어 두고, 거래의 분류와 같은 것은 저장할 때(canonicalTx) 뺀다.
 * 줄 금액은 할인 전 가격이고 합계는 줄마다 금액 - 줄 할인의 합에서 거래 전체 할인을 뺀 것.
 * 줄의 적립은 포인트를 고른 것만 (같은 포인트는 더한다)
 */
export function parseLines(rows: LineRow[], txRows: readonly DiscountRow[] = [], cat = '') {
  const lines: TxLine[] = [];
  const errors: FormErr[] = [];
  const bad = new Set<number>();
  rows.forEach((r, i) => {
    const item = r.item.trim(), raw = String(r.amount).trim();
    const earns = (r.earns ?? []).filter((e) => e.point || String(e.amount).trim());
    if (!item && !raw && !(r.discounts ?? []).some(filledDiscount) && !earns.length) return;
    const where = rows.length > 1 ? `내역 ${i + 1}${item ? ` (${item})` : ''}: ` : '';
    const p = raw ? parseAmount(raw) : { error: '금액을 입력하세요' };
    if (p.error != null) {
      errors.push({ field: `lines.${i}.amount`, message: (where || (p.error === '금액을 입력하세요' ? '' : '금액: ')) + p.error });
      if (raw) bad.add(i); // 아직 금액을 안 적은 줄은 빨갛게 하지 않는다 (저장하려 하면 표시)
      return;
    }
    const line: TxLine = item ? { item, amount: p.value } : { amount: p.value };
    const c = (r.cat ?? '').trim() || cat;
    if (c) line.cat = c;
    if (p.expr) line.expr = p.expr;
    const discount = discountField(parseDiscounts(r.discounts, `lines.${i}.discounts`, where, errors));
    if (discount != null) line.discount = discount;
    const earn: Record<string, number> = {};
    earns.forEach((e, j) => {
      const rawEarn = String(e.amount).trim();
      if (!e.point) { errors.push({ field: `lines.${i}.earns.${j}.point`, message: `${where}적립 포인트를 선택하세요` }); return; }
      if (!rawEarn) return;
      const a = parseAmount(rawEarn, { round: false });
      if (a.error != null) errors.push({ field: `lines.${i}.earns.${j}.amount`, message: `${where}적립: ${a.error}` });
      else if (a.value) earn[e.point] = (earn[e.point] || 0) + a.value;
    });
    if (Object.keys(earn).length) line.earn = earn;
    lines.push(r.rest ? { ...line, ...r.rest } : line);
  });
  const discounts = parseDiscounts(txRows, 'discounts', '전체 ', errors);
  if (!lines.length && !errors.length) errors.push({ field: 'lines.0.amount', message: '금액을 입력하세요' });
  const total = lines.reduce((s, l) => s + linePaid(l), 0) - discounts.reduce((s, x) => s + x.amount, 0);
  return { lines, discounts, errors, bad, total };
}

/** 지금 입력값의 총액 (계산할 수 없으면 null) */
export function draftTotal(d: Draft): number | null {
  if (usesLines(d)) {
    const r = parseLines(d.lines, d.discounts);
    return r.lines.length ? r.total : null;
  }
  const p = String(d.amount).trim() ? parseAmount(d.amount) : null;
  return p && p.error == null ? p.value : null;
}

/** 금액을 비워 둔 결제 줄이 낼 나머지 (총액이나 다른 줄 금액을 아직 읽을 수 없으면 null) */
export function payRemainder(d: Draft): number | null {
  const total = draftTotal(d);
  const fixed = d.pays.reduce((s, p) => s + (String(p.amount).trim() ? amountOf(String(p.amount)) : 0), 0);
  return total == null || Number.isNaN(fixed) ? null : total - fixed;
}

/** 내역 줄 → 금액·내역 한 칸 (내역 줄을 쓰지 않는 유형으로 바꿀 때). 할인 없는 한 줄이면 적은 그대로, 아니면 낸 금액의 합계 */
export function flattenLines(d: Draft): Partial<Draft> {
  const filledRows = d.lines.filter((r) => r.item.trim() || String(r.amount).trim());
  const discounted = d.discounts.some(filledDiscount) || d.lines.some((r) => (r.discounts ?? []).some(filledDiscount));
  if (filledRows.length <= 1 && !discounted) return { lines: [], discounts: [], amount: filledRows[0]?.amount ?? '', item: filledRows[0]?.item ?? '' };
  const { lines, total } = parseLines(d.lines, d.discounts);
  return { lines: [], discounts: [], amount: lines.length ? String(total) : '', item: lineSummary(lines) };
}

/** 유형 바꾸기: 지출·수입 ↔ 다른 유형 사이에서 금액·내역을 옮긴다 */
export function switchType(d: Draft, type: string): Partial<Draft> {
  const patch: Partial<Draft> = { type, cat: '' };
  const was = usesLines(d), now = LINE_TYPES.includes(type);
  if (was && !now) Object.assign(patch, flattenLines(d));
  if (!was && now) patch.lines = [{ item: d.item, amount: d.amount }];
  return patch;
}

type AddErr = (field: string, message: string) => void;

/** 결제 줄 → pay. 금액을 비워 둔 줄은 금액 없이(나머지) 저장. 결과가 원래 값과 같으면 원래 형식 그대로 */
function payField(d: Draft, total: number | null, err: AddErr): Tx['pay'] {
  const tag = (i: number) => (d.pays.length > 1 ? `결제 ${i + 1}: ` : '결제: ');
  const rows: Array<PayRow & { i: number; v: AmountResult | null }> = [];
  let orphan = false; // 금액만 적고 결제수단을 안 고른 줄: 그 줄부터 고치게 합계는 따지지 않는다
  d.pays.forEach((p, i) => {
    const raw = String(p.amount).trim();
    if (!p.method) {
      if (raw) { orphan = true; err(`pays.${i}.method`, `${tag(i)}결제수단을 선택하세요`); }
      return;
    }
    const v = raw ? parseAmount(raw) : null;
    if (v?.error != null) err(`pays.${i}.amount`, tag(i) + v.error);
    rows.push({ ...p, i, v });
  });
  if (!rows.length) return undefined;
  const open = rows.filter((r) => !r.v);
  const fixed = rows.reduce((s, r) => s + (r.v?.error == null ? r.v?.value ?? 0 : 0), 0);
  if (orphan) total = null;
  if (open.length > 1) err(`pays.${open[1].i}.amount`, '금액을 비워둘 수 있는 결제수단은 하나뿐입니다 (나머지 금액)');
  else if (total != null && !open.length && Math.abs(fixed - total) > 0.5) err(`pays.${rows[rows.length - 1].i}.amount`, `결제 금액 합계 ${num(fixed)}원이 총액 ${num(total)}원과 다릅니다`);
  else if (total != null && open.length && total >= 0 && fixed - total > 0.5) err(`pays.${open[0].i}.amount`, `결제 금액 합계 ${num(fixed)}원이 총액 ${num(total)}원보다 큽니다`);
  // 환불(음수 총액): 나머지도 돌려받는 쪽이어야 한다. 부분 환불에 포인트를 다 돌려받으면 나머지 카드에 청구된다 (validate.ts checkSplit 과 같은 규칙)
  else if (total != null && open.length && total < 0 && fixed < total - 0.5) err(`pays.${open[0].i}.amount`, `돌려받는 금액 합계 ${num(-fixed)}원이 환불 금액 ${num(-total)}원보다 커요`);
  // 정해 둔 몫도 총액과 같은 부호: 결제를 환불(음수)로 고쳤는데 포인트 3,000 이 남으면 포인트는 그대로 쓰이고 카드가 그만큼 더 돌려받는다
  else if (total) {
    for (const r of rows) {
      const v = r.v?.error == null ? r.v?.value : 0;
      if (v && Math.sign(v) !== Math.sign(total)) err(`pays.${r.i}.amount`, `${tag(r.i)}총액이 ${total < 0 ? '음수(환불)면 이 금액도 음수로' : '양수면 이 금액도 양수로'} 적어요 (지금 ${num(v)}원)`);
    }
  }
  const pay: Tx['pay'] = rows.length === 1 && !rows[0].v && !rows[0].rest ? rows[0].method
    : rows.map((r) => ({ method: r.method, ...(r.v ? { amount: r.v.error == null ? r.v.value : 0 } : {}), ...r.rest }));
  const was = d.base.pay as Tx['pay'];
  return was != null && same(payList({ pay, amount: total ?? 0 }), payList({ pay: was, amount: total ?? 0 })) ? was : pay;
}

/** 적립 줄 → earn 맵 (포인트를 안 고른 빈 줄은 건너뛴다). 원래 값과 같으면 원래 형식 그대로 */
function earnField(d: Draft, err: AddErr): Tx['earn'] {
  const tag = (i: number) => (d.earns.length > 1 ? `적립 ${i + 1}: ` : '적립: ');
  const earn: Record<string, number> = {};
  d.earns.forEach((e, i) => {
    const raw = String(e.amount).trim();
    if (!e.point) {
      if (raw) err(`earns.${i}.point`, `${tag(i)}포인트를 선택하세요`);
      return;
    }
    if (!raw) return;
    const a = parseAmount(raw, { round: false });
    if (a.error != null) err(`earns.${i}.amount`, tag(i) + a.error);
    else if (a.value) earn[e.point] = (earn[e.point] || 0) + a.value;
  });
  if (!Object.keys(earn).length) return undefined;
  const was = d.base.earn as Tx['earn'];
  return was != null && same(earnMap(earnList({ earn: was })), earn) ? was : earn;
}

/**
 * 할부를 저장할 결제인지: 신용카드가 있거나, 등록된 결제수단이 하나도 없을 때 (모르는 카드 이름·빈 결제수단).
 * 가져오기는 모르는 카드 이름을 할부와 함께 남기므로, 고쳐 저장해도 할부를 지우지 않는다. 등록된 다른 수단을 고르면 지운다
 */
export function instAllowed(cfg: Config, pays: readonly Pick<PayRow, 'method'>[]): boolean {
  const kinds = pays.filter((p) => p.method).map((p) => resolve(cfg, p.method).kind);
  return kinds.includes('credit') || kinds.every((k) => k === 'unknown');
}

/** 입력값 → 거래 문서 (+ 오류 목록). 불러온 문서에서 화면이 다루는 키만 바꾼다 */
export function fromDraft(cfg: Config, d: Draft): { tx: Tx; errors: FormErr[]; total: number; amountOk: boolean } {
  const errors: FormErr[] = [];
  const err: AddErr = (field, message) => { errors.push({ field, message }); };
  const tx = clone(d.base);
  for (const k of [...COMMON_KEYS, ...owned(txType(d.base)), ...owned(d.type)]) delete tx[k];
  if (d.id) tx.id = d.id;
  // 날짜 칸은 24시간제 글자: 파일 형식 그대로 또는 시트처럼 ('어제 21:30', '12-20 9:05')
  const rawDate = String(d.date).trim();
  let date = readDateText(rawDate) ?? rawDate;
  if (d.dateOnly && date.endsWith(' 00:00')) date = date.slice(0, 10);
  tx.date = date;
  if (!isDataDate(date)) err('date', '날짜를 확인하세요 (예: 2026-12-22 14:30, 어제 21:30)');
  if (d.type !== 'expense') tx.type = d.type;
  const pl = usesLines(d) ? parseLines(d.lines, d.discounts, d.cat) : null;
  // 거래의 분류: 첫 내역의 분류 (줄마다 분류를 고를 때 첫 줄을 바꿨으면 그것)
  const cat = pl?.lines[0]?.cat || d.cat;
  const pa: AmountResult = pl
    ? (pl.lines.length ? { value: pl.total, expr: null } : { error: '금액을 입력하세요' })
    : String(d.amount).trim() ? parseAmount(d.amount) : { error: '금액을 입력하세요' };
  if (pl) errors.push(...pl.errors);
  else if (pa.error != null) err('amount', pa.error === '금액을 입력하세요' ? pa.error : `금액: ${pa.error}`);
  const total = pa.error != null ? 0 : pa.value;
  const withExpr = () => { if (pa.expr) tx.expr = pa.expr; };
  const withItem = () => {
    if (pl) { tx.items = pl.lines; tx.item = lineSummary(pl.lines); tx.discount = discountField(pl.discounts); } else tx.item = d.item.trim();
  };
  switch (d.type) {
    case 'expense': {
      tx.cat = cat;
      tx.amount = total;
      withExpr();
      tx.store = d.store.trim();
      withItem();
      tx.pay = payField(d, pa.error == null ? total : null, err);
      if (d.inst > 1 && instAllowed(cfg, d.pays)) tx.installments = d.inst;
      tx.earn = earnField(d, err);
      break;
    }
    case 'income':
      tx.cat = cat;
      tx.amount = total;
      withExpr();
      tx.to = d.to;
      withItem();
      if (!d.to) err('to', '입금 계좌를 선택하세요');
      break;
    case 'transfer':
      tx.amount = total;
      withExpr();
      tx.from = d.from;
      tx.to = d.to;
      if (!d.from) err('from', '보내는 곳을 선택하세요');
      if (!d.to) err('to', '받는 곳을 선택하세요');
      if (d.from && d.from === d.to) err('to', '보내는 곳과 받는 곳이 같습니다');
      if (String(d.toAmount).trim()) {
        const a = parseAmount(d.toAmount);
        if (a.error != null) err('toAmount', `받는 금액: ${a.error}`);
        else tx.toAmount = a.value;
      }
      break;
    case 'point':
      tx.account = d.account;
      tx.amount = d.pointMode === 'use' ? -Math.abs(total) : Math.abs(total);
      withExpr();
      if (!d.account) err('account', '포인트를 선택하세요');
      break;
    case 'balance':
      tx.account = d.account;
      tx.balance = total;
      withExpr();
      if (!d.account) err('account', '계좌를 선택하세요');
      break;
    case 'bill': {
      tx.card = d.card;
      tx.amount = total;
      withExpr();
      // 체크카드·간편결제는 쓸 때 이미 빠져나가서 청구액을 적으면 계좌에서 한 번 더 빠진다
      const card = getCard(cfg, d.card);
      if (!d.card) err('card', '카드를 선택하세요');
      else if (card && !isCreditCard(card)) err('card', BILL_NOT_CREDIT);
      break;
    }
    default:
      tx.amount = total;
      withExpr();
  }
  tx.memo = d.memo.trim();
  const tags = d.tags.split(/[\s,]+/).map((s) => s.replace(/^#/, '')).filter(Boolean);
  if (tags.length) tx.tags = tags;
  if (d.hidden) tx.hidden = true;
  return { tx: canonicalTx(tx), errors, total, amountOk: pa.error == null };
}

/** 결제수단·가게 규칙에 따른 적립 제안 (환불이면 원래 적립을 비율만큼 되돌리기) */
export function suggestEarn(cfg: Config, d: Draft, total: number): EarnRow[] {
  if (d.original) return refundEarnOf(cfg, d.original, total).map((e) => ({ point: e.point, amount: String(e.amount) }));
  const rows = d.pays.filter((p) => p.method);
  const vals = rows.map((p) => (String(p.amount).trim() === '' ? null : parseAmount(p.amount).value || 0));
  const fixed = vals.reduce<number>((s, v) => s + (v ?? 0), 0);
  const open = vals.filter((v) => v === null).length || 1;
  const pays = rows.map((p, i) => ({ method: p.method, amount: vals[i] ?? (total - fixed) / open }));
  return earnFor(cfg, pays, d.store, total).map((e) => ({ point: e.point, amount: String(e.amount) }));
}

/** 적립을 직접 고치지 않았다면 다시 계산해 넣는다 */
export function withAutoEarn(cfg: Config, d: Draft): Draft {
  if (d.type !== 'expense' || d.earnTouched) return d;
  return { ...d, earns: suggestEarn(cfg, d, draftTotal(d) ?? 0) };
}

/** 적립 줄이 규칙대로 계산한 값과 다른지 ('자동 계산'으로 되돌릴 수 있는지) */
export function earnOffRule(cfg: Config, d: Draft) {
  const map = (rows: EarnRow[]) => Object.fromEntries(rows
    .map((e) => [e.point, parseAmount(String(e.amount).trim() || '0', { round: false }).value ?? 0] as const)
    .filter(([point, v]) => point && v));
  return !same(map(d.earns), map(suggestEarn(cfg, d, draftTotal(d) ?? 0)));
}

/** 금액 칸 아래 한 줄: 식이나 단위('120만')로 적은 금액은 읽은 값, 읽을 수 없으면 오류. 숫자만 적었거나 비었으면 null */
export function amountPreview(text: string, unit: string): { text: string; error: boolean } | null {
  if (!String(text).trim()) return null;
  const p = parseAmount(text);
  if (p.error != null) return { text: `⚠ ${p.error}`, error: true };
  return p.expr || /[십백천만억조]/.test(text) ? { text: `= ${num(p.value)}${unit}`, error: false } : null;
}

export function amountUnit(cfg: Config, d: Draft) {
  if (d.type === 'point') return getAccount(cfg, d.account)?.unit || 'P';
  if (d.type === 'balance') {
    const a = getAccount(cfg, d.account);
    return a?.kind === 'point' ? a.unit || 'P' : '원';
  }
  return '원';
}

/** 할부: 같은 카드의 청구서 여러 장을 한 줄로. first = 첫 청구서에 더해지는 금액, per = 그다음 달마다 */
export interface PlanLine { type: 'plan'; card: Card; due: string; count: number; first: number; per: number }

/** 결제 후 흐름에 보일 줄. 같은 카드의 청구서가 여러 장 바뀌고 둘째 달부터 금액이 같으면 한 줄로 묶는다 */
export function flowLines(lines: DiffLine[]): Array<DiffLine | PlanLine> {
  const byCard = new Map<string, Array<Extract<DiffLine, { type: 'card' }>>>();
  for (const l of lines) if (l.type === 'card') byCard.set(l.card.id, [...(byCard.get(l.card.id) || []), l]);
  const out: Array<DiffLine | PlanLine> = [];
  for (const l of lines) {
    const group = l.type === 'card' ? byCard.get(l.card.id)! : null;
    if (!group || group.length < 2) { out.push(l); continue; }
    if (group[0] !== l) continue;
    const deltas = group.map((g) => g.after - g.before);
    const per = deltas[1];
    if (deltas.slice(2).some((x) => Math.abs(x - per) > 0.5)) out.push(...group);
    else out.push({ type: 'plan', card: group[0].card, due: group[0].stmt.due, count: group.length, first: deltas[0], per });
  }
  return out;
}

/**
 * 결제 후 흐름의 계좌 줄에 '잔액 부족 예상'을 붙일지: 잔액을 아는 계좌가 한 달 안(할부 끝까지가 아니라)에 한 번이라도 0 아래로 내려갈 때.
 * 결제일에 모자라면 며칠 뒤 입금으로 채워져도 그날 출금은 실패한다 (자산 화면과 같은 isShort). 설명은 shortLabel(l.after)
 */
export const shortAfter = (l: Extract<DiffLine, { type: 'account' }>) => l.account.kind !== 'point' && isShort(l.after);

/**
 * 새 지출에서 가게를 적은 뒤: 그 가게(별칭·지점명·대소문자 차이 포함)의 지난 기록에서 가장 많이 쓴 분류·결제수단으로
 * 비어 있는 분류와 아직 직접 고르지 않은 결제수단을 채운다. 가게 이름은 적은 그대로 둔다
 */
export function storeFill(cfg: Config, history: readonly Tx[], d: Draft): Partial<Draft> {
  const store = d.store.trim();
  if (d.type !== 'expense' || !store) return {};
  const total = draftTotal(d);
  const inf = inferTx(cfg, history, { store, type: 'expense', ...(total != null ? { amount: total } : {}) });
  const patch: Partial<Draft> = {};
  if (!d.cat && inf.cat) patch.cat = catInfo(cfg, inf.cat).sub;
  const method = inf.pay ? refId(cfg, inf.pay) : '';
  if (!d.payTouched && method && d.pays[0]?.method !== method) patch.pays = [{ method, amount: '' }];
  return patch;
}

/** 복제할 문서: id·환불 원거래(refundOf)·암호문은 빼고, 날짜는 지금 */
export function copyOf(t: Partial<Tx>, now: string): Partial<Tx> {
  const { id: _id, refundOf: _refundOf, enc: _enc, ...rest } = t;
  return { ...rest, date: now };
}

/**
 * 환불 기록의 시작 문서: 원래 결제의 분류·가게·내역·결제수단·태그·감춤, 금액은 음수, refundOf = 원래 id.
 * 나눠 낸 결제는 정해 둔 금액도 음수로 하고, 마지막 결제수단이 나머지를 돌려받는다
 */
export function refundDraft(orig: Tx, now: string): Partial<Tx> {
  const list = payList(orig);
  const pay = list.length > 1 ? list.map((p, i) => (i < list.length - 1 ? { method: p.method, amount: -p.amount } : { method: p.method })) : list[0]?.method;
  const out: Partial<Tx> = {
    date: now, cat: orig.cat, amount: -Math.abs(Number(orig.amount) || 0) || 0, store: orig.store, item: orig.item, pay,
    tags: orig.tags, refundOf: orig.id, hidden: orig.hidden === true || undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v != null && v !== '')) as Partial<Tx>;
}

export interface JsonCheck {
  /** 저장할 문서 (암호문은 뺀다. 저장소가 다시 정한다). 읽을 수 없으면 null */
  tx: Tx | null;
  /** 저장을 막는 문제 */
  errors: FormErr[];
  /** 저장은 되지만 확인할 점 (warn: true) */
  warnings: FormErr[];
}

/** JSON.parse 오류 문구 → 줄 번호 (브라우저마다 문구가 달라 'line N' 또는 'position N' 을 찾는다) */
function jsonErrLine(text: string, message: string): number | null {
  const line = /line (\d+)/i.exec(message);
  if (line) return +line[1];
  const pos = /position (\d+)/i.exec(message);
  return pos ? text.slice(0, +pos[1]).split('\n').length : null;
}

/**
 * JSON 탭이 보여 주는 모양 안쪽의 숫자 문자열(나눠 낸 결제 금액·할부 개월·적립)도 숫자로 (normalizeTx 는 맨 위 금액만 바꾼다).
 * 읽을 수 없는 적립은 그대로 두면 validateTx 가 '적립 금액을 읽을 수 없습니다' 오류로 막는다
 */
function innerNumbers(doc: Partial<Tx>) {
  const amount = (v: unknown, round = true) => {
    if (typeof v !== 'string' || !v.trim()) return v;
    const p = parseAmount(v, { round });
    return p.error == null ? p.value : v;
  };
  if (Array.isArray(doc.pay)) doc.pay = doc.pay.map((p) => (isObj(p) && 'amount' in p ? { ...p, amount: amount(p.amount) as number } : p));
  const inst: unknown = doc.installments;
  if (typeof inst === 'string' && inst.trim() && Number.isInteger(Number(inst))) doc.installments = Number(inst);
  const earn = (v: unknown) => (v == null || (typeof v === 'string' && !v.trim()) ? v : amount(v, false));
  const e: unknown = doc.earn;
  if (Array.isArray(e)) {
    doc.earn = e.map((x) => {
      if (!isObj(x)) return x;
      const out = { ...x };
      for (const k of ['amount', 'units']) if (k in out) out[k] = earn(out[k]);
      return out;
    }) as Tx['earn'];
  } else if (isObj(e)) doc.earn = Object.fromEntries(Object.entries(e).map(([k, v]) => [k, earn(v)])) as Tx['earn'];
}

/**
 * JSON 탭의 글 → 저장할 문서와 문제 목록 (파일을 읽을 때·검사 도구와 같은 규칙).
 * 날짜(한국 시간)·문자열 금액은 숫자로 정규화하고 validateTx 로 검사한다. 다른 내역이 쓰는 id 는 막는다.
 * 감춤(hidden)은 저장할 때 암호화되므로 따지지 않는다.
 * selfId: 수정 중인 문서의 id. ids: 모든 문서의 id (refundOf 가 가리키는 문서가 있는지도 본다)
 */
export function checkJson(cfg: Config, text: string, { selfId = '', ids = new Set<string>() }: { selfId?: string; ids?: ReadonlySet<string> } = {}): JsonCheck {
  const bad = (message: string): JsonCheck => ({ tx: null, errors: [{ field: 'json', message }], warnings: [] });
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    const line = jsonErrLine(text, (e as Error).message);
    return bad(`JSON 형식이 올바르지 않습니다${line ? ` (${line}번째 줄)` : ''}`);
  }
  if (!isObj(obj)) return bad('JSON 은 객체({ }) 하나여야 합니다');
  const { enc: _enc, ...raw } = obj;
  const doc = normalizeTx(raw) as Partial<Tx>;
  const id = doc.id == null || doc.id === '' ? '' : String(doc.id);
  if (id) doc.id = id; else delete doc.id;
  const errors: FormErr[] = [], warnings: FormErr[] = [];
  if (id && id !== selfId && ids.has(id)) errors.push({ field: 'json', message: `id: "${id}"는 다른 내역이 쓰는 id입니다` });
  innerNumbers(doc);
  const checkId = id || selfId; // id 가 없으면 저장할 때 붙인다 (수정 중이면 원래 id)
  for (const i of validateTx(cfg, { ...doc, id: checkId } as Tx, { ids })) {
    if (i.field === 'hidden' || (i.field === 'id' && !checkId)) continue;
    const message = !i.field || i.message.startsWith(i.field) ? i.message : `${i.field}: ${i.message}`;
    if (i.level === 'error') errors.push({ field: 'json', message });
    else warnings.push({ field: 'json', message, warn: true });
  }
  return { tx: canonicalTx(doc), errors, warnings };
}

export function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}
