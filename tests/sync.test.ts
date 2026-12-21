// @ts-nocheck — 기존 node:test 시나리오를 그대로 옮긴 테스트 (동작 검증용)
// GitHub 동기화 시나리오 테스트: 가짜 GitHub(메모리 속 git 객체 저장소)로 실제 REST 호출 흐름을 그대로 돌린다.
import { test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const { Store } = await import('../src/lib/store.ts');
const { parseFiles } = await import('../src/lib/model.ts');

class FakeRepo {
  constructor() { this.obj = new Map(); this.ref = null; this.n = 0; this.log = []; this.hook = null; }
  sha(s) { return createHash('sha1').update(s).digest('hex'); }
  blob(text) {
    const b = Buffer.from(text, 'utf8');
    const sha = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b])).digest('hex');
    this.obj.set(sha, { type: 'blob', text });
    return sha;
  }
  tree(entries) {
    const list = [...entries].sort(([a], [b]) => (a < b ? -1 : 1));
    const sha = this.sha('tree' + JSON.stringify(list));
    this.obj.set(sha, { type: 'tree', entries: new Map(list) });
    return sha;
  }
  commit(tree, parents, message) {
    const sha = this.sha('commit' + JSON.stringify([tree, parents, message, ++this.n]));
    this.obj.set(sha, { type: 'commit', tree, parents, message });
    return sha;
  }
  entries() { return this.ref ? new Map(this.obj.get(this.obj.get(this.ref).tree).entries) : new Map(); }
  files() { return Object.fromEntries([...this.entries()].map(([p, s]) => [p, this.obj.get(s).text])); }
  /** 다른 기기/손으로 고친 커밋. changes: { 경로: 텍스트 | null(삭제) } */
  write(changes, message = '외부 수정') {
    const e = this.entries();
    for (const [p, t] of Object.entries(changes)) (t == null ? e.delete(p) : e.set(p, this.blob(t)));
    this.ref = this.commit(this.tree(e), this.ref ? [this.ref] : [], message);
  }
  async handle(method, path, body) {
    if (this.hook) await this.hook(method, path, body);
    this.log.push(`${method} ${path}`);
    const ok = (json, status = 200) => ({ status, json });
    const err = (status, message) => ({ status, json: { message } });
    let m;
    if (method === 'GET' && path === '') return ok({ full_name: 'o/r', private: true, permissions: { push: true } });
    if (method === 'GET' && /^\/git\/ref\/heads\//.test(path)) return this.ref ? ok({ object: { sha: this.ref } }) : err(409, 'Git Repository is empty.');
    if (method === 'GET' && (m = path.match(/^\/git\/commits\/(\w+)$/))) return ok({ sha: m[1], tree: { sha: this.obj.get(m[1]).tree } });
    if (method === 'GET' && (m = path.match(/^\/git\/trees\/(\w+)$/))) {
      const list = [];
      const dirs = new Set();
      for (const [p, s] of this.obj.get(m[1]).entries) {
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
        list.push({ path: p, mode: '100644', type: 'blob', sha: s });
      }
      for (const d of dirs) list.push({ path: d, mode: '040000', type: 'tree', sha: this.sha(d) });
      return ok({ sha: m[1], truncated: false, tree: list });
    }
    if (method === 'GET' && (m = path.match(/^\/git\/blobs\/(\w+)$/))) {
      return ok({ sha: m[1], encoding: 'base64', content: Buffer.from(this.obj.get(m[1]).text, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n') });
    }
    if (method === 'POST' && path === '/git/trees') {
      const e = body.base_tree ? new Map(this.obj.get(body.base_tree).entries) : new Map();
      for (const it of body.tree) (it.sha === null ? e.delete(it.path) : e.set(it.path, this.blob(it.content)));
      return ok({ sha: this.tree(e) }, 201);
    }
    if (method === 'POST' && path === '/git/commits') return ok({ sha: this.commit(body.tree, body.parents, body.message) }, 201);
    if (method === 'PATCH' && /^\/git\/refs\/heads\//.test(path)) {
      const c = this.obj.get(body.sha);
      if (!this.ref || c.parents[0] !== this.ref) return err(422, 'Update is not a fast forward');
      this.ref = body.sha;
      return ok({ object: { sha: body.sha } });
    }
    if (method === 'PUT' && (m = path.match(/^\/contents\/(.+)$/))) {
      const e = this.entries();
      if (e.has(m[1]) && !body.sha) return err(422, '"sha" wasn\'t supplied.');
      e.set(m[1], this.blob(Buffer.from(body.content, 'base64').toString('utf8')));
      this.ref = this.commit(this.tree(e), this.ref ? [this.ref] : [], body.message);
      return ok({ content: { path: m[1] } }, 201);
    }
    return err(404, `fake: ${method} ${path}`);
  }
}

let repo;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  assert.equal(u.origin, 'https://api.github.com');
  assert.equal(opts.headers.Authorization, 'Bearer tok');
  const m = u.pathname.match(/^\/repos\/o\/r(.*)$/);
  const path = decodeURIComponent(m[1]);
  const r = await repo.handle(opts.method || 'GET', path, opts.body ? JSON.parse(opts.body) : null);
  return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.json };
};

const CONN = { owner: 'o', repo: 'r', branch: 'main', prefix: '', token: 'tok' };
const quiet = (s) => { s.autoSync = Object.assign(() => {}, { cancel() {} }); s.notify = () => {}; return s; };
const device = () => quiet(new Store());
const tx = (id, date, amount, extra = {}) => ({ id, date, cat: '외식', amount, store: `가게${id}`, ...extra });
const ids = (txs) => txs.map((t) => t.id).sort();
const remoteData = () => parseFiles(repo.files());

beforeEach(() => { repo = new FakeRepo(); mem.clear(); });

test('빈 저장소에 첫 업로드 → 다른 기기에서 받기', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('a1', '2026-12-01 12:00', 9000), tx('a2', '2025-12-31 23:00', 5000)]; });
  await A.connect(CONN, 'merge');
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.deepEqual(Object.keys(repo.files()).sort(), ['config.json', 'tx/2025.json', 'tx/2026.json']);
  assert.deepEqual(ids(remoteData().txs), ['a1', 'a2']);
  assert.equal(A.dirty, false);

  const B = device();
  await B.connect(CONN, 'remote');
  assert.equal(B.status.state, 'synced', B.status.message);
  assert.deepEqual(ids(B.data.txs), ['a1', 'a2']);
  assert.deepEqual(B.data.config.categories, A.data.config.categories);
});

