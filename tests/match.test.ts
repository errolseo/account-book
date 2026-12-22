// @ts-nocheck — 같은 거래 찾기: 붙여넣은 줄이 이미 있는 내역과 같아 보이는지 (ledger-analytics#2, tx-ui#3)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { findMatches, matchEach } from '../src/lib/match.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank', aliases: ['KB국민'] },
    { id: 'living', name: '생활비 통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 멤버십', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', aliases: ['신한카드'] },
    { id: 'card-b', name: '신용카드 B', kind: 'credit', account: 'main' },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'living' },
    { id: 'pay-a', name: '간편결제 A', kind: 'pay', via: 'card-a' },
  ],
});

const E = [
  { id: 'm1', date: '2026-12-17', store: '스타벅스', cat: '음료', amount: 4500, pay: 'card-a' },
  { id: 'm2', date: '2026-12-17 12:10', store: 'CU', cat: '간식', amount: 3000, pay: 'card-a' },
  { id: 'm3', date: '2026-12-16 08:05', item: '버스', cat: '대중교통', amount: 1450, pay: 'check' },
  { id: 'm4', date: '2026-12-15', store: 'GS25', cat: '간식', amount: 10000, pay: [{ method: 'cvs-pt', amount: 1800 }, { method: 'card-a', amount: 8200 }] },
  { id: 'm5', date: '2026-12-17', store: '이마트', cat: '식품', amount: 4500, pay: 'card-b' },
  { id: 'm6', date: '2026-12-17', type: 'transfer', amount: 4500, from: 'main', to: 'living' },
  { id: 'm7', date: '2026-12-10', type: 'income', cat: '급여', amount: 3000000, to: 'main' },
  { id: 'k1', date: '2026-12-17 08:42', store: '스타벅스', amount: 4500, pay: 'card-a' },
];
const ids = (hits) => hits.map((h) => h.id);
/** 붙여넣은 줄 */
const row = (o) => ({ id: 'c', date: '2026-12-17 08:42', amount: 4500, pay: 'card-a', ...o });

test('findMatches: 시각·지점명이 달라도 같은 거래 (날짜만 적은 기록 ↔ 시각이 있는 줄)', () => {
  const hits = findMatches(cfg, E, row({ store: '스타벅스 역삼역점' }));
  assert.deepEqual(ids(hits), ['k1', 'm1'], '같은 시각의 기록이 먼저, 이마트(다른 카드)·이체는 빠진다');
  assert.ok(hits[0].score > hits[1].score);
  assert.deepEqual(hits[0].reasons, ['금액 같음', '같은 날', '시각 비슷함', '같은 결제수단', '가게 같음']);
  assert.deepEqual(hits[1].reasons, ['금액 같음', '같은 날', '같은 결제수단', '가게 같음']);
});

test('findMatches: 날짜는 하루까지. 점수가 같으면 기존 내역 순서', () => {
  assert.deepEqual(ids(findMatches(cfg, E, row({ date: '2026-12-18 23:59', store: '스타벅스' }))), ['m1', 'k1']);
  assert.ok(findMatches(cfg, E, row({ date: '2026-12-18 23:59', store: '스타벅스' }))[0].reasons.includes('하루 차이'));
  assert.deepEqual(ids(findMatches(cfg, E, row({ date: '2026-12-19', store: '스타벅스' }))), []);
});

test('findMatches: 금액은 합계 또는 같은 카드의 몫', () => {
  const hits = findMatches(cfg, E, row({ date: '2026-12-15 19:00', store: 'GS25 역삼점', amount: 8200 }));
  assert.deepEqual(ids(hits), ['m4']);
  assert.equal(hits[0].reasons[0], '나눠 낸 카드 몫과 금액 같음');
  assert.deepEqual(ids(findMatches(cfg, E, row({ date: '2026-12-15', store: 'GS25', amount: 1800, pay: 'card-a' }))), [], '포인트 몫은 카드 몫이 아니다');
  assert.deepEqual(ids(findMatches(cfg, E, row({ store: '스타벅스', amount: 4600 }))), []);
});

