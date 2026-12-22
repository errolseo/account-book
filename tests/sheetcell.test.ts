// @ts-nocheck — 시트에서 금액 고치기: 나눠 낸 결제는 차액을 나머지·카드 몫으로 (안 되면 자세히 편집으로),
// 환불은 원래 결제의 적립을 새 금액 비율로 되돌린다 (money-10)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { applyCell } from '../src/lib/sheet.ts';
import { validateTx } from '../src/lib/validate.ts';
import { buildLedger } from '../src/lib/ledger.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 멤버십', kind: 'point', unit: 'P', rate: 1, stores: ['CU'], storeRate: 0.01 },
    { id: 'pt', name: '카드 포인트', kind: 'point', rate: 1 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31, earn: { pt: 0.01 } },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'main' },
  ],
});
const REFUSE = { error: '나눠 낸 결제는 자세히 편집에서 고쳐요' };
const errors = (t) => validateTx(cfg, t).filter((i) => i.level === 'error').map((i) => i.message);
// 10,000 = 포인트 3,000 + 카드 7,000, 적립은 규칙대로 (카드 7,000 의 1% · 가게 규칙 7,000 의 1%)
const split = { id: 's1', date: '2026-12-20 10:00', amount: 10000, store: 'CU', cat: '간식', pay: { 'cvs-pt': 3000, 'card-a': 7000 }, earn: { pt: 70, 'cvs-pt': 70 } };

test('applyCell: 나눠 낸 결제의 금액을 고치면 차액을 마지막 카드·계좌 몫에 (포인트 몫은 그대로)', () => {
  const r = applyCell(cfg, split, 'amount', '12000');
  assert.deepEqual(r.tx.pay, { 'cvs-pt': 3000, 'card-a': 9000 }, '예전: 금액만 바뀌고 카드 몫은 7,000');
  assert.deepEqual(errors(r.tx), []);
  assert.deepEqual(r.tx.earn, { pt: 90, 'cvs-pt': 90 }, '규칙대로였던 적립은 새 몫으로 다시 계산');
  const L = buildLedger(cfg, [{ id: 'b', type: 'balance', date: '2026-12-01', account: 'main', balance: 100000 }, { id: 'p', type: 'balance', date: '2026-12-01', account: 'cvs-pt', balance: 5000 }, r.tx], '2026-12-21 09:00');
  assert.equal(L.cards.get('card-a').outstanding, 9000);
  // 목록 모양, 줄이기
  const list = applyCell(cfg, { ...split, pay: [{ method: 'card-a', amount: 7000 }, { method: 'cvs-pt', amount: 3000 }] }, 'amount', '8000');
  assert.deepEqual(list.tx.pay, [{ method: 'card-a', amount: 5000 }, { method: 'cvs-pt', amount: 3000 }]);
  // amt 로 적은 항목
  const amt = applyCell(cfg, { ...split, pay: [{ m: 'cvs-pt', amt: 3000 }, { m: 'check', amt: 7000 }] }, 'amount', '9000');
  assert.deepEqual(amt.tx.pay, [{ m: 'cvs-pt', amt: 3000 }, { m: 'check', amount: 6000 }]);
  assert.deepEqual(errors(amt.tx), []);
});

test('applyCell: 나머지(빈 칸)가 있으면 나머지가 차액을 받는다', () => {
  const open = { ...split, pay: { 'cvs-pt': 3000, 'card-a': null } };
  const r = applyCell(cfg, open, 'amount', '12000');
  assert.deepEqual(r.tx.pay, { 'cvs-pt': 3000, 'card-a': null });
  assert.equal(r.tx.amount, 12000);
  assert.deepEqual(errors(r.tx), []);
  assert.deepEqual(applyCell(cfg, open, 'amount', '3000'), REFUSE, '나머지가 0원이 된다');
  assert.deepEqual(applyCell(cfg, open, 'amount', '2000'), REFUSE, '나머지가 음수');
});

