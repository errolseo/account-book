// 내역 목록에 보일 거래 고르기 (화면과 떼어 둔 순수 함수): 범위(기간·하루·모든 기간·날짜 확인 필요)와 조건,
// 다른 기간에서 맞는 수, 한 건이 지금 목록에 보이는지(빠지면 알릴 글), 날짜별 묶음·하루 합계, 빈 화면 글, 기간을 바꿀 때 지울 경로 조건
import { num, swon, isDataDate, normStore, fmtMonth, fmtDay } from '../../lib/util.ts';
import { txType, catInfo, txCats } from '../../lib/model.ts';
import { parseQuery, matchTx, touches } from '../../lib/analytics.ts';
import type { Period } from '../../lib/period.ts';
import type { Config, Tx } from '../../lib/types.ts';

export interface ListFilter {
  /** 위쪽 바의 기간: 'YYYY-MM' 한 달, 'YYYY' 그 해 */
  period: string;
  /** 그날만 'YYYY-MM-DD' (#/tx?day=) */
  day?: string | null;
  /** 모든 기간 (#/tx?all=1) */
  all?: boolean;
  /** 날짜가 없거나 읽을 수 없는 내역만 (#/tx?undated=1) */
  undated?: boolean;
  /** 유형. 'all' 이나 빈 값이면 전부 */
  type?: string;
  /** 소분류 또는 대분류 이름 (#/tx?cat=) */
  cat?: string | null;
  /** 계좌·카드·포인트 id (#/tx?acc=) */
  acc?: string | null;
  /**
   * 가게 (#/tx?store=, 통계의 가게 순위): normStore 가 같은 가게 ('스타벅스 역삼점'·'(주)스타벅스').
   * 가게가 빈 환불은 원래 결제의 가게로 본다 (통계의 가게별 합계와 같은 묶음)
   */
  store?: string | null;
  /** 검색어 (lib/analytics.ts parseQuery) */
  query?: string;
}

/** 화면 설정(기간·유형·검색어)과 주소의 조건(day·all·undated·cat·acc·store) → 목록 조건. 목록과 시트가 같이 쓴다 */
export function filterOf(ui: { period: string; txType?: string; txQuery?: string }, params: URLSearchParams): ListFilter {
  return {
    period: ui.period, day: params.get('day'), all: params.has('all'), undated: params.has('undated'),
    type: ui.txType || 'all', cat: params.get('cat'), acc: params.get('acc'), store: params.get('store'), query: ui.txQuery ?? '',
  };
}

export interface ListResult {
  /** 보일 거래 (받은 순서 = compareTx 순서) */
  list: Tx[];
  /** 검색·분류·계좌 조건이 있을 때, 기간(하루) 밖에서 맞는 수 (날짜 확인 필요 포함). 모든 기간·날짜 확인 필요 보기면 0 */
  outside: number;
  /** 그런 조건 없이 기간을 볼 때, 날짜가 없거나 읽을 수 없는 내역 수 (유형 조건은 따른다) */
  undated: number;
}

/** 날짜가 없거나 읽을 수 없어(없는 날짜 포함) 어느 기간에도 들지 않는 내역 */
export const isUndated = (t: Tx) => !isDataDate(t.date);

const hasType = (f: ListFilter) => !!f.type && f.type !== 'all';
/** 분류 조건: 적힌 이름 그대로, 또는 그 분류의 대분류·소분류 ('대분류/소분류'·분류 별칭도. 통계의 소분류 묶음과 같게) */
function inCat(cfg: Config, cat: unknown, want: string) {
  if (cat === want) return true;
  const { major, sub } = catInfo(cfg, cat);
  return major.name === want || sub === want;
}
const hasQuery = (f: ListFilter) => !!f.query && !!f.query.trim();

type Find = (id: string) => Tx | null | undefined;
/** 가게 조건으로 볼 가게: 적은 가게, 없는 환불은 원래 결제의 가게 */
function storeOf(t: Tx, find?: Find): string {
  const own = t.store ? String(t.store) : '';
  if (own || t.refundOf == null || t.refundOf === '' || !find) return own;
  const o = find(String(t.refundOf));
  return o?.store ? String(o.store) : '';
}
/** 가게 비교 키 (통계의 가게별 합계와 같다): normStore, 글자·숫자가 없는 이름은 그대로 */
const storeKey = (s: string) => normStore(s) || s.trim();

