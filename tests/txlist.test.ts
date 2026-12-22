// 내역 목록 고르기 (src/features/tx/list.ts): 범위·조건, 같은 날짜의 순서, 다른 기간 수, 날짜 확인 필요,
// 날짜별 묶음, 빈 화면 글, 기간을 바꿀 때 지울 경로 조건 (tx-ui#5, tx-ui#6, tx-ui#10, tx-ui#11, visual-ux#11)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, compareTx } from '../src/lib/model.ts';
import { periodOf } from '../src/lib/period.ts';
import type { Config, Tx } from '../src/lib/types.ts';
import { selectTxs, groupDays, totals, isFiltered, staleParams, withParams, moreLabel, emptyText, isUndated, type ListFilter } from '../src/features/tx/list.ts';
import { aggregate } from '../src/lib/analytics.ts';

const cfg: Config = {
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '주거래 통장', kind: 'bank' }],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main' }],
};
const T: Tx[] = [
  { id: 'a1', date: '2026-12-17', store: '스타벅스', cat: '음료', amount: 4500, pay: 'card-a' },
  { id: 'a3', date: '2026-12-17', store: 'CU', cat: '간식', amount: 3000, pay: 'card-a' },
  { id: 'a2', date: '2026-12-17', store: '에어컨 수리', cat: '생활가전', amount: 80000 },
  { id: 'b1', date: '2026-12-18 09:10', store: '회사 식당', cat: '회사', amount: 7000 },
  { id: 'c1', date: '2026-11-03', store: '에어컨 청소', cat: '생활가전', amount: 50000 },
  { id: 'd1', date: '2025-07-01', store: '에어컨', cat: '생활가전', amount: 990000, pay: 'card-a' },
  { id: 'i1', date: '2026-12-10', type: 'income', cat: '급여', amount: 3000000, to: 'main' },
  { id: 'x1', store: '에어컨 필터', cat: '생활가전', amount: 12000 },
  { id: 'x2', date: '2026-12-45', store: '날짜 오타', amount: 1000 },
  { id: 'x3', date: '12/17 점심', store: '에어컨 기사 점심', amount: 9000 },
];
const sorted = [...T].sort(compareTx);
const pick = (f: Partial<ListFilter>) => selectTxs(cfg, sorted, { period: '2026-12', ...f });
const ids = (txs: readonly Tx[]) => txs.map((t) => t.id);

test('list: 같은 날짜는 compareTx(나중에 만든 id 가 위) 순서이고 동기화 순서와 무관하다', () => {
  // 예전 byDateDesc 는 같은 날짜를 들어온 순서대로 두어서, 동기화 뒤 파일 순서로 바뀌면 줄이 움직였다
  const a = selectTxs(cfg, [...T].sort(compareTx), { period: '2026-12' });
  const b = selectTxs(cfg, [...T].reverse().sort(compareTx), { period: '2026-12' });
  assert.deepEqual(ids(a.list), ['b1', 'a3', 'a2', 'a1', 'i1']);
  assert.deepEqual(ids(b.list), ids(a.list));
});

test('list: 기간·하루·유형·분류·계좌·검색으로 고르고, 날짜를 읽을 수 없는 내역은 어느 기간에도 넣지 않는다', () => {
  assert.deepEqual(ids(pick({}).list), ['b1', 'a3', 'a2', 'a1', 'i1'], '2026-12-45 같은 없는 날짜는 12월에 넣지 않는다');
  assert.deepEqual(ids(pick({ period: '2026' }).list), ['b1', 'a3', 'a2', 'a1', 'i1', 'c1']);
  assert.deepEqual(ids(pick({ day: '2026-12-17' }).list), ['a3', 'a2', 'a1']);
  assert.deepEqual(ids(pick({ type: 'income' }).list), ['i1']);
  assert.deepEqual(ids(pick({ type: 'all' }).list), ['b1', 'a3', 'a2', 'a1', 'i1']);
  assert.deepEqual(ids(pick({ cat: '1. Food' }).list), ['b1', 'a3', 'a1'], '대분류 이름으로도');
  assert.deepEqual(ids(pick({ cat: '음료' }).list), ['a1']);
  assert.deepEqual(ids(pick({ acc: 'main' }).list), ['a3', 'a1', 'i1'], '카드의 결제 계좌도 관련 계좌');
  assert.deepEqual(ids(pick({ query: '에어컨' }).list), ['a2']);
});

