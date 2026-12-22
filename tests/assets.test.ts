// @ts-nocheck — 자산 화면 계산: 실제 청구액 입력값, 잔액을 모르는 계좌, 가까운 예정, 청구서 선결제·결제 기록, 이름 바꾸기·참조 세기
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { buildLedger } from '../src/lib/ledger.ts';
import { billPreset, soonOf, isShort, afterLabel, cashTotals, stmtPays, billNote, payNote, stmtTag } from '../src/features/assets/view.ts';
import { keepOldName, countRefs, nameClash, clashMessage, dependents, retarget, takenKeys, removeEntity, restoreEntity, earnRefs } from '../src/features/assets/entity.ts';

const NOW = '2026-12-21 09:00';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'bank', name: '통장', kind: 'bank' }, { id: 'sub', name: '생활비', kind: 'bank' }, { id: 'pt', name: '포인트', kind: 'point', rate: 1 }],
  cards: [
    { id: 'cc', name: '카드', kind: 'credit', account: 'bank', payDay: 14, closeDay: 31 }, // 한 달 사용분 → 다음 달 14일
    { id: 'chk', name: '체크', kind: 'debit', account: 'sub' },
  ],
});
const start = { id: 'b0', type: 'balance', date: '2026-11-01 09:00', account: 'bank', balance: 1000000 };
const stmt = (L, due) => L.cards.get('cc').statements.find((s) => s.due === due);
/** 청구서 상세의 '실제 청구액 입력'을 고치지 않고 저장한 것 */
const saveBill = (L, due) => ({ id: 'bill', ...billPreset('cc', stmt(L, due)) });

/* ---------- 실제 청구액 입력 (ledger-analytics#1, 통합 위험 1) ---------- */
test('billPreset: 선결제가 있어도 청구서 총액이라 그대로 저장해도 잔액이 그대로', () => {
  const txs = [
    start,
    { id: 'x', date: '2026-11-10 10:00', amount: 300000, pay: 'cc' },
    { id: 'pre', type: 'transfer', date: '2026-12-01 10:00', amount: 100000, from: 'bank', to: 'cc' },
  ];
  const L = buildLedger(cfg, txs, NOW);
  assert.equal(L.accounts.get('bank').current, 700000);
  assert.equal(billPreset('cc', stmt(L, '2026-12-14')).amount, 300000, '선결제 전 총액');
  const L2 = buildLedger(cfg, [...txs, saveBill(L, '2026-12-14')], NOW);
  assert.equal(L2.accounts.get('bank').current, 700000, '선결제를 두 번 빼지 않음');
  assert.equal(stmt(L2, '2026-12-14').amount, 200000);
  assert.deepEqual(L2.issues, []);
});

test('billPreset: 결제 기록으로 이미 낸 청구서도 총액 (0원이 아님)', () => {
  const txs = [
    start,
    { id: 'n1', date: '2026-11-15 10:00', amount: 50000, pay: 'cc' },
    { id: 'n2', date: '2026-12-05 10:00', amount: 20000, pay: 'cc' },
    { id: 'pay', type: 'transfer', date: '2026-12-14 09:00', amount: 50000, from: 'bank', to: 'cc' },
  ];
  const L = buildLedger(cfg, txs, NOW);
  assert.equal(stmt(L, '2026-12-14').amount, 0);
  const p = billPreset('cc', stmt(L, '2026-12-14'));
  assert.deepEqual(p, { type: 'bill', card: 'cc', date: '2026-12-14', amount: 50000 });
  const L2 = buildLedger(cfg, [...txs, saveBill(L, '2026-12-14')], NOW);
  assert.equal(L2.accounts.get('bank').current, 950000);
  assert.equal(L2.accounts.get('bank').projected, 930000, '다음 청구서도 그대로');
  assert.deepEqual(L2.issues, [], "'청구 금액보다 많이 납부' 경고가 생기지 않음");
});

