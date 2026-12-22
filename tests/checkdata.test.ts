// 데이터 검사 도구 (tools/check_data.ts): npm run data:check — 앱과 같은 검사, 한국어 보고, 종료 코드 (tooling#1, tooling#11)
import { test, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseFiles } from '../src/lib/model.ts';
import { main, planFix } from '../tools/check_data.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-check-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));
let seq = 0;

const VAULT = { v: 1, kdf: 'PBKDF2-SHA256', iter: 600000, salt: 'c2FsdA==', check: 'Y2hlY2s=' };
const CFG = {
  version: 1,
  categories: [{ name: '1. Food', icon: '🍚', color: 1, subs: ['식품', '외식'] }],
  accounts: [{ id: 'main', name: '월급통장', kind: 'bank' }],
  cards: [{ id: 'check', name: '체크카드', kind: 'debit', account: 'main' }],
  vault: VAULT,
};
const lines = (docs: object[]) => `[\n${docs.map((d) => '  ' + JSON.stringify(d)).join(',\n')}\n]\n`;
const CLEAN = {
  'config.json': JSON.stringify(CFG, null, 2) + '\n',
  'tx/2026.json': lines([
    { id: 'a2', date: '2026-12-17 12:30', cat: '외식', amount: 9000, store: '국밥집', pay: 'check' },
    { id: 'a1', date: '2026-11-02', cat: '식품', amount: 4000, pay: 'check' },
  ]),
};

