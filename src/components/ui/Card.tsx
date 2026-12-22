import type { ReactNode } from 'react';
import { cn } from './cn.ts';
import { Icon, type IconName } from '../Icon.tsx';

export function Card({ className, children, id }: { className?: string; children: ReactNode; id?: string }) {
  return <section id={id} className={cn('card-surface p-5 min-w-0', className)}>{children}</section>;
}

/**
 * 카드 제목 줄. 버튼(actions)은 늘 오른쪽 위에 두고 줄바꿈되지 않는다.
 * 설명(sub)은 좁은 화면에서는 제목 아래 줄, sm 이상에서는 제목 옆에 온다.
 */
export function CardHeader({ title, icon, sub, actions, className }: { title: ReactNode; icon?: IconName; sub?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header className={cn('mb-3.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 sm:grid-cols-[auto_minmax(0,1fr)_auto]', className)}>
      <h3 className="col-start-1 row-start-1 flex min-w-0 items-center gap-2 text-base font-bold">{icon && <Icon name={icon} />}{title}</h3>
      {sub && <span className="col-span-2 row-start-2 text-[13px] text-ink-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">{sub}</span>}
      {actions && <div className="col-start-2 row-start-1 flex items-center justify-end gap-2.5 sm:col-start-3">{actions}</div>}
    </header>
  );
}

/** 요약 숫자 타일 */
export function Tile({ label, value, sub, icon, onClick, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; icon?: IconName; onClick?: () => void; className?: string }) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink-2">{icon && <Icon name={icon} className="size-4" />}{label}</span>
      <span className="truncate text-[21px] font-bold tracking-[-0.02em] num">{value}</span>
      {sub != null && sub !== '' && <span className="truncate text-[12.5px] text-ink-2">{sub}</span>}
    </>
  );
  const cls = cn('card-surface flex min-w-0 flex-col gap-0.5 px-4 py-3.5 text-left', className);
  return onClick
    ? <button type="button" onClick={onClick} className={cn(cls, 'cursor-pointer transition-colors hover:bg-surface-2')}>{body}</button>
    : <div className={cls}>{body}</div>;
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center text-ink-2">
      <p className="max-w-md">{children}</p>
      {action && <div className="flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

export function Notice({ children, tone = 'warn' }: { children: ReactNode; tone?: 'warn' | 'info' }) {
  return (
    <div className={cn('card-surface flex gap-3 p-4', tone === 'warn' ? 'bg-warn/12' : 'bg-accent-wash')}>
      <Icon name={tone === 'warn' ? 'alert' : 'info'} className="mt-0.5" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
