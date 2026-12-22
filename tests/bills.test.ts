// @ts-nocheck — 카드 청구액(bill): 신용카드에만 (money-6), 날짜는 결제일 (tools-7), 앞날의 청구액은 확인 필요가 아니다 (money-13),
// '마감한 달' 결제의 이용기간 설명 (money-14)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger, isCreditCard, billDueGap, cycleText, cycleOf } from '../src/lib/ledger.ts';
import { validateTx } from '../src/lib/validate.ts';
import { checkItems } from '../src/lib/checks.ts';

const NOW = '2026-12-21 09:00';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'bank', name: '통장', kind: 'bank' }],
  cards: [
    { id: 'cc', name: '신용카드', kind: 'credit', account: 'bank', payDay: 14, closeDay: 31 }, // 한 달 사용분 → 다음 달 14일
    { id: 'plain', name: '종류 없는 카드', account: 'bank', payDay: 25, closeDay: 11, payMonthOffset: 0 }, // 마감한 달 25일
    { id: 'nopay', name: '결제일 없는 카드', kind: 'credit', account: 'bank' },
    { id: 'chk', name: '체크카드', kind: 'debit', account: 'bank' },
    { id: 'npay', name: '네이버페이', kind: 'pay', via: 'chk' },
  ],
});
const bill = (o) => ({ id: 'bill', type: 'bill', date: '2026-12-14', card: 'cc', amount: 30000, ...o });
const issuesOf = (t, c = cfg) => validateTx(c, t).map((i) => `${i.level}|${i.field}|${i.message}`);

/* ---------- 청구액은 신용카드에만 (money-6) ---------- */
test('isCreditCard: 종류가 credit 이거나 비어 있는 카드만', () => {
  const card = (id) => cfg.cards.find((c) => c.id === id);
  assert.equal(isCreditCard(card('cc')), true);
  assert.equal(isCreditCard(card('plain')), true, '종류를 적지 않은 카드는 신용카드로 읽는다');
  assert.equal(isCreditCard(card('chk')), false);
  assert.equal(isCreditCard(card('npay')), false);
  assert.equal(isCreditCard(null), false);
  assert.equal(isCreditCard(undefined), false);
});

test('validateTx: 체크카드·간편결제의 청구액은 오류', () => {
  const msg = 'error|card|청구액(bill)은 신용카드에만 적습니다';
  assert.deepEqual(issuesOf(bill({ card: 'chk' })), [msg]);
  assert.deepEqual(issuesOf(bill({ card: '네이버페이' })), [msg], '이름으로 적어도');
  assert.deepEqual(issuesOf(bill({ card: 'cc' })), []);
  assert.deepEqual(issuesOf(bill({ card: 'plain', date: '2026-12-25' })), []);
  assert.deepEqual(issuesOf(bill({ card: 'bank' })), ['warn|card|알 수 없는 카드: bank'], '계좌는 예전처럼 모르는 카드');
});

test('buildLedger: 신용카드가 아닌 카드의 청구액은 계산에서 빼고 문제로 알린다 (연결 계좌에서 두 번 빠지지 않는다)', () => {
  const txs = [
    { id: 'b0', type: 'balance', date: '2026-11-01', account: 'bank', balance: 500000 },
    { id: 'a', date: '2026-11-10 10:00', amount: 30000, pay: 'chk' },
    bill({ card: 'chk', date: '2026-12-10' }),
  ];
  const L = buildLedger(cfg, txs, NOW);
  assert.equal(L.accounts.get('bank').current, 470000, '체크카드 결제는 쓸 때 이미 빠졌다');
  assert.deepEqual(L.cards.get('chk').statements, []);
  assert.deepEqual(L.issues.map((i) => [i.tx?.id, i.message]), [['bill', '청구액(bill)은 신용카드에만 적습니다']]);
  const P = buildLedger(cfg, [txs[0], bill({ card: 'npay', date: '2026-12-10' })], NOW);
  assert.equal(P.accounts.get('bank').current, 500000);
  assert.deepEqual(P.issues.map((i) => i.message), ['청구액(bill)은 신용카드에만 적습니다'], '간편결제도 말없이 버리지 않는다');
  // 신용카드의 청구액은 그대로
  const C = buildLedger(cfg, [txs[0], { id: 'c', date: '2026-11-10 10:00', amount: 30000, pay: 'cc' }, bill({ amount: 31000 })], NOW);
  assert.equal(C.accounts.get('bank').current, 469000);
  assert.deepEqual(C.issues, []);
});

