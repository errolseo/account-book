// @ts-nocheck — 저장소(Store) 로컬 모드: 감춘 내역이 평문으로 새지 않게 하는 안전장치
// (wave 4: core-3 변경 설명, core-7 예전 암호의 백업, core-8 금액까지 암호화)
import { test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const { Store, VaultMismatchError } = await import('../src/lib/store.ts');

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
const doc = (s, id) => s.data.txs.find((t) => t.id === id);

beforeEach(() => { mem.clear(); });

/* ---------- core-3: 변경 설명(커밋 메시지·캐시)에 감춘 내역의 평문이 남지 않는다 ---------- */

test('core-3: 보통 내역으로 저장했다가 올리기 전에 감추면, 예전 변경 설명도 감춘 내역으로 바뀐다 (커밋 메시지·캐시)', async () => {
  const S = await vaultDevice();
  const t = await S.saveTx({ date: '2026-12-21 10:00', amount: 80000, store: '민감한병원', item: '상담' });
  assert.match(S.commitMessage(S.rev), /민감한병원/, '감추기 전에는 보통 설명');
  await S.saveTx({ ...S.getTx(t.id), hidden: true }, t.id);
  const msg = S.commitMessage(S.rev);
  assert.ok(!/민감한병원|상담|80,000/.test(msg), msg);
  assert.ok(!mem.get('ab:cache').includes('민감한병원'));
  assert.deepEqual(S.changes.map((c) => [c.op, c.label]), [['설정', '감춘 내역 암호 설정'], ['추가', '감춘 내역'], ['수정', '감춘 내역']]);

  // 지웠다 되살린 뒤 감춰도, 다른 문서의 설명은 그대로
  const u = await S.saveTx({ date: '2026-12-21 11:00', amount: 3000, store: '보통가게' });
  const saved = S.deleteTx(u.id);
  S.restoreTx(saved);
  const k = await S.saveTx({ date: '2026-12-21 12:00', amount: 5000, store: '그대로가게' });
  await S.saveTx({ ...S.getTx(u.id), hidden: true }, u.id);
  const msg2 = S.commitMessage(S.rev);
  assert.ok(!msg2.includes('보통가게'), msg2);
  assert.ok(msg2.includes('그대로가게'), '감추지 않은 내역의 설명은 남는다');
  assert.ok(S.getTx(k.id));
});

test('core-8: 다른 기기에서 금액까지 암호화를 켰는데 예전 설정으로 봉인된 감춘 내역은 잠금을 풀 때 다시 봉인한다', async () => {
  const S = await vaultDevice();
  const h = await S.saveTx({ date: '2026-12-15 20:00', amount: 123000, pay: 'cash', store: '비밀B', hidden: true });
  assert.equal(doc(S, h.id).amount, 123000);
  // 동기화로 받은 설정: 다른 기기에서 켰다 (이 기기의 문서는 예전 설정으로 봉인)
  S.mutate((d) => { d.config = { ...d.config, vault: { ...d.config.vault, sealAmounts: true } }; });
  assert.ok(S.unlocked, 'sealAmounts 는 키와 무관하다');
  S.lock();
  await S.unlock(PASS);
  assert.deepEqual(Object.keys(doc(S, h.id)).sort(), ['date', 'enc', 'hidden', 'id']);
  assert.deepEqual([S.getTx(h.id).amount, S.getTx(h.id).pay, S.getTx(h.id).store], [123000, 'cash', '비밀B']);
  const enc = doc(S, h.id).enc;
  S.lock();
  await S.unlock(PASS);
  assert.equal(doc(S, h.id).enc, enc, '한 번만');
});

/* ---------- core-7: 암호를 바꾸기 전에 내보낸 백업 ---------- */

test('core-7: 다른 암호의 백업은 VaultMismatchError — 그때 암호로 열어 지금 암호로 다시 봉인하거나, 감춘 내역을 빼고 가져온다', async () => {
  const S = await vaultDevice();
  const n1 = await S.saveTx({ date: '2026-12-01 10:00', amount: 1000, store: '보통가게' });
  const h1 = await S.saveTx({ date: '2026-12-02', amount: 2000, store: '비밀', hidden: true, pay: 'cash' });
  const old = JSON.parse(JSON.stringify(S.exportBundle()));
  await S.changePassword('pw-two');
  S.deleteTx(n1.id);
  S.deleteTx(h1.id);
  const rev = S.rev;

  const e = await S.importBundle(old).then(() => null, (x) => x);
  assert.ok(e instanceof VaultMismatchError, String(e));
  assert.equal(e.name, 'VaultMismatchError');
  assert.equal(e.hidden, 1);
  assert.match(e.message, /다른 암호로 암호화된/);
  assert.equal(S.rev, rev, '아무것도 넣지 않는다');

  await assert.rejects(S.importBundle(old, { password: 'wrong-pass' }), /백업의 암호가 맞지 않습니다/);
  assert.equal(S.rev, rev);

  assert.deepEqual(await S.importBundle(old, { skipHidden: true }), { count: 1, hidden: 0, skippedHidden: 1 });
  assert.equal(S.getTx(n1.id).store, '보통가게');
  assert.equal(doc(S, h1.id), undefined, '감춘 내역은 빼고');

  assert.deepEqual(await S.importBundle(old, { password: PASS }), { count: 2, hidden: 1 });
  assert.equal(S.getTx(h1.id).store, '비밀');
  assert.notEqual(S.vault.salt, old.config.vault.salt, '지금 금고를 그대로 쓴다');
  S.lock();
  await S.unlock('pw-two');
  assert.equal(S.getTx(h1.id).store, '비밀', '지금 암호로 다시 봉인했다');
  assert.equal(S.getTx(h1.id).pay, 'cash');
  assert.ok(!S.notes.some(([, kind]) => kind === 'error'), JSON.stringify(S.notes));

  S.lock();
  await assert.rejects(S.importBundle(old, { password: PASS }), /먼저 잠금을 해제하세요/);
});

test('core-7: 금고 정보 없는 목록의 다른 암호 내역은 skipHidden 으로 빼고 가져온다 (같은 암호의 것은 받는다)', async () => {
  const X = await vaultDevice();
  await X.saveTx({ id: 'x1', date: '2026-12-01 09:00', amount: 1000, store: '남의 비밀', hidden: true });
  const foreign = X.exportBundle().txs;
  const S = await vaultDevice();
  S.lock();
  await S.unlock(PASS); // 같은 암호지만 다른 금고 (salt 다름)
  await S.saveTx({ id: 's1', date: '2026-12-02 09:00', amount: 500, store: '내 비밀', hidden: true });
  const mine = S.exportBundle().txs;
  S.deleteTx('s1');
  await assert.rejects(S.importBundle([...foreign, ...mine, { id: 'n1', date: '2026-12-03', amount: 7 }]), /다른 암호로 암호화된/);
  const r = await S.importBundle([...foreign, ...mine, { id: 'n1', date: '2026-12-03', amount: 7 }], { skipHidden: true });
  assert.deepEqual(r, { count: 2, hidden: 1, skippedHidden: 1 });
  assert.equal(S.getTx('s1').store, '내 비밀');
  assert.ok(S.getTx('n1'));
  assert.equal(doc(S, 'x1'), undefined);
});