/* ---------- 잔액을 모르는 계좌 (views#1) ---------- */
// 통장: 11/1 잔액 1,000,000 · 생활비: 잔액 설정 없이 체크카드로만 5번 100,000
const spend = [1, 2, 3, 4, 5].map((d) => ({ id: `s${d}`, date: `2026-12-0${d} 12:00`, amount: 100000, pay: 'chk' }));
const big = { id: 'big', date: '2026-12-05 10:00', amount: 2400000, pay: 'cc', installments: 12 }; // 1/14부터 200,000 × 12
const banks = (L) => ['bank', 'sub'].map((id) => L.accounts.get(id));

test('cashTotals: 잔액 설정이 없는 계좌는 계좌 합계·예정 반영 후에서 빠지고 개수만 센다', () => {
  const L = buildLedger(cfg, [start, ...spend, big], NOW);
  const [bank, sub] = banks(L);
  assert.equal(sub.anchored, false);
  assert.equal(sub.current, -500000, '기록된 변동일 뿐');
  const t = cashTotals([bank, sub]);
  assert.deepEqual(t.known.map((s) => s.account.id), ['bank']);
  assert.equal(t.unknown, 1);
  assert.equal(t.cash, 1000000, '−500,000 이 순자산을 깎지 않음');
  assert.equal(t.projected, -1400000);
  assert.deepEqual(cashTotals([]), { known: [], unknown: 0, cash: 0, projected: 0 });
});

/* ---------- 가까운 예정만 반영한 예상 잔액·잔액 부족 (views#2) ---------- */
test('soonOf·isShort: 할부는 한 달 안의 회차만, 잔액 부족은 잔액을 아는 계좌만', () => {
  const L = buildLedger(cfg, [start, ...spend, big], NOW);
  const [bank, sub] = banks(L);
  assert.equal(bank.projected, -1400000, '할부 12회 모두 빼면 음수');
  const soon = soonOf(bank, L.horizon);
  assert.deepEqual(soon.map((u) => [u.at, u.delta]), [['2027-01-14 00:00', -200000]]);
  assert.equal(afterLabel(soon.at(-1)), '1/14 출금 후');
  assert.equal(bank.soon, 800000);
  assert.equal(isShort(bank), false, '1/14 출금 후 800,000원이면 부족하지 않음');
  assert.equal(isShort(sub), false, '잔액을 모르는 계좌는 빨갛게 표시하지 않음');
  // 한 달 안의 예정만으로도 모자라면 부족
  const poor = buildLedger(cfg, [{ ...start, balance: 100000 }, big], NOW).accounts.get('bank');
  assert.equal(poor.soon, -100000);
  assert.equal(isShort(poor), true);
  // 0원 변동은 예정 목록에서 뺀다, 그날 포함
  const L2 = buildLedger(cfg, [start, { id: 'z', date: '2027-01-21', type: 'income', amount: 0, to: 'bank' }, { id: 'inc', date: '2027-01-21 18:00', type: 'income', amount: 5000, to: 'bank' }], NOW);
  assert.equal(L2.horizon, '2027-01-21');
  assert.deepEqual(soonOf(L2.accounts.get('bank'), L2.horizon).map((u) => u.tx.id), ['inc']);
  assert.equal(afterLabel(soonOf(L2.accounts.get('bank'), L2.horizon)[0]), '1/21 입금 후');
  assert.equal(afterLabel({ at: '2027-01-02 23:59', delta: -10, anchor: 5 }), '1/2 잔액 설정 후');
});

