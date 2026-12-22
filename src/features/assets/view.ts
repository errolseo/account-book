// 자산 화면의 계산 (순수 함수, 화면과 테스트가 같이 쓴다)
//   잔액 설정이 없는 계좌는 잔액을 모른다: 합계·예상 잔액·잔액 부족 표시에서 빼고 기록된 변동만 보인다.
//   예상 잔액은 가까운 예정(ledger.horizon 까지)만 반영한다. 할부 끝까지 반영한 값은 '예정 반영 후'로 따로.
//   잔액 부족은 그 사이 가장 낮은 잔액(low)으로 본다 (마지막 예정 뒤 잔액이 아니라).
//   청구서 총액 = 실제 청구액 ?? 계산값. 선결제는 빼고 출금하고, 결제일 무렵의 이체는 '결제 기록'이다.
import { compact, fmtMD, sum, won } from '../../lib/util.ts';
import { fmtUnitsSigned } from '../../lib/format.ts';
import type { AccountState, HistoryEntry, Statement } from '../../lib/ledger.ts';
import type { Tx } from '../../lib/types.ts';

/** '실제 청구액 입력'의 처음 값: 청구서 총액(선결제 전). 선결제·결제 기록은 장부가 따로 뺀다 */
export function billPreset(cardId: string, s: Pick<Statement, 'due' | 'total'>): Partial<Tx> {
  return { type: 'bill', card: cardId, date: s.due, amount: s.total };
}

/* ---------- 계좌 ---------- */
/** 지금부터 horizon(그날 포함)까지의 예정 변동. 0원 변동은 뺀다 */
export const soonOf = (s: Pick<AccountState, 'upcoming'>, horizon: string) =>
  s.upcoming.filter((u) => u.at.slice(0, 10) <= horizon && Math.abs(u.delta) > 0.5);

/**
 * 잔액 부족 예상: 잔액을 알고, 지금부터 가까운 예정(ledger.horizon)까지 한 번이라도 0 아래로 내려간다 (low).
 * 결제일에 모자라면 며칠 뒤 입금으로 채워져도 그날의 자동 출금은 실패한다
 */
export const isShort = (s: Pick<AccountState, 'anchored' | 'low'>) => s.anchored && s.low < -0.5;

/** 예상 잔액의 기준이 되는 마지막 예정 → '1/14 출금 후' */
export function afterLabel(u: Pick<HistoryEntry, 'at' | 'delta' | 'anchor'>) {
  return `${fmtMD(u.at)} ${u.anchor != null ? '잔액 설정' : u.delta < 0 ? '출금' : '입금'} 후`;
}

/** 잔액 부족 예상의 설명: 가장 낮아지는 때와 그 잔액 → '12/25 출금 후 −200,000원' (지금이 가장 낮으면 '현재 잔액 −50,000원'). 부족하지 않으면 null */
export function shortLabel(s: Pick<AccountState, 'account' | 'anchored' | 'low' | 'lowAt' | 'upcoming'>): string | null {
  if (!isShort(s)) return null;
  const amount = fmtUnitsSigned(s.account, s.low);
  if (s.lowAt == null) return `현재 잔액 ${amount}`;
  const u = s.upcoming.find((x) => x.at === s.lowAt && Math.abs(x.balance - s.low) < 1e-6);
  return `${u ? afterLabel(u) : fmtMD(s.lowAt)} ${amount}`;
}

/** 순자산의 계좌 몫: 잔액을 아는 계좌만 더한다. unknown = 잔액 미설정이라 뺀 계좌 수 */
export function cashTotals<S extends Pick<AccountState, 'anchored' | 'current' | 'projected'>>(states: readonly S[]) {
  const known = states.filter((s) => s.anchored);
  return { known, unknown: states.length - known.length, cash: sum(known, (s) => s.current), projected: sum(known, (s) => s.projected) };
}

/* ---------- 청구서 ---------- */
/** 청구서에 들어온 돈: 선결제(결제일 전)와 결제 기록(결제일 무렵의 이체, 계산된 출금 대신) */
export function stmtPays(s: Pick<Statement, 'payments'>) {
  let prepaid = 0, settled = 0;
  for (const p of s.payments) if (p.settle) settled += p.amount; else prepaid += p.amount;
  return { prepaid, settled };
}

/** 청구서 상세의 청구 금액 아래: ['계산값 …'(실제 청구액을 넣었을 때), '선결제 …'] */
export function billNote(s: Pick<Statement, 'payments' | 'override' | 'charges'>) {
  const { prepaid } = stmtPays(s);
  return [s.override != null ? `계산값 ${won(s.charges)}` : '', prepaid ? `선결제 ${won(prepaid)}` : ''].filter(Boolean);
}

/** 청구서 상세의 상태 아래: 결제 기록으로 냈으면 그 금액, 선결제가 있으면 결제일에 빠질 나머지 ('출금 0원'은 쓰지 않는다) */
export function payNote(s: Pick<Statement, 'payments' | 'amount'>) {
  const { prepaid, settled } = stmtPays(s);
  return settled ? `이체 ${won(settled)}` : prepaid ? `출금 ${won(s.amount)}` : '';
}

/** 청구서 목록의 금액 아래 작은 글씨: ['실제 청구액', '선결제 10만'] */
export function stmtTag(s: Pick<Statement, 'payments' | 'override'>) {
  const { prepaid } = stmtPays(s);
  return [s.override != null ? '실제 청구액' : '', prepaid ? `선결제 ${compact(prepaid)}` : ''].filter(Boolean);
}
