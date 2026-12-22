// @ts-nocheck — 장부 엔진: 카드 결제·청구액 맞추기, 하루 끝 잔액, 환불(refundOf), 읽을 수 없는 문서, 잔액을 아는지, 가까운 예정
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger, cycleOf, refundEarn, earnIsAuto } from '../src/lib/ledger.ts';
import { createVault, seal, unseal } from '../src/lib/vault.ts';
import { addDays } from '../src/lib/util.ts';

const NOW = '2026-12-21 09:00';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'bank', name: '통장', kind: 'bank' }, { id: 'pt', name: '포인트', kind: 'point', rate: 1 }],
  cards: [
    { id: 'cc', name: '카드', kind: 'credit', account: 'bank', payDay: 14, closeDay: 31 }, // 한 달 사용분 → 다음 달 14일
    { id: 'chk', name: '체크', kind: 'debit', account: 'bank' },
  ],
});
const start = { id: 'b0', type: 'balance', date: '2026-11-01 09:00', account: 'bank', balance: 1000000 };
const stmt = (L, due) => L.cards.get('cc').statements.find((s) => s.due === due);
const keys = (L) => L.cards.get('cc').statements.map((s) => s.key);

test('ledger: 청구서 묶기는 cycleOf 와 같다 (마감일 1·15·28~31, 윤년 포함 매일)', () => {
  for (const closeDay of [1, 15, 27, 28, 29, 30, 31]) {
    const c = { id: 'cc', name: '카드', kind: 'credit', account: 'bank', payDay: 25, closeDay, payMonthOffset: 0 };
    const cf = normalizeConfig({ ...defaultConfig(), accounts: [{ id: 'bank', name: '통장', kind: 'bank' }], cards: [c] });
    const txs = [];
    for (let d = '2027-12-25'; d <= '2029-01-05'; d = addDays(d, 1)) txs.push({ id: d, date: `${d} 12:00`, amount: 1, pay: 'cc' });
    const L = buildLedger(cf, txs, NOW);
    for (const s of L.cards.get('cc').statements) for (const i of s.items) {
      const want = cycleOf(c, i.tx.date);
      assert.deepEqual([s.key, s.start, s.close, s.due], [want.key, want.start, want.close, want.due], `${closeDay} ${i.tx.date}`);
    }
  }
});

/* ---------- 카드 결제·청구액 (ledger-analytics#1) ---------- */
// 11/15 사용분 50,000 → 12/14 결제, 12/5 사용분 20,000 → 1/14 결제
const used = [start, { id: 'n1', date: '2026-11-15 10:00', amount: 50000, pay: 'cc' }, { id: 'n2', date: '2026-12-05 10:00', amount: 20000, pay: 'cc' }];
const payOn = (date, amount = 50000) => ({ id: 'pay', type: 'transfer', date, amount, from: 'bank', to: 'cc' });

test('ledger: 결제일에 기록한 카드 대금 이체는 그 청구서를 결제한 것 (두 번 빠지지 않음)', () => {
  const L = buildLedger(cfg, [...used, payOn('2026-12-14 09:00')], NOW);
  assert.equal(L.accounts.get('bank').current, 950000);
  const s = stmt(L, '2026-12-14');
  assert.equal(s.amount, 0, '계산된 출금 대신 이체 기록이 출금');
  assert.equal(s.total, 50000);
  assert.deepEqual(s.payments.map((p) => [p.tx.id, p.amount, p.settle]), [['pay', 50000, true]]);
  assert.equal(stmt(L, '2027-01-14').amount, 20000, '다음 청구서는 그대로');
  assert.equal(L.accounts.get('bank').projected, 930000);
  assert.deepEqual(L.issues, []);
});

