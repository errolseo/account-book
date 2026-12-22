// @ts-nocheck — 3-way 병합: 같은 거래를 두 기기가 함께 고쳤을 때 필드별로 합치기
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { merge3 } from '../src/lib/merge.ts';

const cfg = { categories: [{ name: 'A', subs: ['x'] }] };
const T = { id: 't1', date: '2026-12-17 12:47', cat: '외식', amount: 10000, store: '식당' };
/** 거래 t1 하나를 base/local/remote 로 병합 */
const one = (b, l, r) => {
  const m = merge3({ config: cfg, txs: b ? [b] : [] }, { config: cfg, txs: l ? [l] : [] }, { config: cfg, txs: r ? [r] : [] });
  return { doc: m.txs.find((t) => t.id === 't1'), conflicts: m.conflicts, txs: m.txs };
};

test('merge3: 같은 거래의 서로 다른 필드를 고치면 둘 다 남는다 (충돌 아님)', () => {
  const { doc, conflicts } = one(T, { ...T, memo: '팀 점심' }, { ...T, cat: '회사', item: '점심' });
  assert.deepEqual(doc, { ...T, cat: '회사', memo: '팀 점심', item: '점심' });
  assert.equal(conflicts, 0);
});

test('merge3: 같은 필드를 서로 다르게 고친 경우만 충돌 — 이 기기 값, 필드마다 1건', () => {
  const a = one(T, { ...T, amount: 11000, memo: '내 메모' }, { ...T, amount: 12000, cat: '회사' });
  assert.deepEqual(a.doc, { ...T, amount: 11000, memo: '내 메모', cat: '회사' });
  assert.equal(a.conflicts, 1);
  const b = one(T, { ...T, amount: 11000, store: '가' }, { ...T, amount: 12000, store: '나' });
  assert.deepEqual([b.doc.amount, b.doc.store, b.conflicts], [11000, '가', 2]);
  const same = one(T, { ...T, amount: 11000 }, { ...T, amount: 11000, memo: 'm' });
  assert.deepEqual([same.doc.amount, same.doc.memo, same.conflicts], [11000, 'm', 0], '같은 값으로 고친 것은 충돌 아님');
});

test('merge3: 필드 삭제 — 한쪽이 지우고 다른 쪽이 그대로면 지운다, 다른 쪽도 고쳤으면 이 기기 값', () => {
  const base = { ...T, item: '점심', installments: 2, memo: 'm' };
  const { item, installments, ...trimmed } = base;
  const a = one(base, trimmed, { ...base, cat: '회사' });
  assert.deepEqual(a.doc, { ...trimmed, cat: '회사' }, '이 기기에서 내역·할부를 지움 + 원격의 분류 변경');
  assert.equal(a.conflicts, 0);
  const b = one(base, { ...base, memo: undefined }, { ...base, memo: '다른 메모' });
  assert.equal(b.doc.memo, undefined);
  assert.equal(b.conflicts, 1);
});

test('merge3: 태그 같은 원시값 목록은 양쪽의 추가·삭제를 합친다 (한쪽이 키를 지웠어도)', () => {
  const base = { ...T, tags: ['a', 'b'] };
  assert.deepEqual(one(base, { ...base, tags: ['a', 'b', 'l'] }, { ...base, tags: ['b', 'r'] }).doc.tags, ['b', 'l', 'r']);
  const { tags, ...noTags } = base;
  const m = one(base, noTags, { ...base, tags: ['a', 'b', 'r'] });
  assert.deepEqual([m.doc.tags, m.conflicts], [['r'], 0]);
  assert.ok(!('tags' in one(base, noTags, { ...base, tags: ['a'] }).doc), '양쪽 다 지운 것만 남으면 키를 뺀다');
});

test('merge3: 암호화된 감춘 내역(enc)은 문서 통째로 — 양쪽이 고쳤으면 이 기기 것', () => {
  const S = { id: 't1', date: '2026-12-02 22:00', hidden: true, amount: 100, enc: 'v1:base' };
  const l = { ...S, enc: 'v1:local' }, r = { ...S, enc: 'v1:remote', amount: 200 };
  const m = one(S, l, r);
  assert.deepEqual([m.doc, m.conflicts], [l, 1]);
  // core-4: 다른 기기에서 감춘 문서를 이 기기가 예전 평문으로 고쳤으면 감춘 쪽을 남긴다 (평문 수정이 감춤을 되돌리지 않게)
  const half = one(T, { ...T, memo: 'm' }, { ...T, hidden: true, enc: 'v1:x' });
  assert.deepEqual([half.doc.enc, half.doc.hidden, half.conflicts], ['v1:x', true, 0]);
});

