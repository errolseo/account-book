// @ts-nocheck — 내역 줄·거래 전체의 할인(discount, 여러 건)·줄 적립(earn): 저장 형식, 포인트 잔액·환불, 검사, 편집기 입력, 시트 칸 편집
import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  canonicalTx, normalizeTx, lineList, linePaid, isLined, txLines, allEarns, earnList, discountList, discountField, defaultConfig, normalizeConfig, BALANCE_LINE,
} from '../src/lib/model.ts';
import { buildLedger, refundEarn } from '../src/lib/ledger.ts';
import { validateTx } from '../src/lib/validate.ts';
import { applyCell } from '../src/lib/sheet.ts';
import { matchTx, parseQuery } from '../src/lib/analytics.ts';
import { initDraft, fromDraft, parseLines, flattenLines } from '../src/features/editor/draft.ts';

const NOW = '2026-12-21 09:00';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'card-pt', name: '카드 포인트', kind: 'point', unit: 'P', rate: 1 },
    { id: 'shop-pt', name: '쇼핑 캐시', kind: 'point', unit: '원', rate: 1 },
  ],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31, earn: { 'card-pt': 0.01 } }],
});

/** 할인·품목 적립이 있는 온라인 주문: 세제 15,900 - 할인 2,000 + 휴지 9,500 = 23,400 */
const ORDER = {
  id: 'o1', date: '2026-12-20 10:05', cat: '온라인', amount: 23400, store: '쿠팡', item: '세제, 휴지',
  items: [{ item: '세제', amount: 15900, discount: 2000, earn: { 'shop-pt': 139 } }, { item: '휴지', amount: 9500 }],
  pay: 'card-a', earn: { 'card-pt': 234 },
};

test('lineList·linePaid: 줄 금액은 할인 전 가격, 낸 금액은 금액 - 할인 (글자도 계산)', () => {
  const lines = lineList({ items: [{ item: 'A', amount: '3,500', discount: '500' }, { item: 'B', amount: 100, discount: '' }] });
  assert.deepEqual(lines, [{ item: 'A', amount: 3500, discount: 500 }, { item: 'B', amount: 100 }]);
  assert.deepEqual(lines.map(linePaid), [3000, 100]);
});

test('canonicalTx: 합계는 줄마다 금액 - 할인, 할인·적립이 있는 줄은 한 줄이어도 내역 줄로 남긴다', () => {
  assert.deepEqual(canonicalTx(ORDER), ORDER, '합계가 맞으면 차액 줄 없이 그대로');
  const { amount, ...noAmount } = ORDER;
  assert.equal(canonicalTx(noAmount).amount, 23400, '금액이 없으면 낸 금액의 합계');
  const off = canonicalTx({ ...ORDER, amount: 23000 });
  assert.deepEqual(off.items.at(-1), { item: BALANCE_LINE, amount: -400 }, '차액은 낸 금액 기준');

  const one = canonicalTx({ id: 'x', amount: 13900, items: [{ item: '세제', amount: 15900, discount: 2000 }] });
  assert.deepEqual(one.items, [{ item: '세제', amount: 15900, discount: 2000 }]);
  assert.equal(one.item, '세제');
  assert.ok(isLined(one));
  const plain = canonicalTx({ id: 'y', amount: 1000, items: [{ item: '물', amount: 1000 }] });
  assert.equal(plain.items, undefined, '할인·적립이 없는 한 줄은 보통 거래로');
  assert.ok(!isLined(plain));
  assert.ok(isLined(ORDER));
});

test('allEarns: 거래 전체 적립과 줄의 적립을 포인트별로 합친다 (편집 창의 적립 칸·자동 계산은 earnList 만)', () => {
  assert.deepEqual(allEarns(ORDER), [{ point: 'card-pt', amount: 234 }, { point: 'shop-pt', amount: 139 }]);
  assert.deepEqual(earnList(ORDER), [{ point: 'card-pt', amount: 234 }]);
  const both = { ...ORDER, earn: { 'shop-pt': 10 } };
  assert.deepEqual(allEarns(both), [{ point: 'shop-pt', amount: 149 }]);
});