test('ledger: 휴일로 밀린 결제(결제일 + 10일 안: 설·추석 연휴)도 같은 청구서, 금액은 1원까지 허용', () => {
  for (const date of ['2026-12-15', '2026-12-16 08:00', '2026-12-18', '2026-12-21 08:00']) {
    const L = buildLedger(cfg, [...used, payOn(date)], NOW);
    assert.equal(L.accounts.get('bank').current, 950000, date);
    assert.equal(stmt(L, '2026-12-14').amount, 0, date);
    assert.deepEqual(L.issues, [], date);
  }
  const L = buildLedger(cfg, [...used, payOn('2026-12-14', 50001)], NOW);
  assert.equal(stmt(L, '2026-12-14').amount, 0, '1원 차이는 같은 금액');
  assert.equal(L.accounts.get('bank').current, 949999, '실제로 빠진 금액은 이체 기록대로');
});

test('ledger: 금액이 다르거나 결제일에서 10일이 지난 이체는 다음 청구서 선결제', () => {
  const late = buildLedger(cfg, [...used, payOn('2026-12-25')], NOW);
  assert.equal(stmt(late, '2026-12-14').amount, 50000);
  assert.equal(stmt(late, '2027-01-14').amount, 0);
  assert.equal(stmt(late, '2027-01-14').payments[0].settle, false);
  assert.match(late.issues[0].message, /많이 납부/);
  const part = buildLedger(cfg, [...used, payOn('2026-12-14', 15000)], NOW);
  assert.equal(stmt(part, '2026-12-14').amount, 50000);
  assert.equal(stmt(part, '2027-01-14').amount, 5000);
});

test('ledger: 실제 청구액(bill)은 결제일 ±4일 안의 가장 가까운 청구서에 붙는다', () => {
  const bill = (date, amount) => ({ id: 'bill', type: 'bill', date, card: 'cc', amount });
  const L = buildLedger(cfg, [...used, bill('2026-12-15', 52500)], NOW); // 휴일로 하루 밀린 날짜
  assert.deepEqual(keys(L), ['2026-11', '2026-12'], "'due:' 청구서를 따로 만들지 않음");
  assert.equal(stmt(L, '2026-12-14').amount, 52500);
  assert.equal(L.accounts.get('bank').current, 1000000 - 52500);
  assert.equal(buildLedger(cfg, [...used, bill('2027-01-10', 21000)], NOW).cards.get('cc').statements.find((s) => s.key === '2026-12').override, 21000);
  const far = buildLedger(cfg, [...used, bill('2026-12-25', 1000)], NOW);
  assert.deepEqual(keys(far), ['2026-11', 'due:2026-12-25', '2026-12'], '맞는 청구서가 없으면 따로');
});

test('ledger: 실제 청구액은 청구서 총액, 선결제는 그만큼 빼고 출금', () => {
  const txs = [
    start,
    { id: 'x', date: '2026-11-10', amount: 100000, pay: 'cc' },
    { id: 'pre', type: 'transfer', date: '2026-12-01', amount: 30000, from: 'bank', to: 'cc' },
    { id: 'bill', type: 'bill', date: '2026-12-14', card: 'cc', amount: 100000 },
  ];
  const L = buildLedger(cfg, txs, NOW);
  const s = stmt(L, '2026-12-14');
  assert.equal(s.total, 100000);
  assert.equal(s.paid, 30000);
  assert.equal(s.amount, 70000);
  assert.equal(L.accounts.get('bank').current, 900000);
  // 선결제가 실제 청구액보다 많으면 남는 만큼만 넘친다
  const over = buildLedger(cfg, [...txs.slice(0, 2), { ...txs[2], amount: 90000 }, { ...txs[3], amount: 80000 }], NOW);
  assert.equal(stmt(over, '2026-12-14').amount, 0);
  assert.match(over.issues[0].message, /10000원/);
});

