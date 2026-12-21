// 공통 유틸: 숫자/날짜 포맷, id, 비교 함수 (의존성 없음)

/* ---------- 숫자 ---------- */
const NF = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
const NF2 = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
export const num = (n: unknown) => NF.format(Math.round(Number(n) || 0) || 0);
export const num2 = (n: unknown) => NF2.format(Number(n) || 0);
export const won = (n: unknown) => num(n) + '원';
/** 부호 있는 금액: +1,000원 / −1,000원 */
export const swon = (n: number) => (n > 0.5 ? '+' : n < -0.5 ? '−' : '') + num(Math.abs(n)) + '원';
const trimNum = (x: number, d: number) => String(Number(x.toFixed(d)));
/** 축/요약용 짧은 표기: 9,800 / 1.5만 / 123만 / 1.2억 */
export function compact(n: number) {
  const a = Math.abs(Number(n) || 0), s = n < 0 ? '−' : '';
  if (a >= 1e8) return s + trimNum(a / 1e8, 1) + '억';
  if (a >= 1e4) return s + trimNum(a / 1e4, a >= 1e6 ? 0 : 1) + '만';
  return s + num(a);
}
export const pct = (x: number, d = 0) => (Number.isFinite(x) ? (x * 100).toFixed(d) : '0') + '%';
export function sum<T>(arr: readonly T[], f: (x: T) => unknown = (x) => x) {
  return arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);
}

/* ---------- 날짜 (문자열 'YYYY-MM-DD HH:MM' 기준, 로컬 시간) ---------- */
export const pad = (n: number | string) => String(n).padStart(2, '0');
export function nowStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const todayStr = () => nowStr().slice(0, 10);
/** '2026.12.7 9:05', '2026-12-07T09:05:33' 등을 '2026-12-07 09:05'로. 날짜만 있으면 날짜만 */
export function normDate(s: unknown): string {
  if (s == null || s === '') return '';
  if (s instanceof Date) return nowStr(s);
  const m = String(s).trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})\.?(?:[ T]+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?/);
  if (!m) return String(s);
  return `${m[1]}-${pad(m[2])}-${pad(m[3])}` + (m[4] != null ? ` ${pad(m[4])}:${m[5]}` : '');
}
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/**
 * 사람이 입력한 날짜 → 'YYYY-MM-DD HH:MM' (시각을 안 쓰면 'YYYY-MM-DD'). 해석할 수 없으면 null.
 * 받는 예: 2026-12-17 12:47 · 2026. 12. 17. 오후 12:47 · 2026년 12월 17일 · 26-12-17 · 20261217
 *         12-17 · 12/17 · 12.17 (연도는 opts.year) · 17 (opts.month 의 17일) · 오늘/어제/그제 · 15:30 (오늘)
 */
