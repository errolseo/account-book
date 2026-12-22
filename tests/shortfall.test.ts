// @ts-nocheck — 잔액 부족 예상: 한 달 안에서 가장 낮아지는 잔액(low·lowAt)으로 본다 (money-8)
// 카드 대금이 빠지는 날 모자라고 며칠 뒤 예정 입금으로 채워져도, 결제일의 자동 출금은 실패한다
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger } from '../src/lib/ledger.ts';
import { isShort, shortLabel, soonOf, afterLabel } from '../src/features/assets/view.ts';

const NOW = '2026-12-21 09:00';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '주거래', kind: 'bank' },
    { id: 'living', name: '생활비 통장', kind: 'bank' },
    { id: 'pt', name: '포인트', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [{ id: 'card-b', name: '카드 B', kind: 'credit', account: 'living', payDay: 25, closeDay: 11, payMonthOffset: 0 }],
});
const base = [
  { id: 'b0', type: 'balance', date: '2026-12-01', account: 'living', balance: 100000 },
  { id: 'b1', type: 'balance', date: '2026-12-01', account: 'main', balance: 5000000 },
  { id: 'a', date: '2026-12-05 10:00', amount: 300000, pay: 'card-b' }, // 12/25 결제
];
const refill = { id: 'plan', type: 'transfer', date: '2026-12-26', amount: 500000, from: 'main', to: 'living' };
const acc = (txs, id = 'living', now = NOW) => buildLedger(cfg, txs, now).accounts.get(id);

test('buildLedger: low·lowAt — 지금부터 horizon 까지 가장 낮은 잔액과 그렇게 만든 때 (지금 잔액 포함)', () => {
  const s = acc([...base, refill]);
  assert.equal(s.current, 100000);
  assert.equal(s.soon, 300000, '마지막 예정 뒤 잔액은 채워져 있다');
  assert.equal(s.low, -200000, '12/25 카드 대금 뒤');
  assert.equal(s.lowAt, '2026-12-25 00:00');
  const m = acc([...base, refill], 'main');
  assert.deepEqual([m.low, m.lowAt], [4500000, '2026-12-26']);
  // 예정 입금만 있으면 지금 잔액이 가장 낮다
  const up = acc([base[0], refill]);
  assert.deepEqual([up.low, up.lowAt], [100000, null]);
  // horizon(1/21) 뒤의 청구서(1/25)는 넣지 않는다
  const later = acc([base[0], { id: 'x', date: '2026-12-15 10:00', amount: 300000, pay: 'card-b' }]);
  assert.equal(later.projected, -200000);
  assert.deepEqual([later.low, later.lowAt], [100000, null]);
  // 같은 시각의 출금 둘: 둘 다 빠진 뒤
  const two = acc([...base, { id: 'a2', date: '2026-12-06 10:00', amount: 50000, pay: 'card-b' }]);
  assert.deepEqual([two.low, two.lowAt], [-250000, '2026-12-25 00:00']);
});

test('isShort: 한 달 안에 한 번이라도 0 아래로 내려가면 부족 (나중에 채워져도)', () => {
  const s = acc([...base, refill]);
  assert.equal(isShort(s), true);
  assert.equal(shortLabel(s), '12/25 출금 후 −200,000원');
  // 마지막 예정만 보던 예전 표시는 입금 뒤 잔액이었다
  assert.equal(afterLabel(soonOf(s, '2027-01-21').at(-1)), '12/26 입금 후');
  const m = acc([...base, refill], 'main');
  assert.equal(isShort(m), false);
  assert.equal(shortLabel(m), null);
});

test('isShort·shortLabel: 잔액을 모르는 계좌는 아니고, 지금 이미 모자라면 현재 잔액으로', () => {
  const unknown = acc([base[2], refill]);
  assert.equal(unknown.anchored, false);
  assert.ok(unknown.low < 0);
  assert.equal(isShort(unknown), false);
  assert.equal(shortLabel(unknown), null);
  const over = acc([{ ...base[0], balance: -50000 }]);
  assert.deepEqual([over.low, over.lowAt], [-50000, null]);
  assert.equal(isShort(over), true);
  assert.equal(shortLabel(over), '현재 잔액 −50,000원');
  // 미래 날짜의 잔액 설정이 가장 낮은 때
  const set = acc([base[0], { id: 'b2', type: 'balance', date: '2026-12-28', account: 'living', balance: -10000 }]);
  assert.equal(shortLabel(set), '12/28 잔액 설정 후 −10,000원');
  // 포인트는 그 단위로
  const pts = acc([{ id: 'p0', type: 'balance', date: '2026-12-01', account: 'pt', balance: 100 }, { id: 'u', date: '2026-12-30', amount: 300, pay: 'pt' }], 'pt');
  assert.equal(shortLabel(pts), '12/30 출금 후 −200P');
});