/* ---------- 날짜만 적은 잔액 = 그날 마감 잔액 (ledger-analytics#6) ---------- */
test('ledger: 날짜만 적은 잔액 설정은 그날의 다른 변동 뒤에 적용', () => {
  const txs = [
    { id: 'a1', type: 'balance', date: '2026-12-20 23:00', account: 'bank', balance: 100000 },
    { id: 'e1', date: '2026-12-21 12:00', amount: 5000, pay: 'chk' },
    { id: 'a2', type: 'balance', date: '2026-12-21', account: 'bank', balance: 95000 },
  ];
  for (const now of ['2026-12-21 18:00', '2026-12-21 09:00', '2026-12-22 09:00']) {
    const s = buildLedger(cfg, txs, now).accounts.get('bank');
    assert.equal(s.current, 95000, now);
    assert.equal(s.lastAnchor.tx.id, 'a2', now);
    assert.equal(s.history.find((h) => h.tx?.id === 'a2').delta, 0, `${now}: 계산값과 차이 없음`);
    assert.ok(!s.upcoming.some((h) => h.tx?.id === 'a2'), now);
  }
  // 날짜만 적은 지출은 그날 0시: 같은 날 시각이 있는 잔액 설정에 이미 들어 있다
  const s = buildLedger(cfg, [txs[0], { id: 'e2', date: '2026-12-21', amount: 5000, pay: 'chk' }, { ...txs[2], date: '2026-12-21 08:00' }], NOW).accounts.get('bank');
  assert.equal(s.current, 95000);
  // 아직 오지 않은 날의 잔액 설정은 예정
  const f = buildLedger(cfg, [txs[0], { ...txs[2], date: '2026-12-24' }], NOW).accounts.get('bank');
  assert.equal(f.current, 100000);
  assert.equal(f.projected, 95000);
  assert.equal(f.upcoming.length, 1);
});

/* ---------- 환불 (refundOf, ledger-analytics#7) ---------- */
const inst = { id: 'o', date: '2026-11-03 10:00', amount: 300000, pay: 'cc', installments: 3, earn: { pt: 1500 } };
const refund = (date, amount, more = {}) => ({ id: 'r', date, amount, pay: 'cc', refundOf: 'o', ...more });
const amounts = (L) => Object.fromEntries(L.cards.get('cc').statements.map((s) => [s.key, s.amount]));

test('ledger: 할부 전액 취소는 남은 할부를 더 청구하지 않는다', () => {
  const L = buildLedger(cfg, [start, inst, refund('2026-11-20 10:00', -300000)], NOW);
  assert.deepEqual(amounts(L), { '2026-11': 0, '2026-12': 0, '2027-01': 0 });
  assert.equal(L.accounts.get('bank').current, 1000000);
  assert.equal(L.accounts.get('bank').projected, 1000000);
  // 예전 방식처럼 환불에 할부 개월을 적어도 결과는 같다
  assert.deepEqual(amounts(buildLedger(cfg, [start, inst, refund('2026-11-20', -300000, { installments: 3 })], NOW)), { '2026-11': 0, '2026-12': 0, '2027-01': 0 });
});

test('ledger: 할부 취소 — 아직 청구 안 된 회차부터(마지막 회차 먼저), 이미 청구된 몫은 환불한 달에', () => {
  const part = buildLedger(cfg, [start, inst, refund('2026-11-20', -50000)], NOW);
  assert.deepEqual(amounts(part), { '2026-11': 100000, '2026-12': 100000, '2027-01': 50000 });
  // 12/20 취소: 11월분은 이미 청구(12/14 출금), 12월·1월분은 취소, 11월분 100,000 은 12월 청구서에서 돌려받음
  const late = buildLedger(cfg, [start, inst, refund('2026-12-20', -300000)], NOW);
  assert.deepEqual(amounts(late), { '2026-11': 100000, '2026-12': -100000, '2027-01': 0 });
  assert.equal(late.accounts.get('bank').projected, 1000000);
  // 원래 거래를 못 찾으면 예전처럼 환불한 달에 차감
  assert.deepEqual(amounts(buildLedger(cfg, [start, refund('2026-11-20', -1000)], NOW)), { '2026-11': -1000 });
});

