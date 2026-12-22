// @ts-nocheck — 저장소(Store)에서 사용자 데이터를 바꾸거나 다시 암호화하는 경로 (tooling#8), 데모 데이터.
// 모두 로컬 모드 (동기화는 sync.test.ts)
import { test, beforeEach, vi } from 'vitest';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const { Store, NeedVaultError } = await import('../src/lib/store.ts');
const { createVault, encryptJSON } = await import('../src/lib/vault.ts');
const { parseFiles, buildFiles } = await import('../src/lib/model.ts');
const { buildLedger } = await import('../src/lib/ledger.ts');
const { makeDemo } = await import('../src/lib/demo.ts');

/** 로컬 모드 기기. s.notes 에 알림 [메시지, 종류, 동작] */
const device = () => {
  const s = new Store();
  s.notes = [];
  s.notify = (...a) => { s.notes.push(a); };
  return s;
};
const PASS = 'test-only-pass';
const vaultDevice = async () => {
  const s = device();
  await s.setupVault(PASS, { iterations: 1000 });
  return s;
};
const tx = (id, date, amount, extra = {}) => ({ id, date, cat: '외식', amount, store: `가게${id}`, ...extra });
const ids = (txs) => txs.map((t) => t.id).sort();
const doc = (s, id) => s.data.txs.find((t) => t.id === id);

beforeEach(() => { mem.clear(); });

/* ---------- 가져오기 ---------- */

test('importBundle: 같은 파일을 두 번 가져와도 한 번만 들어가고, 설정은 있는 값을 지키며 없는 것만 더한다', async () => {
  const S = device();
  S.updateConfig((c) => { c.accounts = [{ id: 'cash', name: '내 현금', kind: 'cash' }]; });
  const bundle = {
    config: {
      categories: [{ name: '1. Food', subs: ['외식', '야식'] }, { name: '새 분류', subs: ['a'] }],
      accounts: [{ id: 'cash', name: '덮어쓰면 안 됨', kind: 'cash' }, { id: 'bank', name: '은행', kind: 'bank' }],
      cards: [{ id: 'c1', name: '카드' }],
      extraKey: 1,
    },
    txs: [tx('a', '2026-12-01 09:00', 1000), tx('b', '2026-12-02 09:00', 2000)],
  };
  assert.deepEqual(await S.importBundle(bundle), { count: 2, hidden: 0 });
  await S.importBundle(bundle);
  assert.deepEqual(ids(S.data.txs), ['a', 'b']);
  const food = S.config.categories.find((c) => c.name === '1. Food');
  assert.ok(food.subs.includes('야식') && food.subs.includes('식품'), '소분류는 합친다');
  assert.ok(S.config.categories.some((c) => c.name === '새 분류'));
  assert.equal(S.config.accounts.find((a) => a.id === 'cash').name, '내 현금');
  assert.deepEqual(S.config.accounts.map((a) => a.id), ['cash', 'bank']);
  assert.deepEqual(S.config.cards.map((c) => c.id), ['c1']);
  assert.equal(S.config.extraKey, 1);
});

test('importBundle: 평문 감춘 내역은 잠겨 있으면 아무것도 넣지 않고, 잠금 해제 중이면 암호화해서 넣는다 (캐시에 평문 없음)', async () => {
  const rows = [tx('h1', '2026-12-01 09:00', 1000, { hidden: true, store: '비밀가게' }), tx('n1', '2026-12-01 10:00', 10)];
  await assert.rejects(device().importBundle(rows), NeedVaultError, '암호가 없으면 먼저 정해야 한다');

  const S = await vaultDevice();
  S.lock();
  await assert.rejects(S.importBundle(rows), NeedVaultError);
  assert.equal(S.data.txs.length, 0, '하나도 넣지 않는다');
  await S.unlock(PASS);
  assert.deepEqual(await S.importBundle(rows), { count: 2, hidden: 1 });
  assert.ok(doc(S, 'h1').enc && !doc(S, 'h1').store);
  assert.ok(!mem.get('ab:cache').includes('비밀가게'));
  assert.equal(S.getTx('h1').store, '비밀가게');
});

