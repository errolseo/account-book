// @ts-nocheck — 데이터 검사: 문서 하나(validateTx)와 데이터 파일 전체(validateFiles)
import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig, buildFiles, serializeConfig } from '../src/lib/model.ts';
import { validateTx, validateFiles } from '../src/lib/validate.ts';
import { makeDemo } from '../src/lib/demo.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'cash', name: '현금', kind: 'cash' },
    { id: 'main', name: '월급통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 멤버십', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main' },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'main' },
  ],
});
/** 문제 목록을 'level:field' 로 */
const v = (t, ctx) => validateTx(cfg, { id: 'x1', date: '2026-12-17 12:30', amount: 1000, cat: '외식', pay: 'card-a', ...t }, ctx).map((i) => `${i.level}:${i.field}`);

test('validateTx: 올바른 문서는 문제가 없다', () => {
  assert.deepEqual(v({}), []);
  assert.deepEqual(v({ date: '2026-12-17', store: 'CU', item: '우유', memo: 'm', tags: ['a'], extra: { any: 1 } }), []);
  assert.deepEqual(v({ type: 'income', cat: '급여', pay: undefined, to: 'main', amount: 3000000 }), []);
  assert.deepEqual(v({ type: 'transfer', cat: undefined, pay: undefined, from: 'main', to: 'cash' }), []);
  assert.deepEqual(v({ type: 'balance', cat: undefined, pay: undefined, amount: undefined, account: 'main', balance: 5000 }), []);
  assert.deepEqual(v({ type: 'bill', cat: undefined, pay: undefined, card: 'card-a' }), []);
  assert.deepEqual(v({ type: 'point', cat: undefined, pay: undefined, account: 'cvs-pt', amount: -500 }), []);
  assert.deepEqual(v({ pay: [{ method: 'cvs-pt', amount: 800 }, { method: 'check' }] }), [], '나머지 금액 칸 하나는 비워도 된다');
  assert.deepEqual(v({ pay: { 'cvs-pt': 800, check: 200 } }), []);
});

test('validateTx: 앱이 잘못 읽는 날짜는 오류 (ledger-analytics#3, tooling#1)', () => {
  // 지금은 그대로 받아 1월 청구서·NaN 청구서·tx/misc.json 으로 간다
  for (const d of ['2026년 12월 17일', '12/17/2026', '20261217', '2026-12-17T08:42:00Z', '2026-13-45', '2026-02-30', '2026-12-17 24:00', '2026-12-7']) {
    assert.deepEqual(v({ date: d }), ['error:date'], d);
  }
  assert.deepEqual(v({ date: undefined }), ['error:date']);
  const [issue] = validateTx(cfg, { id: 'x1', date: '12/17/2026', amount: 1, cat: '외식' });
  assert.equal(issue.id, 'x1');
  assert.match(issue.message, /12\/17\/2026/);
});

test('validateTx: 알 수 없는 유형, 숫자가 아닌 금액, 평문 감춘 내역', () => {
  assert.deepEqual(v({ type: 'refund' }), ['error:type']);
  assert.deepEqual(v({ amount: 'abc' }), ['error:amount']);
  assert.deepEqual(v({ amount: undefined }), ['error:amount']);
  assert.deepEqual(v({ amount: Infinity }), ['error:amount']);
  assert.deepEqual(v({ type: 'balance', cat: undefined, pay: undefined, amount: undefined, account: 'main', balance: '1,520,000' }), ['error:balance']);
  assert.deepEqual(v({ type: 'balance', cat: undefined, pay: undefined, amount: undefined, account: 'main' }), ['error:balance']);
  assert.deepEqual(v({ type: 'balance', cat: undefined, pay: undefined, amount: 5000, account: 'main' }), [], '잔액을 amount 로 적어도 읽힌다');
  assert.deepEqual(v({ type: 'transfer', cat: undefined, pay: undefined, from: 'main', to: 'cash', toAmount: 'x' }), ['error:toAmount']);
  assert.deepEqual(v({ hidden: true }), ['error:hidden'], '평문 hidden 은 잠긴 기기의 동기화를 멈춘다');
  assert.deepEqual(v({ hidden: true, enc: 'abc' }), ['error:enc'], '설정에 vault 가 없는데 암호문');
  const vaultCfg = { ...cfg, vault: { v: 1, kdf: 'PBKDF2-SHA256', iter: 1, salt: 's', check: 'c' } };
  // 금액까지 암호화된 감춘 내역(sealAmounts)은 금액이 없어도 된다
  assert.deepEqual(validateTx(vaultCfg, { id: 'h1', date: '2026-12-17', hidden: true, enc: 'abc' }), []);
});