test('장부: 줄의 적립도 포인트 잔액에 들어가고, 환불은 둘 다 되돌린다', () => {
  const start = [
    { id: 's1', type: 'balance', date: '2026-12-01', account: 'card-pt', balance: 0 },
    { id: 's2', type: 'balance', date: '2026-12-01', account: 'shop-pt', balance: 0 },
  ];
  let L = buildLedger(cfg, [...start, ORDER], NOW);
  assert.equal(L.accounts.get('shop-pt').current, 139);
  assert.equal(L.accounts.get('card-pt').current, 234);
  assert.deepEqual(refundEarn(ORDER, -23400), [{ point: 'card-pt', amount: -234 }, { point: 'shop-pt', amount: -139 }]);
  const refund = { id: 'r1', date: '2026-12-21 08:00', amount: -23400, pay: 'card-a', refundOf: 'o1', earn: { 'card-pt': -234, 'shop-pt': -139 } };
  L = buildLedger(cfg, [...start, ORDER, refund], NOW);
  assert.equal(L.accounts.get('shop-pt').current, 0);
  assert.equal(L.accounts.get('card-pt').current, 0);
});

test('검색: 줄의 적립 포인트 이름으로도 찾는다', () => {
  assert.ok(matchTx(cfg, ORDER, parseQuery('쇼핑 캐시')));
});

test('검사: 할인·줄 적립을 읽을 수 없거나 모르는 포인트면 알리고, 합계는 낸 금액 기준', () => {
  const msgs = (t) => validateTx(cfg, t).map((i) => `${i.level} ${i.message}`);
  assert.deepEqual(msgs(ORDER), []);
  assert.ok(msgs({ ...ORDER, items: [{ item: '세제', amount: 15900, discount: 'abc' }, ORDER.items[1]] }).some((m) => /^error 할인 금액을 읽을 수 없습니다: 세제 abc/.test(m)));
  assert.ok(msgs({ ...ORDER, amount: 25400, items: [{ item: '세제', amount: 15900, discount: -2000 }, ORDER.items[1]] }).some((m) => /^warn 할인은 양수로/.test(m)));
  assert.ok(msgs({ ...ORDER, items: [{ ...ORDER.items[0], earn: { 없는포인트: 5 } }, ORDER.items[1]] }).some((m) => /^warn 내역 적립의 알 수 없는 포인트: 없는포인트/.test(m)));
  assert.ok(msgs({ ...ORDER, items: [{ ...ORDER.items[0], earn: { 'shop-pt': 'x' } }, ORDER.items[1]] }).some((m) => /^error 내역 적립 금액을 읽을 수 없습니다/.test(m)));
  assert.ok(msgs({ ...ORDER, amount: 25400 }).some((m) => /내역 합계 23,400원이 금액 25,400원과 다릅니다/.test(m)));
});

test('편집기: 줄의 할인·적립을 불러오고(포인트 이름 → id) 그대로 저장한다. 합계는 낸 금액', () => {
  const named = { ...ORDER, items: [{ ...ORDER.items[0], earn: { '쇼핑 캐시': 139 } }, ORDER.items[1]] };
  const d = initDraft(cfg, named);
  assert.deepEqual(d.lines.map((l) => [l.item, l.amount, l.discounts ?? [], l.earns ?? []]), [
    ['세제', '15900', [{ name: '', amount: '2000' }], [{ point: 'shop-pt', amount: '139' }]],
    ['휴지', '9500', [], []],
  ]);
  assert.deepEqual(d.discounts, []);
  assert.deepEqual(d.earns, [{ point: 'card-pt', amount: '234' }], '거래 전체의 적립 칸은 줄의 적립을 넣지 않는다');
  const { tx, errors } = fromDraft(cfg, d);
  assert.deepEqual(errors, []);
  assert.equal(tx.amount, 23400);
  assert.deepEqual(tx.items, ORDER.items);
  assert.deepEqual(tx.earn, { 'card-pt': 234 });
});

