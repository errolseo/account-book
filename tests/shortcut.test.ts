// 단축키 N (새 내역): 대소문자·CapsLock·한글 입력기와 무관하게, 글자 입력 중이나 Ctrl·Cmd·Alt 조합에서는 무시
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { isShortcut, isTypingTarget, type KeyLike } from '../src/components/ui/keys.ts';

/** closest(selector) 로 '입력칸 안인지' 답하는 가짜 요소 */
const el = (typing: boolean) => ({ closest: () => (typing ? {} : null) });
const key = (over: Partial<KeyLike> = {}): KeyLike => ({ code: 'KeyN', key: 'n', ctrlKey: false, metaKey: false, altKey: false, target: el(false), ...over });

test('shortcut: 물리 키 N 이면 자판·대소문자와 무관', () => {
  assert.equal(isShortcut(key(), 'KeyN'), true);
  assert.equal(isShortcut(key({ key: 'N', shiftKey: true }), 'KeyN'), true, 'Shift');
  assert.equal(isShortcut(key({ key: 'N' }), 'KeyN'), true, 'CapsLock');
  assert.equal(isShortcut(key({ key: 'ㅜ' }), 'KeyN'), true, '한글 2벌식 (ㅜ)');
  assert.equal(isShortcut(key({ code: 'KeyB', key: 'n' }), 'KeyN'), false, '다른 배열(드보락 등)에서 n 글자가 나는 다른 키');
});

test('shortcut: 조합키·반복·입력 중이면 무시', () => {
  assert.equal(isShortcut(key({ ctrlKey: true }), 'KeyN'), false);
  assert.equal(isShortcut(key({ metaKey: true }), 'KeyN'), false, 'Cmd+N (새 창)');
  assert.equal(isShortcut(key({ altKey: true }), 'KeyN'), false);
  assert.equal(isShortcut(key({ repeat: true }), 'KeyN'), false, '길게 누름');
  assert.equal(isShortcut(key({ isComposing: true }), 'KeyN'), false, '한글 조합 중');
  assert.equal(isShortcut(key({ defaultPrevented: true }), 'KeyN'), false);
  assert.equal(isShortcut(key({ target: el(true) }), 'KeyN'), false, '입력칸·선택 상자 안');
});

test('shortcut: isTypingTarget 은 closest 가 없는 대상(문서·창)도 견딘다', () => {
  assert.equal(isTypingTarget(null), false);
  assert.equal(isTypingTarget({}), false);
  assert.equal(isTypingTarget(el(true)), true);
  assert.equal(isTypingTarget(el(false)), false);
});