test('applyCell: 카드·계좌 몫이 0원 이하가 되거나 포인트로만 냈으면 자세히 편집으로', () => {
  assert.deepEqual(applyCell(cfg, split, 'amount', '3000'), REFUSE);
  assert.deepEqual(applyCell(cfg, split, 'amount', '1000'), REFUSE);
  assert.deepEqual(applyCell(cfg, { ...split, pay: { 'cvs-pt': 3000, pt: 7000 }, earn: undefined }, 'amount', '12000'), REFUSE);
  assert.deepEqual(applyCell(cfg, split, 'amount', '10000'), { unchanged: true });
  assert.equal(applyCell(cfg, split, 'memo', '메모').tx.memo, '메모', '다른 칸은 그대로 고친다');
});

test('applyCell: 나눠 낸 환불 — 나머지는 환불 금액과 같은 부호여야 한다', () => {
  // 30,000 = 포인트 3,000 + 카드 27,000 의 환불
  const refund = { id: 'r', date: '2026-12-20 10:00', amount: -30000, store: 'CU', refundOf: 'o', pay: { 'cvs-pt': -3000, 'card-a': null } };
  const ok = applyCell(cfg, refund, 'amount', '-20000');
  assert.deepEqual(ok.tx.pay, refund.pay);
  assert.deepEqual(errors(ok.tx), []);
  assert.deepEqual(applyCell(cfg, refund, 'amount', '-2000'), REFUSE, '카드에 1,000원을 청구하게 된다');
  const fixed = { ...refund, pay: { 'cvs-pt': -3000, 'card-a': -27000 } };
  assert.deepEqual(applyCell(cfg, fixed, 'amount', '-20000').tx.pay, { 'cvs-pt': -3000, 'card-a': -17000 });
  assert.deepEqual(applyCell(cfg, fixed, 'amount', '-3000'), REFUSE);
});

test('applyCell: 환불의 적립 되돌리기 — 원래 결제(orig)를 주면 규칙대로였던 되돌리기를 새 금액 비율로', () => {
  const orig = { id: 'o', date: '2026-12-01 10:00', amount: 100000, pay: 'card-a', earn: { pt: 1000 } };
  const refund = { id: 'r1', date: '2026-12-20 10:00', amount: -100000, store: 'X', pay: 'card-a', refundOf: 'o', earn: { pt: -1000 } };
  assert.deepEqual(applyCell(cfg, refund, 'amount', '-50000', { orig }).tx.earn, { pt: -500 });
  assert.deepEqual(applyCell(cfg, refund, 'amount', '-50000').tx.earn, { pt: -1000 }, '원래 결제를 모르면 그대로');
  assert.deepEqual(applyCell(cfg, { ...refund, earn: { pt: -999 } }, 'amount', '-50000', { orig }).tx.earn, { pt: -999 }, '직접 고친 되돌리기는 그대로');
  assert.deepEqual(applyCell(cfg, { ...refund, earn: { '카드 포인트': -1000 } }, 'amount', '-50000', { orig }).tx.earn, { pt: -500 }, '포인트 이름으로 적어도');
  const partial = { ...refund, amount: -30000, earn: { pt: -300 } };
  assert.deepEqual(applyCell(cfg, partial, 'amount', '-100000', { orig }).tx.earn, { pt: -1000 });
  assert.equal(applyCell(cfg, { ...refund, earn: undefined }, 'amount', '-50000', { orig: { ...orig, earn: undefined } }).tx.earn, undefined);
});

