// 같은 거래 찾기: 붙여넣은 줄이 이미 있는 내역과 같은 거래로 보이는지 (중복 의심).
//
// 지출·수입을 같은 거래로 보는 조건 (모두 만족):
//   ① 같은 종류(지출·수입)이고, 금액이 합계 또는 같은 카드로 나눠 낸 몫과 같다
//   ② 날짜 차이가 하루 이내
//   ③ 결제수단(수입은 입금 계좌)이 같은 카드·계좌로 이어지거나, 한쪽이 비었거나 등록되지 않은 이름이다
//   ④ 가게 이름이 normStore 후 같거나, 비슷하거나(similarStore: 낱말 경계에서만), 한쪽이 비었다
// 이체: 보내는 곳·받는 곳(이름·별칭은 같은 계좌·카드)과 금액이 같고 날짜 차이가 하루 이내.
// 카드 청구액: 같은 카드이고 날짜 차이가 10일 안 (장부가 같은 청구서로 보는 범위: 결제일 4일 전~10일 뒤).
import { normStore, dayDiff } from './util.ts';
import { txType, payList } from './model.ts';
import { resolve, findEntity, BILL_LATE_DAYS } from './ledger.ts';
import { similarStore } from './infer.ts';
import type { Config, Tx } from './types.ts';

/** 같은 거래로 보이는 기존 문서. score 는 순위용 (높을수록 확실), reasons 는 화면에 보여 줄 근거 */
export interface MatchHit { id: string; score: number; reasons: string[] }

type Kind = 'expense' | 'income' | 'transfer' | 'bill';
const kindOf = (t: Partial<Tx>): Kind | null => {
  const k = txType(t);
  return k === 'expense' || k === 'income' || k === 'transfer' || k === 'bill' ? k : null;
};
const dateOf = (d: unknown) => { const s = String(d ?? ''); return /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(s) ? s : null; };
const minutes = (s: string) => +s.slice(11, 13) * 60 + +s.slice(14, 16);
/** 같은 카드의 두 청구액을 같은 청구서로 보는 날짜 차이: 장부의 창(결제일 4일 전~10일 뒤)에 둘 다 들 수 있는 거리 */
const BILL_DAYS = BILL_LATE_DAYS;
/** 둘 다 시각이 있고 10분 안인지 */
const closeTime = (a: string, b: string) =>
  a.length > 10 && b.length > 10 && Math.abs(dayDiff(a.slice(0, 10), b.slice(0, 10)) * 1440 + minutes(b) - minutes(a)) <= 10;
const dayScore = (dd: number): [number, string] => (dd === 0 ? [20, '같은 날'] : dd === 1 ? [10, '하루 차이'] : [5, `${dd}일 차이`]);

/** 결제수단(수입은 입금 계좌)이 거치는 카드·계좌 id. 신용카드의 결제 계좌는 사용일에 빠지지 않으므로 넣지 않는다. 등록되지 않은 이름은 '?이름' */
function refKeys(cfg: Config, ref: unknown): string[] {
  const r = resolve(cfg, ref);
  if (r.kind === 'none') return [];
  if (!r.chain.length) return ['?' + String(ref).replace(/\s+/g, '').toLowerCase()];
  return r.chain.filter((e) => !(r.kind === 'credit' && e === r.account)).map((e) => e.id);
}
/** 계좌·카드 참조(id·이름·별칭) → id. 등록되지 않은 이름은 '?이름', 비었으면 '' (이체의 보내는 곳·받는 곳, 청구액의 카드) */
const entOf = (cfg: Config, ref: unknown) =>
  (ref == null || ref === '' ? '' : findEntity(cfg, ref)?.v.id ?? '?' + String(ref).replace(/\s+/g, '').toLowerCase());
/** same: 같은 카드·계좌로 이어짐. open: 한쪽이 비었거나 등록되지 않은 이름이라 알 수 없음. diff: 서로 다른 카드·계좌 */
type PayRel = 'same' | 'open' | 'diff';
function payRel(a: string[], b: string[]): PayRel {
  if (a.some((k) => b.includes(k))) return 'same';
  const registered = (ks: string[]) => ks.some((k) => !k.startsWith('?'));
  return registered(a) && registered(b) ? 'diff' : 'open';
}

