// @ts-nocheck — 시트 화면의 되돌리기(tx-ui#9)·줄 표시(tx-ui#7, tx-ui#12, visual-ux#9)·칸 고르기 도우미. 저장소(Store)는 로컬 모드 그대로 쓴다
import { test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const { Store } = await import('../src/lib/store.ts');
const { UndoHistory, undoKey } = await import('../src/features/tx/sheetUndo.ts');
const { unknownPays, rowName, narrowDate, dayOnlyFor, monthGroups, selectSoon } = await import('../src/features/tx/sheetView.ts');
const { defaultConfig, normalizeConfig } = await import('../src/lib/model.ts');

const device = () => {
  const s = new Store();
  s.notify = () => {};
  return s;
};
const tx = (id, date, amount, extra = {}) => ({ id, date, cat: '외식', amount, store: `가게${id}`, ...extra });
const doc = (s, id) => s.data.txs.find((t) => t.id === id);
/** 시트가 칸 하나를 고칠 때처럼: 저장 전에 기억하고, 저장한 뒤 쌓는다 */
const editCell = async (S, H, id, patch, label = '칸') => {
  const done = H.edit(id, label);
  await S.saveTx({ ...S.getTx(id), ...patch }, id);
  done();
};

beforeEach(() => { mem.clear(); });

test('undo: 칸 고치기를 되돌리고 다시 한다 (저장된 모양 그대로)', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.importBundle([tx('a', '2026-12-17 12:30', 4500, { memo: '메모', note: '모르는 키' })]);
  const orig = doc(S, 'a');
  await editCell(S, H, 'a', { amount: 5000 }, '12-17 가게a 금액');
  assert.equal(S.getTx('a').amount, 5000);
  const r = H.undo();
  assert.equal(r.done, 1);
  assert.equal(r.id, 'a');
  assert.equal(r.step.label, '12-17 가게a 금액');
  assert.deepEqual(doc(S, 'a'), orig, '모르는 키까지 원래 문서 그대로');
  assert.equal(H.undo(), null, '더 되돌릴 것이 없다');
  assert.equal(H.redo().done, 1);
  assert.equal(S.getTx('a').amount, 5000);
  assert.equal(H.redo(), null);
});

test('undo: 추가는 지우고, 다시 하기는 되살린다. 새 변경을 하면 다시 하기는 비워진다', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.saveTx(tx('n', '2026-12-21 09:00', 1000));
  H.added('n', '12-21 가게n');
  assert.equal(H.undo().done, 1);
  assert.equal(doc(S, 'n'), undefined);
  assert.equal(H.redo().id, 'n');
  assert.equal(S.getTx('n').amount, 1000);
  H.undo();
  await S.saveTx(tx('o', '2026-12-21 10:00', 2000));
  H.added('o', 'o');
  assert.equal(H.redo(), null, '새 변경 뒤에는 다시 하기가 없다');
});

test('undo: 지운 것을 되돌리면 원래 문서 그대로, 다시 하기는 다시 지운다', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.importBundle([tx('d', '2026-12-19', 12300, { memo: 'm', note: '모르는 키' })]);
  const orig = doc(S, 'd');
  H.deleted(S.deleteTx('d'), '12-19 가게d');
  assert.equal(doc(S, 'd'), undefined);
  H.undo();
  assert.deepEqual(doc(S, 'd'), orig);
  H.redo();
  assert.equal(doc(S, 'd'), undefined);
  H.undo();
  assert.deepEqual(doc(S, 'd'), orig, '두 번째 되돌리기도 정확하다');
});

test('undo: 그사이 다른 곳에서 바뀐 내역은 건드리지 않고 그 단계를 버린다', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.importBundle([tx('a', '2026-12-17', 4500), tx('b', '2026-12-18', 100)]);
  await editCell(S, H, 'b', { amount: 200 });
  await editCell(S, H, 'a', { amount: 5000 });
  await S.saveTx({ ...S.getTx('a'), memo: '편집 창에서' }, 'a'); // 다른 곳(편집 창)
  const r = H.undo();
  assert.equal(r.done, 0);
  assert.equal(S.getTx('a').memo, '편집 창에서');
  assert.equal(S.getTx('a').amount, 5000);
  assert.equal(H.redo(), null, '하지 못한 단계는 다시 하기에도 없다');
  assert.equal(H.undo().done, 1, '그 앞 단계는 그대로 되돌린다');
  assert.equal(S.getTx('b').amount, 100);
  const del = S.deleteTx('b');
  H.deleted(del, 'b');
  await S.saveTx(tx('b', '2026-12-18', 999)); // 같은 id 가 그사이 다시 생김
  assert.equal(H.undo().done, 0);
  assert.equal(S.getTx('b').amount, 999);
});

