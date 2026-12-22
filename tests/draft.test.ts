// @ts-nocheck — 편집기 입력값 ↔ 문서: 저장해도 화면에 없는 키가 남는지, 적립 자동 계산, 결제 나누기, 오류 위치, 이름 → id
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { canonicalTx, defaultConfig, normalizeConfig, payList } from '../src/lib/model.ts';
import { buildLedger, diffLedgers, earnIsAuto } from '../src/lib/ledger.ts';
import {
  toDraft, fromDraft, initDraft, switchType, withAutoEarn, earnOffRule, payRemainder, flowLines,
  copyOf, refundDraft, storeFill, checkJson, shortAfter,
} from '../src/features/editor/draft.ts';

const NOW = '2026-12-21 09:30';
const cfg = normalizeConfig({
  ...defaultConfig(),
  catAliases: { 점심: '회사' },
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 포인트', kind: 'point', unit: 'P', rate: 1, stores: ['CU', 'GS25'], storeRate: 0.01 },
    { id: 'card-pt', name: '카드 포인트', kind: 'point', unit: 'P', rate: 1 },
    { id: 'pay-pt', name: '페이 포인트', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', closeDay: 31, payDay: 14, earn: { 'card-pt': 0.005 }, aliases: ['신한'] },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'main' },
    { id: 'pay-a', name: '간편결제', kind: 'pay', via: 'card-a' },
  ],
});

/** README 의 예시 문서 */
const README = [
  { id: 'a1', date: '2026-12-17 12:47', cat: '회사', amount: 10000, store: '식당', item: '점심', pay: 'card-a', earn: { 'card-pt': 50 } },
  { id: 'a2', date: '2026-12-18 08:10', cat: '아침', amount: 1900, store: 'CU', pay: [{ method: 'cvs-pt', amount: 1800 }, { method: 'check' }] },
  { id: 'a3', date: '2026-12-20 21:00', cat: '신발', amount: 129000, pay: 'card-a', installments: 3 },
  { id: 'a7', date: '2026-12-19 11:20', cat: '식품', amount: 14460, store: '이마트', item: '우유, 계란, 두부', items: [{ item: '우유', amount: 4900 }, { item: '계란', amount: 7980 }, { item: '두부', amount: 1580 }], pay: 'card-a' },
  { id: 'a4', date: '2026-12-25 09:00', type: 'income', cat: '급여', amount: 3000000, to: 'main' },
  { id: 'a5', date: '2026-12-26 09:30', type: 'transfer', amount: 500000, from: 'main', to: 'card-a', memo: '선결제' },
  { id: 'a6', date: '2026-12-01 00:00', type: 'balance', account: 'main', balance: 1520000 },
  { id: 'a8', date: '2026-12-05 18:00', type: 'point', account: 'pay-pt', amount: 300, memo: '이벤트 적립' },
  { id: 'a9', date: '2027-01-14', type: 'bill', card: 'card-a', amount: 472100 },
];

/** 다른 도구(엑셀 변환·직접 고친 JSON)가 쓴 문서: 환불 원거래, 줄·결제마다 추가 키, 앱이 모르는 키 */
const OTHER = {
  id: 'w0000000000001', date: '2026-12-20 18:02', cat: '식품', amount: 6700, store: '편의점',
  items: [{ item: '우유', amount: 4900, qty: 2, sku: '880123' }, { item: '빵', amount: 1800 }],
  pay: [{ method: 'card-a', amount: 6000, approval: '12345678' }, { method: 'pay-pt', units: 700 }],
  refundOf: 'x9', zzz: { nested: [1, 2] }, 'odd key': '그대로',
};

const save = (d) => fromDraft(cfg, d);
const msgs = (r) => r.errors.map((e) => e.message);

test('draft: 그대로 저장하면 문서가 바뀌지 않는다 (README 예시, 모르는 키가 있는 문서)', () => {
  for (const doc of [...README, OTHER]) {
    for (const d of [toDraft(doc), initDraft(cfg, doc)]) {
      const r = save(d);
      assert.deepEqual(r.errors, [], doc.id);
      assert.deepEqual(r.tx, canonicalTx(doc), doc.id);
    }
  }
});

