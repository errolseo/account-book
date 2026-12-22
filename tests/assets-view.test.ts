// @ts-nocheck — 자산·홈 화면의 잔액 부족 예상과 포인트 흐름 표시 (money-8, money-11)
// 잔액 부족은 그 사이 가장 낮을 때(low)로: 결제일에 모자라고 뒤에 예정 입금이 있어도 경고하고 그때를 보인다.
// 포인트 적립·사용은 환불로 되돌린 몫을 뺀 값이라 음수일 수 있다: 부호를 그대로 보이고 숨기지 않는다.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createElement as h, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger } from '../src/lib/ledger.ts';
import { AccountCard } from '../src/features/assets/AccountCard.tsx';
import { balanceCells, FlowText, netWon } from '../src/features/assets/Assets.tsx';

const NOW = '2026-12-21 09:00';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '주거래', kind: 'bank' }, { id: 'living', name: '생활비 통장', kind: 'bank' }],
  cards: [{ id: 'card-b', name: '카드 B', kind: 'credit', account: 'living', payDay: 25, closeDay: 11, payMonthOffset: 0 }],
});
const base = [
  { id: 'b0', type: 'balance', date: '2026-12-01', account: 'living', balance: 100000 },
  { id: 'b1', type: 'balance', date: '2026-12-01', account: 'main', balance: 5000000 },
  { id: 'a', date: '2026-12-05 10:00', amount: 300000, pay: 'card-b' }, // 12/25 결제
];
const refill = { id: 'plan', type: 'transfer', date: '2026-12-26', amount: 500000, from: 'main', to: 'living' };
const state = (txs, id = 'living') => { const L = buildLedger(cfg, txs, NOW); return [L.accounts.get(id), L.horizon]; };
const text = (el) => renderToStaticMarkup(el).replace(/<[^>]+>/g, '');

test('AccountCard: 결제일에 모자라고 뒤에 예정 입금이 있어도 잔액 부족 예상과 그때를 보인다 (money-8)', () => {
  const [s, horizon] = state([...base, refill]);
  const html = renderToStaticMarkup(h(AccountCard, { s, horizon }));
  const t = text(h(AccountCard, { s, horizon }));
  assert.match(t, /잔액 부족 예상 · 12\/25 출금 후 −200,000원/);
  assert.match(t, /12\/26 입금 후300,000원/, '마지막 예정 뒤 잔액도 그대로 보인다');
  assert.match(html, /border-crit/);
});

test('AccountCard: 예정 없이 지금 잔액이 0 아래면 ‘잔액 부족 · 현재 잔액’을 보이고 ‘예정 없음’은 빼고 (money-8)', () => {
  const [s, horizon] = state([{ id: 'b0', type: 'balance', date: '2026-12-20', account: 'living', balance: -50000 }]);
  const t = text(h(AccountCard, { s, horizon }));
  assert.match(t, /잔액 부족 · 현재 잔액 −50,000원/);
  assert.doesNotMatch(t, /한 달 안 예정 없음/);
  const [ok] = state([{ id: 'b0', type: 'balance', date: '2026-12-20', account: 'living', balance: 50000 }]);
  assert.match(text(h(AccountCard, { s: ok, horizon })), /한 달 안 예정 없음/);
  assert.doesNotMatch(text(h(AccountCard, { s: ok, horizon })), /잔액 부족/);
});

test('balanceCells: 잔액 부족이면 그때(빨강), 아니면 마지막 예정 뒤 잔액 (money-8)', () => {
  const [short, horizon] = state([...base, refill]);
  const c = balanceCells(short, horizon);
  assert.equal(c.tone, 'crit');
  assert.match(text(h(Fragment, null, c.valueSub)), /^12\/25 출금 후 −200,000원$/);
  const [fine] = state([...base.slice(0, 2), refill]);
  const d = balanceCells(fine, horizon);
  assert.equal(d.tone, undefined);
  assert.match(text(h(Fragment, null, d.valueSub)), /^12\/26 입금 후 600,000원$/);
});

test('FlowText·netWon: 되돌린 적립·돌려받은 포인트는 부호대로, 0 이 아닌 쪽은 숨기지 않는다 (money-11)', () => {
  const f = (o) => ({ account: { id: 'p', name: 'P' }, state: null, earned: 0, used: 0, converted: 0, rate: 1, ...o });
  assert.equal(text(h(FlowText, { f: f({ earned: 1200, used: 300 }) })), '+1,200 / −300');
  assert.match(renderToStaticMarkup(h(FlowText, { f: f({ earned: 1200 }) })), /text-good-ink/);
  assert.equal(text(h(FlowText, { f: f({ earned: -30, used: -500 }) })), '−30 / +500');
  assert.doesNotMatch(renderToStaticMarkup(h(FlowText, { f: f({ earned: -30 }) })), /text-good-ink/, '되돌린 적립은 초록이 아니다');
  // 전환이 있으면 0 인 쪽은 빼지만, 음수는 남긴다
  assert.equal(text(h(FlowText, { f: f({ earned: -30, converted: 1000 }) })), '−30 · 전환 +1,000');
  assert.equal(text(h(FlowText, { f: f({ converted: -1000 }) })), '전환 −1,000');
  assert.equal(netWon(-300), '−300원');
  assert.equal(netWon(1200), '1,200원');
});

test('AccountCard: 마지막 예정 뒤가 가장 낮으면 ‘잔액 부족 예상 −금액’ 한 줄 (같은 말을 두 번 하지 않음) (money-8)', () => {
  const [s, horizon] = state(base);
  const t = text(h(AccountCard, { s, horizon }));
  assert.match(t, /잔액 부족 예상−200,000원/);
  assert.equal((t.match(/잔액 부족/g) || []).length, 1, t);
  assert.doesNotMatch(t, /출금 후/);
  const c = balanceCells(s, horizon);
  assert.match(text(h(Fragment, null, c.valueSub)), /^12\/25 출금 후 −200,000원$/);
});