test('undo: 붙여넣기는 한 번에 빼고(변경 1번), 그사이 고친 줄은 남긴다. 다시 하기는 뺀 것만 넣는다', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.importBundle([tx('x', '2026-12-01', 1)]);
  await S.importBundle([tx('p1', '2026-12-02', 10), tx('p2', '2026-12-03', 20), tx('p3', '2026-12-04', 30)], { op: '붙여넣기' });
  const step = H.addedMany(['p1', 'p2', 'p3'], '붙여넣은 3건');
  await S.saveTx({ ...S.getTx('p2'), amount: 25 }, 'p2');
  const rev = S.rev;
  const r = H.undoStep(step);
  assert.deepEqual([r.done, r.total], [2, 3]);
  assert.equal(S.rev, rev + 1, '저장소 변경은 한 번');
  assert.deepEqual(S.data.txs.map((t) => t.id).sort(), ['p2', 'x']);
  assert.equal(S.changes.at(-1).op, '되돌리기');
  assert.equal(H.redo().done, 2);
  assert.deepEqual(S.data.txs.map((t) => t.id).sort(), ['p1', 'p2', 'p3', 'x']);
  assert.equal(S.getTx('p2').amount, 25);
});

test('undo: 알림의 되돌리기는 뒤에 다른 변경이 있어도 그 단계만 되돌리고, 이미 되돌린 단계는 다시 하지 않는다', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.saveTx(tx('a', '2026-12-01', 1));
  const A = H.added('a', 'a');
  await S.saveTx(tx('b', '2026-12-02', 2));
  const B = H.added('b', 'b');
  assert.equal(H.undoStep(A).done, 1);
  assert.equal(doc(S, 'a'), undefined);
  assert.ok(doc(S, 'b'));
  assert.deepEqual(H.past, [B]);
  assert.equal(H.redo(), null, '순서를 건너뛴 되돌리기는 다시 하기에 넣지 않는다');
  assert.equal(H.undoStep(B).done, 1);
  assert.equal(H.undoStep(B), null, '이미 되돌림');
  assert.equal(H.redo().done, 1, '마지막 단계를 되돌린 것은 다시 할 수 있다');
});

test('undo: 데모·다른 저장소로 바뀌면 쌓인 것을 버린다. 최근 30개만 둔다', async () => {
  const S = device(), H = new UndoHistory(S);
  for (let i = 0; i < 35; i++) {
    await S.saveTx(tx(`t${i}`, '2026-12-01', i));
    H.added(`t${i}`, `t${i}`);
  }
  assert.equal(H.past.length, 30);
  assert.equal(H.past[0].label, 't5');
  S.mode = 'demo';
  assert.equal(H.undo(), null);
  assert.equal(doc(S, 't34').amount, 34);
});

test('undo: 감춘 내역은 암호문과 복호화한 부분을 함께 되살린다', async () => {
  const S = device(), H = new UndoHistory(S);
  await S.setupVault('test-only-pass', { iterations: 1000 });
  await S.saveTx(tx('h', '2026-12-05 20:00', 30000, { hidden: true, store: '비밀가게' }));
  const sealed = doc(S, 'h');
  assert.ok(sealed.enc && !sealed.store);
  await editCell(S, H, 'h', { store: '다른가게' });
  assert.equal(S.getTx('h').store, '다른가게');
  H.undo();
  assert.deepEqual(doc(S, 'h'), sealed);
  assert.equal(S.getTx('h').store, '비밀가게');
  S.lock();
  assert.equal(H.redo().done, 1, '잠근 뒤에도 암호문은 되살린다');
  assert.equal(S.plain.size, 0, '잠겨 있으면 복호화한 부분은 메모리에 두지 않는다');
  await S.unlock('test-only-pass');
  assert.equal(S.getTx('h').store, '다른가게');
});

test('undoKey: Ctrl/⌘+Z 되돌리기, Ctrl/⌘+Shift+Z·Ctrl+Y 다시 하기 (한글 자판에서도 물리 키로)', () => {
  const k = (code, o = {}) => undoKey({ code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
  assert.equal(k('KeyZ', { ctrlKey: true }), 'undo');
  assert.equal(k('KeyZ', { metaKey: true }), 'undo');
  assert.equal(k('KeyZ', { metaKey: true, shiftKey: true }), 'redo');
  assert.equal(k('KeyY', { ctrlKey: true }), 'redo');
  assert.equal(k('KeyY', { metaKey: true }), null);
  assert.equal(k('KeyZ'), null);
  assert.equal(k('KeyZ', { ctrlKey: true, altKey: true }), null);
  assert.equal(k('KeyX', { ctrlKey: true }), null);
});

/* ---------- 줄 표시 ---------- */
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '월급통장', kind: 'bank' }, { id: 'pt', name: '포인트', kind: 'point', unit: 'P', rate: 1 }],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31 },
    { id: 'pay-x', name: '연결 안 된 페이', kind: 'pay' },
  ],
});

