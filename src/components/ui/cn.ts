import { twMerge } from 'tailwind-merge';

/**
 * 조건부 클래스 이어 붙이기. 겹치는 Tailwind 클래스는 뒤의 것이 이긴다
 * (예: 기본 w-full 에 호출하는 쪽이 w-28 을 주면 w-28).
 */
export function cn(...parts: Array<string | false | null | undefined | 0>) {
  return twMerge(parts.filter(Boolean).join(' '));
}

/** 분류 색 슬롯(0~8) → CSS 색 */
export const catColor = (n: number | undefined | null) => `var(--c${n ?? 0})`;
