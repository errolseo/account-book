// @ts-nocheck — 시트 되돌리기와 잠금 (uitx-2): 잠근 뒤에는 감춘 내역의 단계 이름에 가게가 남지 않고, 복호화한 부분도 버린다.
// 되돌리기·다시 하기는 잠긴 채로도 된다(암호문). 저장소(Store)는 로컬 모드 그대로 쓴다
import { test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const { Store } = await import('../src/lib/store.ts');
const { UndoHistory } = await import('../src/features/tx/sheetUndo.ts');

const device = () => {
  const s = new Store();
  s.notify = () => {};
  return s;
};
const tx = (id, date, amount, extra = {}) => ({ id, date, cat: '외식', amount, store: `가게${id}`, ...extra });
const doc = (s, id) => s.data.txs.find((t) => t.id === id);
const editCell = async (S, H, id, patch, label, part) => {
  const done = H.edit(id, label, part);
  await S.saveTx({ ...S.getTx(id), ...patch }, id);
  return done();
};
const plainLeft = (H) => [...H.past, ...H.future].some((s) => s.kind === 'doc' && (s.before?.plain || s.after?.plain));
const until = async (fn) => {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 10));
  return fn();
};

beforeEach(() => { mem.clear(); });

test('undo: 잠근 뒤 되돌리기는 감춘 내역의 가게 이름을 알리지 않는다 (uitx-2)', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.setupVault('test-only-pass', { iterations: 1000 });
  await S.saveTx(tx('h', '2026-12-05 20:00', 30000, { hidden: true, store: '비밀가게' }));
  await editCell(S, H, 'h', { amount: 1000 }, '12-05 20:00 비밀가게 금액');
  assert.equal(H.past.at(-1).label, '12-05 20:00 비밀가게 금액', '열려 있는 동안은 그대로');
  S.lock();
  const r = H.undo();
  assert.equal(r.done, 1, '잠긴 채로도 되돌린다 (암호문)');
  assert.doesNotMatch(r.step.label, /비밀가게/);
  assert.equal(r.step.label, '감춘 내역');
  assert.equal(plainLeft(H), false, '복호화한 부분은 기억하지 않는다');
  assert.equal(S.plain.size, 0);
  const again = H.redo();
  assert.equal(again.done, 1);
  assert.doesNotMatch(again.step.label, /비밀가게/);
});

test('undo: 잠그면 단계 이름은 칸 이름만 남기고, 감춘 내역이 아닌 단계는 그대로', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.setupVault('test-only-pass', { iterations: 1000 });
  await S.saveTx(tx('h', '2026-12-05 20:00', 30000, { hidden: true, store: '비밀가게' }));
  await S.saveTx(tx('p', '2026-12-06 12:00', 8000, { store: '김밥천국' }));
  await editCell(S, H, 'h', { amount: 1000 }, '12-05 20:00 비밀가게 금액', '금액');
  await editCell(S, H, 'p', { amount: 9000 }, '12-06 12:00 김밥천국 금액', '금액');
  S.lock();
  assert.deepEqual(H.past.map((s) => s.label), ['감춘 내역 금액', '12-06 12:00 김밥천국 금액']);
});

test('undo: 감춘 내역이 된 줄의 단계도 잠그면 이름을 지운다', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.setupVault('test-only-pass', { iterations: 1000 });
  await S.saveTx(tx('p', '2026-12-06 12:00', 8000, { store: '약국' }));
  await editCell(S, H, 'p', { amount: 9000 }, '12-06 12:00 약국 금액', '금액');
  await S.saveTx({ ...S.getTx('p'), hidden: true }, 'p'); // 편집 창에서 감춤
  S.lock();
  assert.equal(H.past.at(-1).label, '감춘 내역 금액');
});

test('undo: 잠근 뒤의 단계를 잠금을 풀고 되살리면 그 줄을 다시 연다', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.setupVault('test-only-pass', { iterations: 1000 });
  await S.saveTx(tx('h', '2026-12-05 20:00', 30000, { hidden: true, store: '비밀가게' }));
  await editCell(S, H, 'h', { amount: 1000 }, '12-05 20:00 비밀가게 금액', '금액');
  S.lock();
  assert.equal(H.undo().done, 1);
  await S.unlock('test-only-pass');
  assert.equal(S.getTx('h').amount, 30000);
  assert.equal(H.redo().done, 1);
  assert.ok(await until(() => S.getTx('h')?.amount === 1000), '복호화한 부분 없이 되살린 줄도 다시 열어 보인다');
  assert.equal(S.getTx('h').store, '비밀가게');
});

