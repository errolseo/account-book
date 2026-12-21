// @ts-nocheck — 기존 node:test 시나리오를 그대로 옮긴 테스트 (동작 검증용)
// 시트 입력·엑셀 붙여넣기에 쓰는 순수 함수들
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { parseDateInput, fmtCellDate } from '../src/lib/util.ts';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { earnFor } from '../src/lib/ledger.ts';
import { parseTSV, isMultiCell, guessMapping, rowsToTxs, dupKey, splitDetail } from '../src/lib/paste.ts';
import { draftToTx, applyCell } from '../src/lib/sheet.ts';

const NOW = '2026-12-21 09:30';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'cash', name: '현금', kind: 'cash' },
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 멤버십', kind: 'point', unit: 'P', rate: 1, stores: ['CU', 'GS25'], storeRate: 0.01 },
    { id: 'card-pt', name: '카드 포인트', kind: 'point', unit: 'P', rate: 1 },
    { id: 'pay-pt', name: '페이 포인트', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31, earn: { 'card-pt': 0.005 } },
    { id: 'pay-a', name: '간편결제 A', kind: 'pay', via: 'card-a', earn: { 'pay-pt': 0.01 } },
  ],
});
const omitId = ({ id, ...rest }) => rest;

test('parseDateInput: 엑셀·한국어·짧은 형식', () => {
  const p = (s, o = {}) => parseDateInput(s, { now: NOW, ...o });
  assert.equal(p('2026-12-17 12:47'), '2026-12-17 12:47');
  assert.equal(p('2026. 12. 17. 오후 12:47'), '2026-12-17 12:47');
  assert.equal(p('2026. 12. 17. 오전 12:05'), '2026-12-17 00:05');
  assert.equal(p('2026. 12. 17. 오후 3:05'), '2026-12-17 15:05');
  assert.equal(p('2026년 12월 17일'), '2026-12-17');
  assert.equal(p('2026-12-17T08:05'), '2026-12-17 08:05');
  assert.equal(p('2026-12-17 08:05:59'), '2026-12-17 08:05');
  assert.equal(p('26-12-17'), '2026-12-17');
  assert.equal(p('20261217'), '2026-12-17');
  assert.equal(p('12/17'), '2026-12-17');
  assert.equal(p('1.2'), '2026-01-02');
  assert.equal(p('12-17', { year: '2025' }), '2025-12-17');
  assert.equal(p('17'), '2026-12-17');
  assert.equal(p('17', { month: '2026-11' }), '2026-11-17');
  assert.equal(p('오늘'), '2026-12-21');
  assert.equal(p('어제 18:00'), '2026-12-20 18:00');
  assert.equal(p('그제'), '2026-12-19');
  assert.equal(p('15:30'), '2026-12-21 15:30');
  for (const bad of ['', '  ', 'abc', '2026-02-30', '13-01', '32', '25:00', '오후 13:00', '12-17 9:75']) assert.equal(p(bad), null, bad);
});

test('fmtCellDate: 같은 해면 연도를 뺀다', () => {
  assert.equal(fmtCellDate('2026-12-17 12:47', '2026'), '12-17 12:47');
  assert.equal(fmtCellDate('2026-12-17', '2026'), '12-17');
  assert.equal(fmtCellDate('2025-12-17', '2026'), '2025-12-17');
  assert.equal(fmtCellDate('', '2026'), '');
  assert.equal(fmtCellDate(undefined, '2026'), '');
});

test('parseTSV / isMultiCell: 엑셀 클립보드 형식', () => {
  assert.deepEqual(parseTSV('a\tb\r\n"c\td"\t"e""f"\n\n"g\nh"\ti\n'), [['a', 'b'], ['c\td', 'e"f'], ['g\nh', 'i']]);
  assert.deepEqual(parseTSV(' 1 \t\t3'), [['1', '', '3']]);
  assert.deepEqual(parseTSV(''), []);
  assert.equal(isMultiCell('abc'), false);
  assert.equal(isMultiCell('abc\n'), false);
  assert.equal(isMultiCell('abc\r\n'), false);
  assert.equal(isMultiCell('a\tb'), true);
  assert.equal(isMultiCell('a\nb'), true);
  assert.deepEqual(splitDetail('[CU] 바나나우유'), { store: 'CU', item: '바나나우유' });
  assert.deepEqual(splitDetail('그냥 내용'), { store: '', item: '그냥 내용' });
});