test('importBundle: 다른 암호로 봉인된 감춘 내역은 금고 정보가 없는 목록이어도 거절하고, 같은 암호의 것은 열어 보고 받는다', async () => {
  const X = device();
  await X.setupVault('other-pass', { iterations: 1000 });
  await X.saveTx(tx('x1', '2026-12-01 09:00', 1000, { hidden: true }));
  const foreign = X.exportBundle();
  await assert.rejects(device().importBundle(foreign.txs), /vault/, '금고 정보가 어디에도 없으면 못 연다');

  const S = await vaultDevice();
  await S.saveTx(tx('s1', '2026-12-02 09:00', 500, { hidden: true }));
  await assert.rejects(S.importBundle(foreign), /다른 암호로 암호화된/);
  await assert.rejects(S.importBundle(foreign.txs), /다른 암호로 암호화된/);
  assert.deepEqual(ids(S.data.txs), ['s1']);

  const mine = S.exportBundle();
  const T = device(); // 금고가 없는 기기: 백업의 금고를 받는다
  await T.importBundle(mine);
  assert.equal(T.vault.salt, S.vault.salt);
  await T.unlock(PASS);
  assert.equal(T.getTx('s1').cat, '외식');

  S.lock();
  await assert.rejects(S.importBundle(mine.txs), NeedVaultError, '금고 정보 없는 암호문은 지금 암호로 열어 봐야 한다');
  await S.unlock(PASS);
  await S.importBundle(mine.txs);
  assert.deepEqual(ids(S.data.txs), ['s1']);
  assert.ok(!S.notes.some(([, kind]) => kind === 'error'), JSON.stringify(S.notes));
});

/* ---------- 금고: 암호 바꾸기, 금액 감추기, 초기화 ---------- */

test('changePassword: 감춘 내역을 모두 새 암호로 다시 봉인한다 (예전 암호로는 열리지 않는다)', async () => {
  const S = await vaultDevice();
  await S.saveTx(tx('h1', '2026-12-01 09:00', 1000, { hidden: true, memo: '비밀' }));
  await S.saveTx(tx('n1', '2026-12-01 10:00', 10));
  const before = doc(S, 'h1').enc;
  await S.changePassword('new-pass-1');
  assert.notEqual(doc(S, 'h1').enc, before);
  assert.equal(S.getTx('h1').memo, '비밀');

  const R = device(); // 캐시에서 다시 연 기기
  R.init();
  await assert.rejects(R.unlock(PASS), /올바르지 않습니다/);
  await R.unlock('new-pass-1');
  assert.equal(R.getTx('h1').memo, '비밀');
  assert.equal(R.getTx('n1').amount, 10);
  S.lock();
  await assert.rejects(S.changePassword('x-pass-2'), /잠금을 해제하세요/);
});

test('setSealAmounts: 금액까지 감추면 평문에는 id·날짜만 남고, 끄면 금액·결제수단이 다시 평문으로', async () => {
  const S = await vaultDevice();
  await S.saveTx(tx('h1', '2026-12-01 09:00', 1000, { hidden: true, pay: 'cash' }));
  const keys = () => Object.keys(doc(S, 'h1')).sort();
  assert.deepEqual(keys(), ['amount', 'date', 'enc', 'hidden', 'id', 'pay']);
  await S.setSealAmounts(true);
  assert.equal(S.vault.sealAmounts, true);
  assert.deepEqual(keys(), ['date', 'enc', 'hidden', 'id']);
  assert.equal(S.getTx('h1').amount, 1000);
  assert.equal(S.ledgerTxs().find((t) => t.id === 'h1').amount, 1000, '잠금 해제 중에는 장부에 금액 반영');
  await S.setSealAmounts(false);
  assert.equal(S.vault.sealAmounts, undefined);
  assert.deepEqual(keys(), ['amount', 'date', 'enc', 'hidden', 'id', 'pay']);
  assert.ok(S.unlocked, '키는 그대로');
  S.lock();
  await assert.rejects(S.setSealAmounts(true), /잠금을 해제하세요/);
});

