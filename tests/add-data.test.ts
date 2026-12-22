// @ts-nocheck — 거래 더하기 (tools/add_data.ts): 에이전트가 사진에서 옮긴 거래 목록 → 데이터 저장소의 tx 파일
import { test, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { defaultConfig, normalizeConfig, BALANCE_LINE } from '../src/lib/model.ts';
import { planRows, main, CANCEL_NOTE } from '../tools/add_data.ts';

const NOW = '2026-12-21 09:30';
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '월급통장', kind: 'bank', aliases: ['국민 123'] },
    { id: 'pt', name: '마이포인트', kind: 'point' },
  ],
  cards: [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31, aliases: ['A카드'], earn: { pt: 0.01 } },
    { id: 'chk', name: '체크카드', kind: 'debit', account: 'main' },
  ],
});
const ids = () => { let n = 0; return () => `r${++n}`; };
const row = (o = {}) => ({ date: '2026-12-20 12:30', amount: 10000, ...o });
const plan = (existing, list) => planRows(cfg, existing, list, { now: NOW, newId: ids() });

test('planRows: 모양이 틀린 줄은 막고 무엇을 고칠지 알린다', () => {
  const p = plan([], [
    'x',
    row({ hidden: true }),
    row({ id: 'abc' }),
    row({ category: '외식' }),
    row({ type: 'transfer' }),
    row({ type: 'income', cancel: true }),
    { amount: 1000 },
    row({ date: '언젠가' }),
    row({ amount: -5000 }),
    row({ amount: 0 }),
    row({ amount: '12,000' }),
    row({ amount: 1000.5 }),
    row({ items: [{ item: '우유', amount: 3000 }, { item: '', amount: 1 }] }),
    row({ installments: 99 }),
    row({ store: 3 }),
    row({ keep: 'yes' }),
  ]);
  const errs = p.map((x) => x.errors.join(' | '));
  assert.ok(p.every((x) => x.tx === null && !x.add && x.errors.length), '막힌 줄은 거래가 없다');
  assert.match(errs[0], /객체로/);
  assert.match(errs[1], /감춘 내역은 여기서 만들 수 없어요/);
  assert.match(errs[2], /id 는 도구가 정해요/);
  assert.match(errs[3], /모르는 칸이에요: category \(쓸 수 있는 칸: date, amount, /);
  assert.match(errs[4], /type 은 "income"/);
  assert.match(errs[5], /지출의 취소/);
  assert.match(errs[6], /날짜\(date\)가 없어요/);
  assert.match(errs[7], /날짜를 읽을 수 없어요 \(언젠가\)/);
  for (const i of [8, 9, 10, 11]) assert.match(errs[i], /0보다 큰 원 단위 정수/, `금액 ${i}`);
  assert.match(errs[12], /items 의 2번째/);
  assert.match(errs[13], /2~60 개월/);
  assert.match(errs[14], /store 는 글자로/);
  assert.match(errs[15], /keep 는 true 나 false/);
});

test('planRows: 날짜는 앱처럼 읽고(연도 없으면 가까운 지난 해), 앞날이면 주의만', () => {
  const p = plan([], [row({ date: '12/20 14:05' }), row({ date: '2026-12-20' }), row({ date: '2026-12-25 10:00' }), row({ installments: 1 })]);
  assert.equal(p[0].tx.date, '2026-12-20 14:05');
  assert.equal(p[1].tx.date, '2026-12-20', '시각을 모르면 날짜만');
  assert.deepEqual(p[2].warnings, ['오늘보다 뒤의 날짜예요']);
  assert.ok(p[2].add, '앞날의 날짜는 막지 않는다 (예정된 결제)');
  assert.equal(p[3].tx.installments, undefined, '할부 1개월은 일시불');
});

test('planRows: 지난 기록으로 가게 이름(지점명 차이)·분류·결제수단을 채우고, 설정에 없는 이름은 알린다', () => {
  const history = [
    { id: 'h1', date: '2026-12-01 08:00', store: '스타벅스', cat: '음료', amount: 4500, pay: 'card-a' },
    { id: 'h2', date: '2026-12-05 08:00', store: '스타벅스', cat: '음료', amount: 5000, pay: 'card-a' },
    { id: 'h3', date: '2026-12-03', store: '김밥천국', cat: '외식', amount: 8000, pay: 'chk' },
  ];
  const p = plan(history, [
    row({ store: '스타벅스 강남점', amount: 4500, cat: '카페바' }),
    row({ store: '김밥천국', pay: 'A카드', cat: '외식' }),
    row({ store: '처음 보는 가게', pay: '현대카드(1234)', cat: '없는분류' }),
    row({ store: '새 가게', cat: '외식', pay: '신용카드a' }),
    row({ type: 'income', store: '회사', cat: '급여', pay: '국민 123' }),
    row({ type: 'income', store: '회사', cat: '외식' }),
  ]);
  const [star, kimbap, unknown, fresh, pay, badCat] = p;
  assert.equal(star.tx.store, '스타벅스', '지난 기록의 이름 (지점명 차이)');
  assert.equal(star.raw, '스타벅스 강남점');
  assert.equal(star.tx.cat, '음료', '같은 가게의 지난 기록이 먼저');
  assert.equal(star.tx.pay, 'card-a', '결제수단을 모르면 지난 기록으로');
  assert.deepEqual(star.filled, ['store', 'cat', 'pay']);
  assert.equal(kimbap.tx.pay, 'card-a', '다른 이름(별칭) → id');
  assert.deepEqual(kimbap.filled, [], '적은 분류와 같으면 채웠다고 하지 않는다');
  assert.equal(unknown.tx.pay, '현대카드(1234)', '설정에 없는 결제수단은 적힌 그대로');
  assert.deepEqual(unknown.warnings, ['지출 분류에 없는 이름이라 비웠어요: 없는분류', 'config.json 에 없는 결제수단이에요: 현대카드(1234)']);
  assert.equal(unknown.tx.cat, undefined);
  assert.equal(fresh.tx.cat, '외식', '지난 기록이 없으면 적은 분류');
  assert.equal(fresh.tx.pay, 'card-a', '빈칸·대소문자만 다른 이름');
  assert.deepEqual([pay.tx.type, pay.tx.to, pay.tx.pay, pay.tx.cat, pay.tx.earn], ['income', 'main', undefined, '급여', undefined]);
  assert.equal(badCat.tx.cat, undefined, '수입에 지출 분류는 쓰지 않는다');
  assert.deepEqual(badCat.warnings, ['수입 분류에 없는 이름이라 비웠어요: 외식']);
});

test('planRows: 적립·품목(차액 줄)·할부를 앱 형식으로', () => {
  const p = plan([], [
    row({ store: '김밥천국', amount: 12000, pay: 'card-a', cat: '외식', item: '점심' }),
    row({ amount: 9000, items: [{ item: '우유', amount: 3000 }, { item: '빵', amount: 5000 }] }),
    row({ date: '2026-12-20 13:00', items: [{ item: '책', amount: 10000 }] }),
    row({ date: '2026-12-20 14:00', installments: 3, pay: 'card-a' }),
    row({ date: '2026-12-20 15:00', installments: 3, pay: 'chk' }),
  ]);
  assert.deepEqual(p[0].tx, { id: 'r1', date: '2026-12-20 12:30', cat: '외식', amount: 12000, store: '김밥천국', item: '점심', pay: 'card-a', earn: { pt: 120 } });
  assert.deepEqual(p[1].tx.items, [{ item: '우유', amount: 3000 }, { item: '빵', amount: 5000 }, { item: BALANCE_LINE, amount: 1000 }], '품목 합계가 다르면 차액 줄');
  assert.equal(p[2].tx.item, '책', '품목이 하나면 내역으로');
  assert.equal(p[2].tx.items, undefined);
  assert.equal(p[3].tx.installments, 3);
  assert.equal(p[4].tx.installments, undefined);
  assert.deepEqual(p[4].warnings, ['할부 3개월은 신용카드에만 적어요 (빼고 더해요)']);
  assert.ok(p.every((x) => x.add));
});

test('planRows: 품목마다 할인 전 가격·할인·적립 (포인트 이름 → id), 한 품목이어도 할인·적립이 있으면 품목으로', () => {
  const p = plan([], [
    row({ amount: 23400, pay: 'card-a', items: [{ item: '세제', amount: 15900, discount: 2000, earn: { 마이포인트: 139 } }, { item: '휴지', amount: 9500 }] }),
    row({ date: '2026-12-20 13:00', amount: 13900, items: [{ item: '세제', amount: 15900, discount: 2000 }] }),
    row({ date: '2026-12-20 14:00', amount: 1000, items: [{ item: '물', amount: 1000, earn: { 모르는포인트: 5 } }] }),
    row({ date: '2026-12-20 15:00', items: [{ item: 'A', amount: 1000, discount: -1 }, { item: 'B', amount: 1, earn: { pt: 0 } }, { item: 'C', amount: 1, note: 'x' }] }),
    row({ date: '2026-12-21 09:00', cancel: true, amount: 7000, items: [{ item: 'A', amount: 8000, discount: 1000, earn: { pt: 10 } }] }),
  ]);
  assert.deepEqual(p[0].tx.items, [{ item: '세제', amount: 15900, discount: 2000, earn: { pt: 139 } }, { item: '휴지', amount: 9500 }]);
  assert.deepEqual(p[0].tx.earn, { pt: 234 }, '카드 적립은 규칙대로 거래 전체에');
  assert.deepEqual(p[1].tx.items, [{ item: '세제', amount: 15900, discount: 2000 }]);
  assert.equal(p[1].tx.amount, 13900);
  assert.deepEqual(p[2].warnings, ['config.json 에 없는 포인트예요: 모르는포인트 (물 적립)']);
  assert.deepEqual(p[3].errors, [
    'items 의 1번째의 discount(할인)는 {"할인 이름": 금액} 이나 0 이상의 정수로 적어요',
    'items 의 2번째의 earn 적립량은 양수로 적어요 (pt)',
    'items 의 3번째에 모르는 칸이에요: note (쓸 수 있는 칸: cat, item, amount, discount, earn)',
  ]);
  assert.deepEqual(p[4].tx.items, [{ item: 'A', amount: -8000, discount: -1000 }], '취소는 품목도 음수, 품목 적립은 적지 않는다');
  assert.equal(p[4].tx.amount, -7000);
  assert.ok(p[4].warnings.includes('취소의 품목 적립은 적지 않아요 (원래 결제의 적립을 되돌려요)'));
});

test('planRows: 품목마다 여러 할인 {이름: 금액}, 결제 전체 할인(discount)', () => {
  const p = plan([], [
    row({ amount: 19400, pay: 'card-a', items: [{ item: '세제', amount: 15900, discount: { 상품쿠폰: 2000, ' 카드  즉시할인 ': 1000 } }, { item: '휴지', amount: 9500 }], discount: { 장바구니쿠폰: 3000 } }),
    row({ date: '2026-12-20 13:00', amount: 9000, item: '점심', discount: { 카드할인: 1000 } }),
    row({ date: '2026-12-20 14:00', amount: 9000, items: [{ item: '점심', amount: 10000 }], discount: 1000 }),
    row({ date: '2026-12-20 15:00', items: [{ item: 'A', amount: 1000, discount: { 쿠폰: 0 } }], discount: { 쿠폰: -1 } }),
    row({ date: '2026-12-20 16:00', discount: [1000] }),
    row({ date: '2026-12-21 09:00', cancel: true, amount: 9000, items: [{ item: '점심', amount: 10000 }], discount: { 카드할인: 1000 } }),
    row({ type: 'income', date: '2026-12-25 09:00', pay: 'main', discount: { 쿠폰: 1000 } }),
  ]);
  assert.deepEqual(p[0].tx.items, [{ item: '세제', amount: 15900, discount: { 상품쿠폰: 2000, '카드 즉시할인': 1000 } }, { item: '휴지', amount: 9500 }]);
  assert.deepEqual([p[0].tx.discount, p[0].tx.amount], [{ 장바구니쿠폰: 3000 }, 19400], '합계가 맞으면 차액 줄 없이');
  assert.deepEqual(p[0].tx.earn, { pt: 194 }, '카드 적립은 낸 금액으로');
  assert.deepEqual([p[1].tx.items, p[1].tx.item, p[1].tx.discount], [undefined, '점심', { 카드할인: 1000 }], '품목 없이 전체 할인만');
  assert.deepEqual([p[2].tx.items, p[2].tx.discount], [[{ item: '점심', amount: 10000 }], 1000], '전체 할인이 있으면 품목 하나도 할인 전 가격으로 남긴다');
  assert.deepEqual(p[3].errors, [
    'items 의 1번째의 discount(할인) 금액은 0보다 큰 정수로 적어요 (쿠폰)',
    'discount(결제 전체 할인) 금액은 0보다 큰 정수로 적어요 (쿠폰)',
  ]);
  assert.deepEqual(p[4].errors, ['discount(결제 전체 할인)는 {"할인 이름": 금액} 이나 0 이상의 정수로 적어요']);
  assert.deepEqual([p[5].tx.amount, p[5].tx.items, p[5].tx.discount], [-9000, [{ item: '점심', amount: -10000 }], { 카드할인: -1000 }], '취소는 할인도 음수');
  assert.equal(p[6].tx.discount, undefined);
  assert.ok(p[6].warnings.includes('수입에는 할인(discount)을 적지 않아요'));
});

const existing = [
  { id: 'e1', date: '2026-12-10 12:00', store: '쿠팡', cat: '온라인', amount: 30000, pay: 'card-a', earn: { pt: 300 } },
  { id: 'e2', date: '2026-12-18 08:40', store: '스타벅스', cat: '음료', amount: 4500, pay: 'card-a' },
  { id: 'e3', date: '2026-12-02', hidden: true, enc: 'v1.abc' },
  { id: 'e6', date: '2026-12-19 10:00', store: '편의점', cat: '간식', amount: 5000, pay: 'card-a' },
];

test('planRows: 취소는 음수로, 같은 카드·같은 금액의 31일 안 결제에 이어 가게·분류를 따르고 적립을 되돌린다', () => {
  const p = plan(existing, [
    row({ cancel: true, amount: 30000, pay: 'card-a' }),
    row({ cancel: true, amount: 7777, pay: 'card-a', store: '어딘가' }),
  ]);
  assert.equal(p[0].original.id, 'e1');
  assert.deepEqual(p[0].tx, { id: 'r1', date: '2026-12-20 12:30', cat: '온라인', amount: -30000, store: '쿠팡', pay: 'card-a', earn: { pt: -300 }, refundOf: 'e1' });
  assert.deepEqual(p[0].warnings, []);
  assert.equal(p[1].original, undefined);
  assert.equal(p[1].tx.memo, CANCEL_NOTE, '원래 결제를 찾지 못한 취소는 메모를 남긴다');
  assert.equal(p[1].tx.amount, -7777);
  assert.match(p[1].warnings[0], /원래 결제를 찾지 못했어요/);
  assert.ok(p.every((x) => x.add));

  const refunded = [...existing, { id: 'e5', date: '2026-12-11', amount: -30000, pay: 'card-a', refundOf: 'e1' }];
  assert.equal(plan(refunded, [row({ cancel: true, amount: 30000, pay: 'card-a' })])[0].original, undefined, '이미 환불된 결제는 다시 잇지 않는다');
  assert.equal(plan(existing, [row({ cancel: true, amount: 30000, pay: 'card-a', date: '2027-01-12' })])[0].original, undefined, '31일보다 오래된 결제');
  assert.equal(plan(existing, [row({ cancel: true, amount: 30000, pay: 'chk' })])[0].original, undefined, '결제수단이 둘 다 있으면 같아야 한다');
});

test('planRows: 같은 목록의 결제를 잇되, 건너뛸 결제(이미 있는 내역을 다시 찍은 것) 대신 이미 있는 내역을 잇는다', () => {
  const p = plan(existing, [
    row({ date: '2026-12-20 10:00', amount: 6000, pay: 'card-a', store: '문구점', cat: '기타' }),
    row({ date: '2026-12-20 18:00', amount: 6000, pay: 'card-a', cancel: true }),
    row({ date: '2026-12-19 10:01', amount: 5000, store: '편의점', pay: 'card-a' }),
    row({ date: '2026-12-20 11:00', amount: 5000, pay: 'card-a', cancel: true }),
  ]);
  assert.equal(p[1].tx.refundOf, 'r1');
  assert.equal(p[1].originalRow, 1);
  assert.equal(p[1].tx.store, '문구점');
  assert.deepEqual(p[1].tx.earn, { pt: -60 }, '같은 목록 결제의 적립도 되돌린다');
  assert.equal(p[2].dupOf.id, 'e6');
  assert.equal(p[2].add, false);
  assert.equal(p[3].tx.refundOf, 'e6', '건너뛴 줄이 아니라 이미 있는 결제');
  assert.equal(p[3].originalRow, undefined);
  assert.deepEqual(p.map((x) => x.add), [true, true, false, true]);
});

test('planRows: 이미 있는 내역과 같은 줄·같은 목록에서 겹쳐 찍은 줄(둘 다 시각이 있으면 10분 안)은 건너뛰고, keep 이면 더한다', () => {
  const p = plan(existing, [
    row({ date: '2026-12-18 08:41', amount: 4500, store: '스타벅스', pay: 'card-a' }),
    row({ date: '2026-12-20 09:10', amount: 4500, store: '카페', pay: 'chk' }),
    row({ date: '2026-12-20 09:12', amount: 4500, store: '카페', pay: 'chk' }),
    row({ date: '2026-12-20 15:20', amount: 4500, store: '카페', pay: 'chk' }),
    row({ date: '2026-12-20', amount: 4500, store: '카페', pay: 'chk' }),
    row({ date: '2026-12-18 15:00', amount: 4500, store: '스타벅스', pay: 'card-a', keep: true }),
  ]);
  assert.equal(p[0].dupOf.id, 'e2');
  assert.deepEqual(p.map((x) => x.twinOf ?? null), [null, null, 2, null, 2, null]);
  assert.deepEqual(p.map((x) => x.add), [false, true, false, true, false, true], '같은 날 다른 시각에 같은 금액을 낸 것(4번)은 다른 거래');
  assert.ok(!p[5].dupOf, '이미 있는 내역 하나는 한 줄과만 짝짓는다');
  const kept = plan(existing, [row({ date: '2026-12-18 15:00', amount: 4500, store: '스타벅스', pay: 'card-a', keep: true })])[0];
  assert.equal(kept.dupOf.id, 'e2');
  assert.equal(kept.add, true, 'keep 이면 같아 보여도 더한다');
});

/* ---------- main ---------- */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-add-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));
let seq = 0;
const tmpDir = (name = 'd') => {
  const d = path.join(TMP, `${name}-${++seq}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
};
const CONFIG = JSON.stringify(cfg, null, 2) + '\n';
const TX2026 = '[\n  {"id":"e2","date":"2026-12-18 08:40","amount":4500,"cat":"음료","store":"스타벅스","pay":"card-a"},\n  {"id":"e1","date":"2026-12-10 12:00","amount":30000,"cat":"온라인","store":"쿠팡","pay":"card-a","earn":{"pt":300}}\n]\n';
const TX2025 = '[\n  {"id":"o1","date":"2025-03-01","amount":1000,"cat":"식품"}\n]\n';
/** 데이터 폴더 하나 + 거래 목록 */
function setup(rows) {
  const dir = tmpDir('add');
  put(path.join(dir, 'data/config.json'), CONFIG);
  put(path.join(dir, 'data/tx/2026.json'), TX2026);
  put(path.join(dir, 'data/tx/2025.json'), TX2025);
  put(path.join(dir, 'rows.json'), rows);
  return dir;
}
function run(argv, env) {
  const out = [], err = [];
  const code = main(argv, { repoRoot: null, now: NOW, newId: ids(), log: (s) => out.push(s), error: (s) => err.push(s), ...env });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()
  .map((p) => [p, fs.statSync(path.join(dir, p)).isFile() ? fs.readFileSync(path.join(dir, p), 'utf8') : '(폴더)']));

test('data:add: 옵션·거래 목록이 틀리면 한국어로 알리고 아무것도 쓰지 않는다', () => {
  const dir = setup([row({ store: '김밥천국' }), row({ amount: -1 })]);
  const before = snapshot(dir);
  const cases = [
    [[], /거래 목록\(JSON\) 파일 경로를 적어/],
    [['rows.json'], /데이터 저장소 폴더를 적어/],
    [['rows.json', '--data'], /--data 다음에/],
    [['rows.json', '--data', 'data', '--dryrun'], /알 수 없는 옵션입니다: --dryrun/],
    [['rows.json', 'more.json', '--data', 'data'], /인자가 너무 많습니다/],
  ];
  for (const [argv, msg] of cases) {
    const r = run(argv, { cwd: dir });
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.err, msg);
    assert.match(r.err, /사용법: npm run data:add/);
  }
  let r = run(['rows.json', '--data', 'data'], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.err, /고칠 곳이 있어 아무것도 쓰지 않았습니다 \(1줄\):\n {2}2번 줄: 금액은/);
  put(path.join(dir, 'obj.json'), { rows: [] });
  r = run(['obj.json', '--data', 'data'], { cwd: dir });
  assert.match(r.err, /맨 바깥은 거래의 목록/);
  put(path.join(dir, 'empty.json'), []);
  assert.match(run(['empty.json', '--data', 'data'], { cwd: dir }).err, /비어 있습니다/);
  assert.match(run(['none.json', '--data', 'data'], { cwd: dir }).err, /거래 목록을 읽을 수 없습니다: none\.json/);
  r = run(['rows.json', '--data', 'nodata'], { cwd: dir });
  assert.equal(r.code, 3);
  assert.match(r.err, /config\.json 이 없습니다/);
  put(path.join(dir, 'bad/config.json'), CONFIG);
  put(path.join(dir, 'bad/tx/2026.json'), '[{"id": ');
  r = run(['rows.json', '--data', 'bad'], { cwd: dir });
  assert.equal(r.code, 3);
  assert.match(r.err, /읽을 수 없어 쓰지 않습니다:\n {2}bad\/tx\/2026\.json: /);
  delete before['bad'];
  assert.deepEqual(Object.fromEntries(Object.entries(snapshot(dir)).filter(([p]) => !/^(bad|obj|empty)/.test(p))), before);
  assert.equal(run(['--help'], { cwd: dir }).code, 0);
});

test('data:add: --dry-run 은 보여 주기만, 쓰면 새 내역이 든 tx 파일만 바뀌고 기존 줄·config.json 은 그대로', () => {
  const dir = setup([
    row({ store: '스타벅스 강남점', amount: 4500, date: '2026-12-18 08:41' }),
    row({ store: '김밥천국', amount: 12000, pay: 'A카드', cat: '외식', item: '점심' }),
    row({ cancel: true, amount: 30000, pay: 'card-a', date: '2026-12-21 09:00' }),
  ]);
  const before = snapshot(dir);
  let r = run(['rows.json', '--data', 'data', '--dry-run'], { cwd: dir });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(dir), before, '--dry-run 은 쓰지 않는다');
  assert.match(r.out, /^ {2}1\. \[건너뜀\] 2026-12-18 08:41 {2}지출 4,500원 {2}스타벅스 · 음료 · 신용카드 A$/m);
  assert.match(r.out, /이미 있는 내역과 같아 보여요: 2026-12-18 08:40 스타벅스 4,500원 \(id e2\)/);
  assert.match(r.out, /"keep": true/);
  assert.match(r.out, /^ {2}2\. 2026-12-20 12:30 {2}지출 12,000원 {2}김밥천국 · 외식 · 신용카드 A · 점심$/m);
  assert.match(r.out, /2026-12-10 12:00 쿠팡 30,000원 결제의 취소로 이었어요/);
  put(path.join(dir, 'items.json'), [row({ amount: 23400, pay: 'card-a', store: '쿠팡', items: [{ item: '세제', amount: 15900, discount: 2000, earn: { 마이포인트: 139 } }, { item: '휴지', amount: 9500 }] })]);
  const items = run(['items.json', '--data', 'data', '--dry-run'], { cwd: dir });
  assert.match(items.out, /^ {7}ㄴ 세제 15,900원 \(할인 -2,000원 · 마이포인트 \+139\)$/m);
  assert.match(items.out, /^ {7}ㄴ 휴지 9,500원$/m);
  put(path.join(dir, 'stacked.json'), [row({ amount: 19400, pay: 'card-a', store: '쿠팡', items: [{ item: '세제', amount: 15900, discount: { 상품쿠폰: 2000, 카드즉시할인: 1000 } }, { item: '휴지', amount: 9500 }], discount: { 장바구니쿠폰: 3000 } })]);
  const stacked = run(['stacked.json', '--data', 'data', '--dry-run'], { cwd: dir });
  assert.match(stacked.out, /^ {7}ㄴ 세제 15,900원 \(상품쿠폰 -2,000원 · 카드즉시할인 -1,000원\)$/m);
  assert.match(stacked.out, /^ {7}ㄴ 전체 할인: 장바구니쿠폰 -3,000원$/m);
  assert.match(r.out, /더할 내역 2건 · 건너뜀 1건\. --dry-run 이라 쓰지 않았습니다 \(쓸 파일: data\/tx\/2026\.json\)/);

  r = run(['rows.json', '--data', 'data'], { cwd: dir });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /✓ data\/tx\/2026\.json {2}새 내역 2건/);
  assert.match(r.out, /npm run data:check -- --data data/);
  const after = snapshot(dir);
  assert.equal(after['data/config.json'], CONFIG, 'config.json 은 그대로');
  assert.equal(after['data/tx/2025.json'], TX2025, '새 내역이 없는 파일은 그대로');
  const lines = after['data/tx/2026.json'].split('\n');
  for (const old of TX2026.split('\n').filter((l) => l.includes('"id"'))) assert.ok(lines.includes(old.replace(/,$/, '')) || lines.includes(old), `기존 줄 그대로: ${old}`);
  const txs = JSON.parse(after['data/tx/2026.json']);
  assert.deepEqual(txs.map((t) => t.id), ['r3', 'r2', 'e2', 'e1'], '앱처럼 최근 것이 위');
  assert.equal(txs[0].refundOf, 'e1');

  // 같은 목록을 다시 넣으면 모두 건너뛴다
  r = run(['rows.json', '--data', 'data'], { cwd: dir });
  assert.equal(r.code, 0);
  assert.match(r.out, /더할 내역 0건 · 건너뜀 3건\. 새로 쓸 내역이 없습니다/);
  assert.deepEqual(snapshot(dir), after);
});

test('planRows: 새 id 는 지금 내역의 id 와 겹치지 않는다', () => {
  const p = plan([{ id: 'r1', date: '2025-01-01', amount: 1 }, { id: 'r2', date: '2025-01-01', amount: 1 }], [row(), row({ date: '2026-12-21 08:00' })]);
  assert.deepEqual(p.map((x) => x.tx.id), ['r3', 'r4']);
});

test.runIf(spawnSync('git', ['--version']).status === 0)('data:add: 공개 저장소 안에서는 .gitignore 된 곳에만 쓴다', () => {
  const repo = setup([row({ store: '김밥천국' })]);
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  put(path.join(repo, '.gitignore'), 'ignored/\n');
  const r = run(['rows.json', '--data', 'data'], { cwd: repo, repoRoot: repo });
  assert.equal(r.code, 3);
  assert.match(r.err, /\.gitignore 되지 않은 곳이라 쓰지 않습니다[^\n]*\n {2}data\/tx\/2026\.json/);
  fs.cpSync(path.join(repo, 'data'), path.join(repo, 'ignored'), { recursive: true });
  assert.equal(run(['rows.json', '--data', 'ignored'], { cwd: repo, repoRoot: repo }).code, 0);
});

test('data:add: npm run data:add 처럼 run.mjs 로 실행해도 같은 규칙을 따른다', () => {
  const ROOT = path.resolve(import.meta.dirname, '..');
  const dir = setup([row({ store: '김밥천국', date: '2026-01-05 12:00' })]);
  const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'tools/run.mjs'), path.join(ROOT, 'tools/add_data.ts'), ...args], { cwd: dir, encoding: 'utf8' });
  let r = cli('rows.json');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /데이터 저장소 폴더를 적어/);
  r = cli('rows.json', '--data', 'data');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /새 내역 1건/);
  const txs = JSON.parse(fs.readFileSync(path.join(dir, 'data/tx/2026.json'), 'utf8'));
  assert.equal(txs.length, 3);
  assert.match(txs.at(-1).id, /^[0-9a-z]{13}$/, '앱과 같은 모양의 새 id');
});