test('list: 분류 조건은 소분류로도 고른다 (대분류/소분류로 적은 것·분류 별칭까지, 홈·통계의 소분류 링크와 같은 묶음)', () => {
  // 통계의 소분류 순위(bySub)는 catInfo 의 소분류로 묶고 #/tx?cat=<소분류> 로 잇는다. 목록이 이름이 같은 것만 고르면 순위보다 적게 보였다
  const c: Config = { ...cfg, catAliases: { 커피: '음료' } };
  const docs: Tx[] = [
    { id: 's1', date: '2026-12-17', store: '스타벅스', cat: '음료', amount: 4500 },
    { id: 's2', date: '2026-12-16', store: '메가커피', cat: '1. Food/음료', amount: 2000 },
    { id: 's3', date: '2026-12-15', store: '동네카페', cat: '커피', amount: 3000 },
    { id: 's4', date: '2026-12-14', store: 'CU', cat: '간식', amount: 1500 },
  ];
  const r = selectTxs(c, [...docs].sort(compareTx), { period: '2026-12', cat: '음료' });
  assert.deepEqual(ids(r.list), ['s1', 's2', 's3']);
  assert.equal(totals(r.list).exp, aggregate(c, docs).bySub.get('음료'), '목록 합계 = 통계 소분류 금액');
});

test('list: 검색·분류·계좌 조건이 있으면 다른 기간(날짜 확인 필요 포함)에서 맞는 수를 센다', () => {
  // 예전에는 지금 기간만 거르고 끝나서, 작년의 '에어컨' 이나 날짜 없는 기록은 찾을 길이 없었다
  const r = pick({ query: '에어컨' });
  assert.equal(r.outside, 4, '11월·작년·날짜 없음·읽을 수 없는 날짜');
  assert.equal(pick({ query: '에어컨', type: 'expense', cat: '생활가전' }).outside, 3);
  assert.equal(pick({ acc: 'main' }).outside, 1);
  assert.equal(pick({ query: '에어컨', day: '2026-12-17' }).outside, 4, '하루만 볼 때도');
  assert.equal(pick({}).outside, 0, '조건이 없으면 세지 않는다');
  assert.equal(pick({ type: 'expense' }).outside, 0, '유형만으로는 세지 않는다');
  assert.equal(pick({ query: '에어컨', all: true }).outside, 0);
  assert.equal(pick({ query: '스타벅스' }).outside, 0);
});

test('list: 모든 기간 보기는 날짜 확인 필요 내역까지 다 보이고, 날짜 확인 필요 보기는 그것만 보인다', () => {
  const all = pick({ query: '에어컨', all: true });
  assert.deepEqual(ids(all.list).sort(), ['a2', 'c1', 'd1', 'x1', 'x3']);
  assert.deepEqual(ids(pick({ undated: true }).list).sort(), ['x1', 'x2', 'x3']);
  assert.deepEqual(ids(pick({ undated: true, query: '에어컨' }).list).sort(), ['x1', 'x3']);
  assert.deepEqual([isUndated(T[0]), isUndated(T[7]), isUndated(T[8]), isUndated(T[9])], [false, true, true, true]);
});

test('list: 조건 없이 기간을 볼 때 날짜 확인 필요 내역 수를 알려 준다 (유형 조건은 따른다)', () => {
  assert.equal(pick({}).undated, 3);
  assert.equal(pick({ period: '2025' }).undated, 3, '어느 기간에서도');
  assert.equal(pick({ type: 'income' }).undated, 0);
  assert.equal(pick({ query: '에어컨' }).undated, 0, '검색 중이면 다른 기간 수에 들어간다');
  assert.equal(pick({ undated: true }).undated, 0);
  assert.equal(pick({ all: true }).undated, 0);
});

