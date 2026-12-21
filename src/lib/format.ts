// 화면 표시용 순수 함수: 단위·금액 표기, 거래 제목, 결제수단 체인 설명
import { won, swon, num, fmtMD } from './util.ts';
import { txType, catInfo, isPoint } from './model.ts';
import { resolve, cycleOf, getAccount } from './ledger.ts';
import type { Account, Config, Tx } from './types.ts';

export const unitOf = (acc: Account | null | undefined) => (acc?.unit || (isPoint(acc) ? 'P' : '원'));
export const fmtUnits = (acc: Account | null | undefined, v: number) => (unitOf(acc) === '원' ? won(v) : `${num(v)}${unitOf(acc)}`);
export const fmtUnitsSigned = (acc: Account | null | undefined, v: number) =>
  unitOf(acc) === '원' ? swon(v) : `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v))}${unitOf(acc)}`;

/** 결제수단 체인: 간편결제 › 신용카드 › 출금계좌 (· 결제일) */
export function chainText(cfg: Config, ref: unknown, date?: string) {
  const r = resolve(cfg, ref);
  if (r.kind === 'unknown') return `${ref} (알 수 없음)`;
  const names = r.chain.map((e) => e.name);
  let tail = '';
  if (r.kind === 'credit' && date) tail = ` · ${fmtMD(cycleOf(r.card!, date).due)} 결제`;
  return names.join(' › ') + tail;
}

/** 거래 목록에 보일 [제목, 부제] */
export function txTitle(cfg: Config, t: Tx): [string, string] {
  const type = txType(t);
  const name = (ref: unknown) => getAccount(cfg, ref)?.name || resolve(cfg, ref).chain[0]?.name || String(ref || '?');
  if (type === 'transfer') return [`${name(t.from)} → ${name(t.to)}`, t.memo || t.item || ''];
  if (type === 'balance') return [`${name(t.account)} 잔액 설정`, t.memo || ''];
  if (type === 'bill') return [`${resolve(cfg, t.card).chain[0]?.name || t.card} 실제 청구액`, t.memo || ''];
  if (type === 'point') return [`${name(t.account ?? t.point ?? t.to)} ${Number(t.amount) >= 0 ? '적립' : '사용·소멸'}`, t.memo || t.item || ''];
  const { sub } = catInfo(cfg, t.cat);
  if (t.store) return [t.store, t.item || ''];
  return [t.item || t.memo || sub || (type === 'income' ? '수입' : '지출'), t.item ? t.memo || '' : ''];
}
