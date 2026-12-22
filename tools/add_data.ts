#!/usr/bin/env node
// 거래 더하기: 에이전트가 사진(영수증·카드/은행/쇼핑 앱 화면)에서 옮긴 거래 목록(JSON)을 데이터 저장소에 앱과 같은 규칙으로 더한다.
// 사용법: npm run data:add -- <거래.json> --data <데이터 저장소 폴더> [--dry-run]
// - 가게 이름은 지난 기록의 표기로 맞추고, 비운 분류·결제수단은 같은 가게의 지난 기록으로 채운다 (src/lib/infer.ts)
// - 이미 있는 내역과 같아 보이는 줄, 같은 목록 안에서 겹친 줄은 건너뛴다 (src/lib/match.ts). 그래도 넣을 줄은 keep: true
// - 취소·환불은 음수 지출로 적고, 31일 안의 같은 카드·같은 금액 결제에 이어(refundOf) 가게·분류를 따르고 적립을 되돌린다
// - 지우거나 바꾸지 않는다: 새 내역이 들어가는 tx 파일만 쓰고 config.json 은 건드리지 않는다. 한 줄이라도 틀리면 아무것도 쓰지 않는다
// - 감춘 내역은 만들지 않는다 (암호가 있어야 한다. 앱에서 감춘다)
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseFiles, buildFiles, canonicalTx, catIndex, lineList, lineEarnList, discountList, discountField, txDiscounts, txType, CONFIG_FILE, type Discount } from '../src/lib/model.ts';
import { addDays, isObj, newId as makeId, nowStr, readDateText, won } from '../src/lib/util.ts';
import { entityName, findEntity, getCard, isCreditCard, earnFor, refundEarn } from '../src/lib/ledger.ts';
import { inferTx, mainPayRef } from '../src/lib/infer.ts';
import { findMatches, matchEach } from '../src/lib/match.ts';
import type { Config, Tx } from '../src/lib/types.ts';
import { readDataFiles, writeAtomic, repoRootOfTool, unignored, isEntry, argError } from './files.ts';

const USAGE = `사용법: npm run data:add -- <거래.json> --data <데이터 저장소 폴더> [--dry-run]
  <거래.json>     더할 거래 목록 (JSON 배열)
  --data <폴더>   데이터 저장소 폴더 (config.json 과 tx/ 가 있는 곳)
  --dry-run       쓰지 않고 무엇을 더할지만 보여 줍니다
거래 한 건의 칸 (date·amount 는 꼭, 나머지는 아는 것만):
  date          "2026-12-20 14:30" (한국 시간, 24시간제). 시각을 모르면 "2026-12-20"
  amount        원 단위 양수 정수. 실제로 낸(받은) 총액 (할인·포인트 사용 뒤, 배송비 포함)
  store         가게·상호를 화면에 적힌 그대로 (받은 돈이면 보낸 곳)
  item          무엇을 샀는지 짧게
  items         품목별 [{"cat": "유제품", "item": "우유", "amount": 3500, "discount": {"상품쿠폰": 500, "카드할인": 300}, "earn": {"마이포인트": 30}}, …]
                cat 은 그 품목의 소분류 (한 결제에 분류가 다른 품목이 섞여 있을 때. 빼면 거래의 cat),
                amount 는 할인 전 가격, discount 는 그 품목의 할인 {할인 이름: 금액} (이름을 모르면 금액만),
                earn 은 그 품목의 적립 {포인트 이름·id: 적립량}.
                품목이 둘 이상이거나 할인·적립이 있을 때. 품목 합계(가격 - 할인) - 전체 할인이 amount 와 다르면 차액 줄이 붙습니다
  discount      결제 전체에 붙은 할인 {할인 이름: 금액} (장바구니 쿠폰·카드 청구할인 등. 이름을 모르면 금액만)
  pay           결제수단 (수입이면 입금 계좌): config.json 의 id·이름·다른 이름, 없으면 화면에 적힌 그대로
  cat           소분류 이름. 비우면 같은 가게의 지난 기록으로 채웁니다
  type          받은 돈이면 "income" (빼면 지출)
  cancel        결제 취소·환불이면 true (금액은 그래도 양수)
  installments  할부 개월 수 (신용카드, 2 이상)
  memo          꼭 남길 것만
  keep          true 면 이미 있는 내역과 같아 보여도 더합니다
종료 코드: 0 성공 (--dry-run 포함) · 1 사용법·거래 목록 오류 (아무것도 쓰지 않음) · 3 안전을 위해 쓰지 않음`;