/** 화면에 거른 조건이 있는지 (빈 화면 글, 조건 지우기) */
export function isFiltered(f: ListFilter) {
  return hasType(f) || hasQuery(f) || !!(f.cat || f.acc || f.store || f.day || f.all || f.undated);
}

/** 범위: 날짜 확인 필요 보기는 날짜를 읽을 수 없는 것만, 모든 기간은 전부, 아니면 그 기간(하루)의 읽을 수 있는 날짜 */
function inScope(t: Tx, f: ListFilter) {
  const u = isUndated(t);
  return f.undated ? u : !!f.all || (!u && (t.date as string).startsWith(f.day || f.period));
}
/** 조건(유형·분류·계좌·가게·검색어)에 맞는지 보는 함수. find: 가게가 빈 환불의 원래 결제 */
function matcher(cfg: Config, f: ListFilter, find?: Find) {
  const parsed = parseQuery(f.query);
  const type = hasType(f) ? f.type : null;
  const store = f.store ? storeKey(f.store) : null;
  return (t: Tx) => (!type || txType(t) === type)
    && (!f.cat || [t.cat, ...txCats(t)].some((c) => inCat(cfg, c, f.cat!))) // 내역 줄마다 적은 분류도 (빈 분류는 미분류)
    && (!f.acc || touches(cfg, t, f.acc))
    && (store == null || storeKey(storeOf(t, find)) === store)
    && (!parsed.length || matchTx(cfg, t, parsed));
}

/**
 * sorted(보이는 거래 전부, compareTx 순서)에서 목록을 고른다. 순서는 그대로 둔다.
 * 기간·하루 보기에는 날짜를 읽을 수 있는 내역만 들어가고, 나머지는 '날짜 확인 필요'(undated)와 '모든 기간'(all)에서 보인다.
 */
export function selectTxs(cfg: Config, sorted: readonly Tx[], f: ListFilter): ListResult {
  let byId: Map<string, Tx> | null = null;
  const find = (id: string) => (byId ??= new Map(sorted.map((t) => [t.id, t]))).get(id);
  const ok = matcher(cfg, f, find);
  const searching = !!(hasQuery(f) || f.cat || f.acc || f.store);
  const list: Tx[] = [];
  let outside = 0, undated = 0;
  for (const t of sorted) {
    if (inScope(t, f)) {
      if (ok(t)) list.push(t);
    } else if (f.all || f.undated) continue;
    else if (searching) { if (ok(t)) outside++; }
    else if (isUndated(t) && ok(t)) undated++;
  }
  return { list, outside, undated };
}

/**
 * 한 건이 지금 목록(f)에 보이는지 (selectTxs 와 같은 범위·조건). 시트에서 추가하거나 고친 줄이 목록에서 빠지면 알리려고.
 * find: 가게가 빈 환불의 원래 결제 (가게 조건)
 */
export function inView(cfg: Config, t: Tx, f: ListFilter, find?: Find): boolean {
  return inScope(t, f) && matcher(cfg, f, find)(t);
}

/**
 * 시트에서 추가하거나 고친 줄이 지금 목록(f)에서 빠질 때 알릴 글. 보이면 null.
 * 다른 기간으로 갔으면 그 달(하루 보기면 그날), 조건 탓이면 그렇게. 날짜 확인 필요 보기에서 날짜를 고친 줄은 '날짜를 고쳐 … 옮겼어요'
 * (새 줄은 늘 읽을 수 있는 날짜라 그 보기에서 빠지지만 고친 것이 아니다, ui-3)
 */
