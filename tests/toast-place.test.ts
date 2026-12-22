// 알림(토스트) 자리: 폰에서 대화상자(아래에서 올라오는 시트)가 열려 있으면 위쪽에 띄워 입력 칸·버튼을 가리지 않는다 (Risk D)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toastSpot, viewportClass, toastTitleClass } from '../src/components/ui/Toast.tsx';

test('toastSpot: 좁은 화면 + 대화상자 → 위, 아니면 아래 (+ 버튼이 있으면 그 위)', () => {
  assert.equal(toastSpot({ overlay: true, narrow: true, aboveFab: true }), 'top');
  assert.equal(toastSpot({ overlay: true, narrow: true, aboveFab: false }), 'top');
  assert.equal(toastSpot({ overlay: true, narrow: false, aboveFab: false }), 'bottom', '넓은 화면의 대화상자는 가운데라 아래 알림이 가리지 않는다');
  assert.equal(toastSpot({ overlay: false, narrow: true, aboveFab: true }), 'above-fab');
  assert.equal(toastSpot({ overlay: false, narrow: true, aboveFab: false }), 'bottom');
});

test('viewportClass: 위쪽 알림은 노치·상태 표시줄(safe-area-inset-top) 아래, 아래쪽은 탭바·홈 표시줄 위', () => {
  assert.match(viewportClass('top'), /top-\[calc\([^)]*env\(safe-area-inset-top\)\)\]/);
  assert.doesNotMatch(viewportClass('top'), /\bbottom-\[/);
  assert.match(viewportClass('bottom'), /bottom-\[calc\(76px\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(viewportClass('above-fab'), /bottom-\[calc\(140px\+env\(safe-area-inset-bottom\)\)\]/);
});

test('위쪽 알림은 시트 머리줄 오른쪽의 닫기(X)를 가리지 않는다', () => {
  // 거의 전체 높이인 시트(편집 창·config.json)는 머리줄이 화면 위쪽에 있다.
  // 닫기는 시트 오른쪽 끝에서 12px 안쪽의 36px 버튼(px-5, -mr-2, size-9)이라 오른쪽 48px 너머를 비운다.
  const cls = viewportClass('top');
  assert.match(cls, /(?:^|\s)right-\[3\.75rem\](?:\s|$)/);
  assert.doesNotMatch(cls, /(?:^|\s)right-4(?:\s|$)/);
  const modal = readFileSync(new URL('../src/components/ui/Modal.tsx', import.meta.url), 'utf8');
  assert.match(modal, /<IconButton icon="x" label="닫기"[^\n]*className="-mr-2"/);
  assert.match(modal, /<header className="[^"]*\bpx-5\b/);
});

test('위쪽 알림의 제목은 두 줄까지 (좁아진 알림이 길게 늘어나 시트의 칸·버튼을 가리지 않게, ui-2)', () => {
  assert.match(toastTitleClass('top'), /(?:^|\s)line-clamp-2(?:\s|$)/);
  assert.doesNotMatch(toastTitleClass('bottom'), /line-clamp/);
  assert.doesNotMatch(toastTitleClass('above-fab'), /line-clamp/);
  for (const spot of ['top', 'bottom', 'above-fab'] as const) assert.match(toastTitleClass(spot), /(?:^|\s)min-w-0 flex-1(?:\s|$)/, spot);
  // 잘린 글도 DOM 에는 그대로 있어 알림의 접근성 이름(aria-labelledby → 제목)은 전체 글이다. 제목 칸은 이 함수의 클래스를 쓴다
  const src = readFileSync(new URL('../src/components/ui/Toast.tsx', import.meta.url), 'utf8');
  assert.match(src, /<Toast\.Title className=\{toastTitleClass\(spot\)\} \/>/);
});

test('폰 시트는 노치·상태 표시줄(safe-area-inset-top) 아래에서 멈춘다', () => {
  const modal = readFileSync(new URL('../src/components/ui/Modal.tsx', import.meta.url), 'utf8');
  assert.match(modal, /max-h-\[calc\(100dvh-1rem-env\(safe-area-inset-top\)\)\]/);
});

test('Toaster 는 열린 대화상자를 구독한다 (useHasOverlay)', () => {
  const src = readFileSync(new URL('../src/components/ui/Toast.tsx', import.meta.url), 'utf8');
  assert.match(src, /useHasOverlay\(\)/);
  const ov = readFileSync(new URL('../src/components/ui/overlay.tsx', import.meta.url), 'utf8');
  assert.match(ov, /export const useHasOverlay = \(\) => useSyncExternalStore\(subscribe, hasOverlay/);
});
