import { Meter as BaseMeter } from '@base-ui/react/meter';
import { cn } from './cn.ts';

/** 얇은 비율 막대 (Base UI Meter): 예산 사용률, 예상 잔액 비율 등 */
export function Meter({ value, max = 100, tone = 'accent', label, className }: { value: number; max?: number; tone?: 'accent' | 'warn' | 'crit' | 'good'; label?: string; className?: string }) {
  const color = { accent: 'bg-accent', warn: 'bg-warn', crit: 'bg-crit', good: 'bg-good' }[tone];
  const v = Math.max(0, Math.min(max, Number.isFinite(value) ? value : 0));
  return (
    <BaseMeter.Root value={v} max={max} aria-label={label} className={cn('block w-full', className)}>
      <BaseMeter.Track className="block h-1.5 overflow-hidden rounded-full [background:color-mix(in_srgb,var(--accent)_16%,var(--surface))]">
        <BaseMeter.Indicator className={cn('block h-full rounded-full transition-[width] duration-300', color)} />
      </BaseMeter.Track>
    </BaseMeter.Root>
  );
}