test('merge3: 한쪽에서 감춘 문서 — 원격이 감췄으면 원격(hiddenKept 로 알림), 이 기기가 감췄으면 이 기기 것', () => {
  const m = merge3({ config: cfg, txs: [T] }, { config: cfg, txs: [{ ...T, memo: 'm' }] }, { config: cfg, txs: [{ ...T, hidden: true, enc: 'v1:x' }] });
  assert.deepEqual([m.txs[0].enc, m.conflicts, m.hiddenKept], ['v1:x', 0, ['t1']]);
  const mine = merge3({ config: cfg, txs: [T] }, { config: cfg, txs: [{ id: 't1', date: T.date, hidden: true, enc: 'v1:l' }] }, { config: cfg, txs: [{ ...T, memo: 'r' }] });
  assert.deepEqual([mine.txs[0].enc, mine.conflicts, mine.hiddenKept], ['v1:l', 1, []]);
  const fresh = merge3({ config: cfg, txs: [] }, { config: cfg, txs: [{ ...T, memo: 'l' }] }, { config: cfg, txs: [{ ...T, hidden: true, enc: 'v1:r' }] });
  assert.deepEqual([fresh.txs[0].enc, fresh.hiddenKept], ['v1:r', ['t1']], '기준이 없어도 감춘 쪽');
  const both = merge3({ config: cfg, txs: [{ ...T, hidden: true, enc: 'v1:b' }] }, { config: cfg, txs: [{ ...T, memo: 'l' }] }, { config: cfg, txs: [{ ...T, hidden: true, enc: 'v1:r' }] });
  assert.deepEqual([both.txs[0].memo, both.conflicts, both.hiddenKept], ['l', 1, []], '이 기기에서 감춤을 푼 것은 이 기기 것 (예전대로)');
});

test('merge3: 삭제는 예전 그대로 — 고친 쪽이 이기고, 안 고친 쪽의 삭제는 반영', () => {
  assert.equal(one(T, T, null).doc, undefined, '원격 삭제, 이 기기는 그대로 → 삭제');
  assert.equal(one(T, null, T).doc, undefined, '이 기기 삭제, 원격 그대로 → 삭제');
  assert.equal(one(T, { ...T, memo: 'm' }, null).doc.memo, 'm', '이 기기에서 고침 + 원격 삭제 → 보존');
  assert.equal(one(T, null, { ...T, memo: 'r' }).doc.memo, 'r', '원격에서 고침 + 이 기기 삭제 → 보존');
});

test('merge3: base 없이 양쪽에 같은 id 가 생기면 필드별로 합친다', () => {
  const m = one(null, { ...T, memo: 'l' }, { ...T, amount: 12000, tags: ['r'] });
  assert.deepEqual(m.doc, { ...T, memo: 'l', amount: 10000, tags: ['r'] });
  assert.equal(m.conflicts, 1);
});

test('merge3: 분류 별칭 맵(catAliases)은 마지막 항목을 지워 키가 빠지면 빈 맵으로 본다 — 다른 기기의 추가는 남고 충돌도 아니다', () => {
  const key = 'catAliases';
  const B = { ...cfg, [key]: { cu: 'CU' } };
  const m = merge3({ config: B, txs: [] }, { config: cfg, txs: [] }, { config: { ...cfg, [key]: { cu: 'CU', gs25: 'GS25' } }, txs: [] });
  assert.deepEqual([m.config[key], m.conflicts], [{ gs25: 'GS25' }, 0], `${key}: 이 기기는 마지막 별칭을 지움, 원격은 추가`);
  const r = merge3({ config: B, txs: [] }, { config: { ...cfg, [key]: { cu: 'CU', gs25: 'GS25' } }, txs: [] }, { config: cfg, txs: [] });
  assert.deepEqual([r.config[key], r.conflicts], [{ gs25: 'GS25' }, 0], `${key}: 반대 방향`);
  const gone = merge3({ config: B, txs: [] }, { config: cfg, txs: [] }, { config: B, txs: [] });
  assert.ok(!(key in gone.config), `${key}: 한쪽만 지웠으면 지운다`);
  const both = merge3({ config: B, txs: [] }, { config: cfg, txs: [] }, { config: cfg, txs: [] });
  assert.ok(!(key in both.config));
  const fresh = merge3({ config: cfg, txs: [] }, { config: { ...cfg, [key]: { a: 'A' } }, txs: [] }, { config: { ...cfg, [key]: { b: 'B' } }, txs: [] });
  assert.deepEqual([fresh.config[key], fresh.conflicts], [{ a: 'A', b: 'B' }, 0], `${key}: 양쪽에서 처음 만든 맵`);
  const clash = merge3({ config: B, txs: [] }, { config: cfg, txs: [] }, { config: { ...cfg, [key]: { cu: '씨유' } }, txs: [] });
  assert.deepEqual([clash.config[key], clash.conflicts], [undefined, 1], `${key}: 지운 별칭을 다른 기기가 고쳤으면 충돌, 이 기기 값(지움)`);
});

test('merge3: 한쪽만 고친 문서·그대로인 문서는 그 객체 그대로', () => {
  const base = { ...T, tags: ['a'] };
  const same = { ...T, tags: ['a'] };
  const onlyLocal = { ...T, tags: ['a', 'b'] };
  const m = merge3({ config: cfg, txs: [base, { ...base, id: 't2' }] }, { config: cfg, txs: [onlyLocal, { ...base, id: 't2' }] }, { config: cfg, txs: [same, { ...base, id: 't2' }] });
  assert.equal(m.txs.find((t) => t.id === 't1'), onlyLocal, '한쪽만 고침: 그 문서 그대로');
  assert.equal(JSON.stringify(m.txs.find((t) => t.id === 't2')), JSON.stringify({ ...base, id: 't2' }));
  assert.equal(m.conflicts, 0);
});