test('earnFor: 카드 체인 적립 + 가게 적립, 포인트·모르는 결제수단은 적립 없음', () => {
  const m = (list) => Object.fromEntries(list.map((e) => [e.point, e.amount]));
  assert.deepEqual(m(earnFor(cfg, [{ method: 'pay-a', amount: 10000 }], 'CU 역삼점', 10000)), { 'pay-pt': 100, 'card-pt': 50, 'cvs-pt': 100 });
  assert.deepEqual(m(earnFor(cfg, [{ method: 'card-a', amount: 999 }], '', 999)), { 'card-pt': 4 });
  assert.deepEqual(earnFor(cfg, [{ method: 'cvs-pt', amount: 1000 }], '', 1000), []);
  assert.deepEqual(earnFor(cfg, [{ method: '모르는카드', amount: 1000 }], '', 1000), []);
  assert.deepEqual(m(earnFor(cfg, [], 'gs25', 5000)), { 'cvs-pt': 50 });
});

test('guessMapping: 가계부 엑셀 양식(머리글 있음)', () => {
  const rows = [
    ['날짜', '비용', '분류', '정렬', '내역', '상세 내역'],
    ['2026. 12. 17. 오후 12:47', '10000', '1. Food', '3', '회사', '[식당] 점심'],
    ['2026-12-18 08:10', '=1900-1800', '1. Food', '4', '아침', '[CU] 바나나우유'],
    ['2026-12-19 19:00', '45,000', '8. Date', '8', '식사', '[파스타집] 저녁'],
  ];
  const g = guessMapping(cfg, rows, { year: '2026', month: '2026-12' });
  assert.equal(g.header, true);
  assert.deepEqual(g.map, ['date', 'amount', 'skip', 'skip', 'cat', 'detail']);

  let n = 0;
  const r = rowsToTxs(cfg, rows.slice(1).concat([['', '3000', '', '', '간식', '']]), g.map, { year: '2026', month: '2026-12', now: NOW, newId: () => `t${++n}` });
  assert.equal(r.txs.length, 3);
  assert.deepEqual(r.txs.map(omitId), [
    { date: '2026-12-17 12:47', amount: 10000, cat: '회사', store: '식당', item: '점심' },
    { date: '2026-12-18 08:10', amount: 100, expr: '1900-1800', cat: '아침', store: 'CU', item: '바나나우유', earn: { 'cvs-pt': 1 } },
    { date: '2026-12-19 19:00', amount: 45000, cat: '식사', store: '파스타집', item: '저녁' },
  ]);
  assert.deepEqual(r.errors, [{ row: 3, message: '날짜를 읽을 수 없습니다 (빈 칸)' }]);
});

