// @ts-nocheck — 기존 node:test 시나리오를 그대로 옮긴 테스트 (동작 검증용)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { evalExpr, parseAmount } from '../src/lib/expr.ts';
import { payList, earnList, canonicalTx, parseFiles, buildFiles, serializeTxFile, catInfo, defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { cycleOf, cycleText, buildLedger, resolve, diffLedgers } from '../src/lib/ledger.ts';
import { merge3 } from '../src/lib/merge.ts';
import { aggregate, parseQuery, matchTx } from '../src/lib/analytics.ts';
import { createVault, openVault, seal, unseal } from '../src/lib/vault.ts';

test('expr: 엑셀식 수식과 구분자', () => {
  assert.equal(evalExpr('=1900-1800'), 100);
  assert.equal(evalExpr('(6500-460)+(12900+3000-910)+(4900-350)*3'), 34680);
  assert.equal(evalExpr('6,500 - 460'), 6040);
  assert.equal(evalExpr('10900*97%'), 10573);
  assert.equal(evalExpr('1400×3'), 4200);
  assert.equal(evalExpr('-500'), -500);
  assert.throws(() => evalExpr('1+'));
  assert.throws(() => evalExpr('2*(3'));
  assert.deepEqual(parseAmount('=(398000*0.6*0.8-19100-650)*0.95'), { value: 162726, expr: '(398000*0.6*0.8-19100-650)*0.95' });
  assert.deepEqual(parseAmount('12000'), { value: 12000, expr: null });
});

test('model: pay/earn 자유 형식', () => {
  assert.deepEqual(payList({ amount: 1900, pay: 'card' }), [{ method: 'card', amount: 1900 }]);
  assert.deepEqual(payList({ amount: 1900, pay: { cu: 1800, card: null } }), [{ method: 'cu', amount: 1800 }, { method: 'card', amount: 100 }]);
  assert.deepEqual(payList({ amount: 1900, pay: [{ method: 'cu', amount: 1800 }, 'card'] }), [{ method: 'cu', amount: 1800 }, { method: 'card', amount: 100 }]);
  assert.deepEqual(earnList({ earn: { cu: 19 } }), [{ point: 'cu', amount: 19 }]);
  assert.deepEqual(canonicalTx({ memo: '', type: 'expense', amount: 1, id: 'a', zzz: 1, hidden: false, date: 'd' }), { id: 'a', date: 'd', amount: 1, zzz: 1 });
});

test('model: 파일 왕복, id 없는 문서의 결정적 id, 파일 배치 유지', () => {
  const files = {
    'config.json': JSON.stringify(defaultConfig()),
    'tx/2026.json': JSON.stringify([{ date: '2026.12.7 9:05', amount: '=1900-1800', cat: '아침' }, { id: 'x1', date: '2026-01-02', amount: 5 }]),
    'tx/travel.json': JSON.stringify([{ id: 't1', date: '2026-05-08', amount: 100 }]),
    'README.md': '# ignore',
  };
  const a = parseFiles(files), b = parseFiles(files);
  assert.equal(a.errors.length, 0);
  assert.equal(a.txs.length, 3);
  const noId = a.txs.find((t) => t.cat === '아침');
  assert.equal(noId.id, b.txs.find((t) => t.cat === '아침').id);
  assert.equal(noId.date, '2026-12-07 09:05');
  assert.equal(noId.amount, 100);
  assert.equal(noId.expr, '1900-1800');
  const out = buildFiles({ config: a.config, txs: [...a.txs.filter((t) => t.id !== 'x1'), { id: 'n1', date: '2025-03-01', amount: 9 }] }, files);
  assert.ok(out['tx/travel.json'].includes('"t1"'), '사용자 파일에 있던 문서는 그대로');
  assert.ok(!out['tx/2026.json'].includes('"x1"'), '삭제 반영');
  assert.ok(out['tx/2025.json'].includes('"n1"'), '새 문서는 연도 파일로');
  assert.equal(serializeTxFile([]), '[]\n');
  const bad = parseFiles({ 'tx/2026.json': '[{oops' });
  assert.equal(bad.errors.length, 1);
});

test('model: 분류 조회 (소분류, 경로, 별칭)', () => {
  const cfg = normalizeConfig({ ...defaultConfig(), catAliases: { 옛이름: '회사' } });
  assert.equal(catInfo(cfg, '회사').major.name, '1. Food');
  assert.equal(catInfo(cfg, '1. Food/회사').sub, '회사');
  assert.equal(catInfo(cfg, '옛이름').sub, '회사');
  assert.equal(catInfo(cfg, '없는분류').major.name, '미분류');
});

const card = (o) => ({ id: 'c', name: 'C', kind: 'credit', account: 'bank', ...o });

test('ledger: 이용기간/결제일 계산', () => {
  const c14 = card({ payDay: 14, closeDay: 31, payMonthOffset: 1 });
  assert.deepEqual(cycleOf(c14, '2026-12-17 12:00'), { key: '2026-12', start: '2026-12-01', close: '2026-12-31', due: '2027-01-14' });
  assert.equal(cycleOf(c14, '2026-02-28').due, '2026-03-14');
  const c25 = card({ payDay: 25, closeDay: 11, payMonthOffset: 0 });
  assert.equal(cycleOf(c25, '2026-12-11').due, '2026-12-25');
  assert.equal(cycleOf(c25, '2026-12-12').due, '2027-01-25');
  assert.equal(cycleOf(c25, '2026-12-12').start, '2026-12-12');
  assert.equal(cycleText(c14), '전월 1일 ~ 전월 말일 사용분 → 14일 결제');
  assert.equal(cycleText(c25), '전월 12일 ~ 당월 11일 사용분 → 25일 결제');
});

test('ledger: 카드 결제 → 결제일에 계좌 출금, 예상 잔액, 할부, 포인트', () => {
  const cfg = normalizeConfig({
    ...defaultConfig(),
    accounts: [{ id: 'bank', name: '통장', kind: 'bank' }, { id: 'pt', name: '포인트', kind: 'point', rate: 1 }],
    cards: [card({ id: 'cc', name: '카드', payDay: 14, closeDay: 31 }), { id: 'chk', name: '체크', kind: 'debit', account: 'bank' }, { id: 'npay', name: '페이', kind: 'pay', via: 'cc' }],
  });
  const txs = [
    { id: 'b0', type: 'balance', date: '2026-11-30 09:00', account: 'bank', balance: 1000000 },
    { id: 'p0', type: 'balance', date: '2026-11-30 09:00', account: 'pt', balance: 2000 },
    { id: 'n1', date: '2026-11-15 10:00', amount: 50000, pay: 'cc' },         // 12/14 결제 (잔액 설정 이후)
    { id: 'd1', date: '2026-12-01 10:00', amount: 1900, pay: { pt: 1800, cc: 100 }, earn: { pt: 19 } },
    { id: 'd2', date: '2026-12-02 10:00', amount: 30000, pay: 'chk' },
    { id: 'd3', date: '2026-12-03 10:00', amount: 300000, pay: 'npay', installments: 3 },
  ];
  const L = buildLedger(cfg, txs, '2026-12-21 09:00');
  const bank = L.accounts.get('bank');
  // 1,000,000 - 50,000(12/14 결제) - 30,000(체크) = 920,000
  assert.equal(bank.current, 920000);
  // 예정: 2027-01-14 (100 + 100,000), 2027-02-14 (100,000), 2027-03-14 (100,000)
  assert.deepEqual(bank.upcoming.map((u) => [u.at.slice(0, 10), -u.delta]), [['2027-01-14', 100100], ['2027-02-14', 100000], ['2027-03-14', 100000]]);
  assert.equal(bank.projected, 920000 - 300100);
  assert.equal(L.accounts.get('pt').current, 2000 - 1800 + 19);
  const cs = L.cards.get('cc');
  assert.equal(cs.next.due, '2027-01-14');
  assert.equal(cs.outstanding, 300100);
  assert.equal(resolve(cfg, 'npay').chain.map((x) => x.id).join('>'), 'npay>cc>bank');
  assert.equal(resolve(cfg, '페이').kind, 'credit', '이름으로도 참조 가능');
  // 미리보기 diff
  const L2 = buildLedger(cfg, [...txs, { id: 'new', date: '2026-12-21 08:00', amount: 10000, pay: 'cc' }], '2026-12-21 09:00');
  const lines = diffLedgers(L, L2);
  assert.ok(lines.some((l) => l.type === 'card' && l.after - l.before === 10000));
  assert.ok(lines.some((l) => l.type === 'account' && l.dProj === -10000 && l.dCur === 0));
});

test('ledger: 잔액 재설정 시 차이 기록, 실제 청구액, 선결제', () => {
  const cfg = normalizeConfig({ ...defaultConfig(), accounts: [{ id: 'bank', name: '통장', kind: 'bank' }], cards: [card({ id: 'cc', payDay: 14, closeDay: 31 })] });
  const txs = [
    { id: 'a', type: 'balance', date: '2026-10-01', account: 'bank', balance: 500000 },
    { id: 'x', date: '2026-10-10', amount: 100000, pay: 'cc' },
    { id: 'y', date: '2026-11-10', amount: 80000, pay: 'cc' },
    { id: 'bill', type: 'bill', date: '2026-11-14', card: 'cc', amount: 102500 }, // 연회비 포함 실제 청구액
    { id: 'pre', type: 'transfer', date: '2026-11-20', amount: 30000, from: 'bank', to: 'cc' }, // 선결제
    { id: 'b', type: 'balance', date: '2026-11-25', account: 'bank', balance: 360000 },
  ];
  const L = buildLedger(cfg, txs, '2026-12-01 09:00');
  const st = L.cards.get('cc').statements;
  assert.equal(st.find((s) => s.due === '2026-11-14').amount, 102500);
  assert.equal(st.find((s) => s.due === '2026-12-14').amount, 50000);
  const hist = L.accounts.get('bank').history;
  const anchor = hist.find((h) => h.tx?.id === 'b');
  assert.equal(anchor.delta, 360000 - (500000 - 102500 - 30000)); // 설정 차이 = -7,500
  assert.equal(L.accounts.get('bank').projected, 360000 - 50000);
});

test('merge3: 양쪽 추가는 모두 유지, 삭제/수정 반영, 소분류 합치기', () => {
  const base = { config: { categories: [{ name: 'A', subs: ['x', 'y'] }] }, txs: [{ id: '1', a: 1 }, { id: '2', a: 2 }, { id: '3', a: 3 }] };
  const local = { config: { categories: [{ name: 'A', subs: ['x', 'y', 'l'] }] }, txs: [{ id: '1', a: 10 }, { id: '3', a: 3 }, { id: 'L', a: 0 }] };
  const remote = { config: { categories: [{ name: 'A', subs: ['x', 'r'] }] }, txs: [{ id: '1', a: 1 }, { id: '2', a: 2 }, { id: 'R', a: 0 }] };
  const m = merge3(base, local, remote);
  const ids = m.txs.map((t) => t.id).sort();
  assert.deepEqual(ids, ['1', 'L', 'R']); // 2: 로컬 삭제, 3: 원격 삭제
  assert.equal(m.txs.find((t) => t.id === '1').a, 10);
  assert.deepEqual(m.config.categories[0].subs, ['x', 'l', 'r']);
  assert.equal(m.conflicts, 0);
});

test('analytics: 집계와 검색어', () => {
  const cfg = normalizeConfig(defaultConfig());
  const txs = [
    { id: '1', date: '2026-12-01', cat: '회사', amount: 10000, store: 'CU', with: '엄마' },
    { id: '2', date: '2026-12-02', cat: '통신', amount: 30000, tags: ['고정'] },
    { id: '3', date: '2026-12-02', type: 'income', amount: 500000 },
  ];
  const a = aggregate(cfg, txs, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(a.total, 40000);
  assert.equal(a.fixed, 30000);
  assert.equal(a.income, 500000);
  const q = (s) => txs.filter((t) => matchTx(cfg, t, parseQuery(s))).map((t) => t.id);
  assert.deepEqual(q('cu'), ['1']);
  assert.deepEqual(q('with:엄마'), ['1']);
  assert.deepEqual(q('#고정'), ['2']);
  assert.deepEqual(q('>=30000'), ['2', '3']);
  assert.deepEqual(q('cat:food'), ['1']);
  assert.deepEqual(q('-cu >1000'), ['2', '3']);
});

test('vault: 암호 → 키, 봉인/해제, 틀린 암호 거부', async () => {
  const { vault, key } = await createVault('correct horse', { iterations: 1000 });
  assert.ok(vault.salt && vault.check && !JSON.stringify(vault).includes('correct'));
  const tx = { id: 'h1', date: '2026-10-10 08:11', amount: 17800, pay: 'cc', hidden: true, store: '비밀앱', item: '다이아' };
  const doc = await seal(key, tx, vault);
  assert.equal(doc.amount, 17800);
  assert.equal(doc.store, undefined);
  assert.ok(!JSON.stringify(doc).includes('비밀앱'));
  const k2 = await openVault(vault, 'correct horse');
  assert.deepEqual(await unseal(k2, doc), tx);
  await assert.rejects(openVault(vault, 'wrong'));
  const full = await seal(key, tx, { ...vault, sealAmounts: true });
  assert.deepEqual(Object.keys(full).sort(), ['date', 'enc', 'hidden', 'id']);
});
