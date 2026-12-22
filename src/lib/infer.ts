// 분류·결제수단 추측: 같은 가게(정규화한 이름)의 최근 기록에서 가장 많이 쓴 값.
// 시트·편집 창·붙여넣기가 같은 규칙을 쓴다.
import { normStore, storePrefix } from './util.ts';
import { txType, payList, compareTx } from './model.ts';
import { resolve } from './ledger.ts';
import type { Config, Tx } from './types.ts';

/** 한 가게에서 볼 최근 기록 수 */
const RECENT = 10;

export interface InferInput {
  /** 내가 쓰는 가게 이름 */
  store?: string;
  /** 출처(카드 문자·영수증 등)에 적힌 가맹점 원문 ('(주)비지에프리테일' 등) */
  raw?: string;
  /** 가게를 모를 때 같은 내역의 기록을 본다 */
  item?: string;
  /** 같은 금액의 기록이 2건 이상이면 그것들만 본다 (정기 결제) */
  amount?: number;
  /** 'expense' | 'income'. 없으면 그 가게의 가장 최근 기록의 유형 */
  type?: string;
}
export interface Inferred {
  /** 내가 쓰는 가게 이름: 기록의 표기(가장 많이 쓴 것) → 받은 store */
  store?: string;
  cat?: string;
  /** 결제수단 id (수입이면 입금 계좌) */
  pay?: string;
  /** high: 같은 이름의 기록 2건 이상에서 분류가 과반. low: 그 밖의 추측. none: 추측할 기록이 없음 */
  confidence: 'high' | 'low' | 'none';
}

