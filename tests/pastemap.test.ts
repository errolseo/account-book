// @ts-nocheck — 붙여넣기 열 추측: 날짜·금액이라고 적은 머리글은 (다른 열이 가져가지 않았으면) 그 열이 된다,
// 읽지 못한 칸은 그 줄만 오류 (wave-2 handoff C11)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { guessMapping, rowsToTxs } from '../src/lib/paste.ts';

const cfg = normalizeConfig({ ...defaultConfig() });
const opts = { year: '2026', month: '2026-12', now: '2026-12-21 09:30' };

test('guessMapping: 값의 80%를 못 읽어도 \'날짜\' 머리글 열은 날짜', () => {
  const rows = [
    ['날짜', '금액', '내용'],
    ['12/17', '4,500', '커피'],
    ['어제쯤', '1,000', '버스'],
    ['모름', '2,000', '간식'],
  ];
  const g = guessMapping(cfg, rows, opts);
  assert.equal(g.header, true);
  assert.deepEqual(g.map, ['date', 'amount', 'item'], '예전: 날짜 열이 가게로, 모든 줄이 날짜 오류');
  let n = 0;
  const r = rowsToTxs(cfg, rows.slice(1), g.map, { ...opts, newId: () => `p${++n}` });
  assert.deepEqual(r.txs.map((t) => [t.date, t.amount, t.item]), [['2026-12-17', 4500, '커피']]);
  assert.deepEqual(r.errors, [{ row: 1, message: '날짜를 읽을 수 없습니다 (어제쯤)' }, { row: 2, message: '날짜를 읽을 수 없습니다 (모름)' }]);
});

test('guessMapping: \'금액\' 머리글 열도 (값을 못 읽는 줄은 그 줄만 오류)', () => {
  const rows = [
    ['일자', '금액', '가게', '메모'],
    ['2026-12-01', '4500', '카페', 'a'],
    ['2026-12-02', '무료', '도서관', 'b'],
    ['2026-12-03', '확인 중', '마트', 'c'],
  ];
  const g = guessMapping(cfg, rows, opts);
  assert.deepEqual(g.map, ['date', 'amount', 'store', 'memo']);
  const r = rowsToTxs(cfg, rows.slice(1), g.map, { ...opts, newId: () => 'x' });
  assert.equal(r.txs.length, 1);
  assert.deepEqual(r.errors.map((e) => e.row), [1, 2]);
});

test('guessMapping: 내용으로 이미 정한 날짜 열이 있으면 머리글은 이기지 않는다', () => {
  const rows = [
    ['날짜', '거래일', '금액'],
    ['메모1', '2026-12-01', '4500'],
    ['메모2', '2026-12-02', '5000'],
  ];
  assert.deepEqual(guessMapping(cfg, rows, opts).map, ['item', 'date', 'amount']);
});