/** 원래 결제를 찾지 못한 취소의 메모 */
export const CANCEL_NOTE = '결제 취소 · 원래 결제를 찾지 못했습니다';
/** 취소의 원래 결제를 찾는 기간 (온라인 주문의 취소는 몇 주 뒤에 오기도 한다) */
const CANCEL_DAYS = 31;
const KEYS = ['date', 'amount', 'store', 'item', 'items', 'discount', 'pay', 'cat', 'type', 'cancel', 'installments', 'memo', 'keep'];

/** 거래 목록의 한 줄을 읽은 것 */
interface Row {
  type: 'expense' | 'income';
  cancel: boolean;
  date: string;
  amount: number;
  store: string;
  item: string;
  items: Array<{ cat: string; item: string; amount: number; discount: Discount[]; earn: Record<string, number> }>;
  /** 결제 전체 할인 */
  discount: Discount[];
  pay: string;
  installments: number;
  cat: string;
  memo: string;
  keep: boolean;
}

export interface RowPlan {
  /** 목록의 몇 번째 줄 (1부터) */
  n: number;
  /** 더할 거래 (막는 문제가 있으면 null) */
  tx: Tx | null;
  /** 막는 문제: 하나라도 있으면 아무것도 쓰지 않는다 */
  errors: string[];
  /** 더하지만 알릴 것 */
  warnings: string[];
  /** 지난 기록으로 바꾸거나 채운 칸 */
  filled: Array<'store' | 'cat' | 'pay'>;
  /** 적힌 가게 이름 (지난 기록의 표기로 바꿨을 때 보여 준다) */
  raw: string;
  /** 이미 있는 내역 중 같아 보이는 것 */
  dupOf?: Tx;
  /** 같은 목록의 앞 줄 중 같아 보이는 것 (줄 번호) */
  twinOf?: number;
  /** 취소가 이은 원래 결제 */
  original?: Tx;
  /** 원래 결제가 같은 목록의 줄이면 그 번호 */
  originalRow?: number;
  /** 더하는지: 막는 문제가 없고, 같아 보이지 않거나 keep */
  add: boolean;
}

const clean = (v: string) => v.replace(/\s+/g, ' ').trim();
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** discount 칸: 금액 하나(0 이상의 정수) 또는 {할인 이름: 양의 정수}. 틀리면 errors 에 (what: 어느 칸인지) */
function readDiscount(v: unknown, what: string, errors: string[]): Discount[] {
  if (v == null || v === 0) return [];
  if (isInt(v) && v > 0) return [{ name: '', amount: v }];
  if (isObj(v)) {
    const out: Discount[] = [];
    for (const [name, a] of Object.entries(v)) {
      if (isInt(a) && a > 0) out.push({ name: clean(name), amount: a });
      else errors.push(`${what} 금액은 0보다 큰 정수로 적어요 (${name})`);
    }
    return out;
  }
  errors.push(`${what}는 {"할인 이름": 금액} 이나 0 이상의 정수로 적어요`);
  return [];
}