test('unknownPays: 등록되지 않은 결제수단·입금 계좌만 (tx-ui#7)', () => {
  assert.deepEqual(unknownPays(cfg, { amount: 1, pay: 'card-a' }), []);
  assert.deepEqual(unknownPays(cfg, { amount: 1, pay: '신용카드 A' }), [], '이름으로 적어도 된다');
  assert.deepEqual(unknownPays(cfg, { amount: 1 }), [], '비어 있으면 경고하지 않는다');
  assert.deepEqual(unknownPays(cfg, { amount: 1, pay: '새 카드' }), ['새 카드']);
  assert.deepEqual(unknownPays(cfg, { amount: 3000, pay: { pt: 1000, '모르는 페이': null } }), ['모르는 페이'], '나눠 낸 결제');
  assert.deepEqual(unknownPays(cfg, { amount: 1, pay: 'pay-x' }), ['pay-x'], '연결 카드가 없는 간편결제도');
  assert.deepEqual(unknownPays(cfg, { type: 'income', amount: 1, to: '모르는 통장' }), ['모르는 통장']);
  assert.deepEqual(unknownPays(cfg, { type: 'income', amount: 1, to: 'main' }), []);
  assert.deepEqual(unknownPays(cfg, { type: 'transfer', amount: 1, from: 'x', to: 'y' }), [], '이체는 보지 않는다');
});

test('rowName: 날짜와 제목 (스크린리더·되돌리기 알림)', () => {
  assert.equal(rowName(cfg, { date: '2026-12-17 12:30', store: '스타벅스', item: '라떼', amount: 1 }, '2026'), '12-17 12:30 스타벅스');
  assert.equal(rowName(cfg, { date: '2025-12-17', item: '버스', amount: 1 }, '2026'), '2025-12-17 버스');
  assert.equal(rowName(cfg, { date: '2026-12-15', type: 'transfer', from: 'main', to: 'pt', amount: 1 }, '2026'), '12-15 월급통장 → 포인트');
});

test('narrowDate / dayOnlyFor: 좁은 화면은 날짜만 짧게, 고칠 때도 날짜만 (visual-ux#9)', () => {
  assert.deepEqual(narrowDate('2026-12-19 11:20', '2026', true), { value: '19일', raw: '12-19' });
  assert.deepEqual(narrowDate('2026-12-09', '2026', true), { value: '9일', raw: '12-09' });
  assert.deepEqual(narrowDate('2026-12-19 11:20', '2026', false), { value: '12-19', raw: '12-19' });
  assert.deepEqual(narrowDate('2025-12-19 11:20', '2026', false), { value: '2025-12-19', raw: '2025-12-19' });
  assert.deepEqual(narrowDate(undefined, '2026', true), { value: '', raw: '' });
  const nov = { date: '2026-11-30' }, dec = { date: '2026-12-01 08:00' };
  assert.equal(dayOnlyFor([dec, { date: '2026-12-19' }], false), true, '한 달 안');
  assert.equal(dayOnlyFor([dec, nov], false), false, '여러 달인데 경계 줄이 없으면 월도');
  assert.equal(dayOnlyFor([dec, nov], true), true, '연간 보기: 달마다 경계 줄');
  assert.equal(dayOnlyFor([], false), true);
});

test('selectSoon: 포커스를 받은 칸은 다음 그림 때 모두 고른다 — 그사이 글자를 치기 시작했거나 다른 칸으로 옮겨 갔으면 그대로 둔다', () => {
  const frames = [];
  const frame = (fn) => frames.push(fn);
  const doc = { activeElement: null };
  const input = () => ({ ownerDocument: doc, selected: 0, select() { this.selected++; } });
  const typed = { current: false };
  const a = input();
  doc.activeElement = a;
  selectSoon(a, typed, frame);
  assert.equal(a.selected, 0, '클릭이 커서를 놓은 뒤(다음 그림 때)');
  frames.shift()();
  assert.equal(a.selected, 1);
  // 클릭하고 바로 쳤거나 긴 작업으로 그림이 늦으면 그사이 친 글자가 있다: 그때 고르면 다음 글자가 친 글자를 지운다
  selectSoon(a, typed, frame);
  typed.current = true;
  frames.shift()();
  assert.equal(a.selected, 1, '친 글자는 고르지 않는다');
  // 그사이 다른 칸으로 옮겨 갔으면 그대로 (select()는 포커스를 되가져온다)
  typed.current = false;
  selectSoon(a, typed, frame);
  doc.activeElement = input();
  frames.shift()();
  assert.equal(a.selected, 1);
});

test('monthGroups: 연간 보기는 달마다 묶고(경계 줄), 아니면 한 묶음 (tx-ui#12)', () => {
  const list = [{ id: 'a', date: '2026-12-02' }, { id: 'b', date: '2026-12-01' }, { id: 'c', date: '2026-11-30' }, { id: 'd' }];
  assert.deepEqual(monthGroups(list, false), [{ ym: null, rows: list }]);
  assert.deepEqual(monthGroups(list, true).map((g) => [g.ym, g.rows.map((t) => t.id).join('')]), [['2026-12', 'ab'], ['2026-11', 'c'], ['', 'd']]);
  assert.deepEqual(monthGroups([], true), []);
});
