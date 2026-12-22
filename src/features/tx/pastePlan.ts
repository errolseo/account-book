// 붙여넣기 창의 계산: 줄 → 거래(빈 분류는 지난 기록으로), 이미 있는 내역과 같아 보이는 줄(findDups),
// 원문 아래에 보일 읽은 값(날짜·금액), 추가할 내역 요약
import { num, won, fmtCellDate } from '../../lib/util.ts';
import { txType } from '../../lib/model.ts';
import { txTitle } from '../../lib/format.ts';
import { rowsToTxs, findDups, readDate, readAmount, type PasteField } from '../../lib/paste.ts';
import type { MatchHit } from '../../lib/match.ts';
import type { Config, Tx } from '../../lib/types.ts';

export interface PasteState { rows: string[][]; map: PasteField[]; header: boolean }
export interface PasteOpts { year: string; month: string; now?: string; newId: () => string }
export interface PastePlan {
  /** 머리글을 뺀 줄 */
  body: string[][];
  /** 줄마다 읽은 거래 (날짜·금액을 못 읽은 줄은 null) */
  byRow: Array<Tx | null>;
  errors: Array<{ row: number; message: string }>;
  txs: Tx[];
  /** 거래 id → 같은 거래로 보이는 기존 내역 (짝지은 것이 맨 앞) */
  dupOf: Map<string, MatchHit[]>;
}

/** existing: 지금 내역 (store.viewTxs()). 빈 분류 채우기와 중복 찾기에 함께 쓴다 */
export function planPaste(cfg: Config, existing: readonly Tx[], st: PasteState, opts: PasteOpts): PastePlan {
  const body = st.header ? st.rows.slice(1) : st.rows;
  const { txs, errors } = rowsToTxs(cfg, body, st.map, { ...opts, history: existing });
  const bad = new Set(errors.map((e) => e.row));
  let k = 0;
  const byRow = body.map((_, i) => (bad.has(i) ? null : txs[k++] ?? null));
  return { body, byRow, errors, txs, dupOf: findDups(cfg, existing, txs) };
}

/** 원문 아래에 작게 보일 읽은 값. 원문과 같으면 '' (예: '12-17' → '2026-12-17', '=1900-1800' → '100') */
export function readNote(field: PasteField, raw: string, t: Tx | null, opts: PasteOpts): string {
  const v = String(raw ?? '').trim();
  if (field === 'date') {
    if (!t) return v && readDate(v, opts, { serial: true }) ? '' : '읽을 수 없음';
    return t.date && t.date !== v ? t.date : '';
  }
  if (field === 'amount') {
    if (!t) return readAmount(v).error != null ? '읽을 수 없음' : '';
    return String(t.amount) === v.replace(/[₩,\s]/g, '').replace(/원$/, '') ? '' : num(t.amount);
  }
  return '';
}

/** 추가할 내역 요약: '2026-11-02 ~ 2026-12-17 · 지출 41건 1,234,000원 · 수입 1건 3,000,000원' */
export function pasteSummary(txs: readonly Tx[]): string {
  if (!txs.length) return '';
  const days = txs.map((t) => (t.date || '').slice(0, 10)).sort();
  const range = days[0] === days.at(-1) ? days[0] : `${days[0]} ~ ${days.at(-1)}`;
  const part = (type: string, label: string) => {
    const xs = txs.filter((t) => txType(t) === type);
    return xs.length ? `${label} ${num(xs.length)}건 ${won(xs.reduce((s, t) => s + (Number(t.amount) || 0), 0))}` : '';
  };
  return [range, part('expense', '지출'), part('income', '수입')].filter(Boolean).join(' · ');
}

/** 같아 보이는 기존 내역 한 줄: '12-17 08:42 스타벅스 역삼점 4,500원 (금액 같음 · 같은 날)' */
export function dupNote(cfg: Config, byId: ReadonlyMap<string, Tx>, hits: readonly MatchHit[] | undefined, year: string): string {
  const h = hits?.[0];
  const e = h && byId.get(h.id);
  if (!h || !e) return '';
  return `${fmtCellDate(e.date, year)} ${txTitle(cfg, e)[0]} ${won(e.amount)} (${h.reasons.join(' · ')})`;
}