test('draft: 화면에 없는 키는 고쳐도 남는다 — 줄·결제의 추가 키, 환불 원거래, 모르는 키', () => {
  const d = toDraft(OTHER);
  const r = save({ ...d, memo: '아침', lines: d.lines.map((l, i) => (i === 1 ? { ...l, amount: '2000' } : l)) });
  assert.deepEqual(r.errors, []);
  assert.equal(r.tx.amount, 6900);
  assert.deepEqual(r.tx.items, [{ item: '우유', amount: 4900, qty: 2, sku: '880123' }, { item: '빵', amount: 2000 }]);
  assert.deepEqual(r.tx.pay, [{ method: 'card-a', amount: 6000, approval: '12345678' }, { method: 'pay-pt', units: 700 }]);
  for (const k of ['refundOf', 'zzz', 'odd key']) assert.deepEqual(r.tx[k], OTHER[k], k);
  assert.equal(r.tx.memo, '아침');
});

test('draft: 수입의 가게·적립, 이체의 units·내역, 포인트·청구액의 가게·내역, 잔액의 식을 지우지 않는다', () => {
  const docs = [
    { id: 'n1', date: '2026-12-10 09:00', type: 'income', cat: '환급', amount: 3000, to: 'main', store: '쿠팡', item: '반품 환불', earn: { 'pay-pt': 30 } },
    { id: 't1', date: '2026-12-11 10:00', type: 'transfer', amount: 10000, from: 'main', to: 'pay-pt', toAmount: 10000, units: 10000, item: '포인트 충전' },
    { id: 'p1', date: '2026-12-12 10:00', type: 'point', account: 'pay-pt', amount: -500, store: 'CU', item: '사용' },
    { id: 'b1', date: '2026-12-01', type: 'balance', account: 'main', balance: 300, expr: '100+200' },
    { id: 'c1', date: '2027-01-14', type: 'bill', card: 'card-a', amount: 472100, item: '연회비 포함', store: '카드사' },
  ];
  for (const doc of docs) assert.deepEqual(save(toDraft(doc)).tx, canonicalTx(doc), doc.id);
  const t = save({ ...toDraft(docs[1]), amount: '20000', toAmount: '' }).tx;
  assert.equal(t.units, 10000, '이체를 고쳐도 units 는 남는다');
  assert.equal(t.toAmount, undefined, '화면에서 지운 받는 금액은 지운다');
});

test('draft: 다른 이름으로 적힌 키 — 수입 account, 포인트 point 는 화면 칸으로 읽고 같은 키로 저장', () => {
  const inc = { id: 'n2', date: '2026-12-10 09:00', type: 'income', cat: '급여', amount: 5000, account: 'main' };
  const d = toDraft(inc);
  assert.equal(d.to, 'main');
  const r = save(d);
  assert.deepEqual(r.errors, [], '입금 계좌가 비어 보이지 않는다');
  assert.equal(r.tx.to, 'main');
  assert.equal(r.tx.account, undefined);
  const pt = save(toDraft({ id: 'p2', date: '2026-12-10', type: 'point', point: 'pay-pt', amount: 100 })).tx;
  assert.deepEqual([pt.account, pt.point], ['pay-pt', undefined]);
});

test('draft: 유형을 바꾸면 이전 유형의 칸은 지우고, 모르는 키는 남긴다', () => {
  const doc = { id: 'e1', date: '2026-12-20 12:00', cat: '회사', amount: 9000, store: '식당', item: '점심', pay: 'card-a', installments: 3, earn: { 'card-pt': 45 }, zzz: 1 };
  const d = toDraft(doc);
  const tr = save({ ...d, ...switchType(d, 'transfer'), from: 'main', to: 'pay-pt' }).tx;
  assert.deepEqual(tr, { id: 'e1', date: '2026-12-20 12:00', type: 'transfer', amount: 9000, from: 'main', to: 'pay-pt', zzz: 1 });
});

