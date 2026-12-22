// @ts-nocheck — 연도 없이 적은 날짜(12/28, 12-30): 보고 있는 기간이 아니라 오늘 기준으로 연도를 고른다 (money-7, 리드 결정).
// 오늘부터 2개월 뒤까지의 1년 안의 날: 1월 초에 지난 12월 명세서를 붙여넣거나 시트에 12-30 을 적으면 다음 해 12월이 되던 문제
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { parseDateInput, addMonthsDate } from '../src/lib/util.ts';
import { rowsToTxs, readDate, undatedLatest } from '../src/lib/paste.ts';
import { draftToTx, EMPTY_DRAFT } from '../src/lib/sheet.ts';
import { planPaste } from '../src/features/tx/pastePlan.ts';

const cfg = normalizeConfig({ ...defaultConfig() });
const JAN5 = '2027-01-05 20:00', DEC21 = '2026-12-21 09:00';
const ids = () => { let n = 0; return () => `p${++n}`; };

test('planPaste: 1월 초에 붙여넣은 12/28·12/31 은 지난해 12월, 01/02 는 올해', () => {
  const rows = [['12/28', '32,900', '쿠팡'], ['12/31', '4,500', '스타벅스'], ['01/02', '12,000', '김밥집']];
  const p = planPaste(cfg, [], { rows, map: ['date', 'amount', 'store'], header: false }, { year: '2027', month: '2027-01', now: JAN5, newId: ids() });
  assert.deepEqual(p.txs.map((t) => t.date), ['2026-12-28', '2026-12-31', '2027-01-02']);
  // 붙여넣기 창은 now 를 넘기지 않는다: 기본은 지금 시각
  const r = rowsToTxs(cfg, [['12/28', '1000']], ['date', 'amount'], { year: '2027', month: '2027-01', now: JAN5, newId: ids() });
  assert.equal(r.txs[0].date, '2026-12-28');
  // 12월을 보면서 붙여넣어도 같다 (12~1월에 걸친 명세서)
  const q = planPaste(cfg, [], { rows, map: ['date', 'amount', 'store'], header: false }, { year: '2026', month: '2026-12', now: JAN5, newId: ids() });
  assert.deepEqual(q.txs.map((t) => t.date), ['2026-12-28', '2026-12-31', '2027-01-02']);
});

test('draftToTx: 1월에 시트 새 줄에 적은 12-30 은 지난해, 다음 달 예정은 다음 해, 보는 기간과 상관없이 오늘 기준', () => {
  const d = (date) => ({ ...EMPTY_DRAFT, date, amount: '5000', store: 'x' });
  assert.equal(draftToTx(cfg, d('12-30'), { month: '2027-01', now: JAN5 }).tx.date, '2026-12-30');
  assert.equal(draftToTx(cfg, d('12-30 13:10'), { month: '2027-01', now: JAN5 }).tx.date, '2026-12-30 13:10');
  assert.equal(draftToTx(cfg, d('12-30'), { month: '2026-12', now: DEC21 }).tx.date, '2026-12-30', '9일 뒤 예정은 그대로');
  assert.equal(draftToTx(cfg, d('1-5'), { month: '2027-01', now: DEC21 }).tx.date, '2027-01-05', '다음 달 예정');
  assert.equal(draftToTx(cfg, d('1-5'), { month: '2026-12', now: DEC21 }).tx.date, '2027-01-05', '이번 달을 보면서 적어도');
  assert.equal(draftToTx(cfg, d('3-15'), { month: '2026-12', now: DEC21 }).tx.date, '2026-03-15', '2개월보다 먼 날은 지난 날');
  assert.equal(draftToTx(cfg, d('3-15'), { month: '2025-03', now: DEC21 }).tx.date, '2026-03-15', '지난 해를 보고 있어도 오늘 기준 (그 해는 연도를 적는다)');
  assert.equal(draftToTx(cfg, d('2027-12-30'), { month: '2027-01', now: JAN5 }).tx.date, '2027-12-30', '연도를 적으면 그대로');
  assert.equal(draftToTx(cfg, d('28'), { month: '2027-12', now: JAN5 }).tx.date, '2027-12-28', '일만 적으면 보는 달');
});

test('parseDateInput: latest — 연도를 적지 않은 날짜는 latest 이전(포함) 1년 안의 날', () => {
  const latest = undatedLatest(JAN5);
  assert.equal(latest, '2027-03-05', '오늘부터 2개월 뒤');
  assert.equal(parseDateInput('12-28', { now: JAN5, latest }), '2026-12-28');
  assert.equal(parseDateInput('3-5', { now: JAN5, latest }), '2027-03-05', '그날까지는 올해');
  assert.equal(parseDateInput('3-6', { now: JAN5, latest }), '2026-03-06');
  assert.equal(parseDateInput('7-5', { now: JAN5, latest }), '2026-07-05');
  assert.equal(parseDateInput('12.28 오후 1:05', { now: JAN5, latest }), '2026-12-28 13:05');
  assert.equal(parseDateInput('12-28', { now: JAN5 }), '2027-12-28', 'latest 를 주지 않으면 예전처럼 (기존 행의 날짜 고치기)');
  assert.equal(parseDateInput('12-28', { now: JAN5, year: '2028', latest }), '2026-12-28', 'latest 를 주면 opts.year 는 쓰지 않는다');
  assert.equal(parseDateInput('17', { now: JAN5, month: '2026-11', latest }), '2026-11-17', '일만 적으면 예전처럼 opts.month');
  assert.equal(parseDateInput('2027-12-28', { now: JAN5, latest }), '2027-12-28', '연도를 적으면 그대로');
  assert.equal(parseDateInput('27-12-28', { now: JAN5, latest }), '2027-12-28');
  assert.equal(parseDateInput('12-30', { now: DEC21 }), '2026-12-30');
  assert.equal(parseDateInput('12-30', { now: DEC21, latest: undatedLatest(DEC21) }), '2026-12-30');
  assert.equal(parseDateInput('2-29', { now: '2028-12-21 09:00', latest: '2029-02-21' }), '2028-02-29', '윤년 2월 29일');
  assert.equal(parseDateInput('2-29', { now: DEC21, latest: undatedLatest(DEC21) }), null, '그 1년 안에 없는 날짜는 읽지 못한다');
  assert.equal(readDate('12/28', { now: JAN5, year: '2027', month: '2027-01', latest }), '2026-12-28');
});

test('addMonthsDate: k개월 뒤 같은 날 (없는 날은 말일)', () => {
  assert.equal(addMonthsDate('2027-01-05', 6), '2027-07-05');
  assert.equal(addMonthsDate('2026-08-31', 6), '2027-02-28');
  assert.equal(addMonthsDate('2026-12-21', 1), '2027-01-21');
  assert.equal(addMonthsDate('2026-03-31', -1), '2026-02-28');
});