/* ---------- 청구서의 선결제·결제 기록·실제 청구액 (ledger-analytics#1 화면) ---------- */
test('billNote·payNote·stmtTag: 선결제는 출금액과 함께, 결제 기록은 따로, 실제 청구액이면 계산값', () => {
  const pre = stmt(buildLedger(cfg, [start, { id: 'x', date: '2026-11-10', amount: 300000, pay: 'cc' }, { id: 'pre', type: 'transfer', date: '2026-12-01', amount: 100000, from: 'bank', to: 'cc' }], NOW), '2026-12-14');
  assert.deepEqual(stmtPays(pre), { prepaid: 100000, settled: 0 });
  assert.deepEqual(billNote(pre), ['선결제 100,000원']);
  assert.equal(payNote(pre), '출금 200,000원');
  assert.deepEqual(stmtTag(pre), ['선결제 10만']);
  const paid = stmt(buildLedger(cfg, [start, { id: 'n1', date: '2026-11-15', amount: 50000, pay: 'cc' }, { id: 'pay', type: 'transfer', date: '2026-12-15', amount: 50000, from: 'bank', to: 'cc' }], NOW), '2026-12-14');
  assert.deepEqual(stmtPays(paid), { prepaid: 0, settled: 50000 });
  assert.equal(paid.amount, 0);
  assert.deepEqual(billNote(paid), []);
  assert.equal(payNote(paid), '이체 50,000원', "'출금 0원'이라고 하지 않음");
  assert.deepEqual(stmtTag(paid), []);
  const billed = stmt(buildLedger(cfg, [start, { id: 'n1', date: '2026-11-15', amount: 50000, pay: 'cc' }, { id: 'bill', type: 'bill', date: '2026-12-14', card: 'cc', amount: 52000 }], NOW), '2026-12-14');
  assert.equal(billed.total, 52000);
  assert.deepEqual(billNote(billed), ['계산값 50,000원']);
  assert.equal(payNote(billed), '');
  assert.deepEqual(stmtTag(billed), ['실제 청구액']);
  const plain = stmt(buildLedger(cfg, [start, { id: 'n1', date: '2026-11-15', amount: 50000, pay: 'cc' }], NOW), '2026-12-14');
  assert.deepEqual(billNote(plain), []);
  assert.equal(payNote(plain), '');
  // 실제 청구액 + 선결제
  const both = stmt(buildLedger(cfg, [start, { id: 'n1', date: '2026-11-15', amount: 50000, pay: 'cc' }, { id: 'pre', type: 'transfer', date: '2026-12-01', amount: 20000, from: 'bank', to: 'cc' }, { id: 'bill', type: 'bill', date: '2026-12-14', card: 'cc', amount: 52000 }], NOW), '2026-12-14');
  assert.deepEqual(billNote(both), ['계산값 50,000원', '선결제 20,000원']);
  assert.equal(payNote(both), '출금 32,000원');
  assert.deepEqual(stmtTag(both), ['실제 청구액', '선결제 2만']);
});

/* ---------- 이름 바꾸기·참조 세기 (views#7) ---------- */
const named = normalizeConfig({ ...cfg, cards: [{ id: 'card-a', name: '신한카드', kind: 'credit', account: 'bank', payDay: 14 }] });
const byName = [start, { id: 'n', date: '2026-12-01', amount: 50000, pay: '신한카드' }, { id: 'i', date: '2026-12-02', amount: 30000, pay: 'card-a' }];
const rename = (c, next) => normalizeConfig({ ...c, cards: c.cards.map((x) => (x.id === next.id ? next : x)) });

test('keepOldName: 이름을 바꿔도 예전 이름으로 적은 거래가 그 카드에 남는다', () => {
  const before = buildLedger(named, byName, NOW).cards.get('card-a').outstanding;
  assert.equal(before, 80000);
  // 예전처럼 이름만 바꾸면 '신한카드'로 적은 거래가 카드에서 빠진다
  const old = named.cards[0];
  const broken = buildLedger(rename(named, { ...old, name: '신한 Deep' }), byName, NOW);
  assert.equal(broken.cards.get('card-a').outstanding, 30000);
  assert.match(broken.issues[0].message, /알 수 없는 결제수단: 신한카드/);
  const kept = keepOldName(old, { ...old, name: '신한 Deep' });
  assert.deepEqual(kept.aliases, ['신한카드']);
  const L = buildLedger(rename(named, kept), byName, NOW);
  assert.equal(L.cards.get('card-a').outstanding, 80000);
  assert.deepEqual(L.issues, []);
});

