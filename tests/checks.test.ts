// @ts-nocheck — 확인 필요 (src/lib/checks.ts): 저장소 오류·문서 검사·계좌·카드를 홈 카드 한 곳에 (views#3, visual-ux#5)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger } from '../src/lib/ledger.ts';
import { checkItems, groupChecks } from '../src/lib/checks.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '주거래', kind: 'bank' },
    { id: 'living', name: '생활비', kind: 'bank' },
    { id: 'pt', name: '포인트', kind: 'point', unit: 'P', rate: 1 },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31 },
    { id: 'card-b', name: '신용카드 B', kind: 'credit', payDay: 25, closeDay: 31 },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'living' },
    { id: 'chk2', name: '옛 체크카드', kind: 'debit', account: 'gone' },
    { id: 'pay-a', name: '간편결제 A', kind: 'pay', via: 'card-a' },
    { id: 'pay-b', name: '간편결제 B', kind: 'pay', via: 'card-b' },
    { id: 'pay-x', name: '간편결제 X', kind: 'pay' },
  ],
});
const NOW = '2026-12-21 18:00';
/** 저장소처럼: 같은 문서로 만든 장부와 함께 */
const run = (txs, opts = {}, c = cfg) => checkItems(c, txs, buildLedger(c, txs, NOW), opts);
const brief = (list) => list.map((c) => `${c.level}|${c.message}|${c.txId ?? c.accountId ?? c.cardId ?? c.hash ?? ''}`);
const x = (id, o = {}) => ({ id, date: '2026-12-10 12:00', amount: 1000, cat: '외식', pay: 'card-a', ...o });

test('checks: 문제가 없으면 빈 목록 (카드가 늘 보이지 않는다)', () => {
  const txs = [
    x('a'), x('b', { pay: 'pay-a', store: 'CU' }), x('c', { pay: 'check' }),
    { id: 'in', type: 'income', date: '2026-12-01', cat: '급여', amount: 3000000, to: 'main' },
    { id: 'tr', type: 'transfer', date: '2026-12-02', from: 'main', to: 'living', amount: 500000 },
    x('items', { items: [{ item: '우유', amount: 1500 }, { item: '빵', amount: 1000 }], amount: 2300 }), // 할인: 금액이 기준
  ];
  assert.deepEqual(run(txs), []);
});

test('checks: 저장소 오류는 설정으로 가는 한 줄 (알아서 다시 시도하는 오류·주의는 빼고)', () => {
  const file = { level: 'error', file: 'tx/2026.json', message: 'Unexpected token } in JSON at position 9' };
  assert.deepEqual(brief(run([], { problems: [file] })), ['error|tx/2026.json: Unexpected token } in JSON at position 9|#/settings']);
  const token = { level: 'error', message: '토큰이 만료되었거나 올바르지 않습니다. 설정 › 데이터 저장소에서 새 토큰으로 바꿔 주세요' };
  assert.deepEqual(brief(run([], { problems: [file, token] })), ['error|데이터 오류 2건|#/settings']);
  const retry = { level: 'error', message: 'GitHub 서버 오류 (502) · 잠시 후 자동으로 다시 시도합니다' };
  const warn = { level: 'warn', file: 'config.json', message: 'config.json 이 저장소에 없어 …' };
  assert.deepEqual(run([], { problems: [retry, warn] }), []);
});

test('checks: 저장된 문서 검사 — 장부가 같은 문서를 다른 말로 또 알리지 않는다', () => {
  const txs = [
    x('amt', { amount: 'abc' }), // 장부: '금액을 읽을 수 없습니다: abc'
    x('date', { date: '2026-13-01' }), // 장부: '날짜를 읽을 수 없습니다: …'
    x('pay', { pay: 'nope' }), // 장부도 같은 문구
    x('cat', { cat: '카페' }),
    { id: 'inc', type: 'income', date: '2026-12-03', cat: '급여', amount: 10, to: 'zzz' }, // 장부: '알 수 없는 계좌/포인트: zzz'
    { id: 'bal', type: 'balance', date: '2026-12-04', account: 'main' }, // 장부: '잔액 값이 없습니다'
  ];
  assert.deepEqual(brief(run(txs)).sort(), [
    'error|금액이 숫자가 아닙니다: abc|amt',
    'error|없는 날짜입니다: 2026-13-01|date',
    'error|잔액이 없습니다|bal',
    'warn|알 수 없는 결제수단: nope|pay',
    'warn|알 수 없는 계좌: zzz|inc',
    'warn|알 수 없는 분류: 카페|cat',
  ]);
});

