// 편집기 입력값(문자열 위주) ↔ 거래 문서
import { num, nowStr, normDate, clone } from '../../lib/util.ts';
import { parseAmount, type AmountResult } from '../../lib/expr.ts';
import { txType, payList, earnList, canonicalTx, extraKeys } from '../../lib/model.ts';
import { resolve, getAccount, earnFor } from '../../lib/ledger.ts';
import type { Config, Tx, TxDraft } from '../../lib/types.ts';

export const MAIN_TYPES = ['expense', 'income', 'transfer', 'point'] as const;
export const INSTALLMENTS = [1, 2, 3, 4, 5, 6, 10, 12, 18, 24];
export const AMOUNT_LABEL: Record<string, string> = { expense: '금액', income: '금액', transfer: '보내는 금액', point: '포인트', balance: '현재 잔액', bill: '실제 청구액' };

export interface PayRow { method: string; amount: string }
export interface EarnRow { point: string; amount: string }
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
  memo: string;
  pays: PayRow[];
  payTouched: boolean;
  inst: number;
  earns: EarnRow[];
  earnTouched: boolean;
  account: string;
  from: string;
  to: string;
  toAmount: string;
  card: string;
  tags: string;
  hidden: boolean;
  /** 앱이 모르는 키 (그대로 보존) */
  extra: Record<string, unknown>;
}

export function toDraft(t: Partial<Tx>): Draft {
  const type = txType(t);
  const pays = payList(t);
  const single = typeof t.pay === 'string';
  const amt = type === 'balance' ? t.balance ?? t.amount : t.amount;
  return {
    type,
    id: t.id || '',
    date: t.date || nowStr(),
    dateOnly: !!t.date && t.date.length === 10,
    amount: t.expr ? String(t.expr) : amt != null ? String(type === 'point' ? Math.abs(Number(amt)) : amt) : '',
    pointMode: type === 'point' && Number(t.amount) < 0 ? 'use' : 'earn',
    cat: t.cat || '',
    store: t.store || '',
    item: t.item || '',
    memo: t.memo || '',
    pays: pays.length ? pays.map((p) => ({ method: p.method, amount: single ? '' : String(p.amount) })) : [{ method: '', amount: '' }],
    payTouched: pays.length > 0,
    inst: Number(t.installments) || 1,
    earns: earnList(t).map((e) => ({ point: e.point, amount: String(e.amount) })),
    earnTouched: t.earn != null,
    account: String(t.account ?? t.point ?? ''),
    from: t.from || '',
    to: t.to || '',
    toAmount: t.toAmount != null ? String(t.toAmount) : '',
    card: t.card || '',
    tags: Array.isArray(t.tags) ? t.tags.join(' ') : String(t.tags || ''),
    hidden: !!t.hidden,
    extra: Object.fromEntries(extraKeys(t as Record<string, unknown>).map((k) => [k, (t as Record<string, unknown>)[k]])),
  };
}

