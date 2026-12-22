// 가게 추측의 '비슷한 이름': 낱말이 끊기는 곳까지만 (CUCKOO·SECURITY ≠ CU, KTX ≠ KT) (money-2)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { inferTx, similarStore } from '../src/lib/infer.ts';
import { findMatches } from '../src/lib/match.ts';
import type { Config, Tx } from '../src/lib/types.ts';

const cfg: Config = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '월급통장', kind: 'bank' }],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main' },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'main' },
  ],
});
const H: Tx[] = [
  { id: 'c1', date: '2026-12-01 08:10', store: 'CU', cat: '간식', amount: 1500, pay: 'check' },
  { id: 'c2', date: '2026-12-05 08:20', store: 'CU', cat: '간식', amount: 2500, pay: 'check' },
  { id: 'k1', date: '2026-12-03', store: 'KT', cat: '통신', amount: 33000, pay: 'card-a' },
  { id: 'g1', date: '2026-12-04', store: 'GS25', cat: '간식', amount: 1200, pay: 'check' },
  { id: 's1', date: '2026-11-20 10:00', store: '스타벅스', cat: '음료', amount: 4500, pay: 'card-a' },
  { id: 's2', date: '2026-11-21 10:00', store: '스타벅스 역삼점', cat: '음료', amount: 5000, pay: 'card-a' },
  { id: 'e1', date: '2026-11-22', store: '편의점 이마트24', cat: '간식', amount: 3000, pay: 'check' },
];
const none = { confidence: 'none' };

test('inferTx: 글자 일부만 겹치는 이름은 같은 가게가 아니다 (SECURITY·CUCKOO·ACUVUE ≠ CU, KTX ≠ KT, GS250 ≠ GS25)', () => {
  for (const raw of ['SECURITY 주차장', 'CUCKOO 렌탈', 'ACUVUE 안경원', 'KTX 코레일', '코레일 KTX', 'GS250 마트']) {
    assert.deepEqual(inferTx(cfg, H, { raw }), none, raw);
  }
});

test('inferTx: 이름 앞부분이 낱말 경계에서 같거나 낱말로 들어 있으면 비슷한 가게 (낮은 확신)', () => {
  const cu = { store: 'CU', cat: '간식', pay: 'check', confidence: 'low' };
  assert.deepEqual(inferTx(cfg, H, { raw: 'CU역삼점' }), cu);
  assert.deepEqual(inferTx(cfg, H, { raw: '편의점 CU' }), cu);
  assert.deepEqual(inferTx(cfg, H, { raw: 'CU-역삼' }), cu);
  assert.deepEqual(inferTx(cfg, H, { raw: 'KT 통신요금' }), { store: 'KT', cat: '통신', pay: 'card-a', confidence: 'low' });
  assert.deepEqual(inferTx(cfg, H, { raw: 'GS25역삼' }), { store: 'GS25', cat: '간식', pay: 'check', confidence: 'low' });
  // 한글은 붙여 써도 같은 이름 (스타벅스코리아), 짧은 쪽이 원문이어도 (이마트24 ↔ 편의점 이마트24)
  assert.deepEqual(inferTx(cfg, H, { raw: '스타벅스코리아' }), { store: '스타벅스 역삼점', cat: '음료', pay: 'card-a', confidence: 'low' });
  assert.deepEqual(inferTx(cfg, H, { raw: '이마트24' }), { store: '편의점 이마트24', cat: '간식', pay: 'check', confidence: 'low' });
});

test('findMatches: 가게 이름이 글자 일부만 겹치면 다른 가게 (붙여넣기가 같은 거래로 보지 않는다)', () => {
  const cu: Tx = { id: 'm1', date: '2026-12-17 12:10', store: 'CU', amount: 6000, pay: 'card-a' };
  const park: Tx = { id: 'p', date: '2026-12-17 12:11', store: 'SECURITY 주차장', amount: 6000, pay: 'card-a' };
  assert.deepEqual(findMatches(cfg, [cu], park), []);
  assert.ok(findMatches(cfg, [cu], { ...park, store: 'CU 역삼' })[0].reasons.includes('가게 이름 비슷함'));
});

test('similarStore: 낱말 경계에서 앞부분이 같거나 낱말로 들어 있는 이름 (같은 거래 찾기·가게 추측 공용)', () => {
  for (const [a, b] of [['편의점 CU', 'CU'], ['CU역삼점', 'CU'], ['CU MART', 'cu'], ['스타벅스코리아', '스타벅스'], ['이마트24', '편의점 이마트24'], ['역삼 이마트', '이마트'], ['(주)비지에프리테일', '비지에프리테일'], ['GS25역삼', 'GS25']]) {
    assert.equal(similarStore(a, b), true, `${a} ~ ${b}`);
    assert.equal(similarStore(b, a), true, `${b} ~ ${a}`);
  }
  for (const [a, b] of [['SECURITY 주차장', 'CU'], ['CUCKOO 렌탈', 'CU'], ['KTX', 'KT'], ['GS250', 'GS25'], ['롯데마트', '마트'], ['', 'CU'], ['C', 'C'], ['스타벅스 역삼점', '역삼점']]) {
    assert.equal(similarStore(a, b), false, `${a} ≁ ${b}`);
  }
});