test('keepOldName: 별칭 중복·id·새 이름과 같은 별칭은 빼고, 이름이 그대로면 그대로', () => {
  const a = { id: 'main', name: '주거래', kind: 'bank', aliases: ['급여통장'] };
  const unchanged = { ...a, memo: '메모만 고침' };
  assert.equal(keepOldName(a, unchanged), unchanged, '이름이 그대로면 그대로');
  assert.deepEqual(keepOldName(a, { ...a, name: '국민 주거래' }).aliases, ['급여통장', '주거래']);
  assert.deepEqual(keepOldName(a, { ...a, name: '급여통장' }).aliases, ['주거래'], '별칭을 이름으로 쓰면 별칭에서 빠진다');
  assert.deepEqual(keepOldName({ ...a, aliases: ['주거래'] }, { ...a, aliases: ['주거래'], name: '새 이름' }).aliases, ['주거래'], '중복 없음');
  const same = { id: 'cash', name: 'cash', kind: 'cash' };
  assert.equal('aliases' in keepOldName(same, { ...same, name: '지갑' }), false, 'id 와 같은 예전 이름은 별칭으로 남기지 않음');
  assert.equal(keepOldName(null, { id: 'x', name: '새 계좌', kind: 'bank' }).aliases, undefined, '새로 만들 때는 그대로');
  const back = keepOldName({ id: 'm', name: 'B', kind: 'bank', aliases: ['A'] }, { id: 'm', name: 'A', kind: 'bank', aliases: ['A'] });
  assert.deepEqual(back.aliases, ['B'], '예전 이름으로 되돌리기');
});

test('countRefs: id·이름·별칭 어느 것으로 적었든, 결제·적립·계좌·이체·카드 모두 센다', () => {
  const c = normalizeConfig({
    ...cfg,
    accounts: [...cfg.accounts, { id: 'cvs', name: '편의점 포인트', kind: 'point', aliases: ['CU포인트'] }],
    cards: [...cfg.cards, { id: 'card-a', name: '신한카드', kind: 'credit', account: 'bank', aliases: ['신한'] }],
  });
  const txs = [
    { id: '1', date: '2026-12-01', amount: 1000, pay: 'card-a' },
    { id: '2', date: '2026-12-01', amount: 1000, pay: '신한카드' },
    { id: '3', date: '2026-12-01', amount: 1000, pay: { 신한: 600, cvs: 400 } },
    { id: '4', date: '2026-12-01', amount: 1000, pay: 'chk', earn: { CU포인트: 10 } },
    { id: '5', date: '2026-12-01', type: 'transfer', amount: 1000, from: '통장', to: '신한카드' },
    { id: '6', date: '2026-12-01', type: 'bill', card: '신한', amount: 1000 },
    { id: '7', date: '2026-12-01', type: 'point', point: '편의점 포인트', amount: 10 },
    { id: '8', date: '2026-12-01', type: 'balance', account: 'bank', balance: 1 },
    { id: '9', date: '2026-12-01', amount: 1000, pay: '없는카드' },
  ];
  assert.equal(countRefs(c, txs, 'card-a'), 5, '1·2·3·5·6');
  assert.equal(countRefs(c, txs, 'cvs'), 3, '3·4·7');
  assert.equal(countRefs(c, txs, 'bank'), 2, '5(이름)·8');
  assert.equal(countRefs(c, txs, 'chk'), 1);
  assert.equal(countRefs(c, [], 'card-a'), 0);
});