test('두 기기의 서로 다른 변경은 모두 살아남는다 (추가/수정/삭제)', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000), tx('t2', '2026-12-02 09:00', 2000), tx('t3', '2026-12-03 09:00', 3000)]; });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');

  await A.saveTx(tx('t4', '2026-12-04 09:00', 4000));
  await B.saveTx({ ...B.getTx('t2'), amount: 2500 });
  B.deleteTx('t3');
  await A.sync();
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  await A.sync();

  const R = remoteData();
  assert.deepEqual(ids(R.txs), ['t1', 't2', 't4']);
  assert.equal(R.txs.find((t) => t.id === 't2').amount, 2500);
  assert.deepEqual(ids(A.data.txs), ids(R.txs));
  assert.deepEqual(ids(B.data.txs), ids(R.txs));
});

test('저장 직전에 다른 기기가 먼저 커밋하면(422) 다시 병합해서 저장한다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');

  await A.saveTx(tx('mine', '2026-12-05 10:00', 5000));
  let raced = false;
  repo.hook = async (method, path) => {
    if (!raced && method === 'POST' && path === '/git/commits') {
      raced = true;
      const cur = JSON.parse(repo.files()['tx/2026.json']);
      repo.write({ 'tx/2026.json': JSON.stringify([...cur, tx('other', '2026-12-05 11:00', 7000)]) }, '다른 기기');
    }
  };
  await A.sync();
  assert.ok(raced);
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.ok(repo.log.filter((l) => l.startsWith('PATCH')).length >= 2, '첫 PATCH 는 거절되고 다시 시도해야 한다');
  assert.deepEqual(ids(remoteData().txs), ['mine', 'other', 't1']);
});