test('감춘 환불: refundOf 는 평문으로 봉인하고, 예전에 암호문 안에 넣은 문서는 잠금을 풀 때 한 번 다시 봉인한다', async () => {
  const S = await vaultDevice();
  await S.saveTx(tx('h1', '2026-12-01 09:00', -1000, { hidden: true, pay: 'cash', refundOf: 'p1' }));
  assert.deepEqual([doc(S, 'h1').refundOf, doc(S, 'h1').store], ['p1', undefined]);
  // 이 변경 전에 봉인된 문서: refundOf 가 암호문 안에만 있다
  const old = { id: 'h2', date: '2026-12-02 09:00', hidden: true, amount: -500, pay: 'cash', enc: await encryptJSON(S.key, { refundOf: 'p2', store: '비밀' }) };
  S.mutate((d) => { d.txs = [old, ...d.txs]; });
  S.lock();
  assert.equal(S.ledgerTxs().find((t) => t.id === 'h2').refundOf, undefined, '잠긴 동안 장부가 원래 거래를 모른다');
  await S.unlock(PASS);
  assert.equal(doc(S, 'h2').refundOf, 'p2', '다시 봉인해 평문으로');
  assert.notEqual(doc(S, 'h2').enc, old.enc);
  assert.deepEqual([S.getTx('h2').store, S.getTx('h2').refundOf], ['비밀', 'p2']);
  assert.match(S.changes.at(-1).label, /감춘 내역 1건/);
  S.lock();
  assert.equal(S.ledgerTxs().find((t) => t.id === 'h2').refundOf, 'p2');
  const enc = doc(S, 'h2').enc, n = S.changes.length;
  await S.unlock(PASS);
  assert.deepEqual([doc(S, 'h2').enc, S.changes.length], [enc, n], '한 번만');
});

test('resetVault: 감춘 내역과 금고를 지우고 보통 내역은 남긴다', async () => {
  const S = await vaultDevice();
  await S.saveTx(tx('h1', '2026-12-01 09:00', 1000, { hidden: true }));
  await S.saveTx(tx('n1', '2026-12-01 10:00', 10));
  S.lock();
  S.resetVault();
  assert.equal(S.vault, null);
  assert.deepEqual(ids(S.data.txs), ['n1']);
  assert.equal(S.hiddenCount, 0);
  await S.setupVault('another-pass', { iterations: 1000 });
  assert.ok(S.unlocked);
});

test('다른 탭에서 저장한 감춘 내역도 이 탭에서 열리고, 다른 탭에서 암호를 바꾸면 이 탭은 잠근다', async () => {
  const T1 = await vaultDevice();
  const T2 = device();
  T2.init();
  await T2.unlock(PASS);
  await T1.saveTx(tx('h1', '2026-12-01 09:00', 1000, { hidden: true, memo: '비밀' }));
  T2.onStorage('ab:cache', mem.get('ab:cache'));
  await vi.waitFor(() => assert.equal(T2.getTx('h1')?.memo, '비밀'));

  const next = await createVault('new-pass', { iterations: 1000 });
  await T1.resealAll(next.vault, next.key);
  T2.onStorage('ab:cache', mem.get('ab:cache'));
  assert.equal(T2.unlocked, false);
  assert.ok(T2.notes.some(([m, kind]) => kind === 'warn' && /잠갔어요/.test(m)));
  await T2.unlock('new-pass');
  assert.equal(T2.getTx('h1').memo, '비밀');
});

/* ---------- 일괄 수정, 설정 직접 편집 ---------- */

test('rewriteTxs: 잠금 해제 중이면 감춘 내역도 고쳐 다시 봉인하고, 잠겨 있으면 건너뛴다', async () => {
  const S = await vaultDevice();
  await S.saveTx(tx('h1', '2026-12-01 09:00', 1000, { hidden: true }));
  await S.saveTx(tx('n1', '2026-12-01 10:00', 10));
  const enc0 = doc(S, 'h1').enc;
  assert.equal(await S.rewriteTxs((t) => (t.cat === '외식' ? { ...t, cat: '밖에서' } : null), '분류 이름 변경'), 2);
  assert.equal(S.getTx('h1').cat, '밖에서');
  assert.equal(S.getTx('n1').cat, '밖에서');
  assert.equal(doc(S, 'h1').cat, undefined, '분류는 암호문 안에');
  assert.notEqual(doc(S, 'h1').enc, enc0);
  assert.match(S.changes.at(-1).label, /분류 이름 변경 \(2건\)/);

  const enc1 = doc(S, 'h1').enc;
  S.lock();
  assert.equal(await S.rewriteTxs((t) => (t.cat === '밖에서' ? { ...t, cat: '외식' } : null), '되돌리기'), 1);
  assert.equal(doc(S, 'h1').enc, enc1, '잠긴 감춘 내역은 건드리지 않는다');
  await S.unlock(PASS);
  assert.equal(S.getTx('h1').cat, '밖에서');
});

