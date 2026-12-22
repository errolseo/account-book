// @ts-nocheck — 가게·내역으로 분류·결제수단 추측 (ledger-analytics#8)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { inferTx, lastPay, mainPayRef } from '../src/lib/infer.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 멤버십', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main' },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'main' },
    { id: 'pay-a', name: '간편결제 A', kind: 'pay', via: 'card-a' },
  ],
});
const H = [
  { id: 'c1', date: '2026-12-01 08:10', store: 'CU', cat: '간식', amount: 1500, pay: 'check' },
  { id: 'c2', date: '2026-12-05 08:20', store: 'CU', cat: '간식', amount: 2500, pay: 'check' },
  { id: 'c3', date: '2026-12-10 21:00', store: 'CU', cat: '아침', amount: 3000, pay: 'card-a' },
  { id: 's1', date: '2026-11-20 10:00', store: '스타벅스', cat: '음료', amount: 4500, pay: 'pay-a' },
  { id: 's2', date: '2026-11-21 10:00', store: '스타벅스 역삼점', cat: '음료', amount: 5000, pay: 'pay-a' },
  { id: 'k1', date: '2026-12-03', store: '쿠팡', cat: '식품', amount: 23000, pay: 'card-a' },
  { id: 'k2', date: '2026-12-04', store: '쿠팡', cat: '구독', amount: 7890, pay: 'card-a' },
  { id: 'k3', date: '2026-11-04', store: '쿠팡', cat: '구독', amount: 7890, pay: 'card-a' },
  { id: 'k4', date: '2026-12-08', store: '쿠팡', cat: '생활용품', amount: 15000, pay: 'card-a' },
  { id: 'w1', date: '2026-12-10', type: 'income', store: '회사', cat: '급여', amount: 3000000, to: 'main' },
  { id: 'b1', date: '2026-12-11 08:00', item: '버스', cat: '대중교통', amount: 1450, pay: 'check' },
  { id: 'b2', date: '2026-12-12 08:00', item: '버스', cat: '대중교통', amount: 1450, pay: 'check' },
  { id: 't1', date: '2026-12-15', type: 'transfer', store: 'CU', amount: 9000, from: 'main', to: 'cvs-pt' },
];

test('inferTx: 같은 가게의 최근 기록에서 가장 많이 쓴 분류·결제수단 (가장 최근 1건이 아니라)', () => {
  assert.deepEqual(inferTx(cfg, H, { store: 'CU' }), { store: 'CU', cat: '간식', pay: 'check', confidence: 'high' });
  // 지점 이름·(주)·대소문자·띄어쓰기가 달라도 같은 가게 (normStore)
  assert.deepEqual(inferTx(cfg, H, { store: 'cu 역삼점' }), { store: 'CU', cat: '간식', pay: 'check', confidence: 'high' });
  assert.deepEqual(inferTx(cfg, H, { store: '스타벅스 역삼점' }), { store: '스타벅스 역삼점', cat: '음료', pay: 'pay-a', confidence: 'high' }, '내가 쓴 표기면 그대로');
  assert.deepEqual(inferTx(cfg, H, { raw: '(주)스타벅스' }), { store: '스타벅스 역삼점', cat: '음료', pay: 'pay-a', confidence: 'high' }, '표기가 갈리면 가장 최근 표기');
});

test('inferTx: 정규화한 이름 → 비슷한 이름 순으로 가게를 찾고, 받은 가게 이름(store)을 원문(raw)보다 먼저 본다', () => {
  assert.deepEqual(inferTx(cfg, H, { raw: '㈜ CU 역삼점' }), { store: 'CU', cat: '간식', pay: 'check', confidence: 'high' }, '원문도 정규화한 이름으로');
  assert.deepEqual(inferTx(cfg, H, { raw: 'CU 역삼', store: '스타벅스' }), { store: '스타벅스', cat: '음료', pay: 'pay-a', confidence: 'high' }, '받은 가게 이름이 먼저');
  assert.deepEqual(inferTx(cfg, H, { raw: '스타벅스코리아' }), { store: '스타벅스 역삼점', cat: '음료', pay: 'pay-a', confidence: 'low' }, '포함 관계는 낮은 확신');
  assert.deepEqual(inferTx(cfg, H, { raw: 'STARBUCKS' }), { confidence: 'none' });
  assert.deepEqual(inferTx(cfg, H, { store: '새가게' }), { store: '새가게', confidence: 'none' });
  assert.deepEqual(inferTx(cfg, H, { raw: '(주)비지에프리테일' }), { confidence: 'none' }, '기록에 없는 원문은 가게 이름으로 돌려주지 않는다 (부르는 쪽이 원문을 쓴다)');
});

