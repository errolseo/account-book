// 보는 기간: 'YYYY-MM'(한 달) 또는 'YYYY'(그 해 전체). 위쪽 바의 연도·월 선택이 정하고, 화면마다 이 기간으로 집계한다.
import { daysInYm, fmtMonth, pad } from './util.ts';

export interface Period {
  /** 'YYYY' 또는 'YYYY-MM' (날짜 문자열의 앞부분과 같아서 startsWith 로 거를 수 있다) */
  key: string;
  year: string;
  /** 한 달이면 'YYYY-MM', 연도 전체면 null */
  ym: string | null;
  isYear: boolean;
  /** 'YYYY-MM-DD' (포함) */
  from: string;
  to: string;
  /** '2026년 12월' / '2026년' */
  label: string;
}

export function periodOf(key: string): Period {
  const year = key.slice(0, 4);
  if (key.length >= 7) {
    const ym = key.slice(0, 7);
    return { key: ym, year, ym, isYear: false, from: `${ym}-01`, to: `${ym}-${pad(daysInYm(ym))}`, label: fmtMonth(ym) };
  }
  return { key: year, year, ym: null, isYear: true, from: `${year}-01-01`, to: `${year}-12-31`, label: `${+year}년` };
}

/** 기간 안에서 지난 만큼: 지난 기간이면 전부, 진행 중이면 오늘까지, 아직 안 온 기간이면 0 */
export function elapsedOf(p: Period, today: string) {
  const current = today >= p.from && today <= p.to;
  const future = today < p.from;
  const days = future ? 0 : current ? daysBetween(p.from, today) + 1 : daysBetween(p.from, p.to) + 1;
  const months = !p.isYear ? (days ? 1 : 0) : future ? 0 : current ? +today.slice(5, 7) : 12;
  return { current, future, days, months };
}

/** 비교 기간: 한 달 → 지난달, 연도 → 작년. 진행 중인 기간이면 오늘에 해당하는 날까지만 비교한다 */
export function previousOf(p: Period, today: string): { from: string; to: string; label: string } {
  const { current } = elapsedOf(p, today);
  if (!p.isYear) {
    const y = +p.year, m = +p.ym!.slice(5, 7);
    const pym = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
    const last = daysInYm(pym);
    const day = current ? Math.min(+today.slice(8, 10), last) : last;
    return { from: `${pym}-01`, to: `${pym}-${pad(day)}`, label: current ? '지난달 같은 기간' : '지난달' };
  }
  const py = String(+p.year - 1);
  if (!current) return { from: `${py}-01-01`, to: `${py}-12-31`, label: '작년' };
  const mm = today.slice(5, 7);
  const dd = Math.min(+today.slice(8, 10), daysInYm(`${py}-${mm}`));
  return { from: `${py}-01-01`, to: `${py}-${mm}-${pad(dd)}`, label: '작년 같은 기간' };
}

/** '17'처럼 일만 적은 날짜를 해석할 기준 달: 한 달이면 그 달, 연도 전체면 올해는 이번 달, 지난해는 12월, 다음 해는 1월 */
export function anchorYm(p: Period, today: string) {
  if (p.ym) return p.ym;
  const y = today.slice(0, 4);
  return p.year === y ? today.slice(0, 7) : p.year < y ? `${p.year}-12` : `${p.year}-01`;
}

/** 고를 수 있는 연도: 데이터가 있는 첫해부터 (올해와 데이터의 마지막 해 중 늦은 해) + 1 까지 */
export function yearOptions(dates: Iterable<string | undefined>, today: string, selected?: string) {
  const now = +today.slice(0, 4);
  let min = now, max = now;
  for (const d of dates) {
    const y = Number(String(d || '').slice(0, 4));
    if (!y) continue;
    if (y < min) min = y;
    if (y > max) max = y;
  }
  if (selected) { min = Math.min(min, +selected); max = Math.max(max, +selected); }
  const out: string[] = [];
  for (let y = max + 1; y >= min; y--) out.push(String(y));
  return out;
}

function daysBetween(a: string, b: string) {
  return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
}
