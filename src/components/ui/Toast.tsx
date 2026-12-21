// 알림 (Base UI Toast). toast() 는 React 밖(스토어 등)에서도 부를 수 있다.
import { Toast } from '@base-ui/react/toast';
import { cn } from './cn.ts';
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

function ToastList() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((t) => (
    <Toast.Root
      key={t.id}
      toast={t}
      className={cn(
        '[--gap:0.6rem] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))]',
        'absolute right-0 bottom-0 left-0 z-[calc(1000-var(--toast-index))] mx-auto w-full origin-bottom rounded-[12px] shadow-pop select-none',
        'bg-ink text-surface',
        '[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*0.6rem)))_scale(calc(max(0,1-(var(--toast-index)*0.06))))]',
        'data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]',
        'data-starting-style:[transform:translateY(150%)] data-ending-style:opacity-0 data-limited:opacity-0',
        '[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(150%)]',
        'h-[var(--toast-frontmost-height,var(--toast-height))] data-expanded:h-[var(--toast-height)]',
        '[transition:transform_0.45s_cubic-bezier(0.22,1,0.36,1),opacity_0.45s,height_0.15s]',
        'after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-[""]',
      )}
    >
      <Toast.Content className="flex items-center gap-3 overflow-hidden px-4 py-3 transition-opacity duration-200 data-behind:opacity-0 data-expanded:opacity-100">
        {t.type === 'error' && <Icon name="alert" className="text-[#ff8a8a]" />}
        {t.type === 'warn' && <Icon name="info" className="text-warn" />}
        <Toast.Title className="min-w-0 flex-1 text-[14px] leading-snug font-medium" />
        <Toast.Action className="shrink-0 cursor-pointer rounded-[8px] px-2 py-1 text-[14px] font-bold text-[#9dc8f7] hover:bg-white/10" />
        <Toast.Close aria-label="닫기" className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[8px] opacity-60 hover:bg-white/10 hover:opacity-100">
          <Icon name="x" className="size-4" />
        </Toast.Close>
      </Toast.Content>
    </Toast.Root>
  ));
}

/** 알림 표시 영역. 좁은 화면에서는 아래 탭바 위에 뜬다 */
export function Toaster() {
  return (
    <Toast.Provider toastManager={toastManager} limit={3}>
      <Toast.Portal>
        <Toast.Viewport className="fixed right-4 bottom-[calc(76px+env(safe-area-inset-bottom))] left-4 z-[60] mx-auto w-auto sm:left-auto sm:w-[380px] nav:right-6 nav:bottom-6">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

export { Toast };
