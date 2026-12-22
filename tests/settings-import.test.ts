// @ts-nocheck — 설정 › 가져오기: 다른 암호로 암호화된 감춘 내역이 든 백업 (암호를 바꾸기 전의 백업) (core-7)
// 예전에는 오류 알림만 보이고 보통 내역까지 아무것도 가져오지 못했다.
// 대화상자·알림·잠금 해제는 가짜로 바꾸고 importData 의 흐름만 본다.
import { test, vi, beforeEach } from 'vitest';
import assert from 'node:assert/strict';

const picks = []; // 고르기 창(ForeignDialog)에서 고를 것을 차례로
const passwords = []; // 암호 창에 차례로 넣을 암호
const passwordErrors = []; // 암호 창이 보인 오류
vi.mock('../src/components/ui/overlay.tsx', async (orig) => ({ ...(await orig()), openOverlay: vi.fn(async () => picks.shift()) }));
vi.mock('../src/components/ui/Modal.tsx', async (orig) => ({
  ...(await orig()),
  // 진짜 창처럼: onSubmit 이 실패하면 오류를 보이고 다음 암호를 받는다. 넣을 암호가 없으면 닫는다(취소)
  askPassword: vi.fn(async (o) => {
    while (passwords.length) {
      const p = passwords.shift();
      try { await o.onSubmit?.(p); return p; } catch (e) { passwordErrors.push(e.message); }
    }
    return undefined;
  }),
}));
vi.mock('../src/components/ui/Toast.tsx', async (orig) => ({ ...(await orig()), toast: vi.fn() }));
vi.mock('../src/actions.ts', async (orig) => ({ ...(await orig()), unlock: vi.fn(async () => true), setupVault: vi.fn(async () => true) }));

const { importData } = await import('../src/features/settings/Settings.tsx');
const { store, VaultMismatchError } = await import('../src/lib/store.ts');
const { toast } = await import('../src/components/ui/Toast.tsx');
const { openOverlay } = await import('../src/components/ui/overlay.tsx');
const { unlock } = await import('../src/actions.ts');

const lastToast = () => toast.mock.calls.at(-1);
/** importBundle 가짜: 옵션을 적어 두고, 백업 암호(old-pass)나 skipHidden 이 아니면 다른 암호 오류 */
function fakeImport(first = () => new VaultMismatchError(2)) {
  const calls = [];
  vi.spyOn(store, 'importBundle').mockImplementation(async (_obj, opts = {}) => {
    calls.push(opts);
    if (opts.skipHidden) return { count: 5, hidden: 0, skippedHidden: 2 };
    if (opts.password === 'old-pass') return { count: 5, hidden: 2 };
    if (opts.password) throw new Error('백업의 암호가 맞지 않습니다');
    throw first();
  });
  return calls;
}

beforeEach(() => {
  vi.restoreAllMocks();
  toast.mockClear();
  openOverlay.mockClear();
  unlock.mockClear();
  picks.length = 0;
  passwords.length = 0;
  passwordErrors.length = 0;
});

test('다른 암호의 백업 → ‘감춘 내역 빼고 가져오기’: 보통 내역은 가져오고 뺀 수를 알린다', async () => {
  const calls = fakeImport();
  picks.push('skip');
  await importData({ txs: [] });
  assert.deepEqual(calls, [{}, { skipHidden: true }]);
  assert.equal(openOverlay.mock.calls.length, 1, '고르기 창을 한 번 연다');
  assert.deepEqual(lastToast(), ['5건을 가져왔습니다 · 감춘 내역 2건은 뺐어요']);
});

test('다른 암호의 백업 → ‘백업할 때의 암호 입력’: 틀린 암호는 창에 오류로 남고, 맞으면 그 암호로 가져온다', async () => {
  const calls = fakeImport();
  picks.push('password');
  passwords.push('wrong', 'old-pass');
  await importData({ txs: [] });
  assert.deepEqual(calls, [{}, { password: 'wrong' }, { password: 'old-pass' }]);
  assert.deepEqual(passwordErrors, ['백업의 암호가 맞지 않습니다']);
  assert.equal(unlock.mock.calls.length, 1, '지금 암호로 다시 암호화하려고 먼저 잠금을 해제한다');
  assert.deepEqual(lastToast(), ['5건을 가져왔습니다 (감춘 내역 2건 암호화)']);
});

test('암호 창을 닫으면 다시 고르고, 고르기 창도 닫으면 아무것도 가져오지 않는다', async () => {
  const calls = fakeImport();
  picks.push('password', undefined);
  await importData({ txs: [] });
  assert.deepEqual(calls, [{}]);
  assert.equal(openOverlay.mock.calls.length, 2);
  assert.deepEqual(lastToast(), ['가져오기를 취소했습니다']);
});

test('금고 정보 없이 온 다른 암호문(일반 오류)도 감춘 내역을 빼고 가져올 수 있다', async () => {
  const calls = fakeImport(() => new Error('다른 암호로 암호화된 감춘 내역이 들어 있어 가져올 수 없습니다'));
  picks.push('skip');
  await importData({ txs: [] });
  assert.deepEqual(calls, [{}, { skipHidden: true }]);
  assert.deepEqual(lastToast(), ['5건을 가져왔습니다 · 감춘 내역 2건은 뺐어요']);
});

test('그 밖의 오류는 그대로 알린다', async () => {
  vi.spyOn(store, 'importBundle').mockRejectedValue(new Error('형식이 올바르지 않습니다'));
  await importData({});
  assert.equal(openOverlay.mock.calls.length, 0);
  assert.deepEqual(lastToast(), ['형식이 올바르지 않습니다', 'error']);
});
