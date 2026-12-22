// @ts-nocheck — 결제·적립 금액 검사: 나눠 낸 환불의 나머지 (uitx-1), 읽을 수 없는 적립 금액 (C14)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { validateTx } from '../src/lib/validate.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 멤버십', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main' }],
});
const issues = (t) => validateTx(cfg, { id: 'x1', date: '2026-12-20 10:00', cat: '외식', ...t }).map((i) => `${i.level}|${i.field}|${i.message}`);

test('validateTx: 나눠 낸 환불 — 돌려받는 몫의 합이 환불 금액보다 크면 오류 (나머지가 카드에 청구된다)', () => {
  // 30,000 = 포인트 3,000 + 카드 27,000. 2,000 부분 환불에 포인트 3,000 을 다 돌려받으면 카드에 1,000 청구
  const refund = (amount, pay) => issues({ amount, refundOf: 'o', pay });
  assert.deepEqual(refund(-2000, [{ method: 'cvs-pt', amount: -3000 }, { method: 'card-a' }]), ['error|pay|돌려받는 금액 합계 3,000원이 환불 금액 2,000원보다 커요']);
  assert.deepEqual(refund(-2000, { 'cvs-pt': -3000, 'card-a': null }), ['error|pay|돌려받는 금액 합계 3,000원이 환불 금액 2,000원보다 커요'], '맵 모양');
  assert.deepEqual(refund(-30000, [{ method: 'cvs-pt', amount: -3000 }, { method: 'card-a' }]), [], '전액 환불');
  assert.deepEqual(refund(-3000, [{ method: 'cvs-pt', amount: -3000 }, { method: 'card-a' }]), [], '나머지 0원');
  assert.deepEqual(refund(-2000, [{ method: 'cvs-pt', amount: -1000 }, { method: 'card-a' }]), []);
  // 결제(양수)는 예전 규칙 그대로
  assert.deepEqual(issues({ amount: 1000, pay: [{ method: 'card-a', amount: 1500 }, { method: 'main' }] }), ['error|pay|나눠 낸 금액 합계 1,500원이 총액 1,000원보다 큽니다']);
});

test('validateTx: 나눠 낸 결제 — 총액과 부호가 다른 몫은 주의 (money-4)', () => {
  // 10,000 = 포인트 3,000 + 카드 나머지인 결제를 -10,000 으로 고치면: 포인트 3,000 은 그대로 쓰이고 카드가 13,000 을 돌려받는다
  const back = '(그만큼 다른 결제수단이 더 돌려받습니다)';
  const flip = `warn|pay|나눠 낸 금액 cvs-pt 3,000원이 총액 -10,000원과 부호가 다릅니다 ${back}`;
  assert.deepEqual(issues({ amount: -10000, pay: { 'cvs-pt': 3000, 'card-a': null } }), [flip]);
  assert.deepEqual(issues({ amount: -10000, pay: { 'cvs-pt': 3000, 'card-a': -13000 } }), [flip], '두 몫을 다 적은 모양');
  assert.deepEqual(issues({ amount: -10000, pay: [{ method: 'cvs-pt', amount: 3000 }, { method: 'card-a' }] }), [flip], '배열 모양');
  assert.deepEqual(issues({ amount: 10000, pay: { 'cvs-pt': -3000, 'card-a': null } }), ['warn|pay|나눠 낸 금액 cvs-pt -3,000원이 총액 10,000원과 부호가 다릅니다 (그만큼 다른 결제수단이 더 냅니다)'], '결제에 돌려받는 몫');
  // 같은 부호·0원 몫은 그대로
  assert.deepEqual(issues({ amount: -10000, pay: { 'cvs-pt': -3000, 'card-a': null } }), []);
  assert.deepEqual(issues({ amount: 10000, pay: { 'cvs-pt': 0, 'card-a': null } }), []);
  assert.deepEqual(issues({ amount: 10000, pay: { 'cvs-pt': 3000, 'card-a': null } }), []);
});

test('validateTx: 읽을 수 없는 적립 금액은 오류 (나눠 낸 결제 금액처럼)', () => {
  assert.deepEqual(issues({ amount: 1000, pay: 'card-a', earn: { 'cvs-pt': 'abc' } }), ['error|earn|적립 금액을 읽을 수 없습니다: cvs-pt abc']);
  assert.deepEqual(issues({ amount: 1000, pay: 'card-a', earn: [{ point: 'cvs-pt', amount: '1O' }] }), ['error|earn|적립 금액을 읽을 수 없습니다: cvs-pt 1O']);
  assert.deepEqual(issues({ amount: 1000, pay: 'card-a', earn: { 'cvs-pt': { v: 1 } } }), ['error|earn|적립 금액을 읽을 수 없습니다: cvs-pt {"v":1}']);
  assert.deepEqual(issues({ amount: 1000, pay: 'card-a', earn: { 'cvs-pt': '1,500' } }), [], '앱이 읽는 글자 금액');
  assert.deepEqual(issues({ amount: 1000, pay: 'card-a', earn: { 'cvs-pt': 10 } }), []);
  assert.deepEqual(issues({ amount: 1000, pay: 'card-a', earn: { 'cvs-pt': null } }), [], '빈 적립은 없는 것');
  assert.deepEqual(issues({ type: 'income', cat: '급여', amount: 1000, to: 'main', earn: { 'cvs-pt': 'x' } }), ['error|earn|적립 금액을 읽을 수 없습니다: cvs-pt x'], '수입의 적립도');
});
