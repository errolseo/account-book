// 데이터 모델: 문서(거래) 정규화, 설정 기본값, 파일 <-> 데이터셋 변환, JSON 직렬화
//
// 저장소 구조 (데이터 저장소, private):
//   config.json      분류·계좌·카드·포인트·감춘 내역 설정
//   tx/2026.json     거래 문서 배열 (한 줄에 한 건). tx/ 아래 *.json 은 모두 읽는다.
//
// 거래 문서는 자유 형식이다. 아래 키만 앱이 해석하고, 나머지 키는 그대로 보존·표시한다.

import { normDate, hashStr, stable, isObj } from './util.ts';
import { parseAmount } from './expr.ts';
import type { Account, Category, Config, Dataset, PayEntry, Tx, TxType } from './types.ts';

export const TX_KEYS = [
  'id', 'date', 'type', 'hidden', 'cat', 'amount', 'expr', 'store', 'item', 'pay', 'installments', 'earn',
  'account', 'from', 'to', 'toAmount', 'card', 'balance', 'units', 'tags', 'memo', 'enc',
] as const;
export const KNOWN_KEYS = new Set<string>(TX_KEYS);
export const TYPE_LABEL: Record<TxType, string> = { expense: '지출', income: '수입', transfer: '이체', point: '포인트', balance: '잔액 설정', bill: '카드 청구액' };
export const txType = (t: { type?: unknown }): TxType | string => (t.type as string) || 'expense';
export const typeLabel = (type: string) => TYPE_LABEL[type as TxType] || type;

export const ACCOUNT_KINDS: Record<string, string> = { bank: '은행 계좌', cash: '현금', wallet: '페이머니·선불', saving: '예적금', invest: '투자', point: '포인트', other: '기타' };
export const CARD_KINDS: Record<string, string> = { credit: '신용카드', debit: '체크카드', pay: '간편결제' };
export const isPoint = (a: { kind?: unknown } | null | undefined) => a?.kind === 'point';

export interface PayItem { method: string; amount: number; units?: number; [k: string]: unknown }

/** pay 필드 → [{method, amount, units?}]. 문자열 / 배열 / {수단: 금액} 맵 모두 허용 */
export function payList(tx: Pick<Tx, 'pay' | 'amount'>): PayItem[] {
  const p = tx.pay, total = Number(tx.amount) || 0;
  if (p == null || (p as unknown) === '') return [];
  if (typeof p === 'string') return [{ method: p, amount: total }];
  let list: PayEntry[];
  if (Array.isArray(p)) {
    list = p.map((e): PayEntry | null => (typeof e === 'string'
      ? { method: e }
      : isObj(e) ? { ...e, method: e.method ?? e.m ?? e.by, amount: e.amount ?? e.amt } : null)).filter((e): e is PayEntry => !!e);
  } else if (isObj(p)) {
    list = Object.entries(p).map(([method, v]) => (isObj(v) ? { ...(v as PayEntry), method } : { method, amount: v as number | string | null }));
  } else return [];
  const fixed = list.filter((e) => e.amount != null && e.amount !== '').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const open = list.filter((e) => e.amount == null || e.amount === '');
  for (const e of open) e.amount = (total - fixed) / open.length; // 금액 없는 항목 = 나머지
  return list.filter((e) => e.method != null && e.method !== '')
    .map((e) => ({ ...e, method: String(e.method), amount: Number(e.amount) || 0 }) as PayItem);
}

