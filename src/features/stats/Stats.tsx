// 통계: 위쪽 바에서 고른 기간으로 본다. 합계·차트·순위는 오늘까지 (오늘 뒤 날짜의 지출은 지출 타일에 '예정'으로만)
//   연도 전체 — 월별 누적(표: 분류×월), 가게·소분류·결제수단 순위
//   한 달     — 일별 누적, 분류별(표: 분류×주), 지난달(같은 기간) 대비, 같은 순위
// 지출이 없는 기간은 타일 아래 빈 카드 하나만
import { useMemo, type ReactNode } from 'react';
import { won, num, pct, compact, fmtMonth, fmtDay } from '../../lib/util.ts';
import { dailySeries, periodStats, type Aggregate, type MonthRow } from '../../lib/analytics.ts';
import type { Period } from '../../lib/period.ts';
import type { Category, Config } from '../../lib/types.ts';
import { useData, usePeriod, setUI, go } from '../../state/hooks.ts';
import { Card, Tile, Empty } from '../../components/ui/Card.tsx';
import { cn, catColor, type CatColor } from '../../components/ui/cn.ts';
import type { TipData } from '../../components/ui/Tip.tsx';
import { ChartCard, Table } from '../../components/ChartCard.tsx';
import { ColumnChart, RankList, presentMajors, monthlyTrend, type ColumnItem, type RankItem } from '../../components/charts.tsx';

export function Stats() {
  const period = usePeriod();
  return period.ym ? <MonthStats period={period} /> : <YearStats period={period} />;
}

/** 표·막대의 한 열 (한 달 또는 한 주·하루) */
export interface Col { key: string; label: string; total: number; byMajor: Map<string, number> }

/* ---------- 연도 전체 ---------- */
function YearStats({ period }: { period: Period }) {
  const { store, version } = useData();
  const cfg = store.config;
  const today = store.ledger.today;
  const { st, series, avg } = useMemo(() => {
    const txs = store.viewTxs();
    return { st: periodStats(cfg, txs, period, today), ...monthlyTrend(cfg, txs, `${period.year}-12`, today) };
  }, [version, period.key, today]);
  const { A, planned, el } = st;

  const best = series.reduce<MonthRow | null>((b, r) => (r.total > (b?.total ?? 0) ? r : b), null);
  const present = presentMajors(cfg, A);
  const cols: Col[] = series.map((r) => ({ key: r.ym, label: `${+r.ym.slice(5)}월`, total: r.total, byMajor: r.byMajor }));
  const items = columnItems(cols, present, (c) => fmtMonth(c.key));

  return (
    <div className="flex flex-col gap-4">
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="연간 지출" value={won(A.total)} sub={countSub(A, planned)} />
        <Tile label="월평균" value={avg.avg != null ? won(avg.avg) : '—'} sub={avg.avg != null ? `완료된 ${avg.months}개월 평균` : ''} />
        <Tile label="가장 많이 쓴 달" value={best ? fmtMonth(best.ym) : '—'} sub={best ? won(best.total) : ''} />
        <IncomeTile label="연간 수입" A={A} />
      </section>
      {A.count ? (
        <>
          <ChartCard
            id="st-month"
            title="월별 지출 (분류별 누적)"
            sub="막대를 누르면 그 달의 통계"
            chart={<><ColumnChart items={items} stacked height={220} onPick={(k) => setUI({ period: k })} />{legend(present)}</>}
            table={<Pivot cols={cols} present={present} A={A} />}
          />
          <Ranks cfg={cfg} A={A} />
        </>
      ) : <NoSpending period={period} future={el.future} />}
    </div>
  );
}

