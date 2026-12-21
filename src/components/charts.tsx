// 차트 (HTML/CSS + 최소한의 SVG). 원칙: 얇은 막대, 은은한 격자, 툴팁은 보조(값은 표/라벨로도 확인 가능)
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { compact, won } from '../lib/util.ts';
import { Tip, TipContent, type TipData } from './ui/Tip.tsx';
import { cn, catColor } from './ui/cn.ts';

export function niceScale(max: number, ticks = 4) {
  if (!(max > 0)) return { max: 1, step: 1 };
  const raw0 = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw0));
  const n = raw0 / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  return { max: Math.ceil(max / step - 1e-9) * step, step };
}

export interface ColumnItem { key: string; label: string; value: number; segments?: Array<{ value: number; color: number }>; tip?: TipData }

/** 세로 막대 (단일 계열 강조형 또는 누적형) */
export function ColumnChart({ items, height = 168, highlight = null, avg = null, avgLabel = '평균', onPick, stacked = false }: {
  items: ColumnItem[]; height?: number; highlight?: string | null; avg?: number | null; avgLabel?: string; onPick?: (key: string) => void; stacked?: boolean;
}) {
  const maxV = Math.max(0, ...items.map((i) => i.value));
  const { max, step } = niceScale(Math.max(maxV, avg || 0));
  const ticks: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(v);
  const pctOf = (v: number) => `${Math.max(0, Math.min(100, (v / max) * 100)).toFixed(2)}%`;
  return (
    <div>
      <div className="relative ml-9" style={{ height }}>
        <div aria-hidden className="absolute inset-0">
          {ticks.map((t) => (
            <div key={t} className="absolute right-0 left-0 border-t border-grid" style={{ bottom: pctOf(t) }}>
              <span className="num absolute -top-2 -left-9 w-8 text-right text-[11px] text-ink-3">{compact(t)}</span>
            </div>
          ))}
        </div>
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
                  aria-label={`${it.label} ${won(it.value)}`}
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
          <span key={it.key} className={cn('flex-1 overflow-hidden text-center text-[11px] whitespace-nowrap text-ink-2', it.key === highlight && 'font-bold text-ink')}>
            {/^\d+월$/.test(it.label) ? <>{it.label.slice(0, -1)}<small className="max-sm:hidden">월</small></> : it.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 스파크라인 (최근 값 강조) */
export function Sparkline({ values, width = 120, height = 36 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1), min = Math.min(...values, 0);
  const x = (i: number) => (i / (values.length - 1)) * 100;
  const y = (v: number) => 100 - ((v - min) / (max - min || 1)) * 100;
  const pts = values.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
  const last = values.length - 1;
  return (
    <span aria-hidden className="relative inline-block shrink-0" style={{ width, height }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <i className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-surface" style={{ left: `${x(last)}%`, top: `${y(values[last])}%` }} />
    </span>
  );
}

/** 얇은 구간 막대 (전체를 부분으로 나눔, 글자 없음) */
export function SegBar({ parts, label = '', className }: { parts: Array<{ name: string; value: number; color: number }>; label?: string; className?: string }) {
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

export interface RankItem { name: string; value: number; key?: string; swatch?: number; sub?: ReactNode }

/** 순위 막대 목록 (한 가지 색) */
export function RankList({ items, fmt = won, onPick, limit = 10 }: { items: RankItem[]; fmt?: (v: number) => string; onPick?: (key: string) => void; limit?: number }) {
  const list = items.slice(0, limit);
  const max = Math.max(1, ...list.map((i) => i.value));
  return (
    <ol className="flex flex-col gap-0.5">
      {list.map((it) => (
        <li key={it.key ?? it.name}>
          <button
            type="button"
            onClick={onPick ? () => onPick(it.key ?? it.name) : undefined}
            className={cn('grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-[8px] px-1.5 py-1.5 text-left', onPick ? 'cursor-pointer hover:bg-surface-2' : 'cursor-default')}
          >
            <span className="flex min-w-0 items-center gap-1.5 text-[14px]">
              {it.swatch != null && <i className="size-2.5 shrink-0 rounded-[3px]" style={{ background: catColor(it.swatch) }} />}
              <span className="truncate">{it.name}</span>
            </span>
            <span className="num text-right text-[13px] font-semibold whitespace-nowrap">{fmt(it.value)}</span>
            <span className="col-span-2 block h-1.5 overflow-hidden rounded-full bg-surface-2">
              <i className="block h-full rounded-full bg-accent/80" style={{ width: `${((Math.max(0, it.value) / max) * 100).toFixed(1)}%` }} />
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

const HEAT = ['bg-h0', 'bg-h1', 'bg-h2', 'bg-h3', 'bg-h4', 'bg-h5'];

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
            HEAT[lv], lv >= 4 ? 'text-white' : 'text-ink', future && 'opacity-45', date === today && 'ring-2 ring-ink ring-inset',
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
