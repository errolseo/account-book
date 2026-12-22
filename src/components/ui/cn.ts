import { twMerge } from 'tailwind-merge';

/**
 * 조건부 클래스 이어 붙이기. 겹치는 Tailwind 클래스는 뒤의 것이 이긴다
 * (예: 기본 w-full 에 호출하는 쪽이 w-28 을 주면 w-28).
 */
export function cn(...parts: Array<string | false | null | undefined | 0>) {
  return twMerge(parts.filter(Boolean).join(' '));
}

/** 분류 색: 팔레트 번호(0~17, 라이트·다크 테마마다 맞춘 색 --c0~--c17) 또는 직접 고른 '#rrggbb' */
export type CatColor = number | string;

/** 색 고르기 창의 팔레트. 색상환 순서로 9개씩 두 줄 (번호는 config.json 에 저장되는 값) */
export const CAT_PALETTE: ReadonlyArray<{ n: number; name: string }> = [
  { n: 8, name: '빨강' }, { n: 2, name: '주황' }, { n: 4, name: '노랑' }, { n: 16, name: '올리브' }, { n: 9, name: '연두' },
  { n: 6, name: '초록' }, { n: 3, name: '청록' }, { n: 10, name: '하늘' }, { n: 1, name: '파랑' },
  { n: 11, name: '남색' }, { n: 12, name: '남보라' }, { n: 7, name: '보라' }, { n: 13, name: '자주' }, { n: 5, name: '분홍' },
  { n: 15, name: '와인' }, { n: 14, name: '갈색' }, { n: 17, name: '청회색' }, { n: 0, name: '회색' },
];
const PALETTE_SIZE = 18;
/** 새 대분류에 자동으로 줄 색의 순서: 서로 잘 구별되는 것부터 (회색 0 은 다 쓴 뒤) */
const AUTO_ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 10, 9, 13, 11, 15, 12, 14, 16, 17];

/** '#abc'·'#AABBCC' → '#aabbcc'. '#' 로 시작하는 3·6자리 색 코드가 아니면 null */
export function normHex(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
  if (!m) return null;
  const h = m[1].toLowerCase();
  return '#' + (h.length === 3 ? [...h].map((x) => x + x).join('') : h);
}
/** 팔레트 번호 (숫자 또는 숫자 글자). 팔레트 밖·알 수 없는 값은 회색 0 */
export function paletteIndex(c: unknown): number {
  const n = typeof c === 'number' ? c : typeof c === 'string' && /^\d+$/.test(c.trim()) ? Number(c) : NaN;
  return Number.isInteger(n) && n >= 0 && n < PALETTE_SIZE ? n : 0;
}
/** 같은 색인지 비교하는 키 ('#aabbcc' 또는 'p3') */
export const colorKey = (c: unknown) => normHex(c) ?? `p${paletteIndex(c)}`;
/** 분류 색 → CSS 색 */
export const catColor = (c: CatColor | undefined | null) => normHex(c) ?? `var(--c${paletteIndex(c)})`;
/** 아직 다른 분류가 쓰지 않는 팔레트 색 (다 쓰였으면 회색) */
export function nextCatColor(used: Iterable<unknown>): number {
  const taken = new Set([...used].map(colorKey));
  return AUTO_ORDER.find((n) => !taken.has(colorKey(n))) ?? 0;
}
