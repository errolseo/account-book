import type { ComponentProps, ReactNode } from 'react';
import { Button as BaseButton } from '@base-ui/react/button';
import { cn } from './cn.ts';
import { Icon, type IconName } from '../Icon.tsx';

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'ghost' | 'ghost-danger' | 'link';
type Size = 'md' | 'sm';

const base =
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-semibold select-none transition-colors ' +
  'disabled:opacity-45 disabled:cursor-not-allowed data-disabled:opacity-45 data-disabled:cursor-not-allowed cursor-pointer';
const variants: Record<ButtonVariant, string> = {
  default: 'bg-surface text-ink border border-line hover:bg-surface-2 active:bg-surface-3',
  primary: 'bg-accent-fill text-white border border-transparent hover:bg-accent-hover', // 흰 글자 4.5:1 (index.css)
  danger: 'bg-crit-fill text-white border border-transparent hover:brightness-95',
  ghost: 'bg-transparent text-ink border border-transparent hover:bg-surface-2',
  'ghost-danger': 'bg-transparent text-crit-ink border border-transparent hover:bg-crit/10',
  link: 'bg-transparent text-accent-ink border-0 p-0 h-auto hover:underline underline-offset-2',
};
const sizes: Record<Size, string> = {
  md: 'h-[38px] px-3.5 rounded-[10px] text-[15px]',
  sm: 'h-8 px-2.5 rounded-[9px] text-[13px]',
};

export interface ButtonProps extends Omit<ComponentProps<typeof BaseButton>, 'className'> {
  variant?: ButtonVariant;
  size?: Size;
  icon?: IconName;
  className?: string;
  children?: ReactNode;
}

export function Button({ variant = 'default', size = 'md', icon, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <BaseButton type={type} className={cn(base, variants[variant], variant !== 'link' && sizes[size], className)} {...rest}>
      {icon && <Icon name={icon} className={size === 'sm' ? 'size-4' : undefined} />}
      {children}
    </BaseButton>
  );
}

export interface IconButtonProps extends Omit<ComponentProps<typeof BaseButton>, 'className' | 'children'> {
  icon: IconName;
  label: string;
  active?: boolean;
  size?: 'md' | 'sm';
  className?: string;
}

/** 아이콘만 있는 버튼. label 은 스크린리더용 이름이자 마우스를 올렸을 때 보이는 설명 */
export function IconButton({ icon, label, active, size = 'md', className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <BaseButton
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        'inline-grid place-items-center shrink-0 rounded-[10px] border-0 text-ink-2 cursor-pointer transition-colors',
        'hover:bg-surface-2 hover:text-ink disabled:opacity-30 disabled:cursor-default',
        size === 'sm' ? 'size-8' : 'size-9',
        active && 'bg-hidden/15 text-ink',
        className,
      )}
      {...rest}
    >
      <Icon name={icon} className={size === 'sm' ? 'size-4' : undefined} />
    </BaseButton>
  );
}