/** 임시 데이터 폴더를 만들고 main 을 돌린다 */
function setup(files: Record<string, string>) {
  const dir = path.join(TMP, `d-${++seq}`);
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'data', p)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', p), text);
  }
  const run = (...argv: string[]) => {
    const out: string[] = [], err: string[] = [];
    const code = main(argv, { cwd: dir, repoRoot: null, log: (m) => out.push(m), error: (m) => err.push(m) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const read = (p: string) => fs.readFileSync(path.join(dir, 'data', p), 'utf8');
  return { dir, run, read };
}

test('data:check: 깨끗한 데이터는 0, 요약을 한국어로', () => {
  const { run } = setup(CLEAN);
  const r = run('--data', 'data');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^데이터 검사: data\n {2}파일 2개 · 내역 2건 \(2026-11-02 ~ 2026-12-17\)\n/);
  assert.match(r.out, /최근 2개월:\n {2}2026-11 {2}지출 4,000원 \(1건\)[^\n]*\n {2}2026-12 {2}지출 9,000원 \(1건\)/);
  assert.match(r.out, /\n결과: 오류 없음/);
  assert.equal(run().code, 0, '기본 폴더는 data');
});

test('data:check: 오류가 있으면 1, 파일·id 와 함께 알린다 (--json 은 그대로 읽을 수 있다)', () => {
  const bad = {
    ...CLEAN,
    'tx/2026.json': lines([
      { id: 'b1', date: '12/17/2026', amount: 1000 },
      { id: 'b2', date: '2026-12-17', amount: 'abc' },
      { id: 'b3', date: '2026-12-18', hidden: true, amount: 5000 },
    ]),
  };
  const { run } = setup(bad);
  const r = run('--data', 'data');
  assert.equal(r.code, 1);
  assert.match(r.out, /오류 \d+건 — 앱이 잘못 읽거나 계산에서 뺍니다\. 고쳐 주세요:/);
  for (const id of ['b1', 'b2', 'b3']) assert.match(r.out, new RegExp(`tx/2026\\.json · [^\\n]*${id}`), id);
  assert.match(r.out, /결과: 오류 \d+건/);

  const j = run('--data', 'data', '--json');
  assert.equal(j.code, 1);
  const json = JSON.parse(j.out);
  assert.ok(json.errors.length >= 3);
  assert.deepEqual(Object.keys(json).sort(), ['errors', 'fix', 'summary', 'warnings']);
  assert.ok(json.errors.every((e: { path?: string }) => e.path === 'tx/2026.json'));
});

test('data:check: 사용법 오류·폴더 문제는 2', () => {
  const { dir, run } = setup(CLEAN);
  let r = run('data');
  assert.equal(r.code, 2);
  assert.match(r.err, /^폴더는 --data 로 적어 주세요/);
  r = run('--data');
  assert.equal(r.code, 2);
  assert.match(r.err, /^--data 다음에 데이터 폴더를 적어 주세요/);
  r = run('--fast');
  assert.equal(r.code, 2);
  assert.match(r.err, /^알 수 없는 옵션입니다: --fast/);
  assert.equal(run('--data', 'nowhere').code, 2);
  fs.mkdirSync(path.join(dir, 'empty'));
  r = run('--data', 'empty');
  assert.equal(r.code, 2);
  assert.match(r.err, /데이터 파일이 없습니다/);
  r = run('--help');
  assert.equal(r.code, 0);
  assert.match(r.out, /^사용법: npm run data:check/);
});

test('data:check --fix: 엑셀에서 가져온 내역의 가짜 시각 00:00 만 지운다 (다른 줄·다른 파일은 그대로)', () => {
  const files = {
    ...CLEAN,
    'tx/2025.json': lines([
      { id: 'x0123456789', date: '2025-03-02 00:00', cat: '식품', amount: 1000 },
      { id: 'x0123456789-2', date: '2025-03-02 00:00', cat: '식품', amount: 1000 },
      { id: 'h00aa11bb22', date: '2025-03-01 00:00', hidden: true, amount: 5000, enc: 'v1.c2VhbGVk' },
      { id: 'xabcdefabcd', date: '2025-02-01 08:30', cat: '외식', amount: 7000 },
      { id: 'manual-1', date: '2025-01-05 00:00', cat: '외식', amount: 8000 },
    ]),
  };
  const { run, read } = setup(files);
  let r = run('--data', 'data');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /고칠 수 있음: 엑셀에서 가져온 내역 3건에 가짜 시각 00:00 이 있습니다/);
  assert.equal(read('tx/2025.json'), files['tx/2025.json'], '--fix 없이는 쓰지 않는다');

  r = run('--data', 'data', '--fix');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /고침: 엑셀에서 가져온 내역 3건의 시각 00:00 을 지웠습니다 \(tx\/2025\.json\)/);
  assert.doesNotMatch(r.out, /고칠 수 있음/);
  const after = new Map(parseFiles({ ...files, 'tx/2025.json': read('tx/2025.json') }).txs.map((t) => [t.id, t]));
  assert.deepEqual(['x0123456789', 'x0123456789-2', 'h00aa11bb22', 'xabcdefabcd', 'manual-1'].map((id) => after.get(id)?.date),
    ['2025-03-02', '2025-03-02', '2025-03-01', '2025-02-01 08:30', '2025-01-05 00:00']);
  assert.equal(after.get('h00aa11bb22')?.enc, 'v1.c2VhbGVk');
  assert.equal(read('tx/2026.json'), files['tx/2026.json']);
  assert.equal(read('config.json'), files['config.json']);
  // 고친 파일은 앱이 쓰는 모양 (한 줄에 한 건, 고치지 않은 줄은 원래 글자 그대로)
  assert.ok(read('tx/2025.json').includes('  ' + JSON.stringify({ id: 'manual-1', date: '2025-01-05 00:00', cat: '외식', amount: 8000 })));

  const once = read('tx/2025.json');
  r = run('--data', 'data', '--fix');
  assert.equal(r.code, 0);
  assert.match(r.out, /고칠 것이 없습니다 \(--fix\)/);
  assert.equal(read('tx/2025.json'), once);
});