test('replaceConfig: 암호화된 감춘 내역이 있으면 vault 를 지우거나 바꾸지 않고 경고한다 (나머지는 반영)', async () => {
  const S = await vaultDevice();
  await S.saveTx(tx('h1', '2026-12-01 09:00', 1000, { hidden: true }));
  const { vault, ...rest } = S.config;
  S.replaceConfig({ ...rest, cards: [{ id: 'c1', name: '새 카드' }] });
  assert.equal(S.vault.salt, vault.salt);
  assert.deepEqual(S.config.cards.map((c) => c.id), ['c1']);
  assert.ok(S.unlocked, '잠기지 않는다');
  assert.ok(S.notes.some(([m, kind]) => kind === 'warn' && /vault 는 바꾸지 않았습니다/.test(m)));
  assert.ok(S.problems.some((p) => p.level === 'warn' && p.file === 'config.json'));

  const other = await createVault('x-pass', { iterations: 1000 });
  S.replaceConfig({ ...S.config, vault: other.vault });
  assert.equal(S.vault.salt, vault.salt);
  assert.equal(S.getTx('h1').cat, '외식');
  S.replaceConfig({ ...S.config, settings: { a: 1 } });
  assert.ok(!S.problems.some((p) => p.file === 'config.json'), 'vault 를 그대로 두면 경고도 없다');

  const T = await vaultDevice(); // 감춘 내역이 없으면 지울 수 있다
  const { vault: _v, ...cfg } = T.config;
  T.replaceConfig(cfg);
  assert.equal(T.vault, null);
  assert.equal(T.unlocked, false);
});

/* ---------- 데모 ---------- */

test('데모 데이터 (고정 시각): 장부 문제 0건, 파일로 썼다 읽어 다시 써도 그대로, 데모에서는 아무것도 저장하지 않는다', async () => {
  const now = '2026-12-21 09:30';
  const demo = await makeDemo(now);
  assert.ok(demo.txs.length > 100);
  assert.ok(demo.txs.every((t) => t.date <= now), '기준 시각 뒤의 기록은 없다');
  assert.deepEqual(buildLedger(demo.config, demo.txs, now).issues, []);

  const files = buildFiles({ config: demo.config, txs: demo.txs });
  const P = parseFiles(files);
  assert.deepEqual([P.errors, P.warnings], [[], []]);
  assert.equal(P.txs.length, demo.txs.length);
  assert.deepEqual(buildFiles({ config: P.config, txs: P.txs }), files);

  const S = device();
  S.enterDemo(demo, demo.key);
  await S.unsealAll();
  assert.equal(S.status.state, 'demo');
  assert.deepEqual(buildLedger(S.config, S.ledgerTxs(), now).issues, []);
  assert.ok(S.viewTxs().some((t) => t.hidden && t.store), '데모 암호로 감춘 내역이 열려 있다');
  await S.saveTx(tx('d1', '2026-12-21 09:00', 1));
  assert.equal(mem.size, 0, '데모는 캐시에 쓰지 않는다');
});

test('데모 데이터: 같은 시각이면 같은 데모, 언제 만들어도 기준 시각 뒤의 기록·장부 문제가 없다', async () => {
  for (const now of ['2026-12-21 09:30', '2026-12-01 00:05', '2027-01-02 13:00']) {
    const demo = await makeDemo(now);
    assert.deepEqual((await makeDemo(now)).txs.filter((t) => !t.hidden), demo.txs.filter((t) => !t.hidden), '같은 시각이면 같은 데모');
    assert.ok(demo.txs.every((t) => t.date <= now), `${now}: 기준 시각 뒤의 기록은 없다`);
    assert.deepEqual(buildLedger(demo.config, demo.txs, now).issues, [], now);
  }
});