interface Index {
  byStore: Map<string, Tx[]>;
  byItem: Map<string, Tx[]>;
  /** 가게(normStore) → 그 가게로 적힌 이름들의 낱말 (비슷한 이름 찾기용) */
  words: Map<string, string[][]>;
}
const ixCache = new WeakMap<readonly Tx[], Index>();
const normItem = (s: unknown) => String(s ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const usable = (t: Tx) => txType(t) === 'expense' || txType(t) === 'income';

/** 기록 → 가게(normStore)·내역별 목록 (최신순). 배열마다 한 번 만든다 (기록 배열은 바꾸지 않는다고 본다) */
function indexOf(history: readonly Tx[]): Index {
  let ix = ixCache.get(history);
  if (ix) return ix;
  ix = { byStore: new Map(), byItem: new Map(), words: new Map() };
  const put = (m: Map<string, Tx[]>, k: string, t: Tx) => { if (k) (m.get(k) ?? m.set(k, []).get(k)!).push(t); };
  const spellings = new Set<string>();
  for (const t of history.filter(usable).sort(compareTx)) {
    const k = normStore(t.store);
    put(ix.byStore, k, t);
    put(ix.byItem, normItem(t.item), t);
    const name = String(t.store ?? '');
    if (k && !spellings.has(name)) {
      spellings.add(name);
      (ix.words.get(k) ?? ix.words.set(k, []).get(k)!).push(storeWords(name));
    }
  }
  ixCache.set(history, ix);
  return ix;
}

/** 가장 많은 값 (같으면 앞, 즉 최근 것). 빈 값은 세지 않는다 */
function vote(vals: string[]) {
  const n = new Map<string, number>();
  let value: string | undefined, count = 0;
  for (const v of vals) if (v) n.set(v, (n.get(v) || 0) + 1);
  for (const v of vals) if (v && n.get(v)! > count) { value = v; count = n.get(v)!; }
  return { value, count, total: [...n.values()].reduce((s, x) => s + x, 0) };
}

/**
 * 가게 이름의 낱말: normStore 와 같은 정리(NFKC·소문자, (주)·㈜ 등을 빼고, 끝의 지점 낱말은 normStore 가 뺄 때만 뺀다)를 한 뒤
 * 글자·숫자가 아닌 곳에서 나눈다. '편의점 CU' → ['편의점', 'cu'], '스타벅스 역삼점' → ['스타벅스']
 */
function storeWords(s: unknown): string[] {
  const key = normStore(s);
  if (!key) return [];
  const ws = String(s).normalize('NFKC').toLowerCase().replace(/\(주\)|㈜|주식회사|\(유\)|유한회사/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  while (ws.length > 1 && ws.join('') !== key) ws.pop();
  return ws;
}
/** 이어진 낱말 몇 개를 붙이면 key 가 되는지 ('편의점 이마트24' 의 '이마트24') */
function hasRun(words: readonly string[], key: string): boolean {
  for (let i = 0; i < words.length; i++) {
    let run = '';
    for (let j = i; j < words.length && run.length < key.length; j++) {
      run += words[j];
      if (run === key) return true;
    }
  }
  return false;
}
/** 정규화한 이름 a·b (낱말 wa·wb) 가 비슷한지: 낱말 경계에서 앞부분이 같거나(storePrefix), 한쪽이 다른 쪽의 낱말로 들어 있다 */
function nearKeys(a: string, wa: readonly string[], b: string, wbs: ReadonlyArray<readonly string[]>): boolean {
  if (a.length < 2 || b.length < 2) return false;
  return a === b || storePrefix(a, b) || storePrefix(b, a) || hasRun(wa, b) || wbs.some((wb) => hasRun(wb, a));
}
/**
 * 두 가게 이름(가게·원문)이 비슷한지 (같은 거래 찾기·가게 추측 공용). 정규화한 이름이 같거나, 한쪽이 다른 쪽의 앞부분인데
 * 낱말 경계에서 끝나거나(영문 뒤 영문·숫자 뒤 숫자로 이어지면 다른 이름: CU ≠ CUCKOO, KT ≠ KTX, GS25 ≠ GS250. 한글은 붙여 써도 같은 이름),
 * 한쪽 이름이 다른 쪽에 낱말로 들어 있다 ('편의점 CU' ↔ 'CU'). 글자 일부만 겹치는 것은 아니다 (SECURITY ≠ CU)
 */
export function similarStore(a: unknown, b: unknown): boolean {
  return nearKeys(normStore(a), storeWords(a), normStore(b), [storeWords(b)]);
}

/** 거래의 주 결제수단 (수입이면 입금 계좌). 나눠 냈으면 포인트가 아닌 첫 결제수단 */
export function mainPayRef(cfg: Config, t: Tx): string {
  if (txType(t) === 'income') return String(t.to ?? t.account ?? '');
  const list = payList(t);
  return (list.find((p) => resolve(cfg, p.method).kind !== 'point') ?? list[0])?.method ?? '';
}

/** 가게 기록이 없을 때 쓸 결제수단: 가장 최근 지출의 결제수단 (income 이면 가장 최근 수입의 입금 계좌) */
export function lastPay(cfg: Config, history: readonly Tx[], type = 'expense'): string {
  let last: Tx | null = null, ref = '';
  for (const t of history) {
    if (txType(t) !== type || (last && compareTx(t, last) >= 0)) continue;
    const r = mainPayRef(cfg, t);
    if (r) { last = t; ref = r; }
  }
  return ref;
}

/**
 * 가게(store, 원문 raw)·내역·금액으로 분류와 결제수단을 추측한다.
 * 가게 찾기: normStore 가 같은 가게 → 이름이 비슷한 가게(similarStore: 낱말 경계에서만) → (가게를 못 찾으면) 같은 내역.
 * 그 기록 중 최근 10건(같은 금액의 기록이 2건 이상이면 그것들)에서 가장 많이 쓴 분류·결제수단, 같으면 최근 것.
 */
export function inferTx(cfg: Config, history: readonly Tx[], input: InferInput): Inferred {
  const ix = indexOf(history);
  const given = text(input.store), raw = text(input.raw);
  const spelling = (d: Tx[]) => vote(d.map((t) => String(t.store ?? '').trim())).value;

  let store: string | undefined, docs: Tx[] = [], how: 'same' | 'near' | 'item' | null = null;
  for (const s of [given, raw]) {
    const d = ix.byStore.get(normStore(s));
    if (!d) continue;
    [store, docs, how] = [s === given && d.some((t) => t.store === given) ? given : spelling(d), d, 'same'];
    break;
  }
  for (const s of how ? [] : [given, raw]) {
    const k = normStore(s);
    if (k.length < 2) continue;
    const ws = storeWords(s);
    let best: Tx[] | undefined;
    for (const [key, d] of ix.byStore) {
      if (best && d.length <= best.length) continue;
      if (nearKeys(k, ws, key, ix.words.get(key) ?? [])) best = d;
    }
    if (!best) continue;
    [store, docs, how] = [spelling(best), best, 'near'];
    break;
  }
  if (!how && normItem(input.item)) {
    const d = ix.byItem.get(normItem(input.item));
    if (d) [docs, how] = [d, 'item'];
  }
  store ??= given;

  const type = input.type || (docs[0] ? txType(docs[0]) : 'expense');
  docs = docs.filter((t) => txType(t) === type);
  const amt = input.amount != null && Number.isFinite(Number(input.amount)) ? Math.round(Number(input.amount)) : null;
  const same = amt == null ? [] : docs.filter((t) => Math.round(Number(t.amount)) === amt);
  const pool = (same.length >= 2 ? same : docs).slice(0, RECENT);
  const cat = vote(pool.map((t) => (typeof t.cat === 'string' ? t.cat.trim() : '')));
  const pay = vote(pool.map((t) => mainPayRef(cfg, t)));

  const out: Inferred = { confidence: 'none' };
  if (store) out.store = store;
  if (cat.value) out.cat = cat.value;
  if (pay.value) out.pay = pay.value;
  if (how === 'same' && pool.length >= 2 && cat.value && cat.count * 2 > cat.total) out.confidence = 'high';
  else if (cat.value || pay.value) out.confidence = 'low';
  return out;
}
