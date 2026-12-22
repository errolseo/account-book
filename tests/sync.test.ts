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
const { createVault } = await import('../src/lib/vault.ts');

class FakeRepo {
  constructor() {
    this.obj = new Map(); this.ref = null; this.n = 0; this.log = []; this.hook = null;
    this.branch = 'main'; // 있는 브랜치 하나
    this.tokens = new Set(['tok']); // 유효한 토큰 (없으면 401)
    this.offline = false; // true 면 fetch 가 네트워크 오류
    this.fail = null; // (method, path, body) => 응답 { status, json, headers } | null — 오류를 끼워 넣는다
  }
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
    const injected = this.fail && (await this.fail(method, path, body));
    if (injected) return injected;
    const ok = (json, status = 200) => ({ status, json });
    const err = (status, message) => ({ status, json: { message } });
    let m;
    if (method === 'GET' && path === '') return ok({ full_name: 'o/r', private: true, permissions: { push: true } });
    if (method === 'GET' && (m = path.match(/^\/git\/ref\/heads\/(.+)$/))) {
      if (!this.ref) return err(409, 'Git Repository is empty.');
      return m[1] === this.branch ? ok({ object: { sha: this.ref } }) : err(404, 'Not Found');
    }
    if (method === 'GET' && path === '/branches') return ok(this.ref ? [{ name: this.branch }] : []);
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
      if (body.branch && body.branch !== this.branch) {
        if (this.ref) return err(404, `Branch ${body.branch} not found`);
        this.branch = body.branch; // 빈 저장소: 첫 커밋이 그 브랜치를 만든다
      }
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
  if (repo.offline) throw new TypeError('Failed to fetch');
  const respond = (r) => ({ status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.json, headers: { get: (k) => r.headers?.[k.toLowerCase()] ?? null } });
  if (!repo.tokens.has(String(opts.headers.Authorization).replace(/^Bearer /, ''))) return respond({ status: 401, json: { message: 'Bad credentials' } });
  const m = u.pathname.match(/^\/repos\/o\/r(.*)$/);
  const path = decodeURIComponent(m[1]);
  return respond(await repo.handle(opts.method || 'GET', path, opts.body ? JSON.parse(opts.body) : null));
};

const CONN = { owner: 'o', repo: 'r', branch: 'main', prefix: '', token: 'tok' };
/** 자동 동기화·알림·타이머를 끈 기기. s.timers 에 예약된 재시도 { ms, fn }, s.notes 에 알림 [메시지, 종류, 동작] */
const quiet = (s) => {
  s.autoSync = Object.assign(() => {}, { cancel() {}, pending: () => false });
  s.notes = [];
  s.notify = (...a) => { s.notes.push(a); };
  s.timers = [];
  s.setTimer = (fn, ms) => { s.timers.push({ ms, fn }); return s.timers.length; };
  s.clearTimer = () => {};
  s.delay = async () => {};
  return s;
};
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

/* ---------- 다른 도구가 쓴 설정 (data-sync#2) ---------- */

test('config.json 이 통째로 지워져도 분류·카드·감춘 내역 암호를 초기화하지 않는다', async () => {
  const A = device();
  A.updateConfig((c) => { c.categories = [{ name: '내 분류', subs: ['밥'] }]; c.cards = [{ id: 'c1', name: '내 카드' }]; });
  await A.setupVault('test-only-pass', { iterations: 1000 });
  await A.saveTx({ id: 'sec', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.saveTx(tx('t1', '2026-12-01 09:00', 1000));
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  repo.write({ 'config.json': null }, '다른 도구가 config.json 을 지움');

  await B.sync(); // 바꾼 것이 없는 기기: 이 기기의 설정을 그대로 쓴다
  assert.equal(B.status.state, 'synced', B.status.message);
  assert.deepEqual(B.config.categories.map((c) => c.name), ['내 분류']);
  assert.deepEqual(B.config.cards.map((c) => c.id), ['c1']);
  assert.ok(B.vault, '감춘 내역 암호 유지');
  assert.ok(B.problems.some((p) => p.level === 'warn' && p.file === 'config.json'));
  await B.unlock('test-only-pass');
  assert.equal(B.getTx('sec').store, 'x');

  await A.saveTx(tx('t2', '2026-12-03 09:00', 2000)); // 바꾼 것이 있는 기기: 기준본의 설정으로 config.json 을 다시 쓴다
  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);
  const R = remoteData();
  assert.ok(R.hasConfig);
  assert.deepEqual(R.config.categories.map((c) => c.name), ['내 분류']);
  assert.deepEqual(R.config.cards.map((c) => c.id), ['c1']);
  assert.equal(R.config.vault.salt, A.vault.salt);
  assert.ok(!A.problems.some((p) => p.file === 'config.json'), '다시 썼으면 경고도 사라진다');
});

test('config.json 에 일부 항목만 있으면 빠진 분류·계좌·금고는 이전 값을 그대로 쓰고, 다음 저장 때 채워 쓴다', async () => {
  const A = device();
  A.updateConfig((c) => { c.categories = [{ name: '내 분류', subs: ['밥'] }]; c.accounts = [{ id: 'bank', name: '내 통장', kind: 'bank' }]; });
  await A.setupVault('test-only-pass', { iterations: 1000 });
  await A.saveTx({ id: 'sec', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.connect(CONN, 'merge');
  repo.write({ 'config.json': JSON.stringify({ version: 1, cards: [{ id: 'c9', name: '도구가 쓴 카드' }] }) }, '다른 도구가 일부만 씀');

  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.deepEqual(A.config.categories.map((c) => c.name), ['내 분류']);
  assert.deepEqual(A.config.accounts.map((a) => a.id), ['bank']);
  assert.deepEqual(A.config.cards.map((c) => c.id), ['c9'], '있는 항목은 원격 값');
  assert.ok(A.vault && A.unlocked, '금고가 그대로라 잠기지도 않는다');
  assert.ok(A.problems.some((p) => p.level === 'warn' && p.file === 'config.json' && /categories/.test(p.message)));
  assert.ok(A.problems.some((p) => p.level === 'warn' && /vault/.test(p.message)));

  await A.saveTx(tx('t1', '2026-12-01 09:00', 1000));
  await A.sync();
  const R = remoteData();
  assert.deepEqual(R.config.categories.map((c) => c.name), ['내 분류']);
  assert.deepEqual(R.config.accounts.map((a) => a.id), ['bank']);
  assert.deepEqual(R.config.cards.map((c) => c.id), ['c9']);
  assert.equal(R.config.vault.salt, A.vault.salt);
  assert.ok(!A.problems.some((p) => p.file === 'config.json'));
});

/* ---------- 평문 감춘 내역, 밖에서 고친 감춘 내역 (data-sync#5, tooling#12) ---------- */

test('다른 도구가 평문으로 쓴 감춘 내역: 잠긴 기기는 막히지 않고 캐시에 남기지 않으며, 잠금을 해제한 기기가 암호화해 올린다', async () => {
  const A = device();
  await A.setupVault('test-only-pass', { iterations: 1000 });
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote'); // 잠긴 기기
  const cur = JSON.parse(repo.files()['tx/2026.json']);
  repo.write({ 'tx/2026.json': JSON.stringify([...cur, { id: 'p1', date: '2026-12-05 10:00', hidden: true, amount: 3000, store: '평문가게' }, tx('n1', '2026-12-05 11:00', 4000)]) }, '다른 도구');

  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  assert.ok(B.getTx('n1'), '같은 커밋의 보통 내역은 받는다');
  assert.equal(B.getTx('p1'), null);
  assert.ok(!mem.get('ab:cache').includes('평문가게'), '캐시에 평문을 남기지 않는다');
  assert.ok(B.problems.some((p) => p.level === 'warn' && /암호화 대기/.test(p.message)));

  await B.saveTx({ ...B.getTx('t1'), amount: 1100 }); // 잠긴 기기가 다른 것을 올려도 평문 문서는 그대로
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  assert.equal(remoteData().txs.find((t) => t.id === 'p1').store, '평문가게');

  const B2 = device(); // 캐시에서 다시 연 기기: 캐시에 없던 평문 감춘 내역을 저장소에서 되살린다
  B2.init();
  await B2.syncing;
  assert.equal(B2.status.state, 'synced', B2.status.message);
  assert.ok(B2.data.txs.some((t) => t.id === 'p1'));

  await A.sync(); // 잠금을 해제한 기기 (바꾼 것은 없음)
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.ok(!JSON.stringify(repo.files()).includes('평문가게'), 'HEAD 에서 평문이 사라진다');
  const sealed = remoteData().txs.find((t) => t.id === 'p1');
  assert.ok(sealed.enc && sealed.hidden && sealed.amount === 3000);
  assert.equal(A.getTx('p1').store, '평문가게');
  assert.equal(remoteData().txs.find((t) => t.id === 't1').amount, 1100);
});

test('감춘 내역의 평문 부분(금액)을 밖에서 고치면 잠금 해제한 화면·장부에도 그 값이 보이고, 다시 저장해도 유지된다', async () => {
  const A = device();
  await A.setupVault('test-only-pass', { iterations: 1000 });
  await A.saveTx({ id: 'sec', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.connect(CONN, 'merge');
  const cur = JSON.parse(repo.files()['tx/2026.json']);
  repo.write({ 'tx/2026.json': JSON.stringify(cur.map((t) => (t.id === 'sec' ? { ...t, amount: 150 } : t))) }, '손으로 금액 수정');

  await A.sync();
  assert.equal(A.getTx('sec').amount, 150);
  assert.equal(A.getTx('sec').store, 'x');
  assert.equal(A.viewTxs().find((t) => t.id === 'sec').amount, 150);
  assert.equal(A.ledgerTxs().find((t) => t.id === 'sec').amount, 150);

  await A.saveTx({ ...A.getTx('sec'), memo: '메모' });
  await A.sync();
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('test-only-pass');
  assert.equal(B.getTx('sec').amount, 150);
  assert.equal(B.getTx('sec').memo, '메모');
});

/* ---------- 다른 기기에서 암호 변경 (data-sync#6) ---------- */

test('다른 기기에서 암호를 바꾸면 이 기기는 잠그고, 낡은 키로는 봉인하지 않는다', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('old-pass');
  assert.equal(B.getTx('s1').store, 'x');

  const next = await createVault('new-pass', { iterations: 1000 });
  await A.resealAll(next.vault, next.key); // = changePassword (테스트용으로 반복 횟수만 낮춤)
  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);

  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  assert.equal(B.unlocked, false, '낡은 키는 버린다');
  assert.ok(B.notes.some(([m, kind]) => kind === 'warn' && /암호가 바뀌어 잠갔어요/.test(m)));
  await assert.rejects(B.saveTx({ id: 's2', date: '2026-12-03 22:00', hidden: true, amount: 200, store: 'y' }), /잠금을 해제하세요/);
  await assert.rejects(B.unlock('old-pass'), /올바르지 않습니다/);
  await B.unlock('new-pass');
  assert.equal(B.getTx('s1').store, 'x');
  await B.saveTx({ id: 's2', date: '2026-12-03 22:00', hidden: true, amount: 200, store: 'y' });
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);

  const C = device();
  await C.connect(CONN, 'remote');
  await C.unlock('new-pass');
  assert.equal(C.getTx('s1').store, 'x');
  assert.equal(C.getTx('s2').store, 'y');
  assert.ok(!C.notes.some(([, kind]) => kind === 'error'), JSON.stringify(C.notes));
});

test('암호가 바뀐 것을 받기 전에 예전 암호로 저장한 감춘 내역은 올리지 않고, 새 암호로 잠금을 해제하면 다시 봉인해 올린다', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('old-pass');

  const next = await createVault('new-pass', { iterations: 1000 });
  await A.resealAll(next.vault, next.key);
  await A.sync();
  const before = JSON.stringify(repo.files());

  await B.saveTx({ id: 's2', date: '2026-12-03 22:00', hidden: true, amount: 200, store: 'y' }); // 아직 예전 키
  await B.sync();
  assert.equal(B.status.state, 'error');
  assert.match(B.status.message, /새 암호로 해제하세요/);
  assert.deepEqual(B.hold?.ids, ['s2']);
  assert.equal(B.unlocked, false);
  assert.equal(JSON.stringify(repo.files()), before, '예전 암호로 봉인한 것은 올리지 않는다');

  await B.unlock('new-pass');
  assert.equal(B.hold, null);
  assert.equal(B.getTx('s2').store, 'y');
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);

  const C = device();
  await C.connect(CONN, 'remote');
  await C.unlock('new-pass');
  assert.equal(C.getTx('s1').store, 'x');
  assert.equal(C.getTx('s2').store, 'y');
  assert.ok(!C.notes.some(([, kind]) => kind === 'error'), JSON.stringify(C.notes));
});

