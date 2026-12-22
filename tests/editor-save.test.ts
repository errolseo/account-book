// @ts-nocheck — 편집 창 저장 규칙 (wave 4): 부분 환불의 결제 나누기(uitx-1), 모르는 카드의 할부(uitx-3),
// 카드 청구액은 신용카드만(money-6), 결제 후 흐름의 잔액 부족 예상은 가장 낮은 잔액으로(money-8)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig, payList } from '../src/lib/model.ts';
import { buildLedger, diffLedgers, BILL_NOT_CREDIT } from '../src/lib/ledger.ts';
import { methodGroups } from '../src/components/options.ts';
import { shortLabel } from '../src/features/assets/view.ts';
import { initDraft, fromDraft, refundDraft, payRemainder, shortAfter, instAllowed } from '../src/features/editor/draft.ts';

const NOW = '2026-12-21 09:30';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'living', name: '생활비 통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 포인트', kind: 'point', unit: 'P', rate: 1, stores: ['CU', 'GS25'], storeRate: 0.01 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', closeDay: 31, payDay: 14 },
    { id: 'card-b', name: '신용카드 B', account: 'living', closeDay: 11, payDay: 25, payMonthOffset: 0 },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'main' },
    { id: 'pay-a', name: '간편결제', kind: 'pay', via: 'card-a' },
  ],
});
const save = (d) => fromDraft(cfg, d);
const fields = (r) => r.errors.map((e) => e.field);

test('editor: 나눠 낸 결제의 부분 환불 — 돌려받는 금액 합계가 환불 금액보다 크면 막는다 (uitx-1)', () => {
  // 1,900원 = 편의점 포인트 1,800 + 체크카드 나머지. 환불 기록은 포인트 -1,800 과 나머지(체크카드)로 시작한다
  const orig = { id: 'o1', date: '2026-12-18 08:10', cat: '아침', amount: 1900, store: 'CU', pay: [{ method: 'cvs-pt', amount: 1800 }, { method: 'check' }] };
  const sd = initDraft(cfg, refundDraft(orig, NOW), { isNew: true });
  assert.deepEqual(save(sd).errors, [], '전액 환불은 그대로');
  assert.deepEqual(payList(save(sd).tx).map((p) => p.amount), [-1800, -100]);
  // 1,000원만 환불: 나머지가 +800 (체크카드에 청구) 이 되므로 막고, 나머지 칸을 가리킨다
  const part = { ...sd, lines: [{ item: '', amount: '-1000' }] };
  assert.equal(payRemainder(part), 800);
  const r = save(part);
  assert.deepEqual(fields(r), ['pays.1.amount']);
  assert.equal(r.errors[0].message, '돌려받는 금액 합계 1,800원이 환불 금액 1,000원보다 커요');
  // 포인트 몫을 줄여 맞추면 저장된다
  const fixed = { ...part, pays: [{ method: 'cvs-pt', amount: '-900' }, { method: 'check', amount: '' }] };
  assert.deepEqual(save(fixed).errors, []);
  assert.deepEqual(payList(save(fixed).tx).map((p) => p.amount), [-900, -100]);
  // 결제(양수)의 넘침 검사는 그대로
  const over = initDraft(cfg, { ...orig, id: 'o2', pay: [{ method: 'cvs-pt', amount: 2500 }, { method: 'check' }] });
  assert.deepEqual(fields(save(over)), ['pays.1.amount']);
});

test('editor: 나눠 낸 결제 — 총액과 부호가 다른 몫은 그 결제 줄의 오류 (money-4)', () => {
  // 10,000 = 편의점 포인트 3,000 + 신용카드 나머지. 금액을 -10,000 으로 고치면 포인트 3,000 은 그대로 쓰이고 카드가 13,000 을 돌려받는다
  const buy = { id: 'p1', date: '2026-12-18 08:10', cat: '아침', amount: 10000, store: 'CU', pay: { 'cvs-pt': 3000, 'card-a': null } };
  const d = initDraft(cfg, buy);
  assert.deepEqual(save(d).errors, []);
  const flipped = { ...d, lines: [{ item: '', amount: '-10000' }] };
  const r = save(flipped);
  assert.deepEqual(fields(r), ['pays.0.amount'], '포인트 줄을 가리킨다');
  assert.equal(r.errors[0].message, '결제 1: 총액이 음수(환불)면 이 금액도 음수로 적어요 (지금 3,000원)');
  // 두 몫을 다 적은 모양도
  const both = save({ ...flipped, pays: [{ method: 'cvs-pt', amount: '3000' }, { method: 'card-a', amount: '-13000' }] });
  assert.deepEqual(fields(both), ['pays.0.amount']);
  // 결제(양수)에 돌려받는 몫
  const neg = save(initDraft(cfg, { ...buy, id: 'p2', pay: [{ method: 'cvs-pt', amount: -3000 }, { method: 'card-a' }] }));
  assert.deepEqual(neg.errors.map((e) => [e.field, e.message]), [['pays.0.amount', '결제 1: 총액이 양수면 이 금액도 양수로 적어요 (지금 -3,000원)']]);
  // 같은 부호로 고치면 저장된다
  const ok = save({ ...flipped, pays: [{ method: 'cvs-pt', amount: '-3000' }, { method: 'card-a', amount: '' }] });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(payList(ok.tx).map((p) => p.amount), [-3000, -7000]);
});

