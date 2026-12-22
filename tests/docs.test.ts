// 문서(README.md)가 코드·결정과 같은 말을 하는지: 날수·규칙·예시가 코드와 어긋나면 안 된다.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BILL_EARLY_DAYS, BILL_LATE_DAYS } from '../src/lib/ledger.ts';
import { parseFiles, normalizeConfig, KNOWN_KEYS } from '../src/lib/model.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const README = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
/** start 로 시작하는 첫 줄 (목록·표의 한 줄) */
const line = (text: string, start: string) => {
  const l = text.split('\n').find((x) => x.startsWith(start));
  assert.ok(l, `찾지 못함: ${start}`);
  return l!;
};
/** heading 아래 첫 코드 블록의 내용 */
const codeAfter = (heading: string) => {
  const i = README.indexOf(heading);
  assert.ok(i >= 0, `찾지 못함: ${heading}`);
  const m = /```[a-z]*\n([\s\S]*?)```/.exec(README.slice(i));
  assert.ok(m, `코드 블록 없음: ${heading}`);
  return m![1];
};

test('카드 청구서 창: 문서의 날수가 코드(계산한 결제일 4일 전~10일 뒤)와 같다 (money-2)', () => {
  assert.doesNotMatch(README, /±\s*4일|4일 넘게 다른|당일(부터|~) ?4일 뒤/);
  assert.ok(line(README, '| `card` |').includes(`결제일 ${BILL_EARLY_DAYS}일 전~${BILL_LATE_DAYS}일 뒤`));
  assert.ok(README.includes(`결제일 당일~${BILL_LATE_DAYS}일 뒤`));
});

test('README: 어느 쪽인지 알 수 없는 단위 줄임(3만5)은 받지 않고, 암호는 저장소에 올려야 바뀐다 (결정 3.5·3.6)', () => {
  assert.match(line(README, '  - 금액에는'), /`3만5`[^\n]*받지 않습니다/);
  const pw = line(README, '- 암호를 바꿀 때는');
  assert.match(pw, /올리지 못하면 바꾸지 않습니다/);
  assert.match(pw, /다시 연결해 동기화한 뒤/);
});

test('README 데이터 형식: 예시 문서·설정이 그대로 읽히고, 표의 키는 앱이 해석하는 키다', () => {
  const docs = codeAfter('### `tx/*.json`').trim().split('\n');
  const parsed = parseFiles({ 'tx/2026.json': `[\n${docs.join(',\n')}\n]\n` });
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.txs.length, docs.length);
  const cfg = JSON.parse(codeAfter('### `config.json`'));
  assert.deepEqual(Object.keys(normalizeConfig(cfg)).sort(), Object.keys(cfg).concat('version').sort());
  const table = README.slice(README.indexOf('### `tx/*.json`'), README.indexOf('```jsonc'));
  const keys = [...table.matchAll(/^\| ((?:`[a-zA-Z]+`(?:, )?)+) \|/gm)].flatMap((m) => [...m[1].matchAll(/`([a-zA-Z]+)`/g)].map((k) => k[1]));
  assert.ok(keys.length > 10);
  for (const k of keys) assert.ok(KNOWN_KEYS.has(k), k);
});
