// @ts-nocheck — 포인트 적립·사용은 부호가 아니라 출처(적립 칸·결제 칸)로 센다: 환불은 그만큼 되돌린다 (money-11)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger } from '../src/lib/ledger.ts';
import { pointFlows } from '../src/lib/analytics.ts';

const NOW = '2026-12-21 09:00';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'bank', name: '통장', kind: 'bank' },
    { id: 'pt', name: '카드 포인트', kind: 'point', rate: 1 },
    { id: 'mi', name: '마일리지', kind: 'point', unit: '마일', rate: 15 },
  ],
  cards: [{ id: 'cc', name: '카드', kind: 'credit', account: 'bank', payDay: 14, closeDay: 31, earn: { pt: 0.01 } }],
});
const flows = (txs, from = '2026-12-01', to = '2026-12-31') =>
  Object.fromEntries(pointFlows(cfg, buildLedger(cfg, txs, NOW), { from, to }).map((x) => [x.account.id, [x.earned, x.used, x.converted]]));
const start = { id: 'p0', type: 'balance', date: '2026-11-01', account: 'pt', balance: 5000 };

test('pointFlows: 적립을 되돌린 환불·포인트 결제의 환불은 적립·사용을 줄인다', () => {
  const txs = [
    start,
    // 100,000 결제로 1,000 적립 → 전액 환불로 1,000 되돌림
    { id: 'o', date: '2026-12-02 10:00', amount: 100000, pay: 'cc', earn: { pt: 1000 } },
    { id: 'r', date: '2026-12-05 10:00', amount: -100000, pay: 'cc', refundOf: 'o', earn: { pt: -1000 } },
    // 포인트 3,000 결제 → 환불로 3,000 돌려받음
    { id: 'o2', date: '2026-12-06 10:00', amount: 3000, pay: { pt: 3000 } },
    { id: 'r2', date: '2026-12-07 10:00', amount: -3000, pay: { pt: -3000 }, refundOf: 'o2' },
  ];
  assert.deepEqual(flows(txs).pt, [0, 0, 0], '예전: 적립 4,000 · 사용 4,000');
  const L = buildLedger(cfg, txs, NOW);
  assert.equal(L.accounts.get('pt').current, 5000);
  // 장부 변동에 출처가 붙는다
  assert.deepEqual(L.accounts.get('pt').history.filter((h) => h.anchor == null).map((h) => [h.tx.id, h.role]), [['o', 'earn'], ['r', 'earn'], ['o2', 'pay'], ['r2', 'pay']]);
});

test('pointFlows: 지난달 결제의 환불은 이번 달 적립을 음수로 (순 적립)', () => {
  const txs = [
    start,
    { id: 'o', date: '2026-11-20 10:00', amount: 100000, pay: 'cc', earn: { pt: 1000 } },
    { id: 'r', date: '2026-12-05 10:00', amount: -40000, pay: 'cc', refundOf: 'o', earn: { pt: -400 } },
    { id: 'e', date: '2026-12-08 10:00', amount: 20000, pay: 'cc', earn: { pt: 200 } },
    { id: 'u', date: '2026-12-09 10:00', amount: 500, pay: 'pt' },
  ];
  assert.deepEqual(flows(txs, '2026-11-01', '2026-11-30').pt, [1000, 0, 0]);
  assert.deepEqual(flows(txs).pt, [-200, 500, 0]);
});

test('pointFlows: 포인트 내역(type point)은 예전처럼 부호로, 전환은 converted', () => {
  const txs = [
    start,
    { id: 'g', type: 'point', date: '2026-12-02', account: 'pt', amount: 300 }, // 이벤트 적립
    { id: 'x', type: 'point', date: '2026-12-03', account: 'pt', amount: -100 }, // 소멸
    { id: 'c', type: 'transfer', date: '2026-12-04 10:00', from: 'pt', to: 'mi', amount: 3000, toAmount: 200 },
  ];
  assert.deepEqual(flows(txs), { pt: [300, 100, -3000], mi: [0, 0, 200] });
});