/** earn 필드 → [{point, amount}]. {포인트: 적립량} 맵 또는 배열 */
export function earnList(tx: Pick<Tx, 'earn'>): Array<{ point: string; amount: number }> {
  const e = tx.earn;
  if (!e) return [];
  if (Array.isArray(e)) {
    return e.filter(isObj).map((x) => ({ point: String(x.point ?? x.to ?? x.method ?? ''), amount: Number(x.amount ?? x.units) || 0 }))
      .filter((x) => x.point);
  }
  if (isObj(e)) return Object.entries(e).map(([point, v]) => ({ point, amount: Number(v) || 0 }));
  return [];
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' ||
  (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0);

/** 키 순서 정리 + 기본값/빈 값 제거 (알 수 없는 키는 뒤에 보존) */
export function canonicalTx<T extends Record<string, unknown>>(t: T): Tx {
  const out: Record<string, unknown> = {};
  for (const k of TX_KEYS) if (k in t && !isEmpty(t[k])) out[k] = t[k];
  for (const k of Object.keys(t)) if (!(k in out) && !KNOWN_KEYS.has(k) && !isEmpty(t[k])) out[k] = t[k];
  if (out.type === 'expense') delete out.type;
  if (out.hidden !== true) delete out.hidden;
  if (Number(out.installments) <= 1) delete out.installments;
  return out as Tx;
}

export const extraKeys = (t: Record<string, unknown>) => Object.keys(t).filter((k) => !KNOWN_KEYS.has(k));

/** 거래 한 줄 요약 (커밋 메시지·알림용). 감춘 내역은 내용을 드러내지 않는다 */
export function describeTx(t: Partial<Tx>) {
  if (t.hidden) return '감춘 내역';
  const type = txType(t);
  const what = t.store ? `[${t.store}] ${t.item ?? ''}`.trim() : t.item || t.memo || t.cat || '';
  const amt = t.amount != null ? `${Math.round(Number(t.amount)).toLocaleString('ko-KR')}` : '';
  return `${typeLabel(type)} ${amt} ${what}`.replace(/\s+/g, ' ').trim();
}

/* ---------- 설정 ---------- */
export function defaultConfig(): Config {
  return {
    version: 1,
    categories: [
      { name: '1. Food', icon: '🍚', color: 1, subs: ['식품', '외식', '회사', '아침', '간식', '음료', '과일', '유제품', '즉석밥'] },
      { name: '2. Goods', icon: '🧺', color: 2, subs: ['생활잡화', '생활용품', '주방용품', '세탁용품', '샤워용품', '생활가전'] },
      { name: '3. Fixed', icon: '🏠', color: 3, fixed: true, subs: ['월세', '관리', '전기', '가스', '통신', '보험', '구독', '대중교통'] },
      { name: '4. Medical', icon: '💊', color: 4, subs: ['병원', '조제약', '상비약', '영양제'] },
      { name: '5. Travel', icon: '✈️', color: 5, subs: ['항공', '호텔', '해외교통', '해외 식음료', '여행'] },
      { name: '6. Fashion', icon: '👕', color: 6, subs: ['의류', '신발', '잡화', '세탁'] },
      { name: '7. Beauty', icon: '💄', color: 7, subs: ['헤어', '화장품', '피부과'] },
      { name: '8. Date', icon: '💕', color: 8, subs: ['식사', '카페바', '디저트', '공간'] },
      { name: '9. Etc.', icon: '📦', color: 0, subs: ['서비스', '교통', '선물', '패키지', '온라인', '문화', '기타'] },
    ],
    incomeCategories: [
      { name: '수입', icon: '💰', color: 6, subs: ['급여', '상여', '이자', '환급', '용돈', '기타수입'] },
    ],
    accounts: [{ id: 'cash', name: '현금', kind: 'cash' }],
    cards: [],
  };
}

const CONFIG_ORDER = ['version', 'settings', 'categories', 'incomeCategories', 'catAliases', 'accounts', 'cards', 'vault'];
const normCat = (c: Record<string, unknown>): Category => ({
  ...c,
  name: String(c.name ?? ''),
  subs: Array.isArray(c.subs) ? c.subs.filter((s) => s != null && s !== '').map(String) : [],
});
const hasId = (a: unknown): a is { id: string; name: string } => isObj(a) && a.id != null && a.id !== '';

export function normalizeConfig(c: unknown): Config {
  if (!isObj(c)) return defaultConfig();
  const d: Record<string, unknown> = {};
  for (const k of CONFIG_ORDER) if (k in c) d[k] = c[k];
  for (const k of Object.keys(c)) if (!(k in d)) d[k] = c[k];
  d.version ??= 1;
  d.categories = Array.isArray(d.categories) ? d.categories.filter(isObj).map(normCat) : defaultConfig().categories;
  d.incomeCategories = Array.isArray(d.incomeCategories) ? d.incomeCategories.filter(isObj).map(normCat) : defaultConfig().incomeCategories;
  d.accounts = Array.isArray(d.accounts) ? d.accounts.filter(hasId) : [];
  d.cards = Array.isArray(d.cards) ? d.cards.filter(hasId) : [];
  return d as Config;
}

/* ---------- 분류 조회 ---------- */
export const UNCAT: Category = { name: '미분류', icon: '·', color: 0, subs: [] };
export interface CatHit { major: Category; sub: string; kind?: 'expense' | 'income' }
const catCache = new WeakMap<Config, Map<string, CatHit>>();
export function catIndex(cfg: Config) {
  let ix = catCache.get(cfg);
  if (ix) return ix;
  const m = new Map<string, CatHit>();
  const put = (key: string, v: CatHit) => { if (!m.has(key)) m.set(key, v); };
  (cfg.categories || []).forEach((major) => major.subs.forEach((sub) => put(sub, { major, sub, kind: 'expense' })));
  (cfg.incomeCategories || []).forEach((major) => major.subs.forEach((sub) => put(sub, { major, sub, kind: 'income' })));
  (cfg.categories || []).forEach((major) => put(major.name, { major, sub: major.name, kind: 'expense' }));
  (cfg.incomeCategories || []).forEach((major) => put(major.name, { major, sub: major.name, kind: 'income' }));
  catCache.set(cfg, m);
  return m;
}
/** cat 값(소분류명, '대분류/소분류', 예전 이름) → { major, sub } */
export function catInfo(cfg: Config, cat: unknown): CatHit {
  if (cat == null || cat === '') return { major: UNCAT, sub: '' };
  const ix = catIndex(cfg);
  let hit = ix.get(cat as string);
  if (!hit && typeof cat === 'string' && cat.includes('/')) hit = ix.get(cat.split('/').pop()!.trim());
  if (!hit && cfg.catAliases && cfg.catAliases[cat as string]) hit = ix.get(cfg.catAliases[cat as string]);
  return hit || { major: UNCAT, sub: String(cat) };
}

/* ---------- 파일 <-> 데이터셋 ---------- */
const TX_RE = /^tx\/[^/].*\.json$/;
export const CONFIG_FILE = 'config.json';
export const normPrefix = (p: unknown) => {
  const s = String(p || '').trim().replace(/^\/+|\/+$/g, '');
  return s ? s + '/' : '';
};
export const isDataPath = (path: string, prefix = '') =>
  path.startsWith(prefix) && (path.slice(prefix.length) === CONFIG_FILE || TX_RE.test(path.slice(prefix.length)));

function normalizeDoc(raw: Record<string, unknown>) {
  const t: Record<string, unknown> = { ...raw };
  if (t.date != null) t.date = normDate(t.date);
  for (const k of ['amount', 'toAmount', 'balance', 'units']) {
    const v = t[k];
    if (typeof v === 'string' && v.trim() !== '') {
      const p = parseAmount(v);
      if (!p.error) {
        t[k] = p.value;
        if (k === 'amount' && p.expr && !t.expr) t.expr = p.expr;
      }
    }
  }
  return t;
}

export interface FileError { path: string; message: string }

/**
 * { 경로: 텍스트 } → { config, txs, placement(id→경로), errors }
 * id 없는 문서에는 내용 해시로 결정적 id를 준다(여러 기기에서 같은 id가 나오도록).
 */
export function parseFiles(files: Record<string, string>, prefix = '') {
  const paths = Object.keys(files).filter((p) => isDataPath(p, prefix)).sort();
  let config: unknown = null;
  const txs: Tx[] = [], placement = new Map<string, string>(), errors: FileError[] = [], seen = new Map<string, number>();
  for (const path of paths) {
    let json: unknown;
    try {
      json = JSON.parse(files[path]);
    } catch (e) {
      errors.push({ path, message: (e as Error).message });
      continue;
    }
    if (path.slice(prefix.length) === CONFIG_FILE) {
      if (isObj(json)) config = json;
      else errors.push({ path, message: '최상위가 객체({ })가 아닙니다' });
      continue;
    }
    const arr = Array.isArray(json) ? json : isObj(json) && Array.isArray(json.transactions) ? json.transactions : null;
    if (!arr) {
      errors.push({ path, message: '최상위가 배열([ ])이 아닙니다' });
      continue;
    }
    for (const raw of arr) {
      if (!isObj(raw)) continue;
      let id = raw.id != null && raw.id !== '' ? String(raw.id) : 'h' + hashStr(stable(raw));
      const n = (seen.get(id) || 0) + 1;
      seen.set(id, n);
      if (n > 1) id = `${id}-${n}`;
      const t = normalizeDoc(raw) as Tx;
      t.id = id;
      txs.push(t);
      placement.set(id, path);
    }
  }
  return { config: normalizeConfig(config), txs, placement, errors };
}

const yearOf = (t: Tx) => (/^\d{4}/.test(t.date || '') ? t.date!.slice(0, 4) : 'misc');

/**
 * 데이터셋 → { 경로: 텍스트 }. 원격에 이미 있던 문서는 원래 파일에 그대로 두고
 * (사용자가 파일을 나눠 관리해도 존중), 새 문서는 tx/연도.json 에 넣는다.
 * 원격에 있던 tx 파일이 비게 되면 빈 배열로 덮어쓴다(삭제 반영).
 */
export function buildFiles(ds: Dataset, remoteFiles: Record<string, string> = {}, prefix = '') {
  const { placement } = parseFiles(remoteFiles, prefix);
  const out: Record<string, string> = { [prefix + CONFIG_FILE]: serializeConfig(ds.config) };
  const groups = new Map<string, Tx[]>();
  for (const p of Object.keys(remoteFiles)) {
    if (isDataPath(p, prefix) && p.slice(prefix.length) !== CONFIG_FILE) groups.set(p, []);
  }
  for (const t of ds.txs) {
    const y = yearOf(t);
    let p = placement.get(t.id);
    const m = p && /^tx\/(\d{4})\.json$/.exec(p.slice(prefix.length));
    if (!p || (m && m[1] !== y)) p = `${prefix}tx/${y}.json`;
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p)!.push(t);
  }
  for (const [p, arr] of groups) out[p] = serializeTxFile(arr);
  return out;
}

