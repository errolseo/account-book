// 집계·검색: 기간별 지출 합계, 분류/가게/결제수단별, 월별 추이, 월평균, 진행 중인 기간, 검색어 해석

import { txType, payList, allEarns, catInfo, extraKeys, txCats } from './model.ts';
import { catShares } from './net.ts';
import { resolve, entityName, type AccountState, type Ledger } from './ledger.ts';
import { elapsedOf, previousOf, type Period } from './period.ts';
import { monthAdd, daysInYm, addDays, normStore } from './util.ts';
import type { Account, Category, Config, Tx } from './types.ts';

const add = <K>(m: Map<K, number>, k: K, v: number) => m.set(k, (m.get(k) || 0) + v);

/** 환불(refundOf)이 분류·가게를 비워 두면 원래 거래(txs 에서 찾음)의 것을 쓴다 → t 의 { cat, store } */
function refundFill(txs: Tx[]) {
  let byId: Map<string, Tx> | null = null;
  return (t: Tx): Pick<Tx, 'cat' | 'store'> => {
    if (t.refundOf == null || t.refundOf === '' || (t.cat && t.store)) return t;
    byId ??= new Map(txs.map((x) => [x.id, x]));
    const o = byId.get(String(t.refundOf));
    return o ? { cat: t.cat || o.cat, store: t.store || o.store } : t;
  };
}

export interface MajorAgg { major: Category; total: number; count: number; subs: Map<string, number> }
export interface Aggregate {
  total: number;
  count: number;
  income: number;
  incomeCount: number;
  hiddenTotal: number;
  pointPaid: number;
  byMajor: Map<string, MajorAgg>;
  byDay: Map<string, number>;
  byStore: Map<string, number>;
  bySub: Map<string, number>;
  byMethod: Map<string, number>;
}

/**
 * 가게별 합계: 이름을 normStore 로 묶고('스타벅스'·'스타벅스 역삼점'·'(주)스타벅스'), 가장 많이 쓴 표기로 보인다
 * (같은 횟수면 먼저 나온 표기). 글자·숫자가 없는 이름은 그대로 따로
 */
function storeTotals() {
  const groups = new Map<string, { total: number; names: Map<string, number> }>(), keys = new Map<string, string>();
  return {
    add(store: string, amt: number) {
      let k = keys.get(store);
      if (k == null) keys.set(store, (k = normStore(store) || store));
      let g = groups.get(k);
      if (!g) groups.set(k, (g = { total: 0, names: new Map() }));
      g.total += amt;
      add(g.names, store, 1);
    },
    done() {
      const out = new Map<string, number>();
      for (const g of groups.values()) {
        let name = '', n = 0;
        for (const [s, c] of g.names) if (c > n) [name, n] = [s, c];
        add(out, name, g.total);
      }
      return out;
    },
  };
}

/** 기간 내 지출/수입 집계. from/to 는 'YYYY-MM-DD' (포함) */
export function aggregate(cfg: Config, txs: Tx[], { from, to }: { from?: string; to?: string } = {}): Aggregate {
  const r: Aggregate = {
    total: 0, count: 0, income: 0, incomeCount: 0, hiddenTotal: 0, pointPaid: 0,
    byMajor: new Map(), byDay: new Map(), byStore: new Map(), bySub: new Map(), byMethod: new Map(),
  };
  const fill = refundFill(txs), stores = storeTotals();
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
    const { cat, store } = fill(t);
    // 내역 줄마다 분류를 적은 거래는 줄마다 낸 금액을 그 분류로 (건수는 대분류마다 한 번)
    const counted = new Set<string>();
    for (const [c, a] of catShares(t, cat ?? '')) {
      const { major, sub } = catInfo(cfg, c);
      let M = r.byMajor.get(major.name);
      if (!M) r.byMajor.set(major.name, (M = { major, total: 0, count: 0, subs: new Map() }));
      M.total += a;
      if (!counted.has(major.name)) { counted.add(major.name); M.count++; }
      add(M.subs, sub || '(소분류 없음)', a);
      add(r.bySub, sub || major.name, a);
    }
    add(r.byDay, d, amt);
    if (store) stores.add(String(store), amt);
    const pays = payList(t);
    if (!pays.length) add(r.byMethod, '결제수단 미지정', amt);
    for (const p of pays) {
      const res = resolve(cfg, p.method);
      add(r.byMethod, res.chain[0]?.name || p.method, p.amount);
      if (res.kind === 'point') r.pointPaid += p.amount;
    }
  }
  r.byStore = stores.done();
  return r;
}