test('guessMapping: 머리글 없이 붙여넣기 — 내용과 붙여넣은 칸 위치로 추측', () => {
  const rows = [
    ['12-19 13:00', '8,000', '외식', '김밥집', '라볶이', '신용카드 A'],
    ['12-20', '12000', '식품', '마트', '장보기', '현금'],
  ];
  const g = guessMapping(cfg, rows, { year: '2026', month: '2026-12', startCol: 0 });
  assert.equal(g.header, false);
  assert.deepEqual(g.map, ['date', 'amount', 'cat', 'store', 'item', 'pay']);
  const r = rowsToTxs(cfg, rows, g.map, { year: '2026', month: '2026-12', now: NOW, newId: () => 'x' });
  assert.deepEqual(r.txs.map(omitId), [
    { date: '2026-12-19 13:00', amount: 8000, cat: '외식', store: '김밥집', item: '라볶이', pay: 'card-a', earn: { 'card-pt': 40 } },
    { date: '2026-12-20', amount: 12000, cat: '식품', store: '마트', item: '장보기', pay: 'cash' },
  ]);
  // 붙여넣기 버튼(칸 위치 모름): 글자 열이 둘이면 가게·내역, 하나면 내역
  assert.deepEqual(guessMapping(cfg, rows, { year: '2026', month: '2026-12' }).map, ['date', 'amount', 'cat', 'store', 'item', 'pay']);
  assert.deepEqual(guessMapping(cfg, [['12-19', '8000', '라볶이'], ['12-20', '12000', '장보기']], { year: '2026', month: '2026-12' }).map, ['date', 'amount', 'item']);
  // 가게 칸에 두 열을 붙여넣으면 가게·내역
  assert.deepEqual(guessMapping(cfg, [['김밥집', '라볶이'], ['마트', '장보기']], { startCol: 3 }).map, ['store', 'item']);
  // 2~8만 원대 금액을 엑셀 날짜 일련번호로 읽지 않는다
  assert.deepEqual(guessMapping(cfg, [['2026-12-01', '45000'], ['2026-12-02', '52000']], { year: '2026', month: '2026-12' }).map, ['date', 'amount']);
  // 금액 열이 둘이면 값이 큰 쪽 (번호 열 제외)
  assert.deepEqual(guessMapping(cfg, [['1', '2026-12-01', '45000'], ['2', '2026-12-02', '5200']], { year: '2026', month: '2026-12' }).map, ['skip', 'date', 'amount']);
});

test('rowsToTxs: 날짜 열의 엑셀 일련번호, 수입 분류, 잘못된 금액', () => {
  const map = ['date', 'amount', 'cat', 'pay', 'memo'];
  const r = rowsToTxs(cfg, [
    ['46373.5', '₩5,000', '교통', '', '출근'],
    ['2026-12-10', '3,000,000원', '급여', '월급통장', ''],
    ['2026-12-11', '1+', '간식', '', ''],
  ], map, { year: '2026', month: '2026-12', now: NOW, newId: () => 'x' });
  assert.deepEqual(r.txs.map(omitId), [
    { date: '2026-12-17 12:00', amount: 5000, cat: '교통', memo: '출근' },
    { date: '2026-12-10', type: 'income', amount: 3000000, cat: '급여', to: 'main' },
  ]);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /금액/);
});

test('dupKey: 날짜(분까지)·금액·분류·가게·내역', () => {
  assert.equal(dupKey({ date: '2026-12-17 12:47:30', amount: 10000.4, cat: '회사', store: '식당', item: '점심', memo: 'x' }), '2026-12-17 12:47|10000|회사|식당|점심');
  assert.equal(dupKey({ date: '2026-12-17', amount: '500' }), '2026-12-17|500|||');
});

test('draftToTx: 새 줄 → 거래', () => {
  const d = (o) => ({ date: '', amount: '', cat: '', store: '', item: '', pay: '', memo: '', ...o });
  const opts = { month: '2026-12', now: NOW };
  const a = draftToTx(cfg, d({ amount: '=1900-1800', cat: '간식', item: '[CU] 바나나우유', pay: '간편결제 A' }), opts);
  assert.deepEqual(omitId(a.tx), { date: NOW, amount: 100, expr: '1900-1800', cat: '간식', store: 'CU', item: '바나나우유', pay: 'pay-a', earn: { 'pay-pt': 1, 'cvs-pt': 1 } });
  assert.ok(a.tx.id);
  assert.equal(draftToTx(cfg, d({ date: '17', amount: '5000' }), opts).tx.date, '2026-12-17');
  assert.equal(draftToTx(cfg, d({ date: '12-21', amount: '5000' }), opts).tx.date, NOW, '오늘 날짜만 쓰면 지금 시각');
  assert.equal(draftToTx(cfg, d({ date: '어제 07:10', amount: '5000' }), opts).tx.date, '2026-12-20 07:10');
  assert.equal(draftToTx(cfg, d({ date: '17', amount: '5000' }), { month: '2026-11', now: NOW }).tx.date, '2026-11-17', '보고 있는 달 기준');
  const inc = draftToTx(cfg, d({ amount: '3,000,000원', cat: '급여', pay: '월급통장' }), opts).tx;
  assert.equal(inc.type, 'income');
  assert.equal(inc.to, 'main');
  assert.equal(inc.pay, undefined);
  assert.equal(inc.earn, undefined);
  const unknown = draftToTx(cfg, d({ amount: '5000', pay: '새 카드' }), opts).tx;
  assert.equal(unknown.pay, '새 카드', '등록되지 않은 결제수단은 글자 그대로');
  assert.deepEqual(draftToTx(cfg, d({}), opts), { error: '금액을 입력하세요', col: 'amount' });
  assert.equal(draftToTx(cfg, d({ amount: '1+' }), opts).col, 'amount');
  assert.equal(draftToTx(cfg, d({ amount: '100', date: '내일모레' }), opts).col, 'date');
});

