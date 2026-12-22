// @ts-nocheck — 붙여넣기 창 계산 (ledger-analytics#2: findDups·기록으로 빈 분류 채우기, tx-ui#8: 읽은 값 미리보기·요약)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { planPaste, readNote, pasteSummary, dupNote } from '../src/features/tx/pastePlan.ts';

const NOW = '2026-12-21 09:30';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '월급통장', kind: 'bank' }],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31 }],
});
const ids = () => { let n = 0; return () => `p${++n}`; };
const opts = () => ({ year: '2026', month: '2026-12', now: NOW, newId: ids() });
const existing = [
  { id: 'e1', date: '2026-12-16', item: '버스', cat: '대중교통', amount: 1450, pay: 'card-a' },
  { id: 'e2', date: '2026-12-17 08:42', store: '스타벅스 역삼점', cat: '음료', amount: 4500, pay: 'card-a' },
  { id: 'e3', date: '2026-12-02', store: 'CU', cat: '간식', amount: 1500, pay: 'card-a' },
];

test('planPaste: 같은 버스비 두 줄 중 기존 건수만큼만 같은 내역으로 보고, 시각·지점명이 달라도 같은 거래를 찾는다', () => {
  const st = {
    header: true,
    map: ['date', 'amount', 'cat', 'store', 'item'],
    rows: [
      ['날짜', '금액', '분류', '가게', '내역'],
      ['2026-12-16', '1450', '대중교통', '', '버스'],
      ['2026-12-16', '1450', '대중교통', '', '버스'],
      ['내일모레', '100', '', '', '읽지 못하는 줄'],
      ['12-17', '4,500원', '', '스타벅스', '라떼'],
      ['2026-12-19', '=1900-1800', '', 'CU 역삼점', '우유'],
    ],
  };
  const p = planPaste(cfg, existing, st, opts());
  assert.equal(p.body.length, 5, '머리글은 뺀다');
  assert.deepEqual(p.byRow.map((t) => t?.id ?? null), ['p1', 'p2', null, 'p3', 'p4'], '못 읽은 줄 자리는 비운다');
  assert.deepEqual(p.errors.map((e) => e.row), [2]);
  assert.deepEqual([...p.dupOf.keys()], ['p1', 'p3']);
  assert.equal(p.dupOf.get('p3')[0].id, 'e2');
  assert.equal(p.byRow[3].cat, '음료', '빈 분류는 같은 가게의 지난 기록으로');
  assert.equal(p.byRow[4].cat, '간식', '지점명이 달라도 같은 가게');
  assert.equal(p.byRow[4].pay, undefined, '결제수단은 추측하지 않는다');
});

test('readNote: 원문과 다르게 읽은 날짜·금액만 작게 보인다', () => {
  const o = opts();
  const t = { date: '2026-12-17', amount: 100 };
  assert.equal(readNote('date', '12-17', t, o), '2026-12-17');
  assert.equal(readNote('date', '2026-12-17', t, o), '');
  assert.equal(readNote('date', '2026. 12. 17. 오후 12:47', { date: '2026-12-17 12:47' }, o), '2026-12-17 12:47');
  assert.equal(readNote('amount', '=1900-1800', t, o), '100');
  assert.equal(readNote('amount', '100', t, o), '');
  assert.equal(readNote('amount', '₩ 4,500원', { amount: 4500 }, o), '');
  assert.equal(readNote('amount', '-3,000', { amount: -3000 }, o), '');
  assert.equal(readNote('item', '아무거나', t, o), '');
  // 못 읽은 줄: 어느 칸이 문제인지
  assert.equal(readNote('date', '내일모레', null, o), '읽을 수 없음');
  assert.equal(readNote('date', '', null, o), '읽을 수 없음');
  assert.equal(readNote('date', '12-17', null, o), '');
  assert.equal(readNote('amount', 'abc', null, o), '읽을 수 없음');
  assert.equal(readNote('amount', '1,000', null, o), '');
});

test('pasteSummary: 날짜 범위와 지출·수입 건수·합계', () => {
  assert.equal(pasteSummary([]), '');
  assert.equal(pasteSummary([{ date: '2026-12-17 12:00', amount: 4500 }]), '2026-12-17 · 지출 1건 4,500원');
  assert.equal(
    pasteSummary([
      { date: '2026-12-17', amount: 1000 },
      { date: '2026-11-02 08:00', amount: 234000 },
      { date: '2026-12-10', type: 'income', cat: '급여', amount: 3000000 },
      { date: '2026-12-01', amount: 1000000 },
    ]),
    '2026-11-02 ~ 2026-12-17 · 지출 3건 1,235,000원 · 수입 1건 3,000,000원',
  );
});

test('dupNote: 같아 보이는 기존 내역과 그 근거', () => {
  const byId = new Map(existing.map((t) => [t.id, t]));
  assert.equal(dupNote(cfg, byId, [{ id: 'e2', score: 80, reasons: ['금액 같음', '같은 날'] }], '2026'), '12-17 08:42 스타벅스 역삼점 4,500원 (금액 같음 · 같은 날)');
  assert.equal(dupNote(cfg, byId, undefined, '2026'), '');
  assert.equal(dupNote(cfg, byId, [{ id: 'gone', score: 1, reasons: [] }], '2026'), '');
});