test('draft: 적립 — 저장된 적립이 없던 예전 기록은 고쳐도 적립이 생기지 않는다', () => {
  const old = { id: 'o1', date: '2026-12-20 12:00', cat: '회사', amount: 20000, store: '식당', pay: 'card-a' };
  assert.equal(earnIsAuto(cfg, old), false, '규칙으로는 100P 지만 저장된 적립이 없다');
  const d = initDraft(cfg, old);
  assert.deepEqual(d.earns, []);
  assert.equal(save({ ...d, memo: '회식' }).tx.earn, undefined);
  const more = withAutoEarn(cfg, { ...d, lines: [{ item: '', amount: '30000' }] });
  assert.equal(save(more).tx.earn, undefined, '금액을 바꿔도 그대로');
});

test('draft: 적립 — 지운 적립은 다시 열어도 돌아오지 않고, 직접 고친 적립은 금액을 따라가지 않는다', () => {
  const doc = { id: 'o2', date: '2026-12-20 12:00', cat: '회사', amount: 20000, store: '식당', pay: 'card-a', earn: { 'card-pt': 100 } };
  assert.equal(earnIsAuto(cfg, doc), true);
  const d = initDraft(cfg, doc);
  assert.equal(d.earnTouched, false, '규칙대로 계산된 적립은 자동');
  assert.deepEqual(save(withAutoEarn(cfg, { ...d, lines: [{ item: '', amount: '5000' }] })).tx.earn, { 'card-pt': 25 }, '금액을 따라간다');
  const removed = save({ ...d, earns: [], earnTouched: true }).tx;
  assert.equal(removed.earn, undefined);
  const again = initDraft(cfg, removed);
  assert.deepEqual(again.earns, [], '다시 열어도 적립이 돌아오지 않는다');
  assert.equal(save(withAutoEarn(cfg, again)).tx.earn, undefined);
  const manual = initDraft(cfg, { ...doc, earn: { 'card-pt': 999 } });
  assert.equal(manual.earnTouched, true);
  assert.deepEqual(save(withAutoEarn(cfg, { ...manual, lines: [{ item: '', amount: '5000' }] })).tx.earn, { 'card-pt': 999 });
  assert.equal(earnOffRule(cfg, manual), true, '규칙과 다르면 자동 계산으로 돌아갈 수 있다');
  assert.equal(earnOffRule(cfg, d), false);
});

test('draft: 적립 — 복제·새 기록은 규칙대로 다시 계산한다', () => {
  const { id, ...copy } = { id: 'o3', date: NOW, cat: '회사', amount: 20000, store: '식당', pay: 'card-a', earn: { 'card-pt': 100 } };
  const d = initDraft(cfg, copy, { isNew: true });
  assert.equal(d.earnTouched, false);
  const cheaper = withAutoEarn(cfg, { ...d, lines: [{ item: '', amount: '5000' }] });
  assert.deepEqual(save(cheaper).tx.earn, { 'card-pt': 25 }, '복제한 뒤 금액을 바꾸면 적립도 바뀐다');
  const fresh = initDraft(cfg, { date: NOW, amount: 20000, pay: 'card-a' }, { isNew: true });
  assert.deepEqual(fresh.earns, [{ point: 'card-pt', amount: '100' }], '새 기록은 적립이 없어도 자동');
  const withLast = initDraft(cfg, { type: 'expense', date: NOW }, { isNew: true, lastPay: 'card-a' });
  assert.equal(withLast.pays[0].method, 'card-a', '새 기록은 마지막 결제수단으로 시작');
});

test('draft: 결제 나누기 — 금액만 적고 결제수단을 안 고른 줄은 오류, 줄 번호를 알려 준다', () => {
  const d = toDraft(README[1]);
  const r = save({ ...d, pays: [{ method: 'cvs-pt', amount: '1800' }, { method: '', amount: '100' }] });
  assert.deepEqual(r.errors, [{ field: 'pays.1.method', message: '결제 2: 결제수단을 선택하세요' }]);
  const bad = save({ ...d, pays: [{ method: 'cvs-pt', amount: '18oo' }, { method: 'check', amount: '' }] });
  assert.deepEqual(bad.errors.map((e) => e.field), ['pays.0.amount']);
  assert.match(bad.errors[0].message, /^결제 1: /);
  const over = save({ ...d, pays: [{ method: 'cvs-pt', amount: '2500' }, { method: 'check', amount: '' }] });
  assert.deepEqual(over.errors, [{ field: 'pays.1.amount', message: '결제 금액 합계 2,500원이 총액 1,900원보다 큽니다' }]);
});

