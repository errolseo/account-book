// 시트(엑셀처럼 칸에 바로 입력하는 내역 표)의 순수 함수: 새 줄 → 거래, 칸 하나 고치기
import { nowStr, parseDateInput, newId, same, isObj } from './util.ts';
import { parseAmount } from './expr.ts';
import { txType, payList, earnList, catIndex, canonicalTx, lineList } from './model.ts';
import { findEntity, entityName, earnFor, earnIsAuto, refundEarn, resolve } from './ledger.ts';
import { splitDetail, undatedLatest, type SheetCol } from './paste.ts';
import { inferTx, lastPay } from './infer.ts';
import type { Config, Tx } from './types.ts';

export type SheetDraft = Record<SheetCol, string>;
export const EMPTY_DRAFT: SheetDraft = { date: '', amount: '', cat: '', store: '', item: '', pay: '', memo: '' };
export const SHEET_HEAD: Record<SheetCol, string> = { date: '날짜', amount: '금액', cat: '분류', store: '가게', item: '내역', pay: '결제', memo: '메모' };

const cleanAmount = (s: unknown) => String(s ?? '').replace(/[₩\s]/g, '').replace(/원$/, '');
/** 금액 칸 → { value, expr } 또는 { error }. 120만·1만 2천 같은 단위도 읽는다. 글자가 섞이면 식 오류 대신 알아보기 쉬운 말로 */
export function readAmountCell(s: unknown) {
  const v = cleanAmount(s);
  if (!v) return { error: '금액을 입력하세요' } as const;
  if (/[^\d.,+\-*/×x÷()%=십백천만억조]/.test(v)) return { error: '금액은 숫자나 =1900-1800 같은 식으로 적어 주세요' } as const;
  const p = parseAmount(v);
  // 오류는 적은 그대로(띄어쓰기 포함) 인용한다 ('1억 5000'은 …). 값과 식(expr)은 정리한 글자로 읽은 그대로
  if (p.error != null) return { error: `금액: ${parseAmount(String(s ?? '').replace(/₩/g, '')).error ?? p.error}` } as const;
  return p;
}
const earnMap = (list: Array<{ point: string; amount: number }>) => Object.fromEntries(list.map((e) => [e.point, e.amount]));
const autoEarn = (cfg: Config, t: Tx) => earnMap(earnFor(cfg, payList(t), t.store, Number(t.amount) || 0));
/** 적립 목록 → { 포인트 id: 합 } (이름으로 적은 포인트도 id 로, 0 은 뺀다): 규칙대로인지 비교할 때 */
function earnById(cfg: Config, list: Array<{ point: string; amount: number }>) {
  const m: Record<string, number> = {};
  for (const e of list) {
    const id = findEntity(cfg, e.point)?.v.id ?? e.point;
    m[id] = (m[id] || 0) + e.amount;
  }
  for (const k of Object.keys(m)) if (!m[k]) delete m[k];
  return m;
}

/** 시트에서 고칠 수 없는 나눠 낸 결제의 금액 (나머지·카드 몫이 0원 이하가 되거나 포인트로만 냈을 때) */
export const SPLIT_REFUSE = '나눠 낸 결제는 자세히 편집에서 고쳐요';

/**
 * 나눠 낸 결제의 총액을 바꿀 때의 결제 항목 (원래 모양 그대로). 못 바꾸면 null.
 * 나머지(금액을 비운 항목)가 있으면 그대로 두고 나머지가 차액을 받는다. 없으면 포인트가 아닌 마지막 몫(카드·계좌)에 차액을 더한다.
 * 나머지·그 몫은 새 총액과 같은 부호여야 한다: 결제면 0원보다 크고, 환불(음수)이면 0원보다 작다.
 * 그대로 남는 몫도 0원이 아니면 같은 부호여야 한다 (결제를 환불로 바꾸면 포인트 몫이 양수로 남지 않게, money-4)
 */