/** 목록의 한 줄 → Row. 모르는 칸·모양이 틀린 칸은 문제로 (에이전트가 고쳐 다시 실행한다) */
function readRow(raw: unknown, now: string): { row: Row | null; errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  if (!isObj(raw)) return { row: null, errors: ['거래는 { "date": …, "amount": … } 모양의 객체로 적어요'], warnings };
  for (const k of Object.keys(raw)) {
    if (KEYS.includes(k)) continue;
    if (k === 'hidden') errors.push('감춘 내역은 여기서 만들 수 없어요. 일반 내역으로 더한 뒤 앱에서 감추세요');
    else if (k === 'id') errors.push('id 는 도구가 정해요. 빼고 적어요');
    else errors.push(`모르는 칸이에요: ${k} (쓸 수 있는 칸: ${KEYS.join(', ')})`);
  }
  const str = (k: string) => {
    const v = raw[k];
    if (v == null) return '';
    if (typeof v !== 'string') { errors.push(`${k} 는 글자로 적어요`); return ''; }
    return clean(v);
  };
  const bool = (k: string) => {
    const v = raw[k];
    if (v == null) return false;
    if (typeof v !== 'boolean') { errors.push(`${k} 는 true 나 false 로 적어요`); return false; }
    return v;
  };

  const type = raw.type == null || raw.type === 'expense' ? 'expense' : raw.type === 'income' ? 'income' : null;
  if (!type) errors.push('type 은 "income" 이거나 빼요 (지출)');
  const cancel = bool('cancel');
  if (cancel && type === 'income') errors.push('취소·환불은 지출의 취소예요. type 을 빼고 cancel: true 로 적어요');

  let date = '';
  const rawDate = str('date');
  if (!rawDate) errors.push('날짜(date)가 없어요');
  else {
    date = readDateText(rawDate, now) ?? '';
    if (!date) errors.push(`날짜를 읽을 수 없어요 (${rawDate}). "2026-12-20 14:30" 처럼 적어요`);
    else if (date.slice(0, 10) > now.slice(0, 10)) warnings.push('오늘보다 뒤의 날짜예요');
  }

  const amount = raw.amount;
  if (amount == null) errors.push('금액(amount)이 없어요');
  else if (!isInt(amount) || amount <= 0) errors.push(`금액은 0보다 큰 원 단위 정수로 적어요 (${JSON.stringify(amount)}). 취소·환불도 양수에 cancel: true`);

  const items: Row['items'] = [];
  if (raw.items != null) {
    if (!Array.isArray(raw.items)) errors.push('items 는 [{"item": …, "amount": …}] 목록으로 적어요');
    else raw.items.forEach((l, i) => {
      const at = `items 의 ${i + 1}번째`;
      if (!isObj(l) || typeof l.item !== 'string' || !clean(l.item) || !isInt(l.amount)) {
        errors.push(`${at}는 {"item": "이름", "amount": 정수} 로 적어요`);
        return;
      }
      for (const k of Object.keys(l)) if (!['cat', 'item', 'amount', 'discount', 'earn'].includes(k)) errors.push(`${at}에 모르는 칸이에요: ${k} (쓸 수 있는 칸: cat, item, amount, discount, earn)`);
      if (l.cat != null && typeof l.cat !== 'string') errors.push(`${at}의 cat 은 소분류 이름(글자)으로 적어요`);
      const discount = readDiscount(l.discount, `${at}의 discount(할인)`, errors);
      const earn: Record<string, number> = {};
      if (l.earn != null) {
        if (!isObj(l.earn)) errors.push(`${at}의 earn 은 {"포인트": 적립량} 으로 적어요`);
        else for (const [pt, v] of Object.entries(l.earn)) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) earn[pt] = v;
          else errors.push(`${at}의 earn 적립량은 양수로 적어요 (${pt})`);
        }
      }
      items.push({ cat: typeof l.cat === 'string' ? clean(l.cat) : '', item: clean(l.item), amount: l.amount, discount, earn });
    });
  }
  const discount = readDiscount(raw.discount, 'discount(결제 전체 할인)', errors);

  let installments = 0;
  if (raw.installments != null && raw.installments !== 0 && raw.installments !== 1) {
    if (isInt(raw.installments) && raw.installments >= 2 && raw.installments <= 60) installments = raw.installments;
    else errors.push('installments 는 2~60 개월로 적어요 (일시불이면 빼요)');
  }

  const row: Row = {
    type: type ?? 'expense', cancel, date, amount: isInt(amount) ? amount : 0,
    store: str('store'), item: str('item'), items, discount, pay: str('pay'), installments, cat: str('cat'), memo: str('memo'), keep: bool('keep'),
  };
  return { row: errors.length ? null : row, errors, warnings };
}

/**
 * 결제수단 글자 → 계좌·카드 id: id·이름·다른 이름 그대로, 아니면 빈칸·대소문자를 빼고 하나로만 맞을 때.
 * 맞는 것이 없으면 적힌 그대로 (주의로 알린다)
 */
function payRef(cfg: Config, raw: string): string {
  if (!raw) return '';
  const hit = findEntity(cfg, raw);
  if (hit) return hit.v.id;
  const norm = (x: unknown) => String(x ?? '').replace(/\s+/g, '').toLowerCase();
  const k = norm(raw);
  const ids = new Set<string>();
  for (const e of [...(cfg.accounts || []), ...(cfg.cards || [])]) {
    const names = [e.id, e.name, ...(Array.isArray(e.aliases) ? e.aliases : [])];
    if (names.some((n) => norm(n) === k)) ids.add(e.id);
  }
  return ids.size === 1 ? [...ids][0] : raw;
}