test('다른 기기에서 감춘 내역 암호를 초기화하면 이 기기도 그 금고를 버리고 잠근다 (되살려 올리지 않는다)', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.saveTx(tx('t1', '2026-12-01 09:00', 1000));
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('old-pass');

  A.lock();
  A.resetVault(); // 암호를 잊어 초기화 (감춘 내역도 지운다)
  await A.sync();
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  assert.equal(B.vault, null);
  assert.equal(B.unlocked, false);
  assert.ok(B.notes.some(([m]) => /초기화해 잠갔어요/.test(m)));
  assert.ok(!B.problems.some((p) => /vault/.test(p.message)));
  await B.saveTx(tx('t2', '2026-12-02 09:00', 2000));
  await B.sync();
  assert.equal(remoteData().config.vault, undefined, '예전 금고를 되살려 올리지 않는다');
  assert.deepEqual(ids(remoteData().txs), ['t1', 't2']);
});

/* ---------- 데모 전환 (data-sync#10) ---------- */

test('저장 충돌 뒤 다시 하기 전에 데모로 바꿔도 데모 데이터는 저장소에 올라가지 않고, 다시 열면 남은 변경을 올린다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  await A.saveTx(tx('mine', '2026-12-05 10:00', 5000));
  repo.hook = async (method) => {
    if (method !== 'PATCH') return;
    repo.hook = null;
    const cur = JSON.parse(repo.files()['tx/2026.json']);
    repo.write({ 'tx/2026.json': JSON.stringify([...cur, tx('agent', '2026-12-05 11:00', 7000)]) }, '에이전트');
    A.enterDemo({ config: A.config, txs: [tx('demo1', '2026-12-06 09:00', 1)] });
  };
  await A.sync();
  assert.equal(A.status.state, 'demo');
  assert.deepEqual(ids(remoteData().txs), ['agent', 't1']);

  const A2 = device();
  A2.init();
  await A2.syncing;
  assert.equal(A2.status.state, 'synced', A2.status.message);
  assert.deepEqual(ids(remoteData().txs), ['agent', 'mine', 't1']);
});

test('새 토큰을 확인하는 사이 데모로 바꾸면 토큰 바꾸기를 멈추고 아무것도 올리지 않는다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  await A.saveTx(tx('t2', '2026-12-02 09:00', 2000));
  repo.tokens.add('tok2');
  repo.hook = async (method, path) => {
    if (method !== 'GET' || path !== '') return;
    repo.hook = null;
    A.enterDemo({ config: A.config, txs: [tx('demo1', '2026-12-06 09:00', 1)] });
  };
  const before = JSON.stringify(repo.files());
  await assert.rejects(A.setToken('tok2'), /멈췄습니다/);
  assert.equal(A.mode, 'demo');
  assert.equal(JSON.stringify(repo.files()), before);
  assert.equal(JSON.parse(mem.get('ab:conn')).token, 'tok');
});

/* ---------- 오류 분류와 재시도 (data-sync#12, shell-settings#3) ---------- */

test('트리 만들기의 422 는 충돌이 아니다: 다시 병합하거나 재시도하지 않고 오류로 멈춘다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  await A.saveTx(tx('t2', '2026-12-02 09:00', 2000));
  repo.fail = (method, path) => (method === 'POST' && path === '/git/trees' ? { status: 422, json: { message: 'Invalid tree info' } } : null);
  repo.log = [];
  await A.sync();
  assert.equal(A.status.state, 'error');
  assert.match(A.status.message, /요청을 거부했습니다: Invalid tree info/);
  assert.equal(repo.log.filter((l) => l === 'POST /git/trees').length, 1);
  assert.ok(!repo.log.some((l) => l.startsWith('PATCH')));
  assert.equal(A.timers.length, 0);
  assert.ok(A.dirty, '이 기기의 변경은 보관');
  assert.ok(A.problems.some((p) => p.level === 'error' && /거부/.test(p.message)));
});

test('저장 충돌이 거듭되면 조금씩 기다리며 다시 병합하고, 그래도 안 되면 나중에 자동으로 다시 한다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  await A.saveTx(tx('mine', '2026-12-05 10:00', 5000));
  let n = 0;
  repo.hook = async (method) => {
    if (method === 'PATCH') repo.write({ 'tx/2025.json': JSON.stringify([tx(`o${++n}`, '2025-01-01 09:00', n)]) }, '에이전트');
  };
  const waits = [];
  A.delay = async (ms) => { waits.push(ms); };
  await A.sync();
  assert.equal(n, 4, '네 번 시도');
  assert.equal(waits.length, 2, '세 번째 시도부터 기다린다');
  assert.equal(A.status.state, 'error');
  assert.match(A.status.message, /저장 충돌이 반복되었습니다 · 잠시 후 자동으로 다시 시도합니다/);
  assert.equal(A.timers.at(-1).ms, 5000);

  repo.hook = null;
  A.timers.at(-1).fn();
  await A.syncing;
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.deepEqual(ids(remoteData().txs), ['mine', 'o4', 't1']);
});