test('편집기 parseLines: 할인·적립 오류는 그 칸에, 포인트 없는 적립량은 막고, 빈 적립 줄은 건너뛴다', () => {
  const r = parseLines([
    { item: '세제', amount: '15900', discounts: [{ name: '', amount: '2000' }], earns: [{ point: 'shop-pt', amount: '139' }, { point: '', amount: '' }] },
    { item: '휴지', amount: '9500', discounts: [{ name: '쿠폰', amount: 'x' }] },
    { item: '', amount: '', earns: [{ point: '', amount: '5' }] },
  ]);
  assert.deepEqual(r.lines[0], { item: '세제', amount: 15900, discount: 2000, earn: { 'shop-pt': 139 } });
  assert.deepEqual(r.errors.map((e) => e.field), ['lines.1.discounts.0.amount', 'lines.2.amount']);
  assert.match(r.errors[0].message, /^내역 2 \(휴지\): 할인 쿠폰: /);
  assert.equal(r.total, 13900 + 9500);
  const e = parseLines([{ item: 'A', amount: '1000', earns: [{ point: '', amount: '5' }] }]);
  assert.deepEqual(e.errors.map((x) => [x.field, x.message]), [['lines.0.earns.0.point', '적립 포인트를 선택하세요']]);
});

test('편집기: 한 줄에 할인만 적어도 내역 줄로 남고 금액은 할인 뒤', () => {
  const d = initDraft(cfg, { id: 'n', date: '2026-12-20 10:00', amount: '', cat: '온라인', pay: 'card-a' }, { isNew: true });
  d.lines = [{ item: '세제', amount: '15900', discounts: [{ name: '', amount: '2000' }] }];
  const { tx, errors } = fromDraft(cfg, d);
  assert.deepEqual(errors, []);
  assert.equal(tx.amount, 13900);
  assert.deepEqual(tx.items, [{ item: '세제', amount: 15900, discount: 2000 }]);
});

test('시트: 할인·적립이 있는 한 줄짜리 거래도 금액·내역 칸은 자세히 편집에서', () => {
  const one = canonicalTx({ id: 'x', date: '2026-12-20', amount: 13900, items: [{ item: '세제', amount: 15900, discount: 2000 }] });
  assert.match(applyCell(cfg, one, 'amount', '1000').error, /자세히 편집/);
  assert.match(applyCell(cfg, one, 'item', '물').error, /자세히 편집/);
  assert.equal(applyCell(cfg, one, 'store', '쿠팡').error, undefined);
});

/* ---------- 할인 여러 건 · 거래 전체 할인 ---------- */

/**
 * 할인이 겹친 주문: 세제 15,900 - (상품쿠폰 2,000 + 카드즉시할인 1,000) + 휴지 9,500 - 장바구니쿠폰 3,000 = 19,400
 */
const STACKED = {
  id: 's1', date: '2026-12-20 11:00', cat: '온라인', amount: 19400, store: '쿠팡', item: '세제, 휴지',
  items: [{ item: '세제', amount: 15900, discount: { 상품쿠폰: 2000, 카드즉시할인: 1000 } }, { item: '휴지', amount: 9500 }],
  discount: { 장바구니쿠폰: 3000 },
  pay: 'card-a',
};

test('discountList: 금액 하나·{이름: 금액}·[{name, amount}] 를 읽고, 글자는 계산하고 0원은 뺀다', () => {
  assert.deepEqual(discountList(2000), [{ name: '', amount: 2000 }]);
  assert.deepEqual(discountList('1,500'), [{ name: '', amount: 1500 }]);
  assert.deepEqual(discountList({ 쿠폰: 2000, 카드할인: '1,000', 없음: 0 }), [{ name: '쿠폰', amount: 2000 }, { name: '카드할인', amount: 1000 }]);
  assert.deepEqual(discountList([{ name: '쿠폰', amount: 500 }, { name: '쿠폰', amount: 300 }, { amount: 100 }, 50]), [
    { name: '쿠폰', amount: 500 }, { name: '쿠폰', amount: 300 }, { name: '', amount: 100 }, { name: '', amount: 50 },
  ]);
  assert.deepEqual(discountList(undefined), []);
  assert.deepEqual(discountList(''), []);
});

