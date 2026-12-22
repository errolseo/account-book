// 시트 줄 표시에 쓰는 순수 함수: 등록되지 않은 결제수단, 줄 이름(스크린리더·알림), 좁은 화면의 날짜, 새 줄에 남길 날짜, 달별 묶음, 칸 고치기, 칸 고르기
import { useSyncExternalStore } from 'react';
import { fmtCellDate, isDataDate, parseDateInput } from '../../lib/util.ts';
import { txType, payList } from '../../lib/model.ts';
import { resolve } from '../../lib/ledger.ts';
import { txTitle } from '../../lib/format.ts';
import { applyCell, EMPTY_DRAFT, type CellResult, type SheetDraft } from '../../lib/sheet.ts';
import { undatedLatest, type SheetCol } from '../../lib/paste.ts';
import type { Config, Tx } from '../../lib/types.ts';

/** 등록되지 않은 결제수단(수입이면 입금 계좌) 이름. 시트에는 결제 칸이 없어서 줄 끝 연필을 경고로 바꿔 알린다 (tx-ui#7) */
export function unknownPays(cfg: Config, t: Tx): string[] {
  const type = txType(t);
  const refs = type === 'income' ? [t.to] : type === 'expense' ? payList(t).map((p) => p.method) : [];
  return [...new Set(refs.filter((r) => resolve(cfg, r).kind === 'unknown').map(String))];
}

/** 줄을 가리키는 짧은 이름: '12-17 12:30 스타벅스' (칸·버튼의 스크린리더 이름, 되돌리기 알림) */
export function rowName(cfg: Config, t: Tx, year: string) {
  return `${fmtCellDate(t.date, year)} ${txTitle(cfg, t)[0]}`.trim();
}

/**
 * 좁은 화면의 날짜 칸. 보일 때는 '19일'(같은 달만 보이거나 달 경계 줄이 있을 때) 또는 '12-19', 고칠 때는 날짜만 ('12-19').
 * 시각은 편집 창에서 본다. 날짜만 고치면 시각은 그대로 남는다 (applyCell).
 */
