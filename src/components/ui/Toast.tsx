// 알림 (Base UI Toast). toast() 는 React 밖(스토어 등)에서도 부를 수 있다.
// 폰에서 대화상자(아래에서 올라오는 시트)가 열려 있으면 알림을 위쪽에 띄워 입력 칸·버튼을 가리지 않는다.
import { useSyncExternalStore } from 'react';
import { Toast } from '@base-ui/react/toast';
import { cn } from './cn.ts';
import { useHasOverlay } from './overlay.tsx';
import { Icon } from '../Icon.tsx';

export const toastManager = Toast.createToastManager();

export type ToastKind = 'info' | 'warn' | 'error';

/** action: 알림 안의 버튼 (예: 되돌리기) */
export function toast(message: string, kind: ToastKind = 'info', { action }: { action?: { label: string; fn: () => void } } = {}) {
  let id = '';
  id = toastManager.add({
    title: message,
    type: kind,
    priority: kind === 'error' ? 'high' : 'low',
    timeout: action ? 7000 : kind === 'error' ? 6000 : 3200,
    actionProps: action ? { children: action.label, onClick: () => { toastManager.close(id); action.fn(); } } : undefined,
  });
}

/** 알림 자리: 'top' 화면 위(폰에서 대화상자가 열려 있을 때), 'above-fab' 새 내역 버튼(+) 위, 'bottom' 탭바 위 */
export type ToastSpot = 'top' | 'above-fab' | 'bottom';
export function toastSpot({ overlay, narrow, aboveFab }: { overlay: boolean; narrow: boolean; aboveFab: boolean }): ToastSpot {
  if (overlay && narrow) return 'top'; // 시트가 화면 아래를 차지한다
  return aboveFab && !overlay ? 'above-fab' : 'bottom';
}
/**
 * 알림 영역의 자리 (위쪽은 노치·상태 표시줄 아래, 아래쪽은 탭바·홈 표시줄 위).
 * 위쪽 알림은 오른쪽을 비워 둔다: 거의 전체 높이인 시트(편집 창 등)의 머리줄이 그 자리에 오고,
 * 머리줄 오른쪽 끝(48px)에 닫기(X)가 있다 (Modal). 제목은 잠깐 가려도 된다.
 */
export function viewportClass(spot: ToastSpot) {
  return cn(
    'fixed left-4 z-[60] mx-auto w-auto sm:left-auto sm:w-[380px]',
    spot === 'top' ? 'top-[calc(0.75rem+env(safe-area-inset-top))] right-[3.75rem]' : 'right-4 nav:right-6 nav:bottom-6',
    spot === 'above-fab' && 'bottom-[calc(140px+env(safe-area-inset-bottom))]',
    spot === 'bottom' && 'bottom-[calc(76px+env(safe-area-inset-bottom))]',
  );
}

/**
 * 알림 제목. 위쪽 알림은 오른쪽을 비워 좁으니 두 줄까지만 보인다: 긴 알림이 시트 머리줄 아래로 늘어나 칸·버튼을 가리지 않게.
 * 잘린 글도 DOM 에 그대로 있어 알림의 접근성 이름(aria-labelledby)은 전체 글이다
 */
export function toastTitleClass(spot: ToastSpot) {
  return cn('min-w-0 flex-1 text-[14px] leading-snug font-medium', spot === 'top' && 'line-clamp-2');
}

/** 대화상자가 아래 시트로 뜨는 넓이 (Modal: sm 미만) */
const NARROW = '(max-width: 639.98px)';
function useNarrow() {
  return useSyncExternalStore(
    (fn) => {
      const m = window.matchMedia(NARROW);
      m.addEventListener('change', fn);
      return () => m.removeEventListener('change', fn);
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  );
}

function ToastList({ spot }: { spot: ToastSpot }) {
  const { toasts } = Toast.useToastManager();
  const top = spot === 'top';
  return toasts.map((t) => (
    <Toast.Root
      key={t.id}
      toast={t}
      swipeDirection={top ? ['up', 'right'] : ['down', 'right']}
      className={cn(
        'absolute right-0 left-0 z-[calc(1000-var(--toast-index))] mx-auto w-full rounded-[12px] shadow-pop select-none',
        'bg-[var(--toast-bg)] text-[var(--toast-ink)]',
        'data-ending-style:opacity-0 data-limited:opacity-0',
        'h-[var(--toast-frontmost-height,var(--toast-height))] data-expanded:h-[var(--toast-height)]',
        '[transition:transform_0.45s_cubic-bezier(0.22,1,0.36,1),opacity_0.45s,height_0.15s]',
        'after:absolute after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-[""]',
        top
          ? [
            // 위에서 아래로 쌓는다
            '[--gap:0.6rem] [--offset-y:calc(var(--toast-offset-y)+calc(var(--toast-index)*var(--gap))+var(--toast-swipe-movement-y))]',
            'top-0 origin-top',
            '[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*0.6rem)))_scale(calc(max(0,1-(var(--toast-index)*0.06))))]',
            'data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]',
            'data-starting-style:[transform:translateY(-150%)]',
            '[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(-150%)]',
            'after:bottom-full',
          ].join(' ')
          : [
            // 아래에서 위로 쌓는다
            '[--gap:0.6rem] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))]',
            'bottom-0 origin-bottom',
            '[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*0.6rem)))_scale(calc(max(0,1-(var(--toast-index)*0.06))))]',
            'data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]',
            'data-starting-style:[transform:translateY(150%)]',
            '[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(150%)]',
            'after:top-full',
          ].join(' '),
      )}
    >
      <Toast.Content className="flex items-center gap-3 overflow-hidden px-4 py-3 transition-opacity duration-200 data-behind:opacity-0 data-expanded:opacity-100">
        {t.type === 'error' && <Icon name="alert" className="text-[var(--toast-crit)]" />}
        {t.type === 'warn' && <Icon name="info" className="text-[var(--toast-warn)]" />}
        <Toast.Title className={toastTitleClass(spot)} />
        <Toast.Action className="shrink-0 cursor-pointer rounded-[8px] px-2 py-1 text-[14px] font-bold text-[var(--toast-accent)] hover:bg-[var(--toast-hover)]" />
        <Toast.Close aria-label="닫기" className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[8px] opacity-60 hover:bg-[var(--toast-hover)] hover:opacity-100">
          <Icon name="x" className="size-4" />
        </Toast.Close>
      </Toast.Content>
    </Toast.Root>
  ));
}

/**
 * 알림 표시 영역. 좁은 화면에서는 아래 탭바 위에 뜨고, 새 내역 버튼(+)이 있으면 그 위에 뜬다 (aboveFab).
 * 좁은 화면에서 대화상자가 열려 있으면 화면 위쪽에 뜬다 (시트의 입력 칸·버튼을 가리지 않게)
 */
export function Toaster({ aboveFab = false }: { aboveFab?: boolean }) {
  const spot = toastSpot({ overlay: useHasOverlay(), narrow: useNarrow(), aboveFab });
  return (
    <Toast.Provider toastManager={toastManager} limit={3}>
      <Toast.Portal>
        <Toast.Viewport className={viewportClass(spot)}>
          <ToastList spot={spot} />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

export { Toast };