/* ---------- 이름 겹침 (shell-2) ---------- */
test('nameClash: 이름을 바꾸며 남긴 별칭·다른 계좌의 이름·id 를 새 이름으로 쓰지 못한다', () => {
  const main = { id: 'main', name: '주거래 통장', kind: 'bank' };
  const renamed = keepOldName(main, { ...main, name: '옛 주거래 통장' });
  const c = normalizeConfig({ ...cfg, accounts: [...cfg.accounts, renamed] });
  assert.equal(nameClash(c, '주거래 통장', null)?.id, 'main', '예전 이름(별칭)');
  assert.equal(nameClash(c, '통장', null)?.id, 'bank', '다른 계좌의 이름');
  assert.equal(nameClash(c, 'cc', null)?.id, 'cc', '카드의 id');
  assert.equal(nameClash(c, '체크', 'chk'), null, '자기 이름은 겹침이 아니다');
  assert.equal(nameClash(c, '옛 주거래 통장', 'main'), null);
  assert.equal(nameClash(c, '새 통장', null), null);
  assert.equal(nameClash(c, '', null), null);
  assert.match(clashMessage(nameClash(c, '주거래 통장', null), '주거래 통장'), /옛 주거래 통장.*예전 이름/);
  assert.match(clashMessage(nameClash(c, '통장', null), '통장'), /이미 다른 계좌·카드가 쓰는 이름이에요: 통장/);
  assert.match(clashMessage(nameClash(c, 'cc', null), 'cc'), /카드의 ID/);
  // 새 계좌의 자동 id 는 다른 계좌·카드의 id·이름·별칭을 피한다
  assert.ok(['main', 'bank', '통장', '주거래 통장', '옛 주거래 통장', 'cc', '카드'].every((k) => takenKeys(c).has(k)));
});

/* ---------- 지울 계좌에서 출금하는 카드 (shell-5) ---------- */
test('dependents: 그 계좌에서 출금하는 카드와, 그 카드를 거쳐 결제하는 간편결제', () => {
  assert.deepEqual(dependents(cfg, 'sub').map((c) => c.id), ['chk']);
  assert.deepEqual(dependents(cfg, 'bank').map((c) => c.id), ['cc']);
  const c = normalizeConfig({
    ...cfg,
    cards: [...cfg.cards, { id: 'npay', name: '네이버페이', kind: 'pay', via: '체크' }, { id: 'kpay', name: '카카오페이', kind: 'pay', via: '생활비' }],
  });
  assert.deepEqual(dependents(c, 'sub').map((x) => x.id), ['chk', 'npay', 'kpay'], '이름으로 적은 연결도');
  assert.deepEqual(dependents(c, 'chk').map((x) => x.id), ['npay'], '카드를 지울 때는 그 카드를 쓰는 간편결제');
  assert.deepEqual(dependents(c, 'pt'), []);
});

test('retarget: 지울 계좌를 직접 가리키는 출금 계좌·간편결제만 다른 계좌로 옮긴다', () => {
  const c = normalizeConfig(structuredClone({
    ...cfg,
    cards: [...cfg.cards, { id: 'npay', name: '네이버페이', kind: 'pay', via: '체크' }, { id: 'kpay', name: '카카오페이', kind: 'pay', via: '생활비' }],
  })); // retarget 은 cfg 를 고치므로 공용 cfg 의 카드를 건드리지 않게 복사
  const moved = retarget(c, 'sub', 'bank');
  assert.deepEqual(moved, [{ id: 'chk', key: 'account', prev: 'sub' }, { id: 'kpay', key: 'via', prev: '생활비' }]);
  assert.equal(c.cards.find((x) => x.id === 'chk').account, 'bank');
  assert.equal(c.cards.find((x) => x.id === 'kpay').via, 'bank');
  assert.equal(c.cards.find((x) => x.id === 'npay').via, '체크', '카드를 거치는 간편결제는 그대로 (카드가 옮겨지므로)');
  assert.deepEqual(dependents(normalizeConfig({ ...c, accounts: c.accounts.filter((a) => a.id !== 'sub') }), 'bank').map((x) => x.id), ['cc', 'chk', 'npay', 'kpay']);
});