test('discountField: 이름 없는 하나는 금액, 이름이 모두 다르면 {이름: 금액}, 겹치거나 이름 없는 것이 섞이면 목록 (합치지 않는다)', () => {
  assert.equal(discountField([]), undefined);
  assert.equal(discountField([{ name: '', amount: 2000 }]), 2000);
  assert.deepEqual(discountField([{ name: '쿠폰', amount: 2000 }]), { 쿠폰: 2000 });
  assert.deepEqual(discountField([{ name: '쿠폰', amount: 2000 }, { name: '카드할인', amount: 1000 }]), { 쿠폰: 2000, 카드할인: 1000 });
  assert.deepEqual(discountField([{ name: '쿠폰', amount: 500 }, { name: '쿠폰', amount: 300 }]), [{ name: '쿠폰', amount: 500 }, { name: '쿠폰', amount: 300 }]);
  assert.deepEqual(discountField([{ name: '', amount: 500 }, { name: '', amount: 300 }]), [{ amount: 500 }, { amount: 300 }]);
});

test('canonicalTx: 줄 할인 여러 건과 거래 전체 할인을 모두 빼서 합계를 맞춘다', () => {
  assert.deepEqual(canonicalTx(STACKED), STACKED, '합계가 맞으면 그대로 (키 순서도)');
  assert.equal(linePaid(STACKED.items[0]), 12900);
  const { amount, ...noAmount } = STACKED;
  assert.equal(canonicalTx(noAmount).amount, 19400, '금액이 없으면 줄 합계 - 전체 할인');
  assert.equal(normalizeTx(noAmount).amount, 19400, '파일을 읽을 때도');
  assert.deepEqual(canonicalTx({ ...STACKED, amount: 19000 }).items.at(-1), { item: BALANCE_LINE, amount: -400 }, '차액은 전체 할인까지 뺀 뒤');

  const one = canonicalTx({ id: 'o', amount: 9000, items: [{ item: '점심', amount: 10000 }], discount: { 카드할인: 1000 } });
  assert.deepEqual(one.items, [{ item: '점심', amount: 10000 }], '전체 할인이 있으면 한 줄이어도 할인 전 가격을 내역 줄로 남긴다');
  assert.ok(isLined(one));
  assert.deepEqual(normalizeTx({ id: 'n', amount: '9,000', discount: { 쿠폰: '1,000' } }).discount, { 쿠폰: 1000 }, '전체 할인의 금액 글자는 숫자로');
});

test('내역 줄 없이 전체 할인만 적힌 문서: 할인 전 가격 = 금액 + 할인, 시트에서는 자세히 편집으로', () => {
  const t = { id: 'p', date: '2026-12-20', cat: '외식', amount: 9000, item: '점심', discount: 1000, pay: 'card-a' };
  assert.ok(isLined(t));
  assert.deepEqual(txLines(t), [{ item: '점심', amount: 10000 }]);
  assert.match(applyCell(cfg, t, 'amount', '8000').error, /자세히 편집/);
  assert.ok(!isLined({ id: 'x', type: 'transfer', amount: 1000, from: 'main', to: 'card-a', discount: 100 }), '이체에 적힌 할인은 읽지 않는다');
  const d = initDraft(cfg, t);
  assert.deepEqual(d.lines.map((l) => [l.item, l.amount]), [['점심', '10000']]);
  assert.deepEqual(d.discounts, [{ name: '', amount: '1000' }]);
  const { tx, errors } = fromDraft(cfg, d);
  assert.deepEqual(errors, []);
  assert.equal(tx.amount, 9000, '금액(낸 돈)은 그대로');
  assert.deepEqual([tx.items, tx.discount], [[{ item: '점심', amount: 10000 }], 1000]);
});

