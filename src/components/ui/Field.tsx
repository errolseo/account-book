import type { ComponentProps, ReactNode } from 'react';
import { Field as BaseField } from '@base-ui/react/field';
import { Input as BaseInput } from '@base-ui/react/input';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { cn } from './cn.ts';
import { Icon } from '../Icon.tsx';

const controlBase =
  'h-10 w-full min-w-0 rounded-[10px] border border-line bg-surface px-3 text-[15px] text-ink outline-none transition-[border-color,box-shadow] ' +
  'placeholder:text-ink-3 disabled:opacity-60 [&[readonly]]:bg-surface-2 data-invalid:border-crit';
/**
 * 글자 입력칸. 터치·좁은 화면에서는 16px: iOS 는 그보다 작은 칸을 누르면 화면을 확대한다.
 * (뒤에 오는 text-[13px] 같은 크기보다 이 미디어 변형이 우선한다)
 */
export const controlClass = `${controlBase} focus:border-accent focus:ring-3 focus:ring-accent/20 max-sm:text-[16px] pointer-coarse:text-[16px]`;
/** 선택 상자 단추: 키보드로 왔을 때만 테두리 강조 (마우스로 고른 뒤 파란 테두리가 남지 않게) */
export const triggerClass = `${controlBase} focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent/20`;

/** 이름표 + 입력칸 (Base UI Field 가 label 과 입력칸을 연결한다) */
export function Field({ label, hint, className, children }: { label: ReactNode; hint?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <BaseField.Root className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <BaseField.Label className="text-[13px] font-semibold text-ink-2">{label}</BaseField.Label>
      {children}
      {hint && <BaseField.Description className="text-xs text-ink-2">{hint}</BaseField.Description>}
    </BaseField.Root>
  );
}

export function Input({ className, ...rest }: ComponentProps<typeof BaseInput>) {
  return <BaseInput className={cn(controlClass, className as string)} {...rest} />;
}

export function Textarea({ className, ...rest }: ComponentProps<'textarea'>) {
  return <BaseField.Control render={<textarea />} className={cn(controlClass, 'h-auto py-2 leading-relaxed', className)} {...(rest as object)} />;
}

/** 묶음 이름표 (결제·적립처럼 여러 줄로 된 입력) */
export function FieldGroup({ legend, className, children }: { legend: ReactNode; className?: string; children: ReactNode }) {
  return (
    <fieldset className={cn('flex min-w-0 flex-col gap-2', className)}>
      <legend className="mb-1.5 text-[13px] font-semibold text-ink-2">{legend}</legend>
      {children}
    </fieldset>
  );
}

export function Checkbox({ checked, onCheckedChange, children, className }: { checked: boolean; onCheckedChange: (v: boolean) => void; children: ReactNode; className?: string }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-2.5 text-[14px]', className)}>
      <BaseCheckbox.Root
        checked={checked}
        onCheckedChange={(v) => onCheckedChange(!!v)}
        className="mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border border-axis bg-surface transition-colors data-checked:border-accent data-checked:bg-accent"
      >
        <BaseCheckbox.Indicator className="text-white data-unchecked:hidden"><Icon name="check" className="size-3.5" /></BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
      <span className="min-w-0">{children}</span>
    </label>
  );
}

export function Switch({ checked, onCheckedChange, children, disabled }: { checked: boolean; onCheckedChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn('flex cursor-pointer items-center gap-3 text-[14px]', disabled && 'cursor-not-allowed opacity-50')}>
      <BaseSwitch.Root
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        className="relative inline-flex h-6 w-10 shrink-0 rounded-full bg-surface-3 p-0.5 transition-colors data-checked:bg-accent"
      >
        <BaseSwitch.Thumb className="size-5 rounded-full bg-white shadow transition-transform data-checked:translate-x-4" />
      </BaseSwitch.Root>
      <span className="min-w-0">{children}</span>
    </label>
  );
}