test('draft: 결제 나누기 — 나머지 줄은 다시 열어도 나머지, 총액을 바꾸면 나머지가 따라간다', () => {
  const d = toDraft(README[1]);
  assert.deepEqual(d.pays.map((p) => p.amount), ['1800', ''], '비워 둔 줄은 비워 둔 채로 불러온다');
  assert.equal(payRemainder(d), 100);
  const t = save({ ...d, lines: [{ item: '', amount: '2900' }] }).tx;
  assert.deepEqual(t.pay, [{ method: 'cvs-pt', amount: 1800 }, { method: 'check' }]);
  assert.deepEqual(payList(t).map((p) => p.amount), [1800, 1100]);

  // 모든 줄에 금액이 적혀 있고 합계가 맞으면 마지막 줄을 나머지로 연다 (그대로 저장하면 원래 형식 유지)
  const fixed = { ...README[1], pay: [{ method: 'cvs-pt', amount: 1800 }, { method: 'check', amount: 100 }] };
  const f = toDraft(fixed);
  assert.deepEqual(f.pays.map((p) => p.amount), ['1800', '']);
  assert.deepEqual(save(f).tx.pay, fixed.pay);
  const f2 = save({ ...f, lines: [{ item: '', amount: '2900' }] });
  assert.deepEqual(f2.errors, []);
  assert.deepEqual(payList(f2.tx).map((p) => p.amount), [1800, 1100]);

  // 합계가 맞지 않는 문서는 금액을 그대로 보여 주고, 어느 줄인지 알려 준다
  const off = toDraft({ ...fixed, amount: 2000 });
  assert.deepEqual(off.pays.map((p) => p.amount), ['1800', '100']);
  assert.deepEqual(save(off).errors, [{ field: 'pays.1.amount', message: '결제 금액 합계 1,900원이 총액 2,000원과 다릅니다' }]);

  // 결제 줄 하나에 금액이 적힌 배열 → 나머지로 (총액을 바꿔도 저장된다)
  const one = toDraft({ ...README[2], pay: [{ method: 'card-a', amount: 129000, approval: 'A1' }] });
  assert.deepEqual(one.pays.map((p) => p.amount), ['']);
  assert.deepEqual(save(one).tx.pay, [{ method: 'card-a', amount: 129000, approval: 'A1' }]);
  assert.deepEqual(save({ ...one, lines: [{ item: '', amount: '100000' }] }).tx.pay, [{ method: 'card-a', approval: 'A1' }]);
});

test('draft: 적립 금액을 읽을 수 없으면 오류', () => {
  const d = toDraft(README[0]);
  const r = save({ ...d, earns: [{ point: 'card-pt', amount: '1+' }], earnTouched: true });
  assert.deepEqual(r.errors, [{ field: 'earns.0.amount', message: '적립: 식이 끝나지 않았습니다' }]);
  const r2 = save({ ...d, earns: [{ point: 'card-pt', amount: '50' }, { point: '', amount: '10' }], earnTouched: true });
  assert.deepEqual(r2.errors, [{ field: 'earns.1.point', message: '적립 2: 포인트를 선택하세요' }]);
});

test('draft: 오류마다 커서를 옮길 칸을 알려 준다', () => {
  const blank = toDraft({ type: 'income', date: 'x' });
  assert.deepEqual(save(blank).errors.map((e) => e.field), ['date', 'lines.0.amount', 'to']);
  const tr = save(toDraft({ type: 'transfer', date: NOW, amount: 1000 }));
  assert.deepEqual(tr.errors, [{ field: 'from', message: '보내는 곳을 선택하세요' }, { field: 'to', message: '받는 곳을 선택하세요' }]);
  const same = save(toDraft({ type: 'transfer', date: NOW, amount: 1000, from: 'main', to: 'main' }));
  assert.deepEqual(same.errors, [{ field: 'to', message: '보내는 곳과 받는 곳이 같습니다' }]);
  assert.deepEqual(save(toDraft({ type: 'point', date: NOW, amount: '' })).errors.map((e) => e.field), ['amount', 'account']);
  assert.deepEqual(msgs(save(toDraft({ type: 'bill', date: NOW, amount: 100 }))), ['카드를 선택하세요']);
});