test('validateTx: 나눠 낸 결제 — 글자 금액, 합계 불일치, 빈 칸 둘', () => {
  // 글자 금액은 payList 가 읽는 대로 (1,800 은 1800, 읽을 수 없으면 오류)
  assert.deepEqual(v({ amount: 1900, pay: { 'cvs-pt': '1,800', check: null } }), []);
  assert.deepEqual(v({ amount: 1900, pay: { 'cvs-pt': '1,800', check: '200' } }), ['error:pay'], '합계가 다르다');
  assert.deepEqual(v({ amount: 1900, pay: { 'cvs-pt': '1,8OO', check: null } }), ['error:pay']);
  assert.deepEqual(v({ amount: 2000, pay: [{ method: 'card-a', amount: 1000 }, { method: 'cash', amount: 500 }] }), ['error:pay']);
  assert.deepEqual(v({ amount: 1000, pay: [{ method: 'card-a', amount: 1500 }, { method: 'cash' }] }), ['error:pay'], '나머지가 음수');
  assert.deepEqual(v({ pay: [{ method: 'card-a' }, { method: 'cash' }] }), ['warn:pay']);
  // 결제수단이 없는 항목: payList 는 그 금액을 나머지 계산에 넣고 항목은 버린다
  assert.deepEqual(v({ amount: 1000, pay: [{ amount: 500 }, { method: 'card-a', amount: 500 }] }), ['warn:pay', 'error:pay']);
  const [issue] = validateTx(cfg, { id: 'x1', date: '2026-12-17', amount: 2000, pay: [{ method: 'card-a', amount: 1000 }, { method: 'cash', amount: 500 }] });
  assert.equal(issue.message, '결제 금액 합계 1,500원이 총액 2,000원과 다릅니다');
});

test('validateTx: 모르는 결제수단·계좌·카드·분류는 주의', () => {
  assert.deepEqual(v({ pay: '새 카드' }), ['warn:pay']);
  assert.deepEqual(v({ earn: { '모르는 포인트': 10 } }), ['warn:earn']);
  assert.deepEqual(v({ cat: '없는 분류' }), ['warn:cat']);
  assert.deepEqual(v({ cat: '급여' }), ['warn:cat'], '지출에 수입 분류');
  assert.deepEqual(v({ type: 'income', cat: '급여', pay: undefined, to: '어딘가' }), ['warn:to']);
  assert.deepEqual(v({ type: 'income', cat: '급여', pay: undefined }), ['warn:to']);
  assert.deepEqual(v({ type: 'transfer', cat: undefined, pay: undefined, from: 'main', to: 'main' }), ['warn:to']);
  assert.deepEqual(v({ type: 'transfer', cat: undefined, pay: undefined, from: 'main' }), ['warn:to']);
  assert.deepEqual(v({ type: 'bill', cat: undefined, pay: undefined, card: '모르는 카드' }), ['warn:card'], '지금은 청구액이 말없이 버려진다');
  assert.deepEqual(v({ type: 'bill', cat: undefined, pay: undefined, card: 'main' }), ['warn:card'], '계좌는 카드가 아니다');
  assert.deepEqual(v({ type: 'balance', cat: undefined, pay: undefined, account: 'card-a', balance: 1 }), ['warn:account']);
  assert.deepEqual(v({ installments: 2.5 }), ['warn:installments']);
  assert.deepEqual(v({ tags: 'a,b' }), ['warn:tags']);
});

test('validateTx: 여러 내역 — 읽을 수 없는 금액은 오류, 합계가 다르면 주의', () => {
  const items = [{ item: '우유', amount: 4900 }, { item: '계란', amount: 7980 }];
  assert.deepEqual(v({ amount: 12880, items }), []);
  assert.deepEqual(v({ amount: 12880, items: [{ item: '우유', amount: '4,900' }, { item: '계란', amount: 7980 }] }), []);
  assert.deepEqual(v({ amount: 15380, items }), ['warn:items']);
  assert.deepEqual(v({ amount: 12880, items: [{ item: '우유', amount: 'abc' }, { item: '계란', amount: 7980 }] }), ['error:items']);
  assert.deepEqual(v({ amount: 12880, items: [{ item: '우유' }, { item: '계란', amount: 7980 }] }), ['error:items']);
  assert.deepEqual(v({ items: '우유, 계란' }), ['warn:items']);
});