/* ---------- 한 달 ---------- */
function MonthStats({ period }: { period: Period }) {
  const { store, version } = useData();
  const cfg = store.config;
  const today = store.ledger.today;
  const ym = period.ym!;
  const { st, days } = useMemo(() => {
    const txs = store.viewTxs();
    return { st: periodStats(cfg, txs, period, today), days: dailySeries(cfg, txs.filter((t) => (t.date || '').slice(0, 10) <= today), ym) };
  }, [version, ym, today]);
  const { A, P, prev, planned, el, compare } = st;

  const present = presentMajors(cfg, A);
  const delta = A.total - P.total;
  // 날짜 눈금은 1일과 5일 간격만 (막대 이름에는 날짜를 다 넣는다)
  const dayCols: Col[] = days.map((r) => {
    const n = +r.date.slice(8, 10);
    return { key: r.date, label: n === 1 || n % 5 === 0 ? String(n) : '', total: r.total, byMajor: r.byMajor };
  });
  const items = columnItems(dayCols, present, (c) => fmtDay(c.key));
  // 주: 1–7일, 8–14일, … (달력 주가 아니라 날짜 묶음)
  const weeks: Col[] = [];
  for (let i = 0; i < days.length; i += 7) {
    const chunk = days.slice(i, i + 7);
    const byMajor = new Map<string, number>();
    for (const r of chunk) for (const [k, v] of r.byMajor) byMajor.set(k, (byMajor.get(k) || 0) + v);
    weeks.push({ key: chunk[0].date, label: `${i + 1}–${i + chunk.length}일`, total: chunk.reduce((t, r) => t + r.total, 0), byMajor });
  }

  return (
    <div className="flex flex-col gap-4">
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={`${+ym.slice(5)}월 지출`} value={won(A.total)} sub={countSub(A, planned)} />
        <Tile label="일평균" value={el.days ? won(A.total / el.days) : '—'} sub={el.days ? `${el.days}일 기준` : ''} />
        {/* 비교 기간에 지출이 없거나 아직 오지 않은 달이면 비교하지 않는다 ('+전액' 대신 '—') */}
        <Tile
          label={`${prev.label} 대비`}
          value={compare
            ? <span className={cn(delta > 0 ? 'text-crit-ink' : delta < 0 ? 'text-good-ink' : undefined)}>{delta > 0 ? '+' : delta < 0 ? '−' : ''}{won(Math.abs(delta))}</span>
            : '—'}
          sub={compare ? `${prev.label} ${won(P.total)}` : el.future ? '' : `${prev.label} 지출 없음`}
        />
        <IncomeTile label="수입" A={A} />
      </section>
      {A.count ? (
        <>
          <ChartCard
            id="st-day"
            title="일별 지출 (분류별 누적)"
            sub="막대를 누르면 그날 내역"
            chart={<><ColumnChart items={items} stacked height={220} highlight={today.startsWith(ym) ? today : null} onPick={(k) => go(`#/tx?day=${k}`)} />{legend(present)}</>}
            table={<Table cols={[{ label: '날짜' }, { label: '지출', right: true }, { label: '건수', right: true }]} rows={days.filter((r) => r.count).map((r) => ({ key: r.date, cells: [fmtDay(r.date), won(r.total), r.count] }))} />}
          />
          <ChartCard
            id="st-cat"
            title="분류별"
            sub={compare ? `${prev.label}과 비교` : undefined}
            chart={<MajorCompare present={compare ? presentMajors(cfg, A, P) : present} A={A} P={P} compare={compare} />}
            table={<Pivot cols={weeks} present={present} A={A} />}
          />
          <Ranks cfg={cfg} A={A} />
        </>
      ) : <NoSpending period={period} future={el.future} />}
    </div>
  );
}

/**
 * 분류별 금액. compare 면 비교 기간 대비 증감과 비교 기간 막대(회색)도 —
 * 이번 기간에 쓰지 않은 분류(비교 기간에만 있음)는 흐리게 0원과 ▼
 */