function movePay(cfg: Config, pay: unknown, oldTotal: number, total: number): unknown {
  const raw: Array<{ at: number | string; method: unknown; amount: unknown }> = Array.isArray(pay)
    ? pay.flatMap((e, i) => (typeof e === 'string' ? [{ at: i, method: e, amount: null }] : isObj(e) ? [{ at: i, method: e.method ?? e.m ?? e.by, amount: e.amount ?? e.amt }] : []))
    : isObj(pay) ? Object.entries(pay).map(([k, v]) => ({ at: k, method: k, amount: isObj(v) ? v.amount : v })) : [];
  const list = raw.filter((e) => e.method != null && e.method !== '');
  const blank = (x: unknown) => x == null || x === '';
  const num = (x: unknown) => {
    if (typeof x === 'number') return x;
    const p = typeof x === 'string' ? parseAmount(x) : null;
    return p && p.error == null ? p.value : NaN;
  };
  const ok = (x: number) => (total > 0 ? x > 0 : total < 0 ? x < 0 : false);
  const fixedList = list.filter((e) => !blank(e.amount));
  const fixed = fixedList.map((e) => num(e.amount));
  if (!fixed.every(Number.isFinite)) return null;
  const open = list.length - fixed.length;
  // 나머지가 없으면 차액을 받는 몫 (그 몫은 아래에서 새 금액으로 본다)
  const target = open ? null : list.findLast((e) => resolve(cfg, e.method).kind !== 'point');
  if (fixedList.some((e, i) => e !== target && fixed[i] !== 0 && !ok(fixed[i]))) return null;
  if (open) return ok((total - fixed.reduce((s, x) => s + x, 0)) / open) ? pay : null;
  if (!target || !Number.isFinite(oldTotal)) return null;
  const amount = num(target.amount) + (total - oldTotal);
  if (!ok(amount)) return null;
  if (Array.isArray(pay)) {
    return pay.map((e, i) => {
      if (i !== target.at || !isObj(e)) return e;
      const { amt: _amt, ...rest } = e;
      return { ...rest, amount };
    });
  }
  return Object.fromEntries(Object.entries(pay as Record<string, unknown>).map(([k, v]) => [k, k !== target.at ? v : isObj(v) ? { ...v, amount } : amount]));
}

/** 칸 단위 편집이 되는 거래인지: 지출(결제수단 하나)·수입. 나눠 낸 결제는 결제 칸만 읽기 전용 */
export function rowKind(t: Tx): 'expense' | 'income' | 'split' | 'other' {
  const type = txType(t);
  if (type === 'income') return 'income';
  if (type !== 'expense') return 'other';
  return t.pay == null || typeof t.pay === 'string' ? 'expense' : 'split';
}

export function payText(cfg: Config, t: Tx) {
  if (txType(t) === 'income') return t.to != null ? entityName(cfg, t.to) : '';
  if (t.pay == null) return '';
  if (typeof t.pay === 'string') return entityName(cfg, t.pay);
  return payList(t).map((p) => entityName(cfg, p.method)).join(' + ');
}
/** 금액 칸의 원래 값: 식이면 식 원문 */
export const rawAmount = (t: Tx) => (t.expr ? `=${t.expr}` : String(t.amount ?? ''));

export type DraftResult = { tx: Tx; error?: undefined } | { error: string; col: SheetCol; tx?: undefined };