/** 소분류 이름이 그 유형(지출·수입)의 것이면 그대로, 아니면 '' */
function subOf(cfg: Config, type: string, name: string | undefined): string {
  const hit = name ? catIndex(cfg).get(name) : undefined;
  return hit && hit.kind === type && hit.major.subs.includes(name!) ? name! : '';
}

/** Row → 거래 (가게·분류·결제수단 추측 포함, 취소의 원래 결제는 planRows 가 잇는다) */
function rowTx(cfg: Config, history: readonly Tx[], row: Row, id: string, plan: RowPlan) {
  const inf = inferTx(cfg, history, { raw: row.store, item: row.item, amount: row.amount, type: row.type });
  const store = inf.store || row.store;
  if (inf.store && inf.store !== row.store) plan.filled.push('store');
  let cat = subOf(cfg, row.type, inf.cat);
  if (cat && cat !== row.cat) plan.filled.push('cat');
  if (!cat) {
    cat = subOf(cfg, row.type, row.cat);
    if (row.cat && !cat) plan.warnings.push(`${row.type === 'income' ? '수입' : '지출'} 분류에 없는 이름이라 비웠어요: ${row.cat}`);
  }
  let pay = payRef(cfg, row.pay);
  if (!pay && inf.pay) {
    pay = inf.pay;
    plan.filled.push('pay');
  }
  if (pay && !findEntity(cfg, pay)) plan.warnings.push(`config.json 에 없는 결제수단이에요: ${pay}`);

  const sign = row.cancel ? -1 : 1;
  const amount = sign * row.amount;
  const t: Record<string, unknown> = { id, date: row.date, amount, cat, store, item: row.item, memo: row.memo };
  if (row.type === 'income') {
    t.type = 'income';
    if (pay) t.to = pay;
    if (row.items.length) plan.warnings.push('수입에는 품목(items)을 적지 않아요');
    if (row.discount.length) plan.warnings.push('수입에는 할인(discount)을 적지 않아요');
    if (row.installments) plan.warnings.push('수입에는 할부를 적지 않아요');
  } else {
    if (pay) t.pay = pay;
    // 품목: 합계(품목마다 가격 - 할인, 거기서 전체 할인)가 금액과 다르면 canonicalTx 가 차액을 '할인·배송비 등' 줄로 맞춘다
    // 할인·적립이 있는 품목은 한 개여도 품목으로 남기고, 전체 할인이 있어도 품목을 남긴다 (할인 전 가격).
    // 취소는 금액·할인 모두 음수. 취소의 품목 적립은 원래 결제의 적립 되돌리기(refundOf)가 맡는다
    const signed = (list: Discount[]) => discountField(list.map((x) => ({ ...x, amount: sign * x.amount })));
    t.discount = signed(row.discount);
    const detail = row.items.some((l) => l.discount.length || Object.keys(l.earn).length);
    if (row.cancel && row.items.some((l) => Object.keys(l.earn).length)) plan.warnings.push('취소의 품목 적립은 적지 않아요 (원래 결제의 적립을 되돌려요)');
    if (row.items.length >= 2 || detail || (row.items.length && row.discount.length)) {
      t.items = row.items.map((l) => {
        // 품목의 분류: 그 유형의 소분류만 (거래의 분류와 같으면 canonicalTx 가 뺀다)
        const cat = subOf(cfg, row.type, l.cat);
        if (l.cat && !cat) plan.warnings.push(`지출 분류에 없는 이름이라 비웠어요: ${l.cat} (${l.item})`);
        const line: Record<string, unknown> = cat ? { cat, item: l.item, amount: sign * l.amount } : { item: l.item, amount: sign * l.amount };
        const discount = signed(l.discount);
        if (discount != null) line.discount = discount;
        if (!row.cancel && Object.keys(l.earn).length) {
          line.earn = Object.fromEntries(Object.entries(l.earn).map(([pt, v]) => {
            const ent = findEntity(cfg, pt);
            if (ent?.t === 'account' && ent.v.kind === 'point') return [ent.v.id, v];
            plan.warnings.push(`config.json 에 없는 포인트예요: ${pt} (${l.item} 적립)`);
            return [pt, v];
          }));
        }
        return line;
      });
    } else if (row.items.length === 1) {
      if (!t.item) t.item = row.items[0].item;
      // 품목 하나에 적은 분류는 거래의 분류로 (지난 기록보다 먼저: 그 품목을 보고 고른 분류)
      const one = subOf(cfg, row.type, row.items[0].cat);
      if (one) t.cat = one;
      else if (row.items[0].cat) plan.warnings.push(`지출 분류에 없는 이름이라 비웠어요: ${row.items[0].cat} (${row.items[0].item})`);
    }
    if (row.installments && !row.cancel) {
      if (isCreditCard(getCard(cfg, pay))) t.installments = row.installments;
      else plan.warnings.push(`할부 ${row.installments}개월은 신용카드에만 적어요 (빼고 더해요)`);
    }
    if (!row.cancel) {
      const earn = earnFor(cfg, pay ? [{ method: pay, amount }] : [], store, amount);
      if (earn.length) t.earn = Object.fromEntries(earn.map((e) => [e.point, e.amount]));
    }
  }
  return canonicalTx(t);
}

