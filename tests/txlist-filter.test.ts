// 내역 목록 조건 (wave 4): 한 건이 지금 목록에 보이는지(inView, uitx-5), 분류 조건의 선택지(소분류·수입 분류, uitx-6),
// 가게 조건 #/tx?store=<이름> (normStore 로 같은 가게, C6), 주소·화면 설정 → 조건, 목록에서 빠진 줄의 알림(hiddenNote, ui-3)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig, compareTx } from '../src/lib/model.ts';
import type { Config, Tx } from '../src/lib/types.ts';
import { selectTxs, inView, filterOf, isFiltered, hiddenNote, type ListFilter } from '../src/features/tx/list.ts';
import { catFilterGroups } from '../src/components/options.ts';

const cfg: Config = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '주거래 통장', kind: 'bank' }],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main' }],
});
const ids = (txs: readonly Tx[]) => txs.map((t) => t.id);

test('inView: 한 건이 지금 목록(기간·조건)에 보이는지 — selectTxs 와 같은 규칙 (uitx-5)', () => {
  assert.equal(inView(cfg, { id: 'x', date: '2026-11-05', cat: '외식', amount: 1 }, { period: '2026-12' }), false, '다른 달로 옮긴 줄');
  assert.equal(inView(cfg, { id: 'y', date: '2026-12-21', cat: '간식', amount: 1 }, { period: '2026-12', cat: '외식' }), false, '분류 조건');
  assert.equal(inView(cfg, { id: 'z', date: '2026-12-21', cat: '외식', amount: 1 }, { period: '2026-12', cat: '외식' }), true);
  assert.equal(inView(cfg, { id: 'z', date: '2026-12-21', cat: '외식', amount: 1 }, { period: '2026-12', cat: '1. Food' }), true, '대분류 조건');
  assert.equal(inView(cfg, { id: 'q', date: '2026-12-21', store: '김밥천국', amount: 1 }, { period: '2026-12', query: '스타벅스' }), false, '검색어');
  assert.equal(inView(cfg, { id: 'q', date: '2026-12-21', store: '스타벅스 역삼점', amount: 1 }, { period: '2026-12', query: '스타벅스' }), true);
  assert.equal(inView(cfg, { id: 'd', date: '2026-12-20', amount: 1 }, { period: '2026-12', day: '2026-12-21' }), false, '하루 보기');
  assert.equal(inView(cfg, { id: 'd', date: '2026-12-21 10:00', amount: 1 }, { period: '2026-12', day: '2026-12-21' }), true);
  assert.equal(inView(cfg, { id: 'a', date: '2025-01-01', amount: 1 }, { period: '2026-12', all: true }), true, '모든 기간');
  assert.equal(inView(cfg, { id: 'u', date: '2026-12-21', amount: 1 }, { period: '2026-12', undated: true }), false, '날짜 확인 필요 보기에는 읽을 수 있는 날짜가 안 보인다');
  assert.equal(inView(cfg, { id: 'u', date: '2026-13-01', amount: 1 }, { period: '2026-12', undated: true }), true);
  assert.equal(inView(cfg, { id: 'i', date: '2026-12-21', type: 'income', cat: '급여', amount: 1, to: 'main' }, { period: '2026-12', type: 'expense' }), false, '유형');
  assert.equal(inView(cfg, { id: 'c', date: '2026-12-21', amount: 1, pay: 'card-a' }, { period: '2026-12', acc: 'main' }), true, '카드의 결제 계좌');
  // selectTxs 와 같은 답
  const docs: Tx[] = [
    { id: 'a', date: '2026-12-17', store: '스타벅스', cat: '음료', amount: 4500, pay: 'card-a' },
    { id: 'b', date: '2026-11-03', store: '스타벅스', cat: '음료', amount: 5000 },
    { id: 'c', date: '2026-12-18', store: 'CU', cat: '간식', amount: 3000 },
    { id: 'd', date: '12/17', store: '스타벅스', amount: 9000 },
  ].sort(compareTx);
  const filters: ListFilter[] = [
    { period: '2026-12' }, { period: '2026', cat: '음료' }, { period: '2026-12', query: '스타벅스' }, { period: '2026-12', all: true, acc: 'main' },
    { period: '2026-12', undated: true }, { period: '2026-12', store: '스타벅스' }, { period: '2026-12', day: '2026-12-18' },
  ];
  for (const f of filters) assert.deepEqual(ids(docs.filter((t) => inView(cfg, t, f))), ids(selectTxs(cfg, docs, f).list), JSON.stringify(f));
});