test('retarget: 옮길 곳이 빈 값이면 참조를 지운다 (출금 계좌 미지정, 빈 문자열을 남기지 않음)', () => {
  const c = normalizeConfig(structuredClone({ ...cfg, cards: [...cfg.cards, { id: 'kpay', name: '카카오페이', kind: 'pay', via: 'sub' }] }));
  const moved = retarget(c, 'sub', '');
  assert.deepEqual(moved.map((m) => m.id), ['chk', 'kpay']);
  assert.ok(!('account' in c.cards.find((x) => x.id === 'chk')), '빈 account 를 남기지 않는다');
  assert.ok(!('via' in c.cards.find((x) => x.id === 'kpay')));
});

test('removeEntity·restoreEntity: 지운 계좌를 원래 자리에, 옮긴 카드를 예전 출금 계좌로 되돌린다 (shell-5 되돌리기)', () => {
  const c = normalizeConfig(structuredClone(cfg));
  const r = removeEntity(c, 'accounts', 'sub', 'bank');
  assert.deepEqual(c.accounts.map((a) => a.id), ['bank', 'pt']);
  assert.equal(c.cards.find((x) => x.id === 'chk').account, 'bank');
  restoreEntity(c, 'accounts', r);
  assert.deepEqual(c.accounts.map((a) => a.id), ['bank', 'sub', 'pt']);
  assert.equal(c.cards.find((x) => x.id === 'chk').account, 'sub');
  // 비우기로 지웠다가 되돌리기
  const r2 = removeEntity(c, 'accounts', 'sub');
  assert.ok(!('account' in c.cards.find((x) => x.id === 'chk')));
  restoreEntity(c, 'accounts', r2);
  assert.equal(c.cards.find((x) => x.id === 'chk').account, 'sub');
  // 그사이 다른 곳으로 옮긴 카드는 그대로 둔다
  const r3 = removeEntity(c, 'accounts', 'sub', 'bank');
  c.cards.find((x) => x.id === 'chk').account = 'pt';
  restoreEntity(c, 'accounts', r3);
  assert.equal(c.cards.find((x) => x.id === 'chk').account, 'pt');
  assert.equal(removeEntity(c, 'cards', 'nope'), null);
});

test('removeEntity·restoreEntity: 포인트를 지우면 그 포인트로 쌓던 적립 규칙도 지우고(이름으로 적은 것도), 되돌리면 다시 넣는다', () => {
  const c = normalizeConfig(structuredClone({
    ...cfg,
    accounts: [...cfg.accounts, { id: 'pt2', name: '마일리지', kind: 'point', rate: 1 }],
    cards: [
      { ...cfg.cards[0], earn: { pt: 0.005, pt2: 0.01 } },
      { ...cfg.cards[1], earn: { 포인트: 0.002 } }, // 이름으로 적은 규칙
    ],
  }));
  assert.deepEqual(earnRefs(c, 'pt').map((x) => x.name), ['카드', '체크']);
  const r = removeEntity(c, 'accounts', 'pt');
  assert.deepEqual(c.cards[0].earn, { pt2: 0.01 });
  assert.ok(!('earn' in c.cards[1]), '빈 earn 을 남기지 않는다');
  restoreEntity(c, 'accounts', r);
  assert.deepEqual(c.cards[0].earn, { pt: 0.005, pt2: 0.01 });
  assert.deepEqual(c.cards[1].earn, { 포인트: 0.002 });
  // 그사이 새로 적은 규칙은 덮지 않는다
  const r2 = removeEntity(c, 'accounts', 'pt');
  c.cards[0].earn = { pt: 0.02 };
  restoreEntity(c, 'accounts', r2);
  assert.deepEqual(c.cards[0].earn, { pt: 0.02 });
  // 포인트가 아닌 계좌는 적립 규칙과 상관없다
  assert.deepEqual(earnRefs(c, 'bank'), []);
});
