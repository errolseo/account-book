// 위쪽 바의 기간 선택: 연도 + 월(맨 위 '전체' = 그 해 전체)
import { useMemo } from 'react';
import { pad, todayStr } from '../lib/util.ts';
import { periodOf, yearOptions } from '../lib/period.ts';
import { useStore, useUI, setUI } from '../state/hooks.ts';
import { Select } from './ui/Select.tsx';

const ALL = 'all';
const MONTHS = [{ value: ALL, label: '전체' }, ...Array.from({ length: 12 }, (_, i) => ({ value: pad(i + 1), label: `${i + 1}월` }))];

export function PeriodPicker({ className }: { className?: string }) {
  const { store, version } = useStore();
  const p = periodOf(useUI().period);
  const years = useMemo(
    () => yearOptions(store.data.txs.map((t) => t.date), todayStr(), p.year).map((y) => ({ value: y, label: `${+y}년` })),
    [version, p.year],
  );
  const set = (period: string) => setUI({ period, txLimit: 300 });
  return (
    <div role="group" aria-label="기간" className={className ? `flex items-center gap-1.5 ${className}` : 'flex items-center gap-1.5'}>
      <Select
        value={p.year}
        onChange={(y) => y && set(p.ym ? `${y}-${p.ym.slice(5, 7)}` : y)}
        options={years}
        aria-label="연도"
        className="h-9 w-[6.75rem] font-semibold"
      />
      <Select
        value={p.ym ? p.ym.slice(5, 7) : ALL}
        onChange={(m) => m && set(m === ALL ? p.year : `${p.year}-${m}`)}
        options={MONTHS}
        aria-label="월"
        className="h-9 w-[5.5rem] font-semibold"
        popupClassName="max-h-[min(var(--available-height),520px)]" // 전체 + 12개월이 스크롤 없이 보이게
      />
    </div>
  );
}
