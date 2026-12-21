// 장부 엔진: 결제수단 → 출금처 해석, 카드 청구서(결제일·이용기간·할부), 계좌/포인트 잔액 계산
//
// 잔액 = 마지막 '잔액 설정'(type: balance) 값 + 그 이후 발생한 변동의 합
// 신용카드 사용분은 이용기간별 청구서로 묶여 결제일에 연결 계좌에서 빠져나간다.
// 결제일이 아직 안 온 청구서는 '예정 출금'으로 잡혀 예상 잔액(미리보기)에 반영된다.

import { txType, payList, earnList, isPoint } from './model.ts';
import { parseYmd, ymd, lastDay, addMonths, addDays, nowStr, pad } from './util.ts';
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
  for (const p of pays) {
    const r = resolve(cfg, p.method);
    if (r.kind === 'point' || r.kind === 'unknown' || r.kind === 'none') continue;
    for (const ent of r.chain) for (const [pt, rate] of Object.entries(ent.earn || {})) out.set(pt, (out.get(pt) || 0) + (Number(p.amount) || 0) * Number(rate || 0));
  }
  const s = String(store || '').trim().toLowerCase();
  if (s) {
    for (const a of cfg.accounts) {
      if (isPoint(a) && Number(a.storeRate) > 0 && (a.stores || []).some((x) => x && s.includes(String(x).toLowerCase()))) {
        out.set(a.id, (out.get(a.id) || 0) + (Number(total) || 0) * Number(a.storeRate));
      }
    }
  }
  return [...out].map(([point, v]) => ({ point, amount: Math.floor(v + 1e-9) })).filter((e) => e.amount > 0);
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
/** 사람이 읽는 이용기간 설명: "전월 1일 ~ 전월 말일 사용분 → 14일 결제" */
export function cycleText(card: Card) {
  const cd = Number(card.closeDay) || 31;
  const off = Number(card.payMonthOffset ?? 1);
  const mon = (k: number) => (k === 0 ? '당월' : k === 1 ? '전월' : `${k}개월 전`);
  const startDay = cd >= 31 ? 1 : cd + 1;
  const startOff = cd >= 31 ? off : off + 1;
  return `${mon(startOff)} ${startDay}일 ~ ${mon(off)} ${cd >= 31 ? '말일' : cd + '일'} 사용분 → ${Number(card.payDay) || 14}일 결제`;
}

export type StatementStatus = 'paid' | 'billed' | 'open';
export interface StatementItem { tx: Tx; amount: number; inst: [number, number] | null }
export interface Statement extends Cycle {
  card: Card;
  items: StatementItem[];
  charges: number;
  paid: number;
  payments: Array<{ tx: Tx; amount: number }>;
  override: number | null;
  overrideTx?: Tx;
  amount: number;
  status: StatementStatus;
}
export interface LedgerEvent {
  at: string;
  delta?: number;
  anchor?: number;
  tx?: Tx;
  via?: Card | null;
  stmt?: Statement;
}
export interface HistoryEntry extends LedgerEvent { delta: number; balance: number; firstAnchor?: boolean }
export interface AccountState {
  account: Account;
  current: number;
  projected: number;
  upcoming: HistoryEntry[];
  history: HistoryEntry[];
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
export interface LedgerIssue { tx?: Tx; message: string }
export interface Ledger {
  now: string;
  today: string;
  accounts: Map<string, AccountState>;
  cards: Map<string, CardState>;
  issues: LedgerIssue[];
}

const byAt = (a: { at: string }, b: { at: string }) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

/** 장부 계산 */
export function buildLedger(cfg: Config, txs: Tx[], now = nowStr()): Ledger {
  const today = now.slice(0, 10);
  const events = new Map<string, LedgerEvent[]>();
  const stmts = new Map<string, Map<string, Statement>>();
  const payments: Array<{ card: Card; at: string; amount: number; tx: Tx }> = [];
  const overrides: Array<{ card: Card; due: string; amount: number; tx: Tx }> = [];
  const issues: LedgerIssue[] = [];

  const push = (acc: Account, e: LedgerEvent) => {
    let list = events.get(acc.id);
    if (!list) events.set(acc.id, (list = []));
    list.push(e);
  };
  const newStmt = (card: Card, cyc: Cycle): Statement => ({ card, ...cyc, items: [], charges: 0, paid: 0, payments: [], override: null, amount: 0, status: 'open' });
  const stmtFor = (card: Card, cyc: Cycle) => {
    let m = stmts.get(card.id);
    if (!m) stmts.set(card.id, (m = new Map()));
    let s = m.get(cyc.key);
    if (!s) m.set(cyc.key, (s = newStmt(card, cyc)));
    return s;
  };
  const charge = (card: Card, tx: Tx, amount: number, inst: unknown) => {
    const base = cycleOf(card, tx.date!);
    const n = Math.max(1, Math.min(60, parseInt(String(inst), 10) || 1));
    const per = n > 1 ? Math.floor(amount / n) : amount;
    const first = amount - per * (n - 1);
    for (let i = 0; i < n; i++) {
      let s: Cycle = base;
      if (i) {
        const [y, m] = addMonths(+base.key.slice(0, 4), +base.key.slice(5, 7), i);
        s = cycleAt(card, y, m);
      }
      const st = stmtFor(card, s);
      const a = i ? per : first;
      st.items.push({ tx, amount: a, inst: n > 1 ? [i + 1, n] : null });
      st.charges += a;
    }
  };
  const outflow = (tx: Tx, ref: unknown, amount: number, units?: number) => {
    const r = resolve(cfg, ref);
    if (r.kind === 'credit') charge(r.card!, tx, amount, tx.installments);
    else if (r.kind === 'debit' || r.kind === 'account') {
      if (r.account) push(r.account, { at: tx.date!, delta: -amount, tx, via: r.card || null });
      else issues.push({ tx, message: `'${r.card?.name}'에 연결된 계좌가 없습니다` });
    } else if (r.kind === 'point') {
      push(r.account!, { at: tx.date!, delta: -(units != null ? units : amount / (Number(r.account!.rate) || 1)), tx });
    } else if (r.kind === 'unknown') issues.push({ tx, message: `알 수 없는 결제수단: ${ref}` });
  };
  const inflow = (tx: Tx, ref: unknown, amount: number) => {
    const r = resolve(cfg, ref);
    if (r.kind === 'credit') payments.push({ card: r.card!, at: tx.date!, amount, tx });
    else if (r.account) push(r.account, { at: tx.date!, delta: amount, tx });
    else if (r.kind === 'unknown') issues.push({ tx, message: `알 수 없는 계좌/포인트: ${ref}` });
  };

  for (const tx of txs) {
    if (!tx.date) continue;
    if (tx.enc && tx.amount == null) continue; // 금액까지 암호화된 감춘 내역(잠금 상태)
    const amt = Number(tx.amount) || 0;
    switch (txType(tx)) {
      case 'expense':
        for (const p of payList(tx)) outflow(tx, p.method, p.amount, p.units != null ? Number(p.units) : undefined);
        for (const e of earnList(tx)) inflow(tx, e.point, e.amount);
        break;
      case 'income':
        inflow(tx, tx.to ?? tx.account, amt);
        for (const e of earnList(tx)) inflow(tx, e.point, e.amount);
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
        if (a) push(a, { at: tx.date, anchor: Number(tx.balance ?? tx.amount) || 0, tx });
        else issues.push({ tx, message: `알 수 없는 계좌: ${tx.account}` });
        break;
      }
      case 'bill': {
        const c = getCard(cfg, tx.card);
        if (c) overrides.push({ card: c, due: tx.date.slice(0, 10), amount: amt, tx });
        break;
      }
      default:
        break;
    }
  }

