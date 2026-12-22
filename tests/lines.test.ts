// @ts-nocheck — 여러 내역(items): 저장 형식 정규화, 편집기 입력 변환, 시트·암호화와의 관계
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { canonicalTx, lineList, defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { applyCell } from '../src/lib/sheet.ts';
import { createVault, seal, unseal } from '../src/lib/vault.ts';
import { toDraft, fromDraft, parseLines, flattenLines, switchType, draftTotal } from '../src/features/editor/draft.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '월급통장', kind: 'bank' }, { id: 'pay-pt', name: '페이 포인트', kind: 'point', unit: 'P', rate: 1 }],
  cards: [{ id: 'pay-a', name: '간편결제 A', kind: 'pay', account: 'main', earn: { 'pay-pt': 0.01 } }],
});

const GROCERY = {
  id: 'g1', date: '2026-12-19 11:20', cat: '식품', amount: 14460, store: '이마트', item: '우유, 계란, 두부',
  items: [{ item: '우유', amount: 4900 }, { item: '계란', amount: 7980 }, { item: '두부', amount: 1580 }], pay: 'pay-a',
};

test('canonicalTx: 여러 내역 — 금액은 그대로(차액은 할인·배송비 등 줄), 내역은 이름 요약, items 는 item 바로 뒤', () => {
  const t = canonicalTx({ ...GROCERY, amount: 1, item: '아무거나', expr: '1+0' });
  assert.equal(t.amount, 1, '금액(실제 낸 돈)은 바꾸지 않는다');
  assert.deepEqual(t.items, [...GROCERY.items, { item: '할인·배송비 등', amount: 1 - 14460 }]);
  assert.equal(t.item, '우유, 계란, 두부', '요약에 차액 줄은 넣지 않는다');
  assert.equal(t.expr, undefined, '여러 내역의 금액은 식이 아니다');
  assert.deepEqual(Object.keys(t), ['id', 'date', 'cat', 'amount', 'store', 'item', 'items', 'pay']);
  assert.deepEqual(canonicalTx(t), t, '다시 정리해도 같다');
  assert.deepEqual(canonicalTx(GROCERY), GROCERY, '합계가 맞으면 그대로');
  const { amount, ...noAmount } = GROCERY;
  assert.equal(canonicalTx(noAmount).amount, amount, '금액이 없으면 합계');
});

test('canonicalTx: 문자열 금액 계산, 이름 없는 줄, 줄의 추가 키 보존', () => {
  const t = canonicalTx({ id: 'x', items: [{ item: ' 콜라 ', amount: '1,500*2' }, { amount: 500, note: '봉투' }] });
  assert.deepEqual(t.items, [{ item: '콜라', amount: 3000 }, { amount: 500, note: '봉투' }]);
  assert.equal(t.amount, 3500, '금액이 없으면 줄 합계');
  assert.equal(t.item, '콜라');
});

test('canonicalTx: 한 줄만 남으면 보통 거래로, 지출·수입이 아니면 손대지 않는다', () => {
  assert.deepEqual(canonicalTx({ id: 'x', amount: 4580, items: [{ item: '라면', amount: 4580 }] }), { id: 'x', amount: 4580, item: '라면' });
  assert.deepEqual(canonicalTx({ id: 'x', items: [{ item: '라면', amount: 4580, expr: '4600-20' }] }), { id: 'x', amount: 4580, expr: '4600-20', item: '라면' });
  assert.deepEqual(canonicalTx({ id: 'x', amount: 23450, items: [{ item: '키보드', amount: 25450 }] }),
    { id: 'x', amount: 23450, item: '키보드', items: [{ item: '키보드', amount: 25450 }, { item: '할인·배송비 등', amount: -2000 }] }, '금액과 다른 한 줄은 차액 줄과 함께 남긴다');
  assert.deepEqual(canonicalTx({ id: 'x', amount: 99, item: '그대로', items: [] }), { id: 'x', amount: 99, item: '그대로' });
  const tr = { id: 'x', type: 'transfer', amount: 10, items: [{ amount: 1 }, { amount: 2 }] };
  assert.equal(canonicalTx(tr).amount, 10);
  const inc = canonicalTx({ id: 'x', type: 'income', to: 'main', items: [{ item: '기본급', amount: 3000000 }, { item: '수당', amount: 450000 }] });
  assert.equal(inc.amount, 3450000);
  assert.equal(inc.item, '기본급, 수당');
});

