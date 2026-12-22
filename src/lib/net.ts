// 내역 줄마다의 몫: 거래 전체 할인·거래 전체 적립은 내역 줄에 그 줄이 낸 금액의 비율로 나눠, 줄마다의 할인·적립 한 건으로 넣는다
// (원 단위로 나누고 나머지는 큰 몫부터 1씩: 줄의 몫을 더하면 원래 금액. 차액 줄은 받지 않는다).
// - paidLines: 줄마다 분류·할인·낸 금액 (통계의 분류별 합계가 쓴다)
// - netOf: 최종 금액 = 낸 금액에서 적립(원화 가치)까지 뺀 금액. 시트가 내역 줄마다(내역 줄이 없으면 거래) 보여 준다. 수입은 적립을 빼지 않는다
import { txType, isLined, txLines, lineCat, linePaid, lineEarnList, discountList, txDiscounts, earnList, allEarns, BALANCE_LINE, type Discount } from './model.ts';
import { getAccount } from './ledger.ts';
import type { Config, Tx } from './types.ts';

/** 적립 한 건: 포인트 id, 적립량(포인트 단위), 원화 가치 */
export interface NetEarn { point: string; amount: number; value: number }
/** 내역 줄 하나: 이름, 분류(줄에 없으면 거래의 분류), 할인(전체 할인의 몫 포함), 낸 금액(전체 할인의 몫까지 뺀 것) */
export interface PaidLine { item: string; cat: string; discounts: Discount[]; paid: number }
/** 내역 줄 하나: 적립(전체 적립의 몫 포함), 최종 금액 */
export interface NetLine extends PaidLine { earns: NetEarn[]; net: number }
/** 거래 하나: 최종 금액과 내역 줄 (내역 줄로 나뉘지 않은 거래는 빈 배열) */
export interface NetTx { net: number; lines: NetLine[] }

/**
 * total 을 weights 비율로 나눈다. step(1 이면 원 단위) 단위로 내리고 남은 것은 나머지가 큰 몫부터 하나씩:
 * 몫을 더하면 total (step 단위로 반올림한 값). 비율을 줄 수 없으면(모두 0) 첫 몫에 전부
 */
export function allocate(total: number, weights: readonly number[], step = 1): number[] {
  if (!weights.length) return [];
  const units = Math.round(total / step), sum = weights.reduce((s, w) => s + w, 0);
  const round = (x: number) => Math.round(x * step * 100) / 100;
  if (!(sum > 0)) return weights.map((_, i) => (i === 0 ? round(units) : 0));
  const raw = weights.map((w) => (Math.abs(units) * w) / sum);
  const out = raw.map(Math.floor);
  let left = Math.abs(units) - out.reduce((s, x) => s + x, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (left <= 0) break; out[i]++; left--; }
  return out.map((x) => Math.sign(units) * round(x));
}

/** 나눌 비율: 줄이 낸 금액 (차액 줄은 빼고, 환불이면 부호를 뒤집어 양수끼리) */
const weightsOf = (lines: readonly PaidLine[], total: number) =>
  lines.map((l) => (l.item === BALANCE_LINE ? 0 : Math.max(0, (total < 0 ? -1 : 1) * l.paid)));

/** 내역 줄로 나뉜 거래의 줄마다 분류·할인·낸 금액 (거래 전체 할인을 나눠 넣는다). 내역 줄로 나뉘지 않은 거래는 빈 배열 */
export function paidLines(t: Tx): PaidLine[] {
  if (!isLined(t)) return [];
  const lines: PaidLine[] = txLines(t).map((l) => ({ item: l.item ?? '', cat: lineCat(l, t), discounts: discountList(l.discount), paid: linePaid(l) }));
  for (const d of txDiscounts(t)) {
    allocate(d.amount, weightsOf(lines, Number(t.amount) || 0)).forEach((share, i) => {
      if (!share) return;
      lines[i].discounts.push({ name: d.name, amount: share });
      lines[i].paid -= share;
    });
  }
  return lines;
}

/**
 * 분류별 낸 금액 [[분류, 금액]]: 줄마다 분류를 적은 거래는 줄마다 낸 금액(전체 할인의 몫까지 뺀 것)을 그 줄의 분류로,
 * 아니면 금액 전부를 거래의 분류(cat)로. 금액을 더하면 거래의 금액. cat: 거래의 분류 대신 쓸 분류 (분류를 비운 환불의 원래 분류)
 */
export function catShares(t: Tx, cat = t.cat ?? ''): Array<[string, number]> {
  const amount = Number(t.amount) || 0;
  const lines = Array.isArray(t.items) && t.items.some((l) => l && typeof l === 'object' && (l as { cat?: unknown }).cat) ? paidLines({ ...t, cat }) : [];
  if (!lines.length) return [[cat, amount]];
  const out = new Map<string, number>();
  for (const l of lines) out.set(l.cat, (out.get(l.cat) || 0) + l.paid);
  const rest = amount - lines.reduce((s, l) => s + l.paid, 0); // 정리되지 않은 문서: 합계가 금액과 다르면 나머지는 거래의 분류로
  if (Math.abs(rest) > 0.001) out.set(cat, (out.get(cat) || 0) + rest);
  return [...out];
}

/** 적립 한 건의 원화 가치: 적립량 × 포인트의 rate (없으면 1) */
const earnOf = (cfg: Config, e: { point: string; amount: number }): NetEarn =>
  ({ point: e.point, amount: e.amount, value: e.amount * (Number(getAccount(cfg, e.point)?.rate) || 1) });
const valueOf = (earns: readonly NetEarn[]) => earns.reduce((s, e) => s + e.value, 0);

export function netOf(cfg: Config, t: Tx): NetTx {
  const paid = Number(t.amount) || 0;
  const expense = txType(t) === 'expense';
  const net = paid - (expense ? valueOf(allEarns(t).map((e) => earnOf(cfg, e))) : 0);
  const base = paidLines(t);
  if (!base.length) return { net, lines: [] };
  const src = txLines(t);
  const lines: NetLine[] = base.map((l, i) => ({ ...l, earns: expense ? lineEarnList(src[i]).map((e) => earnOf(cfg, e)) : [], net: 0 }));
  if (expense) {
    for (const e of earnList(t)) {
      allocate(e.amount, weightsOf(lines, paid), Number.isInteger(e.amount) ? 1 : 0.01).forEach((share, i) => {
        if (share) lines[i].earns.push(earnOf(cfg, { point: e.point, amount: share }));
      });
    }
  }
  for (const l of lines) l.net = l.paid - valueOf(l.earns);
  return { net, lines };
}
