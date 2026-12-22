import type { ReactNode } from 'react';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Toggle } from '@base-ui/react/toggle';
import { cn } from './cn.ts';
import { Icon, type IconName } from '../Icon.tsx';

export interface Segment<T extends string> { value: T; label: ReactNode; icon?: IconName; title?: string }

/** 여러 개 중 하나를 고르는 버튼 묶음 (Base UI ToggleGroup). 이미 고른 것을 다시 눌러도 해제되지 않는다 */
export function Segmented<T extends string>({ value, onChange, items, size = 'md', className, ...rest }: {
  value: T;
  onChange: (v: T) => void;
  items: Segment<T>[];
  size?: 'md' | 'sm';
  className?: string;
  'aria-label'?: string;
}) {
  return (
    <ToggleGroup
      value={[value]}
      onValueChange={(vals) => { const v = vals[0] as T | undefined; if (v && v !== value) onChange(v); }}
      aria-label={rest['aria-label']}
      className={cn('inline-flex shrink-0 gap-0.5 rounded-[11px] bg-surface-2 p-[3px]', className)}
    >
      {items.map((it) => (
        <Toggle
          key={it.value}
          value={it.value}
          title={it.title}
          className={cn(
            'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[8px] font-semibold whitespace-nowrap text-ink-2 transition-colors hover:text-ink',
            'data-pressed:bg-surface data-pressed:text-ink data-pressed:shadow-[0_1px_2px_rgba(0,0,0,.08),0_0_0_1px_var(--line)]',
            // 터치 화면의 작은 묶음은 보통 크기 높이로 (누르기 쉽게)
            size === 'sm' ? 'h-7 px-2.5 text-[13px] pointer-coarse:h-8 pointer-coarse:px-3' : 'h-8 px-3.5 text-[14px]',
          )}
        >
          {it.icon && <Icon name={it.icon} className="size-4" />}
          {it.label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