test('editor: 등록되지 않은 카드·빈 결제수단의 할부는 저장해도 남는다 (uitx-3)', () => {
  const doc = { id: 'e', date: NOW, cat: '회사', amount: 90000, store: 'S', pay: '모르는카드', installments: 3, review: 'new', src: { via: 'card-x', ref: '1' } };
  assert.equal(save(initDraft(cfg, doc)).tx.installments, 3, '모르는 카드 이름');
  const { pay: _pay, ...noPay } = doc;
  assert.equal(save(initDraft(cfg, noPay)).tx.installments, 3, '결제수단 없음');
  assert.equal(save({ ...initDraft(cfg, noPay), memo: '고침' }).tx.installments, 3, '고친 뒤 저장해도');
  // 등록된 신용카드가 아닌 결제수단을 고르면 할부는 지운다
  const credit = { id: 'a3', date: '2026-12-20 21:00', cat: '신발', amount: 129000, pay: 'card-a', installments: 3 };
  assert.equal(save(initDraft(cfg, credit)).tx.installments, 3);
  assert.equal(save({ ...initDraft(cfg, credit), pays: [{ method: 'check', amount: '' }] }).tx.installments, undefined);
  assert.equal(save({ ...initDraft(cfg, credit), pays: [{ method: 'main', amount: '' }] }).tx.installments, undefined);
  assert.equal(save({ ...initDraft(cfg, credit), pays: [{ method: 'pay-a', amount: '' }] }).tx.installments, 3, '신용카드에 연결된 간편결제');
  assert.equal(save({ ...initDraft(cfg, credit), pays: [{ method: 'check', amount: '100000' }, { method: '모르는카드', amount: '' }] }).tx.installments, undefined, '등록된 체크카드와 모르는 카드');
  // 할부 칸을 보일지(편집 창): 신용카드가 있거나, 등록된 결제수단이 하나도 없을 때
  assert.equal(instAllowed(cfg, [{ method: '모르는카드', amount: '' }]), true);
  assert.equal(instAllowed(cfg, [{ method: '', amount: '' }]), true);
  assert.equal(instAllowed(cfg, [{ method: 'check', amount: '' }]), false);
  assert.equal(instAllowed(cfg, [{ method: 'card-a', amount: '' }]), true);
});

test('editor: 카드 청구액은 신용카드만 고를 수 있고, 다른 카드면 막는다 (money-6)', () => {
  const groups = methodGroups(cfg, { accounts: false, points: false, creditOnly: true });
  assert.deepEqual(groups.map((g) => g.label), ['신용카드']);
  assert.deepEqual(groups[0].options.map((o) => o.value), ['card-a', 'card-b'], '종류를 적지 않은 카드는 신용카드');
  assert.deepEqual(methodGroups(cfg, { accounts: false, points: false }).map((g) => g.label), ['신용카드', '체크카드', '간편결제'], '다른 곳은 그대로');
  const bill = { id: 'b1', date: '2027-01-14', type: 'bill', card: 'card-a', amount: 472100 };
  assert.deepEqual(save(initDraft(cfg, bill)).errors, []);
  const debit = save({ ...initDraft(cfg, bill), card: 'check' });
  assert.deepEqual(debit.errors.map((e) => [e.field, e.message]), [['card', BILL_NOT_CREDIT]]);
  assert.deepEqual(fields(save({ ...initDraft(cfg, bill), card: '체크카드' })), ['card'], '이름으로 적어도');
});

test('editor: 결제 후 흐름 — 결제일에 모자라면 뒤에 입금이 예정돼 있어도 잔액 부족 예상 (money-8)', () => {
  const now = '2026-12-21 09:00';
  const base = [
    { id: 'b', date: '2026-12-01', type: 'balance', account: 'living', balance: 100000 },
    { id: 't', date: '2026-12-26', type: 'transfer', amount: 500000, from: 'main', to: 'living' },
  ];
  const buy = { id: 'x', date: '2026-12-05 12:00', cat: '의류', amount: 300000, pay: 'card-b' };
  const line = diffLedgers(buildLedger(cfg, base, now), buildLedger(cfg, [...base, buy], now)).find((l) => l.type === 'account' && l.account.id === 'living');
  assert.ok(line, '생활비 통장이 바뀐다');
  assert.ok(line.after.soon > 0, '한 달 뒤 잔액은 남지만');
  assert.equal(shortAfter(line), true, '12/25 출금 때 모자란다');
  assert.equal(shortLabel(line.after), '12/25 출금 후 −200,000원', '편집 창에 함께 보이는 설명');
  // 입금이 출금보다 먼저면 모자라지 않다
  const early = [base[0], { ...base[1], date: '2026-12-24' }];
  const ok = diffLedgers(buildLedger(cfg, early, now), buildLedger(cfg, [...early, buy], now)).find((l) => l.type === 'account' && l.account.id === 'living');
  assert.equal(shortAfter(ok), false);
});
