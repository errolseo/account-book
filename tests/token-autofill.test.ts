// 토큰을 기억하지 않아도 되게: 연결 칸·토큰 바꾸기 창이 브라우저의 비밀번호 관리자가 알아보는 로그인 폼이다.
// (아이디 = 저장소 소유자, 비밀번호 = 토큰). 화면 없이 소스로 확인한다
import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const src = fs.readFileSync(path.resolve(import.meta.dirname, '../src/features/settings/Settings.tsx'), 'utf8');
const body = (name: string) => {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  return src.slice(i, src.indexOf('\n}\n', i));
};

test('연결 칸: 소유자는 username, 토큰은 current-password, 폼은 자동 완성을 끄지 않는다', () => {
  const f = body('ConnectForm');
  assert.match(f, /label="소유자 \(GitHub 사용자명\)"><Input name="username" autoComplete="username"/);
  assert.match(f, /type="password" name="token" [^>]*autoComplete="current-password"/);
  assert.doesNotMatch(f, /<form[^>]*autoComplete="off"/);
  assert.doesNotMatch(f, /type="password"[^>]*autoComplete="off"/);
  // 연결에 성공한 뒤에만 저장을 권한다 (store.connect 다음)
  assert.ok(f.indexOf('offerToSaveToken(conn.owner, conn.token)') > f.indexOf('await store.connect('));
});

test('토큰 바꾸기: 같은 아이디(소유자)의 저장값을 바꾸도록 숨은 username 칸과 current-password', () => {
  const f = body('TokenDialog');
  assert.match(f, /<input type="text" name="username" autoComplete="username" value=\{c\.owner\} readOnly hidden \/>/);
  assert.match(f, /type="password" name="token" [^>]*autoComplete="current-password"/);
  assert.ok(f.indexOf('offerToSaveToken(c.owner') > f.indexOf('await store.setToken('));
});

test('offerToSaveToken: PasswordCredential 이 있는 브라우저에서만, 실패해도 조용히', () => {
  const f = body('offerToSaveToken');
  assert.match(f, /if \(!PC \|\| !navigator\.credentials\?\.store\) return;/);
  assert.match(f, /navigator\.credentials\.store\(new PC\(\{ id: owner, password: token \}\)\)\.catch\(\(\) => \{\}\)/);
});