/**
 * 취소의 원래 결제: 같은 금액의 지출(결제수단은 양쪽 다 있으면 같아야 함) 중 취소 31일 전부터 취소한 날까지, 가장 늦은 것.
 * 이미 다른 환불이 가리키는 결제는 빼고 본다
 */
function findOriginal(cfg: Config, pool: readonly Tx[], cancel: Tx, refunded: ReadonlySet<string>): Tx | undefined {
  const amt = -Number(cancel.amount), day = cancel.date!.slice(0, 10), from = addDays(day, -CANCEL_DAYS);
  const pay = String(cancel.pay ?? '');
  let best: Tx | undefined;
  for (const t of pool) {
    if (t.id === cancel.id || refunded.has(t.id) || txType(t) !== 'expense' || Number(t.amount) !== amt) continue;
    const d = String(t.date || '').slice(0, 10);
    if (d < from || d > day) continue;
    const p = mainPayRef(cfg, t);
    if (pay && p && p !== pay) continue;
    if (!best || String(t.date) > String(best.date)) best = t;
  }
  return best;
}

/**
 * 같은 목록의 두 줄이 같은 때인지: 어느 한쪽에 시각이 없으면 (날짜는 findMatches 가 본다) 같다고 보고,
 * 둘 다 시각이 있으면 10분 안 (사진들은 같은 결제의 시각을 거의 같게 보여 준다. 같은 날 같은 금액을 두 번 낸 것은 다른 거래)
 */
function sameMoment(a: string, b: string): boolean {
  if (a.length <= 10 || b.length <= 10) return true;
  return Math.abs(Date.parse(a.replace(' ', 'T')) - Date.parse(b.replace(' ', 'T'))) <= 10 * 60_000;
}

/**
 * 거래 목록 → 줄마다 더할 거래와 문제. existing: 데이터 저장소의 지금 내역.
 * 순서: 결제·수입이 이미 있는 내역이나 앞 줄과 같아 보이면 건너뛰고 → 취소를 (이미 있는 내역과 더할 결제 중) 원래 결제에 잇고
 * → 취소도 이미 있는 내역이나 앞 줄과 같아 보이면 건너뛴다
 */