interface Part { amount: number; keys: string[] }
/** 결제 항목별 금액·카드 (수입은 입금 계좌 하나) */
function partsOf(cfg: Config, t: Tx): Part[] {
  if (txType(t) === 'income') {
    const to = t.to ?? t.account;
    return to == null || to === '' ? [] : [{ amount: Math.round(Number(t.amount)), keys: refKeys(cfg, to) }];
  }
  return payList(t).map((p) => ({ amount: Math.round(p.amount), keys: refKeys(cfg, p.method) }));
}
function docPayRel(a: Part[], b: Part[]): PayRel {
  if (!a.length || !b.length) return 'open';
  let rel: PayRel = 'diff';
  for (const x of a) for (const y of b) {
    const r = payRel(x.keys, y.keys);
    if (r === 'same') return 'same';
    if (r === 'open') rel = 'open';
  }
  return rel;
}
/** 한쪽 합계가 다른 쪽에서 같은 카드로 낸 몫과 같은지 (포인트 + 카드로 나눠 낸 결제 ↔ 카드 문자) */
const isShare = (total: number, mine: Part[], other: Part[]) =>
  mine.length === 1 && other.length >= 2 && other.some((p) => p.amount === total && payRel(mine[0].keys, p.keys) === 'same');

type StoreRel = 'same' | 'near' | 'none' | 'diff';
function storeRel(a: Tx, b: Tx): StoreRel {
  const na = String(a.store ?? ''), nb = String(b.store ?? '');
  const ka = normStore(na), kb = normStore(nb);
  if (!ka || !kb) return 'none';
  if (ka === kb) return 'same';
  return similarStore(na, nb) ? 'near' : 'diff';
}
/** 가게 이름이 다른('diff') 문서는 같은 거래로 보지 않으므로 점수가 없다 */
const STORE_SCORE: Record<Exclude<StoreRel, 'diff'>, [number, string]> = {
  same: [20, '가게 같음'], near: [15, '가게 이름 비슷함'], none: [0, ''],
};

interface Hit extends MatchHit { i: number }
const toHit = ({ id, score, reasons }: MatchHit): MatchHit => ({ id, score, reasons });
const byRank = (a: Hit, b: Hit) => b.score - a.score || a.i - b.i;