test('draft: 이름·별칭·대분류/소분류로 적힌 참조는 불러올 때 id 로 바꾼다', () => {
  const doc = { id: 'r1', date: NOW, cat: '1. Food/회사', amount: 10000, store: '식당', pay: '신한', earn: { '카드 포인트': 50 } };
  const d = initDraft(cfg, doc);
  assert.equal(d.cat, '회사');
  assert.equal(d.pays[0].method, 'card-a');
  assert.deepEqual(d.earns, [{ point: 'card-pt', amount: '50' }]);
  assert.equal(d.earnTouched, false, '이름으로 적힌 적립도 규칙과 같으면 자동');
  assert.deepEqual(save(d).tx, { ...canonicalTx(doc), cat: '회사', pay: 'card-a', earn: { 'card-pt': 50 } });
  assert.equal(initDraft(cfg, { ...doc, cat: '점심' }).cat, '회사', '분류 별칭');
  assert.equal(initDraft(cfg, { ...doc, cat: '모르는 분류' }).cat, '모르는 분류');
  const split = initDraft(cfg, { ...doc, pay: [{ method: '편의점 포인트', amount: 1000 }, { method: '체크카드' }] });
  assert.deepEqual(split.pays.map((p) => p.method), ['cvs-pt', 'check']);
  const inc = initDraft(cfg, { id: 'r2', date: NOW, type: 'income', cat: '수입/급여', amount: 1, to: '월급통장' });
  assert.deepEqual([inc.cat, inc.to], ['급여', 'main']);
  const tr = initDraft(cfg, { id: 'r3', date: NOW, type: 'transfer', amount: 1, from: '월급통장', to: '신용카드 A' });
  assert.deepEqual([tr.from, tr.to], ['main', 'card-a']);
  const pt = initDraft(cfg, { id: 'r4', date: NOW, type: 'point', amount: 1, account: '페이 포인트' });
  assert.equal(pt.account, 'pay-pt');
  assert.equal(initDraft(cfg, { id: 'r5', date: NOW, type: 'bill', amount: 1, card: '신한' }).card, 'card-a');
  assert.equal(initDraft(cfg, { ...doc, pay: '모르는 카드' }).pays[0].method, '모르는 카드', '모르는 이름은 그대로');
});

test('draft: 결제 후 흐름 — 할부는 카드마다 한 줄로 묶는다', () => {
  const base = buildLedger(cfg, [], NOW);
  const flow = (tx) => flowLines(diffLedgers(base, buildLedger(cfg, [tx], NOW)));
  const twelve = flow({ id: 'x', date: '2026-12-20 12:00', amount: 1200000, pay: 'card-a', installments: 12 });
  const plan = twelve.filter((l) => l.type === 'plan');
  assert.equal(twelve.filter((l) => l.type === 'card').length, 0);
  assert.equal(plan.length, 1);
  assert.deepEqual({ ...plan[0], card: plan[0].card.id }, { type: 'plan', card: 'card-a', due: '2027-01-14', count: 12, first: 100000, per: 100000 });
  const acct = twelve.find((l) => l.type === 'account');
  assert.equal(acct.account.id, 'main');
  const three = flow({ id: 'y', date: '2026-12-20 12:00', amount: 1000000, pay: 'card-a', installments: 3 }).find((l) => l.type === 'plan');
  assert.deepEqual([three.count, three.first, three.per], [3, 333334, 333333]);
  const once = flow({ id: 'z', date: '2026-12-20 12:00', amount: 5000, pay: 'card-a' });
  assert.deepEqual(once.map((l) => l.type), ['card', 'account'], '일시불은 그대로');
});