export function planRows(cfg: Config, existing: readonly Tx[], list: readonly unknown[], { now = nowStr(), newId = () => makeId() }: { now?: string; newId?: () => string } = {}): RowPlan[] {
  const rows: Array<Row | null> = [];
  // 새 id 는 지금 내역·같은 목록의 id 와 겹치지 않게
  const taken = new Set(existing.map((t) => t.id));
  const freshId = () => {
    let id = newId();
    while (taken.has(id)) id = newId();
    taken.add(id);
    return id;
  };
  const plans: RowPlan[] = list.map((raw, i) => {
    const r = readRow(raw, now);
    rows.push(r.row);
    const plan: RowPlan = { n: i + 1, tx: null, errors: r.errors, warnings: r.warnings, filled: [], raw: r.row?.store ?? '', add: false };
    if (r.row) plan.tx = rowTx(cfg, existing, r.row, freshId(), plan);
    return plan;
  });
  const rowOf = new Map(plans.filter((p) => p.tx).map((p) => [p.tx!.id, p]));
  const isCancel = (p: RowPlan) => !!rows[p.n - 1]?.cancel;
  const byId = new Map(existing.map((t) => [t.id, t]));

  /** 이미 있는 내역과 같아 보이는 줄, 같은 묶음의 앞 줄과 겹친 줄 */
  const markDups = (group: RowPlan[]) => {
    const txs = group.map((p) => p.tx!);
    const dup = matchEach(cfg, existing, txs);
    group.forEach((p, i) => {
      const hit = dup.get(p.tx!.id)?.[0];
      if (hit) p.dupOf = byId.get(hit.id);
      else {
        const twin = findMatches(cfg, txs.slice(0, i), p.tx!).find((h) => sameMoment(String(rowOf.get(h.id)!.tx!.date), String(p.tx!.date)));
        if (twin) p.twinOf = rowOf.get(twin.id)!.n;
      }
      p.add = rows[p.n - 1]!.keep || (!p.dupOf && p.twinOf == null);
    });
  };
  const ok = plans.filter((p) => p.tx);
  markDups(ok.filter((p) => !isCancel(p)));

  // 원래 결제는 이미 있는 내역과 더할 결제에서 찾는다: 건너뛴 줄(이미 있는 결제를 다시 찍은 것)을 가리키는 환불이 생기지 않게
  const refunded = new Set(existing.map((t) => t.refundOf).filter((id): id is string => typeof id === 'string' && !!id));
  const pool = [...existing, ...ok.filter((p) => p.add && Number(p.tx!.amount) > 0).map((p) => p.tx!)];
  for (const p of ok.filter(isCancel)) {
    const orig = findOriginal(cfg, pool, p.tx!, refunded);
    if (!orig) {
      p.warnings.push('원래 결제를 찾지 못했어요 (부분 취소이거나 31일보다 전의 결제일 수 있어요). 메모를 남겨 더해요');
      if (!p.tx!.memo) p.tx = canonicalTx({ ...p.tx!, memo: CANCEL_NOTE });
      continue;
    }
    refunded.add(orig.id);
    p.original = orig;
    p.originalRow = rowOf.get(orig.id)?.n;
    const earn = refundEarn(orig, Number(p.tx!.amount));
    p.tx = canonicalTx({
      ...p.tx!,
      refundOf: orig.id,
      store: p.tx!.store || orig.store,
      cat: p.tx!.cat || orig.cat,
      earn: earn.length ? Object.fromEntries(earn.map((e) => [e.point, e.amount])) : undefined,
    });
    rowOf.set(p.tx!.id, p);
  }
  markDups(ok.filter(isCancel));
  return plans;
}

/* ---------- 명령 ---------- */

export interface Env {
  cwd: string;
  /** 이 공개 저장소의 루트. null 이면 git 밖이라 검사하지 않는다 */
  repoRoot: string | null;
  log: (msg: string) => void;
  error: (msg: string) => void;
  /** 오늘 (테스트용). 기본 지금 한국 시간 */
  now: string;
  /** 새 거래 id (테스트용) */
  newId: () => string;
}
interface Cli { src: string; data: string; dryRun: boolean }

