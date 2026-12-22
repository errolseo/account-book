// @ts-nocheck — 날짜 칸(자세히 기록·잔액 설정의 기준 시각)은 24시간제 글자: 파일 형식 그대로, 또는 시트처럼 읽는다
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readDateText } from '../src/lib/util.ts';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { toDraft, fromDraft } from '../src/features/editor/draft.ts';

const NOW = '2026-12-22 12:00';

test('readDateText: 파일 형식은 그대로 (24시간제), 점·붙여 쓴 날짜·한 자리 시도', () => {
  assert.equal(readDateText('2026-12-20 21:05', NOW), '2026-12-20 21:05');
  assert.equal(readDateText('2026-12-20 00:30', NOW), '2026-12-20 00:30');
  assert.equal(readDateText('2026.12.20 9:05', NOW), '2026-12-20 09:05');
  assert.equal(readDateText('20261220', NOW), '2026-12-20');
  assert.equal(readDateText('2026-12-20', NOW), '2026-12-20', '시각을 안 쓰면 날짜만');
});

test('readDateText: 시트처럼 어제·오늘 시각·연도 없는 날짜 (1월에 적은 12월은 지난해)', () => {
  assert.equal(readDateText('어제 21:30', NOW), '2026-12-21 21:30');
  assert.equal(readDateText('15:30', NOW), '2026-12-22 15:30');
  assert.equal(readDateText('오후 3:05', NOW), '2026-12-22 15:05');
  assert.equal(readDateText('12-20 9:05', NOW), '2026-12-20 09:05');
  assert.equal(readDateText('12-20 9:05', '2027-01-05 10:00'), '2026-12-20 09:05');
});

test('readDateText: 없는 날짜·시각이나 읽을 수 없는 글자는 null', () => {
  for (const v of ['2026-12-20 25:00', '2026-02-30', '2026-12-20 9:65', 'zz', '', null]) assert.equal(readDateText(v, NOW), null, String(v));
});

test('자세히 기록: 날짜 칸 글자를 읽어 저장하고, 읽을 수 없으면 날짜 칸 오류', () => {
  const cfg = normalizeConfig(defaultConfig());
  const d = toDraft({ id: 'x1', date: '2026-12-20 08:00', cat: '회사', amount: 9000 });
  assert.equal(fromDraft(cfg, { ...d, date: '2026-12-20 21:05' }).tx.date, '2026-12-20 21:05');
  assert.equal(fromDraft(cfg, { ...d, date: '2026.12.19 7:30' }).tx.date, '2026-12-19 07:30');
  assert.equal(fromDraft(cfg, { ...d, date: '2026-12-19' }).tx.date, '2026-12-19');
  const bad = fromDraft(cfg, { ...d, date: '2026-12-20 25:00' });
  assert.equal(bad.errors.find((e) => e.field === 'date')?.message, '날짜를 확인하세요 (예: 2026-12-22 14:30, 어제 21:30)');
  // 날짜만 있던 문서는 날짜만 보이고 그대로 저장
  const dOnly = toDraft({ id: 'x2', date: '2026-12-18', cat: '회사', amount: 1000 });
  assert.equal(dOnly.date, '2026-12-18');
  assert.equal(fromDraft(cfg, dOnly).tx.date, '2026-12-18');
});