test('draft: 복제는 id·환불 원거래·암호문을 빼고, 날짜는 지금으로', () => {
  const c = copyOf({ ...OTHER, enc: 'x' }, NOW);
  for (const k of ['id', 'refundOf', 'enc']) assert.equal(c[k], undefined, k);
  assert.equal(c.date, NOW);
  assert.deepEqual(c.items, OTHER.items, '내역 줄은 그대로');
  assert.deepEqual(c.zzz, OTHER.zzz, '모르는 키는 그대로');
  const t = save(initDraft(cfg, c, { isNew: true })).tx;
  for (const k of ['id', 'refundOf']) assert.equal(t[k], undefined, k);
  assert.deepEqual([OTHER.id, OTHER.refundOf], ['w0000000000001', 'x9'], '원래 문서는 그대로');
});

test('draft: 환불 기록 — 원래 결제의 분류·가게·결제수단, 음수 금액, 적립은 비율만큼 되돌린다', () => {
  const orig = { id: 'o9', date: '2026-12-20 12:00', cat: '회사', amount: 20000, store: '식당', item: '점심', pay: 'card-a', earn: { 'card-pt': 100 }, installments: 3, memo: '회식', zzz: 1 };
  const preset = refundDraft(orig, NOW);
  assert.deepEqual(preset, { date: NOW, cat: '회사', amount: -20000, store: '식당', item: '점심', pay: 'card-a', refundOf: 'o9' });
  const find = (id) => (id === 'o9' ? orig : null);
  const d = initDraft(cfg, preset, { isNew: true, find });
  assert.deepEqual(d.earns, [{ point: 'card-pt', amount: '-100' }], '새 환불은 원래 적립을 되돌린다');
  const part = withAutoEarn(cfg, { ...d, lines: [{ item: '점심', amount: '-5000' }] });
  assert.deepEqual(part.earns, [{ point: 'card-pt', amount: '-25' }], '부분 환불은 비율만큼 (버림)');
  const t = save(part).tx;
  assert.deepEqual([t.amount, t.refundOf, t.earn], [-5000, 'o9', { 'card-pt': -25 }]);
  assert.equal(earnOffRule(cfg, part), false);

  // 이미 저장된 환불: 규칙대로면 자동, 적립이 없던 예전 환불은 그대로 (적립이 생기지 않는다)
  const auto = initDraft(cfg, { id: 'r1', ...t }, { find });
  assert.equal(auto.earnTouched, false);
  assert.deepEqual(save(withAutoEarn(cfg, { ...auto, lines: [{ item: '점심', amount: '-10000' }] })).tx.earn, { 'card-pt': -50 });
  const old = initDraft(cfg, { id: 'r2', date: NOW, cat: '회사', amount: -5000, pay: 'card-a', refundOf: 'o9' }, { find });
  assert.equal(old.earnTouched, true);
  assert.equal(save(withAutoEarn(cfg, old)).tx.earn, undefined);
  // 원래 거래를 찾을 수 없으면 보통 규칙 (음수 금액에는 적립 없음)
  assert.deepEqual(initDraft(cfg, preset, { isNew: true }).earns, []);

  // 나눠 낸 결제: 정해 둔 금액도 음수로, 나머지 줄은 나머지
  const split = refundDraft({ ...README[1] }, NOW);
  assert.deepEqual(split.pay, [{ method: 'cvs-pt', amount: -1800 }, { method: 'check' }]);
  const sd = initDraft(cfg, split, { isNew: true });
  assert.equal(payRemainder(sd), -100);
  assert.deepEqual(save(sd).errors, []);
  assert.deepEqual(payList(save(sd).tx).map((p) => p.amount), [-1800, -100]);
  assert.equal(refundDraft({ ...orig, hidden: true }, NOW).hidden, true, '감춘 결제의 환불도 감춘다');
});