test('ledger: 감춘 환불도 잠긴 채로 할부를 취소한다 — refundOf 는 평문으로 남는다 (잠금·해제 결과가 같다)', async () => {
  const { vault, key } = await createVault('test-only-pass', { iterations: 1000 });
  const secret = { hidden: true, cat: '선물', store: '비밀 가게' };
  const plain = [start, { ...inst, ...secret }, refund('2026-11-20 10:00', -300000, secret)];
  const sealed = await Promise.all(plain.map((t) => (t.hidden ? seal(key, t, vault) : t)));
  assert.deepEqual([sealed[2].refundOf, sealed[2].store, sealed[2].cat], ['o', undefined, undefined], '가게·분류는 암호문 안에');
  const want = { '2026-11': 0, '2026-12': 0, '2027-01': 0 };
  assert.deepEqual(amounts(buildLedger(cfg, sealed, NOW)), want, '잠금 상태');
  assert.deepEqual(amounts(buildLedger(cfg, await Promise.all(sealed.map((t) => unseal(key, t))), NOW)), want, '잠금 해제');
  // 금액까지 감추는 금고는 refundOf 도 감춘다 (잠긴 동안 금액도 모르므로)
  assert.equal((await seal(key, plain[2], { ...vault, sealAmounts: true })).refundOf, undefined);
});

test('refundEarn: 원래 거래의 적립을 환불 비율만큼 되돌린다', () => {
  assert.deepEqual(refundEarn(inst, -300000), [{ point: 'pt', amount: -1500 }]);
  assert.deepEqual(refundEarn(inst, -100000), [{ point: 'pt', amount: -500 }]);
  assert.deepEqual(refundEarn({ amount: 1900, earn: { pt: 19 } }, -1000), [{ point: 'pt', amount: -10 }]);
  assert.deepEqual(refundEarn({ amount: 1900 }, -1000), []);
  assert.deepEqual(refundEarn({ amount: 0, earn: { pt: 5 } }, -1000), []);
});

/* ---------- 자동 적립인지 (편집 창·시트가 같은 답) ---------- */
test('earnIsAuto: 저장된 적립이 규칙대로인지 — 포인트·결제수단을 이름·별칭·목록으로 적어도 같은 답', () => {
  const ec = normalizeConfig({
    ...defaultConfig(),
    accounts: [
      { id: 'bank', name: '통장', kind: 'bank' },
      { id: 'pt', name: '카드 포인트', kind: 'point', rate: 1, aliases: ['CP'] },
      { id: 'cvs', name: '편의점 멤버십', kind: 'point', rate: 1, stores: ['CU'], storeRate: 0.01 },
    ],
    cards: [{ id: 'cc', name: '카드', kind: 'credit', account: 'bank', earn: { pt: 0.005 }, aliases: ['신한'] }],
  });
  const t = { id: 'a', date: '2026-12-17', amount: 10000, store: '식당', pay: 'cc', earn: { pt: 50 } };
  assert.equal(earnIsAuto(ec, t), true);
  assert.equal(earnIsAuto(ec, { ...t, earn: { pt: 49 } }), false, '직접 고친 적립');
  assert.equal(earnIsAuto(ec, { ...t, earn: { '카드 포인트': 50 } }), true, '포인트 이름');
  assert.equal(earnIsAuto(ec, { ...t, earn: { CP: 20, pt: 30 } }), true, '별칭과 id 로 나눠 적은 같은 포인트');
  assert.equal(earnIsAuto(ec, { ...t, earn: [{ point: 'pt', amount: 50 }] }), true, '목록 모양');
  assert.equal(earnIsAuto(ec, { ...t, pay: '신한' }), true, '결제수단 별칭');
  assert.equal(earnIsAuto(ec, { ...t, earn: { pt: 50, cvs: 0 } }), true, '0 은 없는 것');
  assert.equal(earnIsAuto(ec, { ...t, store: 'CU 역삼점', earn: { pt: 50, cvs: 100 } }), true, '가게 적립 포함');
  assert.equal(earnIsAuto(ec, { ...t, earn: undefined }), false, '규칙으로는 적립이 있는데 저장된 적립이 없는 예전 기록');
  assert.equal(earnIsAuto(ec, { ...t, pay: 'bank', earn: undefined }), true, '규칙도 적립도 없다');
});