export interface MonthRow { ym: string; total: number; count: number; byMajor: Map<string, number> }

/** endYm 까지 n개월 지출 추이 [{ym, total, byMajor}] */
export function monthlySeries(cfg: Config, txs: Tx[], endYm: string, n = 12): MonthRow[] {
  const months: string[] = [];
  for (let i = n - 1; i >= 0; i--) months.push(monthAdd(endYm, -i));
  const idx = new Map(months.map((m, i) => [m, i]));
  const rows: MonthRow[] = months.map((ym) => ({ ym, total: 0, count: 0, byMajor: new Map() }));
  const fill = refundFill(txs);
  for (const t of txs) {
    if (txType(t) !== 'expense') continue;
    const i = idx.get((t.date || '').slice(0, 7));
    if (i == null) continue;
    const amt = Number(t.amount) || 0;
    rows[i].total += amt;
    rows[i].count++;
    for (const [c, a] of catShares(t, fill(t).cat ?? '')) add(rows[i].byMajor, catInfo(cfg, c).major.name, a);
  }
  return rows;
}

export interface MonthlyAverage {
  /** 완료된 달의 평균 (완료된 달이 없으면 null) */
  avg: number | null;
  /** 평균에 쓴 완료된 달 수 ('완료된 N개월 평균') */
  months: number;
  /** 진행 중인 달까지 포함한 달 수 */
  span: number;
}

/**
 * 월평균: 완료된 달만 평균한다 (진행 중인 달·앞으로 올 달 제외). 기록이 시작되기 전의 달은 빼고,
 * 그 뒤로 지출이 없던 달은 0으로 센다. since: 기록 시작일 — 없으면 series 에서 처음 지출이 있는 달부터.
 * 홈 타일·홈 월별 차트 평균선·통계 타일이 모두 이것을 쓴다.
 */
export function monthlyAverage(series: Array<Pick<MonthRow, 'ym' | 'total' | 'count'>>, today: string, since?: string): MonthlyAverage {
  const cur = today.slice(0, 7);
  const first = since ? since.slice(0, 7) : series.find((r) => r.count > 0)?.ym;
  let total = 0, months = 0, span = 0;
  if (first) {
    for (const r of series) {
      if (r.ym < first || r.ym > cur) continue;
      span++;
      if (r.ym < cur) { months++; total += r.total; }
    }
  }
  return { avg: months ? total / months : null, months, span };
}

export interface DayRow { date: string; total: number; count: number; byMajor: Map<string, number> }

/** 한 달의 일별 지출 [{date, total, byMajor}] (monthlySeries 와 같은 기준) */
export function dailySeries(cfg: Config, txs: Tx[], ym: string): DayRow[] {
  const days = daysInYm(ym);
  const rows: DayRow[] = Array.from({ length: days }, (_, i) => ({ date: `${ym}-${String(i + 1).padStart(2, '0')}`, total: 0, count: 0, byMajor: new Map() }));
  const fill = refundFill(txs);
  for (const t of txs) {
    if (txType(t) !== 'expense' || !(t.date || '').startsWith(ym)) continue;
    const row = rows[+(t.date || '').slice(8, 10) - 1];
    if (!row) continue;
    const amt = Number(t.amount) || 0;
    row.total += amt;
    row.count++;
    for (const [c, a] of catShares(t, fill(t).cat ?? '')) add(row.byMajor, catInfo(cfg, c).major.name, a);
  }
  return rows;
}

export interface PeriodStats {
  el: ReturnType<typeof elapsedOf>;
  /** 기간 시작 ~ 오늘까지 (지난 기간이면 기간 끝까지, 아직 안 온 기간이면 비어 있음) */
  A: Aggregate;
  /** 기간 안에서 오늘 이후 날짜의 기록 (예정) */
  planned: Aggregate;
  /** 비교 기간(지난달·작년, 진행 중이면 같은 날까지)과 그 집계 */
  prev: { from: string; to: string; label: string };
  P: Aggregate;
  /** 비교를 보여 줄지: 기간이 시작됐고 비교 기간에 지출이 있을 때만 (아니면 '—') */
  compare: boolean;
}

