// 데이터 검사: 문서 하나(validateTx)와 데이터 파일 전체(validateFiles).
// 앱과 검사 도구(npm run data:check)가 같은 규칙을 쓴다.
// 오류(error): 앱이 잘못 읽거나 버리는 값. 주의(warn): 읽히기는 하지만 확인할 값.
import { num, isObj, isDataDate, josa } from './util.ts';
import { parseAmount } from './expr.ts';
import { TYPE_LABEL, txType, payList, earnList, lineList, linePaid, discountTotal, catInfo, UNCAT, parseFiles, buildFiles, isDataPath, CONFIG_FILE } from './model.ts';
import { findEntity, getAccount, getCard, buildLedger, isCreditCard, billDueGap, inBillWindow, ambiguousKeys, BILL_NOT_CREDIT } from './ledger.ts';
import type { Config, Tx } from './types.ts';

export interface Issue {
  level: 'error' | 'warn';
  /** 사람이 읽는 설명 (한국어) */
  message: string;
  id?: string;
  /** 파일 경로 (validateFiles) */
  path?: string;
  /** 문제가 있는 키 */
  field?: string;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/;
/** 저장 형식이고 실제로 있는 날짜·시각인지 (util.ts 에 있다. 예전처럼 여기서도 가져다 쓸 수 있게) */
export { isDataDate };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const blank = (v: unknown) => v == null || v === '';
const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/** 나눠 낸 결제의 항목과 원래 금액 값 (payList 가 읽는 항목, 금액은 숫자로 바꾸기 전) */
function rawPays(pay: unknown): Array<{ method: unknown; amount: unknown }> {
  return Array.isArray(pay)
    ? pay.flatMap((e) => (typeof e === 'string' ? [{ method: e, amount: null }] : isObj(e) ? [{ method: e.method ?? e.m ?? e.by, amount: e.amount ?? e.amt }] : []))
    : isObj(pay) ? Object.entries(pay).map(([method, v]) => ({ method, amount: isObj(v) ? v.amount : v })) : [];
}
/** 적립의 항목과 원래 양 (earnList 가 읽는 항목, 숫자로 바꾸기 전) */
function rawEarns(earn: unknown): Array<{ point: unknown; amount: unknown }> {
  const list = Array.isArray(earn)
    ? earn.filter(isObj).map((x) => ({ point: x.point ?? x.to ?? x.method, amount: x.amount ?? x.units }))
    : isObj(earn) ? Object.entries(earn).map(([point, amount]) => ({ point: point as unknown, amount })) : [];
  return list.filter((x) => !blank(x.point));
}
/** 할인의 항목과 원래 금액 (discountList 가 읽는 항목, 숫자로 바꾸기 전) */
function rawDiscounts(v: unknown): Array<{ name: string; amount: unknown }> {
  if (blank(v)) return [];
  const list = Array.isArray(v) ? v.map((x) => (isObj(x) ? { name: x.name, amount: x.amount } : { name: '', amount: x }))
    : isObj(v) ? Object.entries(v).map(([name, amount]) => ({ name: name as unknown, amount })) : [{ name: '', amount: v }];
  return list.map((d) => ({ name: blank(d.name) ? '' : String(d.name), amount: d.amount }));
}

export interface TxCheckContext {
  /** 모든 문서의 id. 주면 match·refundOf 가 가리키는 문서가 있는지도 본다 */
  ids?: ReadonlySet<string>;
}

/**
 * 저장된 문서 하나를 검사한다 (파일에 있는 모양 그대로: 감춘 내역은 암호화된 문서).
 * 날짜·금액 정규화(normalizeTx)를 거친 뒤에 부르면 고칠 수 있는 형식 차이는 이미 사라져 있다.
 */
export function validateTx(cfg: Config, t: Tx, ctx: TxCheckContext = {}): Issue[] {
  const out: Issue[] = [];
  const id = blank(t.id) ? undefined : String(t.id);
  const err = (field: string, message: string) => out.push({ level: 'error', message, id, field });
  const warn = (field: string, message: string) => out.push({ level: 'warn', message, id, field });
  const sealed = !blank(t.enc);

  if (!id) err('id', 'id가 없습니다');
  if (blank(t.date)) err('date', '날짜가 없습니다');
  else if (!DATE_RE.test(String(t.date))) err('date', `날짜 형식이 맞지 않습니다: ${show(t.date)} (YYYY-MM-DD 또는 YYYY-MM-DD HH:MM)`);
  else if (!isDataDate(t.date)) err('date', `없는 날짜입니다: ${t.date}`);
  if (t.hidden === true && !sealed) err('hidden', '감춘 내역이 암호화되어 있지 않습니다 (앱에서 암호를 연 뒤 다시 감춰 주세요)');
  if (sealed && !cfg.vault) err('enc', '암호화된 내역이 있는데 설정에 암호(vault)가 없습니다');

  const type = txType(t);
  if (!(type in TYPE_LABEL)) err('type', `알 수 없는 유형: ${show(type)}`);
  else checkType(cfg, t, type, sealed, err, warn);

  checkRefund(t, id, ctx, err, warn);
  return out;
}

type Report = (field: string, message: string) => void;

function checkType(cfg: Config, t: Tx, type: string, sealed: boolean, err: Report, warn: Report) {
  // 금액 (잔액 설정은 balance). 감춘 내역이 금액까지 암호화됐으면(sealAmounts) 평문에 없다
  const amountKey = type === 'balance' && (t.balance != null || t.amount == null) ? 'balance' : 'amount';
  const amount: unknown = t[amountKey], what = type === 'balance' ? '잔액' : '금액';
  if (amount == null) { if (!sealed) err(amountKey, `${what}이 없습니다`); }
  else if (!isNum(amount)) err(amountKey, `${what}이 숫자가 아닙니다: ${show(amount)}`);
  for (const k of ['toAmount', 'units'] as const) if (t[k] != null && !isNum(t[k])) err(k, `${k} 값이 숫자가 아닙니다: ${show(t[k])}`);
  const total = isNum(amount) ? amount : null;

  const ref = (field: string, v: unknown, missing: string, unknown: string, ok = (x: unknown) => !!findEntity(cfg, x)) => {
    if (blank(v)) { if (missing) warn(field, missing); } else if (!ok(v)) warn(field, `${unknown}: ${show(v)}`);
  };
  switch (type) {
    case 'expense':
      for (const p of payList(t)) ref('pay', p.method, '', '알 수 없는 결제수단');
      checkSplit(t.pay, total, err, warn);
      break;
    case 'income':
      ref(t.to != null ? 'to' : t.account != null ? 'account' : 'to', t.to ?? t.account, '입금 계좌가 없습니다', '알 수 없는 계좌');
      break;
    case 'transfer':
      ref('from', t.from, '보내는 곳이 없습니다', '알 수 없는 계좌');
      ref('to', t.to, '받는 곳이 없습니다', '알 수 없는 계좌');
      if (!blank(t.from) && t.from === t.to) warn('to', '보내는 곳과 받는 곳이 같습니다');
      break;
    case 'point':
      ref('account', t.account ?? t.point ?? t.to, '포인트가 없습니다', '알 수 없는 포인트');
      break;
    case 'balance':
      ref('account', t.account, '계좌가 없습니다', '알 수 없는 계좌', (x) => !!getAccount(cfg, x));
      break;
    case 'bill': {
      ref('card', t.card, '카드가 없습니다', '알 수 없는 카드', (x) => !!getCard(cfg, x));
      const card = getCard(cfg, t.card);
      if (card && !isCreditCard(card)) err('card', BILL_NOT_CREDIT);
      else {
        // 날짜는 결제일: 명세서 메일 날짜 등으로 결제일 4일 전~10일 뒤 밖이면 장부가 청구서를 하나 더 만든다
        const g = billDueGap(cfg, t);
        if (g && !inBillWindow(g.gap)) warn('date', `카드 청구액의 날짜는 결제일입니다: 계산한 결제일 ${g.due}과 ${Math.abs(g.gap)}일 다릅니다`);
      }
      break;
    }
  }
  if (type === 'expense' || type === 'income') {
    for (const e of earnList(t)) ref('earn', e.point, '', '알 수 없는 포인트');
    for (const e of rawEarns(t.earn)) if (!blank(e.amount) && readable(e.amount) == null) err('earn', `적립 금액을 읽을 수 없습니다: ${show(e.point)} ${show(e.amount)}`);
    // 내역 줄마다 적은 적립
    for (const l of Array.isArray(t.items) ? t.items.filter(isObj) : []) {
      for (const e of rawEarns(l.earn)) {
        ref('items', e.point, '', '내역 적립의 알 수 없는 포인트');
        if (!blank(e.amount) && readable(e.amount) == null) err('items', `내역 적립 금액을 읽을 수 없습니다: ${show(e.point)} ${show(e.amount)}`);
      }
    }
    const checkCat = (field: string, cat: unknown, where: string) => {
      if (blank(cat)) return;
      const hit = catInfo(cfg, cat);
      if (hit.major === UNCAT) warn(field, `${where}알 수 없는 분류: ${show(cat)}`);
      else if (hit.kind && hit.kind !== type) warn(field, `${where}${hit.kind === 'income' ? '수입' : '지출'} 분류가 ${type === 'income' ? '수입' : '지출'}에 쓰였습니다: ${show(cat)}`);
    };
    checkCat('cat', t.cat, '');
    // 내역 줄마다 적은 분류
    for (const l of Array.isArray(t.items) ? t.items.filter(isObj) : []) {
      if (l.cat != null && typeof l.cat !== 'string') warn('items', `내역 분류는 글자여야 합니다: ${show(l.cat)}`);
      else checkCat('items', l.cat, `내역${blank(l.item) ? '' : ` ${show(l.item)}`}: `);
    }
    checkDiscount(t.discount, '', 'discount', total, err, warn);
    checkItems(t.items, total, t.discount, err, warn);
  } else if (!blank(t.discount)) warn('discount', '할인(discount)은 지출·수입에만 적습니다 (읽지 않습니다)');
  if (t.installments != null) {
    const n = Number(t.installments);
    if (!Number.isInteger(n) || n < 1 || n > 60) warn('installments', `할부 개월 수가 올바르지 않습니다: ${show(t.installments)}`);
  }
  if (t.tags != null && !(Array.isArray(t.tags) && t.tags.every((s) => typeof s === 'string'))) warn('tags', '태그는 글자 목록이어야 합니다');
}

/** 금액 칸을 앱이 읽는 값 (payList·lineList 처럼 '1,800'·식도 읽는다). 읽을 수 없으면 null */
function readable(v: unknown): number | null {
  if (isNum(v)) return v;
  if (typeof v !== 'string') return null;
  const p = parseAmount(v);
  return p.error == null ? p.value : null;
}

/**
 * 나눠 낸 결제: 금액은 읽을 수 있어야 하고, 빈 칸(나머지)은 하나, 합계는 총액.
 * 나머지는 총액과 같은 부호: 결제면 음수가 아니고, 환불(음수 총액)이면 양수가 아니다 (부분 환불에 포인트를 다 돌려받으면 카드에 청구된다).
 * 정해 둔 몫도 총액과 부호가 다르면 주의: 결제 10,000(포인트 3,000)을 -10,000 으로 고치면 포인트는 그대로 쓰이고 카드가 13,000 을 돌려받는다
 */
function checkSplit(pay: unknown, total: number | null, err: Report, warn: Report) {
  if (pay == null || typeof pay === 'string') return;
  const all = rawPays(pay), list = all.filter((e) => !blank(e.method));
  if (list.length < all.length) warn('pay', '결제수단이 없는 결제 항목이 있습니다 (그 금액은 어느 결제수단에도 잡히지 않습니다)');
  const bad = list.filter((e) => !blank(e.amount) && readable(e.amount) == null);
  for (const e of bad) err('pay', `나눠 낸 금액을 읽을 수 없습니다: ${show(e.method)} ${show(e.amount)}`);
  const open = list.filter((e) => blank(e.amount)).length;
  if (open > 1) warn('pay', '금액을 비워 둔 결제수단이 둘 이상입니다 (남은 금액을 똑같이 나눕니다)');
  if (bad.length || total == null) return;
  const fixed = list.reduce((s, e) => s + (readable(e.amount) ?? 0), 0);
  if (!open && Math.abs(fixed - total) > 0.5) err('pay', `결제 금액 합계 ${num(fixed)}원이 총액 ${num(total)}원과 다릅니다`);
  else if (open && total >= 0 && fixed > total + 0.5) err('pay', `나눠 낸 금액 합계 ${num(fixed)}원이 총액 ${num(total)}원보다 큽니다`);
  else if (open && total < 0 && fixed < total - 0.5) err('pay', `돌려받는 금액 합계 ${num(-fixed)}원이 환불 금액 ${num(-total)}원보다 커요`);
  else if (total) {
    for (const e of list) {
      const v = readable(e.amount);
      if (v && Math.sign(v) !== Math.sign(total)) warn('pay', `나눠 낸 금액 ${show(e.method)} ${num(v)}원이 총액 ${num(total)}원과 부호가 다릅니다 (그만큼 다른 결제수단이 더 ${total < 0 ? '돌려받습니다' : '냅니다'})`);
    }
  }
}

/**
 * 할인(줄 또는 거래 전체): 금액은 읽을 수 있어야 하고, 낸 금액에서 빼므로 금액(ref: 줄 금액·총액)과 같은 부호다
 * (결제면 양수, 환불·취소면 음수). 읽을 수 없으면 false. where: 줄의 할인이면 그 줄 이름 ('세제 ')
 */
function checkDiscount(v: unknown, where: string, field: string, ref: number | null, err: Report, warn: Report) {
  let ok = true;
  const refund = ref != null && ref < 0;
  for (const d of rawDiscounts(v)) {
    const what = `${where}${d.name ? `${d.name} ` : ''}${show(d.amount)}`;
    const a = readable(d.amount);
    if (a == null) { ok = false; err(field, `할인 금액을 읽을 수 없습니다: ${what}`); }
    else if (refund ? a > 0 : a < 0) warn(field, `${refund ? '환불·취소의 할인은 음수로' : '할인은 양수로'} 적습니다 (${where ? '줄 ' : ''}금액에서 뺌): ${what}`);
  }
  return ok;
}

/** 여러 내역: 줄 금액·할인은 읽을 수 있어야 하고, 낸 금액의 합계(줄마다 금액 - 줄 할인, 그리고 거래 전체 할인)가 총액과 다르면 알린다 */
function checkItems(items: unknown, total: number | null, txDiscount: unknown, err: Report, warn: Report) {
  if (items == null) return;
  if (!Array.isArray(items)) { warn('items', 'items는 내역 줄의 배열이어야 합니다'); return; }
  let ok = true;
  for (const l of items) {
    const a = isObj(l) ? l.amount : undefined;
    if (readable(a) == null) {
      ok = false;
      err('items', !isObj(l) ? `내역 줄이 객체가 아닙니다: ${show(l)}` : a == null ? `내역 금액이 없습니다: ${show(l.item ?? '')}` : `내역 금액을 읽을 수 없습니다: ${show(a)}`);
    }
    if (isObj(l) && !checkDiscount(l.discount, blank(l.item) ? '' : `${show(l.item)} `, 'items', readable(a), err, warn)) ok = false;
  }
  if (!ok || total == null || !items.length) return;
  const sum = lineList({ items }).reduce((s, l) => s + linePaid(l), 0) - discountTotal(txDiscount);
  if (Math.abs(sum - total) > 0.5) warn('items', `내역 합계 ${num(sum)}원이 금액 ${num(total)}원과 다릅니다`);
}

/** 환불·취소의 원래 결제 (refundOf) */
function checkRefund(t: Tx, id: string | undefined, ctx: TxCheckContext, err: Report, warn: Report) {
  const refundOf: unknown = t.refundOf;
  if (refundOf != null) {
    if (typeof refundOf !== 'string' || !refundOf) err('refundOf', 'refundOf는 원래 거래의 id여야 합니다');
    else if (refundOf === id) err('refundOf', 'refundOf가 자기 자신을 가리킵니다');
    else {
      if (ctx.ids && !ctx.ids.has(refundOf)) warn('refundOf', `refundOf가 가리키는 원래 거래가 없습니다: ${refundOf}`);
      if (txType(t) !== 'expense' || !(Number(t.amount) < 0)) warn('refundOf', '환불·취소(refundOf)는 금액이 음수인 지출이어야 합니다');
    }
  }
}

export interface MonthSummary { ym: string; expense: number; expenseCount: number; income: number; incomeCount: number }
export interface DataSummary {
  /** 읽은 데이터 파일 수 (config.json 포함) */
  files: number;
  txs: number;
  /** 가장 이른·늦은 날짜 (YYYY-MM-DD) */
  from: string | null;
  to: string | null;
  hidden: number;
  /** 달별 지출·수입 (오래된 달부터) */
  months: MonthSummary[];
}
export interface FilesReport { errors: Issue[]; warnings: Issue[]; summary: DataSummary }

/**
 * 데이터 파일 전체 검사 ({ 경로: 텍스트 }, 앱·저장소와 같은 모양).
 * 오류: JSON·최상위 모양, 문서 오류(validateTx). 주의: 겹치는 id·객체가 아닌 항목, 문서 주의, 다른 해 파일의 내역,
 * 장부 문제, config.json 없음, 앱이 지금 저장하면 다시 쓸 파일(buildFiles 결과가 원래 텍스트와 다름).
 */
export function validateFiles(files: Record<string, string>, prefix = ''): FilesReport {
  const parsed = parseFiles(files, prefix);
  const { config: cfg, txs, placement } = parsed;
  const errors: Issue[] = parsed.errors.map((e) => ({ level: 'error', message: e.message, path: e.path }));
  const warnings: Issue[] = parsed.warnings.map((e) => ({ level: 'warn', message: e.message, path: e.path })); // 겹치는 id, 객체가 아닌 항목
  const add = (i: Issue) => (i.level === 'error' ? errors : warnings).push(i);
  const cfgPath = prefix + CONFIG_FILE;
  const paths = Object.keys(files).filter((p) => isDataPath(p, prefix));
  if (!paths.includes(cfgPath)) warnings.push({ level: 'warn', message: 'config.json이 없습니다 (기본 설정으로 읽습니다)', path: cfgPath });

  const ids = new Set(txs.map((t) => t.id));
  const flagged = new Set<string>(); // 문서 검사가 이미 알린 '문서 id|키'
  for (const t of txs) {
    const path = placement.get(t.id);
    for (const i of validateTx(cfg, t, { ids })) {
      add({ ...i, path });
      flagged.add(`${t.id}|${i.field}`);
    }
    const y = path && /^tx\/(\d{4})\.json$/.exec(path.slice(prefix.length));
    if (y && isDataDate(t.date) && t.date.slice(0, 4) !== y[1]) {
      warnings.push({ level: 'warn', message: `${t.date.slice(0, 4)}년 내역이 ${path}에 있습니다`, id: t.id, path, field: 'date' });
    }
  }
  // 여러 계좌·카드가 같은 이름·별칭을 쓰면 그 이름은 먼저 나온 하나로만 읽힌다 (id → 계좌 → 카드 순)
  for (const [key, owners] of ambiguousKeys(cfg)) {
    warnings.push({ level: 'warn', message: `이름 "${key}"${josa(key, '이/가')} 여러 계좌·카드에 쓰였습니다: ${owners.join(', ')}`, path: cfgPath, field: 'name' });
  }

  // 장부 문제. 모르는 결제수단·계좌와 읽을 수 없는 값(같은 키)은 위에서 문서마다 이미 알렸다
  const counted = txs.filter((t) => isDataDate(t.date));
  const seen = new Set<string>();
  for (const is of buildLedger(cfg, counted).issues) {
    const key = `${is.tx?.id ?? ''}|${is.message}`;
    if (is.message.startsWith('알 수 없는') || seen.has(key) || (is.tx && is.field && flagged.has(`${is.tx.id}|${is.field}`))) continue;
    seen.add(key);
    warnings.push({ level: 'warn', message: is.message, id: is.tx?.id, path: is.tx ? placement.get(is.tx.id) : undefined });
  }

  // 앱이 지금 저장하면 다시 쓰게 될 파일
  const broken = new Set(parsed.errors.map((e) => e.path));
  const built = buildFiles({ config: cfg, txs }, files, prefix);
  for (const p of paths.sort()) {
    if (!broken.has(p) && built[p] !== files[p]) warnings.push({ level: 'warn', message: '앱이 쓰는 형식과 다릅니다 (앱이 저장하면 이 파일을 다시 씁니다)', path: p });
  }
  return { errors, warnings, summary: summarize(paths.length, txs) };
}

function summarize(files: number, txs: Tx[]): DataSummary {
  const s: DataSummary = { files, txs: txs.length, from: null, to: null, hidden: 0, months: [] };
  const months = new Map<string, MonthSummary>();
  for (const t of txs) {
    if (t.hidden) s.hidden++;
    if (!isDataDate(t.date)) continue;
    const d = t.date.slice(0, 10), ym = d.slice(0, 7);
    if (!s.from || d < s.from) s.from = d;
    if (!s.to || d > s.to) s.to = d;
    let m = months.get(ym);
    if (!m) months.set(ym, (m = { ym, expense: 0, expenseCount: 0, income: 0, incomeCount: 0 }));
    const type = txType(t), amt = Number(t.amount);
    if (!Number.isFinite(amt)) continue;
    if (type === 'expense') { m.expense += amt; m.expenseCount++; }
    else if (type === 'income') { m.income += amt; m.incomeCount++; }
  }
  s.months = [...months.values()].sort((a, b) => (a.ym < b.ym ? -1 : 1));
  return s;
}