test('동기화 중에 생긴 변경은 결과 위에 다시 얹혀 다음 동기화로 올라간다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  await A.saveTx(tx('t2', '2026-12-02 09:00', 2000));
  repo.hook = async (method, path) => {
    if (method === 'POST' && path === '/git/trees') {
      repo.hook = null;
      await A.saveTx(tx('during', '2026-12-03 09:00', 3000));
    }
  };
  await A.sync();
  assert.deepEqual(ids(remoteData().txs), ['t1', 't2']);
  assert.ok(A.dirty);
  assert.deepEqual(ids(A.data.txs), ['during', 't1', 't2']);
  await A.sync();
  assert.equal(A.dirty, false);
  assert.deepEqual(ids(remoteData().txs), ['during', 't1', 't2']);
});

test('감춘 내역은 저장소에 평문으로 올라가지 않고, 잠긴 기기를 거쳐도 그대로 보존된다', async () => {
  const A = device();
  await A.setupVault('test-only-pass', { iterations: 1000 });
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.saveTx({ id: 'sec', date: '2026-12-02 22:00', hidden: true, cat: '온라인', amount: 9900, store: '비밀가게', item: '비밀품목' });
  await A.connect(CONN, 'merge');
  const text = JSON.stringify(repo.files());
  assert.ok(!text.includes('비밀가게') && !text.includes('비밀품목'), '평문이 저장소에 있으면 안 된다');
  const sealed = remoteData().txs.find((t) => t.id === 'sec');
  assert.ok(sealed.enc && sealed.hidden && sealed.amount === 9900 && !sealed.store);

  const B = device();
  await B.connect(CONN, 'remote');
  assert.equal(B.getTx('sec'), null, '잠긴 기기에서는 내용이 보이지 않는다');
  await B.saveTx({ ...B.getTx('t1'), amount: 1100 });
  await B.sync();
  assert.equal(remoteData().txs.find((t) => t.id === 'sec').enc, sealed.enc, '잠긴 기기가 감춘 내역을 바꾸면 안 된다');
  await B.unlock('test-only-pass');
  assert.equal(B.getTx('sec').store, '비밀가게');
});

test('저장소 JSON 이 깨지면 저장을 멈추고 이 기기의 변경을 보관한다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  repo.write({ 'tx/2026.json': '[{"id": "t1", "amount": 10' }, '손으로 고치다 실수');
  await A.saveTx(tx('t2', '2026-12-02 09:00', 2000));
  await A.sync();
  assert.equal(A.status.state, 'error');
  assert.match(A.status.message, /형식 오류/);
  assert.equal(repo.files()['tx/2026.json'], '[{"id": "t1", "amount": 10', '깨진 파일을 덮어쓰지 않는다');
  assert.ok(A.dirty && A.data.txs.some((t) => t.id === 't2'));

  repo.write({ 'tx/2026.json': JSON.stringify([tx('t1', '2026-12-01 09:00', 1000)]) }, '복구');
  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.deepEqual(ids(remoteData().txs), ['t1', 't2']);
});

test('서로 따로 만든 감춘 내역 암호(금고)는 합치지 않는다', async () => {
  const A = device();
  await A.setupVault('first-pass', { iterations: 1000 });
  await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.connect(CONN, 'merge');
  const before = JSON.stringify(repo.files());

  const C = device();
  await C.setupVault('second-pass', { iterations: 1000 });
  await C.saveTx({ id: 's2', date: '2026-12-03 22:00', hidden: true, amount: 200, store: 'y' });
  await assert.rejects(C.connect(CONN, 'merge'), /서로 다른 감춘 내역 암호/);
  assert.equal(JSON.stringify(repo.files()), before, '저장소는 그대로');
});