test('checks: 평문 감춘 내역은 검사하지 않고, 암호화된 감춘 내역은 평문 칸만 본다', () => {
  const vcfg = { ...cfg, vault: { v: 1, kdf: 'PBKDF2-SHA256', iter: 1, salt: 's', check: 'c' } };
  const txs = [
    x('plain', { hidden: true, cat: '비밀', pay: 'nope' }), // 저장소가 다음 잠금 해제 때 암호화한다
    { id: 'sealed', date: '2026-12-09 10:00', hidden: true, enc: 'AAAA', amount: 5000, pay: 'nope' },
  ];
  assert.deepEqual(brief(run(txs, {}, vcfg)), ['warn|알 수 없는 결제수단: nope|sealed']);
});

test('checks: 쓰인 카드에 출금 계좌가 없으면 카드 한 줄 (문서·청구서마다 되풀이하지 않는다)', () => {
  const txs = [
    x('b1', { pay: 'card-b' }), x('b2', { date: '2026-11-10', pay: 'card-b' }), // 청구서 두 장, 장부 문제도 두 번
    x('k1', { pay: 'chk2' }), x('k2', { pay: 'chk2', date: '2026-12-11' }), // 체크카드: 장부 문제는 문서마다
    x('px', { pay: 'pay-x' }), // 장부: '알 수 없는 결제수단: pay-x' (문서 검사는 등록된 결제수단이라 조용하다)
  ];
  assert.deepEqual(brief(run(txs)), [
    'warn|신용카드 B의 출금 계좌가 지정되지 않았습니다|card-b',
    'warn|옛 체크카드의 출금 계좌를 찾을 수 없습니다: gone|chk2',
    'warn|간편결제 X에 연결된 카드·계좌가 없습니다|pay-x',
  ]);
  assert.deepEqual(brief(run([x('pb', { pay: 'pay-b' })])), ['warn|신용카드 B의 출금 계좌가 지정되지 않았습니다|card-b'], '간편결제를 거쳐 쓴 카드');
  assert.deepEqual(brief(run([{ id: 't', type: 'transfer', date: '2026-12-02', from: 'card-b', to: 'main', amount: 1000 }])), ['warn|신용카드 B의 출금 계좌가 지정되지 않았습니다|card-b'], '카드에서 보낸 이체(현금서비스 등)');
  assert.deepEqual(run([x('a')]), [], '쓰지 않은 카드는 설정이 비어 있어도 조용하다');
});

test('checks: 문서 검사와 겹치지 않는 장부 문제는 그 문서의 주의로', () => {
  const pay = { id: 'over', type: 'transfer', date: '2026-12-15 09:00', from: 'main', to: 'card-a', amount: 30000 };
  assert.deepEqual(brief(run([pay])), ['warn|신용카드 A: 청구 금액보다 많이 납부했습니다 (30000원)|over']);
});

test('checks: 순서 — 저장소 오류, 문서 오류, 계좌·카드, 문서 주의 (같은 종류는 최신 문서부터)', () => {
  const txs = [
    x('w-old', { date: '2026-12-01', cat: '카페' }),
    x('w-new', { date: '2026-12-15', cat: '카페' }),
    x('e', { amount: 'abc' }),
    x('b', { pay: 'card-b' }),
  ];
  const list = run(txs, { problems: [{ level: 'error', message: '토큰이 만료되었습니다' }] });
  assert.deepEqual(brief(list), [
    'error|토큰이 만료되었습니다|#/settings',
    'error|금액이 숫자가 아닙니다: abc|e',
    'warn|신용카드 B의 출금 계좌가 지정되지 않았습니다|card-b',
    'warn|알 수 없는 분류: 카페|w-new',
    'warn|알 수 없는 분류: 카페|w-old',
  ]);
});

test('groupChecks: 같은 문제인 문서는 한 줄로 (최신 문서부터), 계좌·카드·이동은 한 줄씩', () => {
  const list = [
    { level: 'error', message: '토큰이 만료되었습니다', hash: '#/settings' },
    { level: 'warn', message: '알 수 없는 분류: 카페', txId: 'n' },
    { level: 'warn', message: '주거래 잔액이 계산값보다 1원 많습니다 (12/1 기준)', accountId: 'main' },
    { level: 'warn', message: '알 수 없는 분류: 카페', txId: 'm' },
    { level: 'error', message: '알 수 없는 분류: 카페', txId: 'e' }, // 수준이 다르면 따로
    { level: 'warn', message: '알 수 없는 분류: 편의점', txId: 'o' },
    { level: 'warn', message: '알 수 없는 분류: 카페', txId: 'k' },
  ];
  const g = groupChecks(list);
  assert.deepEqual(g.map((r) => [r.message, r.count, r.txIds.join(',')]), [
    ['토큰이 만료되었습니다', 1, ''],
    ['알 수 없는 분류: 카페', 3, 'n,m,k'],
    ['주거래 잔액이 계산값보다 1원 많습니다 (12/1 기준)', 1, ''],
    ['알 수 없는 분류: 카페', 1, 'e'],
    ['알 수 없는 분류: 편의점', 1, 'o'],
  ]);
  assert.equal(g[1].txId, 'n', '대표 문서는 가장 최신');
  assert.equal(g[0].hash, '#/settings');
});
