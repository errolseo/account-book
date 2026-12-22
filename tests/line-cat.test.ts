// @ts-nocheck — 내역 줄마다의 분류(items[].cat): 저장 형식, 분류별 합계, 검색·분류 조건, 분류 이름 바꾸기, 검사, 편집기, data:add
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { canonicalTx, txCats, renameCat, lineCat, defaultConfig, normalizeConfig, BALANCE_LINE } from '../src/lib/model.ts';
import { catShares, netOf } from '../src/lib/net.ts';
import { aggregate, monthlySeries, matchTx, parseQuery } from '../src/lib/analytics.ts';
import { validateTx } from '../src/lib/validate.ts';
import { selectTxs } from '../src/features/tx/list.ts';
import { initDraft, fromDraft, parseLines } from '../src/features/editor/draft.ts';
import { planRows } from '../tools/add_data.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [{ id: 'main', name: '월급통장', kind: 'bank' }],
  cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31 }],
});

/** 장보기 한 건: 두부(식품) 1,800 + 우유(유제품) 3,500 + 세제(세탁용품) 16,000 = 21,300 */
const MART = {
  id: 'm1', date: '2026-12-21 18:20', cat: '식품', amount: 21300, store: '이마트', item: '두부, 우유, 세제',
  items: [{ item: '두부', amount: 1800 }, { cat: '유제품', item: '우유', amount: 3500 }, { cat: '세탁용품', item: '세제', amount: 16000 }],
  pay: 'card-a',
};

test('canonicalTx: 줄의 분류는 거래의 분류와 다를 때만, 거래의 분류가 없으면 첫 줄의 분류, 모두 같으면 거래의 분류로', () => {
  assert.deepEqual(canonicalTx(MART), MART, '정리된 문서는 그대로');
  const { cat, ...noCat } = MART;
  const allCats = { ...noCat, items: [{ cat: '식품', item: '두부', amount: 1800 }, ...MART.items.slice(1)] };
  assert.deepEqual(canonicalTx(allCats), MART, '줄마다 분류를 적으면 첫 줄의 분류가 거래의 분류');
  const same = canonicalTx({ ...MART, cat: '온라인', items: [{ cat: '식품', item: '두부', amount: 1800 }, { cat: '식품', item: '콩나물', amount: 19500 }] });
  assert.equal(same.cat, '식품');
  assert.deepEqual(same.items, [{ item: '두부', amount: 1800 }, { item: '콩나물', amount: 19500 }]);
  const one = canonicalTx({ date: '2026-12-21', cat: '식품', amount: 3500, items: [{ cat: '유제품', item: '우유', amount: 3500 }] });
  assert.deepEqual([one.cat, one.item, one.items], ['유제품', '우유', undefined], '한 줄이면 보통 거래로, 줄의 분류가 거래의 분류');
  assert.deepEqual(txCats(MART), ['식품', '유제품', '세탁용품']);
  assert.equal(lineCat({ item: '두부' }, MART), '식품');
});

test('catShares·통계: 줄마다 낸 금액(거래 전체 할인의 몫까지 뺀 것)을 그 줄의 분류로, 건수는 대분류마다 한 번', () => {
  assert.deepEqual(catShares(MART), [['식품', 1800], ['유제품', 3500], ['세탁용품', 16000]]);
  const off = { ...MART, amount: 20300, discount: 1000 }; // 1,000 을 1,800 : 3,500 : 16,000 으로
  assert.deepEqual(catShares(off), [['식품', 1800 - 85], ['유제품', 3500 - 164], ['세탁용품', 16000 - 751]]);
  assert.deepEqual(catShares({ id: 'x', cat: '외식', amount: 9000 }), [['외식', 9000]]);
  const bal = canonicalTx({ ...MART, amount: 24300 }); // 배송비 3,000 은 차액 줄로: 거래의 분류
  assert.deepEqual(catShares(bal), [['식품', 1800 + 3000], ['유제품', 3500], ['세탁용품', 16000]]);

  const A = aggregate(cfg, [MART, { id: 'y', date: '2026-12-21 12:00', cat: '외식', amount: 9000 }]);
  assert.equal(A.total, 30300);
  assert.equal(A.count, 2);
  const food = A.byMajor.get('1. Food'), goods = A.byMajor.get('2. Goods');
  assert.deepEqual([food.total, food.count, [...food.subs]], [1800 + 3500 + 9000, 2, [['식품', 1800], ['유제품', 3500], ['외식', 9000]]]);
  assert.deepEqual([goods.total, goods.count, [...goods.subs]], [16000, 1, [['세탁용품', 16000]]]);
  assert.equal(A.bySub.get('세탁용품'), 16000);
  const [m] = monthlySeries(cfg, [MART], '2026-12', 1);
  assert.deepEqual([...m.byMajor], [['1. Food', 5300], ['2. Goods', 16000]]);
});

