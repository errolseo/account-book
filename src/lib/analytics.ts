// 집계·검색: 기간별 지출 합계, 분류/가게/결제수단별, 월별 추이, 검색어 해석

import { txType, payList, earnList, catInfo, extraKeys } from './model.ts';
import { resolve, entityName, type AccountState, type Ledger } from './ledger.ts';
import { monthAdd } from './util.ts';
import type { Account, Category, Config, Tx } from './types.ts';

const add = <K>(m: Map<K, number>, k: K, v: number) => m.set(k, (m.get(k) || 0) + v);

export interface MajorAgg { major: Category; total: number; count: number; subs: Map<string, number> }
export interface Aggregate {
  total: number;
  count: number;
  income: number;
  incomeCount: number;
  hiddenTotal: number;
  pointPaid: number;
  fixed: number;
  byMajor: Map<string, MajorAgg>;
  byDay: Map<string, number>;
  byStore: Map<string, number>;
  bySub: Map<string, number>;
  byMethod: Map<string, number>;
}

/** 기간 내 지출/수입 집계. from/to 는 'YYYY-MM-DD' (포함) */
export function aggregate(cfg: Config, txs: Tx[], { from, to }: { from?: string; to?: string } = {}): Aggregate {
  const r: Aggregate = {
    total: 0, count: 0, income: 0, incomeCount: 0, hiddenTotal: 0, pointPaid: 0, fixed: 0,
    byMajor: new Map(), byDay: new Map(), byStore: new Map(), bySub: new Map(), byMethod: new Map(),
  };
  for (const t of txs) {
    const d = (t.date || '').slice(0, 10);
    if ((from && d < from) || (to && d > to)) continue;
    const type = txType(t);
    const amt = Number(t.amount) || 0;
    if (type === 'income') { r.income += amt; r.incomeCount++; continue; }
    if (type !== 'expense') continue;
    r.total += amt;
    r.count++;
    if (t.hidden) r.hiddenTotal += amt;
    const { major, sub } = catInfo(cfg, t.cat);
    if (major.fixed) r.fixed += amt;
    let M = r.byMajor.get(major.name);
    if (!M) r.byMajor.set(major.name, (M = { major, total: 0, count: 0, subs: new Map() }));
    M.total += amt;
    M.count++;
    add(M.subs, sub || '(소분류 없음)', amt);
    add(r.bySub, sub || major.name, amt);
    add(r.byDay, d, amt);
    if (t.store) add(r.byStore, t.store, amt);
    const pays = payList(t);
    if (!pays.length) add(r.byMethod, '결제수단 미지정', amt);
    for (const p of pays) {
      const res = resolve(cfg, p.method);
      add(r.byMethod, res.chain[0]?.name || p.method, p.amount);
      if (res.kind === 'point') r.pointPaid += p.amount;
    }
  }
  return r;
}

export interface MonthRow { ym: string; total: number; count: number; byMajor: Map<string, number> }

/** endYm 까지 n개월 지출 추이 [{ym, total, byMajor}] */
export function monthlySeries(cfg: Config, txs: Tx[], endYm: string, n = 12): MonthRow[] {
  const months: string[] = [];
  for (let i = n - 1; i >= 0; i--) months.push(monthAdd(endYm, -i));
  const idx = new Map(months.map((m, i) => [m, i]));
  const rows: MonthRow[] = months.map((ym) => ({ ym, total: 0, count: 0, byMajor: new Map() }));
  for (const t of txs) {
    if (txType(t) !== 'expense') continue;
    const i = idx.get((t.date || '').slice(0, 7));
    if (i == null) continue;
    const amt = Number(t.amount) || 0;
    rows[i].total += amt;
    rows[i].count++;
    add(rows[i].byMajor, catInfo(cfg, t.cat).major.name, amt);
  }
  return rows;
}

export interface PointFlow { account: Account; state: AccountState | undefined; earned: number; used: number; rate: number }

/** 포인트 계좌별 기간 내 적립/사용 (장부 이벤트 기준) */
export function pointFlows(cfg: Config, ledger: Ledger, { from, to }: { from?: string; to?: string } = {}): PointFlow[] {
  const out: PointFlow[] = [];
  for (const a of cfg.accounts) {
    if (a.kind !== 'point') continue;
    const st = ledger.accounts.get(a.id);
    let earned = 0, used = 0;
    for (const h of st?.history || []) {
      if (h.anchor != null) continue;
      const d = h.at.slice(0, 10);
      if ((from && d < from) || (to && d > to)) continue;
      if (h.delta > 0) earned += h.delta; else used -= h.delta;
    }
    out.push({ account: a, state: st, earned, used, rate: Number(a.rate) || 1 });
  }
  return out;
}