test('토큰이 만료되면(401) 다시 시도하지 않고 토큰을 바꾸라고 알리며, 토큰만 바꾸면 병합 기준을 그대로 쓴다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000), tx('t2', '2026-12-02 09:00', 2000)]; });
  await A.connect(CONN, 'merge');
  repo.write({ 'tx/2026.json': JSON.stringify([tx('t1', '2026-12-01 09:00', 1500)]) }, '다른 기기: t1 수정, t2 삭제');
  repo.tokens = new Set(['tok2']); // 'tok' 만료
  await A.saveTx(tx('t3', '2026-12-03 09:00', 3000));
  await A.sync();
  assert.equal(A.status.state, 'error');
  assert.equal(A.needsToken, true);
  assert.ok(A.problems.some((p) => p.level === 'error' && /설정 › 데이터 저장소에서 새 토큰/.test(p.message)));
  assert.equal(A.timers.length, 0);
  repo.log = [];
  A.wake(0);
  assert.equal(repo.log.length, 0, '토큰을 바꾸기 전에는 당기지 않는다');

  await assert.rejects(A.setToken('bad'), /토큰/);
  assert.equal(A.conn.token, 'tok');
  await A.setToken('tok2');
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.equal(A.needsToken, false);
  assert.equal(JSON.parse(mem.get('ab:conn')).token, 'tok2');
  assert.ok(!A.problems.some((p) => p.level === 'error'));
  const R = remoteData();
  assert.deepEqual(ids(R.txs), ['t1', 't3'], '원격에서 지운 t2 는 되살아나지 않는다');
  assert.equal(R.txs.find((t) => t.id === 't1').amount, 1500, '원격 수정이 이긴다');
});

test('네트워크 오류: 바꾼 것이 남아 있으면 5초·15초·1분·5분 간격으로 계속 다시 시도하고, 성공하면 간격을 처음부터', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  repo.offline = true;
  await A.sync();
  assert.equal(A.status.state, 'offline');
  assert.equal(A.timers.length, 0, '바꾼 것이 없으면 예약하지 않는다 (탭이 다시 보일 때 당긴다)');

  await A.saveTx(tx('t2', '2026-12-02 09:00', 2000));
  await A.sync();
  assert.match(A.status.message, /자동으로 다시 시도합니다/);
  const waits = [A.timers.at(-1).ms];
  for (let i = 0; i < 4; i++) {
    A.timers.at(-1).fn();
    await A.syncing;
    waits.push(A.timers.at(-1).ms);
  }
  assert.deepEqual(waits, [5000, 15000, 60000, 300000, 300000]);

  repo.offline = false;
  A.timers.at(-1).fn();
  await A.syncing;
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.deepEqual(ids(remoteData().txs), ['t1', 't2']);

  repo.offline = true;
  await A.saveTx(tx('t3', '2026-12-03 09:00', 3000));
  await A.sync();
  assert.equal(A.timers.at(-1).ms, 5000);
});

test('서버 오류(5xx)·사용량 한도는 다시 시도하고(토큰 문제 아님), 한도는 GitHub 가 알려 준 시간만큼 기다린다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  await A.saveTx(tx('t2', '2026-12-02 09:00', 2000));
  repo.fail = (method) => (method === 'GET' ? { status: 502, json: { message: 'Bad Gateway' } } : null);
  await A.sync();
  assert.equal(A.status.state, 'error');
  assert.match(A.status.message, /서버 오류 502/);
  assert.equal(A.timers.at(-1).ms, 5000);

  repo.fail = (method) => (method === 'GET' ? { status: 403, json: { message: 'API rate limit exceeded' }, headers: { 'retry-after': '120' } } : null);
  A.timers.at(-1).fn();
  await A.syncing;
  assert.equal(A.needsToken, false);
  assert.match(A.status.message, /사용량 한도/);
  assert.equal(A.timers.at(-1).ms, 121_000);

  repo.fail = null;
  A.timers.at(-1).fn();
  await A.syncing;
  assert.equal(A.status.state, 'synced', A.status.message);
});

test('없는 브랜치에 연결하면 기본 브랜치에 쓰지 않고 오류로 멈춘다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  const before = JSON.stringify(repo.files());
  const B = device();
  B.mutate((d) => { d.txs = [tx('b1', '2026-12-01 10:00', 1)]; });
  repo.log = [];
  await assert.rejects(B.connect({ ...CONN, branch: 'mian' }, 'merge'), /브랜치 'mian'/);
  assert.equal(JSON.stringify(repo.files()), before);
  assert.ok(!repo.log.some((l) => /^(PUT|POST|PATCH)/.test(l)), repo.log.join('\n'));
});

test('빈 저장소의 첫 커밋은 연결한 브랜치에 만든다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect({ ...CONN, branch: 'data' }, 'merge');
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.equal(repo.branch, 'data');
  assert.deepEqual(ids(remoteData().txs), ['t1']);
});

test('빈 저장소에 다른 곳이 먼저 첫 커밋을 만들면 다시 받아 합친다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('a1', '2026-12-01 09:00', 1000)]; });
  repo.hook = async (method) => {
    if (method !== 'PUT') return;
    repo.hook = null;
    repo.write({ 'config.json': JSON.stringify(A.config), 'tx/2026.json': JSON.stringify([tx('b1', '2026-12-01 10:00', 2000)]) }, '다른 기기의 첫 커밋');
  };
  await A.connect(CONN, 'merge');
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.deepEqual(ids(remoteData().txs), ['a1', 'b1']);
});

/* ---------- 다시 연결, 연결 해제 (shell-settings#1, #6) ---------- */

test('연결을 해제했다가 같은 저장소에 다시 연결해도 원격의 수정·삭제를 되돌리지 않고, 그동안의 변경은 올린다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('a1', '2026-12-01 09:00', 9000), tx('a2', '2026-12-02 09:00', 2000)]; });
  await A.connect(CONN, 'merge');
  repo.write({ 'tx/2026.json': JSON.stringify([tx('a1', '2026-12-01 09:00', 1234), tx('a3', '2026-12-03 09:00', 3000)]) }, '다른 기기');
  A.disconnect();
  assert.equal(A.mode, 'local');
  assert.ok(A.knowsRepo(CONN), '병합 기준을 기억한다');
  await A.saveTx(tx('a4', '2026-12-04 09:00', 4000));

  await A.connect({ ...CONN }, 'merge');
  assert.equal(A.status.state, 'synced', A.status.message);
  const R = remoteData();
  assert.deepEqual(ids(R.txs), ['a1', 'a3', 'a4']);
  assert.equal(R.txs.find((t) => t.id === 'a1').amount, 1234);
  assert.deepEqual(ids(A.data.txs), ['a1', 'a3', 'a4']);
});

test('연결 해제: 기본은 데이터와 병합 기준을 남기고, wipe 면 이 브라우저의 가계부 데이터(캐시·연결·화면 설정)를 지운다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  mem.set('ab:ui', '{"tab":"tx"}');

  A.disconnect();
  assert.ok(!mem.has('ab:conn') && mem.has('ab:cache') && mem.has('ab:ui'));
  const L = device();
  L.init();
  assert.equal(L.mode, 'local');
  assert.deepEqual(ids(L.data.txs), ['t1']);
  assert.ok(L.knowsRepo(CONN));

  A.disconnect({ wipe: true });
  assert.ok(!mem.has('ab:cache') && !mem.has('ab:conn') && !mem.has('ab:ui'));
  assert.deepEqual(A.data.txs, []);
  assert.equal(A.knowsRepo(CONN), false);
  const W = device();
  W.init();
  assert.equal(W.firstRun, true);
  assert.deepEqual(W.data.txs, []);
});

/* ---------- 가벼운 동기화, 캐시 (shell-settings#2, data-sync#11) ---------- */

