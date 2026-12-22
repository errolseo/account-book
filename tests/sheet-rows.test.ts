// @ts-nocheck — 시트 줄 (wave 4): 모든 기간 보기의 달 묶음은 읽을 수 있는 날짜만(uitx-8), 환불 줄의 금액을 고치면 적립 되돌리기도
// 원래 결제의 비율로(money-10), 빈 시트의 글(C4). wave 6: 새 줄을 추가한 뒤 남기는 날짜(money-1), 저장된 줄이 바뀔 때의 칸 상태(ui-1)
// wave 7: 남긴 날은 보는 달의 날이면 일만 보이고, 기간을 바꿔도 그날 (w7-input-2)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { validateTx } from '../src/lib/validate.ts';
import { periodOf } from '../src/lib/period.ts';
import { draftToTx, EMPTY_DRAFT, SPLIT_REFUSE } from '../src/lib/sheet.ts';
import { monthGroups, applyEdit, carryDate, carryDraft, draftDateText, cellOnStored } from '../src/features/tx/sheetView.ts';
import { sheetEmptyText } from '../src/features/tx/list.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '월급통장', kind: 'bank' }, { id: 'card-pt', name: '카드 포인트', kind: 'point', unit: 'P', rate: 1 }],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31, earn: { 'card-pt': 0.01 } }],
});

test('monthGroups: 읽을 수 없는 날짜·날짜 없음은 달로 묶지 않고 끝의 한 묶음 (uitx-8)', () => {
  const rows = [{ id: 'b1', date: '2026-13-01' }, { id: 'a', date: '2026-12-20' }, { id: 'b2', date: '12/17' }, { id: 'b3' }];
  assert.deepEqual(monthGroups(rows, true).map((g) => [g.ym, g.rows.map((t) => t.id).join(',')]), [['2026-12', 'a'], ['', 'b1,b2,b3']]);
  assert.deepEqual(monthGroups([{ id: 'x', date: '2026-02-30' }, { id: 'y', date: '2026-01-31 10:00' }], true).map((g) => g.ym), ['2026-01', ''], '없는 날');
  assert.deepEqual(monthGroups(rows, false), [{ ym: null, rows }], '달 경계가 없으면 그대로 한 묶음');
});

test('applyEdit: 환불 줄의 금액을 고치면 원래 결제를 찾아 적립 되돌리기를 새 금액 비율로 (money-10)', () => {
  const orig = { id: 'o', date: '2026-12-10 12:00', cat: '외식', amount: 100000, store: '식당', pay: 'card-a', earn: { 'card-pt': 1000 } };
  const refund = { id: 'r', date: '2026-12-12 12:00', cat: '외식', amount: -100000, store: '식당', pay: 'card-a', earn: { 'card-pt': -1000 }, refundOf: 'o' };
  const find = (id) => (id === 'o' ? orig : null);
  const r = applyEdit(cfg, refund, 'amount', '-50000', find);
  assert.equal(r.error, undefined);
  assert.equal(r.tx.amount, -50000);
  assert.deepEqual(r.tx.earn, { 'card-pt': -500 });
  // 원래 결제를 찾을 수 없으면 적립은 그대로 (어림하지 않는다)
  assert.deepEqual(applyEdit(cfg, refund, 'amount', '-50000', () => null).tx.earn, { 'card-pt': -1000 });
  // 나눠 낸 결제: 차액은 나머지(마지막 카드) 몫으로, 결과는 검사를 통과한다
  const split = { id: 's1', date: '2026-12-20 10:00', amount: 10000, store: 'CU', cat: '간식', pay: { 'card-pt': 3000, 'card-a': 7000 } };
  const s = applyEdit(cfg, split, 'amount', '12000', find);
  assert.ok(s.error || validateTx(cfg, s.tx).every((i) => i.level !== 'error'), JSON.stringify(s));
});

test('sheetEmptyText: 빈 시트의 글 — 조건 탓이면 그렇게, 지난 기간은 "아직" 없이 (C4)', () => {
  const today = '2026-12-21';
  assert.equal(sheetEmptyText(periodOf('2026-12'), today, false), '이번 달에는 아직 기록이 없습니다. 맨 위 줄에 적고 Enter를 누르면 추가됩니다.');
  assert.equal(sheetEmptyText(periodOf('2026-11'), today, false), '2026년 11월에는 기록이 없습니다. 맨 위 줄에 적고 Enter를 누르면 추가됩니다.');
  assert.equal(sheetEmptyText(periodOf('2026-12'), today, true), '조건에 맞는 내역이 없습니다.', '분류·검색·모든 기간·날짜 확인 필요 보기');
});

