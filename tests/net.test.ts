// @ts-nocheck — 최종 금액(lib/net.ts): 거래 전체 할인·적립을 내역 줄에 나누기, 적립의 원화 가치 빼기
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig, BALANCE_LINE } from '../src/lib/model.ts';
import { allocate, netOf } from '../src/lib/net.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'card-pt', name: '카드 포인트', kind: 'point', unit: 'P', rate: 1 },
    { id: 'shop-pt', name: '쇼핑 캐시', kind: 'point', unit: '원', rate: 1 },
    { id: 'mi', name: '마일리지', kind: 'point', unit: '마일', rate: 15 },
  ],
});

const brief = (n) => n.lines.map((l) => [l.item, l.net, l.discounts.map((d) => `${d.name}:${d.amount}`).join(','), l.earns.map((e) => `${e.point}:${e.amount}`).join(',')]);

test('allocate: 비율로 나누고 나머지는 큰 몫부터, 몫의 합은 원래 금액', () => {
  assert.deepEqual(allocate(1000, [13900, 9500]), [594, 406]);
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(-1000, [6000, 4000]), [-600, -400]);
  assert.deepEqual(allocate(500, [0, 0]), [500, 0], '비율이 없으면 첫 줄에 전부');
  assert.deepEqual(allocate(1.5, [1, 1], 0.01), [0.75, 0.75]);
  assert.deepEqual(allocate(5, []), []);
});

test('netOf: 거래 전체 할인·적립을 줄이 낸 금액의 비율로 나눠 줄마다의 할인·적립으로, 줄의 최종 금액을 더하면 거래의 최종 금액', () => {
  const t = {
    id: 'o', date: '2026-12-20 10:05', cat: '온라인', amount: 22400, item: '세제, 휴지',
    items: [{ item: '세제', amount: 15900, discount: { 상품쿠폰: 2000 }, earn: { 'shop-pt': 139 } }, { item: '휴지', amount: 9500 }],
    discount: { 카드할인: 1000 }, earn: { 'card-pt': 224 },
  };
  const n = netOf(cfg, t);
  assert.equal(n.net, 22400 - 139 - 224);
  assert.deepEqual(brief(n), [
    ['세제', 15900 - 2000 - 594 - 139 - 133, '상품쿠폰:2000,카드할인:594', 'shop-pt:139,card-pt:133'],
    ['휴지', 9500 - 406 - 91, '카드할인:406', 'card-pt:91'],
  ]);
  assert.equal(n.lines.reduce((s, l) => s + l.net, 0), n.net);
});

test('netOf: 내역 줄이 없는 거래는 금액 - 적립, 수입은 적립을 빼지 않는다, 포인트의 원화 가치는 rate', () => {
  assert.deepEqual(netOf(cfg, { id: 'a', amount: 4500, earn: { 'card-pt': 45 } }), { net: 4455, lines: [] });
  assert.deepEqual(netOf(cfg, { id: 'b', amount: 300000, earn: { mi: 200 } }), { net: 300000 - 3000, lines: [] });
  assert.deepEqual(netOf(cfg, { id: 'c', type: 'income', amount: 1000, earn: { 'card-pt': 10 } }), { net: 1000, lines: [] });
  assert.deepEqual(netOf(cfg, { id: 'd', type: 'transfer', amount: 1000 }), { net: 1000, lines: [] });
});

test('netOf: 거래 전체 할인만 있는 한 줄, 차액 줄은 몫을 받지 않는다, 환불은 부호 그대로', () => {
  assert.deepEqual(brief(netOf(cfg, { id: 'e', amount: 9000, item: '커피', discount: 1000 })), [['커피', 9000, ':1000', '']]);
  const bal = netOf(cfg, { id: 'f', amount: 9500, items: [{ item: 'A', amount: 10000 }, { item: BALANCE_LINE, amount: -500 }], earn: { 'card-pt': 95 } });
  assert.deepEqual(brief(bal), [['A', 10000 - 95, '', 'card-pt:95'], [BALANCE_LINE, -500, '', '']]);
  const refund = netOf(cfg, {
    id: 'g', amount: -9000, items: [{ item: 'A', amount: -6000 }, { item: 'B', amount: -4000 }], discount: -1000, earn: { 'card-pt': -90 },
  });
  assert.equal(refund.net, -8910);
  assert.deepEqual(brief(refund), [['A', -5400 + 54, ':-600', 'card-pt:-54'], ['B', -3600 + 36, ':-400', 'card-pt:-36']]);
});
