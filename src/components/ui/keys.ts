// 단축키 판정. 글자를 입력하는 중에는 쓰지 않고, 자판(한글·영문)·대소문자와 무관하게 물리 키(e.code)로 본다.

export interface KeyLike {
  code: string;
  key?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target?: unknown;
}

/** 키를 글자 입력에 쓰는 곳: 입력칸, 선택 상자, 목록·메뉴, 대화상자 안 */
const TYPING = 'input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=listbox],[role=menu],[role=dialog]';

export function isTypingTarget(el: unknown): boolean {
  const closest = (el as Element | null)?.closest;
  return typeof closest === 'function' && !!closest.call(el, TYPING);
}

/**
 * code('KeyN' 처럼 물리 키 이름)가 눌렸는지. Shift·CapsLock·한글 입력 상태와 상관없이 같은 키면 참.
 * Ctrl·Cmd·Alt 조합, 길게 눌러 반복, 한글 조합 중, 입력칸 안이면 거짓.
 */
export function isShortcut(e: KeyLike, code: string): boolean {
  return e.code === code && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !e.isComposing && !e.defaultPrevented && !isTypingTarget(e.target);
}