test('data:check --fix: 읽을 수 없는 파일이 있으면 고치지 않는다', () => {
  const files = { ...CLEAN, 'tx/2025.json': lines([{ id: 'x0123456789', date: '2025-03-02 00:00', amount: 1000 }]), 'tx/2024.json': '[{"id": ' };
  assert.deepEqual(planFix(files), { blocked: true, count: 0, writes: {} });
  const { run, read } = setup(files);
  const r = run('--data', 'data', '--fix');
  assert.equal(r.code, 1);
  assert.match(r.out, /읽을 수 없는 파일이 있어 고치지 않았습니다 \(--fix\)/);
  assert.doesNotMatch(r.out, /고칠 것이 없습니다/);
  assert.equal(read('tx/2025.json'), files['tx/2025.json']);
});

test.runIf(spawnSync('git', ['--version']).status === 0)('data:check --fix: 공개 저장소 안에서는 .gitignore 된 데이터 폴더에만 쓴다', () => {
  const repo = path.join(TMP, `repo-${++seq}`);
  fs.mkdirSync(repo, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
  const text = lines([{ id: 'x0123456789', date: '2025-03-02 00:00', amount: 1000 }]);
  for (const dir of ['data', 'pub']) {
    fs.mkdirSync(path.join(repo, dir, 'tx'), { recursive: true });
    fs.writeFileSync(path.join(repo, dir, 'config.json'), JSON.stringify(CFG));
    fs.writeFileSync(path.join(repo, dir, 'tx/2025.json'), text);
  }
  const err: string[] = [];
  const go = (dir: string) => main(['--data', dir, '--fix'], { cwd: repo, repoRoot: repo, log: () => {}, error: (m) => err.push(m) });
  assert.equal(go('pub'), 2);
  assert.match(err.join('\n'), /\.gitignore 되지 않은 곳이라 고치지 않습니다:\n {2}pub\/tx\/2025\.json/);
  assert.equal(fs.readFileSync(path.join(repo, 'pub/tx/2025.json'), 'utf8'), text);
  assert.equal(go('data'), 0);
  assert.notEqual(fs.readFileSync(path.join(repo, 'data/tx/2025.json'), 'utf8'), text);
});

test('data:check: npm run data:check 처럼 run.mjs 로 실행하면 종료 코드가 그대로 나온다', () => {
  const ok = setup(CLEAN), bad = setup({ ...CLEAN, 'tx/2026.json': lines([{ id: 'b1', date: '2026-13-45', amount: 1 }]) });
  const go = (cwd: string) => spawnSync(process.execPath, [path.join(ROOT, 'tools/run.mjs'), path.join(ROOT, 'tools/check_data.ts'), '--data', 'data'],
    { cwd, encoding: 'utf8' });
  let r = go(ok.dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /결과: 오류 없음/);
  r = go(bad.dir);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /tx\/2026\.json · [^\n]*b1/);
});

/* ---------- wave 4 ---------- */
test('data:check: 달별 합계에 감춘 내역(평문 금액)이 들어 있으면 그렇게 적는다', () => {
  const withHidden = {
    ...CLEAN,
    'tx/2026.json': lines([
      { id: 'h1', date: '2026-12-18', hidden: true, amount: 5000, pay: 'check', enc: 'v1.c2VhbGVk' },
      { id: 'a2', date: '2026-12-17 12:30', cat: '외식', amount: 9000, store: '국밥집', pay: 'check' },
    ]),
  };
  assert.match(setup(withHidden).run('--data', 'data').out, /최근 1개월 \(감춘 내역 포함\):\n {2}2026-12 {2}지출 14,000원 \(2건\)/);
  // 금액까지 암호화한 감춘 내역은 금액이 없어 합계에 없다
  const sealed = { ...withHidden, 'tx/2026.json': withHidden['tx/2026.json'].replace('"amount":5000,"pay":"check",', '') };
  assert.match(setup(sealed).run('--data', 'data').out, /최근 1개월:\n {2}2026-12 {2}지출 9,000원 \(1건\)/);
});

test('data:check: 사용법에 --json 은 npm run -s 로 적는다 (npm 머리글 없이 JSON 만)', () => {
  const { run } = setup(CLEAN);
  assert.match(run('--help').out, /npm run -s data:check -- [^\n]*--json/);
});
