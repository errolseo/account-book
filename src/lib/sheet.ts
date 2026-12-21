// 시트(엑셀처럼 칸에 바로 입력하는 내역 표)의 순수 함수: 새 줄 → 거래, 칸 하나 고치기, 표 복사
import { nowStr, parseDateInput, newId, same } from './util.ts';
import { parseAmount } from './expr.ts';
import { txType, payList, catIndex, canonicalTx, typeLabel } from './model.ts';
import { findEntity, entityName, earnFor } from './ledger.ts';
import { splitDetail, type SheetCol } from './paste.ts';
import { txTitle } from './format.ts';
import type { Config, Tx } from './types.ts';

export type SheetDraft = Record<SheetCol, string>;
export const EMPTY_DRAFT: SheetDraft = { date: '', amount: '', cat: '', store: '', item: '', pay: '', memo: '' };
export const SHEET_HEAD: Record<SheetCol, string> = { date: '날짜', amount: '금액', cat: '분류', store: '가게', item: '내역', pay: '결제', memo: '메모' };

const cleanAmount = (s: unknown) => String(s ?? '').replace(/[₩\s]/g, '').replace(/원$/, '');
/** 금액 칸 → { value, expr } 또는 { error }. 글자가 섞이면 식 오류 대신 알아보기 쉬운 말로 */
export function readAmountCell(s: unknown) {
  const v = cleanAmount(s);
  if (!v) return { error: '금액을 입력하세요' } as const;
  if (/[^\d.,+\-*/×x÷()%=]/.test(v)) return { error: '금액은 숫자나 =1900-1800 같은 식으로 적어 주세요' } as const;
  const p = parseAmount(v);
  return p.error != null ? ({ error: `금액: ${p.error}` } as const) : p;
}
const earnMap = (list: Array<{ point: string; amount: number }>) => Object.fromEntries(list.map((e) => [e.point, e.amount]));
const autoEarn = (cfg: Config, t: Tx) => earnMap(earnFor(cfg, payList(t), t.store, Number(t.amount) || 0));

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
  let date = String(d.date).trim() ? parseDateInput(d.date, { now, year: month.slice(0, 4), month }) : now;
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

export type CellResult = { tx: Tx; error?: undefined; unchanged?: undefined } | { error: string; tx?: undefined; unchanged?: undefined } | { unchanged: true; tx?: undefined; error?: undefined };

/** 기존 거래의 칸 하나를 고친다 */
export function applyCell(cfg: Config, t: Tx, col: SheetCol, value: unknown): CellResult {
  const v = String(value ?? '').trim();
  const next: Record<string, unknown> = { ...t };
  switch (col) {
    case 'date': {
      if (!v) return { error: '날짜는 비울 수 없어요' };
      const d = parseDateInput(v, { year: (t.date || '').slice(0, 4) || undefined, month: (t.date || '').slice(0, 7) || undefined });
      if (!d) return { error: '날짜를 읽을 수 없어요 (예: 12-17 12:30, 17, 어제)' };
      next.date = d.length === 10 && (t.date || '').length > 10 ? `${d} ${t.date!.slice(11, 16)}` : d; // 날짜만 바꾸면 시각은 유지
      break;
    }
    case 'amount': {
      if (!v) return { error: '금액은 비울 수 없어요' };
      const p = readAmountCell(v);
      if (p.error != null) return { error: p.error };
      next.amount = p.value;
      next.expr = p.expr || undefined;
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
  // 적립이 규칙대로 계산된 값이었다면 금액·결제수단·가게가 바뀔 때 함께 다시 계산한다
  if (txType(next) === 'expense' && ['amount', 'pay', 'store', 'cat'].includes(col) && same(t.earn || {}, autoEarn(cfg, t))) {
    const e = autoEarn(cfg, next as Tx);
    next.earn = Object.keys(e).length ? e : undefined;
  }
  const a = canonicalTx(next), b = canonicalTx(t);
  return same(a, b) ? { unchanged: true } : { tx: a };
}

/** 표 복사: 엑셀에 붙여넣을 수 있는 탭 구분 텍스트 */
export function sheetTSV(cfg: Config, list: Tx[]) {
  const cell = (v: unknown) => {
    const s = String(v ?? '');
    return /[\t\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: unknown[][] = [['날짜', '금액', '분류', '가게', '내역', '결제', '메모']];
  for (const t of list) {
    const type = txType(t);
    const [ttl] = txTitle(cfg, t);
    rows.push([t.date || '', t.amount ?? t.balance ?? '', t.cat || (type === 'expense' ? '' : typeLabel(type)), t.store || '', t.item || (t.store ? '' : ttl), payText(cfg, t), t.memo || '']);
  }
  return rows.map((r) => r.map(cell).join('\t')).join('\n');
}