test('findMatches: 결제수단 — 같은 카드·계좌로 이어지거나 한쪽이 비었을 때만', () => {
  // 간편결제 A 는 카드 A 를 거친다. 별칭('신한카드')도 같은 카드
  assert.deepEqual(ids(findMatches(cfg, E, row({ store: '스타벅스', pay: 'pay-a' }))), ['k1', 'm1']);
  assert.deepEqual(ids(findMatches(cfg, E, row({ store: '스타벅스', pay: '신한카드' }))), ['k1', 'm1']);
  // 결제수단을 모르는 줄(결제수단 열이 없는 붙여넣기 등)은 결제수단 없이 비교
  assert.deepEqual(ids(findMatches(cfg, E, row({ store: '스타벅스', pay: undefined }))), ['k1', 'm1']);
  assert.deepEqual(ids(findMatches(cfg, E, row({ store: '이마트', pay: undefined }))), ['m5']);
  // 같은 결제 계좌를 쓰는 다른 신용카드는 다른 결제수단
  assert.deepEqual(ids(findMatches(cfg, E, row({ store: '스타벅스', pay: 'card-b' }))), []);
  // 체크카드 지출 ↔ 그 계좌의 출금 (신용카드는 사용일에 계좌에서 빠지지 않는다)
  assert.deepEqual(ids(findMatches(cfg, E, row({ date: '2026-12-16 08:06', amount: 1450, pay: 'living', store: undefined }))), ['m3']);
  assert.deepEqual(ids(findMatches(cfg, E, row({ pay: 'main', store: '스타벅스' }))), []);
});

test('findMatches: 가게 — 지점명·비슷한 이름은 같은 가게, 이름이 다르면 다른 거래, 한쪽이 비었으면 가게로 판단하지 않는다', () => {
  const near = findMatches(cfg, E, row({ store: '스타벅스코리아' }));
  assert.deepEqual(ids(near), ['k1', 'm1']);
  assert.ok(near[1].reasons.includes('가게 이름 비슷함'));
  assert.deepEqual(ids(findMatches(cfg, E, row({ date: '2026-12-17 12:09', amount: 3000, store: '비지에프리테일' }))), [], 'CU 와 다른 이름');
  assert.deepEqual(ids(findMatches(cfg, E, row({ date: '2026-12-17 12:09', amount: 3000, store: undefined }))), ['m2']);
  assert.deepEqual(ids(findMatches(cfg, E, row({ date: '2026-12-16', amount: 1450, pay: 'check', store: '티머니' }))), ['m3']);
});

test('findMatches: 후보는 같은 종류(지출·수입·이체)이고 자기 자신은 빠진다', () => {
  assert.deepEqual(ids(findMatches(cfg, E, { ...E[0] })), ['k1']);
  assert.deepEqual(ids(findMatches(cfg, E, { id: 'i', date: '2026-12-10 09:00', type: 'income', amount: 3000000, to: 'main' })), ['m7']);
  assert.deepEqual(ids(findMatches(cfg, E, { id: 'i', date: '2026-12-10', type: 'income', amount: 3000000, to: 'living' })), []);
  assert.deepEqual(ids(findMatches(cfg, E, { id: 't', date: '2026-12-17', type: 'transfer', amount: 4500, from: 'main', to: 'living' })), ['m6']);
  assert.deepEqual(ids(findMatches(cfg, E, { id: 't', date: '2026-12-17', type: 'transfer', amount: 4500, from: 'main', to: 'card-a' })), [], '받는 곳이 다른 이체');
  assert.deepEqual(ids(findMatches(cfg, E, row({ store: '스타벅스', amount: -4500 }))), []);
});