function MajorCompare({ present, A, P, compare }: { present: Category[]; A: Aggregate; P: Aggregate; compare: boolean }) {
  const rows = present
    .map((m) => ({ m, none: !A.byMajor.has(m.name), cur: A.byMajor.get(m.name)?.total || 0, prev: compare ? P.byMajor.get(m.name)?.total || 0 : 0 }))
    .sort((a, b) => b.cur - a.cur || b.prev - a.prev);
  const max = Math.max(1, ...rows.map((r) => Math.max(r.cur, r.prev)));
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map(({ m, none, cur, prev }) => {
        const d = cur - prev;
        return (
          <li key={m.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
            <span className={cn('flex min-w-0 items-center gap-1.5 text-[14px]', none && 'text-ink-2')}><i className="size-2.5 shrink-0 rounded-[3px]" style={{ background: catColor(m.color ?? 0) }} /><span className="truncate">{m.name}</span><small className="text-ink-3">{pct(cur / (A.total || 1))}</small></span>
            <span className="flex items-baseline gap-2">
              <b className={cn('num text-[14px]', none && 'text-ink-2')}>{won(cur)}</b>
              {compare && <small className={cn('num w-[4.5rem] text-right text-[12px]', d > 0 ? 'text-crit-ink' : d < 0 ? 'text-good-ink' : 'text-ink-3')}>{d > 0 ? '▲' : d < 0 ? '▼' : ''} {compact(Math.abs(d))}</small>}
            </span>
            <span className="col-span-2 flex flex-col gap-0.5" aria-hidden>
              <i className="h-1.5 rounded-full" style={{ width: `${(Math.max(0, cur) / max) * 100}%`, background: catColor(m.color ?? 0) }} />
              {compare && <i className="h-1 rounded-full bg-ink-3/40" style={{ width: `${(Math.max(0, prev) / max) * 100}%` }} />}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------- 공통 ---------- */
/** 지출 타일 아래 줄: 건수, 오늘 뒤 날짜로 적은 지출이 있으면 '예정' */
const countSub = (A: Aggregate, planned: Aggregate) => `${num(A.count)}건${planned.count ? ` · 예정 ${won(planned.total)}` : ''}`;

/** 수입 타일: 수입이 없어도 자리는 지킨다 ('—') */
function IncomeTile({ label, A }: { label: string; A: Aggregate }) {
  return <Tile label={label} value={A.incomeCount ? won(A.income) : '—'} sub={A.incomeCount ? `수입 − 지출 ${won(A.income - A.total)}` : ''} />;
}

/** 지출이 없는 기간: 빈 차트·순위 대신 카드 하나 */
function NoSpending({ period, future }: { period: Period; future: boolean }) {
  return <Card><Empty>{future ? `${period.label}은 아직 오지 않았습니다.` : `${period.label}의 지출이 없습니다.`}</Empty></Card>;
}

/**
 * 누적 막대 항목. 막대 이름(스크린리더)은 날짜·달 전체와 합계, 큰 분류 셋 —
 * 일별 차트의 눈금은 듬성해서 label 만으로는 어느 날인지 알 수 없다
 */
export function columnItems(cols: Col[], present: Category[], title: (c: Col) => string): ColumnItem[] {
  return cols.map((c) => {
    const top = present.map((m) => [c.byMajor.get(m.name) || 0, m] as const).filter(([v]) => v > 0).sort((a, b) => b[0] - a[0]);
    return {
      key: c.key,
      label: c.label,
      value: c.total,
      aria: `${title(c)} ${won(c.total)}${top.length ? ` (${top.slice(0, 3).map(([v, m]) => `${m.name} ${won(v)}`).join(', ')})` : ''}`,
      segments: present.map((m) => ({ value: c.byMajor.get(m.name) || 0, color: m.color ?? 0 })),
      tip: {
        t: title(c),
        r: [[won(c.total), '합계'], ...top.slice(0, 6).map(([v, m]) => [won(v), m.name, m.color ?? 0] as [string, string, CatColor])],
      } as TipData,
    };
  });
}

const legend = (present: Category[]) => (
  <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
    {present.map((m) => <li key={m.name} className="flex items-center gap-1.5"><i className="size-2.5 rounded-[3px]" style={{ background: catColor(m.color ?? 0) }} />{m.name}</li>)}
  </ul>
);

/** 결제수단 이름(집계 키) → 계좌·카드 id (#/tx?acc=). 결제수단 미지정·알 수 없는 이름은 없음 */
function methodId(cfg: Config, name: string) {
  return (cfg.cards.find((c) => c.name === name) ?? cfg.accounts.find((a) => a.name === name))?.id;
}

/**
 * 순위 (누르면 그 내역): 가게 → 가게 필터(#/tx?store=, 같은 가게로 묶인 이름까지), 소분류 → 분류 필터, 결제수단 → 계좌·카드 필터.
 * 내역 목록도 위쪽 바의 같은 기간을 보여 준다
 */
export function rankItems(cfg: Config, A: Aggregate) {
  const rank = (m: Map<string, number>, href: (name: string) => string | undefined): RankItem[] =>
    [...m].map(([name, value]) => ({ name, value, href: href(name) })).sort((a, b) => b.value - a.value);
  const id = (name: string) => methodId(cfg, name);
  return {
    stores: rank(A.byStore, (n) => `#/tx?store=${encodeURIComponent(n)}`),
    subs: rank(A.bySub, (n) => `#/tx?cat=${encodeURIComponent(n)}`),
    methods: rank(A.byMethod, (n) => { const v = id(n); return v ? `#/tx?acc=${encodeURIComponent(v)}` : undefined; }),
  };
}

function Ranks({ cfg, A }: { cfg: Config; A: Aggregate }) {
  const { stores, subs, methods } = rankItems(cfg, A);
  const listTable = (rows: RankItem[]) => rows.length
    ? <Table cols={[{ label: '이름' }, { label: '금액', right: true }, { label: '비중', right: true }]} rows={rows.map((r) => ({ key: r.name, cells: [r.name, won(r.value), pct(r.value / (A.total || 1), 1)] }))} />
    : undefined;
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
      <ChartCard id="st-store" title="가게 TOP 15" chart={<RankList items={stores} limit={15} empty="가게를 적은 지출이 없습니다." />} table={listTable(stores.slice(0, 50))} />
      <ChartCard id="st-sub" title="소분류 TOP 15" chart={<RankList items={subs} limit={15} />} table={listTable(subs)} />
      <ChartCard id="st-method" title="결제수단" chart={<RankList items={methods} limit={15} />} table={listTable(methods)} />
    </div>
  );
}

/**
 * 분류 × 열(월 또는 주) 표. 진할수록 많이 씀. 옆으로 밀어도 분류 이름 열은 그대로 (sticky).
 * 가로줄은 칸마다 긋는다 (border-collapse 의 공유 테두리는 고정 열이 덮지 못해 밑의 색이 비친다)
 */
function Pivot({ cols, present, A }: { cols: Col[]; present: Category[]; A: Aggregate }) {
  const maxCell = Math.max(1, ...cols.flatMap((c) => [...c.byMajor.values()]));
  const th = 'border-b border-line px-2 py-2 text-right text-[12.5px] font-semibold whitespace-nowrap text-ink-2';
  const stick = 'sticky left-0 z-[1] bg-surface';
  const row = 'border-b border-line/60', foot = 'border-t border-line';
  const cell = (children: ReactNode, key: string | number, line: string, alpha = 0) => (
    <td key={key} className={cn('num px-2 py-1.5 text-right whitespace-nowrap', line)} style={alpha ? { background: `color-mix(in srgb, var(--accent) ${alpha.toFixed(0)}%, transparent)` } : undefined}>{children}</td>
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 text-[13px]">
        <thead>
          <tr>
            <th className={cn(th, stick, 'text-left')}>분류</th>
            {cols.map((c) => <th key={c.key} className={th}>{c.label}</th>)}
            <th className={th}>합계</th>
          </tr>
        </thead>
        <tbody>
          {present.map((m) => (
            <tr key={m.name}>
              <th scope="row" className={cn(stick, row, 'px-2 py-1.5 text-left font-medium whitespace-nowrap')}>
                <i className="mr-1.5 inline-block size-2.5 rounded-[3px]" style={{ background: catColor(m.color ?? 0) }} />{m.name}
              </th>
              {cols.map((c) => { const v = c.byMajor.get(m.name) || 0; return cell(v ? compact(v) : '', c.key, row, (v / maxCell) * 55); })}
              {cell(<b>{compact(A.byMajor.get(m.name)?.total || 0)}</b>, 'sum', row)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className={cn(stick, foot, 'px-2 py-1.5 text-left')}>합계</th>
            {cols.map((c) => cell(<b>{c.total ? compact(c.total) : ''}</b>, c.key, foot))}
            {cell(<b>{compact(A.total)}</b>, 'sum', foot)}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