test('원격도 이 기기도 그대로면 동기화는 요청 한 번으로 끝나고, 화면 데이터 버전은 데이터가 바뀔 때만 오른다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  const v0 = A.getDataVersion();
  repo.log = [];
  await A.sync();
  assert.deepEqual(repo.log, ['GET /git/ref/heads/main']);
  assert.equal(A.getDataVersion(), v0);
  assert.equal(A.status.state, 'synced');

  await A.saveTx(tx('t2', '2026-12-02 09:00', 2000));
  const v1 = A.getDataVersion();
  assert.ok(v1 > v0);
  await A.sync();
  assert.equal(A.getDataVersion(), v1, '올리기만 했으면 화면 데이터는 그대로');

  const cur = JSON.parse(repo.files()['tx/2026.json']);
  repo.write({ 'tx/2026.json': JSON.stringify([...cur, tx('o1', '2026-12-03 09:00', 3000)]) }, '다른 기기');
  await A.sync();
  assert.ok(A.getDataVersion() > v1);
});

test('캐시에는 원격 파일 내용 없이 sha 만 두고, 다시 연 기기는 sha 가 같은 파일을 한 번만 받아 병합한다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000), tx('t2', '2025-12-02 09:00', 2000)]; });
  await A.connect(CONN, 'merge');
  await A.saveTx(tx('t3', '2026-12-03 09:00', 3000));
  const cache = JSON.parse(mem.get('ab:cache'));
  assert.equal(cache.v, 2);
  assert.ok(Object.values(cache.remote.files).every((f) => Object.keys(f).join() === 'sha'));

  repo.write({ 'tx/2026.json': JSON.stringify([tx('t1', '2026-12-01 09:00', 1500)]) }, '다른 기기');
  repo.log = [];
  const A2 = device();
  A2.init();
  await A2.syncing;
  assert.equal(A2.status.state, 'synced', A2.status.message);
  assert.equal(repo.log.filter((l) => l.startsWith('GET /git/blobs/')).length, 4, '원격 3개 + 바뀐 파일의 기준본 1개');
  const R = remoteData();
  assert.deepEqual(ids(R.txs), ['t1', 't2', 't3']);
  assert.equal(R.txs.find((t) => t.id === 't1').amount, 1500);
});

test('같은 브라우저의 다른 탭이 저장하면 그 내용을 받아 덮어쓰지 않는다 (로컬 모드)', () => {
  const T1 = device();
  T1.init();
  const T2 = device();
  T2.init();
  T1.mutate((d) => { d.txs = [tx('a', '2026-12-01 09:00', 1)]; });
  T2.onStorage('ab:cache', mem.get('ab:cache'));
  T2.mutate((d) => { d.txs = [...d.txs, tx('b', '2026-12-02 09:00', 2)]; });
  T1.onStorage('ab:cache', mem.get('ab:cache'));
  assert.deepEqual(ids(T1.data.txs), ['a', 'b']);
  const T3 = device();
  T3.init();
  assert.deepEqual(ids(T3.data.txs), ['a', 'b']);
});

test('다른 탭이 다른 저장소(폴더)로 연결을 바꾸면 이 탭은 예전 기준으로 동기화하지 않고 그 탭의 캐시를 받는다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  const B = device();
  B.init();
  await B.syncing;
  await B.saveTx(tx('b1', '2026-12-02 09:00', 1));
  A.onStorage('ab:cache', mem.get('ab:cache'));
  assert.deepEqual(ids(A.data.txs), ['b1', 't1'], 'A 도 B 의 변경을 받는다');

  const P2 = { ...CONN, prefix: 'p2' };
  await A.connect(P2, 'remote');
  repo.log = [];
  B.onStorage('ab:conn', mem.get('ab:conn'));
  assert.equal(repo.log.length, 0, '예전 기준으로 동기화하지 않는다');
  B.onStorage('ab:cache', mem.get('ab:cache'));
  assert.deepEqual(B.data.txs, []);
  assert.ok(B.knowsRepo(P2));
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  assert.deepEqual(parseFiles(repo.files(), 'p2/').txs, []);
  assert.deepEqual(ids(remoteData().txs), ['t1'], '예전 폴더는 그대로');
});

/* ---------- 받은 내역 알림, 문제 목록, 깨어날 때 당기기 (visual-ux#4, shell-settings#3) ---------- */

test('다른 곳에서 새 내역이 들어오면 몇 건인지 알리고, 이 기기가 올린 것은 세지 않는다', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  await A.saveTx(tx('mine', '2026-12-02 09:00', 2000));
  await A.sync();
  assert.deepEqual(A.notes, [], '내가 올린 것은 알리지 않는다');
  assert.equal(A.lastPull, null);

  const cur = JSON.parse(repo.files()['tx/2026.json']);
  repo.write({ 'tx/2026.json': JSON.stringify([...cur,
    tx('i1', '2026-12-10 09:00', 100), tx('i2', '2026-12-11 09:00', 200), tx('i3', '2026-12-12 09:00', 300)]) }, '다른 기기');
  await A.sync();
  assert.deepEqual(A.notes, [['새 내역 3건을 받았어요', 'info', { label: '보기', hash: '#/tx' }]]);
  const { at, ...counts } = A.lastPull;
  assert.match(at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.deepEqual(counts, { added: 3, changed: 0 });

  A.notes.length = 0; // 수정만 들어오면 알림 없이 lastPull 만
  const cur2 = JSON.parse(repo.files()['tx/2026.json']);
  repo.write({ 'tx/2026.json': JSON.stringify(cur2.map((t) => (t.id === 't1' ? { ...t, amount: 1100 } : t))) }, '다른 기기');
  await A.sync();
  assert.deepEqual(A.notes, []);
  assert.equal(A.lastPull.changed, 1);
  assert.equal(A.lastPull.added, 0);

  await A.saveTx(tx('mine2', '2026-12-13 09:00', 1)); // 이 기기에도 바꾼 것이 있을 때(병합): 원격에서 온 것만 센다
  const cur3 = JSON.parse(repo.files()['tx/2026.json']);
  repo.write({ 'tx/2026.json': JSON.stringify([...cur3, tx('i4', '2026-12-14 09:00', 400)]) }, '다른 기기');
  await A.sync();
  assert.deepEqual(A.notes, [['새 내역 1건을 받았어요', 'info', { label: '보기', hash: '#/tx' }]]);
  assert.deepEqual(ids(remoteData().txs), ['i1', 'i2', 'i3', 'i4', 'mine', 'mine2', 't1']);
});

test('문제 목록: 깨진 파일은 오류(파일 경로와 함께), 겹친 id 는 경고', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  repo.write({ 'tx/2026.json': '[{"id": "t1", "amount": 10' }, '손으로 고치다 실수');
  await A.sync();
  assert.deepEqual(A.problems.map((p) => [p.level, p.file]), [['error', 'tx/2026.json']]);

  repo.write({ 'tx/2026.json': JSON.stringify([tx('t1', '2026-12-01 09:00', 1000)]), 'tx/2025.json': JSON.stringify([tx('t1', '2025-12-01 09:00', 5)]) }, '복구, 겹친 id');
  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.deepEqual(A.problems.map((p) => [p.level, p.file]), [['warn', 'tx/2026.json']]);
  assert.match(A.problems[0].message, /t1/);
});