test('applyCell: 날짜를 읽을 수 없는 줄(날짜 확인 필요)은 연·월도 읽을 수 없으면 새 줄처럼 오늘 기준으로 읽고, 잘못된 시각은 남기지 않는다 (money-5)', () => {
  const now = '2026-12-21 19:00';
  const date = (d, v) => {
    const r = applyCell(cfg, { id: 'a', date: d, amount: 1000, store: 's' }, 'date', v, { now });
    return r.tx ? r.tx.date : r.error;
  };
  // 예전에는 줄의 날짜 글자('12/1')를 연도로 써서 오류 글이 권하는 '12-17'·'17'도 읽지 못했다
  assert.equal(date('12/17', '12-17'), '2026-12-17');
  assert.equal(date('12/17', '17'), '2026-12-17', '일만 적으면 이번 달');
  assert.equal(date('12/17', '12-17 12:30'), '2026-12-17 12:30');
  assert.equal(date('12/17', '어제'), '2026-12-20');
  assert.equal(date('abc', '1-5'), '2027-01-05', '연도 없는 날짜는 새 줄과 같은 규칙 (2개월 안의 예정은 다음 해)');
  assert.equal(date('17', '12-17'), '2026-12-17', "예전: '17-12-17'");
  assert.equal(date('2026-13-01', '17'), '2026-12-17');
  assert.equal(date('2026-12-05 25:00', '12-17'), '2026-12-17', '잘못된 시각(25:00)은 남기지 않는다');
  assert.equal(date('2026-12-05 25:00', '12-17 08:10'), '2026-12-17 08:10');
  assert.equal(date(undefined, '12-17'), '2026-12-17', '날짜가 없는 줄');
  // 연·월은 읽을 수 있으면(날·시각만 틀렸거나 / . 로 적은 날짜) 예전처럼 그 줄의 연·월 기준
  assert.equal(date('2025-02-29', '28'), '2025-02-28', '없는 날');
  assert.equal(date('2025-02-29 10:00', '3-1'), '2025-03-01');
  assert.equal(date('2025/03/02', '17'), '2025-03-17');
  assert.equal(date('2026-12-32', '17'), '2026-12-17');
  // 줄의 날짜를 통째로 읽을 수 있으면 날짜만 바꿀 때 그 시각은 그대로
  assert.equal(date('2026/12/17 12:30', '12-18'), '2026-12-18 12:30');
  assert.equal(date('12/17 12:30', '18'), '2026-12-18 12:30');
  // 읽을 수 있는 날짜의 줄은 예전처럼 그 줄의 연·월, 날짜만 바꾸면 시각은 그대로
  assert.equal(date('2025-03-02 08:00', '17'), '2025-03-17 08:00');
  assert.equal(date('2025-03-02 08:00', '3-17'), '2025-03-17 08:00');
  assert.equal(date('2026-12-17 12:47', '어제'), '2026-12-20 12:47');
  assert.equal(date('12/17', '12-40'), '날짜를 읽을 수 없어요 (예: 12-17 12:30, 17, 어제)');
});

test('applyCell: 나눠 낸 결제의 부호를 바꾸면 그대로 남는 몫의 부호가 맞지 않아 자세히 편집으로 (money-4)', () => {
  // 예전: 10,000 (포인트 3,000 + 카드) 을 -10000 으로 고치면 포인트 3,000 은 그대로 쓰고 카드에 13,000 을 돌려받는 것으로 저장됐다
  assert.deepEqual(applyCell(cfg, { ...split, pay: { 'cvs-pt': 3000, 'card-a': null } }, 'amount', '-10000'), REFUSE, '나머지');
  assert.deepEqual(applyCell(cfg, split, 'amount', '-10000'), REFUSE, '카드 몫');
  assert.deepEqual(applyCell(cfg, { ...split, pay: [{ method: 'cvs-pt', amount: 3000 }, { method: 'card-a' }] }, 'amount', '-10000'), REFUSE, '목록 모양');
  // 환불을 결제(양수)로 바꿀 때도
  const refund = { id: 'r', date: '2026-12-20 10:00', amount: -30000, store: 'CU', refundOf: 'o', pay: { 'cvs-pt': -3000, 'card-a': null } };
  assert.deepEqual(applyCell(cfg, refund, 'amount', '30000'), REFUSE);
  assert.deepEqual(applyCell(cfg, { ...refund, pay: { 'cvs-pt': -3000, 'card-a': -27000 } }, 'amount', '30000'), REFUSE);
  // 0원 몫은 부호가 없다
  const zero = applyCell(cfg, { ...split, pay: { 'cvs-pt': 0, 'card-a': null }, earn: undefined }, 'amount', '-10000');
  assert.deepEqual(zero.tx?.pay, { 'cvs-pt': 0, 'card-a': null }, JSON.stringify(zero));
  // 차액을 받는 카드 몫은 새 금액으로 본다: 부호가 어긋나 있던 몫도 새 총액과 맞으면 고칠 수 있다
  const mixed = applyCell(cfg, { ...split, amount: 2000, pay: { 'cvs-pt': 3000, 'card-a': -1000 }, earn: undefined }, 'amount', '5000');
  assert.deepEqual(mixed.tx?.pay, { 'cvs-pt': 3000, 'card-a': 2000 }, JSON.stringify(mixed));
});