/* ---------- 검색 ---------- */
// 공백으로 나눈 토큰을 모두 만족해야 일치.
//   단어        → 가게·내역·메모·분류·태그·결제수단·추가 필드 어디든 포함
//   키:값       → 해당 필드에 포함 (예: store:CU, with:엄마, pay:현대)
//   #태그       → tags 에 포함
//   >10000 <=5000 → 금액 비교
//   -단어       → 제외
export type QueryToken =
  | { neg: boolean; op: '>=' | '<=' | '>' | '<' | '='; value: number; key?: undefined; text?: undefined }
  | { neg: boolean; key: string; text: string; op?: undefined }
  | { neg: boolean; text: string; op?: undefined; key?: undefined };

export function parseQuery(q: unknown): QueryToken[] {
  const tokens = String(q || '').trim().split(/\s+/).filter(Boolean);
  return tokens.map((tok) => {
    let neg = false;
    if (tok.length > 1 && tok[0] === '-' && !/^-\d/.test(tok)) { neg = true; tok = tok.slice(1); }
    let m: RegExpExecArray | null;
    if ((m = /^(>=|<=|>|<|=)(\d[\d,]*)$/.exec(tok))) return { neg, op: m[1] as '>', value: Number(m[2].replace(/,/g, '')) };
    if (tok[0] === '#' && tok.length > 1) return { neg, key: 'tags', text: tok.slice(1).toLowerCase() };
    if ((m = /^([A-Za-z_][\w-]*):(.+)$/.exec(tok))) return { neg, key: m[1], text: m[2].toLowerCase() };
    return { neg, text: tok.toLowerCase() };
  });
}

const flat = (v: unknown) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).toLowerCase();

function haystack(cfg: Config, t: Tx) {
  const { major } = catInfo(cfg, t.cat);
  const pays = payList(t).map((p) => `${p.method} ${entityName(cfg, p.method)}`).join(' ');
  const earns = earnList(t).map((e) => `${e.point} ${entityName(cfg, e.point)}`).join(' ');
  const refs = (['account', 'from', 'to', 'card'] as const).map((k) => (t[k] != null ? `${t[k]} ${entityName(cfg, t[k])}` : '')).join(' ');
  const extra = extraKeys(t).map((k) => `${k} ${flat(t[k])}`).join(' ');
  return [t.store, t.item, t.memo, t.cat, major.name, flat(t.tags), t.expr, pays, earns, refs, extra]
    .map(flat).join(' \u0001 ');
}

export function matchTx(cfg: Config, t: Tx, parsed: QueryToken[]) {
  if (!parsed.length) return true;
  let hay: string | null = null;
  for (const q of parsed) {
    let ok: boolean;
    if (q.op) {
      const a = Math.abs(Number(t.amount) || 0);
      ok = q.op === '>' ? a > q.value : q.op === '<' ? a < q.value : q.op === '>=' ? a >= q.value : q.op === '<=' ? a <= q.value : a === q.value;
    } else if (q.key) {
      let v: unknown = t[q.key];
      if (q.key === 'pay') v = payList(t).map((p) => `${p.method} ${entityName(cfg, p.method)}`).join(' ');
      if (q.key === 'cat') v = `${t.cat ?? ''} ${catInfo(cfg, t.cat).major.name}`;
      ok = flat(v).includes(q.text);
    } else {
      hay ??= haystack(cfg, t);
      ok = hay.includes(q.text);
    }
    if (ok === q.neg) return false;
  }
  return true;
}

/** 거래가 특정 계좌/카드/포인트와 관련 있는지 */
export function touches(cfg: Config, t: Tx, id: string) {
  for (const p of payList(t)) if (resolve(cfg, p.method).chain.some((e) => e.id === id)) return true;
  for (const e of earnList(t)) if (e.point === id) return true;
  for (const k of ['account', 'from', 'to', 'card', 'point'] as const) if (t[k] != null && resolve(cfg, t[k]).chain.some((e) => e.id === id)) return true;
  return false;
}
