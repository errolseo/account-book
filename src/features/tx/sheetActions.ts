// 시트·붙여넣기 창이 함께 쓰는 동작: 되돌리기 알림, 줄 잠깐 표시, 줄 삭제(되돌리기 알림)
import { useSyncExternalStore } from 'react';
import { store, CHANGING_PASSWORD } from '../../lib/store.ts';
import type { Tx } from '../../lib/types.ts';
import { toast, toastManager } from '../../components/ui/Toast.tsx';
import { sheetHistory, type Step, type UndoResult } from './sheetUndo.ts';

/* ---------- 줄 잠깐 표시 (추가·되살린 줄) ---------- */
let flashId: string | null = null;
const subs = new Set<() => void>();
const ping = () => subs.forEach((fn) => fn());
export function flashRow(id: string) {
  flashId = id;
  ping();
  setTimeout(() => { if (flashId === id) { flashId = null; ping(); } }, 1600);
}
export const useFlash = () => useSyncExternalStore((fn) => { subs.add(fn); return () => { subs.delete(fn); }; }, () => flashId);

/* ---------- 되돌리기 ---------- */
let lastNote = '';
/** 되돌리기 결과는 한 줄만: 연달아 누르면 앞 알림을 닫고 새로 띄운다 */
function note(message: string) {
  if (lastNote) toastManager.close(lastNote);
  lastNote = toastManager.add({ title: message, type: 'info', priority: 'low', timeout: 2400 });
}

/** 결과 알리기. quiet: 알림의 '되돌리기'를 누른 경우처럼 무엇을 했는지 이미 보이면 줄 표시만 */
function report(r: UndoResult | null, kind: 'undo' | 'redo', quiet = false) {
  if (!r) return; // 되돌릴 것이 없으면 조용히
  if (!r.done) {
    toast(`그사이 바뀐 내역이라 ${kind === 'undo' ? '되돌리지' : '다시 하지'} 않았어요`, 'warn');
    return;
  }
  if (r.id) flashRow(r.id);
  if (quiet) return;
  const what = r.done < r.total ? `${r.step.label} 중 ${r.done}건` : r.step.label;
  note(`${kind === 'undo' ? '되돌렸어요' : '다시 했어요'}: ${what}`);
}
/** retry: 알림의 '되돌리기'처럼 다시 누를 곳이 없을 때, 암호를 바꾸는 중이라 거절되면 오류 알림에 다시 할 단추를 단다 (단계는 남아 있다) */
function attempt(fn: () => UndoResult | null, kind: 'undo' | 'redo', quiet = false, retry?: () => void) {
  try {
    report(fn(), kind, quiet);
  } catch (e) {
    const msg = (e as Error).message;
    toast(`${kind === 'undo' ? '되돌리지' : '다시 하지'} 못했어요: ${msg}`, 'error', retry && msg === CHANGING_PASSWORD ? { action: { label: '되돌리기', fn: retry } } : {});
  }
}
/** Ctrl/⌘+Z, Ctrl/⌘+Shift+Z */
export const runUndo = (kind: 'undo' | 'redo') => attempt(() => (kind === 'undo' ? sheetHistory.undo() : sheetHistory.redo()), kind);
/** 알림의 '되돌리기' */
export const undoNow = (step: Step): void => attempt(() => sheetHistory.undoStep(step), 'undo', true, () => undoNow(step));

/** 줄 삭제: 알림의 '되돌리기'와 Ctrl/⌘+Z 로 되살린다 */
export function deleteRow(t: Tx, name: string) {
  const saved = store.deleteTx(t.id);
  if (!saved) return;
  const step = sheetHistory.deleted(saved, name);
  toast('삭제했습니다', 'info', { action: { label: '되돌리기', fn: () => undoNow(step) } });
}
