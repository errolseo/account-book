// 차트 (HTML/CSS + 최소한의 SVG). 원칙: 얇은 막대, 은은한 격자, 툴팁은 보조(값은 표/라벨로도 확인 가능)
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { compact, won } from '../lib/util.ts';
import { UNCAT, txType } from '../lib/model.ts';
import { monthlySeries, monthlyAverage, type Aggregate } from '../lib/analytics.ts';
import type { Category, Config, Tx } from '../lib/types.ts';
import { Tip, TipContent, type TipData } from './ui/Tip.tsx';
import { cn, catColor, type CatColor } from './ui/cn.ts';

/** 빈 기간의 차트·목록 문구 */
export const NO_SPENDING = '이 기간의 지출이 없습니다.';

/** 지출이 있는 대분류 (설정 순서 = 색 순서, 미분류는 맨 끝). 여러 기간을 주면 어느 한 기간에라도 있는 것 */
export function presentMajors(cfg: Config, ...aggs: Aggregate[]): Category[] {
  const majors: Category[] = [...cfg.categories];
  if (aggs.some((a) => a.byMajor.has(UNCAT.name))) majors.push(UNCAT);
  return majors.filter((m) => aggs.some((a) => a.byMajor.has(m.name)));
}

/**
 * 월별 추이와 월평균 (홈·통계가 같은 숫자를 쓰도록 한곳에서): endYm 까지 12개월, 오늘 뒤 날짜의 지출은 넣지 않는다.
 * 평균은 완료된 달만, 처음 지출을 적은 달부터 (analytics.monthlyAverage). today: 'YYYY-MM-DD'
 */
export function monthlyTrend(cfg: Config, txs: Tx[], endYm: string, today: string) {
  let first = '';
  for (const t of txs) {
    const d = (t.date || '').slice(0, 10);
    if (txType(t) === 'expense' && /^\d{4}-\d{2}-\d{2}$/.test(d) && (!first || d < first)) first = d;
  }
  const series = monthlySeries(cfg, txs.filter((t) => (t.date || '').slice(0, 10) <= today), endYm, 12);
  return { series, avg: monthlyAverage(series, today, first || undefined) };
}

export function niceScale(max: number, ticks = 4) {
  if (!(max > 0)) return { max: 1, step: 1 };
  const raw0 = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw0));
  const n = raw0 / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  return { max: Math.ceil(max / step - 1e-9) * step, step };
}

/**
 * 막대 하나. label: 눈금 글자(비어도 됨), aria: 스크린리더가 읽을 이름 (없으면 툴팁 제목 또는 label 뒤에 금액).
 * 눈금이 듬성한 일별 차트도 막대마다 날짜를 읽도록 aria 나 tip.t 를 준다.
 */
export interface ColumnItem { key: string; label: string; value: number; segments?: Array<{ value: number; color: CatColor }>; tip?: TipData; aria?: string }

/** 막대의 접근 가능한 이름 */
export const columnName = (it: ColumnItem) => it.aria ?? `${it.tip?.t || it.label} ${won(it.value)}`;