test('검사: 전체 할인도 읽을 수 있어야 하고, 합계는 전체 할인을 뺀 뒤, 환불의 할인은 음수', () => {
  const msgs = (t) => validateTx(cfg, t).map((i) => `${i.level} ${i.message}`);
  assert.deepEqual(msgs(STACKED), []);
  assert.ok(msgs({ ...STACKED, discount: { 장바구니쿠폰: 'x' } }).some((m) => /^error 할인 금액을 읽을 수 없습니다: 장바구니쿠폰 x/.test(m)));
  assert.ok(msgs({ ...STACKED, amount: 25400, discount: { 장바구니쿠폰: -3000 } }).some((m) => /^warn 할인은 양수로 적습니다 \(금액에서 뺌\): 장바구니쿠폰 -3000/.test(m)));
  assert.ok(msgs({ ...STACKED, amount: 22400 }).some((m) => /내역 합계 19,400원이 금액 22,400원과 다릅니다/.test(m)));
  const refund = { id: 'r', date: '2026-12-21', amount: -7000, items: [{ item: 'A', amount: -8000, discount: -1000 }], pay: 'card-a' };
  assert.deepEqual(msgs(refund), [], '환불·취소는 금액도 할인도 음수');
  assert.ok(msgs({ ...refund, amount: -9000, items: [{ item: 'A', amount: -8000, discount: 1000 }] }).some((m) => /^warn 환불·취소의 할인은 음수로/.test(m)));
  assert.ok(msgs({ id: 't', date: '2026-12-20', type: 'transfer', amount: 1000, from: 'main', to: 'card-a', discount: 100 }).some((m) => /^warn 할인\(discount\)은 지출·수입에만/.test(m)));
});

test('편집기: 줄마다 여러 할인과 전체 할인을 불러와 그대로 저장한다. 합계는 모두 뺀 뒤', () => {
  const d = initDraft(cfg, STACKED);
  assert.deepEqual(d.lines.map((l) => l.discounts ?? []), [
    [{ name: '상품쿠폰', amount: '2000' }, { name: '카드즉시할인', amount: '1000' }],
    [],
  ]);
  assert.deepEqual(d.discounts, [{ name: '장바구니쿠폰', amount: '3000' }]);
  const { tx, errors, total } = fromDraft(cfg, d);
  assert.deepEqual(errors, []);
  assert.equal(total, 19400);
  assert.deepEqual([tx.items, tx.discount, tx.amount], [STACKED.items, STACKED.discount, 19400]);
  const { id: _id, ...fresh } = STACKED;
  assert.deepEqual(initDraft(cfg, fresh, { isNew: true }).earns, [{ point: 'card-pt', amount: '194' }], '카드 적립 자동 계산은 할인 뒤 낸 금액으로');
});

test('편집기 parseLines: 같은 이름·이름 없는 할인도 따로 남기고, 이름만 적은 할인은 금액을 묻는다', () => {
  const r = parseLines(
    [{ item: '세제', amount: '15900', discounts: [{ name: '쿠폰', amount: '500' }, { name: '쿠폰', amount: '300' }, { name: '', amount: '' }] }],
    [{ name: '', amount: '1000' }, { name: '', amount: '200' }, { name: '카드할인', amount: '' }],
  );
  assert.deepEqual(r.lines, [{ item: '세제', amount: 15900, discount: [{ name: '쿠폰', amount: 500 }, { name: '쿠폰', amount: 300 }] }]);
  assert.deepEqual(r.discounts, [{ name: '', amount: 1000 }, { name: '', amount: 200 }]);
  assert.deepEqual(r.errors.map((e) => [e.field, e.message]), [['discounts.2.amount', '전체 할인 카드할인: 금액을 입력하세요']]);
  assert.equal(r.total, 15900 - 800 - 1200);
});

test('편집기: 할인이 있는 내역을 이체로 바꾸면 낸 금액이 남는다', () => {
  const d = initDraft(cfg, STACKED);
  assert.deepEqual(flattenLines(d), { lines: [], discounts: [], amount: '19400', item: '세제, 휴지' });
  const one = initDraft(cfg, { id: 'o', date: '2026-12-20', amount: 9000, items: [{ item: '점심', amount: 10000 }], discount: 1000 });
  assert.equal(flattenLines(one).amount, '9000', '한 줄이어도 할인을 뺀 금액');
});