test('분류 조건·검색은 줄마다 적은 분류도 본다', () => {
  const others = [{ id: 'y', date: '2026-12-21 12:00', cat: '외식', amount: 9000 }];
  const pick = (cat) => selectTxs(cfg, [MART, ...others], { period: '2026-12', cat }).list.map((t) => t.id);
  assert.deepEqual(pick('세탁용품'), ['m1']);
  assert.deepEqual(pick('2. Goods'), ['m1']);
  assert.deepEqual(pick('외식'), ['y']);
  assert.ok(matchTx(cfg, MART, parseQuery('cat:유제품')));
  assert.ok(matchTx(cfg, MART, parseQuery('세탁용품')));
  assert.ok(!matchTx(cfg, MART, parseQuery('cat:외식')));
});

test('renameCat: 거래의 분류와 줄의 분류를 함께 바꾼다', () => {
  assert.deepEqual(renameCat(MART, '세탁용품', '세제류').items[2], { cat: '세제류', item: '세제', amount: 16000 });
  assert.equal(renameCat(MART, '식품', '장보기').cat, '장보기');
  assert.equal(renameCat(MART, '외식', '밖밥'), null);
});

test('validateTx: 줄의 알 수 없는 분류·수입 분류는 주의', () => {
  const r = validateTx(cfg, { ...MART, items: [{ item: '두부', amount: 1800 }, { cat: '없는분류', item: '우유', amount: 3500 }, { cat: '급여', item: '세제', amount: 16000 }] });
  assert.deepEqual(r.filter((w) => w.field === 'items').map((w) => [w.level, w.message]), [
    ['warn', '내역 우유: 알 수 없는 분류: 없는분류'],
    ['warn', '내역 세제: 수입 분류가 지출에 쓰였습니다: 급여'],
  ]);
  assert.deepEqual(validateTx(cfg, MART), []);
});

test('편집기: 줄의 분류를 읽고 그대로 저장, 분류를 비운 줄은 거래의 분류, 첫 줄의 분류가 거래의 분류', () => {
  const d = initDraft(cfg, MART);
  assert.deepEqual(d.lines.map((l) => l.cat ?? ''), ['', '유제품', '세탁용품']);
  assert.equal(d.cat, '식품');
  assert.deepEqual(fromDraft(cfg, d).tx, MART);
  // 첫 줄의 분류를 바꾸면 그것이 거래의 분류, 분류를 비운 줄은 원래 거래의 분류를 줄에 적는다
  const changed = fromDraft(cfg, { ...d, lines: [{ ...d.lines[0], cat: '과일' }, { ...d.lines[1], cat: '' }, d.lines[2]] }).tx;
  assert.equal(changed.cat, '과일');
  assert.deepEqual(changed.items.map((l) => l.cat), [undefined, '식품', '세탁용품']);
  assert.deepEqual(parseLines([{ item: 'a', amount: '1' }, { item: 'b', amount: '2', cat: '음료' }], [], '식품').lines.map((l) => l.cat), ['식품', '음료']);
});

test('netOf: 시트의 줄마다 분류', () => {
  assert.deepEqual(netOf(cfg, MART).lines.map((l) => [l.cat, l.item, l.net]), [['식품', '두부', 1800], ['유제품', '우유', 3500], ['세탁용품', '세제', 16000]]);
  const bal = netOf(cfg, canonicalTx({ ...MART, amount: 24300 }));
  assert.deepEqual(bal.lines.at(-1), { item: BALANCE_LINE, cat: '식품', discounts: [], paid: 3000, earns: [], net: 3000 });
});

test('data:add: 품목마다 cat, 거래의 분류는 지난 기록 → 첫 품목, 모르는 분류는 비운다', () => {
  const history = [{ id: 'h1', date: '2026-12-01 18:00', store: '이마트', cat: '식품', amount: 30000, pay: 'card-a' }];
  const ids = (() => { let n = 0; return () => `r${++n}`; })();
  const p = planRows(cfg, history, [
    { date: '2026-12-21 18:20', amount: 21300, store: '이마트', pay: '신용카드 A', items: [
      { cat: '식품', item: '두부', amount: 1800 }, { cat: '유제품', item: '우유', amount: 3500 }, { cat: '세탁용품', item: '세제', amount: 16000 },
    ] },
    { date: '2026-12-21 19:00', amount: 5000, store: '처음 가게', items: [{ cat: '없는분류', item: 'a', amount: 2000 }, { cat: '음료', item: 'b', amount: 3000 }] },
    { date: '2026-12-21 20:00', amount: 3500, store: '처음 가게 2', items: [{ cat: '유제품', item: '우유', amount: 3500 }] },
    { date: '2026-12-21 21:00', amount: 3500, items: [{ cat: 1, item: '우유', amount: 3500 }] },
  ], { now: '2026-12-22 09:00', newId: ids });
  assert.deepEqual(p[0].tx.items, MART.items);
  assert.equal(p[0].tx.cat, '식품');
  assert.deepEqual([p[1].tx.cat, p[1].tx.items.map((l) => l.cat)], ['음료', [undefined, undefined]], '모르는 분류는 비우고 거래의 분류(첫 분류)를 따른다');
  assert.deepEqual(p[1].warnings, ['지출 분류에 없는 이름이라 비웠어요: 없는분류 (a)']);
  assert.deepEqual([p[2].tx.cat, p[2].tx.items], ['유제품', undefined], '한 품목의 분류는 거래의 분류');
  assert.deepEqual(p[3].errors, ['items 의 1번째의 cat 은 소분류 이름(글자)으로 적어요']);
});