test('init 은 탭이 다시 보일 때·포커스를 받을 때·보이는 동안 주기적으로 당겨 오도록 등록한다 (자주 당기지는 않는다)', async () => {
  const A = device();
  A.mutate((d) => { d.txs = [tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  const on = {};
  let tick = null;
  const saved = { window: globalThis.window, document: globalThis.document, setInterval: globalThis.setInterval };
  globalThis.document = { visibilityState: 'visible', addEventListener: (t, f) => { on[t] = f; } };
  globalThis.window = { addEventListener: (t, f) => { on[t] = f; } };
  globalThis.setInterval = (fn, ms) => { tick = { fn, ms }; return 0; };
  try {
    const B = device();
    B.init();
    await B.syncing;
    assert.deepEqual(Object.keys(on).sort(), ['focus', 'storage', 'visibilitychange']);
    repo.log = [];
    on.visibilitychange();
    on.focus();
    tick.fn();
    assert.equal(B.syncing, null, '방금 동기화했으면 당기지 않는다');
    B.lastTryAt = Date.now() - 61_000;
    tick.fn();
    assert.equal(B.syncing, null, '보이는 동안은 10분마다');
    on.visibilitychange();
    await B.syncing;
    assert.deepEqual(repo.log, ['GET /git/ref/heads/main']);
    B.lastTryAt = Date.now() - 11 * 60_000;
    tick.fn();
    await B.syncing;
    assert.equal(repo.log.length, 2);
  } finally {
    Object.assign(globalThis, saved);
  }
});

/* ---------- 감춘 내역: 커밋 메시지, 다른 기기의 감춤, 암호 변경, 금액까지 암호화 (wave 4: core-3, 4, 5, 8) ---------- */

/** 저장소의 모든 커밋 메시지 (최신순) */
const messages = () => {
  const out = [];
  for (let c = repo.ref; c; c = repo.obj.get(c).parents[0]) out.push(repo.obj.get(c).message);
  return out;
};

test('core-3: 로컬 모드에서 저장했다가 감춘 내역을 연결해 올려도 커밋 메시지에 그 평문 설명이 없다', async () => {
  const A = device();
  await A.setupVault('test-only-pass', { iterations: 1000 });
  const t = await A.saveTx({ date: '2026-12-21 10:00', amount: 80000, store: '민감한병원', item: '상담' });
  await A.saveTx({ ...A.getTx(t.id), hidden: true }, t.id);
  await A.connect(CONN, 'merge');
  assert.equal(A.status.state, 'synced', A.status.message);
  const all = messages();
  assert.ok(all.length > 0 && all.every((m) => !m.includes('민감한병원') && !m.includes('80,000')), all.join('\n---\n'));
  assert.ok(!JSON.stringify(repo.files()).includes('민감한병원'));
});

test('core-4: 다른 기기에서 감춘 내역을 (받기 전에) 평문으로 고쳐도 다시 드러나지 않는다 — 잠긴 기기는 고친 것을 버리고 알린다', async () => {
  const A = device();
  await A.setupVault('test-only-pass', { iterations: 1000 });
  A.mutate((d) => { d.txs = [tx('x1', '2026-12-10 12:00', 30000, { store: '비밀상담소', item: '상담', memo: 'm' }), tx('t1', '2026-12-01 09:00', 1000)]; });
  await A.connect(CONN, 'merge');
  const B = device(); // 잠긴 기기
  await B.connect(CONN, 'remote');
  await A.saveTx({ ...A.getTx('x1'), hidden: true }, 'x1');
  await A.sync();
  assert.ok(!repo.files()['tx/2026.json'].includes('비밀상담소'));

  await B.saveTx({ ...B.getTx('x1'), memo: 'B memo' }, 'x1'); // 아직 감춘 것을 받지 못함
  await B.saveTx({ ...B.getTx('t1'), amount: 1100 }); // 함께 올릴 다른 변경
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  const text = repo.files()['tx/2026.json'];
  assert.ok(!text.includes('비밀상담소') && !text.includes('B memo'), text);
  const x1 = remoteData().txs.find((t) => t.id === 'x1');
  assert.ok(x1.hidden && x1.enc);
  assert.equal(remoteData().txs.find((t) => t.id === 't1').amount, 1100, '다른 변경은 올라간다');
  assert.ok(messages().every((m) => !m.includes('비밀상담소')), messages()[0]);
  assert.ok(B.notes.some(([m, kind]) => kind === 'warn' && /감춘 내역 1건/.test(m) && /저장하지 못했어요/.test(m)), JSON.stringify(B.notes));
  assert.ok(!B.notes.some(([m]) => /이 기기의 내용으로 저장했습니다/.test(m)), JSON.stringify(B.notes));
  assert.equal(B.getTx('x1'), null, '이 기기도 감춘 내역으로 바뀐다');
});

test('core-4: 잠금을 푼 기기가 다른 기기에서 감춘 내역을 평문으로 고쳤으면, 고친 내용을 감춘 내역에 얹어 다시 봉인한다', async () => {
  const A = device();
  await A.setupVault('test-only-pass', { iterations: 1000 });
  A.mutate((d) => { d.txs = [tx('x1', '2026-12-10 12:00', 30000, { store: '비밀상담소', item: '상담', memo: 'm' })]; });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('test-only-pass');
  await A.saveTx({ ...A.getTx('x1'), hidden: true, cat: '병원' }, 'x1');
  await A.sync();

  await B.saveTx({ ...B.getTx('x1'), memo: 'B memo' }, 'x1');
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  const text = repo.files()['tx/2026.json'];
  assert.ok(!text.includes('비밀상담소') && !text.includes('B memo'), text);
  assert.ok(messages().every((m) => !m.includes('비밀상담소')), messages()[0]);
  assert.deepEqual([B.getTx('x1').hidden, B.getTx('x1').memo, B.getTx('x1').cat], [true, 'B memo', '병원']);
  assert.ok(!B.notes.some(([, kind]) => kind !== 'info'), JSON.stringify(B.notes));

  await A.sync();
  assert.deepEqual([A.getTx('x1').memo, A.getTx('x1').cat, A.getTx('x1').store], ['B memo', '병원', '비밀상담소']);
});

test('core-5: 암호 변경은 먼저 동기화한다 — 다른 기기가 올린 감춘 내역도 새 암호로 봉인되고, 받을 수 없으면 바꾸지 않는다', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('old-pass');
  const h2 = await B.saveTx({ date: '2026-12-15 20:00', amount: 77000, store: '비밀B', hidden: true });
  await B.sync();

  repo.offline = true;
  const salt = A.vault.salt;
  await assert.rejects(A.changePassword('new-pass'), /^Error: 먼저 동기화해야 암호를 바꿀 수 있어요/);
  assert.equal(A.vault.salt, salt, '바꾸지 않았다');
  repo.offline = false;

  await A.changePassword('new-pass');
  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);
  A.lock();
  await A.unlock('new-pass');
  assert.equal(A.getTx(h2.id)?.store, '비밀B');
  assert.ok(!A.notes.some(([m]) => /복호화하지 못했/.test(m)), JSON.stringify(A.notes));

  const C = device();
  await C.connect(CONN, 'remote');
  await C.unlock('new-pass');
  assert.deepEqual([C.getTx('s1')?.store, C.getTx(h2.id)?.store], ['x', '비밀B']);
  assert.ok(!C.notes.some(([, kind]) => kind === 'error'), JSON.stringify(C.notes));
});

test('core-5: 암호를 바꾸는 사이(먼저 동기화한 뒤 새 금고를 올리기 전) 다른 기기가 예전 암호로 올린 감춘 내역도 새 암호로 다시 봉인해 함께 올린다', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('old-pass');

  let h3;
  repo.hook = async (method) => {
    if (method !== 'POST') return; // A 가 새 금고를 올리기 직전 (먼저 한 동기화는 올릴 것이 없었다)
    repo.hook = null;
    h3 = await B.saveTx({ date: '2026-12-16 20:00', amount: 5000, store: '비밀C', hidden: true }); // 아직 예전 키
    await B.sync(); // 저장소의 금고는 아직 예전 것
    assert.equal(B.status.state, 'synced', B.status.message);
  };
  await A.changePassword('new-pass'); // 올리기가 충돌 → 다시 받아 합치고 B 의 것도 새 암호로 봉인해 올린다
  assert.ok(h3, '그사이 B 가 올렸다');
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.equal(A.getTx(h3.id)?.store, '비밀C');
  A.lock();
  await A.unlock('new-pass');
  assert.equal(A.getTx(h3.id)?.store, '비밀C');
  assert.ok(!A.notes.some(([m]) => /복호화하지 못했/.test(m)), JSON.stringify(A.notes));

  const C = device();
  await C.connect(CONN, 'remote');
  await C.unlock('new-pass');
  assert.deepEqual([C.getTx('s1')?.store, C.getTx(h3.id)?.store], ['x', '비밀C']);
  assert.ok(!C.notes.some(([, kind]) => kind === 'error'), JSON.stringify(C.notes));
  await B.sync(); // 예전 기기는 새 암호를 받아 잠근다
  assert.equal(B.unlocked, false);
  await B.unlock('new-pass');
  assert.equal(B.getTx(h3.id)?.store, '비밀C');
});

test('core-8: 금액까지 암호화를 켠 뒤에는 다른 기기가 예전 설정으로 봉인한 감춘 내역도 금액·결제수단을 평문으로 올리지 않는다', async () => {
  const A = device();
  await A.setupVault('test-only-pass', { iterations: 1000 });
  await A.saveTx({ date: '2026-12-02 10:00', amount: 5000, store: '비밀A', pay: 'cash', hidden: true });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('test-only-pass');
  const C = device();
  await C.connect(CONN, 'remote');
  await C.unlock('test-only-pass');

  await A.setSealAmounts(true);
  await A.sync();
  const keys = (id) => Object.keys(remoteData().txs.find((t) => t.id === id)).sort();
  // B: 켜진 것을 받기 전에 감춘 내역을 더했다 → 올릴 때 새 설정으로 봉인
  const hb = await B.saveTx({ date: '2026-12-15 20:00', amount: 123000, store: '비밀B', pay: 'cash', hidden: true });
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  assert.deepEqual(keys(hb.id), ['date', 'enc', 'hidden', 'id']);
  assert.equal(B.getTx(hb.id).amount, 123000);

  // 예전 설정으로 봉인한 문서가 그대로 올라왔어도(다른 도구·예전 앱), 잠금을 푼 기기가 받으면 다시 봉인한다
  await C.saveTx({ id: 'hc', date: '2026-12-16 20:00', amount: 777, pay: 'cash', store: '비밀C', hidden: true }); // C 는 아직 예전 설정
  const old = C.data.txs.find((t) => t.id === 'hc');
  assert.equal(old.amount, 777, '예전 설정: 금액은 평문');
  const cur = JSON.parse(repo.files()['tx/2026.json']);
  repo.write({ 'tx/2026.json': JSON.stringify([...cur, old]) }, '예전 설정의 문서');
  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.deepEqual(keys('hc'), ['date', 'enc', 'hidden', 'id']);
  assert.deepEqual([A.getTx('hc').amount, A.getTx('hc').pay, A.getTx('hc').store], [777, 'cash', '비밀C']);
});

