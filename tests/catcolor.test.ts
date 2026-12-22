// 분류 색: 팔레트 번호(0~17) 또는 직접 고른 '#rrggbb'. 알 수 없는 값은 회색, 팔레트는 세 테마 블록에 모두 정의
import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CAT_PALETTE, catColor, colorKey, nextCatColor, normHex, paletteIndex } from '../src/components/ui/cn.ts';

test('normHex: # 로 시작하는 3·6자리만, 소문자 6자리로', () => {
  assert.equal(normHex('#3A7BD5'), '#3a7bd5');
  assert.equal(normHex(' #abc '), '#aabbcc');
  for (const v of ['3a7bd5', '#3a7bd', '#3a7bd5ff', 'red', '#ggg', 3, null, undefined, 'url(x)']) assert.equal(normHex(v), null, String(v));
});

test('catColor: 번호·숫자 글자 → 테마 변수, 색 코드 → 그대로, 그 밖은 회색', () => {
  assert.equal(catColor(3), 'var(--c3)');
  assert.equal(catColor('3'), 'var(--c3)');
  assert.equal(catColor(17), 'var(--c17)');
  assert.equal(catColor('#3A7BD5'), '#3a7bd5');
  for (const v of [18, -1, 1.5, 'red', 'red; background:url(x)', '#12', null, undefined]) assert.equal(catColor(v as never), 'var(--c0)', String(v));
  assert.equal(paletteIndex('12'), 12);
});

test('colorKey: 같은 색은 같은 키 (3 과 "3", #ABC 와 #aabbcc)', () => {
  assert.equal(colorKey(3), colorKey('3'));
  assert.equal(colorKey('#ABC'), colorKey('#aabbcc'));
  assert.notEqual(colorKey(3), colorKey('#00b894'));
});

test('nextCatColor: 안 쓴 색부터 (1~8 다음 9~17), 다 쓰면 회색', () => {
  assert.equal(nextCatColor([]), 1);
  assert.equal(nextCatColor([1, '2', 3]), 4);
  assert.equal(nextCatColor([1, 2, 3, 4, 5, 6, 7, 8]), 10);
  assert.equal(nextCatColor(CAT_PALETTE.map((p) => p.n)), 0);
  assert.equal(nextCatColor(['#257de0']), 1, '직접 고른 색은 팔레트 번호를 차지하지 않는다');
});

test('팔레트: 0~17 이 한 번씩, 이름이 있고, index.css 의 라이트·다크(미디어)·다크(지정) 블록에 모두 정의', () => {
  assert.deepEqual(CAT_PALETTE.map((p) => p.n).sort((a, b) => a - b), Array.from({ length: 18 }, (_, i) => i));
  assert.ok(CAT_PALETTE.every((p) => p.name));
  const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/index.css'), 'utf8');
  const blocks = [css.slice(css.indexOf(':root'), css.indexOf('@media (prefers-color-scheme: dark)')),
    css.slice(css.indexOf('@media (prefers-color-scheme: dark)'), css.indexOf(':root[data-theme="dark"]')),
    css.slice(css.indexOf(':root[data-theme="dark"]'))];
  for (const [b, i] of blocks.map((b, i) => [b, i] as const)) {
    for (let n = 0; n < 18; n++) assert.match(b, new RegExp(`--c${n}: #[0-9a-f]{6};`), `block ${i} --c${n}`);
  }
});