/** 세로 막대 (단일 계열 강조형 또는 누적형). 값이 모두 0 이하면 눈금 대신 empty 문구 */
export function ColumnChart({ items, height = 168, highlight = null, avg = null, avgLabel = '평균', onPick, stacked = false, empty = NO_SPENDING }: {
  items: ColumnItem[]; height?: number; highlight?: string | null; avg?: number | null; avgLabel?: string; onPick?: (key: string) => void; stacked?: boolean; empty?: ReactNode;
}) {
  const maxV = Math.max(0, ...items.map((i) => i.value));
  const blank = !(maxV > 0) && !((avg || 0) > 0);
  const { max, step } = niceScale(Math.max(maxV, avg || 0));
  const ticks: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(v);
  const pctOf = (v: number) => `${Math.max(0, Math.min(100, (v / max) * 100)).toFixed(2)}%`;
  return (
    <div>
      <div className="relative ml-9" style={{ height }}>
        <div aria-hidden className="absolute inset-0">
          {/* 빈 차트는 바닥선만 ('0·1' 눈금을 그리지 않는다) */}
          {(blank ? [0] : ticks).map((t) => (
            <div key={t} className="absolute right-0 left-0 border-t border-grid" style={{ bottom: pctOf(t) }}>
              {!blank && <span className="num absolute -top-2 -left-9 w-8 text-right text-[11px] text-ink-3">{compact(t)}</span>}
            </div>
          ))}
        </div>
        {blank && <p className="absolute inset-0 -ml-9 grid place-items-center text-[14px] text-ink-2">{empty}</p>}
        {avg != null && avg > 0 && (
          <div aria-hidden className="absolute right-0 left-0 z-[1] border-t border-dashed border-ink-3" style={{ bottom: pctOf(avg) }}>
            <span className="absolute right-0 -top-[18px] rounded bg-surface/85 px-1 text-[11px] text-ink-2">{avgLabel} {compact(avg)}</span>
          </div>
        )}
        <div className="absolute inset-0 flex items-end gap-[2px]">
          {items.map((it) => {
            const hl = highlight == null || it.key === highlight;
            return (
              <Tip key={it.key} content={it.tip || { t: it.label, r: [[won(it.value), '']] }}>
                <button
                  type="button"
                  onClick={onPick ? () => onPick(it.key) : undefined}
                  aria-label={columnName(it)}
                  className={cn('group relative flex h-full flex-1 items-end justify-center rounded-t-[4px] hover:bg-surface-2', onPick ? 'cursor-pointer' : 'cursor-default')}
                >
                  {stacked && it.segments
                    ? (
                      <span className="flex w-[min(60%,26px)] flex-col-reverse overflow-hidden rounded-t-[4px]" style={{ height: pctOf(it.value) }}>
                        {it.segments.filter((s) => s.value > 0).map((s, i) => <i key={i} style={{ flexGrow: s.value, background: catColor(s.color) }} />)}
                      </span>
                    )
                    : <span className={cn('block w-[min(60%,22px)] rounded-t-[4px] transition-colors', hl ? 'bg-accent' : 'bg-axis/60 group-hover:bg-axis')} style={{ height: pctOf(it.value) }} />}
                </button>
              </Tip>
            );
          })}
        </div>
      </div>
      <div aria-hidden className="mt-1.5 ml-9 flex gap-[2px]">
        {items.map((it) => (
          // 막대 폭보다 긴 눈금(일별 차트의 '10' 등)은 양옆으로 넘쳐 보이게 (가운데 정렬 유지)
          <span key={it.key} className={cn('flex min-w-0 flex-1 justify-center text-[11px] whitespace-nowrap text-ink-2', it.key === highlight && 'font-bold text-ink')}>
            {/^\d+월$/.test(it.label) ? <>{it.label.slice(0, -1)}<small className="max-sm:hidden">월</small></> : it.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 스파크라인 (최근 값 강조). 값이 모두 0이면 그리지 않는다 */
/** 작은 추이 그래프. className 을 주면 크기 조절(flex 등)은 부르는 쪽이 정한다 (기본은 width 그대로, 줄어들지 않음) */
export function Sparkline({ values, width = 120, height = 36, className }: { values: number[]; width?: number; height?: number; className?: string }) {
  if (values.length < 2 || values.every((v) => !v)) return null;
  const max = Math.max(...values, 1), min = Math.min(...values, 0);
  const x = (i: number) => (i / (values.length - 1)) * 100;
  const y = (v: number) => 100 - ((v - min) / (max - min || 1)) * 100;
  const pts = values.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
  const last = values.length - 1;
  return (
    <span aria-hidden className={cn('relative inline-block', className ?? 'shrink-0')} style={{ width, height }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <i className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-surface" style={{ left: `${x(last)}%`, top: `${y(values[last])}%` }} />
    </span>
  );
}

/** 얇은 구간 막대 (전체를 부분으로 나눔, 글자 없음) */
export function SegBar({ parts, label = '', className }: { parts: Array<{ name: string; value: number; color: CatColor }>; label?: string; className?: string }) {
  const total = parts.reduce((s, p) => s + Math.max(0, p.value), 0);
  if (!total) return null;
  return (
    <div role="img" aria-label={label} className={cn('flex h-2 gap-[2px] overflow-hidden rounded-full', className)}>
      {parts.filter((p) => p.value > 0).map((p) => (
        <Tip key={p.name} content={{ t: p.name, r: [[won(p.value), `${((p.value / total) * 100).toFixed(1)}%`]] }}>
          <i className="block min-w-[3px]" style={{ flexGrow: p.value, background: catColor(p.color) }} />
        </Tip>
      ))}
    </div>
  );
}

/** 순위 한 줄. href 가 있으면 그 화면으로 가는 링크 (예: 그 가게의 내역) */
export interface RankItem { name: string; value: number; key?: string; swatch?: CatColor; sub?: ReactNode; href?: string }

/**
 * 순위 막대 목록 (한 가지 색). href 가 있는 줄은 링크, onPick 을 주면 모든 줄이 버튼, 둘 다 없으면 누를 수 없는 줄.
 * 빈 목록이면 empty 문구.
 */
export function RankList({ items, fmt = won, onPick, limit = 10, empty = NO_SPENDING }: {
  items: RankItem[]; fmt?: (v: number) => string; onPick?: (key: string) => void; limit?: number; empty?: ReactNode;
}) {
  const list = items.slice(0, limit);
  const max = Math.max(1, ...list.map((i) => i.value));
  if (!list.length) return <p className="text-[14px] text-ink-2">{empty}</p>;
  const row = 'grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-[8px] px-1.5 py-1.5 text-left';
  return (
    <ol className="flex flex-col gap-0.5">
      {list.map((it) => {
        const body = (
          <>
            <span className="flex min-w-0 items-center gap-1.5 text-[14px]">
              {it.swatch != null && <i className="size-2.5 shrink-0 rounded-[3px]" style={{ background: catColor(it.swatch) }} />}
              <span className="truncate">{it.name}</span>
            </span>
            <span className="num text-right text-[13px] font-semibold whitespace-nowrap">{fmt(it.value)}</span>
            <span className="col-span-2 block h-1.5 overflow-hidden rounded-full bg-surface-2">
              <i className="block h-full rounded-full bg-accent/80" style={{ width: `${((Math.max(0, it.value) / max) * 100).toFixed(1)}%` }} />
            </span>
          </>
        );
        return (
          <li key={it.key ?? it.name}>
            {onPick
              ? <button type="button" onClick={() => onPick(it.key ?? it.name)} className={cn(row, 'cursor-pointer hover:bg-surface-2')}>{body}</button>
              : it.href
                ? <a href={it.href} className={cn(row, 'hover:bg-surface-2')}>{body}</a>
                : <div className={row}>{body}</div>}
          </li>
        );
      })}
    </ol>
  );
}

const HEAT = ['bg-h0', 'bg-h1', 'bg-h2', 'bg-h3', 'bg-h4', 'bg-h5'];
/**
 * 칸 글자색 (작은 글자라 4.5:1 이상). h4 는 두 테마 모두 #338ced 라 어두운 글자,
 * h5 는 라이트(#1b64be)에서 흰 글자·다크(#84b9f3)에서 어두운 글자 = 그 테마의 surface 색
 */
const HEAT_INK = ['text-ink', 'text-ink', 'text-ink', 'text-ink', 'text-[#191919]', 'text-surface'];

/** 월간 달력 히트맵. byDay: Map('YYYY-MM-DD' → 금액) */
export function CalendarHeat({ ym, byDay, today = '', onPick }: { ym: string; byDay: Map<string, number>; today?: string; onPick?: (date: string) => void }) {
  const y = +ym.slice(0, 4), m = +ym.slice(5, 7);
  const first = new Date(y, m - 1, 1).getDay();
  const days = new Date(y, m, 0).getDate();
  const level = useMemo(() => {
    const vals: number[] = [];
    for (let d = 1; d <= days; d++) {
      const v = byDay.get(`${ym}-${String(d).padStart(2, '0')}`) || 0;
      if (v > 0) vals.push(v);
    }
    vals.sort((a, b) => a - b);
    const q = [0.2, 0.4, 0.6, 0.8].map((p) => vals[Math.min(vals.length - 1, Math.floor(p * vals.length))] ?? 0);
    return (v: number) => (v <= 0 ? 0 : v <= q[0] ? 1 : v <= q[1] ? 2 : v <= q[2] ? 3 : v <= q[3] ? 4 : 5);
  }, [byDay, ym, days]);
  const cells: ReactNode[] = [];
  for (let i = 0; i < first; i++) cells.push(<span key={`p${i}`} />);
  for (let d = 1; d <= days; d++) {
    const date = `${ym}-${String(d).padStart(2, '0')}`;
    const v = byDay.get(date) || 0;
    const lv = level(v);
    const future = !!today && date > today;
    cells.push(
      <Tip key={date} content={{ t: `${m}월 ${d}일`, r: [[v ? won(v) : '지출 없음', '']] }}>
        <button
          type="button"
          onClick={onPick ? () => onPick(date) : undefined}
          aria-label={`${m}월 ${d}일 ${won(v)}`}
          className={cn(
            'grid aspect-[1.15] min-w-0 cursor-pointer content-between rounded-[7px] p-1 text-left transition-[filter] hover:brightness-95',
            HEAT[lv], HEAT_INK[lv], future && 'opacity-45', date === today && 'ring-2 ring-ink ring-inset',
          )}
        >
          <span className="text-[11px] leading-none font-semibold">{d}</span>
          {v > 0 && <span className="num max-w-full justify-self-end overflow-hidden text-[10.5px] leading-none whitespace-nowrap max-sm:hidden">{compact(v)}</span>}
        </button>
      </Tip>,
    );
  }
  return (
    <div>
      <div className="mb-1 grid grid-cols-7 gap-1 text-center text-[11px] text-ink-3">{['일', '월', '화', '수', '목', '금', '토'].map((w) => <span key={w}>{w}</span>)}</div>
      <div className="grid grid-cols-7 gap-1">{cells}</div>
      <div aria-hidden className="mt-2 flex items-center justify-end gap-1 text-[11px] text-ink-3">
        적음 {[1, 2, 3, 4, 5].map((l) => <i key={l} className={cn('size-2.5 rounded-[3px]', HEAT[l])} />)} 많음
      </div>
    </div>
  );
}

export interface LinePoint { at: string; value: number; label?: string }

/**
 * 잔액 추이 (계단형 선). 오늘 이후(예정) 구간은 점선.
 * 포인터를 올리면 가장 가까운 시점의 값을 보여준다.
 */
export function LineChart({ points, height = 180, now = null, fmt = won }: { points: LinePoint[]; height?: number; now?: string | null; fmt?: (v: number) => string }) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const g = useMemo(() => {
    if (points.length < 2) return null;
    const ts = (s: string) => Date.parse(s.length > 10 ? s.replace(' ', 'T') : s + 'T00:00');
    const t0 = ts(points[0].at), t1 = Math.max(ts(points[points.length - 1].at), now ? ts(now) : 0);
    const span = t1 - t0 || 1;
    const vals = points.map((p) => p.value);
    let lo = Math.min(...vals, 0), hi = Math.max(...vals);
    if (hi === lo) hi = lo + 1;
    const padV = (hi - lo) * 0.08;
    lo -= lo === 0 ? 0 : padV;
    hi += padV;
    const X = (t: number) => ((t - t0) / span) * 1000;
    const Y = (v: number) => 100 - ((v - lo) / (hi - lo)) * 100;
    const nowX = now ? X(ts(now)) : 1001;
    const f1 = (v: number) => v.toFixed(1), f2 = (v: number) => v.toFixed(2);
    let past = '', fut = '', lastPast: { x: number; y: number } | null = null;
    for (const p of points) {
      const x = X(ts(p.at)), y = Y(p.value);
      if (x <= nowX) {
        past += lastPast ? ` H${f1(x)} V${f2(y)}` : `M${f1(x)} ${f2(y)}`;
        lastPast = { x, y };
      } else {
        if (!fut) fut = lastPast ? `M${f1(nowX)} ${f2(lastPast.y)}` : `M${f1(x)} ${f2(y)}`;
        fut += ` H${f1(x)} V${f2(y)}`;
      }
    }
    if (now && lastPast) past += ` H${f1(Math.min(nowX, 1000))}`;
    const data = points.map((p) => ({ x: X(ts(p.at)) / 10, y: Y(p.value), v: fmt(p.value), l: p.label || '', d: p.at.slice(0, 16) }));
    return { past, fut, nowX, lo, hi, data };
  }, [points, now, fmt]);
  if (!g) return <p className="text-[13px] text-ink-2">표시할 변동이 아직 없습니다.</p>;
  const onMove = (e: React.PointerEvent) => {
    const r = plotRef.current!.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * 100;
    let best = 0;
    for (let i = 0; i < g.data.length; i++) if (g.data[i].x <= fx + 0.01) best = i;
    setHover(best);
  };
  const h = hover != null ? g.data[hover] : null;
  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-2">
      <div aria-hidden className="num flex flex-col justify-between text-[11px] text-ink-3" style={{ height }}><span>{compact(g.hi)}</span><span>{compact(g.lo)}</span></div>
      <div ref={plotRef} className="relative" style={{ height }} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 size-full overflow-visible">
          <path d={`${g.past} V100 H0 Z`} fill="var(--accent)" opacity={0.08} />
          <path d={g.past} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          {g.fut && <path d={g.fut} fill="none" stroke="var(--accent)" strokeWidth={2} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
        </svg>
        {now && g.nowX <= 1000 && (
          <div className="absolute top-0 bottom-0 border-l border-dashed border-ink-3" style={{ left: `${(g.nowX / 10).toFixed(2)}%` }}>
            <span className={cn('absolute -top-0.5 text-[11px] whitespace-nowrap text-ink-2', g.nowX > 850 ? 'right-1' : 'left-1')}>오늘</span>
          </div>
        )}
        {h && (
          <>
            <div className="pointer-events-none absolute top-0 bottom-0 border-l border-ink-3" style={{ left: `${h.x}%` }} />
            <div className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-surface" style={{ left: `${h.x}%`, top: `${h.y}%` }} />
            <div
              className="pointer-events-none absolute z-10 rounded-[10px] bg-surface px-3 py-2 shadow-pop ring-1 ring-line"
              style={{ left: `${Math.min(Math.max(h.x, 15), 85)}%`, top: `${h.y}%`, transform: `translate(-50%, ${h.y < 40 ? '14px' : 'calc(-100% - 12px)'})` }}
            >
              <TipContent data={{ t: h.d, r: [[h.v, h.l]] }} />
            </div>
          </>
        )}
      </div>
      <span />
      <div aria-hidden className="mt-1 flex justify-between text-[11px] text-ink-3"><span>{points[0].at.slice(0, 10)}</span><span>{points[points.length - 1].at.slice(0, 10)}</span></div>
    </div>
  );
}
