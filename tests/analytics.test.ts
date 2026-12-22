// @ts-nocheck — 집계: 환불의 분류, 포인트 전환, 월평균(완료된 달), 진행 중인 기간과 앞으로의 지출, 계좌 필터
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger } from '../src/lib/ledger.ts';
import { aggregate, monthlySeries, dailySeries, pointFlows, monthlyAverage, periodStats, touches } from '../src/lib/analytics.ts';
import { periodOf } from '../src/lib/period.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'bank', name: '통장', kind: 'bank' },
    { id: 'pt', name: '카드 포인트', kind: 'point', rate: 1 },
    { id: 'mi', name: '마일리지', kind: 'point', unit: '마일', rate: 15 },
  ],
  cards: [{ id: 'cc', name: '카드', kind: 'credit', account: 'bank', payDay: 14, closeDay: 31, earn: { pt: 0.01 } }],
});

/* ---------- 환불: 분류·가게가 비면 원래 거래의 것 (ledger-analytics#7) ---------- */
test('analytics: 분류 없는 환불은 원래 거래의 분류·가게로 집계', () => {
  const txs = [
    { id: 'o', date: '2026-11-28 10:00', cat: '의류', store: 'ZARA', amount: 50000, pay: 'cc' },
    { id: 'r', date: '2026-12-02 10:00', amount: -20000, pay: 'cc', refundOf: 'o' },
    { id: 'r2', date: '2026-12-03 10:00', cat: '선물', amount: -1000, refundOf: 'o' }, // 분류를 적었으면 그대로
    { id: 'x', date: '2026-12-04 10:00', cat: '회사', amount: 9000 },
  ];
  const A = aggregate(cfg, txs, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(A.total, -12000);
  assert.equal(A.byMajor.get('6. Fashion').total, -20000);
  assert.equal(A.byMajor.get('미분류'), undefined);
  assert.equal(A.byStore.get('ZARA'), -21000);
  assert.equal(A.bySub.get('의류'), -20000);
  assert.equal(A.byMajor.get('9. Etc.').total, -1000);
  const m = monthlySeries(cfg, txs, '2026-12', 2);
  assert.equal(m[1].byMajor.get('6. Fashion'), -20000);
  assert.equal(m[1].byMajor.get('미분류'), undefined);
  assert.equal(dailySeries(cfg, txs, '2026-12')[1].byMajor.get('6. Fashion'), -20000);
});

/* ---------- 가게별: 지점·(주)·대소문자가 달라도 한 가게, 가장 많이 쓴 이름으로 (ledger-analytics#8) ---------- */
test('aggregate: byStore 는 normStore 로 묶고 가장 많이 쓴 표기로 보인다', () => {
  const at = (id, store, amount) => ({ id, date: '2026-12-10 10:00', cat: '음료', store, amount });
  const txs = [
    at('1', '스타벅스 역삼점', 5000), at('2', '스타벅스', 4500), at('3', '스타벅스', 6000), at('4', '(주)스타벅스', 500),
    at('5', 'cu', 1000), at('6', 'CU', 2000), at('7', '★', 300), at('8', '☆', 200),
  ];
  const A = aggregate(cfg, txs, { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual([...A.byStore], [['스타벅스', 16000], ['cu', 3000], ['★', 300], ['☆', 200]], '같은 횟수면 먼저 나온 표기, 글자·숫자가 없는 이름은 그대로');
  const B = aggregate(cfg, [...txs, at('9', 'CU', 100)], { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(B.byStore.get('CU'), 3100);
  assert.equal(B.byStore.has('cu'), false);
});

/* ---------- 포인트 전환은 적립·사용이 아니다 (views#12) ---------- */
test('pointFlows: 포인트 간 전환은 converted 로 따로', () => {
  const txs = [
    { id: 'p0', type: 'balance', date: '2026-12-01 09:00', account: 'pt', balance: 5000 },
    { id: 'e', date: '2026-12-02 10:00', amount: 10000, pay: 'cc', earn: { pt: 100 } },
    { id: 'u', date: '2026-12-03 10:00', amount: 500, pay: 'pt' },
    { id: 'c', type: 'transfer', date: '2026-12-04 10:00', from: 'pt', to: 'mi', amount: 3000, toAmount: 200 },
  ];
  const L = buildLedger(cfg, txs, '2026-12-21 09:00');
  const f = Object.fromEntries(pointFlows(cfg, L, { from: '2026-12-01', to: '2026-12-31' }).map((x) => [x.account.id, [x.earned, x.used, x.converted]]));
  assert.deepEqual(f, { pt: [100, 500, -3000], mi: [0, 0, 200] });
});

/* ---------- 월평균: 완료된 달만, 기록이 시작된 달부터 (ledger-analytics#9, views#4) ---------- */
const months = (vals) => vals.map((total, i) => ({ ym: `2026-${String(i + 1).padStart(2, '0')}`, total, count: total ? 1 : 0, byMajor: new Map() }));
// 8월부터 기록, 12월은 진행 중
const y2026 = months([0, 0, 0, 0, 0, 0, 0, 100, 0, 300, 400, 999]);

test('monthlyAverage: 진행 중인 달과 기록 전 달은 빼고, 사이의 빈 달은 0으로', () => {
  assert.deepEqual(monthlyAverage(y2026, '2026-12-21'), { avg: 200, months: 4, span: 5 });
  assert.deepEqual(monthlyAverage(y2026, '2027-02-01'), { avg: 359.8, months: 5, span: 5 }, '지난해: 12월까지 완료');
  assert.deepEqual(monthlyAverage(y2026, '2026-12-21', '2026-07-31'), { avg: 160, months: 5, span: 6 }, '기록 시작일을 주면 그 달부터');
  assert.deepEqual(monthlyAverage(y2026, '2026-12-21', '2025-03-01'), { avg: 800 / 11, months: 11, span: 12 });
  assert.deepEqual(monthlyAverage(y2026, '2026-08-10'), { avg: null, months: 0, span: 1 }, '완료된 달이 없으면 null');
  assert.deepEqual(monthlyAverage(months(Array(12).fill(0)), '2026-12-21'), { avg: null, months: 0, span: 0 });
  assert.deepEqual(monthlyAverage(y2026, '2025-06-01'), { avg: null, months: 0, span: 0 }, '아직 안 온 해');
});

/* ---------- 진행 중인 기간: 오늘까지만 합계, 앞으로의 지출은 따로 (views#5) ---------- */
test('periodStats: 오늘 이후 날짜의 지출은 planned, 비교는 지난 기간에 기록이 있을 때만', () => {
  const txs = [
    { id: 'a', date: '2026-11-10 10:00', amount: 10000 },
    { id: 'b', date: '2026-11-25 10:00', amount: 5000 },
    { id: 'c', date: '2026-12-05 10:00', amount: 20000 },
    { id: 'd', date: '2026-12-21 23:00', amount: 1000 }, // 오늘 (아직 안 된 시각이어도 오늘)
    { id: 'e', date: '2026-12-28', amount: 99000 },
    { id: 'f', date: '2027-01-03', amount: 7000 },
  ];
  const today = '2026-12-21';
  const dec = periodStats(cfg, txs, periodOf('2026-12'), today);
  assert.deepEqual([dec.A.total, dec.planned.total, dec.planned.count, dec.P.total, dec.compare], [21000, 99000, 1, 10000, true]);
  assert.deepEqual(dec.prev, { from: '2026-11-01', to: '2026-11-21', label: '지난달 같은 기간' });
  assert.equal(dec.el.days, 21);
  const jan = periodStats(cfg, txs, periodOf('2027-01'), today);
  assert.deepEqual([jan.A.total, jan.planned.total, jan.compare], [0, 7000, false], '아직 안 온 달은 비교하지 않는다');
  const nov = periodStats(cfg, txs, periodOf('2026-11'), today);
  assert.deepEqual([nov.A.total, nov.planned.total, nov.compare], [15000, 0, false], '10월 기록이 없으면 비교하지 않는다');
  const y = periodStats(cfg, txs, periodOf('2026'), today);
  assert.deepEqual([y.A.total, y.planned.total, y.compare], [36000, 99000, false]);
});

/* ---------- 계좌 필터: 적립을 포인트 이름으로 적어도 (ledger-analytics#3) ---------- */
test('touches: earn 키가 포인트 이름이어도 그 포인트 내역', () => {
  assert.equal(touches(cfg, { id: '1', date: '2026-12-01', amount: 100, pay: 'cc', earn: { '카드 포인트': 1 } }, 'pt'), true);
  assert.equal(touches(cfg, { id: '2', date: '2026-12-01', amount: 100, earn: { pt: 1 } }, 'pt'), true);
  assert.equal(touches(cfg, { id: '3', date: '2026-12-01', amount: 100, earn: { pt: 1 } }, 'mi'), false);
  assert.equal(touches(cfg, { id: '4', date: '2026-12-01', amount: 100, earn: [{ point: '마일리지', amount: 1 }] }, 'mi'), true, '목록 모양');
  assert.equal(touches(cfg, { id: '5', date: '2026-12-01', type: 'point', point: '카드 포인트', amount: 10 }, 'pt'), true, 'point 키도 이름으로');
});