/** 종료 코드: 0 성공 (--dry-run 포함), 1 사용법·거래 목록 오류, 3 안전을 위해 쓰지 않음 */
export function main(argv: string[], env: Partial<Env> = {}): number {
  const { cwd = process.cwd(), log = console.log, error = console.error, now = nowStr(), newId } = env;
  let cli: Cli | null;
  try {
    cli = parseCli(argv);
  } catch (e) {
    error(`${(e as Error).message}\n\n${USAGE}`);
    return 1;
  }
  if (!cli) {
    log(USAGE);
    return 0;
  }
  const dataDir = path.resolve(cwd, cli.data);
  const shown = (p: string) => path.join(cli.data, p);

  let list: unknown[];
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.resolve(cwd, cli.src), 'utf8'));
    if (!Array.isArray(raw)) throw new Error('맨 바깥은 거래의 목록 [ … ] 이어야 합니다');
    list = raw;
  } catch (e) {
    error(`거래 목록을 읽을 수 없습니다: ${cli.src} (${(e as Error).message})`);
    return 1;
  }
  if (!list.length) {
    error(`거래 목록이 비어 있습니다: ${cli.src}`);
    return 1;
  }

  let files: Record<string, string>;
  try {
    files = readDataFiles(dataDir);
  } catch (e) {
    error(`데이터 폴더를 읽을 수 없습니다: ${cli.data} (${(e as Error).message})`);
    return 3;
  }
  if (!(CONFIG_FILE in files)) {
    error(`데이터 폴더에 ${CONFIG_FILE} 이 없습니다: ${cli.data}\n데이터 저장소를 가리켰는지 확인하세요 (앱이 처음 연결할 때 만듭니다).`);
    return 3;
  }
  const cur = parseFiles(files);
  if (cur.errors.length) {
    error(`데이터 폴더의 파일을 읽을 수 없어 쓰지 않습니다:\n${cur.errors.map((x) => `  ${shown(x.path)}: ${x.message}`).join('\n')}`);
    return 3;
  }

  const plans = planRows(cur.config, cur.txs, list, { now, newId });
  const bad = plans.filter((p) => p.errors.length);
  if (bad.length) {
    error(`거래 목록에 고칠 곳이 있어 아무것도 쓰지 않았습니다 (${bad.length}줄):\n` +
      bad.map((p) => `  ${p.n}번 줄: ${p.errors.join(' · ')}`).join('\n'));
    return 1;
  }

  const added = plans.filter((p) => p.add).map((p) => p.tx!);
  log(plans.map((p) => describe(cur.config, p)).join('\n'));
  const skipped = plans.length - added.length;
  const warned = plans.filter((p) => p.add && p.warnings.length).length;
  const tally = `더할 내역 ${added.length}건${skipped ? ` · 건너뜀 ${skipped}건` : ''}${warned ? ` · 주의 ${warned}건` : ''}`;
  if (!added.length) {
    log(`\n${tally}. 새로 쓸 내역이 없습니다.`);
    return 0;
  }

  // 앱과 같은 방법(buildFiles)으로 파일을 만들고, 새 내역이 들어가는 파일만 쓴다 (다른 파일·config.json 은 손대지 않음)
  const built = buildFiles({ config: cur.config, txs: [...cur.txs, ...added] }, files);
  const ids = new Set(added.map((t) => t.id));
  const writes = new Map<string, string>(), fresh = new Map<string, number>();
  for (const [p, text] of Object.entries(built)) {
    if (p === CONFIG_FILE) continue;
    const n = parseFiles({ [p]: text }).txs.filter((t) => ids.has(t.id)).length;
    if (n) {
      writes.set(p, text);
      fresh.set(p, n);
    }
  }
  // 쓴 뒤의 폴더에 기존 내역은 그대로, 새 내역은 한 번씩 있어야 한다
  const after = parseFiles({ ...files, ...Object.fromEntries(writes) });
  const before = new Map(cur.txs.map((t) => [t.id, JSON.stringify(t)]));
  const ok = !after.errors.length && after.txs.length === cur.txs.length + added.length && after.warnings.length <= cur.warnings.length &&
    after.txs.every((t) => (before.has(t.id) ? before.get(t.id) === JSON.stringify(t) : ids.has(t.id)));
  if (!ok) {
    error('확인해 보니 기존 내역이 빠지거나 바뀌게 되어 쓰지 않습니다. 데이터 폴더의 파일을 살펴봐 주세요.');
    return 3;
  }
  const exposed = unignored(env.repoRoot !== undefined ? env.repoRoot : repoRootOfTool(), [...writes.keys()].map((p) => path.join(dataDir, p)));
  if (exposed.length) {
    error(`이 공개 저장소 안의 .gitignore 되지 않은 곳이라 쓰지 않습니다 (커밋하면 개인 데이터가 공개됩니다):\n${exposed.map((p) => '  ' + p).join('\n')}`);
    return 3;
  }

  if (cli.dryRun) {
    log(`\n${tally}. --dry-run 이라 쓰지 않았습니다 (쓸 파일: ${[...writes.keys()].map(shown).join(', ')}).`);
    return 0;
  }
  for (const [p, text] of writes) {
    try {
      writeAtomic(path.join(dataDir, p), text);
    } catch (e) {
      error(`쓰지 못했습니다: ${shown(p)} (${(e as Error).message}). 다시 실행하면 이미 쓴 내역은 건너뜁니다.`);
      return 1;
    }
    log(`✓ ${shown(p)}  새 내역 ${fresh.get(p)}건`);
  }
  log(`\n${tally}. 다음: npm run data:check -- --data ${cli.data} 로 검사한 뒤 바뀐 tx 파일을 커밋·푸시하세요.`);
  return 0;
}

