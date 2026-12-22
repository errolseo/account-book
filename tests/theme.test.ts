// 색 토큰 (src/index.css): 알림(토스트)·주 버튼 hover 의 글자 대비, 모달 배경, 두 다크 블록이 같은지
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

/** 선택자 바로 뒤 { … } 안의 --변수: 값 */
function block(selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `${selector} 블록이 없습니다`);
  const body = css.slice(at + selector.length + 2, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
const light = block(':root');
const darkMedia = block(':root:where(:not([data-theme="light"]))');
const darkAttr = block(':root[data-theme="dark"]');
const themes = { light, dark: { ...light, ...darkAttr } };

/** WCAG 2 대비 (#rgb, #rrggbb) */
function contrast(a: string | undefined, b: string | undefined) {
  const lum = (hex: string | undefined) => {
    assert.match(hex ?? '(없음)', /^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    const h = hex!.replace('#', '');
    const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
    const [r, g, bl] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** #rrggbb 인지, 색상(hue, 도) */
const hex = (v: string) => /^#[0-9a-f]{6}$/i.test(v);
const hue = (v: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  return mx === b ? 60 * ((r - g) / d) + 240 : mx === g ? 60 * ((b - r) / d) + 120 : (60 * ((g - b) / d) + 360) % 360;
};

test('theme: 시스템 다크와 설정 다크 블록은 같은 값', () => {
  assert.deepEqual(darkMedia, darkAttr);
});

test('theme: 알림 글자·되돌리기·아이콘이 테마마다 읽힌다', () => {
  for (const [name, t] of Object.entries(themes)) {
    assert.ok(contrast(t['--toast-ink'], t['--toast-bg']) >= 4.5, `${name}: 알림 글자`);
    assert.ok(contrast(t['--toast-accent'], t['--toast-bg']) >= 4.5, `${name}: 되돌리기 (${t['--toast-accent']} / ${t['--toast-bg']})`);
    assert.ok(contrast(t['--toast-crit'], t['--toast-bg']) >= 3, `${name}: 오류 아이콘`);
    assert.ok(contrast(t['--toast-warn'], t['--toast-bg']) >= 3, `${name}: 경고 아이콘`);
    assert.ok(t['--toast-hover'], `${name}: 알림 버튼 hover`);
  }
});

test('theme: 브라우저 테두리 색(theme-color)은 테마별 바탕색(--plane)과 같다', () => {
  // applyTheme(state/hooks.ts)은 이 두 메타의 값을 화면 설정(라이트·다크)에 맞춰 바꿔 쓴다
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const meta = (scheme: string) => html.match(new RegExp(`<meta name="theme-color" content="(#[0-9a-f]+)" media="\\(prefers-color-scheme: ${scheme}\\)">`, 'i'))?.[1];
  assert.equal(meta('light'), themes.light['--plane']);
  assert.equal(meta('dark'), themes.dark['--plane']);
});

test('theme: 주 버튼 hover 위 흰 글자 4.5:1 이상, 모달 배경은 테마를 따른다', () => {
  for (const [name, t] of Object.entries(themes)) {
    assert.ok(contrast('#ffffff', t['--accent-hover']) >= 4.5, `${name}: --accent-hover ${t['--accent-hover']}`);
    assert.ok(t['--scrim'], `${name}: --scrim`);
  }
  assert.notEqual(themes.light['--scrim'], themes.dark['--scrim']);
  assert.ok(!/\bdark:/.test(readFileSync(new URL('../src/components/ui/Modal.tsx', import.meta.url), 'utf8')), 'Modal 은 dark: 변형(OS 설정만 따름)을 쓰지 않는다');
});

test('theme: 흰 글자를 올리는 채움(--accent-fill)과 작은 회색 글자(--ink-3)는 4.5:1 이상, 모양은 그대로 (shell-9)', () => {
  for (const [name, t] of Object.entries(themes)) {
    assert.ok(hex(t['--accent-fill'] ?? ''), `${name}: --accent-fill 이 없습니다`);
    assert.ok(contrast('#ffffff', t['--accent-fill']) >= 4.5, `${name}: 흰 글자 / --accent-fill ${t['--accent-fill']}`);
    assert.ok(Math.abs(hue(t['--accent-fill']) - hue(t['--accent'])) < 3, `${name}: --accent-fill 은 --accent 와 같은 색상(hue)`);
    assert.notEqual(t['--accent-fill'], t['--accent-hover'], `${name}: hover 가 채움과 달라 보인다`);
    for (const bg of ['--surface', '--surface-2', '--plane']) {
      assert.ok(contrast(t['--ink-3'], t[bg]) >= 4.5, `${name}: --ink-3 ${t['--ink-3']} / ${bg} ${t[bg]}`);
    }
  }
  assert.match(css, /--color-accent-fill:\s*var\(--accent-fill\);/, 'Tailwind 의 bg-accent-fill');
  const button = readFileSync(new URL('../src/components/ui/Button.tsx', import.meta.url), 'utf8');
  assert.match(button, /primary:\s*'bg-accent-fill text-white[^']*hover:bg-accent-hover/, '주 버튼은 --accent-fill 위 흰 글자');
});

test('theme: 위험 버튼(삭제 등)은 --crit-fill 위 흰 글자 4.5:1 이상, 차트·점의 --crit 은 그대로', () => {
  for (const [name, t] of Object.entries(themes)) {
    assert.ok(hex(t['--crit-fill'] ?? ''), `${name}: --crit-fill 이 없습니다`);
    assert.ok(contrast('#ffffff', t['--crit-fill']) >= 4.5, `${name}: 흰 글자 / --crit-fill ${t['--crit-fill']}`);
    assert.ok(Math.abs(hue(t['--crit-fill']) - hue(t['--crit'])) < 3, `${name}: --crit-fill 은 --crit 와 같은 색상(hue)`);
  }
  assert.equal(themes.light['--crit'], '#dc3c3d', '--crit 은 바꾸지 않는다');
  assert.match(css, /--color-crit-fill:\s*var\(--crit-fill\);/, 'Tailwind 의 bg-crit-fill');
  const button = readFileSync(new URL('../src/components/ui/Button.tsx', import.meta.url), 'utf8');
  assert.match(button, /danger:\s*'bg-crit-fill text-white/, '위험 버튼은 --crit-fill 위 흰 글자');
});

test('theme: 아래에서 올라오는 대화상자의 버튼 줄은 홈 표시줄(safe-area) 위에 (shell-10)', () => {
  const modal = readFileSync(new URL('../src/components/ui/Modal.tsx', import.meta.url), 'utf8');
  assert.match(modal, /<footer[^>]*pb-\[calc\(0\.75rem\+env\(safe-area-inset-bottom\)\)\][^>]*sm:pb-3/, '버튼 줄 아래 여백에 safe-area');
  assert.match(modal, /pb-\[calc\(1rem\+env\(safe-area-inset-bottom\)\)\]/, '버튼 줄이 없을 때는 내용 아래 여백에 safe-area');
});