export function parseDateInput(input: unknown, opts: { now?: string; year?: string; month?: string } = {}): string | null {
  const now = opts.now ?? nowStr();
  const year = opts.year ?? now.slice(0, 4);
  const month = opts.month ?? now.slice(0, 7);
  let s = String(input ?? '').trim().replace(/\s+/g, ' ');
  if (!s) return null;
  let hh: number | null = null, mi: number | null = null;
  const tm = s.match(/(?:^|[ T])(?:(오전|오후|AM|PM)\s*)?(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(오전|오후|AM|PM)?$/i);
  if (tm) {
    let h = +tm[2];
    const ap = tm[1] || tm[4];
    if (ap) {
      if (h > 12) return null;
      const pm = /오후|pm/i.test(ap);
      h = h === 12 ? (pm ? 12 : 0) : pm ? h + 12 : h;
    }
    if (h > 23 || +tm[3] > 59) return null;
    hh = h;
    mi = +tm[3];
    s = s.slice(0, tm.index).trim();
  }
  const today = now.slice(0, 10);
  const valid = (y: number, m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m) ? ymd(y, m, d) : null);
  let date: string | null;
  if (!s || /^(오늘|today)$/i.test(s)) date = today;
  else if (/^(어제|yesterday)$/i.test(s)) date = addDays(today, -1);
  else if (/^(그제|그저께)$/.test(s)) date = addDays(today, -2);
  else {
    const t = s.replace(/년|월/g, '-').replace(/일/g, '').replace(/\s/g, '').replace(/[./]/g, '-').replace(/^-+|-+$/g, '');
    let m: RegExpMatchArray | null;
    if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) date = valid(+m[1], +m[2], +m[3]);
    else if ((m = t.match(/^(\d{2})-(\d{1,2})-(\d{1,2})$/))) date = valid(2000 + +m[1], +m[2], +m[3]);
    else if ((m = t.match(/^(\d{4})(\d{2})(\d{2})$/))) date = valid(+m[1], +m[2], +m[3]);
    else if ((m = t.match(/^(\d{1,2})-(\d{1,2})$/))) date = valid(+year, +m[1], +m[2]);
    else if ((m = t.match(/^(\d{1,2})$/))) date = valid(+month.slice(0, 4), +month.slice(5, 7), +m[1]);
    else return null;
  }
  if (!date) return null;
  return hh == null ? date : `${date} ${pad(hh)}:${pad(mi!)}`;
}
/** 표 칸에 보여 줄 날짜: 같은 해면 연도를 뺀다 ('12-17 12:47') */
export const fmtCellDate = (date: string | undefined, year: string) => (date && year && date.startsWith(`${year}-`) ? date.slice(5) : date || '');
export const parseYmd = (s: string): [number, number, number] => [+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10)];
export const lastDay = (y: number, m: number) => new Date(y, m, 0).getDate();
export function addMonths(y: number, m: number, k: number): [number, number] {
  const t = y * 12 + (m - 1) + k;
  return [Math.floor(t / 12), (((t % 12) + 12) % 12) + 1];
}
export function addDays(s: string, k: number) {
  const [y, m, d] = parseYmd(s);
  const t = new Date(y, m - 1, d + k);
  return ymd(t.getFullYear(), t.getMonth() + 1, t.getDate());
}
export function monthAdd(ym: string, k: number) {
  const [y, m] = addMonths(+ym.slice(0, 4), +ym.slice(5, 7), k);
  return `${y}-${pad(m)}`;
}
export const daysInYm = (ym: string) => lastDay(+ym.slice(0, 4), +ym.slice(5, 7));
export const WD = ['일', '월', '화', '수', '목', '금', '토'];
export const weekday = (s: string) => {
  const [y, m, d] = parseYmd(s);
  return new Date(y, m - 1, d).getDay();
};
export function dayDiff(a: string, b: string) {
  const [y1, m1, d1] = parseYmd(a), [y2, m2, d2] = parseYmd(b);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 864e5);
}
export const fmtMonth = (ym: string) => `${+ym.slice(0, 4)}년 ${+ym.slice(5, 7)}월`;
export const fmtMD = (s: string) => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
export const fmtDay = (s: string) => `${+s.slice(5, 7)}월 ${+s.slice(8, 10)}일 (${WD[weekday(s)]})`;
export const fmtTime = (s: string | undefined) => (s && s.length > 10 ? s.slice(11, 16) : '');
export function dday(date: string, today: string) {
  const n = dayDiff(today, date);
  return n === 0 ? 'D-Day' : n > 0 ? `D-${n}` : `D+${-n}`;
}

/* ---------- id / 비교 ---------- */
const B36 = '0123456789abcdefghijklmnopqrstuvwxyz';
export function newId(len = 10) {
  const b = new Uint8Array(len);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => B36[x % 36]).join('');
}
/** FNV-1a 32bit → base36 (결정적 id 생성용) */
export function hashStr(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
/** 키 정렬 JSON (내용 비교용) */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).sort().filter((k) => o[k] !== undefined)
      .map((k) => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}';
  }
  return v === undefined ? 'null' : JSON.stringify(v);
}
export const same = (a: unknown, b: unknown) => a === b || stable(a) === stable(b);
export const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
export const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export interface Debounced<A extends unknown[]> {
  (...a: A): void;
  cancel(): void;
  pending(): boolean;
}
export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): Debounced<A> {
  let t: ReturnType<typeof setTimeout> | null = null;
  const f = ((...a: A) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...a); }, ms);
  }) as Debounced<A>;
  f.cancel = () => { if (t) clearTimeout(t); t = null; };
  f.pending = () => t !== null;
  return f;
}
export function groupBy<T, K>(arr: readonly T[], keyFn: (x: T) => K) {
  const m = new Map<K, T[]>();
  for (const x of arr) {
    const k = keyFn(x);
    let list = m.get(k);
    if (!list) m.set(k, (list = []));
    list.push(x);
  }
  return m;
}
