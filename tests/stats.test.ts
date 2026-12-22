// @ts-nocheck — 통계·차트: 빈 기간 문구, 누를 수 있는 줄만 버튼, 막대 이름의 날짜, 히트맵 글자색, 순위 바로가기, 월별 추이
// (views#8·9·11, visual-ux#7)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { aggregate } from '../src/lib/analytics.ts';
import { ColumnChart, RankList, Sparkline, CalendarHeat, NO_SPENDING, presentMajors, monthlyTrend, columnName } from '../src/components/charts.tsx';
import { columnItems, rankItems } from '../src/features/stats/Stats.tsx';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '주거래', kind: 'bank' }],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31 }],
});
const html = (el) => renderToStaticMarkup(el);
const ex = (id, date, amount, cat = '외식', o = {}) => ({ id, date, amount, cat, pay: 'card-a', ...o });

test('RankList: 링크 줄은 <a>, 할 일이 없는 줄은 버튼이 아니다, 비면 문구 (views#8, views#11)', () => {
  const linked = html(h(RankList, { items: [{ name: '스타벅스', value: 5000, href: '#/tx?q=%EC%8A%A4%ED%83%80%EB%B2%85%EC%8A%A4' }] }));
  assert.match(linked, /<a href="#\/tx\?q=%EC%8A%A4%ED%83%80%EB%B2%85%EC%8A%A4"/);
  assert.doesNotMatch(linked, /<button/);
  const plain = html(h(RankList, { items: [{ name: '결제수단 미지정', value: 5000 }] }));
  assert.doesNotMatch(plain, /<button|<a /);
  assert.match(plain, /결제수단 미지정/);
  const picked = html(h(RankList, { items: [{ name: 'A', value: 1 }], onPick: () => {} }));
  assert.match(picked, /<button type="button"/);
  assert.match(html(h(RankList, { items: [] })), new RegExp(NO_SPENDING));
  assert.match(html(h(RankList, { items: [], empty: '가게를 적은 지출이 없습니다.' })), /가게를 적은 지출이 없습니다\./);
});

test('ColumnChart: 값이 모두 0이면 0·1 눈금 대신 빈 기간 문구, 막대 이름은 aria (views#9, views#11)', () => {
  const zero = [{ key: '2026-12-01', label: '1', value: 0, aria: '12월 1일 (화) 0원' }, { key: '2026-12-02', label: '', value: 0, aria: '12월 2일 (수) 0원' }];
  const blank = html(h(ColumnChart, { items: zero }));
  assert.match(blank, new RegExp(NO_SPENDING));
  assert.doesNotMatch(blank, /-top-2 -left-9/); // 세로축 눈금 글자('0'·'1')가 없다
  assert.match(blank, /aria-label="12월 2일 \(수\) 0원"/); // 눈금 글자가 빈 날도 날짜로 읽힌다
  const full = html(h(ColumnChart, { items: [{ key: 'a', label: '1월', value: 120000 }, { key: 'b', label: '2월', value: 80000 }] }));
  assert.doesNotMatch(full, new RegExp(NO_SPENDING));
  assert.match(full, /-top-2 -left-9[^>]*>15만<\/span>/); // 값이 있으면 눈금은 그대로
  assert.equal(columnName({ key: 'a', label: '', value: 3000, tip: { t: '12월 3일 (목)', r: [] } }), '12월 3일 (목) 3,000원');
});

test('Sparkline: 값이 모두 0이면 그리지 않는다 (visual-ux#7)', () => {
  assert.equal(html(h(Sparkline, { values: [0, 0, 0] })), '');
  assert.match(html(h(Sparkline, { values: [0, 1000, 0] })), /<svg/);
});