/** findMatches 의 본체 */
function scan(cfg: Config, existing: readonly Tx[], cand: Tx): Hit[] {
  const kind = kindOf(cand), ct = Math.round(Number(cand.amount)), cd = dateOf(cand.date);
  if (!kind || !Number.isFinite(ct) || !cd) return [];
  const hits: Hit[] = [];
  if (kind === 'transfer' || kind === 'bill') {
    const ends = kind === 'transfer' ? [entOf(cfg, cand.from), entOf(cfg, cand.to)] : [entOf(cfg, cand.card)];
    if (kind === 'bill' && !ends[0]) return [];
    existing.forEach((e, i) => {
      if (e.id === cand.id || txType(e) !== kind) return;
      const ed = dateOf(e.date);
      if (!ed) return;
      const dd = Math.abs(dayDiff(cd.slice(0, 10), ed.slice(0, 10)));
      const same = Math.round(Number(e.amount)) === ct;
      const [ds, dr] = dayScore(dd);
      if (kind === 'transfer') {
        if (!(dd <= 1) || !same) return;
        if (entOf(cfg, e.from) !== ends[0] || entOf(cfg, e.to) !== ends[1]) return;
        const near = closeTime(cd, ed);
        hits.push({
          id: e.id, score: 40 + ds + (near ? 10 : 0) + 20, i,
          reasons: ['금액 같음', dr, ...(near ? ['시각 비슷함'] : []), '보내는 곳·받는 곳 같음'],
        });
      } else {
        // 같은 청구서: 같은 카드 10일 안. 청구액은 고칠 수 있으므로(선결제·정정) 금액은 점수로만
        if (!(dd <= BILL_DAYS) || entOf(cfg, e.card) !== ends[0]) return;
        hits.push({ id: e.id, score: 40 + (same ? 20 : 0) + ds, i, reasons: ['같은 카드의 청구액', ...(same ? ['금액 같음'] : []), dr] });
      }
    });
    return hits.sort(byRank);
  }
  const cParts = partsOf(cfg, cand);
  existing.forEach((e, i) => {
    // 싼 조건부터: 금액 → 종류 → 날짜
    const et = Math.round(Number(e.amount));
    if (!Number.isFinite(et)) return;
    if (et !== ct && cParts.length < 2 && (e.pay == null || typeof e.pay === 'string')) return; // 나눠 낸 결제가 아니면 합계가 같아야 한다
    if (e.id === cand.id || txType(e) !== kind) return;
    const ed = dateOf(e.date);
    const dd = ed ? Math.abs(dayDiff(cd.slice(0, 10), ed.slice(0, 10))) : NaN;
    if (!ed || !(dd <= 1)) return;
    const eParts = partsOf(cfg, e);
    const amount = et === ct ? 'total' : isShare(ct, cParts, eParts) || isShare(et, eParts, cParts) ? 'share' : null;
    if (!amount) return;
    const pay = docPayRel(cParts, eParts);
    if (pay === 'diff') return;
    const store = storeRel(cand, e);
    if (store === 'diff') return;

    let score = amount === 'total' ? 40 : 30;
    const reasons = [amount === 'total' ? '금액 같음' : '나눠 낸 카드 몫과 금액 같음'];
    const [ds, dr] = dayScore(dd);
    score += ds;
    reasons.push(dr);
    if (closeTime(cd, ed)) {
      score += 10;
      reasons.push('시각 비슷함');
    }
    if (pay === 'same') { score += 20; reasons.push('같은 결제수단'); }
    const [s, why] = STORE_SCORE[store];
    score += s;
    if (why) reasons.push(why);
    hits.push({ id: e.id, score, reasons, i });
  });
  return hits.sort(byRank);
}

/**
 * cand 와 같은 거래로 보이는 기존 문서 → 확실한 것부터 (점수가 같으면 existing 순서).
 * 지출·수입·이체·카드 청구액을 본다 (맨 위 설명). existing 에 cand 자신이 들어 있어도 된다.
 */
export function findMatches(cfg: Config, existing: readonly Tx[], cand: Tx): MatchHit[] {
  return scan(cfg, existing, cand).map(toHit);
}

/**
 * 여러 후보(붙여넣은 줄)를 기존 문서와 짝짓는다. 기존 문서 하나는 후보 하나에만, 가장 확실한 짝부터
 * (점수 → 후보 순서 → existing 순서). 붙여넣은 순서(최신순 등)와 상관없다.
 * → Map<후보 id, 같아 보이는 문서(짝지은 것이 맨 앞, 다른 후보와 짝지은 문서는 빠짐)>, 후보 순서. 짝이 없는 후보는 들어 있지 않다.
 */
export function matchEach(cfg: Config, existing: readonly Tx[], cands: readonly Tx[]): Map<string, MatchHit[]> {
  const all = cands.map((c) => scan(cfg, existing, c));
  const pairs = all.flatMap((hs, ci) => hs.map((h) => ({ ci, h })));
  pairs.sort((a, b) => b.h.score - a.h.score || a.ci - b.ci || a.h.i - b.h.i);
  const owner = new Map<string, number>(), mine = new Map<number, Hit>();
  for (const { ci, h } of pairs) {
    if (mine.has(ci) || owner.has(h.id)) continue;
    owner.set(h.id, ci);
    mine.set(ci, h);
  }
  const out = new Map<string, MatchHit[]>();
  cands.forEach((c, ci) => {
    const got = mine.get(ci);
    if (got) out.set(c.id, [got, ...all[ci].filter((h) => h !== got && !owner.has(h.id))].map(toHit));
  });
  return out;
}