test('filterOf: 화면 설정과 주소 → 목록 조건 (목록·시트가 같이 쓴다)', () => {
  const p = new URLSearchParams('cat=외식&day=2026-12-21&store=스타벅스&all=1');
  assert.deepEqual(filterOf({ period: '2026-12', txType: 'expense', txQuery: '라떼' }, p), {
    period: '2026-12', day: '2026-12-21', all: true, undated: false, type: 'expense', cat: '외식', acc: null, store: '스타벅스', query: '라떼',
  });
  assert.deepEqual(filterOf({ period: '2026', txType: '', txQuery: '' }, new URLSearchParams()), {
    period: '2026', day: null, all: false, undated: false, type: 'all', cat: null, acc: null, store: null, query: '',
  });
});

test('list: 가게 조건 #/tx?store= — 같은 가게(지점명·(주)·띄어쓰기 차이)만, 가게가 빈 환불은 원래 결제의 가게로 (C6)', () => {
  const docs: Tx[] = [
    { id: 's1', date: '2026-12-17 08:00', store: '스타벅스 역삼점', cat: '음료', amount: 4500 },
    { id: 's2', date: '2026-12-16', store: '(주)스타벅스', cat: '음료', amount: 5000 },
    { id: 's3', date: '2026-12-15', store: '스타벅스커피', cat: '음료', amount: 3000 },
    { id: 's4', date: '2026-12-14', item: '스타벅스 라떼', cat: '음료', amount: 3000 },
    { id: 's5', date: '2026-12-13', cat: '음료', amount: -4500, refundOf: 's1' },
    { id: 'm1', date: '2026-12-12', store: '메가커피', item: '스타벅스 쿠폰', cat: '음료', amount: 2000 },
    { id: 'o1', date: '2026-11-02', store: '스타벅스', cat: '음료', amount: 4000 },
  ];
  const sorted = [...docs].sort(compareTx);
  const r = selectTxs(cfg, sorted, { period: '2026-12', store: '스타벅스' });
  assert.deepEqual(ids(r.list), ['s1', 's2', 's5'], '스타벅스커피·메가커피·가게가 빈 내역(내역에만 스타벅스)은 다른 가게, 가게가 빈 환불은 원래 결제의 가게');
  assert.equal(r.outside, 1, '다른 기간의 같은 가게');
  assert.equal(isFiltered({ period: '2026-12', store: '스타벅스' }), true);
  assert.deepEqual(ids(selectTxs(cfg, sorted, { period: '2026-12', store: '스타벅스 역삼점' }).list), ['s1', 's2', 's5'], '지점 이름으로 와도 같은 가게');
  assert.deepEqual(ids(selectTxs(cfg, sorted, { period: '2026-12', store: '???' }).list), [], '글자가 없는 이름은 그 이름 그대로만');
});