test('draft: 가게를 적으면 그 가게의 지난 기록(지점명·대소문자 차이 포함)에서 가장 많이 쓴 분류·결제수단으로 채운다', () => {
  const hist = [
    { id: 'h1', date: '2026-12-01 08:00', cat: '간식', amount: 1500, store: 'CU 역삼점', pay: 'check' },
    { id: 'h2', date: '2026-12-05 08:00', cat: '간식', amount: 2500, store: 'CU', pay: 'check' },
    { id: 'h3', date: '2026-12-10 08:00', cat: '음료', amount: 2000, store: 'cu', pay: '신한' },
    { id: 'h4', date: '2026-12-11 08:00', cat: '외식', amount: 9000, store: 'CU', pay: 'card-a' },
  ];
  const d = initDraft(cfg, { type: 'expense', date: NOW }, { isNew: true, lastPay: '신한' });
  assert.equal(d.pays[0].method, 'card-a', '마지막 결제수단도 id 로');
  assert.deepEqual(storeFill(cfg, hist, { ...d, store: 'CU 강남점' }), { cat: '간식', pays: [{ method: 'check', amount: '' }] }, '가장 최근 한 건이 아니라 많이 쓴 값');
  assert.deepEqual(storeFill(cfg, hist, { ...d, store: '  ' }), {});
  assert.deepEqual(storeFill(cfg, hist, { ...d, store: '스타벅스' }), {}, '기록이 없는 가게');
  assert.deepEqual(storeFill(cfg, hist, { ...d, store: 'cu', cat: '외식', payTouched: true }), {}, '이미 고른 분류·결제수단은 그대로');
  const named = ['n1', 'n2'].map((id, i) => ({ id, date: `2026-12-0${i + 1}`, cat: '1. Food/간식', amount: 1, store: '빵집', pay: '체크카드' }));
  assert.deepEqual(storeFill(cfg, named, { ...d, store: '빵집' }), { cat: '간식', pays: [{ method: 'check', amount: '' }] }, '이름으로 적힌 분류·결제수단도 목록의 값으로');
});

test('draft: JSON 탭 검사 — 숫자는 숫자로, 오류는 막고 주의는 알린다', () => {
  const ids = new Set(['a1', 'a2']);
  const check = (doc, opts = {}) => checkJson(cfg, typeof doc === 'string' ? doc : JSON.stringify(doc), { ids, ...opts });
  const msgs = (issues) => issues.map((e) => e.message);

  const broken = check('{\n  "date": "2026-12-21",\n  "amount": 100\n  "cat": "회사"\n}');
  assert.equal(broken.tx, null);
  assert.deepEqual(broken.errors.map((e) => e.field), ['json']);
  assert.match(broken.errors[0].message, /JSON 형식이 올바르지 않습니다 \(4번째 줄\)/);
  assert.match(check('[1, 2]').errors[0].message, /객체/);

  const bal = check({ date: '2026-12-01', type: 'balance', account: 'main', balance: '1,520,000' });
  assert.deepEqual([bal.errors, bal.warnings], [[], []]);
  assert.equal(bal.tx.balance, 1520000, '문자열 잔액은 숫자로');
  const ex = check({ date: '2026-12-21T03:30:00Z', cat: '회사', amount: '1,500*2', pay: 'card-a' }).tx;
  assert.deepEqual([ex.date, ex.amount, ex.expr], ['2026-12-21 12:30', 3000, '1,500*2']);

  assert.deepEqual(msgs(check({ date: NOW, type: 'transfr', amount: 1000 }).errors), ['type: 알 수 없는 유형: transfr']);
  assert.deepEqual(msgs(check({ date: NOW, cat: '외식' }).errors), ['amount: 금액이 없습니다']);
  assert.deepEqual(msgs(check({ date: 'x', amount: 1 }).errors), ['date: 날짜 형식이 맞지 않습니다: x (YYYY-MM-DD 또는 YYYY-MM-DD HH:MM)']);
  assert.deepEqual(msgs(check({ date: NOW, cat: '회사', items: [{ item: '김밥', amount: 'abc' }, { item: '라면', amount: 100 }] }).errors), ['items: 내역 금액을 읽을 수 없습니다: abc']);
  const inc = check({ date: NOW, type: 'income', cat: '급여', amount: 1000 });
  assert.deepEqual([inc.errors, msgs(inc.warnings)], [[], ['to: 입금 계좌가 없습니다']]);
  assert.ok(inc.warnings.every((w) => w.warn && w.field === 'json'));

  // id: 다른 내역의 id 는 쓸 수 없다 (수정 중인 문서 자신의 id 와 새 id 는 된다)
  assert.match(check({ id: 'a2', date: NOW, cat: '회사', amount: 1 }, { selfId: 'a1' }).errors[0].message, /a2/);
  assert.match(check({ id: 'a1', date: NOW, cat: '회사', amount: 1 }).errors[0].message, /다른 내역/);
  assert.deepEqual(check({ id: 'a1', date: NOW, cat: '회사', amount: 1 }, { selfId: 'a1' }).errors, []);
  assert.deepEqual(check({ id: 'zz', date: NOW, cat: '회사', amount: 1 }, { selfId: 'a1' }).errors, []);
  assert.deepEqual(check({ date: NOW, cat: '회사', amount: 1 }).errors, [], 'id 가 없으면 저장할 때 붙인다');
  assert.equal(check({ id: 7, date: NOW, cat: '회사', amount: 1 }).tx.id, '7');

  // 감춤은 저장소가 처리한다 (암호화). enc 는 쓰지 않는다
  const hid = check({ date: NOW, cat: '회사', amount: 1, hidden: true, enc: 'zzz' });
  assert.deepEqual([hid.errors, hid.warnings], [[], []]);
  assert.deepEqual([hid.tx.hidden, hid.tx.enc], [true, undefined]);
  assert.deepEqual(msgs(check({ date: NOW, cat: '회사', amount: -100, pay: 'card-a', refundOf: 'gone' }).warnings), ['refundOf가 가리키는 원래 거래가 없습니다: gone']);
});