export function hiddenNote(cfg: Config, t: Tx, f: ListFilter, kind: 'add' | 'edit', find?: Find): string | null {
  if (inView(cfg, t, f, find)) return null;
  if (isDataDate(t.date) && inView(cfg, t, { ...f, all: true, undated: false }, find)) {
    const where = f.day && !f.all && !f.undated ? fmtDay(t.date.slice(0, 10)) : fmtMonth(t.date.slice(0, 7));
    if (f.undated && kind === 'edit') return `날짜를 고쳐 ${where} 내역으로 옮겼어요`;
    return `${where} 내역으로 ${kind === 'add' ? '추가했어요' : '옮겼어요'} (지금 목록에는 안 보여요)`;
  }
  return `${kind === 'add' ? '추가했어요' : '고쳤어요'} (조건에 맞지 않아 목록에는 안 보여요)`;
}

/** 같은 날짜끼리 묶는다 (목록 순서대로). 날짜 확인 필요 내역은 맨 앞의 한 묶음 (day '') */
export function groupDays(list: readonly Tx[]): Array<{ day: string; txs: Tx[] }> {
  const bad: Tx[] = [], days = new Map<string, Tx[]>();
  for (const t of list) {
    if (isUndated(t)) { bad.push(t); continue; }
    const d = (t.date as string).slice(0, 10);
    let a = days.get(d);
    if (!a) days.set(d, (a = []));
    a.push(t);
  }
  const out = [...days].map(([day, txs]) => ({ day, txs }));
  return bad.length ? [{ day: '', txs: bad }, ...out] : out;
}

/** 하루 묶음 머리의 지출 합계: '−12,000원', 환불이 더 크면 '+10,000원' (환불 줄의 금액 표시와 같게), 0 이면 '' */
export const dayTotalText = (total: number) => (Math.abs(total) < 0.5 ? '' : swon(-total));

/** 지출·수입 합계 (환불처럼 음수인 지출은 뺀다) */
export function totals(list: readonly Tx[]) {
  let exp = 0, inc = 0;
  for (const t of list) {
    const k = txType(t);
    if (k === 'expense') exp += Number(t.amount) || 0;
    else if (k === 'income') inc += Number(t.amount) || 0;
  }
  return { exp, inc };
}

/** 빈 목록의 글: 조건 탓인지, 그 기간에 기록이 없는지 (지나간 기간이면 '아직' 을 빼고) */
export function emptyText(p: Period, today: string, filtered: boolean) {
  if (filtered) return '조건에 맞는 내역이 없습니다.';
  const now = today >= p.from && today <= p.to;
  if (now) return p.isYear ? '올해는 아직 기록이 없습니다.' : '이번 달에는 아직 기록이 없습니다.';
  return `${p.label}에는 ${today < p.from ? '아직 ' : ''}기록이 없습니다.`;
}

/** 빈 시트의 글: 조건 탓이면 그렇게(맨 위 줄에 적어도 목록에 안 보일 수 있다), 아니면 기간의 빈 글과 맨 위 줄에 적는 법 */
export function sheetEmptyText(p: Period, today: string, filtered: boolean) {
  return filtered ? emptyText(p, today, true) : `${emptyText(p, today, false)} 맨 위 줄에 적고 Enter를 누르면 추가됩니다.`;
}

/** 위쪽 바에서 기간을 바꾸면 지울 경로 조건: 새 기간 밖의 하루(day), 모든 기간(all), 날짜 확인 필요(undated) */
export function staleParams(params: URLSearchParams, period: string): string[] {
  const out: string[] = [];
  const day = params.get('day');
  if (day && !day.startsWith(period)) out.push('day');
  if (params.has('all')) out.push('all');
  if (params.has('undated')) out.push('undated');
  return out;
}

/** params 에 patch 를 더한 쿼리 문자열 (null 은 지움) */
export function withParams(params: URLSearchParams, patch: Record<string, string | null>) {
  const p = new URLSearchParams(params);
  for (const [k, v] of Object.entries(patch)) if (v == null) p.delete(k); else p.set(k, v);
  return p.toString();
}

/** '더 보기' 단추: 실제로 더 보이는 수, 남은 수가 더 많으면 괄호로 */
export function moreLabel(rest: number, step = 300) {
  return rest > step ? `${num(step)}건 더 보기 (남은 ${num(rest)}건)` : `${num(rest)}건 더 보기`;
}