test('catFilterGroups: 분류 조건은 지출·수입의 대분류와 소분류를 고를 수 있다 (uitx-6)', () => {
  const groups = catFilterGroups(normalizeConfig(defaultConfig()));
  const vals = groups.flatMap((g) => g.options.map((o) => o.value));
  assert.ok(vals.includes('관리'), '지출 소분류');
  assert.ok(vals.includes('급여'), '수입 소분류');
  assert.ok(vals.includes('3. Fixed'), '지출 대분류');
  assert.ok(vals.includes('수입'), '수입 대분류');
  assert.equal(new Set(vals).size, vals.length, '같은 값은 한 번만');
  assert.equal(new Set(groups.map((g) => g.label)).size, groups.length, '묶음 이름도 겹치지 않는다');
  const fixed = groups.find((g) => g.options.some((o) => o.value === '3. Fixed'))!;
  assert.deepEqual(fixed.options.slice(0, 3).map((o) => [o.value, o.label]), [['3. Fixed', '🏠 3. Fixed 전체'], ['월세', '월세'], ['관리', '관리']]);
  // 대분류 이름과 같은 소분류가 있어도 한 번만
  const odd = catFilterGroups(normalizeConfig({ ...defaultConfig(), categories: [{ name: '외식', icon: '·', color: 1, subs: ['외식', '배달'] }], incomeCategories: [{ name: '외식', icon: '·', color: 2, subs: ['환급'] }] }));
  const oddVals = odd.flatMap((g) => g.options.map((o) => o.value));
  assert.deepEqual(oddVals, ['외식', '배달', '환급']);
  assert.equal(new Set(odd.map((g) => g.label)).size, odd.length);
});

test('hiddenNote: 시트에서 추가하거나 고친 줄이 지금 목록에서 빠질 때의 알림 — 날짜 확인 필요 보기의 새 줄은 "날짜를 고쳐"가 아니다 (ui-3)', () => {
  const undated = filterOf({ period: '2026-12' }, new URLSearchParams('undated=1'));
  const t: Tx = { id: 'n1', date: '2026-12-21 23:40', amount: 5000, store: '테스트가게' };
  // 새 줄은 늘 읽을 수 있는 날짜라 이 보기에서 빠진다. 예전에는 날짜를 고쳐 옮긴 것처럼 알렸다
  assert.equal(hiddenNote(cfg, t, undated, 'add'), '2026년 12월 내역으로 추가했어요 (지금 목록에는 안 보여요)');
  assert.equal(hiddenNote(cfg, t, undated, 'edit'), '날짜를 고쳐 2026년 12월 내역으로 옮겼어요');
  assert.equal(hiddenNote(cfg, { ...t, date: '12/17' }, undated, 'edit'), null, '날짜를 아직 읽을 수 없으면 그대로 보인다');
  const undatedQ = filterOf({ period: '2026-12', txQuery: '에어컨' }, new URLSearchParams('undated=1'));
  assert.equal(hiddenNote(cfg, t, undatedQ, 'add'), '추가했어요 (조건에 맞지 않아 목록에는 안 보여요)');
  // 다른 보기는 그대로
  const dec = filterOf({ period: '2026-12' }, new URLSearchParams());
  assert.equal(hiddenNote(cfg, t, dec, 'add'), null, '보이면 알리지 않는다');
  assert.equal(hiddenNote(cfg, { ...t, date: '2026-11-05' }, dec, 'add'), '2026년 11월 내역으로 추가했어요 (지금 목록에는 안 보여요)');
  assert.equal(hiddenNote(cfg, { ...t, date: '2026-11-05' }, dec, 'edit'), '2026년 11월 내역으로 옮겼어요 (지금 목록에는 안 보여요)');
  const day = filterOf({ period: '2026-12' }, new URLSearchParams('day=2026-12-20'));
  assert.equal(hiddenNote(cfg, t, day, 'add'), '12월 21일 (월) 내역으로 추가했어요 (지금 목록에는 안 보여요)', '하루 보기는 그날');
  const cat = filterOf({ period: '2026-12' }, new URLSearchParams('cat=외식'));
  assert.equal(hiddenNote(cfg, { ...t, cat: '간식' }, cat, 'add'), '추가했어요 (조건에 맞지 않아 목록에는 안 보여요)');
  assert.equal(hiddenNote(cfg, { ...t, cat: '간식' }, cat, 'edit'), '고쳤어요 (조건에 맞지 않아 목록에는 안 보여요)');
});
