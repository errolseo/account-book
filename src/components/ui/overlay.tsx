// 대화상자 띄우기: openOverlay(close => <대화상자 />) 는 닫힐 때 값을 돌려주는 Promise 를 준다.
// (확인창·암호 입력·편집기처럼 이벤트 처리 중에 바로 열고 결과를 기다리는 흐름을 그대로 쓰기 위해)
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';

type Entry = { id: number; render: (close: (value?: unknown) => void) => ReactNode; resolve: (v: unknown) => void };

let entries: Entry[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export function openOverlay<T = void>(render: (close: (value?: T) => void) => ReactNode): Promise<T | undefined> {
  return new Promise((resolve) => {
    entries = [...entries, { id: ++seq, render: render as Entry['render'], resolve: resolve as Entry['resolve'] }];
    emit();
  });
}

interface OverlayState {
  /** 열려 있는지 (닫기 애니메이션 중에는 false) */
  open: boolean;
  /** 닫기 시작 (값은 openOverlay 의 Promise 로 전달) */
  close: (value?: unknown) => void;
  /** 닫기 애니메이션이 끝났을 때 */
  exited: () => void;
}
const OverlayContext = createContext<OverlayState | null>(null);
export const useOverlay = () => useContext(OverlayContext);

function OverlayItem({ entry }: { entry: Entry }) {
  const [state, setState] = useState<{ open: boolean; value: unknown }>({ open: true, value: undefined });
  const ctx: OverlayState = {
    open: state.open,
    close: (value) => setState((s) => (s.open ? { open: false, value } : s)),
    exited: () => {
      entries = entries.filter((e) => e.id !== entry.id);
      emit();
      entry.resolve(state.value);
    },
  };
  return <OverlayContext.Provider value={ctx}>{entry.render(ctx.close)}</OverlayContext.Provider>;
}

export function OverlayHost() {
  const list = useSyncExternalStore(subscribe, () => entries);
  return <>{list.map((e) => <OverlayItem key={e.id} entry={e} />)}</>;
}