test('undo: 암호를 바꾼 뒤에는 바꾸기 전에 지운 감춘 내역을 되살리지 않는다 — 예전 암호문은 새 암호로 열 수 없다 (w7 통합)', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.setupVault('test-only-pass', { iterations: 1000 });
  await S.saveTx(tx('h', '2026-12-05 20:00', 30000, { hidden: true, store: '비밀가게' }));
  await S.saveTx(tx('g', '2026-12-05 21:00', 5000, { hidden: true, store: '비밀둘' }));
  await S.saveTx(tx('p', '2026-12-06 12:00', 8000, { store: '김밥천국' }));
  H.deleted(S.deleteTx('p'), '12-06 12:00 김밥천국');
  await editCell(S, H, 'g', { amount: 1000 }, '12-05 21:00 비밀둘 금액', '금액');
  H.deleted(S.deleteTx('h'), '12-05 20:00 비밀가게');
  await S.changePassword('next-test-pass');
  assert.throws(() => H.undo(), /^Error: 감춘 내역 암호가 그사이 바뀌어 되살릴 수 없어요/);
  assert.equal(doc(S, 'h'), undefined, '예전 암호문을 되살리지 않는다');
  assert.equal(H.undo().done, 0, '고친 감춘 내역은 새 암호로 다시 봉인되어 바뀌었으므로 그대로 둔다');
  assert.equal(H.undo().done, 1, '감춘 내역이 아닌 단계는 되돌린다');
  assert.equal(S.getTx('p').amount, 8000);
  S.lock();
  await S.unlock('next-test-pass');
  assert.deepEqual([S.getTx('g').store, S.getTx('g').amount], ['비밀둘', 1000]);
});

test('undo: 감춘 내역 암호를 바꾸는 중이라 거절된 단계는 그 자리에 남겨 끝난 뒤에 다시 한다 — "끝난 뒤에 다시 하세요"가 맞게 (w7 통합)', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.setupVault('test-only-pass', { iterations: 1000 });
  await S.saveTx(tx('h', '2026-12-05 20:00', 30000, { hidden: true, store: '비밀가게' }));
  await S.saveTx(tx('p', '2026-12-06 12:00', 8000, { store: '김밥천국' }));
  const hidden = H.deleted(S.deleteTx('h'), '12-05 20:00 비밀가게');
  H.deleted(S.deleteTx('p'), '12-06 12:00 김밥천국');
  const CHANGING = /^Error: 감춘 내역 암호를 바꾸는 중이에요. 끝난 뒤에 다시 하세요$/;
  S.changing = true; // 바꾼 암호를 올리는 동안 (실제 창은 sync.test 의 w7 core-1·w7 통합이 본다)
  assert.throws(() => H.undoStep(hidden), CHANGING, '알림의 되돌리기');
  assert.deepEqual(H.past.map((s) => s.label), ['12-05 20:00 비밀가게', '12-06 12:00 김밥천국'], '있던 자리에 남는다');
  assert.equal(H.undo().done, 1, '감춘 내역이 아닌 단계는 되돌린다');
  assert.throws(() => H.undo(), CHANGING, 'Ctrl/⌘+Z');
  assert.equal(H.past.at(-1), hidden, '다시 누르면 같은 단계');
  assert.equal(doc(S, 'h'), undefined);
  S.changing = false; // 끝남 (같은 금고)
  assert.equal(H.undo().done, 1);
  assert.equal(S.getTx('h').store, '비밀가게');
  assert.deepEqual(H.past, []);
  // 다시 하기도: 새로 적은 감춘 내역을 되돌린 뒤, 바꾸는 중에 다시 하기
  await S.saveTx(tx('h2', '2026-12-07 09:00', 4000, { hidden: true, store: '비밀셋' }));
  H.added('h2', '12-07 09:00 비밀셋');
  assert.equal(H.undo().done, 1);
  assert.equal(doc(S, 'h2'), undefined);
  S.changing = true;
  assert.throws(() => H.redo(), CHANGING);
  assert.equal(H.future.at(-1)?.label, '12-07 09:00 비밀셋', '다시 하기에 남는다');
  S.changing = false;
  assert.equal(H.redo().done, 1);
  assert.equal(S.getTx('h2').store, '비밀셋');
});
