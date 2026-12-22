// @ts-nocheck — 설정 › 감춘 내역 › 암호 변경 (wave 5: core-1): 창의 안내 문구, 바꾸지 못한 까닭을 창에 보이기, 바꾸는 중에 창을 닫으면 결과를 알림으로.
// 대화상자·알림은 가짜로 바꾸고 changeVaultPassword 의 흐름만 본다 (암호 변경 자체는 sync.test.ts)
import { test, vi, beforeEach } from 'vitest';
import assert from 'node:assert/strict';

const passwords = []; // 암호 창에 차례로 넣을 암호 (함수면 그 창을 닫는다: 취소)
const passwordErrors = []; // 암호 창이 보인 오류
const opened = []; // 열린 암호 창의 옵션
vi.mock('../src/components/ui/Modal.tsx', async (orig) => ({
  ...(await orig()),
  // 진짜 창처럼: onSubmit 이 실패하면 오류를 보이고 다음 암호를 받는다. 넣을 암호가 없으면 닫는다(취소)
  askPassword: vi.fn(async (o) => {
    opened.push(o);
    while (passwords.length) {
      const p = passwords.shift();
      if (typeof p === 'function') { p(o); return undefined; } // 바꾸는 중에 닫기
      try { await o.onSubmit?.(p); return p; } catch (e) { passwordErrors.push(e.message); }
    }
    return undefined;
  }),
}));
vi.mock('../src/components/ui/Toast.tsx', async (orig) => ({ ...(await orig()), toast: vi.fn() }));

const { changeVaultPassword, passwordChangeNote } = await import('../src/features/settings/Settings.tsx');
const { store } = await import('../src/lib/store.ts');
const { toast } = await import('../src/components/ui/Toast.tsx');
const { askPassword } = await import('../src/components/ui/Modal.tsx');

const REPO = { owner: 'me', repo: 'data', branch: 'main', prefix: '' };
const UPLOAD = '바꾼 암호를 저장소에 올리지 못해 바꾸지 않았어요: GitHub 서버 오류 503';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast).mockClear();
  passwords.length = 0;
  passwordErrors.length = 0;
  opened.length = 0;
  store.mode = 'local';
  store.remote = null;
  store.baseRepo = null;
});

test('암호 변경 안내: GitHub 모드는 먼저 동기화하고 저장소에 올려야 바뀐다고, 로컬 모드에서 전에 연결한 저장소가 있으면 먼저 다시 연결하라고', () => {
  assert.match(passwordChangeNote('github', null), /먼저 동기화한 뒤 .*저장소에 올려요\. 올리지 못하면 암호를 바꾸지 않아요/);
  assert.equal(passwordChangeNote('local', null), '모든 감춘 내역을 새 암호로 다시 암호화합니다.');
  const note = passwordChangeNote('local', REPO);
  assert.match(note, /^전에 연결한 me\/data에 다시 연결해 동기화한 뒤 암호를 바꾸세요\./);
  assert.match(note, /다른 기기가 올린 감춘 내역/);
  assert.equal(passwordChangeNote('local', { ...REPO, prefix: 'ledger/' }).startsWith('전에 연결한 me/data에'), true);
});

test('암호 변경 창: 로컬 모드에서 전에 연결한 저장소를 기억하면 그 안내를 보이고, 바꾸려 하면 저장소의 거절을 창에 보인다', async () => {
  store.remote = { commit: 'c', tree: 't', files: {} };
  store.baseRepo = REPO;
  const change = vi.spyOn(store, 'changePassword');
  vi.spyOn(store, 'sealKey').mockReturnValue({}); // 잠금 해제됨
  passwords.push('new-pass');
  await changeVaultPassword();
  assert.match(opened[0].message, /^전에 연결한 me\/data에 다시 연결해/);
  assert.equal(change.mock.calls.length, 1);
  assert.deepEqual(passwordErrors, ['저장소에 다시 연결해 동기화한 뒤 암호를 바꾸세요']);
  assert.equal(vi.mocked(toast).mock.calls.length, 0, '바꿨다고 알리지 않는다');
});

test('암호 변경 창: 새 암호를 저장소에 올리지 못하면 그 까닭을 창에 보이고, 다시 하면 바꾼다', async () => {
  store.mode = 'github';
  const change = vi.spyOn(store, 'changePassword').mockRejectedValueOnce(new Error(UPLOAD)).mockResolvedValueOnce();
  passwords.push('new-pass', 'new-pass');
  await changeVaultPassword();
  assert.match(opened[0].message, /저장소에 올려요/);
  assert.deepEqual(change.mock.calls, [['new-pass'], ['new-pass']]);
  assert.deepEqual(passwordErrors, [UPLOAD]);
  assert.deepEqual(vi.mocked(toast).mock.calls, [['암호를 변경했습니다']]);
});

test('암호 변경 창: 바꾸는 중에 창을 닫아도 끝나면 결과를 알린다 (바꿨는지, 못 바꿨으면 그 까닭)', async () => {
  store.mode = 'github';
  let fail;
  vi.spyOn(store, 'changePassword').mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error(UPLOAD)); }));
  passwords.push((o) => { o.onSubmit('new-pass').catch(() => {}); }); // 제출하고 끝나기 전에 닫는다
  await changeVaultPassword();
  assert.equal(vi.mocked(toast).mock.calls.length, 0);
  fail();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(vi.mocked(toast).mock.calls, [[UPLOAD, 'error']]);

  vi.mocked(toast).mockClear();
  let done;
  vi.spyOn(store, 'changePassword').mockImplementation(() => new Promise((resolve) => { done = resolve; }));
  passwords.push((o) => { o.onSubmit('new-pass'); });
  await changeVaultPassword();
  done();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(vi.mocked(toast).mock.calls, [['암호를 변경했습니다']]);
});

test('암호 변경 창: 바꾸는 중에 닫은 창이 닫히는 사이(애니메이션)에 끝나도 결과를 알린다 — 열린 창이 보인 오류는 다시 알리지 않는다', async () => {
  store.mode = 'github';
  const outcome = (fail) => vi.spyOn(store, 'changePassword').mockImplementation(async () => { if (fail) throw new Error(UPLOAD); });
  // 진짜 창처럼: 닫히는 중에 끝나면 성공해도 close(pw) 는 무시되고(처음 값), 오류는 닫히는 창에 그려진다 → askPassword 는 undefined
  const closing = (dialog) => vi.mocked(askPassword).mockImplementationOnce(async (o) => {
    opened.push(o);
    await o.onSubmit('new-pass', dialog).catch(() => {});
    return undefined;
  });
  const calls = () => vi.mocked(toast).mock.calls;

  outcome(false);
  closing(undefined); // 창이 열려 있는지 알리지 않아도 성공은 알 수 있다
  await changeVaultPassword();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls(), [['암호를 변경했습니다']]);

  vi.mocked(toast).mockClear();
  outcome(true);
  closing({ open: () => false }); // 오류가 왔을 때 창은 이미 닫히는 중
  await changeVaultPassword();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls(), [[UPLOAD, 'error']]);

  vi.mocked(toast).mockClear();
  outcome(true);
  closing({ open: () => true }); // 열린 창이 오류를 보였고, 그 뒤에 닫았다
  await changeVaultPassword();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls(), []);
});
