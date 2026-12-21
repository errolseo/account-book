import { useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { cn } from './cn.ts';
import { IconButton, Button } from './Button.tsx';
import { Field, Input } from './Field.tsx';
import { openOverlay, useOverlay } from './overlay.tsx';

type Size = 'sm' | 'md' | 'lg' | 'xl';
const widths: Record<Size, string> = { sm: 'sm:w-[min(420px,calc(100vw-2rem))]', md: 'sm:w-[min(600px,calc(100vw-2rem))]', lg: 'sm:w-[min(760px,calc(100vw-2rem))]', xl: 'sm:w-[min(980px,calc(100vw-2rem))]' };

export interface ModalProps {
  title: ReactNode;
  children: ReactNode;
  /** 아래에 고정되는 버튼 줄 */
  footer?: ReactNode;
  size?: Size;
  /** 바깥을 눌러도 닫히지 않게 (입력 중인 내용이 많을 때) */
  keepOnOutside?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  /** 내용 전체를 form 으로 감싼다 (Enter 로 제출) */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
}

/**
 * openOverlay 안에서 쓰는 대화상자. 넓은 화면에서는 가운데, 좁은 화면에서는 아래에서 올라오는 시트.
 * 내용이 길면 대화상자 안에서만 스크롤된다.
 */
export function Modal({ title, children, footer, size = 'md', keepOnOutside, initialFocus, onSubmit }: ModalProps) {
  const ov = useOverlay();
  if (!ov) throw new Error('Modal 은 openOverlay 안에서만 쓸 수 있습니다');
  const body = (
    <>
      <header className="flex items-center gap-2 px-5 pt-4 pb-2 sm:px-6">
        <Dialog.Title className="min-w-0 flex-1 truncate text-[17px] font-bold">{title}</Dialog.Title>
        <IconButton icon="x" label="닫기" onClick={() => ov.close()} className="-mr-2" />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4 sm:px-6">{children}</div>
      {footer && <footer className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3 sm:px-6">{footer}</footer>}
    </>
  );
  return (
    <Dialog.Root
      open={ov.open}
      onOpenChange={(open, details) => {
        if (open) return;
        if (keepOnOutside && details.reason === 'outside-press') return;
        ov.close();
      }}
      onOpenChangeComplete={(open) => { if (!open) ov.exited(); }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/30 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 dark:bg-black/60" />
        <Dialog.Viewport className="fixed inset-0 z-40 flex items-end justify-center sm:items-center sm:p-4">
          <Dialog.Popup
            initialFocus={initialFocus}
            className={cn(
              'relative flex max-h-[calc(100dvh-1rem)] w-full flex-col bg-surface text-ink shadow-pop outline-none ring-1 ring-line',
              'rounded-t-[18px] sm:max-h-[calc(100dvh-2rem)] sm:rounded-[18px]',
              'transition-[transform,opacity] duration-150 ease-out data-starting-style:translate-y-4 data-starting-style:opacity-0 data-ending-style:translate-y-4 data-ending-style:opacity-0',
              'sm:data-starting-style:translate-y-0 sm:data-starting-style:scale-[0.98] sm:data-ending-style:translate-y-0 sm:data-ending-style:scale-[0.98]',
              widths[size],
            )}
          >
            {onSubmit
              ? <form className="flex min-h-0 flex-1 flex-col" noValidate autoComplete="off" onSubmit={(e) => { e.preventDefault(); onSubmit(e); }}>{body}</form>
              : body}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 대화상자 안의 오류 문구 */
export function FormError({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="mt-3 rounded-[10px] bg-crit/10 px-3 py-2 text-sm whitespace-pre-line text-crit-ink">{children}</p>;
}

/* ---------- 확인창 ---------- */
export function confirmDialog({ title = '확인', message, ok = '확인', cancel = '취소', danger = false }: { title?: string; message: ReactNode; ok?: string; cancel?: string; danger?: boolean }) {
  return openOverlay<boolean>((close) => <ConfirmBody title={title} message={message} ok={ok} cancel={cancel} danger={danger} close={close} />).then((v) => !!v);
}
function ConfirmBody({ title, message, ok, cancel, danger, close }: { title: string; message: ReactNode; ok: string; cancel: string; danger: boolean; close: (v?: boolean) => void }) {
  const okRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title={title}
      size="sm"
      initialFocus={okRef}
      footer={<><span className="flex-1" /><Button onClick={() => close(false)}>{cancel}</Button><Button ref={okRef} variant={danger ? 'danger' : 'primary'} onClick={() => close(true)}>{ok}</Button></>}
    >
      <div className="whitespace-pre-line">{message}</div>
    </Modal>
  );
}

/* ---------- 암호 입력 ---------- */
/** 암호 입력 창. confirm: 두 번 입력 확인. onSubmit 이 실패하면 창에 오류를 보이고 다시 받는다 */
export function askPassword(opts: { title: string; message?: string; confirm?: boolean; submit?: string; onSubmit?: (pw: string) => unknown }) {
  return openOverlay<string>((close) => <PasswordBody {...opts} close={close} />);
}
function PasswordBody({ title, message = '', confirm = false, submit = '확인', onSubmit, close }: { title: string; message?: string; confirm?: boolean; submit?: string; onSubmit?: (pw: string) => unknown; close: (v?: string) => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const go = async () => {
    if (!pw) { setErr('암호를 입력하세요'); return; }
    if (confirm && pw !== pw2) { setErr('두 암호가 다릅니다'); return; }
    setBusy(true);
    setErr('');
    try {
      await onSubmit?.(pw);
      close(pw);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
      ref.current?.select();
    }
  };
  return (
    <Modal
      title={title}
      size="sm"
      initialFocus={ref}
      onSubmit={go}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? '확인 중…' : submit}</Button></>}
    >
      {message && <p className="mb-3 text-[13px] whitespace-pre-line text-ink-2">{message}</p>}
      <div className="flex flex-col gap-3">
        <Field label="암호"><Input ref={ref} type="password" value={pw} onValueChange={setPw} autoComplete={confirm ? 'new-password' : 'current-password'} /></Field>
        {confirm && <Field label="암호 확인"><Input type="password" value={pw2} onValueChange={setPw2} autoComplete="new-password" /></Field>}
      </div>
      <FormError>{err}</FormError>
    </Modal>
  );
}