/** 입력값 → 거래 문서 (+ 오류 목록) */
export function fromDraft(cfg: Config, d: Draft): { tx: Tx; errors: string[]; total: number } {
  const errors: string[] = [];
  const tx: TxDraft = { ...clone(d.extra) };
  if (d.id) tx.id = d.id;
  let date = normDate(String(d.date).replace('T', ' '));
  if (d.dateOnly && date.endsWith(' 00:00')) date = date.slice(0, 10);
  tx.date = date;
  if (!/^\d{4}-\d{2}-\d{2}/.test(date)) errors.push('날짜를 확인하세요');
  if (d.type !== 'expense') tx.type = d.type;
  const pa: AmountResult = String(d.amount).trim() ? parseAmount(d.amount) : { error: '금액을 입력하세요' };
  if (pa.error != null) errors.push(pa.error === '금액을 입력하세요' ? pa.error : `금액: ${pa.error}`);
  const total = pa.error != null ? 0 : pa.value;
  const withExpr = () => { if (pa.expr) tx.expr = pa.expr; };
  switch (d.type) {
    case 'expense': {
      tx.cat = d.cat;
      tx.amount = total;
      withExpr();
      tx.store = d.store.trim();
      tx.item = d.item.trim();
      const rows = d.pays.filter((p) => p.method);
      if (rows.length === 1 && String(rows[0].amount).trim() === '') tx.pay = rows[0].method;
      else if (rows.length) {
        const vals = rows.map((r) => (String(r.amount).trim() === '' ? null : parseAmount(r.amount)));
        if (vals.some((v) => v && v.error != null)) errors.push('결제 금액을 확인하세요');
        const fixed = vals.reduce((s, v) => s + (v && v.error == null ? v.value : 0), 0);
        const open = vals.filter((v) => v === null).length;
        if (open > 1) errors.push('금액을 비워둘 수 있는 결제수단은 하나뿐입니다 (나머지 금액)');
        else if (open === 0 && Math.abs(fixed - total) > 0.5) errors.push(`결제 금액 합계 ${num(fixed)}원이 총액 ${num(total)}원과 다릅니다`);
        tx.pay = rows.map((r, i) => {
          const v = vals[i];
          return { method: r.method, amount: v === null ? total - fixed : v.value || 0 };
        });
      }
      if (d.inst > 1 && rows.some((r) => resolve(cfg, r.method).kind === 'credit')) tx.installments = d.inst;
      const earn: Record<string, number> = {};
      for (const e of d.earns) {
        if (!e.point) continue;
        const a = parseAmount(e.amount || '0', { round: false });
        if (a.error == null && a.value) earn[e.point] = (earn[e.point] || 0) + a.value;
      }
      if (Object.keys(earn).length) tx.earn = earn;
      break;
    }
    case 'income':
      tx.cat = d.cat;
      tx.amount = total;
      withExpr();
      tx.to = d.to;
      tx.item = d.item.trim();
      if (!d.to) errors.push('입금 계좌를 선택하세요');
      break;
    case 'transfer':
      tx.amount = total;
      withExpr();
      tx.from = d.from;
      tx.to = d.to;
      if (!d.from || !d.to) errors.push('보내는 곳과 받는 곳을 모두 선택하세요');
      if (d.from && d.from === d.to) errors.push('보내는 곳과 받는 곳이 같습니다');
      if (String(d.toAmount).trim()) {
        const a = parseAmount(d.toAmount);
        if (a.error != null) errors.push(`받는 금액: ${a.error}`);
        else tx.toAmount = a.value;
      }
      break;
    case 'point':
      tx.account = d.account;
      tx.amount = d.pointMode === 'use' ? -Math.abs(total) : Math.abs(total);
      if (!d.account) errors.push('포인트를 선택하세요');
      break;
    case 'balance':
      tx.account = d.account;
      tx.balance = total;
      if (!d.account) errors.push('계좌를 선택하세요');
      break;
    case 'bill':
      tx.card = d.card;
      tx.amount = total;
      if (!d.card) errors.push('카드를 선택하세요');
      break;
    default:
      tx.amount = total;
  }
  tx.memo = d.memo.trim();
  const tags = d.tags.split(/[\s,]+/).map((s) => s.replace(/^#/, '')).filter(Boolean);
  if (tags.length) tx.tags = tags;
  if (d.hidden) tx.hidden = true;
  return { tx: canonicalTx(tx as Record<string, unknown>), errors, total };
}

/** 결제수단·가게 규칙에 따른 적립 제안 */
export function suggestEarn(cfg: Config, d: Draft, total: number): EarnRow[] {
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
  const p = parseAmount(d.amount);
  return { ...d, earns: suggestEarn(cfg, d, p.error != null ? 0 : p.value) };
}

export function amountUnit(cfg: Config, d: Draft) {
  if (d.type === 'point') return getAccount(cfg, d.account)?.unit || 'P';
  if (d.type === 'balance') {
    const a = getAccount(cfg, d.account);
    return a?.kind === 'point' ? a.unit || 'P' : '원';
  }
  return '원';
}

export function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}