test('applyCell: 칸 하나 고치기', () => {
  const t0 = { id: 'a1', date: '2026-12-17 12:47', amount: 10000, cat: '회사', store: '식당', item: '점심', pay: 'card-a', earn: { 'card-pt': 50 } };
  const ap = (col, v, t = t0) => applyCell(cfg, t, col, v);
  assert.equal(ap('date', '12-18').tx.date, '2026-12-18 12:47', '날짜만 바꾸면 시각 유지');
  assert.equal(ap('date', '18 08:00').tx.date, '2026-12-18 08:00');
  assert.ok(ap('date', '').error);
  assert.ok(ap('date', '12-40').error);
  assert.deepEqual(ap('amount', '10,000'), { unchanged: true });
  assert.deepEqual(ap('memo', '   '), { unchanged: true });
  const amt = ap('amount', '=12000+8000').tx;
  assert.equal(amt.amount, 20000);
  assert.equal(amt.expr, '12000+8000');
  assert.deepEqual(amt.earn, { 'card-pt': 100 }, '규칙대로 계산된 적립은 함께 바뀐다');
  assert.deepEqual(ap('amount', '20000', { ...t0, earn: { 'card-pt': 77 } }).tx.earn, { 'card-pt': 77 }, '직접 고친 적립은 그대로');
  assert.ok(ap('amount', '').error);
  assert.ok(ap('amount', 'abc').error);
  assert.deepEqual(ap('pay', '간편결제 A').tx.earn, { 'pay-pt': 100, 'card-pt': 50 });
  assert.equal(ap('pay', '간편결제 A').tx.pay, 'pay-a');
  const unk = ap('pay', '새 카드').tx;
  assert.equal(unk.pay, '새 카드');
  assert.equal(unk.earn, undefined);
  assert.deepEqual(ap('store', 'CU').tx.earn, { 'card-pt': 50, 'cvs-pt': 100 });
  assert.deepEqual(ap('item', '[편의점] 커피', { ...t0, store: undefined }).tx.store, '편의점');
  assert.equal(ap('item', '[편의점] 커피').tx.item, '[편의점] 커피', '가게가 있으면 그대로');
  // 지출 ↔ 수입: 분류를 바꾸면 결제수단 ↔ 입금 계좌도 옮긴다
  const toInc = ap('cat', '급여').tx;
  assert.equal(toInc.type, 'income');
  assert.equal(toInc.to, 'card-a');
  assert.equal(toInc.pay, undefined);
  assert.equal(toInc.earn, undefined);
  const inc = { id: 'b1', date: '2026-12-01', type: 'income', amount: 3000000, cat: '급여', to: 'main' };
  const back = ap('cat', '회사', inc).tx;
  assert.equal(back.type, undefined);
  assert.equal(back.pay, 'main');
  assert.equal(back.to, undefined);
  assert.equal(ap('pay', '현금', inc).tx.to, 'cash', '수입의 결제 칸은 입금 계좌');
});