test('draft: 여러 내역 왕복 — 불러오기, 합계, 저장', () => {
  const d = toDraft(GROCERY);
  assert.deepEqual(d.lines, [{ item: '우유', amount: '4900' }, { item: '계란', amount: '7980' }, { item: '두부', amount: '1580' }]);
  assert.equal(d.item, '');
  assert.equal(draftTotal(d), 14460);
  const { tx, errors, amountOk } = fromDraft(cfg, d);
  assert.deepEqual(errors, []);
  assert.ok(amountOk);
  assert.deepEqual(tx.items, GROCERY.items);
  assert.equal(tx.amount, 14460);
  assert.equal(tx.item, '우유, 계란, 두부');
});

test('draft: 빈 줄은 건너뛰고, 금액 없는 줄·잘못된 금액은 오류', () => {
  const base = toDraft({ date: '2026-12-19 11:20', cat: '식품', store: '이마트' });
  const r = parseLines([{ item: '우유', amount: '4900' }, { item: '', amount: '' }, { item: '계란', amount: '' }, { item: '', amount: '1+' }]);
  assert.equal(r.total, 4900);
  assert.equal(r.errors.length, 2);
  assert.deepEqual([...r.bad], [3], '아직 금액을 안 적은 줄은 표시하지 않는다');

  const half = fromDraft(cfg, { ...base, lines: [{ item: '우유', amount: '4900' }, { item: '계란', amount: '' }] });
  assert.deepEqual(half.errors, [{ field: 'lines.1.amount', message: '내역 2 (계란): 금액을 입력하세요' }]);
  assert.ok(half.amountOk, '적은 줄만으로도 결제 흐름 미리보기는 계산한다');

  const none = fromDraft(cfg, { ...base, lines: [{ item: '', amount: '' }, { item: '', amount: '' }] });
  assert.deepEqual(none.errors, [{ field: 'lines.0.amount', message: '금액을 입력하세요' }]);
  assert.equal(none.amountOk, false);

  const one = fromDraft(cfg, { ...base, lines: [{ item: '우유', amount: '4900' }, { item: '', amount: '' }] });
  assert.deepEqual(one.errors, []);
  assert.equal(one.tx.items, undefined, '한 줄만 적으면 보통 거래로 저장');
  assert.equal(one.tx.item, '우유');
  assert.equal(one.tx.amount, 4900);
});

test('draft: 적립 자동 계산은 합계 기준, 이체로 바꾸면 합계만 남긴다', () => {
  const d = toDraft(GROCERY);
  const { tx } = fromDraft(cfg, { ...d, earnTouched: false, earns: [] });
  assert.equal(tx.amount, 14460);
  assert.deepEqual(flattenLines(d), { lines: [], discounts: [], amount: '14460', item: '우유, 계란, 두부' });
  assert.deepEqual(flattenLines({ ...d, lines: [{ item: '점심', amount: '1900-1800' }, { item: '', amount: '' }] }), { lines: [], discounts: [], amount: '1900-1800', item: '점심' }, '한 줄이면 적은 그대로');
});

test('sheet: 여러 내역 거래의 금액·내역 칸은 바로 고치지 않는다', () => {
  assert.ok(applyCell(cfg, GROCERY, 'amount', '20000').error);
  assert.ok(applyCell(cfg, GROCERY, 'item', '장보기').error);
  assert.equal(applyCell(cfg, GROCERY, 'memo', '주말').tx.memo, '주말');
  assert.deepEqual(applyCell(cfg, GROCERY, 'memo', '주말').tx.items, GROCERY.items);
});

