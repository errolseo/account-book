// 화면 설정(UI) 저장 (src/state/hooks.ts): 내역 유형 필터는 저장하지 않는다 (C10)
// 지난번에 '수입'만 보다가 닫으면 다음에 열 때 내역 대부분이 안 보이는데, 그 까닭이 화면에 잘 드러나지 않는다
import { test, vi, afterEach } from 'vitest';
import assert from 'node:assert/strict';

function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); },
  };
}
const fakeDocument = () => ({ documentElement: { dataset: {} as Record<string, string> }, querySelectorAll: () => [] });

afterEach(() => { vi.unstubAllGlobals(); });

test('UI 설정: 내역 유형(txType)은 열 때 늘 전체, 바꿔도 저장하지 않는다. 테마·보기 방식은 그대로 저장 (C10)', async () => {
  const ls = fakeStorage({ 'ab:ui': JSON.stringify({ theme: 'dark', txView: 'sheet', txType: 'income' }) });
  vi.stubGlobal('localStorage', ls);
  vi.stubGlobal('document', fakeDocument());
  vi.resetModules();
  const { getUI, setUI } = await import('../src/state/hooks.ts');
  assert.equal(getUI().txType, 'all', '예전에 저장된 유형 필터는 쓰지 않는다');
  assert.equal(getUI().theme, 'dark');
  assert.equal(getUI().txView, 'sheet');
  setUI({ txType: 'transfer' });
  assert.equal(getUI().txType, 'transfer', '지금 보는 동안은 그대로');
  const saved = JSON.parse(ls.getItem('ab:ui')!);
  assert.ok(!('txType' in saved), `저장하지 않는다: ${JSON.stringify(saved)}`);
  assert.equal(saved.theme, 'dark');
  assert.equal(saved.txView, 'sheet');
});
