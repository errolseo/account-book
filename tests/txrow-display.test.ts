// @ts-nocheck — 목록 줄 표시 (wave 4): 환불의 부호(하루 합계·적립 칩, uitx-7), 목록에 없는 분류·등록되지 않은 결제수단 표시(C7)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { PayChips, TxRow } from '../src/components/tx.tsx';
import { dayTotalText } from '../src/features/tx/list.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'card-pt', name: '카드 포인트', kind: 'point', unit: 'P', rate: 1 },
    { id: 'cvs-pt', name: '편의점 포인트', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31 },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'main' },
  ],
});
const text = (el) => renderToStaticMarkup(el).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('dayTotalText: 하루 합계는 환불이 더 크면 + 로 (두 부호를 겹쳐 쓰지 않는다, uitx-7)', () => {
  assert.equal(dayTotalText(-10000), '+10,000원');
  assert.equal(dayTotalText(12000), '−12,000원');
  assert.equal(dayTotalText(0), '');
});

test('PayChips: 환불의 적립 되돌리기·돌려받은 결제는 − 로 (uitx-7)', () => {
  const refund = { id: 'r', date: '2026-12-20 10:00', amount: -10000, pay: 'card-a', earn: { 'card-pt': -50 }, refundOf: 'o' };
  const html = renderToStaticMarkup(h(PayChips, { cfg, t: refund }));
  assert.doesNotMatch(html, /\+-|\+−/);
  assert.match(text(h(PayChips, { cfg, t: refund })), /−50P/);
  assert.match(text(h(PayChips, { cfg, t: { ...refund, earn: { 'card-pt': 50 }, amount: 10000 } })), /\+50P/, '적립은 그대로 +');
  // 나눠 낸 결제의 환불: 포인트·카드 몫도 − 로 (하이픈이 아니라 빼기 부호)
  const split = { id: 's', date: '2026-12-20 10:00', amount: -1900, pay: [{ method: 'cvs-pt', amount: -1800 }, { method: 'check' }], refundOf: 'o' };
  const s = text(h(PayChips, { cfg, t: split }));
  assert.match(s, /편의점 포인트 −1,800P/);
  assert.match(s, /체크카드 −100/);
  assert.doesNotMatch(s, /-\d/);
});

test('TxRow: 목록에 없는 분류는 주의 칩으로, 등록되지 않은 결제수단·입금 계좌도 (C7)', () => {
  const row = (t) => renderToStaticMarkup(h(TxRow, { cfg, t }));
  const known = row({ id: 'k', date: '2026-12-20 10:00', cat: '외식', amount: 9000, store: '식당', pay: 'card-a' });
  assert.doesNotMatch(known, /분류 목록에 없는/);
  const odd = row({ id: 'u', date: '2026-12-20 10:00', cat: '반려동물', amount: 9000, store: '동물병원', pay: 'card-a' });
  assert.match(odd, /title="분류 목록에 없는 소분류예요[^"]*"[^>]*>반려동물</);
  assert.doesNotMatch(row({ id: 'a', date: '2026-12-20 10:00', cat: '1. Food/외식', amount: 1, store: 'x' }), /분류 목록에 없는/, '대분류/소분류로 적은 것은 아는 분류');
  assert.match(row({ id: 'p', date: '2026-12-20 10:00', cat: '외식', amount: 1, store: 'x', pay: '모르는카드' }), /모르는카드\?/, '결제수단은 원래대로 ? 칩');
  const inc = row({ id: 'i', date: '2026-12-20 10:00', type: 'income', cat: '급여', amount: 1000, to: '모르는통장' });
  assert.match(inc, /title="등록되지 않은 입금 계좌[^"]*"[^>]*>모르는통장\?</);
  assert.doesNotMatch(row({ id: 'i2', date: '2026-12-20 10:00', type: 'income', cat: '급여', amount: 1000, to: 'main' }), /등록되지 않은/);
});
