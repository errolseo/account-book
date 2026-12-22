// @ts-nocheck — 도구(tools/)와 저장소 위생: run.mjs 시간대, write_data.ts 안전장치, xlsx_to_json.py 날짜, 배포본 CSP, 커밋된 개인 데이터
import { test, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const RUN = path.join(ROOT, 'tools/run.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-tools-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));
let seq = 0;
const tmpDir = (name = 'd') => {
  const d = path.join(TMP, `${name}-${++seq}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const has = (cmd, args) => { try { return spawnSync(cmd, args).status === 0; } catch { return false; } };

/* ---------- run.mjs ---------- */
test('run.mjs: TZ 가 없으면 Asia/Seoul 로 돌리고, 정해져 있으면 따른다', () => {
  const script = path.join(tmpDir(), 'tz.ts');
  fs.writeFileSync(script, `const d: Date = new Date('2026-12-17T20:30:00Z');
console.log(JSON.stringify({ tz: process.env.TZ, off: new Date(2026, 0, 1).getTimezoneOffset(), intl: Intl.DateTimeFormat().resolvedOptions().timeZone, hour: d.getHours() }));
`);
  const go = (tz) => {
    const env = { ...process.env };
    delete env.TZ;
    if (tz !== undefined) env.TZ = tz;
    const r = spawnSync(process.execPath, [RUN, script], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const seoul = { tz: 'Asia/Seoul', off: -540, intl: 'Asia/Seoul', hour: 5 };
  assert.deepEqual(go(undefined), seoul);
  assert.deepEqual(go(''), seoul);
  assert.deepEqual(go('America/Los_Angeles'), { tz: 'America/Los_Angeles', off: 480, intl: 'America/Los_Angeles', hour: 12 });
});

/* ---------- write_data.ts ---------- */
// 불러오기만 해서는 돌지 않는다(실행 진입점일 때만). model.ts 를 고치는 중이어도 다른 테스트는 돌도록 안에서 불러온다.
const loadWriteData = async () => (await import('../tools/write_data.ts')).main;
const VAULT = { v: 1, kdf: 'PBKDF2-SHA256', iter: 600000, salt: 'c2FsdA==', check: 'Y2hlY2s=' };
const BUNDLE = {
  config: { version: 1, categories: [{ name: 'Food', icon: '🍚', color: 1, subs: ['식품', '외식'] }], accounts: [{ id: 'cash', name: '현금', kind: 'cash' }], cards: [] },
  txs: [
    { id: 'x0000000001', date: '2026-12-01', cat: '식품', amount: 1000 },
    { id: 'x0000000002', date: '2025-12-02', cat: '외식', amount: 2000 },
    { id: 'app0000001', date: '2026-12-05', cat: '외식', amount: 9999 },
  ],
};
const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
};
const readJSON = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()
  .map((p) => [p, fs.statSync(path.join(dir, p)).isFile() ? fs.readFileSync(path.join(dir, p), 'utf8') : '(폴더)']));
async function wd(argv, env) {
  const main = await loadWriteData();
  const out = [], err = [];
  const code = main(argv, { repoRoot: null, log: (s) => out.push(s), error: (s) => err.push(s), ...env });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('write_data: 옵션을 잘못 쓰면 한국어로 알리고 아무것도 쓰지 않는다', async () => {
  const dir = tmpDir('wd');
  put(path.join(dir, 'bundle.json'), BUNDLE);
  const cases = [
    [['bundle.json', '--force'], /출력 폴더를 적어/], // 예전에는 ./--force/ 폴더에 썼다
    [['bundle.json', '--out', 'out', '--forse'], /알 수 없는 옵션입니다: --forse/],
    [['bundle.json', '--out'], /--out 다음에/],
    [['bundle.json', '--out', '--force'], /--out 다음에/],
    [['bundle.json', '--force=yes', '--out', 'out'], /--force 에는 값을/],
    [['bundle.json', 'out', '--out', 'other'], /두 번/],
    [['bundle.json', 'out', 'more'], /너무 많/],
    [['bundle.json', '--', '-x'], /'-' 로 시작/],
    [[], /bundle\.json 경로/],
  ];
  for (const [argv, re] of cases) {
    const r = await wd(argv, { cwd: dir });
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.err, re, argv.join(' '));
    assert.match(r.err, /사용법/);
  }
  assert.deepEqual(fs.readdirSync(dir), ['bundle.json']);
  const help = await wd(['--help'], { cwd: dir });
  assert.equal(help.code, 0);
  assert.match(help.out, /사용법/);
});

test('write_data: 빈 폴더에는 bundle 을 앱 형식으로 쓴다', async () => {
  const { normalizeConfig, serializeConfig } = await import('../src/lib/model.ts');
  const dir = tmpDir('wd');
  put(path.join(dir, 'bundle.json'), BUNDLE);
  const r = await wd(['bundle.json', 'out'], { cwd: dir }); // README 의 예전 형식(두 번째 인자)도 된다
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(dir, 'out/config.json'), 'utf8'), serializeConfig(normalizeConfig(BUNDLE.config)));
  assert.deepEqual(readJSON(path.join(dir, 'out/tx/2026.json')), [BUNDLE.txs[2], BUNDLE.txs[0]]);
  assert.deepEqual(readJSON(path.join(dir, 'out/tx/2025.json')), [BUNDLE.txs[1]]);
  assert.match(r.out, /out\/tx\/2026\.json {2}새 내역 2건 · 지출 10,999원/);
  assert.match(r.out, /새 내역 3건을 썼습니다/);

  // 설정이 없는 bundle(배열)은 config.json 을 만들지 않는다
  const bare = tmpDir('wd');
  put(path.join(bare, 'b.json'), BUNDLE.txs);
  assert.equal((await wd(['b.json', '--out', 'out'], { cwd: bare })).code, 0);
  assert.deepEqual(Object.keys(snapshot(path.join(bare, 'out'))), ['tx', 'tx/2025.json', 'tx/2026.json']);
});

test('write_data: 이미 데이터가 있으면 --force 가 있어야 쓰고, 그때도 지우거나 바꾸지 않고 더하기만 한다', async () => {
  const dir = tmpDir('wd');
  put(path.join(dir, 'bundle.json'), BUNDLE);
  const out = path.join(dir, 'out');
  const cfg = {
    version: 1, settings: { theme: 'dark' }, categories: [{ name: 'Food', icon: '🍚', color: 1, subs: ['식품'] }], incomeCategories: [],
    accounts: [{ id: 'bank1', name: '월급통장', kind: 'bank' }], cards: [{ id: 'card1', name: '신용카드', kind: 'credit' }], vault: VAULT,
  };
  const appRow = { id: 'app0000001', date: '2026-12-05', cat: '외식', amount: 5000, store: '앱에서 적은 가게' }; // 앱에서 고친 내역
  put(path.join(out, 'config.json'), JSON.stringify(cfg, null, 4) + '\n');
  put(path.join(out, 'tx/2026.json'), JSON.stringify([appRow], null, 2) + '\n');
  // 새 내역이 들어가지 않는 파일은 손으로 쓴 모양·겹친 id 까지 그대로 둔다
  const old = '[\n    {"amount": 1, "date": "2024-01-01", "id": "dup"},\n    {"amount": 2, "date": "2024-01-02", "id": "dup"}\n]\n';
  put(path.join(out, 'tx/2024.json'), old);
  const before = snapshot(out);

  let r = await wd(['bundle.json', '--out', 'out'], { cwd: dir });
  assert.equal(r.code, 3);
  assert.match(r.err, /이미 데이터가 있습니다: out \(config\.json, tx 파일 2개\)\n.*--force/);
  assert.deepEqual(snapshot(out), before);

  r = await wd(['bundle.json', '--out', 'out', '--force'], { cwd: dir });
  assert.equal(r.code, 0, r.err);
  const c = readJSON(path.join(out, 'config.json'));
  assert.deepEqual(c.vault, VAULT);
  assert.deepEqual(c.settings, { theme: 'dark' });
  assert.deepEqual(c.accounts.map((a) => a.id), ['bank1', 'cash']);
  assert.deepEqual(c.cards.map((a) => a.id), ['card1']);
  assert.deepEqual(c.categories, [{ name: 'Food', icon: '🍚', color: 1, subs: ['식품', '외식'] }]);
  assert.deepEqual(readJSON(path.join(out, 'tx/2026.json')), [appRow, BUNDLE.txs[0]]);
  assert.deepEqual(readJSON(path.join(out, 'tx/2025.json')), [BUNDLE.txs[1]]);
  assert.equal(fs.readFileSync(path.join(out, 'tx/2024.json'), 'utf8'), old);
  assert.doesNotMatch(r.out, /2024/);
  assert.match(r.out, /config\.json {2}추가: 소분류 Food\/외식, 계좌 현금/);
  assert.match(r.out, /새 내역 2건을 썼습니다\. 이미 있던 1건은 그대로 두었습니다 \(그중 1건은 bundle 과 내용이 다름\)/);

  // 다시 돌려도 바뀌지 않는다 (같은 내역이 두 번 들어가지 않음)
  const merged = snapshot(out);
  r = await wd(['bundle.json', '--out', 'out', '--force'], { cwd: dir });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /새로 쓸 내용이 없습니다/);
  assert.deepEqual(snapshot(out), merged);

  // 더할 설정이 없으면 config.json 은 손으로 쓴 모양 그대로 둔다
  const keep = path.join(dir, 'keep');
  const keepCfg = JSON.stringify({ ...BUNDLE.config, vault: VAULT }, null, 4) + '\n';
  put(path.join(keep, 'config.json'), keepCfg);
  r = await wd(['bundle.json', '--out', 'keep', '--force'], { cwd: dir });
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(keep, 'config.json'), 'utf8'), keepCfg);
  assert.doesNotMatch(r.out, /config\.json/);
});

test.runIf(has('git', ['--version']))('write_data: 공개 저장소 안에서는 .gitignore 된 곳에만 쓴다', async () => {
  const repo = tmpDir('repo');
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  put(path.join(repo, '.gitignore'), 'data/\n');
  put(path.join(repo, 'bundle.json'), BUNDLE);
  const env = { cwd: repo, repoRoot: repo };
  let r = await wd(['bundle.json', '--out', 'out'], env);
  assert.equal(r.code, 3);
  assert.match(r.err, /\.gitignore 되지 않은 곳이라 쓰지 않습니다[^\n]*\n {2}out\/config\.json\n/);
  assert.match(r.err, /--allow-unignored/);
  assert.ok(!fs.existsSync(path.join(repo, 'out')));

  assert.equal((await wd(['bundle.json', '--out', 'data'], env)).code, 0); // .gitignore 된 곳
  assert.ok(fs.existsSync(path.join(repo, 'data/tx/2026.json')));
  assert.equal((await wd(['bundle.json', '--out', 'out', '--allow-unignored'], env)).code, 0); // 직접 허용
  assert.equal((await wd(['bundle.json', '--out', tmpDir('outside')], env)).code, 0); // 저장소 밖
  fs.symlinkSync(tmpDir('linked'), path.join(repo, 'link')); // 저장소 밖을 가리키는 링크
  assert.equal((await wd(['bundle.json', '--out', 'link/data'], env)).code, 0);
});

test('write_data: 감춘 내역은 암호문이고 금고(vault)가 맞을 때만, 읽지 못하는 파일은 덮어쓰지 않는다', async () => {
  const dir = tmpDir('wd');
  put(path.join(dir, 'plain.json'), { txs: [{ id: 'h1', date: '2026-12-01', hidden: true, amount: 1 }] });
  assert.equal((await wd(['plain.json', '--out', 'out'], { cwd: dir })).code, 2);

  const sealed = { id: 's1', date: '2026-12-01', hidden: true, enc: 'v1.abc' };
  put(path.join(dir, 'novault.json'), [sealed]);
  let r = await wd(['novault.json', '--out', 'out'], { cwd: dir });
  assert.equal(r.code, 3);
  assert.match(r.err, /vault 설정이/);

  put(path.join(dir, 'v/config.json'), { vault: VAULT });
  put(path.join(dir, 'other.json'), { config: { vault: { ...VAULT, salt: 'b3RoZXI=' } }, txs: [sealed] });
  r = await wd(['other.json', '--out', 'v', '--force'], { cwd: dir });
  assert.equal(r.code, 3);
  assert.match(r.err, /다른 암호로/);
  put(path.join(dir, 'same.json'), { config: { vault: VAULT }, txs: [sealed] });
  assert.equal((await wd(['same.json', '--out', 'v', '--force'], { cwd: dir })).code, 0);
  assert.deepEqual(readJSON(path.join(dir, 'v/tx/2026.json')), [sealed]);

  put(path.join(dir, 'bad/tx/2026.json'), '[{"id": ');
  r = await wd(['same.json', '--out', 'bad', '--force'], { cwd: dir });
  assert.equal(r.code, 3);
  assert.match(r.err, /읽을 수 없어 쓰지 않습니다:\n {2}bad\/tx\/2026\.json: /);
  assert.equal(fs.readFileSync(path.join(dir, 'bad/tx/2026.json'), 'utf8'), '[{"id": ');
  assert.ok(!fs.existsSync(path.join(dir, 'out')));
});

test('write_data: npm run data:write 처럼 run.mjs 로 실행해도 같은 규칙을 따른다', () => {
  const dir = tmpDir('cli');
  put(path.join(dir, 'bundle.json'), BUNDLE);
  const cli = (...args) => spawnSync(process.execPath, [RUN, path.join(ROOT, 'tools/write_data.ts'), ...args], { cwd: dir, encoding: 'utf8' });
  let r = cli('bundle.json', '--force');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /출력 폴더를 적어/);
  r = cli('bundle.json', '--out', 'out', '--forse');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /알 수 없는 옵션입니다: --forse/);
  r = cli('bundle.json', '--out', 'out');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /새 내역 3건을 썼습니다/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['bundle.json', 'out']);
});

/* ---------- xlsx_to_json.py ---------- */
const PY = has('python3', ['--version']) ? 'python3' : null;
// 사용자 site-packages 의 openpyxl 도 보이도록 -I 없이 (테스트가 직접 만든 파일만 읽는다)
const OPENPYXL = PY && has(PY, ['-c', 'import openpyxl']);

test.runIf(PY)('xlsx_to_json: 시각이 없으면 날짜만 쓰고, 문자열의 시각은 살리고, 오류에 행 번호를 붙인다', () => {
  const code = `
import sys, types, json, datetime as dt, runpy
sys.modules['openpyxl'] = types.ModuleType('openpyxl')
ns = runpy.run_path('tools/xlsx_to_json.py', run_name='xlsx_test')
f, key = ns['fmt_date'], ns['id_date']
vals = [dt.datetime(2026, 12, 17, 0, 0), dt.datetime(2026, 12, 17, 13, 5), dt.date(2026, 12, 17), '2026-12-17',
        '2026.12.7 08:30', '2026/1/2 00:00', '2026-12-17T13:05:59', '2026-12-17 (수)']
out = [[f(v, 'w'), key(v, f(v, 'w'))] for v in vals]
errs = []
for bad in ['17/12/2026', '2026-13-01', '2026-12-17 25:00', None]:
    try:
        f(bad, '데이터!7행')
        errs.append('통과: ' + repr(bad))
    except ValueError as e:
        errs.append(str(e))
print(json.dumps({'out': out, 'errs': errs}, ensure_ascii=False))
`;
  const r = spawnSync(PY, ['-I', '-c', code], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(r.stdout);
  // [저장할 날짜, id 계산용 예전 형식] — id 가 예전 변환과 같아야 다시 가져와도 중복되지 않는다
  assert.deepEqual(res.out, [
    ['2026-12-17', '2026-12-17 00:00'],
    ['2026-12-17 13:05', '2026-12-17 13:05'],
    ['2026-12-17', '2026-12-17 00:00'],
    ['2026-12-17', '2026-12-17 00:00'],
    ['2026-12-07 08:30', '2026-12-07 00:00'],
    ['2026-01-02', '2026-01-02 00:00'],
    ['2026-12-17 13:05', '2026-12-17 00:00'],
    ['2026-12-17', '2026-12-17 00:00'],
  ]);
  assert.equal(res.errs.length, 4);
  for (const e of res.errs) assert.match(e, /^데이터!7행: 날짜/);
});

test.runIf(PY && has('git', ['--version']))('xlsx_to_json: 공개 저장소 안에서는 .gitignore 된 곳에만 쓴다', () => {
  const repo = tmpDir('pyrepo');
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'import/\n');
  const code = `
import sys, os, types, json, runpy
sys.modules['openpyxl'] = types.ModuleType('openpyxl')
f = runpy.run_path('tools/xlsx_to_json.py', run_name='xlsx_test')['unignored']
repo, outside, root = sys.argv[1], sys.argv[2], os.getcwd()
print(json.dumps([
    f([os.path.join(repo, 'import', 'bundle.json'), os.path.join(repo, 'import', 'hidden.json')], repo),
    f([os.path.join(repo, 'out', 'bundle.json'), os.path.join(repo, 'out', 'hidden.json')], repo),
    f([os.path.join(outside, 'bundle.json')], repo),
    f([os.path.join(root, 'src', 'bundle.json'), os.path.join(root, 'src', 'x.txt')]),  # 도구가 든 이 저장소 (만들지 않은 경로)
]))
`;
  const r = spawnSync(PY, ['-I', '-c', code, repo, tmpDir('pyout')], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [[], ['out/bundle.json', 'out/hidden.json'], [], ['src/x.txt']]);
});

test.runIf(OPENPYXL)('xlsx_to_json: 엑셀 → bundle.json·hidden.json (날짜만 있는 줄에 00:00 없음, id 는 예전과 같음)', () => {
  const dir = tmpDir('xlsx');
  const make = `
import sys, datetime as dt, openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws.title = '분류'
ws['A1'], ws['A2'], ws['A3'] = '1. Food', '식품', '외식'
d = wb.create_sheet('데이터')
d.append(['날짜', '비용', '분류', '정렬', '내역', '상세 내역'])
for row in sys.argv[2:]:  # '@' 로 시작하면 엑셀 날짜 칸, 아니면 글자 칸
    date, amount, sub, detail = row.split('|')
    when = dt.datetime.fromisoformat(date[1:]) if date.startswith('@') else date
    d.append([when, int(amount), '1. Food', 1, sub, detail])
h = wb.create_sheet('비밀')
h.append(['날짜', '비용', '내역', '상세 내역'])
h.append([dt.date(2026, 12, 19), 5000, '선물', '[가게] 물건'])
wb.save(sys.argv[1])
`;
  const xlsx = path.join(dir, 'book.xlsx');
  const mk = spawnSync(PY, ['-c', make, xlsx, '@2026-12-17T00:00|1000|식품|[마트] 우유', '@2026-12-17T13:05|2500|외식|점심', '2026.12.18 08:30|3000|식품|'], { encoding: 'utf8' });
  assert.equal(mk.status, 0, mk.stderr);
  const out = path.join(dir, 'import');
  const r = spawnSync(PY, [path.join(ROOT, 'tools/xlsx_to_json.py'), xlsx, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const sha = (p, key) => p + createHash('sha1').update(key, 'utf8').digest('hex').slice(0, 10);
  const bundle = JSON.parse(fs.readFileSync(path.join(out, 'bundle.json'), 'utf8'));
  assert.deepEqual(bundle.txs, [
    { id: sha('x', '2026-12-17 00:00|1000|식품|마트|우유'), date: '2026-12-17', cat: '식품', amount: 1000, store: '마트', item: '우유' },
    { id: sha('x', '2026-12-17 13:05|2500|외식|None|점심'), date: '2026-12-17 13:05', cat: '외식', amount: 2500, item: '점심' },
    { id: sha('x', '2026-12-18 00:00|3000|식품|None|None'), date: '2026-12-18 08:30', cat: '식품', amount: 3000 },
  ]);
  const hidden = JSON.parse(fs.readFileSync(path.join(out, 'hidden.json'), 'utf8'));
  assert.deepEqual(hidden.txs, [
    { id: sha('h', '2026-12-19 00:00|5000|가게|물건'), date: '2026-12-19', hidden: true, cat: '온라인', amount: 5000, store: '가게', item: '물건' },
  ]);

  // 날짜를 읽지 못하면 몇 번째 줄인지 알려 준다
  const bad = path.join(dir, 'bad.xlsx');
  assert.equal(spawnSync(PY, ['-c', make, bad, '@2026-12-17T00:00|1000|식품|', '어제|2000|식품|'], { encoding: 'utf8' }).status, 0);
  const r2 = spawnSync(PY, [path.join(ROOT, 'tools/xlsx_to_json.py'), bad, '--out', path.join(dir, 'bad')], { encoding: 'utf8' });
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /데이터!3행: 날짜/);
});

/* ---------- 배포본 CSP ---------- */
const directives = (csp) => Object.fromEntries(
  csp.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k, v]),
);
// 토큰을 가진 페이지라 통신은 api.github.com(데이터)으로만, 스크립트는 빌드에 든 것만
function assertCsp(csp) {
  const d = directives(csp);
  assert.deepEqual(d['connect-src'], ["'self'", 'https://api.github.com']);
  assert.deepEqual(d['img-src'], ["'self'", 'data:']);
  assert.deepEqual(d['script-src'], ["'self'"]);
  assert.deepEqual(d['default-src'], ["'self'"]);
  assert.deepEqual(d['object-src'], ["'none'"]);
}

test('csp: vite.config.ts 의 CSP 는 api.github.com 밖으로 통신하지 않는다', () => {
  // 설정 파일을 불러오면 플러그인이 실행되므로 글자로만 읽는다
  const src = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
  const m = /const CSP = \[([\s\S]*?)\]\.join\('; '\)/.exec(src);
  assert.ok(m, 'vite.config.ts 에서 CSP 목록을 찾지 못했습니다');
  assertCsp([...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('; '));
});

// CI 에서 npm run build 다음에 CHECK_DIST=1 로 돌린다 (로컬의 dist/ 는 오래됐을 수 있어 평소에는 건너뜀).
// CHECK_DIST 에 폴더를 주면 그 빌드를 본다.
const DIST = process.env.CHECK_DIST && path.resolve(ROOT, process.env.CHECK_DIST === '1' ? 'dist' : process.env.CHECK_DIST);
test.runIf(DIST)('csp: 배포본 dist/index.html 에 CSP 가 맨 앞에 있고 외부 스크립트·스타일이 없다', () => {
  const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  const metas = html.match(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi) || [];
  assert.equal(metas.length, 1, 'CSP meta 태그가 하나 있어야 합니다');
  const content = /\bcontent="([^"]*)"/.exec(metas[0])?.[1] ?? '';
  assertCsp(content.replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  assert.ok(html.indexOf(metas[0]) < html.search(/<(script|link)\b/i), 'CSP 는 다른 리소스보다 먼저 와야 합니다');
  for (const [, url] of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]*)"/gi)) {
    assert.ok(!/^([a-z][\w+.-]*:|\/\/)/i.test(url), `외부 리소스: ${url}`);
  }
});

/* ---------- 공개 저장소에 개인 데이터가 없는지 ---------- */
// .gitignore 와 같은 기준. 여기에 걸리는 파일은 데이터 저장소(비공개)나 import/ 에 두세요.
const PRIVATE_PATH = new RegExp([
  String.raw`(^|/)(data|import|statements|mail)/`,
  String.raw`명세서|(^|/)[^/]*statement[^/]*\.htm[^/]*$`, // HTML 보안메일 명세서 (index.html 은 아님)
  String.raw`(^|/)(config|bundle[^/]*|hidden[^/]*)\.json$|\.local\.json$`,
  String.raw`(^|/)tx/[^/]+\.json$`,
  String.raw`\.(csv|tsv|pdf|ofx|qfx|qif|xlsx|xls|xlsm|xlsb|ods|eml|mbox|msg|mht|mhtml|har|zip|pem|key|p12)$`,
  String.raw`(^|/)\.env($|\.)`,
  String.raw`(^|/)[^/]*token[^/]*\.(json|txt)$|\.token$`,
  String.raw`(^|/)(credentials|client_secret)[^/]*\.json$`,
].join('|'), 'i');
const tracked = () => {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
};

test.runIf(tracked())('repo: 개인 데이터로 보이는 파일이 커밋되어 있지 않다', () => {
  const files = tracked();
  assert.ok(files.length > 10);
  assert.deepEqual(files.filter((f) => PRIVATE_PATH.test(f)), [], '개인 데이터로 보이는 파일이 커밋되어 있습니다');
  for (const f of files.filter((f) => f.endsWith('.json'))) {
    if (!fs.existsSync(path.join(ROOT, f))) continue;
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(text, /"(enc|vault)"\s*:/, `${f} 에 감춘 내역 암호문(enc)이나 금고(vault)가 있습니다`);
  }
  assert.ok(PRIVATE_PATH.test('tx/2026.json') && PRIVATE_PATH.test('out/config.json') && PRIVATE_PATH.test('.env.local'));
  assert.ok(!PRIVATE_PATH.test('src/features/tx/Sheet.tsx') && !PRIVATE_PATH.test('package.json') && !PRIVATE_PATH.test('tsconfig.json'));
});

/* ---------- wave 6 ---------- */
test.runIf(has('git', ['--version']))('.gitignore: HTML 보안메일 명세서·저장한 메일(.mht·.msg·mail/)은 올라가지 않고, 앱의 index.html 은 올라간다 (agent-6)', () => {
  const ignored = (p) => spawnSync('git', ['check-ignore', '-q', '--no-index', p], { cwd: ROOT }).status === 0;
  const priv = ['현대카드_이용대금명세서_202612.html', '신한카드 명세서.htm', 'statement.html', 'Card_Statement_202612.htm', 'attachments/statement.html',
    'x.mhtml', 'hyundaicard_202612.mht', 'mail/2026-12-16.msg', 'mail/forwarded-sms.txt', 'mail/messages.json'];
  for (const p of priv) {
    assert.ok(ignored(p), `.gitignore: ${p}`);
    assert.ok(PRIVATE_PATH.test(p), `PRIVATE_PATH: ${p}`);
  }
  for (const p of ['index.html', 'src/lib/statement.ts', 'tools/check_data.ts', 'src/features/tx/Sheet.tsx']) {
    assert.ok(!ignored(p), `.gitignore: ${p}`);
    assert.ok(!PRIVATE_PATH.test(p), `PRIVATE_PATH: ${p}`);
  }
});

test('package-lock.json: 루트의 engines 가 package.json 과 같다', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.deepEqual(lock.packages[''].engines, pkg.engines);
});
