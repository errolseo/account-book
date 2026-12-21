// 통계: 연간 월별 누적, 분류×월 표, 가게·소분류·결제수단 순위
import { useMemo, type ReactNode } from 'react';
import { won, num, pct, compact, fmtMonth } from '../../lib/util.ts';
import { aggregate, monthlySeries, type MonthRow } from '../../lib/analytics.ts';
import { UNCAT } from '../../lib/model.ts';
import type { Category } from '../../lib/types.ts';
import { useStore, useUI, setUI, go } from '../../state/hooks.ts';
import { Card, CardHeader, Tile } from '../../components/ui/Card.tsx';
import { IconButton } from '../../components/ui/Button.tsx';
import { cn, catColor } from '../../components/ui/cn.ts';
import type { TipData } from '../../components/ui/Tip.tsx';
import { ChartCard, Table } from '../../components/ChartCard.tsx';
import { ColumnChart, RankList, type RankItem } from '../../components/charts.tsx';

export function Stats() {
  const { store, version } = useStore();
  const ui = useUI();
  const year = ui.month.slice(0, 4);
  const cfg = store.config;
  const { series, A } = useMemo(() => {
    const txs = store.viewTxs();
    return { series: monthlySeries(cfg, txs, `${year}-12`, 12), A: aggregate(cfg, txs, { from: `${year}-01-01`, to: `${year}-12-31` }) };
  }, [version, year]);

  const months = series.filter((r) => r.total > 0);
  const best = [...series].sort((a, b) => b.total - a.total)[0];
  // 분류 순서 = 설정 순서 (색은 분류에 고정)
  const majors: Category[] = [...cfg.categories];
  if (A.byMajor.has(UNCAT.name)) majors.push(UNCAT);
  const present = majors.filter((m) => A.byMajor.has(m.name));
  const items = series.map((r) => ({
    key: r.ym,
    label: `${+r.ym.slice(5)}월`,
    value: r.total,
    segments: present.map((m) => ({ value: r.byMajor.get(m.name) || 0, color: m.color ?? 0 })),
    tip: {
      t: fmtMonth(r.ym),
      r: [
        [won(r.total), '합계'],
        ...present.map((m) => [r.byMajor.get(m.name) || 0, m] as const).filter(([v]) => v > 0).sort((a, b) => b[0] - a[0]).slice(0, 6)
          .map(([v, m]) => [won(v), m.name, m.color ?? 0] as [string, string, number]),
      ],
    } as TipData,
  }));
  const legend = (
    <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
      {present.map((m) => <li key={m.name} className="flex items-center gap-1.5"><i className="size-2.5 rounded-[3px]" style={{ background: catColor(m.color ?? 0) }} />{m.name}</li>)}
    </ul>
  );
  const pivot = <Pivot series={series} present={present} totals={(name) => A.byMajor.get(name)?.total || 0} total={A.total} />;
  const rank = (m: Map<string, number>): RankItem[] => [...m].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  const stores = rank(A.byStore), subs = rank(A.bySub), methods = rank(A.byMethod);
  const listTable = (rows: RankItem[]) => (
    <Table cols={[{ label: '이름' }, { label: '금액', right: true }, { label: '비중', right: true }]} rows={rows.map((r) => ({ key: r.name, cells: [r.name, won(r.value), pct(r.value / (A.total || 1), 1)] }))} />
  );
  const shiftYear = (k: number) => setUI({ month: `${+year + k}-${ui.month.slice(5, 7)}` });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-center gap-2">
        <IconButton icon="left" label="이전 해" onClick={() => shiftYear(-1)} />
        <h2 className="min-w-[6rem] text-center text-[20px] font-bold">{year}년</h2>
        <IconButton icon="right" label="다음 해" onClick={() => shiftYear(1)} />
      </div>
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="연간 지출" value={won(A.total)} sub={`${num(A.count)}건`} />
        <Tile label="월평균" value={won(months.length ? A.total / months.length : 0)} sub={`지출 있는 ${months.length}개월 기준`} />
        <Tile label="가장 많이 쓴 달" value={best && best.total ? fmtMonth(best.ym) : '—'} sub={best && best.total ? won(best.total) : ''} />
        {A.incomeCount > 0 && <Tile label="연간 수입" value={won(A.income)} sub={`수입 − 지출 ${won(A.income - A.total)}`} />}
      </section>
      <ChartCard
        id="st-month"
        title="월별 지출 (분류별 누적)"
        chart={<><ColumnChart items={items} stacked height={220} onPick={(k) => { setUI({ month: k }); go('#/dashboard'); }} />{legend}</>}
        table={pivot}
      />
      <Card>
        <CardHeader title="분류 × 월" sub="진할수록 많이 씀" />
        {pivot}
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <ChartCard id="st-store" title="가게 TOP 15" chart={<RankList items={stores} limit={15} />} table={listTable(stores.slice(0, 50))} />
        <ChartCard id="st-sub" title="소분류 TOP 15" chart={<RankList items={subs} limit={15} />} table={listTable(subs)} />
        <ChartCard id="st-method" title="결제수단" chart={<RankList items={methods} limit={15} />} table={listTable(methods)} />
      </div>
    </div>
  );
}

function Pivot({ series, present, totals, total }: { series: MonthRow[]; present: Category[]; totals: (name: string) => number; total: number }) {
  const maxCell = Math.max(1, ...series.flatMap((r) => [...r.byMajor.values()]));
  const th = 'border-b border-line px-2 py-2 text-right text-[12.5px] font-semibold whitespace-nowrap text-ink-2';
  const cell = (children: ReactNode, key: string | number, alpha = 0) => (
    <td key={key} className="num px-2 py-1.5 text-right whitespace-nowrap" style={alpha ? { background: `color-mix(in srgb, var(--accent) ${alpha.toFixed(0)}%, transparent)` } : undefined}>{children}</td>
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr>
            <th className={cn(th, 'text-left')}>분류</th>
            {series.map((r) => <th key={r.ym} className={th}>{+r.ym.slice(5)}월</th>)}
            <th className={th}>합계</th>
          </tr>
        </thead>
        <tbody>
          {present.map((m) => (
            <tr key={m.name} className="border-b border-line/60">
              <th scope="row" className="px-2 py-1.5 text-left font-medium whitespace-nowrap">
                <i className="mr-1.5 inline-block size-2.5 rounded-[3px]" style={{ background: catColor(m.color ?? 0) }} />{m.name}
              </th>
              {series.map((r) => { const v = r.byMajor.get(m.name) || 0; return cell(v ? compact(v) : '', r.ym, (v / maxCell) * 55); })}
              {cell(<b>{compact(totals(m.name))}</b>, 'sum')}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-line">
            <th className="px-2 py-1.5 text-left">합계</th>
            {series.map((r) => cell(<b>{r.total ? compact(r.total) : ''}</b>, r.ym))}
            {cell(<b>{compact(total)}</b>, 'sum')}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