test('vault: 여러 내역도 암호화된다', async () => {
  const { vault, key } = await createVault('test-pw', { iterations: 1000 });
  const doc = await seal(key, { ...GROCERY, hidden: true }, vault);
  assert.equal(doc.items, undefined);
  assert.ok(!JSON.stringify(doc).includes('계란'));
  assert.equal(doc.amount, 14460, '금액은 잔액 계산을 위해 평문');
  assert.deepEqual(lineList(await unseal(key, doc)), GROCERY.items);
});

test('draft: 지출·수입은 항상 내역 줄로 편집 — 한 줄짜리 거래도 줄 하나로 불러온다', () => {
  const d = toDraft({ id: 'a1', date: '2026-12-17 12:47', cat: '회사', amount: 10000, store: '식당', item: '점심', pay: 'pay-a' });
  assert.deepEqual(d.lines, [{ item: '점심', amount: '10000' }]);
  const { tx, errors } = fromDraft(cfg, d);
  assert.deepEqual(errors, []);
  assert.equal(tx.items, undefined, '한 줄이면 items 없이 저장 (기존 형식 그대로)');
  assert.equal(tx.item, '점심');
  assert.equal(tx.amount, 10000);
  assert.deepEqual(toDraft({ date: '2026-12-21', amount: 0 }).lines, [{ item: '', amount: '0' }]);
  assert.deepEqual(toDraft({ type: 'transfer', amount: 5000, from: 'main', to: 'pay-pt' }).lines, [], '이체는 내역 줄 없음');
});

test('draft: 한 줄의 식은 거래의 expr, 여러 줄의 식은 줄마다 expr', () => {
  const one = toDraft({ id: 'a1', date: '2026-12-18', cat: '아침', amount: 100, expr: '1900-1800', store: 'CU' });
  assert.deepEqual(one.lines, [{ item: '', amount: '1900-1800' }]);
  const t1 = fromDraft(cfg, one).tx;
  assert.equal(t1.amount, 100);
  assert.equal(t1.expr, '1900-1800');
  assert.equal(t1.items, undefined);
  const two = fromDraft(cfg, { ...one, lines: [{ item: '콜라', amount: '1500*2' }, { item: '봉투', amount: '100' }] }).tx;
  assert.deepEqual(two.items, [{ item: '콜라', amount: 3000, expr: '1500*2' }, { item: '봉투', amount: 100 }]);
  assert.equal(two.expr, undefined);
  assert.deepEqual(toDraft(two).lines, [{ item: '콜라', amount: '1500*2' }, { item: '봉투', amount: '100' }]);
});

test('draft: 한 줄일 때 오류 문구는 그냥 "금액"', () => {
  const d = toDraft({ date: '2026-12-21', store: 'CU' });
  const msgs = (dr) => fromDraft(cfg, dr).errors.map((e) => e.message);
  assert.deepEqual(msgs(d), ['금액을 입력하세요']);
  assert.deepEqual(msgs({ ...d, lines: [{ item: '김밥', amount: '' }] }), ['금액을 입력하세요']);
  assert.deepEqual(msgs({ ...d, lines: [{ item: '김밥', amount: '1+' }] }), ['금액: 식이 끝나지 않았습니다']);
});

test('draft: 유형 바꾸기 — 지출·수입끼리는 줄 유지, 이체로 가면 합계, 돌아오면 한 줄', () => {
  const d = toDraft(GROCERY);
  assert.equal(switchType(d, 'income').lines, undefined, '지출 ↔ 수입은 줄을 그대로 둔다');
  const tr = { ...d, ...switchType(d, 'transfer') };
  assert.deepEqual([tr.lines, tr.amount], [[], '14460']);
  const back = { ...tr, ...switchType(tr, 'expense') };
  assert.deepEqual(back.lines, [{ item: '우유, 계란, 두부', amount: '14460' }]);
});