test('carryDate: 새 줄을 추가한 뒤 남기는 날짜는 다시 같은 날로 읽힌다 — 지난해·먼 달을 채울 때 다음 줄의 연도가 바뀌지 않게 (money-1)', () => {
  // 연도 없는 'MM-DD'는 보는 기간이 아니라 오늘 기준으로 읽는다(money-7). 예전에는 보는 해와 같으면 연도를 빼고 남겨서
  // 2026년 1월을 채울 때 둘째 줄부터 2027-01-17 이 되었다
  const NOW = '2026-12-21 19:00';
  for (const month of ['2026-01', '2026-02', '2025-12', '2027-03', '2026-10', '2026-12']) {
    const a = draftToTx(cfg, { ...EMPTY_DRAFT, date: '17', amount: '1000' }, { month, now: NOW }).tx.date;
    assert.equal(a, `${month}-17`);
    let date = a;
    for (let i = 0; i < 2; i++) { // 이어서 두 줄 더
      const carried = carryDate(date.slice(0, 10), NOW);
      date = draftToTx(cfg, { ...EMPTY_DRAFT, date: carried, amount: '2000' }, { month, now: NOW }).tx.date;
      assert.equal(date, a, `${month}: 남긴 날짜 ${carried}`);
    }
  }
  assert.equal(carryDate('2026-12-17', NOW), '12-17', '최근 날짜는 예전처럼 연도 없이');
  assert.equal(carryDate('2027-01-05', NOW), '01-05', '2개월 안의 예정');
  assert.equal(carryDate('2026-01-17', NOW), '2026-01-17', '연도 없이 남기면 2027-01-17 로 읽히는 날');
  assert.equal(carryDate('2025-12-17', NOW), '2025-12-17');
  assert.equal(carryDate('2027-03-17', NOW), '2027-03-17');
  assert.equal(carryDate('2024-02-29', NOW), '2024-02-29', '윤날');
  // 오늘을 남기면 다음 줄도 오늘 (지금 시각)
  assert.equal(draftToTx(cfg, { ...EMPTY_DRAFT, date: carryDate('2026-12-21', NOW), amount: '1' }, { month: '2026-02', now: NOW }).tx.date, NOW);
});

test('carryDate: 보는 달(일만 적은 날짜를 읽는 달)의 날이면 일만 남긴다 — 좁은 화면의 날짜 칸(4rem)에는 연도까지 적은 날짜가 "2026-"까지만 보였다 (w7-input-2)', () => {
  const NOW = '2026-12-22 19:00';
  // 2026년 1월을 채울 때: '17' → 2026-01-17, 남기는 날짜도 '17'
  assert.equal(carryDate('2026-01-17', NOW, '2026-01'), '17');
  assert.equal(draftToTx(cfg, { ...EMPTY_DRAFT, date: '17', amount: '1' }, { month: '2026-01', now: NOW }).tx.date, '2026-01-17');
  assert.equal(carryDate('2026-01-05', NOW, '2026-01'), '5');
  assert.equal(carryDate('2026-12-17', NOW, '2026-12'), '17', '이번 달');
  // 보는 달이 아닌 날은 money-1 대로: 'MM-DD'가 그날로 읽히면 그렇게, 아니면 연도까지
  assert.equal(carryDate('2026-11-30', NOW, '2026-12'), '11-30');
  assert.equal(carryDate('2025-12-31', NOW, '2026-01'), '2025-12-31');
  // 어느 달을 보든 남긴 글은 다시 그날로 읽힌다 (오늘이면 지금 시각)
  const days = ['2024-02-29', '2025-01-31', '2025-12-01', '2026-01-17', '2026-02-28', '2026-10-31', '2026-12-22', '2027-01-05', '2027-02-22', '2027-03-17'];
  const months = ['2024-02', '2025-01', '2025-12', '2026-01', '2026-02', '2026-10', '2026-12', '2027-01', '2027-03'];
  for (const day of days) {
    for (const month of months) {
      const text = carryDate(day, NOW, month);
      const got = draftToTx(cfg, { ...EMPTY_DRAFT, date: text, amount: '1' }, { month, now: NOW }).tx?.date;
      assert.equal(got, day === NOW.slice(0, 10) ? NOW : day, `${month} 을 보며 ${day} → '${text}'`);
      if (day.startsWith(`${month}-`)) assert.equal(text, String(+day.slice(8)), `${month} 의 날은 일만`);
    }
  }
});

