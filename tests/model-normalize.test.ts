// @ts-nocheck — 읽은 문서 정규화: 결제수단·적립·할부 안의 숫자 글자 (wave 4: C13)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { normalizeTx, earnList, payList, parseFiles } from '../src/lib/model.ts';

test('normalizeTx: pay 의 모든 모양(맵·목록·항목 객체) 안의 숫자 글자를 숫자로, 빈 칸·null(나머지)과 읽을 수 없는 글자는 그대로', () => {
  assert.deepEqual(normalizeTx({ amount: 1900, pay: { 'cvs-pt': '1,800', check: null } }).pay, { 'cvs-pt': 1800, check: null });
  assert.deepEqual(normalizeTx({ amount: 1900, pay: { a: { amount: '1,000', units: '1,000' }, b: '' } }).pay, { a: { amount: 1000, units: 1000 }, b: '' });
  assert.deepEqual(normalizeTx({ amount: 1900, pay: [{ method: 'a', amount: '=2000-200' }, 'check'] }).pay, [{ method: 'a', amount: 1800 }, 'check']);
  assert.deepEqual(normalizeTx({ amount: 1900, pay: [{ m: 'a', amt: '1,800원' }, { method: 'b', amount: '' }] }).pay, [{ m: 'a', amt: 1800 }, { method: 'b', amount: '' }]);
  assert.deepEqual(normalizeTx({ amount: 1900, pay: { a: '1,8OO', b: null } }).pay, { a: '1,8OO', b: null }, '읽을 수 없으면 그대로 (검사가 알린다)');
  assert.equal(normalizeTx({ amount: 1900, pay: 'card' }).pay, 'card');
});

test('normalizeTx: 할부 개월 수와 적립(맵·목록)의 숫자 글자도 숫자로, 원래 객체는 그대로', () => {
  const raw = { amount: 300000, pay: { a: '200,000', b: null }, installments: '3', earn: { pt: '1,500' } };
  const t = normalizeTx(raw);
  assert.deepEqual([t.installments, t.earn, t.pay], [3, { pt: 1500 }, { a: 200000, b: null }]);
  assert.deepEqual(raw, { amount: 300000, pay: { a: '200,000', b: null }, installments: '3', earn: { pt: '1,500' } });
  assert.deepEqual(normalizeTx({ earn: [{ point: 'pt', amount: '12.5' }, { to: 'x', units: '2,000' }] }).earn, [{ point: 'pt', amount: 12.5 }, { to: 'x', units: 2000 }]);
  assert.equal(normalizeTx({ installments: '3개월' }).installments, '3개월', '읽을 수 없으면 그대로');
});

test('earnList: 글자 적립도 읽는다 ("1,500" 은 0 이 아니다)', () => {
  assert.deepEqual(earnList({ earn: { pt: '1,500' } }), [{ point: 'pt', amount: 1500 }]);
  assert.deepEqual(earnList({ earn: [{ point: 'pt', amount: '1,500' }, { point: 'x', units: '20' }] }), [{ point: 'pt', amount: 1500 }, { point: 'x', amount: 20 }]);
  assert.deepEqual(earnList({ earn: { pt: 'abc' } }), [{ point: 'pt', amount: 0 }]);
  assert.deepEqual(earnList({ earn: { pt: 19 } }), [{ point: 'pt', amount: 19 }]);
  assert.deepEqual(payList({ amount: 1900, pay: { pt: '1,800', card: null } }).map((p) => p.amount), [1800, 100]);
});

test('parseFiles: 파일의 글자 적립·결제 금액은 숫자로 읽고, 쓸 때 바뀌지 않은 문서는 원래 글자 그대로', () => {
  const text = '[\n  {"id":"a","date":"2026-12-01","amount":2000,"pay":{"pt":"1,000","card":null},"earn":{"pt":"20"}}\n]\n';
  const P = parseFiles({ 'tx/2026.json': text });
  assert.deepEqual([P.txs[0].pay, P.txs[0].earn], [{ pt: 1000, card: null }, { pt: 20 }]);
  assert.deepEqual(P.raws.get('a').pay, { pt: '1,000', card: null });
});