/** 새 줄 → 거래 문서. 문제가 있으면 { error, col } */
export function draftToTx(cfg: Config, d: SheetDraft, { month, now = nowStr() }: { month: string; now?: string }): DraftResult {
  const amt = readAmountCell(d.amount);
  if (amt.error != null) return { error: amt.error, col: 'amount' };
  // 연도 없이 적은 '12-30'은 오늘 기준 (보고 있는 달이 아니라), 일만 적은 '17'은 보고 있는 달의 그날
  let date = String(d.date).trim() ? parseDateInput(d.date, { now, year: month.slice(0, 4), month, latest: undatedLatest(now) }) : now;
  if (!date) return { error: '날짜를 읽을 수 없어요 (예: 12-17 12:30, 17, 어제)', col: 'date' };
  if (date.length === 10 && date === now.slice(0, 10)) date = now; // 오늘이면 지금 시각
  let store = String(d.store).trim(), item = String(d.item).trim();
  if (!store && /^\s*\[/.test(item)) ({ store, item } = splitDetail(item));
  const cat = String(d.cat).trim();
  const payRaw = String(d.pay).trim();
  const ent = payRaw ? findEntity(cfg, payRaw) : null;
  const ref = ent ? ent.v.id : payRaw;
  const t: Record<string, unknown> = { id: newId(), date, cat, amount: amt.value, expr: amt.expr || undefined, store, item, memo: String(d.memo).trim() };
  if (catIndex(cfg).get(cat)?.kind === 'income') {
    t.type = 'income';
    if (ref) t.to = ref;
  } else {
    if (ref) t.pay = ref;
    const earn = earnFor(cfg, ref ? [{ method: ref, amount: amt.value }] : [], store, amt.value);
    if (earn.length) t.earn = earnMap(earn);
  }
  return { tx: canonicalTx(t) };
}

/**
 * 새 줄을 추가하기 직전에 부른다: 가게(비어 있으면 내역 칸의 '[가게] 내용')의 지난 기록으로 빈 분류를 채우고,
 * 표에 없는 결제수단은 늘 다시 정한다 — 그 가게에서 가장 많이 쓴 결제수단(수입이면 입금 계좌), 기록이 없으면 가장 최근 것.
 * pay 는 결제수단 id (draftToTx 가 그대로 받는다).
 */
export function fillDraft(cfg: Config, history: readonly Tx[], d: SheetDraft): SheetDraft {
  let store = String(d.store).trim(), item = String(d.item).trim();
  if (!store && /^\s*\[/.test(item)) ({ store, item } = splitDetail(item));
  const amt = readAmountCell(d.amount);
  const input = { store, item, amount: amt.error == null ? amt.value : undefined };
  const kind = (c: string) => (catIndex(cfg).get(c)?.kind === 'income' ? 'income' : 'expense');
  const cat0 = String(d.cat).trim();
  let inf = inferTx(cfg, history, { ...input, type: cat0 ? kind(cat0) : undefined });
  const cat = cat0 || inf.cat || '';
  const type = kind(cat);
  if (!cat0 && !inf.cat) inf = inferTx(cfg, history, { ...input, type }); // 분류를 못 정했으면 지출로 본다
  return { ...d, cat, pay: inf.pay || lastPay(cfg, history, type) };
}

export type CellResult = { tx: Tx; error?: undefined; unchanged?: undefined } | { error: string; tx?: undefined; unchanged?: undefined } | { unchanged: true; tx?: undefined; error?: undefined };

/**
 * 기존 줄의 날짜 칸에 연도·월 없이 적은 날짜를 읽는 기준: 그 줄의 연·월 (날·시각만 틀린 '2025-02-29'·'2026-12-05 25:00',
 * '2025/03/02'도). 연·월도 읽을 수 없으면('12/17'·'17'·'2026-13-01') 새 줄처럼 오늘 기준 (money-5)
 */
function rowDateBase(date: unknown, now: string): { year: string; month: string } | { latest: string } {
  const m = typeof date === 'string' ? /^\s*(\d{4})[-./](\d{1,2})(?!\d)/.exec(date) : null;
  if (m && +m[2] >= 1 && +m[2] <= 12) return { year: m[1], month: `${m[1]}-${m[2].padStart(2, '0')}` };
  return { latest: undatedLatest(now) };
}

/**
 * 기존 거래의 칸 하나를 고친다.
 * opts.orig: 환불(refundOf)의 원래 결제. 주면 금액을 고칠 때 규칙대로였던 적립 되돌리기(refundEarn)를 새 금액 비율로 다시 계산한다.
 * opts.now: 지금 시각 ('오늘'·'어제', 연·월을 읽을 수 없는 줄의 연도 없는 날짜)
 */
export function applyCell(cfg: Config, t: Tx, col: SheetCol, value: unknown, opts: { orig?: Tx; now?: string } = {}): CellResult {
  const v = String(value ?? '').trim();
  if ((col === 'amount' || col === 'item') && lineList(t).length >= 2) return { error: '여러 내역으로 나뉜 거래는 자세히 편집에서 고쳐요' };
  const next: Record<string, unknown> = { ...t };
  switch (col) {
    case 'date': {
      if (!v) return { error: '날짜는 비울 수 없어요' };
      const now = opts.now ?? nowStr();
      const base = rowDateBase(t.date, now);
      const d = parseDateInput(v, { now, ...base });
      if (!d) return { error: '날짜를 읽을 수 없어요 (예: 12-17 12:30, 17, 어제)' };
      // 날짜만 바꾸면 시각은 유지. 줄의 날짜를 통째로 읽을 수 없으면('2026-12-05 25:00') 그 시각은 남기지 않는다
      const old = parseDateInput(t.date, { now, ...base });
      next.date = d.length === 10 && old && old.length > 10 ? `${d} ${old.slice(11, 16)}` : d;
      break;
    }
    case 'amount': {
      if (!v) return { error: '금액은 비울 수 없어요' };
      const p = readAmountCell(v);
      if (p.error != null) return { error: p.error };
      if (rowKind(t) === 'split' && p.value !== Number(t.amount)) {
        const pay = movePay(cfg, t.pay, Number(t.amount), p.value);
        if (pay == null) return { error: SPLIT_REFUSE };
        next.pay = pay;
      }
      next.amount = p.value;
      next.expr = p.expr || undefined;
      // 환불: 적립 되돌리기가 원래 결제의 비율대로였으면 새 금액으로 다시
      if (t.refundOf != null && opts.orig && same(earnById(cfg, earnList(t)), earnById(cfg, refundEarn(opts.orig, Number(t.amount))))) {
        const e = earnById(cfg, refundEarn(opts.orig, p.value));
        next.earn = Object.keys(e).length ? e : undefined;
      }
      break;
    }
    case 'cat': {
      next.cat = v || undefined;
      const kind = v ? catIndex(cfg).get(v)?.kind : null;
      if (kind === 'income' && txType(t) === 'expense' && rowKind(t) === 'expense') {
        next.type = 'income';
        next.to = t.pay;
        delete next.pay; delete next.earn; delete next.installments;
      } else if (kind === 'expense' && txType(t) === 'income') {
        delete next.type;
        next.pay = t.to;
        delete next.to;
      }
      break;
    }
    case 'store': next.store = v || undefined; break;
    case 'item':
      if (!next.store && /^\s*\[/.test(v)) Object.assign(next, splitDetail(v));
      else next.item = v || undefined;
      break;
    case 'pay': {
      const ent = v ? findEntity(cfg, v) : null;
      const ref = ent ? ent.v.id : v || undefined;
      if (txType(t) === 'income') next.to = ref;
      else next.pay = ref;
      break;
    }
    case 'memo': next.memo = v || undefined; break;
    default: return { error: '알 수 없는 칸' };
  }
  // 적립이 규칙대로 계산된 값이었다면(편집 창과 같은 판단) 금액·결제수단·가게가 바뀔 때 함께 다시 계산한다
  if (txType(next) === 'expense' && ['amount', 'pay', 'store', 'cat'].includes(col) && earnIsAuto(cfg, t)) {
    const e = autoEarn(cfg, next as Tx);
    next.earn = Object.keys(e).length ? e : undefined;
  }
  const a = canonicalTx(next), b = canonicalTx(t);
  return same(a, b) ? { unchanged: true } : { tx: a };
}