/* ---------- 청구액의 날짜는 결제일 (tools-7) ---------- */
test('billDueGap: 날짜 − 계산한 결제일 (뒤면 양수), 창(4일 전~10일 뒤) 안의 결제일 먼저, 없으면 가장 가까운 것', () => {
  assert.deepEqual(billDueGap(cfg, bill({ date: '2026-12-05' })), { gap: -9, due: '2026-12-14' }, '명세서 메일 날짜');
  assert.deepEqual(billDueGap(cfg, bill({ date: '2026-12-14' })), { gap: 0, due: '2026-12-14' });
  assert.deepEqual(billDueGap(cfg, bill({ date: '2026-12-16 09:00' })), { gap: 2, due: '2026-12-14' });
  assert.deepEqual(billDueGap(cfg, bill({ date: '2026-12-30' })), { gap: -15, due: '2027-01-14' }, '다음 달 결제일이 더 가깝다');
  assert.deepEqual(billDueGap(cfg, bill({ date: '2026-12-23' })), { gap: 9, due: '2026-12-14' }, '설·추석으로 밀린 결제일 (다음 달 결제일이 더 가까워도 창 안의 것)');
  assert.deepEqual(billDueGap(cfg, bill({ card: '종류 없는 카드', date: '2026-12-21' })), { gap: -4, due: '2026-12-25' }, '이름으로, 마감한 달 결제');
  assert.deepEqual(billDueGap(cfg, bill({ card: 'plain', date: '2027-01-31' })), { gap: 6, due: '2027-01-25' });
  assert.equal(billDueGap(cfg, bill({ card: 'nopay' })), null, '결제일이 없으면 모른다');
  assert.equal(billDueGap(cfg, bill({ card: '모르는 카드' })), null);
  assert.equal(billDueGap(cfg, bill({ date: '2026-13-01' })), null);
  assert.equal(billDueGap(cfg, { id: 'e', date: '2026-12-05', amount: 1000, pay: 'cc' }), null, '청구액이 아닌 문서');
});

test('validateTx: 결제일 4일 전보다 이르거나 10일 뒤보다 늦은 청구액은 주의 (휴일은 결제일을 늦추기만 한다)', () => {
  assert.deepEqual(issuesOf(bill({ date: '2026-12-05' })), ['warn|date|카드 청구액의 날짜는 결제일입니다: 계산한 결제일 2026-12-14과 9일 다릅니다']);
  assert.deepEqual(issuesOf(bill({ date: '2026-12-18' })), [], '휴일로 밀린 결제일');
  assert.deepEqual(issuesOf(bill({ date: '2026-12-21' })), [], '설·추석으로 7일 밀린 결제일');
  assert.deepEqual(issuesOf(bill({ date: '2026-12-25' })), ['warn|date|카드 청구액의 날짜는 결제일입니다: 계산한 결제일 2026-12-14과 11일 다릅니다']);
  assert.deepEqual(issuesOf(bill({ date: '2026-12-09' })), ['warn|date|카드 청구액의 날짜는 결제일입니다: 계산한 결제일 2026-12-14과 5일 다릅니다'], '결제일보다 앞은 4일까지');
  assert.deepEqual(issuesOf(bill({ date: '2026-12-10' })), []);
  assert.deepEqual(issuesOf(bill({ card: 'nopay', date: '2026-12-05' })), []);
  assert.deepEqual(issuesOf(bill({ card: 'chk', date: '2026-12-05' })), ['error|card|청구액(bill)은 신용카드에만 적습니다'], '체크카드는 결제일을 따지지 않는다');
});

/* ---------- 앞날의 청구액 (money-13) ---------- */
test('checkItems: 청구액의 날짜(결제일)가 오늘 뒤여도 확인 필요에 올리지 않는다', () => {
  const txs = [
    { id: 'a', date: '2026-12-05 10:00', amount: 50000, pay: 'cc' },
    bill({ id: 'next', date: '2027-01-14', amount: 51000 }),
  ];
  assert.deepEqual(checkItems(cfg, txs, buildLedger(cfg, txs, '2026-12-21 19:00')), []);
});

/* ---------- '마감한 달' 결제의 이용기간 설명 (money-14) ---------- */
test('cycleText: 결제일이 마감일 이전이라 다음 달로 밀리면 밀린 대로 설명한다', () => {
  const c = (closeDay, payDay, payMonthOffset) => ({ id: 'c', name: 'c', kind: 'credit', closeDay, payDay, payMonthOffset });
  assert.equal(cycleText(c(25, 5, 0)), '2개월 전 26일 ~ 전월 25일 사용분 → 5일 결제');
  assert.equal(cycleText(c(31, 25, 0)), '전월 1일 ~ 전월 말일 사용분 → 25일 결제');
  assert.equal(cycleText(c(25, 25, 0)), '2개월 전 26일 ~ 전월 25일 사용분 → 25일 결제', '같은 날도 마감 뒤라 다음 달');
  // 그대로인 설정
  assert.equal(cycleText(c(11, 25, 0)), '전월 12일 ~ 당월 11일 사용분 → 25일 결제');
  assert.equal(cycleText(c(31, 14, 1)), '전월 1일 ~ 전월 말일 사용분 → 14일 결제');
  assert.equal(cycleText(c(25, 5, 1)), '2개월 전 26일 ~ 전월 25일 사용분 → 5일 결제');
  // 계산한 주기와 같은 설명: 12/20 사용분은 11/26 ~ 12/25 이용기간, 1/5 결제
  const cyc = cycleOf(c(25, 5, 0), '2026-12-20');
  assert.deepEqual([cyc.start, cyc.close, cyc.due], ['2026-11-26', '2026-12-25', '2027-01-05']);
});
