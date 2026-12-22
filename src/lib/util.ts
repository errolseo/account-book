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
/** 데이터의 날짜·시각은 이 시간대의 벽시계 시각으로 적는다 */
export const DATA_TZ = 'Asia/Seoul';
const DATA_OFFSET_MIN = 9 * 60; // Asia/Seoul = UTC+9, 서머타임 없음
export const pad = (n: number | string) => String(n).padStart(2, '0');
export function nowStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const todayStr = () => nowStr().slice(0, 10);
const DATE_SEP = /^(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})\.?/;
const DATE_COMPACT = /^(\d{4})(\d{2})(\d{2})/;
const TIME_RE = /^(?:(\d{1,2}):(\d{2})(?::(\d{2}))?|(\d{2})(\d{2})(\d{2})?)(?:[.,]\d+)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
/**
 * 날짜 → 'YYYY-MM-DD HH:MM' (시각이 없으면 'YYYY-MM-DD'). 초는 버린다.
 * 받는 형식: 2026-12-07 · 2026.12.7 · 2026/12/07 · 20261207, 시각은 9:05 · 09:05:33 · 0905 · 090533
 * Z, +09:00, -0500 같은 시간대가 붙으면 한국 시간으로 바꾼다 (기기 시간대와 무관).
 * 해석할 수 없거나 없는 날짜·시각이면 받은 그대로 돌려준다 (검사에서 걸러낸다).
 */
export function normDate(s: unknown): string {
  if (s == null || s === '') return '';
  if (s instanceof Date) return nowStr(s);
  const str = String(s).trim();
  const sep = DATE_SEP.exec(str);
  const m = sep || DATE_COMPACT.exec(str);
  if (!m) return String(s);
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > lastDay(y, mo)) return String(s);
  let rest = str.slice(m[0].length);
  if (!rest) return ymd(y, mo, d);
  const gap = /^[ Tt]*/.exec(rest)![0];
  if (sep && !gap) return String(s); // 2026-12-071 같은 것
  rest = rest.slice(gap.length);
  const t = TIME_RE.exec(rest);
  if (!t) return String(s);
  const h = +(t[1] ?? t[4]), mi = +(t[2] ?? t[5]), sec = +(t[3] ?? t[6] ?? 0);
  if (h > 23 || mi > 59 || sec > 59) return String(s);
  if (!t[7]) return `${ymd(y, mo, d)} ${pad(h)}:${pad(mi)}`;
  const off = /^([+-])(\d{2}):?(\d{2})?$/.exec(t[7]); // 없으면 Z (UTC)
  const oh = off ? +off[2] : 0, om = off ? +(off[3] ?? 0) : 0;
  if (oh > 14 || om > 59) return String(s);
  const offMin = (off?.[1] === '-' ? -1 : 1) * (oh * 60 + om);
  const k = new Date(Date.UTC(y, mo - 1, d, h, mi) + (DATA_OFFSET_MIN - offMin) * 60000);
  return `${ymd(k.getUTCFullYear(), k.getUTCMonth() + 1, k.getUTCDate())} ${pad(k.getUTCHours())}:${pad(k.getUTCMinutes())}`;
}
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/**
 * 사람이 입력한 날짜 → 'YYYY-MM-DD HH:MM' (시각을 안 쓰면 'YYYY-MM-DD'). 해석할 수 없으면 null.
 * 받는 예: 2026-12-17 12:47 · 2026. 12. 17. 오후 12:47 · 2026년 12월 17일 · 26-12-17 · 20261217
 *         12-17 · 12/17 · 12.17 (연도는 opts.year) · 17 (opts.month 의 17일) · 오늘/어제/그제 · 15:30 (오늘)
 * opts.latest('YYYY-MM-DD'): 주면 연도 없이 적은 '12-17'은 opts.year 대신 이 날 이전(이 날 포함) 1년 안의 날로 읽는다
 *   (오늘 기준으로 연도를 고른다: 1월 초에 붙여넣은 지난 12월 명세서가 다음 해 12월이 되지 않게. 그 1년 안에 없는 날이면 null)
 */