/* ---------- 직렬화 ---------- */
/** 거래 파일: 최신순, 한 줄에 한 건 (diff·직접 편집이 쉽도록) */
export function serializeTxFile(txs: Tx[]) {
  const sorted = [...txs].sort((a, b) => {
    const da = a.date || '', db = b.date || '';
    return da < db ? 1 : da > db ? -1 : String(a.id) < String(b.id) ? -1 : 1;
  });
  if (!sorted.length) return '[]\n';
  return '[\n' + sorted.map((t) => '  ' + JSON.stringify(canonicalTx(t))).join(',\n') + '\n]\n';
}

/** 짧은 배열/객체는 한 줄로, 긴 것은 펼쳐서 */
export function prettyJSON(v: unknown, ind = '', width = 100): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  const flat = JSON.stringify(v);
  if (ind && ind.length + flat.length <= width) return flat;
  const next = ind + '  ';
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    return '[\n' + v.map((x) => next + prettyJSON(x, next, width)).join(',\n') + '\n' + ind + ']';
  }
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined);
  if (!keys.length) return '{}';
  return '{\n' + keys.map((k) => next + JSON.stringify(k) + ': ' + prettyJSON(o[k], next, width - k.length - 4)).join(',\n') + '\n' + ind + '}';
}
export const serializeConfig = (cfg: Config) => prettyJSON(normalizeConfig(cfg)) + '\n';

export const pointAccounts = (cfg: Config): Account[] => cfg.accounts.filter((a) => a.kind === 'point');
export const cashAccounts = (cfg: Config): Account[] => cfg.accounts.filter((a) => a.kind !== 'point');
