// 차트 카드 (차트 ↔ 표 전환) 와 간단한 표
import type { ReactNode } from 'react';
import { Toggle } from '@base-ui/react/toggle';
import { useUI, setUI, getUI } from '../state/hooks.ts';
import { Card, CardHeader } from './ui/Card.tsx';
import { Icon } from './Icon.tsx';
import { cn } from './ui/cn.ts';

export interface Col { label: ReactNode; right?: boolean; className?: string }

/** 숫자 표. 값 열은 오른쪽 정렬 */
export function Table({ cols, rows, className }: { cols: Col[]; rows: Array<{ key: string; cells: ReactNode[]; className?: string }>; className?: string }) {
  return (
    <div className={cn('overflow-x-auto', className)}>
      <table className="w-full border-collapse text-[14px]">
        <thead>
          <tr>
            {cols.map((c, i) => (
              <th key={i} className={cn('border-b border-line px-2 py-2 text-left text-[12.5px] font-semibold whitespace-nowrap text-ink-2', c.right && 'text-right', c.className)}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={cn('border-b border-line/70 last:border-0', r.className)}>
              {r.cells.map((cell, i) => (
                <td key={i} className={cn('px-2 py-1.5', cols[i]?.right && 'num text-right whitespace-nowrap', cols[i]?.className)}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 차트 카드. table 을 주면 오른쪽 위에 '표' 전환 버튼이 생기고, 고른 보기는 기억된다.
 * 보여 줄 줄이 없으면 table 을 주지 않는다 (버튼이 빠져도 제목 줄 높이는 그대로).
 */
export function ChartCard({ id, title, sub, extra, chart, table, className }: {
  id: string; title: ReactNode; sub?: ReactNode; extra?: ReactNode; chart: ReactNode; table?: ReactNode; className?: string;
}) {
  const ui = useUI();
  const on = !!ui.tables?.[id];
  return (
    <Card className={className}>
      <CardHeader
        className="[&>h3]:min-h-7"
        title={title}
        sub={sub}
        actions={(
          <>
            {extra}
            {table && (
              <Toggle
                pressed={on}
                onPressedChange={(v) => setUI({ tables: { ...getUI().tables, [id]: v } })}
                title="표로 보기"
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border border-line px-2 text-[12.5px] font-semibold text-ink-2 hover:bg-surface-2 data-pressed:border-transparent data-pressed:bg-accent-wash data-pressed:text-accent-ink"
              >
                <Icon name="table" className="size-4" />표
              </Toggle>
            )}
          </>
        )}
      />
      {on && table ? table : chart}
    </Card>
  );
}
