import type { ReactNode } from 'react';
import { Select as BaseSelect } from '@base-ui/react/select';
import { cn } from './cn.ts';
import { Icon } from '../Icon.tsx';
import { triggerClass } from './Field.tsx';

export interface Option { value: string; label: ReactNode; hint?: ReactNode }
export interface OptionGroup { label: string; options: Option[] }

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options?: Option[];
  groups?: OptionGroup[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
  size?: 'md' | 'sm';
  /** 펼친 목록에 더할 클래스 (예: 높이) */
  popupClassName?: string;
}

/**
 * 선택 상자 (Base UI Select). 빈 문자열 = 선택 안 함.
 * 목록에 없는 값이 들어 있으면 '(목록에 없음)'으로 보여 준다 (예전 데이터 보존).
 */
export function Select({ value, onChange, options = [], groups, placeholder = '선택', className, popupClassName, disabled, size = 'md', ...rest }: SelectProps) {
  const all = groups ? groups.flatMap((g) => g.options) : options;
  const known = !value || all.some((o) => o.value === value);
  const items = [...all.map((o) => ({ value: o.value, label: o.label })), ...(known ? [] : [{ value, label: `${value} (목록에 없음)` }])];
  const item = (o: Option) => (
    <BaseSelect.Item
      key={o.value}
      value={o.value}
      className="grid cursor-default grid-cols-[1rem_1fr] items-center gap-2 rounded-[8px] py-2 pr-3 pl-2 text-[14px] outline-none select-none data-highlighted:bg-accent-wash data-highlighted:text-accent-ink"
    >
      <BaseSelect.ItemIndicator className="col-start-1"><Icon name="check" className="size-4" /></BaseSelect.ItemIndicator>
      <BaseSelect.ItemText className="col-start-2 min-w-0 truncate">{o.label}</BaseSelect.ItemText>
    </BaseSelect.Item>
  );
  return (
    <BaseSelect.Root items={items} value={value || null} onValueChange={(v) => onChange((v as string | null) ?? '')} disabled={disabled}>
      <BaseSelect.Trigger
        aria-label={rest['aria-label']}
        className={cn(triggerClass, 'flex cursor-pointer items-center justify-between gap-2 text-left', size === 'sm' && 'h-8 rounded-[9px] px-2.5 text-[13px]', className)}
      >
        <BaseSelect.Value className="min-w-0 truncate data-placeholder:text-ink-3" placeholder={placeholder} />
        <BaseSelect.Icon className="text-ink-3"><Icon name="down" className="size-4" /></BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner className="z-50 outline-none" sideOffset={4} alignItemWithTrigger={false}>
          <BaseSelect.Popup className={cn('max-h-[min(var(--available-height),420px)] min-w-[var(--anchor-width)] origin-[var(--transform-origin)] overflow-y-auto rounded-[12px] bg-surface p-1 text-ink shadow-pop ring-1 ring-line outline-none transition-[scale,opacity] duration-100 data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:opacity-0', popupClassName)}>
            <BaseSelect.List>
              {groups
                ? groups.filter((g) => g.options.length).map((g) => (
                  <BaseSelect.Group key={g.label} className="pb-1 last:pb-0">
                    <BaseSelect.GroupLabel className="px-2 pt-2 pb-1 text-xs font-semibold text-ink-3 select-none">{g.label}</BaseSelect.GroupLabel>
                    {g.options.map(item)}
                  </BaseSelect.Group>
                ))
                : options.map(item)}
              {!known && item({ value, label: `${value} (목록에 없음)` })}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