/* ---------- 되돌리기: 지운 내역은 원래 파일로 (wave 4: core-10) ---------- */

test('core-10: 지운 것이 올라간 뒤 되돌려도 내역은 원래 파일로 돌아간다 (파일의 마지막 내역이었어도)', async () => {
  repo.write({
    'config.json': '{"version":1}\n',
    'tx/cards/shinhan.json': '[\n  {"id":"s1","date":"2026-12-03 12:00","amount":1000,"store":"A"},\n  {"id":"s2","date":"2026-12-02 12:00","amount":2000,"store":"B"}\n]\n',
    'tx/other.json': '[\n  {"id":"o1","date":"2026-12-04 08:00","amount":3000}\n]\n',
  }, 'owner layout');
  const A = device();
  await A.connect(CONN, 'remote');
  const saved = A.deleteTx('s1');
  await A.sync();
  assert.deepEqual(ids(remoteData().txs), ['o1', 's2']);
  A.restoreTx(saved);
  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.equal(remoteData().placement.get('s1'), 'tx/cards/shinhan.json');
  assert.ok(!('tx/2026.json' in repo.files()), Object.keys(repo.files()).join());

  const only = A.deleteTx('o1');
  await A.sync();
  assert.ok(!remoteData().txs.some((t) => t.id === 'o1'));
  A.restoreTx(only);
  await A.sync();
  assert.equal(remoteData().placement.get('o1'), 'tx/other.json');
  assert.ok(!('tx/2026.json' in repo.files()));

  const A2 = device(); // 다시 연 기기도 (캐시에 남긴 위치로)
  A2.init();
  await A2.syncing;
  const again = A2.deleteTx('s2');
  await A2.sync();
  A2.restoreTx(again);
  await A2.sync();
  assert.equal(remoteData().placement.get('s2'), 'tx/cards/shinhan.json');
});

/* ---------- 다른 저장소로 연결할 때의 잠금 (wave 5: core-4) ---------- */

test('core-4: 감춘 내역을 연 채 다른 빈 저장소에 "빈 가계부로 시작"으로 연결하면 조용히 잠근다 — 다른 기기를 탓하지 않는다', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ date: '2026-12-18', amount: 2500, store: '비밀', hidden: true });
  await A.connect(CONN, 'merge');
  A.disconnect();
  repo = new FakeRepo();
  A.prevKey = { key: A.key, from: 'x', next: 'y' }; // 예전 저장소에서 쓰던 키는 새 저장소에 쓰지 않는다
  A.holdKey = A.key;
  await A.connect({ ...CONN, prefix: 'p2' }, 'remote');
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.equal(A.unlocked, false);
  assert.equal(A.vault, null);
  assert.deepEqual(A.notes.filter(([, kind]) => kind !== 'info'), [], JSON.stringify(A.notes));
  assert.equal(A.prevKey, null);
  assert.equal(A.holdKey, null);
});

test('core-4: "저장소 데이터만"으로 다른 암호의 저장소에 연결하면 잠그고 그 저장소의 암호로 열라고 알린다. 같은 금고면 연 채로 둔다', async () => {
  const P2 = { ...CONN, prefix: 'p2' };
  const Z = device(); // p2 에는 다른 금고
  await Z.setupVault('other-pass', { iterations: 1000 });
  await Z.saveTx({ id: 'z1', date: '2026-12-18', amount: 900, store: '다른저장소비밀', hidden: true });
  await Z.connect(P2, 'merge');
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ date: '2026-12-18', amount: 2500, store: '비밀', hidden: true });
  await A.connect(CONN, 'merge');
  A.disconnect();

  await A.connect(P2, 'remote');
  assert.equal(A.status.state, 'synced', A.status.message);
  assert.equal(A.unlocked, false);
  assert.ok(!A.notes.some(([m]) => /다른 기기/.test(m)), JSON.stringify(A.notes));
  assert.ok(A.notes.some(([m, kind]) => kind === 'warn' && /연결한 저장소의 감춘 내역 암호가 달라/.test(m)), JSON.stringify(A.notes));
  await A.unlock('other-pass');
  assert.equal(A.getTx('z1').store, '다른저장소비밀');

  // 그 뒤에 다른 기기에서 정말 암호를 바꾸면 예전처럼 알린다 (연결을 바꾼 표시는 첫 동기화로 끝)
  const next = await createVault('new-pass', { iterations: 1000 });
  await Z.resealAll(next.vault, next.key);
  await Z.sync();
  A.notes = [];
  await A.sync();
  assert.equal(A.unlocked, false);
  assert.ok(A.notes.some(([m]) => /다른 기기에서 감춘 내역 암호가 바뀌어 잠갔어요/.test(m)), JSON.stringify(A.notes));

  // 같은 금고의 저장소에 '저장소 데이터만'으로 다시 연결하면 연 채로 둔다
  const B = device();
  await B.connect(P2, 'remote');
  await B.unlock('new-pass');
  B.disconnect();
  B.notes = [];
  await B.connect(P2, 'remote');
  assert.equal(B.unlocked, true);
  assert.deepEqual(B.notes.filter(([, kind]) => kind !== 'info'), [], JSON.stringify(B.notes));
  assert.equal(B.getTx('z1').store, '다른저장소비밀');
});

/* ---------- 암호 변경은 새 금고가 저장소에 올라가야 끝난다 (wave 5: core-1) ---------- */

test('core-1: 로컬 모드에서 전에 연결한 저장소를 기억하고 있으면 암호를 바꾸지 않는다 — 다시 연결해 동기화한 뒤 바꾸면 다른 기기의 감춘 내역도 새 암호로', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('old-pass');
  A.disconnect(); // 데이터와 병합 기준은 남는다
  const h2 = await B.saveTx({ date: '2026-12-19', amount: 7700, store: '비밀B', hidden: true });
  await B.sync();

  const salt = A.vault.salt, rev = A.rev;
  await assert.rejects(A.changePassword('new-pass'), /^Error: 저장소에 다시 연결해 동기화한 뒤 암호를 바꾸세요$/);
  assert.equal(A.vault.salt, salt, '바꾸지 않았다');
  assert.equal(A.rev, rev);
  assert.ok(A.unlocked);

  await A.connect(CONN, 'merge');
  await A.changePassword('new-pass');
  const C = device();
  await C.connect(CONN, 'remote');
  await assert.rejects(C.unlock('old-pass'), /올바르지 않습니다/);
  await C.unlock('new-pass');
  assert.deepEqual([C.getTx('s1')?.store, C.getTx(h2.id)?.store], ['x', '비밀B']);
  assert.ok(!C.notes.some(([, kind]) => kind === 'error'), JSON.stringify(C.notes));
});

