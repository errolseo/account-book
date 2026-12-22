// @ts-nocheck — 데이터 파일의 할부 개월 수 글자: 정수 글자("3")만 숫자로 읽고, "2.5"·"=1+2" 처럼 정수가 아닌 글자는
// 몰래 반올림하지 않고 그대로 두어 검사(validateTx·data:check)가 '할부 개월 수가 올바르지 않습니다'로 알린다 (C13 후속)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { normalizeTx, parseFiles, defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { validateTx } from '../src/lib/validate.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '월급통장', kind: 'bank' }],
  cards: [{ id: 'ca', name: '신용카드 A', kind: 'credit', account: 'main' }],
});
const instIssues = (t) => validateTx(cfg, t).filter((x) => x.field === 'installments');

test('normalizeTx: 정수 글자 할부만 숫자로, 정수가 아닌 글자는 그대로', () => {
  assert.equal(normalizeTx({ installments: '3' }).installments, 3);
  assert.equal(normalizeTx({ installments: ' 12 ' }).installments, 12);
  assert.equal(normalizeTx({ installments: '2.5' }).installments, '2.5', '반올림해 3 으로 바꾸지 않는다');
  assert.equal(normalizeTx({ installments: '=1+2' }).installments, '=1+2');
  assert.equal(normalizeTx({ installments: '3개월' }).installments, '3개월');
  assert.equal(normalizeTx({ installments: 3 }).installments, 3);
});

test('파일에 적힌 "2.5" 할부는 읽은 뒤에도 검사가 알린다', () => {
  const text = '[\n  {"id":"a","date":"2026-12-01 10:00","amount":300000,"pay":"ca","installments":"2.5"}\n]\n';
  const t = parseFiles({ 'tx/2026.json': text }).txs[0];
  assert.equal(t.installments, '2.5');
  const issues = instIssues(t);
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /할부 개월 수가 올바르지 않습니다/);
  const ok = parseFiles({ 'tx/2026.json': text.replace('"2.5"', '"3"') }).txs[0];
  assert.equal(ok.installments, 3);
  assert.deepEqual(instIssues(ok), []);
});
