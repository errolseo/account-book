// @ts-nocheck — 보는 기간(연도·월) 계산과 일별 집계
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { periodOf, elapsedOf, previousOf, anchorYm, yearOptions } from '../src/lib/period.ts';
import { dailySeries } from '../src/lib/analytics.ts';
import { defaultConfig } from '../src/lib/model.ts';

test('periodOf: 한 달 / 그 해 전체', () => {
  assert.deepEqual(periodOf('2026-02'), { key: '2026-02', year: '2026', ym: '2026-02', isYear: false, from: '2026-02-01', to: '2026-02-28', label: '2026년 2월' });
  assert.deepEqual(periodOf('2026'), { key: '2026', year: '2026', ym: null, isYear: true, from: '2026-01-01', to: '2026-12-31', label: '2026년' });
  assert.equal(periodOf('2024-02').to, '2024-02-29');
});

test('elapsedOf: 지난 기간·진행 중·아직 안 온 기간', () => {
  const today = '2026-12-21';
  assert.deepEqual(elapsedOf(periodOf('2026-12'), today), { current: true, future: false, days: 21, months: 1 });
  assert.deepEqual(elapsedOf(periodOf('2026-11'), today), { current: false, future: false, days: 30, months: 1 });
  assert.deepEqual(elapsedOf(periodOf('2027-01'), today), { current: false, future: true, days: 0, months: 0 });
  assert.deepEqual(elapsedOf(periodOf('2026'), today), { current: true, future: false, days: 355, months: 12 });
  assert.equal(elapsedOf(periodOf('2026'), '2026-03-05').months, 3);
  assert.equal(elapsedOf(periodOf('2025'), today).months, 12);
});

test('previousOf: 진행 중이면 같은 기간끼리 비교', () => {
  assert.deepEqual(previousOf(periodOf('2026-12'), '2026-12-21'), { from: '2026-11-01', to: '2026-11-21', label: '지난달 같은 기간' });
  assert.deepEqual(previousOf(periodOf('2026-03'), '2026-03-31'), { from: '2026-02-01', to: '2026-02-28', label: '지난달 같은 기간' }, '지난달에 없는 날은 말일까지');
  assert.deepEqual(previousOf(periodOf('2026-01'), '2026-12-21'), { from: '2025-12-01', to: '2025-12-31', label: '지난달' });
  assert.deepEqual(previousOf(periodOf('2026'), '2026-12-21'), { from: '2025-01-01', to: '2025-12-21', label: '작년 같은 기간' });
  assert.deepEqual(previousOf(periodOf('2025'), '2026-12-21'), { from: '2024-01-01', to: '2024-12-31', label: '작년' });
  assert.equal(previousOf(periodOf('2028'), '2028-02-29').to, '2027-02-28', '윤일');
});

test('anchorYm: 일만 적은 날짜의 기준 달', () => {
  const today = '2026-12-21';
  assert.equal(anchorYm(periodOf('2026-05'), today), '2026-05');
  assert.equal(anchorYm(periodOf('2026'), today), '2026-12');
  assert.equal(anchorYm(periodOf('2025'), today), '2025-12');
  assert.equal(anchorYm(periodOf('2027'), today), '2027-01');
});

test('yearOptions: 데이터 첫해부터 내년까지, 최신순', () => {
  assert.deepEqual(yearOptions(['2025-03-01', '2026-12-01', undefined, ''], '2026-12-21'), ['2027', '2026', '2025']);
  assert.deepEqual(yearOptions([], '2026-12-21'), ['2027', '2026']);
  assert.deepEqual(yearOptions([], '2026-12-21', '2023'), ['2027', '2026', '2025', '2024', '2023'], '고른 해는 항상 포함');
});

test('dailySeries: 그 달의 지출만 날짜별·분류별로', () => {
  const cfg = defaultConfig();
  const txs = [
    { id: '1', date: '2026-02-03 12:00', cat: '회사', amount: 10000 },
    { id: '2', date: '2026-02-03 19:00', cat: '외식', amount: 5000 },
    { id: '3', date: '2026-02-28', cat: '월세', amount: 500000 },
    { id: '4', date: '2026-02-10', type: 'income', cat: '급여', amount: 1 },
    { id: '5', date: '2026-03-01', cat: '회사', amount: 9 },
  ];
  const rows = dailySeries(cfg, txs, '2026-02');
  assert.equal(rows.length, 28);
  assert.deepEqual([rows[2].date, rows[2].total, rows[2].count, rows[2].byMajor.get('1. Food')], ['2026-02-03', 15000, 2, 15000]);
  assert.equal(rows[27].byMajor.get('3. Fixed'), 500000);
  assert.equal(rows.reduce((t, r) => t + r.total, 0), 515000, '수입·다른 달 제외');
});