test('core-1: 새 금고를 저장소에 올리지 못하면 바꾸기 전 그대로(금고·키·문서·변경·캐시) 되돌린다 — 다시 열어도 예전 암호, 그사이 다른 기기의 감춘 내역도 열린다', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
  await A.saveTx(tx('n1', '2026-12-03 09:00', 3000));
  await A.connect(CONN, 'merge');
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('old-pass');

  const files = JSON.stringify(repo.files());
  A.persist(); // 기기들이 저장 공간 하나를 같이 쓴다: 이 기기의 캐시로
  const cfg = A.data.config, docs = A.data.txs, changes = [...A.changes], dirty = A.dirty, cache = JSON.parse(mem.get('ab:cache'));
  const during = []; // 올리는 중의 캐시에 든 금고
  repo.fail = async (method) => {
    if (method !== 'POST') return null;
    during.push(JSON.parse(mem.get('ab:cache')).data.config.vault.salt);
    return { status: 503, json: { message: 'unavailable' } };
  };
  await assert.rejects(A.changePassword('new-pass'), /^Error: 바꾼 암호를 저장소에 올리지 못해 바꾸지 않았어요: GitHub 서버 오류 503$/);
  repo.fail = null;
  assert.deepEqual(during, [cfg.vault.salt], '올리는 중에도 캐시에는 바꾸기 전의 금고');
  assert.equal(JSON.stringify(repo.files()), files, '저장소는 그대로');
  assert.equal(A.data.config, cfg, '금고(설정)까지 그대로');
  assert.equal(A.data.txs, docs, '문서(암호문)도 그대로');
  assert.deepEqual(A.changes, changes);
  assert.equal(A.dirty, dirty);
  assert.equal(A.prevKey, null);
  assert.ok(A.unlocked);
  assert.equal(A.getTx('s1').store, 'x', '예전 키로 그대로 열린다');
  const saved = JSON.parse(mem.get('ab:cache'));
  assert.deepEqual([saved.data, saved.dirty, saved.changes], [cache.data, cache.dirty, cache.changes], '캐시에도 새 금고를 남기지 않았다');
  const aCache = mem.get('ab:cache'), aConn = mem.get('ab:conn');

  // 그사이 다른 기기가 예전 암호로 감춘 내역을 올리고, 이 기기는 탭을 닫았다가 다시 연다
  const h3 = await B.saveTx({ date: '2026-12-19', amount: 7700, store: '비밀B', hidden: true });
  await B.sync();
  assert.equal(B.status.state, 'synced', B.status.message);
  mem.set('ab:cache', aCache);
  mem.set('ab:conn', aConn);
  const A2 = device();
  A2.init();
  await A2.syncing;
  assert.equal(A2.status.state, 'synced', A2.status.message);
  await A2.unlock('old-pass');
  assert.equal(A2.getTx(h3.id)?.store, '비밀B');
  await A2.changePassword('new-pass'); // 이번에는 올라간다
  assert.equal(A2.status.state, 'synced', A2.status.message);

  const C = device();
  await C.connect(CONN, 'remote');
  await C.unlock('new-pass');
  assert.deepEqual([C.getTx('s1')?.store, C.getTx(h3.id)?.store, C.getTx('n1')?.amount], ['x', '비밀B', 3000]);
  assert.ok(!C.notes.some(([, kind]) => kind === 'error'), JSON.stringify(C.notes));
  await B.sync();
  assert.equal(B.unlocked, false, '예전 암호의 기기는 새 금고를 받아 잠근다');
});

test('core-1: 다시 봉인하지 못하면(열리지 않는 감춘 내역) 바꾸지 않고, 그 뒤에도 캐시에 그대로 저장한다', async () => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  A.mutate((d) => { d.txs = [{ id: 'x1', date: '2026-12-01', hidden: true, enc: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }]; }); // 다른 암호의 암호문
  await A.connect(CONN, 'merge');
  const salt = A.vault.salt, files = JSON.stringify(repo.files());
  await assert.rejects(A.changePassword('new-pass'), /^Error: 복호화하지 못한 감춘 내역이 있어 중단했습니다$/);
  assert.equal(A.vault.salt, salt);
  assert.equal(A.prevKey, null);
  assert.equal(JSON.stringify(repo.files()), files);
  await A.saveTx(tx('n2', '2026-12-04 09:00', 400));
  assert.ok(JSON.parse(mem.get('ab:cache')).data.txs.some((t) => t.id === 'n2'), '캐시 쓰기가 멈추지 않았다');
});

test('core-1: 브랜치 갱신(PATCH)의 응답만 잃었으면(저장소에는 반영됨) 올린 것으로 본다 — 바꾼 암호를 되돌리지 않는다', async () => {
  for (const lose of ['502', 'network']) {
    repo = new FakeRepo();
    mem.clear();
    const A = device();
    await A.setupVault('old-pass', { iterations: 1000 });
    await A.saveTx({ id: 's1', date: '2026-12-02 22:00', hidden: true, amount: 100, store: 'x' });
    await A.connect(CONN, 'merge');
    const applyThenLose = async (method, path, body) => {
      if (method !== 'PATCH') return null;
      repo.fail = repo.hook = null;
      repo.ref = body.sha; // 저장소는 브랜치를 옮겼는데
      if (lose === 'network') throw new TypeError('Failed to fetch'); // 응답이 끊겼다
      return { status: 502, json: { message: 'Bad Gateway' } }; // 응답은 오류
    };
    if (lose === 'network') repo.hook = applyThenLose; else repo.fail = applyThenLose;
    await A.changePassword('new-pass');
    assert.equal(A.status.state, 'synced', `${lose}: ${A.status.message}`);
    assert.equal(remoteData().config.vault.salt, A.vault.salt, lose);
    assert.equal(A.dirty, false);
    const C = device();
    await C.connect(CONN, 'remote');
    await C.unlock('new-pass');
    assert.equal(C.getTx('s1')?.store, 'x', lose);
  }
});

/* ---------- 바꾼 암호를 올리는 동안 한 일 (wave 7: 창을 닫고 계속 쓰거나 잠그거나 다른 탭이 캐시를 읽을 때) ---------- */

/** 감춘 내역(s1…)과 보통 내역 n1 이 있는 기기 (GitHub 모드, 예전 암호로 잠금 해제) */
const vaultDevice = async (n = 1) => {
  const A = device();
  await A.setupVault('old-pass', { iterations: 1000 });
  for (let i = 1; i <= n; i++) await A.saveTx({ id: `s${i}`, date: `2026-12-0${i} 22:00`, hidden: true, amount: 100 * i, store: `비밀${i}`, pay: 'cash' });
  await A.saveTx(tx('n1', '2026-12-03 09:00', 3000));
  await A.connect(CONN, 'merge');
  return A;
};
/** 새 기기에서 저장소를 받아 연다: 잠금 해제 결과, 보이는 가게 이름, 오류 알림 */
const openOn = async (pw, list) => {
  const C = device();
  await C.connect(CONN, 'remote');
  const unlocked = await C.unlock(pw).then(() => 'ok', (e) => e.message);
  return { unlocked, seen: list.map((id) => C.getTx(id)?.store ?? null), errors: C.notes.filter(([, kind]) => kind === 'error').map(([m]) => m) };
};
const outcome = (p) => p.then((v) => (v === undefined || typeof v === 'object' ? 'ok' : v), (e) => e.message);
const CHANGING = '감춘 내역 암호를 바꾸는 중이에요. 끝난 뒤에 다시 하세요';
/** 처음 올리기(POST)에서 action 을 하고, 올리기는 늘 503 으로 실패시킨다 */
const failPosts = (action) => {
  let done = false;
  repo.fail = async (method) => {
    if (method !== 'POST') return null;
    if (!done) { done = true; await action(); }
    return { status: 503, json: { message: 'unavailable' } };
  };
};

test('w7 core-1: 바꾼 암호를 올리는 동안에는 감춘 내역을 새 키로 봉인하지 않는다 — 올리지 못해 되돌려도 모든 감춘 내역이 예전 암호로 열린다', async () => {
  const A = await vaultDevice(3);
  const tries = {};
  failPosts(async () => { // 창을 닫고 계속 쓴다
    tries.changing = A.changingPassword;
    tries.add = await outcome(A.saveTx({ id: 'h1', date: '2026-12-21 12:00', hidden: true, amount: 45000, store: '비밀H', pay: 'cash' }));
    tries.edit = await outcome(A.saveTx({ ...A.getTx('s1'), memo: 'x' }, 's1'));
    tries.amounts = await outcome(A.setSealAmounts(true));
    tries.again = await outcome(A.changePassword('other-pass'));
    tries.import = await outcome(A.importBundle({ txs: [{ id: 'h2', date: '2026-12-21', amount: 1, store: '비밀I', hidden: true }] }));
    try { A.resetVault(); tries.reset = 'ok'; } catch (e) { tries.reset = e.message; }
    tries.rename = await A.rewriteTxs((t) => (t.id === 's2' || t.cat === '외식' ? { ...t, cat: '식사' } : null), '분류 이름 변경'); // 감춘 내역은 잠긴 것처럼 건너뛴다
    tries.plain = await outcome(A.saveTx(tx('n9', '2026-12-21 13:00', 12000)));
  });
  await assert.rejects(A.changePassword('new-pass'), /^Error: 바꾼 암호를 저장소에 올리지 못해 바꾸지 않았어요: GitHub 서버 오류 503$/);
  repo.fail = null;
  await A.sync(); // 예약된 재시도
  assert.equal(A.status.state, 'synced', A.status.message);
  // 저장소의 감춘 내역은 모두 예전 암호로 열린다 (그사이 저장했다고 한 것도)
  const want = ['s1', 's2', 's3', 'h1', 'h2', 'n9'];
  const o = await openOn('old-pass', want);
  assert.deepEqual(o.errors, [], '열지 못한 감춘 내역이 없다');
  assert.equal(o.unlocked, 'ok');
  const saved = { h1: tries.add === 'ok' ? '비밀H' : null, h2: tries.import === 'ok' ? '비밀I' : null };
  assert.deepEqual(o.seen, ['비밀1', '비밀2', '비밀3', saved.h1, saved.h2, '가게n9']);
  assert.ok(!A.vault.sealAmounts, '금액까지 암호화는 켜지지 않았다');
  assert.equal(A.getTx('s1').memo, undefined);
  // 이 기기: 감춘 내역을 바꾸는 일은 끝난 뒤에 다시 하라고 거절, 보통 내역은 그대로 저장
  assert.deepEqual(tries, { changing: true, add: CHANGING, edit: CHANGING, amounts: CHANGING, again: CHANGING, import: CHANGING, reset: CHANGING, rename: 1, plain: 'ok' });
  assert.equal(A.changingPassword, false);
  assert.deepEqual([A.unlocked, A.getTx('s2').cat, A.getTx('n1').cat], [true, undefined, '식사']);
  await A.saveTx({ ...A.getTx('s1'), memo: '끝난 뒤' }, 's1');
  assert.equal(A.getTx('s1').memo, '끝난 뒤');
});

