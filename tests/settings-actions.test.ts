// 어디서나 쓰는 동작 (src/actions.ts): 위쪽 저장 상태 버튼이 고칠 곳으로 보내는지, 데모 시작이 겹치지 않는지
import { test, vi, beforeEach } from 'vitest';
import assert from 'node:assert/strict';

vi.mock('../src/state/hooks.ts', async (orig) => ({ ...(await orig<typeof import('../src/state/hooks.ts')>()), go: vi.fn(), setUI: vi.fn() }));
vi.mock('../src/components/ui/Modal.tsx', async (orig) => ({ ...(await orig<typeof import('../src/components/ui/Modal.tsx')>()), askPassword: vi.fn(async () => null) }));
vi.mock('../src/components/ui/Toast.tsx', async (orig) => ({ ...(await orig<typeof import('../src/components/ui/Toast.tsx')>()), toast: vi.fn() }));
vi.mock('../src/lib/demo.ts', async (orig) => ({ ...(await orig<typeof import('../src/lib/demo.ts')>()), makeDemo: vi.fn(async () => ({ config: {}, txs: [] })) }));

const { store } = await import('../src/lib/store.ts');
const { go } = await import('../src/state/hooks.ts');
const { askPassword } = await import('../src/components/ui/Modal.tsx');
const { syncNow, startDemo } = await import('../src/actions.ts');

const sync = vi.spyOn(store, 'sync').mockResolvedValue();
const enter = vi.spyOn(store, 'enterDemo').mockImplementation(() => {});
vi.spyOn(store, 'vault', 'get').mockReturnValue({} as never);

beforeEach(() => {
  vi.clearAllMocks();
  store.mode = 'github';
  store.needsToken = false;
  store.hold = null;
});

test('저장 상태 버튼: 평소에는 지금 동기화', () => {
  syncNow();
  assert.equal(sync.mock.calls.length, 1);
  assert.equal(vi.mocked(go).mock.calls.length, 0);
});

test('저장 상태 버튼: 토큰이 만료·잘못됐으면 다시 시도하지 않고 설정(토큰 바꾸기)으로', () => {
  store.needsToken = true;
  syncNow();
  assert.equal(sync.mock.calls.length, 0);
  assert.deepEqual(vi.mocked(go).mock.calls, [['#/settings']]);
});

test('저장 상태 버튼: 로컬 모드면 설정(저장소 연결)으로', () => {
  store.mode = 'local';
  syncNow();
  assert.equal(sync.mock.calls.length, 0);
  assert.deepEqual(vi.mocked(go).mock.calls, [['#/settings']]);
});

test('저장 상태 버튼: 다른 기기에서 암호를 바꿔 멈췄으면(hold) 새 암호를 묻는다', () => {
  store.hold = { vault: {} as never, ids: ['a'] };
  syncNow();
  assert.equal(sync.mock.calls.length, 0);
  const [opts] = vi.mocked(askPassword).mock.calls[0];
  assert.equal(opts.title, '새 암호로 감춘 내역 열기');
  assert.match(String(opts.message), /다른 기기에서 감춘 내역 암호를 바꿨어요/);
});

test('잠금 해제 문구: hold 가 아니면 예전 그대로', async () => {
  const { unlock } = await import('../src/actions.ts');
  await unlock();
  assert.equal(vi.mocked(askPassword).mock.calls[0][0].title, '감춘 내역 확인');
});

test('데모 시작: 두 번 눌러도 한 번만, 데모 중에는 아무것도 안 한다', async () => {
  await Promise.all([startDemo(), startDemo()]);
  assert.equal(enter.mock.calls.length, 1);
  assert.deepEqual(vi.mocked(go).mock.calls, [['#/dashboard']]);
  store.mode = 'demo';
  await startDemo();
  assert.equal(enter.mock.calls.length, 1);
});