test('CalendarHeat: 진한 칸(h4·h5) 글자는 흰색이 아니다 — 4.5:1 이상 (views#9)', () => {
  const byDay = new Map(Array.from({ length: 10 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, '0')}`, (i + 1) * 1000]));
  const out = html(h(CalendarHeat, { ym: '2026-12', byDay }));
  assert.doesNotMatch(out, /text-white/);
  assert.match(out, /bg-h4 text-\[#191919\]/);
  assert.match(out, /bg-h5 text-surface/);
});

test('columnItems: 누적 막대 이름에 날짜·합계·큰 분류 (views#9)', () => {
  const A = aggregate(cfg, [ex('a', '2026-12-05', 20000, '외식'), ex('b', '2026-12-05', 5000, '생활잡화')]);
  const present = presentMajors(cfg, A);
  const col = { key: '2026-12-05', label: '5', total: 25000, byMajor: new Map([['1. Food', 20000], ['2. Goods', 5000]]) };
  const [it] = columnItems([col, { ...col, key: '2026-12-06', label: '', total: 0, byMajor: new Map() }], present, (c) => `${+c.key.slice(8)}일`);
  assert.equal(it.aria, '5일 25,000원 (1. Food 20,000원, 2. Goods 5,000원)');
  assert.equal(columnItems([{ ...col, key: '2026-12-06', label: '', total: 0, byMajor: new Map() }], present, () => '12월 6일 (일)')[0].aria, '12월 6일 (일) 0원');
});

test('presentMajors: 여러 기간의 합집합, 설정 순서 (미분류는 끝)', () => {
  const A = aggregate(cfg, [ex('a', '2026-12-05', 1000, '항공'), ex('u', '2026-12-06', 1000, '모르는분류')]);
  const P = aggregate(cfg, [ex('b', '2026-11-05', 1000, '외식')]);
  assert.deepEqual(presentMajors(cfg, A, P).map((m) => m.name), ['1. Food', '5. Travel', '미분류']);
  assert.deepEqual(presentMajors(cfg, A).map((m) => m.name), ['5. Travel', '미분류']);
});

test('rankItems: 가게 → 검색, 소분류 → 분류, 결제수단 → 계좌·카드 (모르는 결제수단은 누를 수 없음) (views#8)', () => {
  const A = aggregate(cfg, [
    ex('a', '2026-12-05', 20000, '외식', { store: '김밥 천국' }),
    ex('b', '2026-12-06', 5000, '외식', { pay: undefined }),
    ex('c', '2026-12-07', 7000, '외식', { pay: 'main' }),
  ]);
  const { stores, subs, methods } = rankItems(cfg, A);
  // spec4 §2: 가게 → 그 가게 내역 (#/tx?store=, 예전에는 검색어 ?q= 라 이름이 들어간 다른 가게·메모까지 나왔다)
  assert.deepEqual(stores.map((r) => r.href), [`#/tx?store=${encodeURIComponent('김밥 천국')}`]);
  assert.deepEqual(subs.map((r) => [r.name, r.href]), [['외식', `#/tx?cat=${encodeURIComponent('외식')}`]]);
  assert.deepEqual(methods.map((r) => [r.name, r.href]), [['신용카드 A', '#/tx?acc=card-a'], ['주거래', '#/tx?acc=main'], ['결제수단 미지정', undefined]]);
});

test('monthlyTrend: 오늘 뒤 날짜는 월별 추이에 넣지 않고, 평균은 처음 지출한 달부터 완료된 달만', () => {
  const txs = [
    { id: 'bal', type: 'balance', date: '2026-01-01', account: 'main', balance: 100 },
    ex('oct', '2026-10-10', 100000),
    ex('nov', '2026-11-10', 300000),
    ex('dec', '2026-12-10', 50000),
    ex('fut', '2026-12-28', 99000),
  ];
  const { series, avg } = monthlyTrend(cfg, txs, '2026-12', '2026-12-21');
  assert.equal(series.at(-1).total, 50000);
  assert.deepEqual(avg, { avg: 200000, months: 2, span: 3 });
  // 진행 중인 달이 없는(지난) 해: 12개월 모두 완료
  assert.deepEqual(monthlyTrend(cfg, txs, '2026-12', '2027-03-01').avg, { avg: (100000 + 300000 + 50000 + 99000) / 3, months: 3, span: 3 });
});