test('findMatches: 이체는 같은 보내는 곳·받는 곳·금액, 하루 안. 청구액은 같은 카드 10일 안 (휴일로 밀린 결제일)', () => {
  const t1 = { id: 't1', type: 'transfer', date: '2026-12-14 09:00', amount: 300000, from: 'main', to: 'card-a' };
  const tr = (o = {}) => ({ id: 'c', type: 'transfer', date: '2026-12-14 09:01', amount: 300000, from: 'KB국민', to: '신한카드', ...o });
  const hits = findMatches(cfg, [t1], tr());
  assert.deepEqual(ids(hits), ['t1']);
  assert.deepEqual(hits[0].reasons, ['금액 같음', '같은 날', '시각 비슷함', '보내는 곳·받는 곳 같음']);
  assert.deepEqual(findMatches(cfg, [t1], tr({ to: 'card-b' })), []);
  assert.deepEqual(findMatches(cfg, [t1], tr({ amount: 300001 })), []);
  assert.deepEqual(findMatches(cfg, [t1], tr({ date: '2026-12-16' })), []);
  assert.deepEqual(findMatches(cfg, [{ ...t1, type: 'expense', pay: 'main' }], tr()), [], '지출과는 비교하지 않는다');

  const b1 = { id: 'b1', type: 'bill', date: '2026-12-14', amount: 41000, card: 'card-a' };
  const bill = (o = {}) => ({ id: 'c', type: 'bill', date: '2026-12-15', amount: 41000, card: '신한카드', ...o });
  const bh = findMatches(cfg, [b1], bill());
  assert.deepEqual(ids(bh), ['b1']);
  assert.deepEqual(bh[0].reasons, ['같은 카드의 청구액', '금액 같음', '하루 차이']);
  assert.deepEqual(findMatches(cfg, [b1], bill({ amount: 40000, date: '2026-12-18' }))[0].reasons, ['같은 카드의 청구액', '4일 차이']);
  assert.deepEqual(ids(findMatches(cfg, [b1], bill({ date: '2026-12-21' }))), ['b1'], '설·추석으로 7일 밀린 결제일');
  assert.deepEqual(findMatches(cfg, [b1], bill({ date: '2026-12-25' })), []);
  assert.deepEqual(findMatches(cfg, [b1], bill({ card: 'card-b' })), []);
});

test('matchEach: 기존 내역 하나는 한 줄에만 짝짓는다 (버스비 두 줄 ↔ 기존 한 건)', () => {
  const bus = (id) => ({ id, date: '2026-12-16', item: '버스', cat: '대중교통', amount: 1450, pay: 'check' });
  const m = matchEach(cfg, E, [bus('p1'), bus('p2')]);
  assert.deepEqual([...m.keys()], ['p1']);
  assert.deepEqual(ids(m.get('p1')), ['m3']);
  const two = [...E, { ...E[2], id: 'm3b', date: '2026-12-16 18:30' }];
  const m2 = matchEach(cfg, two, [bus('p1'), bus('p2')]);
  assert.deepEqual([...m2.keys()], ['p1', 'p2']);
  assert.equal(m2.get('p1')[0].id, 'm3');
  assert.deepEqual(ids(m2.get('p2')), ['m3b']);
});

test('matchEach: 가장 확실한 짝부터 (최신순으로 붙여넣어도 같은 날 줄이 기존 내역과 짝) (money-12)', () => {
  const mon = { id: 'mon', date: '2026-12-14 08:30', amount: 4500, store: '스타벅스', pay: 'card-a' };
  const r = (id, date) => ({ id, date, amount: 4500, store: '스타벅스' });
  for (const rows of [[r('r15', '2026-12-15'), r('r14', '2026-12-14')], [r('r14', '2026-12-14'), r('r15', '2026-12-15')]]) {
    const m = matchEach(cfg, [mon], rows);
    assert.deepEqual([...m.keys()], ['r14']);
    assert.deepEqual(ids(m.get('r14')), ['mon']);
  }
  // 줄마다 짝지은 것이 맨 앞, 다른 줄이 가져간 문서는 빠진다
  const tue = { ...mon, id: 'tue', date: '2026-12-15 08:31' };
  const m = matchEach(cfg, [mon, tue], [r('r15', '2026-12-15'), r('r14', '2026-12-14')]);
  assert.deepEqual([...m].map(([k, hs]) => [k, ids(hs)]), [['r15', ['tue']], ['r14', ['mon']]]);
});