  // 실제 청구액 입력(bill)이 있으면 계산값 대신 사용
  for (const o of overrides) {
    let m = stmts.get(o.card.id);
    if (!m) stmts.set(o.card.id, (m = new Map()));
    let st = [...m.values()].find((s) => s.due === o.due);
    if (!st) {
      st = newStmt(o.card, { key: 'due:' + o.due, start: null, close: null, due: o.due });
      m.set(st.key, st);
    }
    st.override = o.amount;
    st.overrideTx = o.tx;
  }
  // 카드로 직접 이체(선결제)는 결제일이 남은 가장 이른 청구서부터 차감
  for (const p of payments.sort(byAt)) {
    const list = [...(stmts.get(p.card.id)?.values() || [])].filter((s) => s.due > p.at.slice(0, 10)).sort((a, b) => (a.due < b.due ? -1 : 1));
    let left = p.amount;
    for (const s of list) {
      const owe = s.charges - s.paid;
      if (owe <= 0) continue;
      const x = Math.min(owe, left);
      s.paid += x;
      s.payments.push({ tx: p.tx, amount: x });
      left -= x;
      if (left <= 0) break;
    }
    if (left > 0.5) issues.push({ tx: p.tx, message: `${p.card.name}: 청구 금액보다 많이 납부했습니다 (${Math.round(left)}원)` });
  }

  const cards = new Map<string, CardState>();
  for (const c of cfg.cards) {
    const list = [...(stmts.get(c.id)?.values() || [])].sort((a, b) => (a.due < b.due ? -1 : 1));
    for (const s of list) {
      s.amount = s.override != null ? s.override : s.charges - s.paid;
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
  for (const a of cfg.accounts) {
    // 같은 시각이면 변동을 먼저, 잔액 설정을 나중에 (설정값이 그 시각까지를 이미 반영한 것으로 본다)
    const list = (events.get(a.id) || []).sort((x, y) => byAt(x, y) || Number(x.anchor != null) - Number(y.anchor != null));
    let bal = 0, current: number | null = null, anchored = false, lastAnchor: LedgerEvent | null = null;
    const history: HistoryEntry[] = [];
    for (const e of list) {
      if (current === null && e.at > now) current = bal;
      if (e.anchor != null) {
        const diff = anchored ? e.anchor - bal : 0;
        bal = e.anchor;
        if (e.at <= now) lastAnchor = e;
        history.push({ ...e, delta: diff, balance: bal, firstAnchor: !anchored });
        anchored = true;
      } else {
        bal += e.delta!;
        history.push({ ...e, delta: e.delta!, balance: bal });
      }
    }
    if (current === null) current = bal;
    accounts.set(a.id, {
      account: a,
      current,
      projected: bal,
      upcoming: history.filter((h) => h.at > now),
      history,
      anchored,
      lastAnchor,
    });
  }
  return { now, today, accounts, cards, issues };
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