test('list: 날짜별 묶음은 목록 순서를 지키고, 날짜 확인 필요 내역은 맨 앞 한 묶음', () => {
  const g = groupDays(pick({ all: true }).list);
  assert.equal(g[0].day, '');
  assert.deepEqual(ids(g[0].txs).sort(), ['x1', 'x2', 'x3']);
  assert.deepEqual(g.slice(1).map((x) => x.day), ['2026-12-18', '2026-12-17', '2026-12-10', '2026-11-03', '2025-07-01']);
  assert.deepEqual(ids(g[2].txs), ['a3', 'a2', 'a1']);
  assert.deepEqual(groupDays([]), []);
});

test('list: 합계는 지출과 수입만 (환불은 빼고)', () => {
  assert.deepEqual(totals(pick({}).list), { exp: 94500, inc: 3000000 });
  assert.deepEqual(totals([{ id: 'r', date: '2026-12-01', amount: -4500 }, { id: 't', date: '2026-12-01', type: 'transfer', amount: 9 }]), { exp: -4500, inc: 0 });
});

test('list: 유형·모든 기간·날짜 확인 필요도 조건이다 (빈 화면 글과 조건 지우기)', () => {
  const base = { period: '2026-12' };
  assert.equal(isFiltered(base), false);
  assert.equal(isFiltered({ ...base, type: 'all' }), false);
  for (const f of [{ type: 'income' }, { query: ' x ' }, { cat: '음료' }, { acc: 'main' }, { day: '2026-12-17' }, { all: true }, { undated: true }]) {
    assert.equal(isFiltered({ ...base, ...f }), true, JSON.stringify(f));
  }
  assert.equal(isFiltered({ ...base, query: '   ' }), false);
});

test('list: 빈 화면 글은 기간을 말하고, 조건이 있으면 조건 탓이라고 한다', () => {
  const today = '2026-12-21';
  assert.equal(emptyText(periodOf('2026-12'), today, false), '이번 달에는 아직 기록이 없습니다.');
  assert.equal(emptyText(periodOf('2027-12'), today, false), '2027년 12월에는 아직 기록이 없습니다.');
  assert.equal(emptyText(periodOf('2025-03'), today, false), '2025년 3월에는 기록이 없습니다.');
  assert.equal(emptyText(periodOf('2026'), today, false), '올해는 아직 기록이 없습니다.');
  assert.equal(emptyText(periodOf('2024'), today, false), '2024년에는 기록이 없습니다.');
  assert.equal(emptyText(periodOf('2026-12'), today, true), '조건에 맞는 내역이 없습니다.');
});

test('list: 기간을 바꾸면 그 기간 밖의 하루(day)와 모든 기간·날짜 확인 필요 보기를 지운다', () => {
  const p = (qs: string) => new URLSearchParams(qs);
  assert.deepEqual(staleParams(p('day=2026-12-17&cat=음료'), '2026-11'), ['day']);
  assert.deepEqual(staleParams(p('day=2026-12-17'), '2026-12'), []);
  assert.deepEqual(staleParams(p('day=2026-12-17'), '2026'), []);
  assert.deepEqual(staleParams(p('all=1&q=에어컨&acc=main'), '2025'), ['all']);
  assert.deepEqual(staleParams(p('undated=1&type=income'), '2025'), ['undated']);
  assert.deepEqual(staleParams(p(''), '2025'), []);
  assert.equal(withParams(p('day=2026-12-17&cat=음료&q=a b'), { day: null, all: '1' }), 'cat=%EC%9D%8C%EB%A3%8C&q=a+b&all=1');
  assert.equal(withParams(p('q=x'), { q: null }), '');
});

test('list: 더 보기 글자는 실제로 더 보이는 수 (남은 수는 따로)', () => {
  // 예전에는 300건씩 더 보이면서 '934건 더 보기' 처럼 남은 수 전부를 적었다
  assert.equal(moreLabel(934), '300건 더 보기 (남은 934건)');
  assert.equal(moreLabel(300), '300건 더 보기');
  assert.equal(moreLabel(12), '12건 더 보기');
  assert.equal(moreLabel(1200, 500), '500건 더 보기 (남은 1,200건)');
});
