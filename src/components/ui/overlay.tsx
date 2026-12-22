// 대화상자 띄우기: openOverlay(close => <대화상자 />) 는 닫힐 때 값을 돌려주는 Promise 를 준다.
// (확인창·암호 입력·편집기처럼 이벤트 처리 중에 바로 열고 결과를 기다리는 흐름을 그대로 쓰기 위해)
// 열린 창마다 history 항목을 하나 쌓아, 폰의 '뒤로'가 화면을 바꾸는 대신 맨 위 창을 닫게 한다 (backstack.ts).
import { createContext, memo, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { createBackStack } from './backstack.ts';

type Entry = {
  id: number;
  render: (close: (value?: unknown) => void) => ReactNode;
  resolve: (v: unknown) => void;
  /** false 면 닫히는 중 (애니메이션) */
  open: boolean;
  value?: unknown;
};

let entries: Entry[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** 뒤로 가기 등으로 닫으려 할 때 부를 함수 (Modal 이 작성 중 확인을 건다). 없으면 바로 닫는다 */
const dismissers = new Map<number, () => void>();
const openEntries = () => entries.filter((e) => e.open);

const backStack = typeof window === 'undefined' ? null : createBackStack(window.history, {
  open: () => openEntries().length,
  back: (n) => { for (const e of openEntries().slice(-n).reverse()) dismiss(e.id); },
});
backStack?.init();
let syncQueued = false;

function changed() {
  listeners.forEach((fn) => fn());
  // 같은 이벤트 안에서 닫고 열거나(복제) 닫고 이동하는(관련 내역) 경우를 한 번에 보고 맞춘다
  if (backStack && !syncQueued) {
    syncQueued = true;
    queueMicrotask(() => { syncQueued = false; backStack.sync(); });
  }
}
function close(id: number, value?: unknown) {
  if (!entries.some((e) => e.id === id && e.open)) return; // 이미 닫는 중: 처음 값을 쓴다
  entries = entries.map((e) => (e.id === id ? { ...e, open: false, value } : e));
  changed();
}
function exited(id: number) {
  const entry = entries.find((e) => e.id === id);
  if (!entry) return;
  entries = entries.filter((e) => e !== entry);
  dismissers.delete(id);
  changed();
  entry.resolve(entry.value);
}
function dismiss(id: number) {
  const fn = dismissers.get(id);
  if (fn) fn(); else close(id);
}

export function openOverlay<T = void>(render: (close: (value?: T) => void) => ReactNode): Promise<T | undefined> {
  return new Promise((resolve) => {
    entries = [...entries, { id: ++seq, render: render as Entry['render'], resolve: resolve as Entry['resolve'], open: true }];
    changed();
  });
}

/** 열려 있는 대화상자가 있는지 (단축키 등) */
export const hasOverlay = () => entries.some((e) => e.open);
/** 열려 있는 대화상자가 있는지 구독 (폰에서 알림을 대화상자 위쪽에 띄우기 등) */
export const useHasOverlay = () => useSyncExternalStore(subscribe, hasOverlay, () => false);

export interface OverlayState {
  /** 열려 있는지 (닫기 애니메이션 중에는 false) */
  open: boolean;
  /** 닫기 시작 (값은 openOverlay 의 Promise 로 전달) */
  close: (value?: unknown) => void;
  /** 닫기 애니메이션이 끝났을 때 */
  exited: () => void;
  /** 뒤로 가기로 닫을 때 대신 부를 함수 (null 이면 바로 닫는다) */
  setDismiss: (fn: (() => void) | null) => void;
}
const OverlayContext = createContext<OverlayState | null>(null);
export const useOverlay = () => useContext(OverlayContext);

const OverlayItem = memo(function OverlayItem({ entry }: { entry: Entry }) {
  const ctx = useMemo<OverlayState>(() => ({
    open: entry.open,
    close: (value) => close(entry.id, value),
    exited: () => exited(entry.id),
    setDismiss: (fn) => { if (fn) dismissers.set(entry.id, fn); else dismissers.delete(entry.id); },
  }), [entry]);
  return <OverlayContext.Provider value={ctx}>{entry.render(ctx.close)}</OverlayContext.Provider>;
});

export function OverlayHost() {
  const list = useSyncExternalStore(subscribe, () => entries);
  useEffect(() => {
    if (!backStack) return;
    const onPop = () => backStack.onPop();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return <>{list.map((e) => <OverlayItem key={e.id} entry={e} />)}</>;
}