test('validateTx: 환불 원거래(refundOf) — 있는 결제를 가리키는 음수 지출. 모르는 키(예전 src·review 등)는 검사하지 않는다', () => {
  assert.deepEqual(v({ src: 'sms:123', review: 'maybe', match: 'a1' }), []);
  const ids = new Set(['x1', 'a1']);
  assert.deepEqual(v({ amount: -1000, refundOf: 'a1' }, { ids }), []);
  assert.deepEqual(v({ amount: -1000, refundOf: 'gone' }, { ids }), ['warn:refundOf']);
  assert.deepEqual(v({ amount: 1000, refundOf: 'a1' }, { ids }), ['warn:refundOf'], '환불은 음수 지출');
  assert.deepEqual(v({ amount: -1000, refundOf: 7 }), ['error:refundOf']);
});

/** 앱이 쓰는 모양 그대로의 파일 */
const filesOf = (txs, config = cfg) => buildFiles({ config, txs });
const lines = (...docs) => '[\n' + docs.map((d) => '  ' + JSON.stringify(d)).join(',\n') + '\n]\n';
const brief = (list) => list.map((i) => `${i.path ?? ''}|${i.id ?? ''}|${i.field ?? ''}`);

test('validateFiles: 앱이 쓴 파일은 깨끗하고, 요약은 달별 지출·수입', () => {
  const txs = [
    { id: 'a1', date: '2026-11-30 12:00', amount: 9000, cat: '외식', pay: 'card-a' },
    { id: 'a2', date: '2026-12-17 08:42', amount: 4500, cat: '외식', pay: 'check' },
    { id: 'a3', date: '2026-12-17 09:00', amount: 3000, cat: '외식', pay: 'card-a', memo: '같은 날 두 번째' },
    { id: 'a4', date: '2026-12-01', type: 'income', amount: 3000000, cat: '급여', to: 'main' },
    { id: 'a5', date: '2025-12-31', type: 'balance', account: 'main', balance: 100 },
  ];
  const r = validateFiles(filesOf(txs));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.summary.files, 3);
  assert.equal(r.summary.txs, 5);
  assert.equal(r.summary.from, '2025-12-31');
  assert.equal(r.summary.to, '2026-12-17');
  assert.equal(r.summary.hidden, 0);
  assert.deepEqual(r.summary.months, [
    { ym: '2025-12', expense: 0, expenseCount: 0, income: 0, incomeCount: 0 },
    { ym: '2026-11', expense: 9000, expenseCount: 1, income: 0, incomeCount: 0 },
    { ym: '2026-12', expense: 7500, expenseCount: 2, income: 3000000, incomeCount: 1 },
  ]);
});

test('validateFiles: 잘못된 문서·JSON 오류·다른 해의 내역 (tooling#1)', () => {
  // 지금 앱은 이 파일을 오류 0건으로 받아들이고 tx/misc.json 을 만든다
  const files = {
    'config.json': serializeConfig(cfg),
    'tx/2026.json': lines(
      { id: 'a1', date: '2026-12-17', amount: 1000, cat: '외식' },
      { id: 'b1', date: '12/17/2026', amount: 1000, cat: '외식' },
      { id: 'b2', date: '2026-12-17', amount: 'abc', cat: '외식' },
      { id: 'b3', date: '2026-12-17', amount: 500, cat: '외식', hidden: true },
      { id: 'b4', date: '2025-06-01', amount: 700, cat: '외식' },
    ),
    'tx/bad.json': '[{"id": "c1",]',
    'tx/obj.json': '{"id": "c2"}',
    'notes.txt': 'ignored',
  };
  const r = validateFiles(files);
  assert.deepEqual(brief(r.errors).sort(), [
    'tx/2026.json|b1|date',
    'tx/2026.json|b2|amount',
    'tx/2026.json|b3|hidden',
    'tx/bad.json||',
    'tx/obj.json||',
  ]);
  const w = brief(r.warnings);
  assert.ok(w.includes('tx/2026.json|b4|date'), '2025년 내역이 tx/2026.json 에');
});