/** 결과 한 줄(과 그 아래 설명) */
function describe(cfg: Config, p: RowPlan): string {
  const t = p.tx!;
  const kind = txType(t) === 'income' ? '수입' : Number(t.amount) < 0 ? '취소' : '지출';
  const ref = txType(t) === 'income' ? t.to : mainPayRef(cfg, t);
  const parts = [t.store, t.cat, ref ? entityName(cfg, ref) : '', t.installments ? `할부 ${t.installments}개월` : '', t.item].filter(Boolean).join(' · ');
  const head = `${String(p.n).padStart(3)}. ${p.add ? '' : '[건너뜀] '}${t.date}  ${kind} ${won(t.amount)}${parts ? `  ${parts}` : ''}`;
  const notes: string[] = [];
  const off = (x: Discount) => `${x.name || '할인'} -${won(Math.abs(x.amount))}`;
  for (const l of lineList(t)) {
    const extra = [...discountList(l.discount).map(off), ...lineEarnList(l).map((e) => `${entityName(cfg, e.point)} +${e.amount}`)];
    notes.push(`ㄴ ${l.cat ? `${l.cat} · ` : ''}${l.item ?? ''} ${won(l.amount)}${extra.length ? ` (${extra.join(' · ')})` : ''}`);
  }
  const whole = txDiscounts(t);
  if (whole.length) notes.push(`ㄴ 전체 할인: ${whole.map(off).join(' · ')}`);
  const brief = (o: Tx) => [o.date, o.store, won(o.amount)].filter(Boolean).join(' ');
  if (p.dupOf) notes.push(`이미 있는 내역과 같아 보여요: ${brief(p.dupOf)} (id ${p.dupOf.id})`);
  if (p.twinOf != null) notes.push(`${p.twinOf}번 줄과 같은 거래로 보여요 (겹쳐 찍은 화면)`);
  if (!p.add && (p.dupOf || p.twinOf != null)) notes.push('다른 거래면 이 줄에 "keep": true 를 붙여 다시 실행하세요');
  if (p.add && (p.dupOf || p.twinOf != null)) notes.push('keep 이라 그래도 더해요');
  if (p.original) notes.push(`${p.originalRow ? `${p.originalRow}번 줄 ` : ''}${brief(p.original)} 결제의 취소로 이었어요`);
  if (p.filled.length) {
    const what = p.filled.map((f) => (f === 'store' ? `가게(${p.raw} → ${t.store})` : f === 'cat' ? '분류' : '결제수단'));
    notes.push(`지난 기록으로 채움: ${what.join(', ')}`);
  }
  notes.push(...p.warnings.map((w) => `주의: ${w}`));
  return [head, ...notes.map((x) => `       ${x}`)].join('\n');
}

function parseCli(argv: string[]): Cli | null {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        data: { type: 'string', short: 'd' },
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    throw argError(e, { data: '--data 다음에 데이터 저장소 폴더를 적어 주세요' });
  }
  const { values: v, positionals: pos } = parsed;
  if (v.help) return null;
  const dash = pos.find((p) => p.startsWith('-'));
  if (dash) throw new Error(`'-' 로 시작하는 인자는 쓸 수 없습니다: ${dash}`);
  if (pos.length > 1) throw new Error(`인자가 너무 많습니다: ${pos.slice(1).join(' ')}`);
  const [src] = pos;
  if (!src) throw new Error('거래 목록(JSON) 파일 경로를 적어 주세요');
  if (!v.data) throw new Error('데이터 저장소 폴더를 적어 주세요 (예: --data ../account-book-data)');
  return { src, data: v.data, dryRun: !!v['dry-run'] };
}

// npm run data:add (tools/run.mjs) 로 실행할 때만 돈다. 테스트에서 불러올 때는 돌지 않는다.
if (isEntry(import.meta.filename)) process.exitCode = main(process.argv.slice(2));