test('w7 통합: 지운 감춘 내역은 그사이 금고(암호)가 바뀌었으면 되살리지 않는다 — 어느 암호로도 열 수 없는 내역을 만들지 않게', async () => {
  const A = await vaultDevice(3);
  const before = A.deleteTx('s3'); // 암호를 바꾸기 전에 지운 것 (예전 키의 암호문)
  await A.sync();
  // 바꾸는 사이에 지우고(새 키의 암호문), 올리지 못해 되돌린 뒤 되살리기
  let during, again;
  failPosts(() => {
    during = A.deleteTx('s1');
    try { A.restoreTx(during); again = 'ok'; } catch (e) { again = e.message; }
  });
  await assert.rejects(A.changePassword('new-pass'), /^Error: 바꾼 암호를 저장소에 올리지 못해 바꾸지 않았어요/);
  repo.fail = null;
  assert.equal(again, CHANGING, '바꾸는 중에는 감춘 내역을 되살리지 않는다');
  assert.throws(() => A.restoreTx(during), /^Error: 감춘 내역 암호가 그사이 바뀌어 되살릴 수 없어요/);
  assert.equal(A.getTx('s1'), null);
  A.restoreTx(before); // 같은 금고(예전 암호)라 되살린다
  assert.equal(A.getTx('s3').store, '비밀3');
  await A.sync();
  let o = await openOn('old-pass', ['s2', 's3']);
  assert.deepEqual([o.unlocked, o.seen, o.errors], ['ok', ['비밀2', '비밀3'], []]);
  // 암호를 바꾼 뒤에는 바꾸기 전에 지운 감춘 내역을 되살리지 않는다 (보통 내역은 되살린다)
  const old = A.deleteTx('s2'), plain = A.deleteTx('n1');
  await A.changePassword('new-pass');
  assert.throws(() => A.restoreTx(old), /^Error: 감춘 내역 암호가 그사이 바뀌어 되살릴 수 없어요/);
  A.restoreTx(plain);
  assert.equal(A.getTx('n1').amount, 3000);
  await A.sync();
  o = await openOn('new-pass', ['s2', 's3']);
  assert.deepEqual([o.unlocked, o.seen, o.errors], ['ok', [null, '비밀3'], []]);
});

test('w7 core-2: 올리는 동안 잠갔으면 올리지 못해 되돌려도 잠긴 채로 둔다 (예전 키를 다시 꺼내지 않는다)', async () => {
  const A = await vaultDevice();
  let during;
  failPosts(() => { A.lock(); during = [A.unlocked, A.getTx('s1')]; });
  await assert.rejects(A.changePassword('new-pass'), /^Error: 바꾼 암호를 저장소에 올리지 못해 바꾸지 않았어요/);
  repo.fail = null;
  assert.deepEqual(during, [false, null]);
  assert.equal(A.unlocked, false, '되돌려도 잠긴 채로');
  assert.equal(A.getTx('s1'), null);
  assert.deepEqual(A.viewTxs().filter((t) => t.hidden), []);
  assert.deepEqual([A.prevKey, A.plain.size], [null, 0], '키와 복호화한 부분을 메모리에 두지 않는다');
  await A.unlock('old-pass');
  assert.equal(A.getTx('s1').store, '비밀1', '예전 암호로 열린다');
  await A.sync();
  const o = await openOn('old-pass', ['s1']);
  assert.deepEqual([o.unlocked, o.seen, o.errors], ['ok', ['비밀1'], []]);
});

test('w7 core-2: 올리는 동안 잠가도, 그사이 다른 기기가 예전 암호로 올린 감춘 내역을 새 암호로 다시 봉인해 함께 올린다', async () => {
  const A = await vaultDevice();
  const B = device();
  await B.connect(CONN, 'remote');
  await B.unlock('old-pass');
  let h;
  repo.hook = async (method) => {
    if (method !== 'POST') return;
    repo.hook = null;
    A.lock(); // 창을 닫고 잠갔다 (폰을 건네기 전 등)
    h = await B.saveTx({ date: '2026-12-21 20:00', amount: 5000, store: '비밀B', hidden: true }); // 예전 암호
    await B.sync();
  };
  await A.changePassword('new-pass'); // 충돌 → 다시 받아 합치고 B 의 것도 새 암호로
  assert.equal(A.status.state, 'synced', A.status.message);
  const o = await openOn('new-pass', ['s1', h.id]);
  assert.deepEqual([o.unlocked, o.seen, o.errors], ['ok', ['비밀1', '비밀B'], []]);
  assert.equal(A.unlocked, false);
  assert.deepEqual([A.prevKey, A.plain.size, A.changingPassword], [null, 0, false], '끝나면 키를 버리고, 잠긴 동안 복호화한 부분은 두지 않는다');
});

test('w7 core-3: 올리는 동안에도 캐시에 쓴다 — 바꾸기 전의 금고·감춘 내역 위에 그사이 고친 내역을 얹어서. 그 캐시로 다시 열어도 잃지 않는다', async () => {
  const A = await vaultDevice();
  A.persist();
  const before = JSON.parse(mem.get('ab:cache'));
  let release, cache, snapshot;
  const gate = new Promise((r) => { release = r; });
  repo.hook = async (method) => {
    if (method !== 'POST') return;
    repo.hook = null;
    await A.saveTx(tx('n9', '2026-12-21 13:00', 12000)); // 창을 닫고 계속 쓴다
    cache = JSON.parse(mem.get('ab:cache'));
    snapshot = mem.get('ab:cache');
    await gate; // 네트워크가 멈췄다
  };
  const run = A.changePassword('new-pass');
  while (!cache) await new Promise((r) => setTimeout(r, 2));
  assert.ok(A.getTx('n9'));
  assert.ok(cache.data.txs.some((t) => t.id === 'n9'), '그사이 저장한 내역이 캐시에 있다');
  assert.equal(cache.data.config.vault.salt, before.data.config.vault.salt, '캐시의 금고는 바꾸기 전 것');
  assert.deepEqual(cache.data.txs.find((t) => t.id === 's1'), before.data.txs.find((t) => t.id === 's1'), '감춘 내역도 바꾸기 전 암호문');
  assert.equal(cache.dirty, true);
  assert.ok(!cache.changes.some((c) => c.label === '감춘 내역 다시 암호화'));
  // 탭을 닫았다가 그 캐시로 다시 연다 (동기화 없이 캐시만 본다)
  const conn = mem.get('ab:conn'), now = mem.get('ab:cache');
  mem.set('ab:cache', snapshot);
  mem.delete('ab:conn');
  const R = device();
  R.init();
  mem.set('ab:conn', conn);
  mem.set('ab:cache', now);
  assert.deepEqual([R.getTx('n9')?.amount, R.dirty], [12000, true]);
  await R.unlock('old-pass');
  assert.equal(R.getTx('s1').store, '비밀1');
  release();
  await run;
  assert.equal(A.dirty, true, '그사이 저장한 내역은 다음 동기화로');
  const after = JSON.parse(mem.get('ab:cache'));
  assert.equal(after.data.config.vault.salt, A.vault.salt, '올라간 뒤에는 새 금고');
  assert.notEqual(A.vault.salt, before.data.config.vault.salt);
  assert.ok(after.data.txs.some((t) => t.id === 'n9'));
  await A.sync();
  assert.equal(A.status.state, 'synced', A.status.message);
  const o = await openOn('new-pass', ['s1', 'n9']);
  assert.deepEqual([o.unlocked, o.seen, o.errors], ['ok', ['비밀1', '가게n9'], []]);
});