test('validateFiles: 장부 문제(연결 계좌 없는 카드)는 주의, 모르는 참조는 문서마다 한 번만', () => {
  const c2 = normalizeConfig({ ...cfg, cards: [...cfg.cards, { id: 'card-x', name: '카드 X', kind: 'credit' }] });
  const r = validateFiles(filesOf([
    { id: 'a1', date: '2026-12-01', amount: 1000, cat: '외식', pay: 'card-x' },
    { id: 'a2', date: '2026-12-02', amount: 1000, cat: '외식', pay: '새 카드' },
  ], c2));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings.map((i) => i.message), ["알 수 없는 결제수단: 새 카드", "'카드 X' 카드의 출금 계좌가 지정되지 않았습니다"]);
});

test('validateFiles: 읽을 수 없는 금액·빠진 잔액은 문서 검사에서 한 번만 (장부 문제로 또 알리지 않는다)', () => {
  const files = {
    'config.json': serializeConfig(cfg),
    'tx/2026.json': lines(
      { id: 'a1', date: '2026-12-17', amount: 'abc', cat: '외식', pay: 'cash' },
      { id: 'b1', date: '2026-12-17', type: 'balance', account: 'cash' },
      { id: 'b2', date: '2026-12-17', type: 'balance', account: 'cash', balance: '' },
      { id: 't1', date: '2026-12-17', type: 'transfer', from: 'main', to: 'cash', amount: 1000, toAmount: 'x' },
      { id: 'c1', date: '2026-12-17', amount: 1000, cat: '외식', pay: 'card-x' },
    ),
  };
  const r = validateFiles(files);
  const of = (id) => [...r.errors, ...r.warnings].filter((i) => i.id === id).map((i) => `${i.level}:${i.message}`);
  assert.deepEqual(of('a1'), ['error:금액이 숫자가 아닙니다: abc']);
  assert.deepEqual(of('b1'), ['error:잔액이 없습니다']);
  assert.deepEqual(of('b2'), ['error:잔액이 숫자가 아닙니다: ']);
  assert.deepEqual(of('t1'), ['error:toAmount 값이 숫자가 아닙니다: x']);
  assert.deepEqual(of('c1'), ['warn:알 수 없는 결제수단: card-x'], '모르는 참조도 한 번');
});

test('validateFiles: config.json 이 없으면 주의', () => {
  const r = validateFiles({ 'tx/2026.json': lines({ id: 'a1', date: '2026-12-17', amount: 1000 }) });
  assert.deepEqual(brief(r.warnings), ['config.json||']);
  assert.deepEqual(r.errors, []);
});

test('validateFiles: 데모 데이터는 깨끗하다', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 21, 9, 30));
  try {
    const demo = await makeDemo();
    const r = validateFiles(buildFiles({ config: demo.config, txs: demo.txs }));
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
    assert.equal(r.summary.txs, demo.txs.length);
    assert.ok(r.summary.hidden > 0);
  } finally {
    vi.useRealTimers();
  }
});

test('validateFiles: 겹치는 id·객체가 아닌 항목은 주의, 앱이 다시 쓸 파일도 알린다', () => {
  const doc = { id: 'a1', date: '2026-12-17', amount: 1000, cat: '외식' };
  const files = {
    'config.json': serializeConfig(cfg),
    'tx/2026.json': lines(doc, { ...doc, amount: 2000 }),
    'tx/agent.json': lines(doc, { ...doc, id: 'a2' }).replace('\n]', ',\n  "메모"\n]'),
  };
  const r = validateFiles(files);
  assert.deepEqual(r.errors, []);
  const w = r.warnings.map((i) => `${i.path}|${i.message}`);
  assert.ok(w.some((x) => x.startsWith('tx/2026.json|id a1 가 다른 내역과 겹쳐')), w.join('\n'));
  assert.ok(w.some((x) => x.startsWith('tx/agent.json|같은 내역(id a1)이 두 번 있어')), w.join('\n'));
  assert.ok(w.some((x) => x.startsWith('tx/agent.json|3번째 항목은 거래(객체)가 아니라서')), w.join('\n'));
  // 겹친 id 를 a1-2 로 적어 다시 써야 하는 파일
  assert.ok(w.includes('tx/2026.json|앱이 쓰는 형식과 다릅니다 (앱이 저장하면 이 파일을 다시 씁니다)'), w.join('\n'));
  assert.ok(!w.some((x) => x.startsWith('tx/agent.json|앱이 쓰는')), '바뀐 문서가 없는 파일은 앱이 그대로 둔다');
});