export function narrowDate(date: string | undefined, year: string, dayOnly: boolean) {
  const d = (date || '').slice(0, 10);
  const edit = fmtCellDate(d, year);
  return { value: dayOnly && /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${+d.slice(8)}일` : edit, raw: edit };
}

/**
 * 새 줄을 추가한 뒤 날짜 칸에 보일 남긴 날 ('YYYY-MM-DD' → 다시 그날로 읽히는 가장 짧은 글): month(일만 적은 날짜를 읽는 달, draftToTx)의
 * 날이면 일만('17'. 좁은 화면의 날짜 칸에는 연도까지 적은 날짜가 '2026-'까지만 보인다), 아니면 'MM-DD'가 다시 그날로 읽힐 때 그렇게, 아니면 연도까지.
 * 연도 없는 날짜는 보는 기간이 아니라 오늘 기준으로 읽으므로(draftToTx) 지난해·먼 달을 채울 때 다음 줄의 연도가 바뀌지 않게 (money-1)
 */
export function carryDate(day: string, now: string, month?: string) {
  if (month && day.startsWith(`${month}-`)) return String(+day.slice(8));
  const short = day.slice(5);
  return parseDateInput(short, { now, latest: undatedLatest(now) }) === day ? short : day;
}

/** 시트 새 줄의 입력. carried: 날짜 칸이 앞 줄에서 남긴 날('YYYY-MM-DD')이고 아직 고치지 않았는지 */
export type NewDraft = SheetDraft & { carried?: boolean };
/**
 * 새 줄을 추가한 뒤의 새 줄 (date: 추가한 줄의 날짜): 같은 날 여러 건을 이어 쓰기 쉽게 날짜를 적었으면 그날만 남기고 비운다.
 * 남긴 날은 보는 기간을 바꿔도 그날로 추가되고, 칸에는 지금 보는 달에 맞춰 짧게 보인다 (draftDateText)
 */
export const carryDraft = (d: NewDraft, date: string): NewDraft =>
  d.date.trim() ? { ...EMPTY_DRAFT, date: date.slice(0, 10), carried: true } : { ...EMPTY_DRAFT };
/** 새 줄 날짜 칸의 글: 남긴 날이면 carryDate (month: 지금 일만 적은 날짜를 읽는 달), 적은 날짜는 그대로 */
export const draftDateText = (d: NewDraft, now: string, month: string) => (d.carried ? carryDate(d.date, now, month) : d.date);

/**
 * 포커스를 받은 칸의 글자를 다음 그림 때 모두 고른다 (클릭이 놓은 커서보다 늦게).
 * 그사이 다른 칸으로 옮겨 갔으면 그대로 둔다: select()는 포커스를 되가져와서, 한 프레임 안에 두 칸을 지나면 두 칸이 서로 포커스를 끝없이 뺏었다.
 * 그사이 글자를 치기 시작했어도(typed: 그 칸에 들어온 뒤 쳤는지) 그대로 둔다: 고르면 친 글자가 다음 글자에 지워진다
 */
export function selectSoon(el: HTMLInputElement, typed: { readonly current: boolean }, frame: (fn: () => void) => unknown = requestAnimationFrame) {
  frame(() => { if (el.ownerDocument.activeElement === el && !typed.current) el.select(); });
}

/** 날짜 칸에 '19일'만 써도 되는지: 한 달 안의 내역이거나, 달마다 경계 줄이 있을 때 */
export const dayOnlyFor = (list: readonly Tx[], monthMarks: boolean) =>
  monthMarks || new Set(list.map((t) => (t.date || '').slice(0, 7))).size <= 1;

/**
 * 달별 묶음. marks 가 아니면 한 묶음. ym 은 경계 줄에 쓸 달.
 * 날짜를 읽을 수 없거나('2026-13-01', '12/17') 없는 줄은 달로 묶지 않고 끝의 한 묶음 (ym '' → '날짜 확인 필요')
 */
export function monthGroups(list: readonly Tx[], marks: boolean): Array<{ ym: string | null; rows: Tx[] }> {
  if (!marks) return [{ ym: null, rows: [...list] }];
  const out: Array<{ ym: string | null; rows: Tx[] }> = [], bad: Tx[] = [];
  for (const t of list) {
    if (!isDataDate(t.date)) { bad.push(t); continue; }
    const ym = t.date.slice(0, 7);
    if (out.at(-1)?.ym !== ym) out.push({ ym, rows: [] });
    out.at(-1)!.rows.push(t);
  }
  if (bad.length) out.push({ ym: '', rows: bad });
  return out;
}

/** 시트 칸의 상태: 고치는 중인 글자(edit, orig 는 칸에 들어올 때의 원문), 저장 중인 값(pending), 저장하지 못한 값과 그 까닭(bad) */
export interface CellState {
  edit: { value: string; orig: string } | null;
  pending: string | null;
  bad: { value: string; error: string } | null;
}
export const CELL_IDLE: CellState = { edit: null, pending: null, bad: null };
/**
 * 저장된 줄이 바뀌었을 때(이 칸·다른 칸·편집 창·되돌리기·동기화)의 칸 상태: 저장 중인 값과 저장하지 못한 값은 버린다
 * (편집 창에서 고친 뒤에도 못 고친 값이 빨갛게 남지 않게, ui-1). 칸에 들어와 있지만 아직 치지 않았으면 새 원문을 보이고, 치던 글자는 그대로 둔다
 */
export function cellOnStored(s: CellState, orig: string, typed: boolean): CellState {
  if (!s.edit && s.pending == null && !s.bad) return s; // 바뀔 것이 없으면 그대로 (칸을 다시 그리지 않게)
  return { edit: s.edit && !typed ? { value: orig, orig } : s.edit, pending: null, bad: null };
}

/** 칸 하나 고치기 (applyCell). 환불 줄은 원래 결제를 찾아 넘긴다: 적립 되돌리기가 원래 비율대로였으면 새 금액으로 다시 계산 */
export function applyEdit(cfg: Config, t: Tx, col: SheetCol, value: string, find: (id: string) => Tx | null): CellResult {
  const orig = t.refundOf != null && t.refundOf !== '' ? find(String(t.refundOf)) ?? undefined : undefined;
  return applyCell(cfg, t, col, value, { orig });
}

/* ---------- 좁은 화면 ---------- */
const NARROW = '(width < 48rem)'; // Tailwind md 미만 (표가 가로로 밀리는 크기)
const subscribe = (fn: () => void) => {
  const m = matchMedia(NARROW);
  m.addEventListener('change', fn);
  return () => m.removeEventListener('change', fn);
};
export const useNarrow = () => useSyncExternalStore(subscribe, () => matchMedia(NARROW).matches, () => false);