/* ---------- 읽을 수 없는 문서는 확인 필요로 (ledger-analytics#3) ---------- */
test('ledger: 날짜·종류·금액을 읽을 수 없는 문서는 청구하지 않고 확인 필요 목록에', () => {
  const bad = [
    { id: 'd1', date: '2026년 12월 17일', amount: 5000, pay: 'cc' },
    { id: 'd2', date: '12/17/2026', amount: 5000, pay: 'cc' },
    { id: 'd3', date: '2026-13-01', amount: 5000, pay: 'cc' },
    { id: 'd4', date: '2026-02-30 10:00', amount: 5000, pay: 'cc' },
    { id: 'd5', amount: 5000, pay: 'cc' },
    { id: 't1', date: '2026-12-01', type: 'refund', amount: -100, pay: 'cc' },
    { id: 'm1', date: '2026-12-02', amount: 'abc', pay: 'chk' },
    { id: 'm2', date: '2026-12-02', amount: { v: 1 }, pay: 'chk' },
    { id: 'm3', date: '2026-12-02', type: 'transfer', amount: 100, toAmount: 'x', from: 'bank', to: 'pt' },
    { id: 'm4', date: '2026-12-02', type: 'balance', account: 'bank' },
  ];
  const ok = { id: 'ok', date: '2026-12-03 10:00', amount: 7000, pay: 'cc', balance: '잔액 1,234원' }; // 계산에 안 쓰는 칸은 상관없음
  const L = buildLedger(cfg, [start, ...bad, ok], NOW);
  assert.deepEqual(L.issues.map((i) => i.tx.id), bad.map((t) => t.id));
  assert.deepEqual(keys(L), ['2026-12'], '잘못된 날짜로 엉뚱한 청구서를 만들지 않음');
  assert.equal(stmt(L, '2027-01-14').amount, 7000);
  assert.equal(L.accounts.get('bank').current, 1000000);
  assert.match(L.issues[0].message, /날짜/);
  assert.match(L.issues[4].message, /날짜/);
  assert.match(L.issues[5].message, /종류/);
  assert.equal(L.issues[6].message, '금액을 읽을 수 없습니다: abc');
  assert.equal(L.issues[8].message, '받는 금액을 읽을 수 없습니다: x');
  assert.match(L.issues[9].message, /잔액/);
  // 감춘 내역(금액까지 암호화, 잠금 상태)은 조용히 건너뛴다
  assert.deepEqual(buildLedger(cfg, [{ id: 'h', date: '2026-12-01', hidden: true, enc: 'xx' }], NOW).issues, []);
});

/* ---------- 잔액을 아는지, 기록된 변동 (views#1) ---------- */
test('ledger: 잔액 설정이 없는 계좌는 anchored=false, 기록된 변동만', () => {
  const spend = [1, 2, 3, 4, 5].map((d) => ({ id: `s${d}`, date: `2026-12-0${d}`, amount: 100000, pay: 'chk' }));
  const none = buildLedger(cfg, spend, NOW).accounts.get('bank');
  assert.equal(none.anchored, false);
  assert.equal(none.recorded, -500000);
  const set = buildLedger(cfg, [start, ...spend], NOW).accounts.get('bank');
  assert.equal(set.anchored, true);
  assert.equal(set.current, 500000);
  assert.equal(set.recorded, -500000, '마지막 잔액 설정 이후 변동');
  // 앞으로의 날짜에만 잔액 설정이 있으면 지금 잔액은 모른다
  const later = buildLedger(cfg, [{ ...start, date: '2027-01-01' }, ...spend], NOW).accounts.get('bank');
  assert.equal(later.anchored, false);
  assert.equal(later.recorded, -500000);
});

/* ---------- 가까운 예정만 반영한 예상 잔액 (views#2) ---------- */
test('ledger: 예상 잔액(soon)은 한 달 안의 예정만, projected 는 할부 끝까지', () => {
  const big = { id: 'big', date: '2026-12-05 10:00', amount: 2400000, pay: 'cc', installments: 12 };
  const L = buildLedger(cfg, [start, big], NOW);
  assert.equal(L.horizon, '2027-01-21');
  const s = L.accounts.get('bank');
  assert.equal(s.current, 1000000);
  assert.equal(s.soon, 800000, '1/14 출금 200,000 만');
  assert.equal(s.projected, -1400000);
  assert.equal(buildLedger(cfg, [], '2027-01-31 10:00').horizon, '2027-02-28', '다음 달에 없는 날은 말일');
});
