import type { ReactNode } from 'react';
import { cn } from './cn.ts';

export type ChipTone = 'default' | 'point' | 'earn' | 'hidden' | 'warn' | 'outline' | 'mono' | 'filter';
const tones: Record<ChipTone, string> = {
  default: 'bg-surface-2 text-ink-2',
  point: 'text-ink [background:color-mix(in_srgb,var(--c7)_13%,var(--surface))]',
  earn: 'text-good-ink [background:color-mix(in_srgb,var(--good)_13%,var(--surface))]',
  hidden: 'text-ink [background:color-mix(in_srgb,var(--hidden-tone)_16%,var(--surface))]',
  warn: 'text-ink [background:color-mix(in_srgb,var(--warn)_25%,var(--surface))]',
  outline: 'bg-transparent text-ink-2 ring-1 ring-inset ring-line',
  mono: 'bg-transparent text-ink-2 ring-1 ring-inset ring-line font-mono font-normal',
  filter: 'bg-accent-wash text-accent-ink h-7 text-[13px] pl-2.5 pr-1',
};

export function Chip({ tone = 'default', title, className, children }: { tone?: ChipTone; title?: string; className?: string; children: ReactNode }) {
  return (
    <span title={title} className={cn('inline-flex h-[22px] max-w-full items-center gap-1 overflow-hidden rounded-full px-2 text-xs font-medium whitespace-nowrap text-ellipsis', tones[tone], className)}>
      {children}
    </span>
  );
}

/** 누를 수 있는 알약 버튼 (빠른 분류 선택, 소분류 편집 등) */
export function ChipButton({ on, dashed, onClick, children, title }: { on?: boolean; dashed?: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        'inline-flex h-[30px] cursor-pointer items-center gap-1 rounded-full border px-3 text-[13px] transition-colors',
        on ? 'border-ink bg-ink text-surface' : 'border-line bg-surface hover:bg-surface-2',
        dashed && 'border-dashed text-accent-ink',
      )}
    >
      {children}
    </button>
  );
}