export function parseDateInput(input: unknown, opts: { now?: string; year?: string; month?: string; latest?: string } = {}): string | null {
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
    else if ((m = t.match(/^(\d{1,2})-(\d{1,2})$/))) {
      const mo = +m[1], d = +m[2], lim = opts.latest;
      if (!lim) date = valid(+year, mo, d);
      else { // latest 와 같은 해, 그보다 늦으면 전년 (2월 29일이 두 해 다 없으면 null)
        const ly = +lim.slice(0, 4);
        date = [valid(ly, mo, d), valid(ly - 1, mo, d)].find((x) => x != null && x <= lim) ?? null;
      }
    } else if ((m = t.match(/^(\d{1,2})$/))) date = valid(+month.slice(0, 4), +month.slice(5, 7), +m[1]);
    else return null;
  }
  if (!date) return null;
  return hh == null ? date : `${date} ${pad(hh)}:${pad(mi!)}`;
}
/**
 * 날짜 칸에 적은 글자 → 'YYYY-MM-DD HH:MM' (시각을 안 쓰면 'YYYY-MM-DD'). 읽을 수 없으면 null.
 * 파일 형식(2026-12-17 12:47 · 2026.12.17 · ISO 시각)은 normDate 로, 그 밖은 시트의 날짜 칸과 같이 읽는다
 * ('어제 21:30', '15:30', '12-17 9:05'. 연도 없는 날짜는 오늘부터 두 달 뒤까지 중 가장 가까운 지난 날)
 */
export function readDateText(input: unknown, now = nowStr()): string | null {
  const exact = normDate(input);
  if (isDataDate(exact)) return exact;
  return parseDateInput(input, { now, latest: addMonthsDate(now.slice(0, 10), 2) });
}
/** 표 칸에 보여 줄 날짜: 같은 해면 연도를 뺀다 ('12-17 12:47') */
export const fmtCellDate = (date: string | undefined, year: string) => (date && year && date.startsWith(`${year}-`) ? date.slice(5) : date || '');
export const parseYmd = (s: string): [number, number, number] => [+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10)];
export const lastDay = (y: number, m: number) => new Date(y, m, 0).getDate();
const DATA_DATE = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/;
/** 저장 형식('YYYY-MM-DD' 또는 'YYYY-MM-DD HH:MM')이고 실제로 있는 날짜·시각인지 (장부·검사·목록 공용) */
export function isDataDate(s: unknown): s is string {
  const m = typeof s === 'string' ? DATA_DATE.exec(s) : null;
  if (!m) return false;
  const mo = +m[2], d = +m[3];
  return mo >= 1 && mo <= 12 && d >= 1 && (d <= 28 || d <= lastDay(+m[1], mo)) && (m[4] == null || (+m[4] <= 23 && +m[5] <= 59));
}
export function addMonths(y: number, m: number, k: number): [number, number] {
  const t = y * 12 + (m - 1) + k;
  return [Math.floor(t / 12), (((t % 12) + 12) % 12) + 1];
}
export function addDays(s: string, k: number) {
  const [y, m, d] = parseYmd(s);
  const t = new Date(y, m - 1, d + k);
  return ymd(t.getFullYear(), t.getMonth() + 1, t.getDate());
}
/** 'YYYY-MM-DD' 의 k개월 뒤(음수면 앞) 같은 날. 그 달에 없는 날이면 말일 */
export function addMonthsDate(s: string, k: number) {
  const [y, m] = addMonths(+s.slice(0, 4), +s.slice(5, 7), k);
  return ymd(y, m, Math.min(+s.slice(8, 10), lastDay(y, m)));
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
/** 무작위 base36 문자열 */
export function randomId(len = 10) {
  const b = new Uint8Array(len);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => B36[x % 36]).join('');
}
let lastIdTime = 0;
/**
 * 새 거래 id: 만든 시각(ms, base36 9자) + 무작위 4자. 나중에 만든 id 가 뒤로 정렬된다
 * (같은 ms 에 여러 개를 만들어도 이 기기 안에서는 순서가 유지되도록 시각을 1ms 씩 민다).
 * len 을 주면 예전처럼 무작위 len 자 (짧은 id 제안용).
 */
export function newId(len?: number) {
  if (len != null) return randomId(len);
  lastIdTime = Math.max(Date.now(), lastIdTime + 1);
  return lastIdTime.toString(36).padStart(9, '0') + randomId(4);
}
const FNV64_OFFSET = 0xcbf29ce484222325n, FNV64_PRIME = 0x100000001b3n, MASK64 = (1n << 64n) - 1n;
const utf8 = new TextEncoder();
/** FNV-1a 64bit (UTF-8 바이트) → base36 13자 (앞을 0으로 채움). 결정적 id 생성용, 브라우저·Node 결과 동일 */
export function hash64(s: string) {
  let h = FNV64_OFFSET;
  for (const b of utf8.encode(s)) h = ((h ^ BigInt(b)) * FNV64_PRIME) & MASK64;
  return h.toString(36).padStart(13, '0');
}
/**
 * '…점'으로 끝나지만 지점이 아니라 업종인 이름: '롯데 면세점'과 '롯데 백화점'은 다른 가게다.
 * 세 글자 이상은 끝이 같으면('잠실면세점'), 두 글자는 낱말 전체가 같을 때만 ('강서점'·'원주점'은 지점)
 */