test('carryDraft: 추가한 뒤 남긴 날은 보는 기간을 바꿔도 그날로 추가된다 — 칸에는 지금 보는 달에 맞춰 짧게 (w7-input-2)', () => {
  const NOW = '2026-12-22 19:00';
  // 2026년 1월을 보며 '17' 추가 → 새 줄에는 그날이 남고 칸에는 '17'
  const t = draftToTx(cfg, { ...EMPTY_DRAFT, date: '17', amount: '1000', store: '가게A' }, { month: '2026-01', now: NOW }).tx;
  const d = carryDraft({ ...EMPTY_DRAFT, date: '17', amount: '1000', store: '가게A' }, t.date);
  assert.equal(draftDateText(d, NOW, '2026-01'), '17');
  assert.deepEqual([d.amount, d.store, d.cat], ['', '', ''], '날짜 말고는 비운다');
  assert.equal(draftToTx(cfg, { ...d, amount: '2000' }, { month: '2026-01', now: NOW }).tx.date, '2026-01-17');
  // 2월로 옮기면 칸에는 연도까지 ('17'로 보이면 2월 17일로 읽힌다), 그대로 추가하면 1월 17일 (보는 기간과 상관없이)
  assert.equal(draftDateText(d, NOW, '2026-02'), '2026-01-17');
  assert.equal(draftToTx(cfg, { ...d, amount: '2000' }, { month: '2026-02', now: NOW }).tx.date, '2026-01-17');
  // 남긴 날로 또 추가하면 또 그날
  assert.equal(draftDateText(carryDraft({ ...d, amount: '2000' }, '2026-01-17'), NOW, '2026-01'), '17');
  // 오늘(지금 시각)도 날만 남긴다: 다음 줄도 오늘의 지금 시각
  const today = carryDraft({ ...EMPTY_DRAFT, date: '22', amount: '1' }, NOW);
  assert.equal(draftDateText(today, NOW, '2026-12'), '22');
  assert.equal(draftToTx(cfg, { ...today, amount: '1' }, { month: '2026-12', now: NOW }).tx.date, NOW);
  // 날짜를 비워 두고 추가했으면(지금) 남기지 않는다. 적은 날짜 칸은 적은 그대로 보인다
  assert.deepEqual(carryDraft({ ...EMPTY_DRAFT, amount: '1' }, NOW), { ...EMPTY_DRAFT });
  assert.equal(draftDateText({ ...EMPTY_DRAFT, date: '2026-01-17' }, NOW, '2026-01'), '2026-01-17');
});

test('cellOnStored: 저장된 줄이 바뀌면(편집 창·되돌리기·동기화) 칸의 저장하지 못한 값과 저장 중인 값은 버린다 (ui-1)', () => {
  // 예전: 나눠 낸 결제의 금액을 시트에서 못 고쳐(빨간 1500) 알림대로 편집 창에서 고쳐도, 칸은 빨간 1500 을 그대로 보였다
  const bad = { value: '1500', error: SPLIT_REFUSE };
  assert.deepEqual(cellOnStored({ edit: null, pending: null, bad }, '1600', false), { edit: null, pending: null, bad: null }, '저장된 1,600 이 보인다');
  assert.deepEqual(cellOnStored({ edit: null, pending: '1500', bad: null }, '1600', false), { edit: null, pending: null, bad: null });
  // 칸에 들어와 있지만 아직 치지 않았으면 새 원문을 보이고, 치던 글자는 그대로 둔다
  assert.deepEqual(cellOnStored({ edit: { value: '1500', orig: '1700' }, pending: null, bad }, '1600', false), { edit: { value: '1600', orig: '1600' }, pending: null, bad: null });
  assert.deepEqual(cellOnStored({ edit: { value: '15', orig: '1700' }, pending: null, bad: null }, '1600', true), { edit: { value: '15', orig: '1700' }, pending: null, bad: null });
  const idle = { edit: null, pending: null, bad: null };
  assert.equal(cellOnStored(idle, '1600', false), idle, '바뀔 것이 없으면 같은 객체 (칸을 다시 그리지 않는다)');
});