test('inferTx: 같은 금액의 기록이 있으면 그쪽 분류 (정기 결제), 표가 갈리면 가장 최근', () => {
  assert.deepEqual(inferTx(cfg, H, { store: '쿠팡', amount: 7890 }), { store: '쿠팡', cat: '구독', pay: 'card-a', confidence: 'high' });
  // 식품 1·구독 2·생활용품 1 → 구독이 가장 많지만 과반은 아님
  assert.deepEqual(inferTx(cfg, H, { store: '쿠팡', amount: 12000 }), { store: '쿠팡', cat: '구독', pay: 'card-a', confidence: 'low' });
  const tie = [
    { id: 'x1', date: '2026-12-01', store: '김밥집', cat: '외식', pay: 'card-a' },
    { id: 'x2', date: '2026-12-02', store: '김밥집', cat: '회사', pay: 'check' },
  ];
  assert.deepEqual(inferTx(cfg, tie, { store: '김밥집' }), { store: '김밥집', cat: '회사', pay: 'check', confidence: 'low' });
});

test('inferTx: 최근 10건만 본다', () => {
  const old = Array.from({ length: 7 }, (_, i) => ({ id: `o${i}`, date: `2026-01-0${i + 1}`, store: '김밥집', cat: '외식', pay: 'card-a' }));
  const recent = Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, date: `2026-12-0${i + 1}`, store: '김밥집', cat: '회사', pay: 'check' }));
  // 12건 전체로는 외식 7 : 회사 5, 최근 10건으로는 5 : 5 → 가장 최근인 회사
  assert.equal(inferTx(cfg, [...old, ...recent], { store: '김밥집' }).cat, '회사');
  assert.equal(inferTx(cfg, [...old, ...recent], { store: '김밥집' }).pay, 'check');
});

test('inferTx: 유형 — 수입이면 입금 계좌, 유형을 안 주면 그 가게의 최근 기록을 따른다', () => {
  assert.deepEqual(inferTx(cfg, H, { store: '회사', type: 'income' }), { store: '회사', cat: '급여', pay: 'main', confidence: 'low' });
  assert.deepEqual(inferTx(cfg, H, { store: '회사' }), { store: '회사', cat: '급여', pay: 'main', confidence: 'low' });
  assert.deepEqual(inferTx(cfg, H, { store: '회사', type: 'expense' }), { store: '회사', confidence: 'none' });
  assert.deepEqual(inferTx(cfg, H, { store: 'CU', type: 'income' }), { store: 'CU', confidence: 'none' }, '이체 등 다른 유형은 보지 않는다');
});

test('inferTx: 가게가 없으면 같은 내역의 기록', () => {
  assert.deepEqual(inferTx(cfg, H, { item: ' 버스 ' }), { cat: '대중교통', pay: 'check', confidence: 'low' });
  assert.deepEqual(inferTx(cfg, H, { item: '택시' }), { confidence: 'none' });
  assert.deepEqual(inferTx(cfg, [], { store: 'CU' }), { store: 'CU', confidence: 'none' });
});

test('mainPayRef / lastPay: 나눠 냈으면 포인트가 아닌 결제수단, 없으면 가장 최근 결제수단', () => {
  const split = { id: 'p1', date: '2026-12-20', store: 'CU', cat: '간식', amount: 1700, pay: [{ method: 'cvs-pt', amount: 1600 }, { method: 'check', amount: 100 }] };
  assert.equal(mainPayRef(cfg, split), 'check');
  assert.equal(mainPayRef(cfg, { id: 'p2', pay: [{ method: 'cvs-pt', amount: 1600 }] }), 'cvs-pt');
  assert.equal(mainPayRef(cfg, H[9]), 'main');
  assert.equal(mainPayRef(cfg, { id: 'p3' }), '');
  assert.equal(inferTx(cfg, [...H, split, { ...split, id: 'p0', date: '2026-12-19' }], { store: 'CU' }).pay, 'check');
  assert.equal(lastPay(cfg, H), 'check', '가장 최근 지출(12-12 b2). 12-15 의 이체는 지출이 아니다');
  assert.equal(lastPay(cfg, H, 'income'), 'main');
  assert.equal(lastPay(cfg, []), '');
});