/** 보는 기간의 합계·비교를 오늘 기준으로 나눈다 (홈·통계 공용). today: 'YYYY-MM-DD' */
export function periodStats(cfg: Config, txs: Tx[], period: Period, today: string): PeriodStats {
  const el = elapsedOf(period, today);
  const A = aggregate(cfg, el.future ? [] : txs, { from: period.from, to: el.current ? today : period.to });
  const planned = aggregate(cfg, el.current || el.future ? txs : [], { from: el.current ? addDays(today, 1) : period.from, to: period.to });
  const prev = previousOf(period, today);
  const P = aggregate(cfg, txs, prev);
  return { el, A, planned, prev, P, compare: !el.future && P.total > 0 };
}

export interface PointFlow {
  account: Account;
  state: AccountState | undefined;
  /** 적립 (환불로 되돌린 적립은 뺀다: 기간에 따라 음수일 수 있다) */
  earned: number;
  /** 포인트로 낸 양 (환불로 돌려받은 만큼 뺀다) */
  used: number;
  /** 이체(포인트 전환·충전)로 늘거나 준 양 (부호 있음) — 적립·사용이 아니다 */
  converted: number;
  rate: number;
}

/**
 * 포인트 계좌별 기간 내 적립/사용/전환 (장부 이벤트 기준). 부호가 아니라 출처로 나눈다:
 * 적립 칸(earn)은 적립, 결제 칸(pay)은 사용 — 환불의 적립 되돌리기·포인트 결제 환불은 그만큼 줄인다.
 * 출처가 없는 변동(포인트 내역 type point, 포인트로 받은 수입)은 늘면 적립, 줄면 사용·소멸
 */
export function pointFlows(cfg: Config, ledger: Ledger, { from, to }: { from?: string; to?: string } = {}): PointFlow[] {
  const out: PointFlow[] = [];
  for (const a of cfg.accounts) {
    if (a.kind !== 'point') continue;
    const st = ledger.accounts.get(a.id);
    let earned = 0, used = 0, converted = 0;
    for (const h of st?.history || []) {
      if (h.anchor != null) continue;
      const d = h.at.slice(0, 10);
      if ((from && d < from) || (to && d > to)) continue;
      if (h.tx && txType(h.tx) === 'transfer') converted += h.delta;
      else if (h.role === 'earn') earned += h.delta;
      else if (h.role === 'pay') used -= h.delta;
      else if (h.delta > 0) earned += h.delta; else used -= h.delta;
    }
    out.push({ account: a, state: st, earned, used, converted, rate: Number(a.rate) || 1 });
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

/** 검색할 분류: 거래의 분류(비었으면 미분류)와 내역 줄마다 적은 분류, 그 대분류 */
const catText = (cfg: Config, t: Tx) => [...new Set([t.cat ?? '', ...txCats(t)])].map((c) => `${c} ${catInfo(cfg, c).major.name}`).join(' ');

function haystack(cfg: Config, t: Tx) {
  const cats = catText(cfg, t);
  const pays = payList(t).map((p) => `${p.method} ${entityName(cfg, p.method)}`).join(' ');
  const earns = allEarns(t).map((e) => `${e.point} ${entityName(cfg, e.point)}`).join(' ');
  const refs = (['account', 'from', 'to', 'card'] as const).map((k) => (t[k] != null ? `${t[k]} ${entityName(cfg, t[k])}` : '')).join(' ');
  const extra = extraKeys(t).map((k) => `${k} ${flat(t[k])}`).join(' ');
  return [t.store, t.item, t.memo, cats, flat(t.tags), t.expr, pays, earns, refs, extra]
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
      if (q.key === 'cat') v = catText(cfg, t);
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
  for (const e of allEarns(t)) if (e.point === id || resolve(cfg, e.point).chain.some((x) => x.id === id)) return true;
  for (const k of ['account', 'from', 'to', 'card', 'point'] as const) if (t[k] != null && resolve(cfg, t[k]).chain.some((e) => e.id === id)) return true;
  return false;
}