const BIZ_LONG = ['백화점', '면세점', '편의점', '정육점', '문구점', '안경점', '할인점', '제과점', '철물점', '잡화점', '음식점', '분식점', '전문점', '양복점'];
const BIZ_SHORT = new Set(['서점', '매점', '상점', '주점']);
const isBranch = (w: string) => w.endsWith('점') && !BIZ_SHORT.has(w) && !BIZ_LONG.some((b) => w.endsWith(b));
/**
 * 가게 이름 비교용 키: NFKC·소문자, (주)·㈜·주식회사·(유)·유한회사 제거,
 * 끝의 '…점'(지점) 낱말은 앞에 이름이 남을 때만 뺀다(업종 이름 백화점·편의점 등은 그대로), 글자·숫자만 남긴다.
 * '스타벅스 강남역점' → '스타벅스', '롯데 면세점' → '롯데면세점'
 */
export function normStore(s: unknown): string {
  if (s == null) return '';
  const t = String(s).normalize('NFKC').toLowerCase().replace(/\(주\)|㈜|주식회사|\(유\)|유한회사/g, ' ').trim();
  const keep = (x: string) => x.replace(/[^\p{L}\p{N}]/gu, '');
  const words = t.split(/\s+/);
  if (words.length > 1 && isBranch(keep(words[words.length - 1]))) {
    const rest = keep(words.slice(0, -1).join(''));
    if (rest) return rest;
  }
  return keep(t);
}
const LATIN = /\p{Script=Latin}/u, DIGIT = /\p{N}/u;
/**
 * 정규화한 가게 이름(key)이 정규화한 이름(name)으로 시작하는지, 낱말 경계에서만 (가게 적립 규칙·가게 추측 공용).
 * 영문 뒤에 영문, 숫자 뒤에 숫자가 이어지면 다른 이름이다: 'cu역삼점'·'gs25역삼'은 맞고 'cuckoo'·'gs250'은 아니다.
 * 한글은 붙여 써도 같은 이름으로 본다 ('스타벅스코리아')
 */
export function storePrefix(key: string, name: string): boolean {
  if (!name || !key.startsWith(name)) return false;
  if (key.length === name.length) return true;
  const a = name.slice(-1), b = key.charAt(name.length);
  return !((LATIN.test(a) && LATIN.test(b)) || (DIGIT.test(a) && DIGIT.test(b)));
}
/** 조사 짝: '받침 있을 때/없을 때' */
export type JosaPair = '을/를' | '이/가' | '은/는' | '과/와' | '으로/로';
/** 숫자를 읽을 때 끝소리 (0 은 영·십·백·천·만 모두 받침, 1 일·7 칠·8 팔 은 ㄹ) */
const DIGIT_END: Record<string, 0 | 1 | 2> = { 0: 1, 1: 2, 2: 0, 3: 1, 4: 0, 5: 0, 6: 1, 7: 2, 8: 2, 9: 0 };
/** 대문자 약어의 글자 이름 끝소리 (L 엘·R 알 은 ㄹ, M 엠·N 엔 은 받침) */
const LETTER_END: Record<string, 0 | 1 | 2> = { L: 2, R: 2, M: 1, N: 1 };
/** 끝소리: 0 받침 없음, 1 받침, 2 ㄹ 받침, null 모름 (영어 낱말·기호) */
function endSound(word: string): 0 | 1 | 2 | null {
  const s = word.replace(/[\s'"‘’“”`)\]}>.,·…!?]+$/u, '');
  const ch = s.slice(-1);
  if (!ch) return null;
  const c = ch.charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) { const t = (c - 0xac00) % 28; return t === 0 ? 0 : t === 8 ? 2 : 1; }
  if (ch in DIGIT_END) return DIGIT_END[ch];
  // 약어(대문자 세 글자 이하, 모음 하나 이하)는 글자 이름으로 읽는다 (CU 씨유, IBK). NAVER·ONE 처럼 낱말로 읽는 이름은 모른다
  const run = /[A-Za-z]+$/.exec(s)?.[0];
  if (run && run === run.toUpperCase() && run.length <= 3 && (run.match(/[AEIOU]/g)?.length ?? 0) <= 1) return LETTER_END[ch] ?? 0;
  return null;
}
/**
 * 낱말 뒤에 붙일 조사 (받침에 맞춰): josa('스타벅스코리아', '을/를') → '를'.
 * 읽는 법을 모르면(영어 낱말 등) 둘 다 적는다: '을(를)', '(으)로'
 */
export function josa(word: string, pair: JosaPair): string {
  const [withEnd, without] = pair.split('/');
  const e = endSound(String(word ?? ''));
  if (e === null) return pair === '으로/로' ? '(으)로' : `${withEnd}(${without})`;
  if (pair === '으로/로') return e === 1 ? withEnd : without;
  return e === 0 ? without : withEnd;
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