test('draft: JSON 탭 — 나눠 낸 금액·할부·적립의 숫자 문자열도 숫자로, 읽을 수 없는 적립은 막는다', () => {
  const check = (doc) => checkJson(cfg, JSON.stringify({ date: NOW, cat: '회사', amount: 300000, ...doc }));
  const split = check({ pay: [{ method: 'card-a', amount: '100,000' }, { method: 'check' }], installments: '3' });
  assert.deepEqual(split.errors, []);
  assert.deepEqual([split.tx.pay, split.tx.installments], [[{ method: 'card-a', amount: 100000 }, { method: 'check' }], 3]);
  // 장부는 적립을 Number() 로 읽어 '1,500' 이 0 이 되므로 숫자로 저장해야 한다
  const map = check({ pay: 'card-a', earn: { 'card-pt': '1,500', 'cvs-pt': '0.5' } });
  assert.deepEqual([map.errors, map.tx.earn], [[], { 'card-pt': 1500, 'cvs-pt': 0.5 }]);
  assert.deepEqual(check({ pay: 'card-a', earn: [{ point: 'card-pt', amount: '15' }] }).tx.earn, [{ point: 'card-pt', amount: 15 }]);
  assert.deepEqual(check({ pay: 'card-a', earn: { 'card-pt': 'abc' } }).errors.map((e) => e.message), ['earn: 적립 금액을 읽을 수 없습니다: card-pt abc']);
  assert.equal(check({ pay: 'card-a', installments: '2.5' }).warnings.length, 1, '정수가 아닌 할부는 바꾸지 않고 알린다');
});

test('draft: 결제 후 흐름 — 잔액 부족 예상은 잔액을 아는 계좌의 한 달 안 예상 잔액으로만', () => {
  const bal = { id: 'b', date: '2026-12-01', type: 'balance', account: 'main', balance: 500000 };
  const accountLine = (txs, tx) => diffLedgers(buildLedger(cfg, txs, NOW), buildLedger(cfg, [...txs, tx], NOW)).find((l) => l.type === 'account');
  const inst = { id: 'x', date: '2026-12-20 12:00', amount: 1200000, pay: 'card-a', installments: 12 };
  const l = accountLine([bal], inst);
  assert.ok(l.after.projected < 0, '할부 끝까지는 모자라지만');
  assert.equal(shortAfter(l), false, '한 달 안에는 모자라지 않다');
  assert.equal(shortAfter(accountLine([bal], { ...inst, amount: 7200000 })), true, '한 달 안에 모자라면 알린다');
  const unknown = accountLine([], { ...inst, amount: 7200000 });
  assert.equal(unknown.after.anchored, false);
  assert.equal(shortAfter(unknown), false, '잔액을 모르는 계좌는 알리지 않는다');
});
