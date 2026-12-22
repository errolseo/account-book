// @ts-nocheck — 홈 숫자 (Dashboard.homeData): 오늘까지·예정, 한 가지 월평균, 비교할 때만 비교, 분류 합집합, 포인트 적립
// (views#4·5·6·12, visual-ux#1, ledger-analytics#9)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger } from '../src/lib/ledger.ts';
import { periodOf } from '../src/lib/period.ts';
import { homeData } from '../src/features/dashboard/Dashboard.tsx';
import { monthlyTrend } from '../src/components/charts.tsx';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '주거래', kind: 'bank' },
    { id: 'pt', name: '포인트', kind: 'point', unit: 'P', rate: 1 },
    { id: 'mile', name: '마일리지', kind: 'point', unit: '마일', rate: 15 },
  ],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31 }],
});
const NOW = '2026-12-21 18:00';
const home = (txs, key, now = NOW) => homeData(cfg, txs, buildLedger(cfg, txs, now), periodOf(key));
const ex = (id, date, amount, cat = '외식', o = {}) => ({ id, date, amount, cat, pay: 'card-a', ...o });
const names = (rows) => rows.map((r) => `${r.major.name}:${r.total}/${r.prev}`);

test('home: 합계·일평균·비교·최근 내역은 오늘까지, 오늘 뒤 날짜의 지출은 예정으로 따로 (views#5)', () => {
  const txs = [
    ex('a', '2026-12-05', 20000),
    ex('fut', '2026-12-28', 99000), // 미리 적은 다음 주 지출
    ex('nov', '2026-11-10', 30000),
    ex('nov2', '2026-11-25', 50000), // 지난달 같은 기간(1~21일) 밖
  ];
  const d = home(txs, '2026-12');
  assert.equal(d.A.total, 20000);
  assert.deepEqual([d.planned.total, d.planned.count], [99000, 1]);
  assert.equal(d.el.days, 21); // 일평균 = 20,000 / 21
  assert.equal(d.compare, true);
  assert.equal(d.prev.label, '지난달 같은 기간');
  assert.equal(d.P.total, 30000);
  assert.deepEqual(d.recent.map((t) => t.id), ['a']);
  assert.equal(d.spark.length, 12);
  assert.equal(d.spark.at(-1), 20000); // 이번 달 막대·스파크라인에도 예정은 없다
  assert.deepEqual(names(d.majors), ['1. Food:20000/30000']);
});

test('home: 최근 내역은 지금까지의 최신 6건', () => {
  const txs = Array.from({ length: 8 }, (_, i) => ex(`d${i + 1}`, `2026-12-${String(i + 10).padStart(2, '0')} 09:00`, 1000));
  txs.push(ex('soon', '2026-12-22 09:00', 1000));
  assert.deepEqual(home(txs, '2026-12').recent.map((t) => t.id), ['d8', 'd7', 'd6', 'd5', 'd4', 'd3']);
});

test('home: 아직 오지 않은 기간은 0원 · 비교 없음 · 예정만', () => {
  const txs = [ex('dec', '2026-12-05', 20000), ex('jan', '2027-01-03', 50000, '외식', { earn: { pt: 50 } })];
  const d = home(txs, '2027-01');
  assert.equal(d.A.total, 0);
  assert.equal(d.compare, false); // 12월 지출이 있어도 '덜 썼어요'라고 하지 않는다
  assert.deepEqual(d.majors, []);
  assert.deepEqual(d.recent, []);
  assert.equal(d.planned.total, 50000);
  assert.deepEqual(d.flows, []);
  assert.equal(d.spark.length, 11); // 2026-02 ~ 2026-12 (이번 달까지)
  assert.equal(d.spark.at(-1), 20000);
});

test('home: 월평균은 완료된 달만, 처음 지출한 달부터 — 홈 타일·홈 차트·통계 타일이 같은 값 (views#4, visual-ux#1, ledger-analytics#9)', () => {
  const txs = [
    { id: 'bal', type: 'balance', date: '2026-03-01', account: 'main', balance: 1000000 }, // 지출이 아니라 시작으로 치지 않는다
    ex('aug', '2026-08-15', 100000),
    ex('sep', '2026-09-10', 200000),
    // 10월은 지출 없음 → 0원인 달로 센다
    ex('nov', '2026-11-05', 300000),
    ex('dec', '2026-12-03', 50000), // 진행 중인 달은 평균에서 뺀다
    ex('fut', '2026-12-28', 99000),
  ];
  const year = home(txs, '2026'), month = home(txs, '2026-12');
  assert.deepEqual(year.avg, { avg: 150000, months: 4, span: 5 });
  assert.deepEqual(month.avg, year.avg);
  assert.deepEqual(monthlyTrend(cfg, txs, '2026-12', '2026-12-21').avg, year.avg); // 통계 연도 보기와 같은 계산
  // 예산 배수: 연도 보기는 기록을 시작한 8월부터 이번 달까지 5개월, 한 달 보기는 1
  assert.equal(year.budgetMonths, 5);
  assert.equal(month.budgetMonths, 1);
  // 기록이 없는 해는 평균이 없다 ('—')
  const past = home(txs, '2025');
  assert.equal(past.avg.avg, null);
  assert.equal(past.budgetMonths, 1);
});

test('home: 스파크라인은 이번 달에서 끝난다 (앞으로 올 달을 0으로 그리지 않는다)', () => {
  const txs = [ex('a', '2026-03-05', 10000), ex('b', '2026-09-01', 20000)];
  const d = home(txs, '2026', '2026-09-10 12:00');
  assert.equal(d.series.length, 12);
  assert.equal(d.spark.length, 9);
  assert.equal(d.spark.at(-1), 20000);
});

test('home: 분류별 — 비교 기간에만 쓴 분류도 0원 줄로 남는다 (views#6)', () => {
  const txs = [ex('food', '2026-12-05', 10000, '외식'), ex('trip', '2026-11-05', 400000, '항공')];
  const d = home(txs, '2026-12');
  assert.equal(d.compare, true);
  assert.deepEqual(names(d.majors), ['1. Food:10000/0', '5. Travel:0/400000']);
  assert.equal(d.majors[1].count, 0);
  assert.equal(d.majors.reduce((t, m) => t + m.prev, 0), d.P.total); // 표의 비교 열 합계 = 비교 기간 합계
  // 비교 기간에 지출이 없으면 비교하지 않는다: 이번 기간 분류만, 증감 없음
  const only = home([ex('food', '2026-12-05', 10000, '외식')], '2026-12');
  assert.equal(only.compare, false);
  assert.deepEqual(names(only.majors), ['1. Food:10000/0']);
});

test('home: 포인트 적립에 포인트 전환은 넣지 않는다, 오늘 뒤 적립도 (views#12)', () => {
  const txs = [
    { id: 'bal', type: 'balance', date: '2026-12-01', account: 'pt', balance: 5000 },
    ex('e', '2026-12-03', 10000, '외식', { earn: { pt: 100 } }),
    { id: 'conv', type: 'transfer', date: '2026-12-04', from: 'pt', to: 'mile', amount: 3000, toAmount: 200 },
    ex('later', '2026-12-28', 5000, '외식', { earn: { pt: 50 } }),
  ];
  const d = home(txs, '2026-12');
  const by = Object.fromEntries(d.flows.map((f) => [f.account.id, [f.earned, f.used, f.converted]]));
  assert.deepEqual(by, { pt: [100, 0, -3000], mile: [0, 0, 200] });
  assert.equal(d.flows.reduce((t, f) => t + f.earned * f.rate, 0), 100); // 타일: '적립 100원 상당'
});
