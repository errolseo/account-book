// @ts-nocheck — 데이터 모델·유틸: 날짜(한국 시간), id·해시, 가게 이름 키, 파일 읽기/쓰기(바뀐 것만 다시 쓰기)
import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { normDate, DATA_TZ, hash64, normStore, newId, randomId, stable } from '../src/lib/util.ts';
import {
  TX_KEYS, extraKeys, canonicalTx, compareTx, normalizeTx, parseFiles, buildFiles, serializeTxFile,
  normalizeConfig, serializeConfig, defaultConfig, payList, unionConfig,
} from '../src/lib/model.ts';

/* ---------- 날짜 ---------- */
test('normDate: 점·빗금·붙여 쓴 날짜와 시각을 YYYY-MM-DD HH:MM 으로', () => {
  const cases = {
    '2026-12-07': '2026-12-07',
    '2026.12.7': '2026-12-07',
    '2026. 12. 7.': '2026-12-07',
    '2026/12/07': '2026-12-07',
    '20261207': '2026-12-07',
    '2026.12.7 9:05': '2026-12-07 09:05',
    '2026-12-07T09:05:33': '2026-12-07 09:05',
    '2026-12-07 09:05:33.123': '2026-12-07 09:05',
    '2026/12/07 21:30': '2026-12-07 21:30',
    '202612070905': '2026-12-07 09:05',
    '20261207093059': '2026-12-07 09:30',
    '20261207 0930': '2026-12-07 09:30',
    '20261207T09:30': '2026-12-07 09:30',
    '  2026-12-07 09:05  ': '2026-12-07 09:05',
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(normDate(input), want, input);
  assert.equal(normDate(20261207), '2026-12-07', '숫자도');
  assert.equal(normDate(null), '');
  assert.equal(normDate(''), '');
  assert.equal(normDate(new Date(2026, 11, 7, 9, 5, 30)), '2026-12-07 09:05', 'Date 는 지금처럼 기기 시각');
});

test('normDate: 시간대(Z, ±HH:MM, ±HHMM)가 붙으면 한국 시간으로 — 자정·연말을 넘는 경우', () => {
  const cases = {
    '2026-12-31T15:30:00Z': '2027-01-01 00:30',
    '2026-11-30T16:30:00Z': '2026-12-01 01:30',
    '2026-12-17T20:30:00Z': '2026-12-18 05:30',
    '2026-12-17T14:59:59.999Z': '2026-12-17 23:59',
    '2026-12-17T15:00:00Z': '2026-12-18 00:00',
    '2026-02-28T15:00:00Z': '2026-03-01 00:00',
    '2026-12-07T09:05:00+09:00': '2026-12-07 09:05',
    '2026-12-07T09:05+0900': '2026-12-07 09:05',
    '2026-12-07T20:00:00-05:00': '2026-12-08 10:00',
    '2026-12-07 20:00:00 -0500': '2026-12-08 10:00',
    '2027-01-01T00:30:00+14:00': '2026-12-31 19:30',
    '20261231T153000Z': '2027-01-01 00:30',
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(normDate(input), want, input);
});

test('normDate: 해석할 수 없거나 없는 날짜·시각은 받은 그대로 (검사에서 걸러낸다)', () => {
  const bad = ['abc', '12/17/2026', '2026년 12월 17일', '2026-13-01', '2026-02-30', '20261345', '2026-12-07 25:00',
    '2026-12-07 09:75', '2026-12-071', '2026-12-07 9:05 PM', '2026-12-07T09:05:00+25:00', '2026120709', '2026-12-07T'];
  for (const s of bad) assert.equal(normDate(s), s, s);
});

test('normDate: 기기 시간대와 무관 (TZ 를 바꿔 가며 같은 결과)', () => {
  const inputs = ['2026-12-31T15:30:00Z', '2026-12-07T20:00:00-05:00', '2026-12-07T09:05+09:00', '2026-12-07 09:05', '20261207'];
  const want = ['2027-01-01 00:30', '2026-12-08 10:00', '2026-12-07 09:05', '2026-12-07 09:05', '2026-12-07'];
  const old = process.env.TZ, offsets = new Set();
  try {
    for (const tz of ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Seoul']) {
      process.env.TZ = tz;
      offsets.add(new Date(2026, 0, 1).getTimezoneOffset());
      assert.deepEqual(inputs.map(normDate), want, tz);
    }
  } finally {
    if (old === undefined) delete process.env.TZ; else process.env.TZ = old;
  }
  assert.equal(offsets.size, 4, '시간대가 실제로 바뀌었어야 한다');
  assert.equal(DATA_TZ, 'Asia/Seoul');
});

/* ---------- id · 해시 · 가게 이름 ---------- */
test('hash64: FNV-1a 64bit(UTF-8), base36 13자, 언제 어디서나 같은 값 (id 없는 문서의 h id)', () => {
  const b36 = (hex) => BigInt('0x' + hex).toString(36).padStart(13, '0');
  assert.equal(hash64(''), b36('cbf29ce484222325'));
  assert.equal(hash64('a'), b36('af63dc4c8601ec8c'));
  assert.equal(hash64('foobar'), b36('85944171f73967e8'));
  // 저장된 id 가 바뀌면 안 되므로 값을 고정한다 (다른 구현으로 계산해 맞춘 값)
  assert.equal(hash64('card-shinhan|12345678 2026-12-17 12:47'), '328zqkzpe75oa');
  assert.equal(hash64('gmail-coupang|<20261217.abc@coupang.com>'), '1cpn7h1g5iriu');
  assert.equal(hash64('스타벅스'), '2t36y5nrugaex');
  assert.notEqual(hash64('card-a|r1'), hash64('card-b|r1'));
});

test('newId: 만든 시각(base36 9자) + 무작위 4자 — 나중에 만든 id 가 뒤로 정렬', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const a = newId(), b = newId();
    assert.match(a, /^[0-9a-z]{13}$/);
    assert.equal(a.slice(0, 9), Date.UTC(2030, 0, 1).toString(36).padStart(9, '0'));
    assert.ok(a < b, '같은 ms 에 만들어도 나중 것이 뒤');
    vi.setSystemTime(new Date('2030-01-01T00:00:01Z'));
    assert.equal(newId().slice(0, 9), Date.UTC(2030, 0, 1, 0, 0, 1).toString(36).padStart(9, '0'));
    const many = Array.from({ length: 200 }, () => newId());
    assert.deepEqual([...many].sort(), many);
    assert.equal(new Set(many).size, many.length);
  } finally {
    vi.useRealTimers();
  }
  assert.match(newId(5), /^[0-9a-z]{5}$/, 'len 을 주면 예전처럼 짧은 무작위 id');
  assert.match(randomId(8), /^[0-9a-z]{8}$/);
});

test('normStore: 가게 이름 비교 키 (회사 표기·지점명·기호 제거)', () => {
  const cases = {
    '스타벅스 강남역점': '스타벅스',
    '(주)우아한형제들': '우아한형제들',
    '㈜ 이마트 성수점': '이마트',
    '주식회사 쿠팡': '쿠팡',
    '유한회사 무신사': '무신사',
    '(유)한빛상사': '한빛상사',
    'STARBUCKS Gangnam': 'starbucksgangnam',
    'ＧＳ２５ 역삼점': 'gs25',
    '편의점': '편의점',
    '- 강남점': '강남점',
    '  Coupang!! (쿠팡) ': 'coupang쿠팡',
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(normStore(input), want, input);
  for (const empty of ['', null, undefined, '   ']) assert.equal(normStore(empty), '');
});

/* ---------- 거래 문서 ---------- */
test('TX_KEYS: 환불 원거래(refundOf)와 point 는 알려진 키 — 칩으로 안 보이고 순서가 고정된다. 모르는 키는 뒤에 그대로', () => {
  assert.deepEqual([...TX_KEYS], ['id', 'date', 'type', 'hidden', 'cat', 'amount', 'expr', 'store', 'item', 'items', 'discount', 'pay',
    'installments', 'earn', 'account', 'point', 'from', 'to', 'toAmount', 'card', 'balance', 'units', 'tags', 'memo',
    'refundOf', 'enc']);
  const t = { zz: 1, src: { via: 'card-a', ref: 'r1' }, refundOf: 'p1', point: 'pt', memo: 'm', amount: -1000, date: '2026-12-20', id: 'x' };
  assert.deepEqual(extraKeys(t), ['zz', 'src']);
  assert.deepEqual(Object.keys(canonicalTx(t)), ['id', 'date', 'amount', 'point', 'memo', 'refundOf', 'zz', 'src']);
  assert.deepEqual(canonicalTx(t).src, t.src, '모르는 키의 값도 그대로');
});

test('compareTx / serializeTxFile: 최신순 — 날짜 내림차순, 같은 날짜는 id 내림차순, 한 줄에 한 건', () => {
  const txs = [
    { id: 'a', date: '2026-12-17', amount: 1 },
    { id: 'c', date: '2026-12-17', amount: 1 },
    { id: 'b', date: '2026-12-18 09:00', amount: 1 },
    { id: 'z', date: '2026-12-16', amount: 1 },
    { id: 'n', amount: 1 },
  ];
  assert.deepEqual([...txs].sort(compareTx).map((t) => t.id), ['b', 'c', 'a', 'z', 'n']);
  const text = serializeTxFile(txs);
  assert.deepEqual(JSON.parse(text).map((t) => t.id), ['b', 'c', 'a', 'z', 'n']);
  assert.equal(text.split('\n').length, txs.length + 3, '[ , 한 줄씩, ] , 끝 줄바꿈');
  assert.equal(compareTx({ id: 'a', date: 'd' }, { id: 'a', date: 'd' }), 0);
  const older = newId(), newer = newId();
  assert.ok(compareTx({ date: '2026-12-17', id: newer }, { date: '2026-12-17', id: older }) < 0, '같은 날은 나중에 만든 것이 위');
});

test('compareTx: 같은 날짜면 새 id(시각순)가 예전 무작위 id·해시 id 등보다 위 (오늘 적은 것이 아래로 밀리지 않는다)', () => {
  const at = (ms, tail = 'abcd') => ms.toString(36).padStart(9, '0') + tail; // newId 와 같은 모양
  const t1 = at(Date.UTC(2026, 11, 20, 3)), t2 = at(Date.UTC(2026, 11, 21, 3), '0000'), t3 = newId();
  const legacy = ['zzzzzzzzzz', 'a1b2c3d4e5'], others = ['i328zqkzpe75oa', 'h' + hash64('x'), 'xabcdef0123', 'demo0001', 'h1-2'];
  const day = (id) => ({ id, date: '2026-12-17' });
  const docs = [...legacy, t1, ...others, t3, t2].map(day);
  const order = [...docs].sort(compareTx).map((t) => t.id);
  assert.deepEqual(order.slice(0, 3), [t3, t2, t1], '새 id 끼리는 나중에 만든 것이 위');
  assert.deepEqual(order.slice(3), [...legacy, ...others].sort().reverse(), '나머지는 예전처럼 id 내림차순');
  assert.deepEqual([...docs].reverse().sort(compareTx).map((t) => t.id), order, '입력 순서와 무관 (결정적)');
  assert.ok(compareTx({ id: 'zzzzzzzzzz', date: '2026-12-18' }, { id: t3, date: '2026-12-17' }) < 0, '날짜가 먼저');
  assert.ok(compareTx({ id: t1, date: '2026-12-17 09:00' }, { id: 'zzzzzzzzzz', date: '2026-12-17 09:01' }) > 0, '시각이 다르면 시각순');
  assert.equal(compareTx(day(t1), day(t1)), 0);
});

test('payList: 나눠 낸 금액이 글자여도 읽는다 (1,800 · 식), 읽을 수 없으면 0, 빈 칸은 나머지', () => {
  const brief = (t) => payList(t).map((p) => [p.method, p.amount]);
  assert.deepEqual(brief({ amount: 1900, pay: { 'cvs-pt': '1,800', check: null } }), [['cvs-pt', 1800], ['check', 100]]);
  assert.deepEqual(brief({ amount: 1900, pay: [{ method: 'cvs-pt', amount: '=2000-200' }, 'check'] }), [['cvs-pt', 1800], ['check', 100]]);
  assert.deepEqual(brief({ amount: 1900, pay: [{ m: 'cvs-pt', amt: '1,800원' }, { method: 'check', amount: '' }] }), [['cvs-pt', 1800], ['check', 100]]);
  assert.deepEqual(brief({ amount: 1900, pay: { 'cvs-pt': 'abc', check: null } }), [['cvs-pt', 0], ['check', 1900]]);
  assert.deepEqual(brief({ amount: 1900, pay: { 'cvs-pt': { amount: '1,000' }, check: 900 } }), [['cvs-pt', 1000], ['check', 900]]);
});

test('normalizeTx: 날짜(한국 시간)·문자열 금액, 금액이 없으면 내역 줄 합계, 원래 객체는 그대로', () => {
  assert.deepEqual(normalizeTx({ id: 'a', date: '2026-12-31T15:30:00Z', amount: '=1900-1800' }),
    { id: 'a', date: '2027-01-01 00:30', amount: 100, expr: '1900-1800' });
  assert.equal(normalizeTx({ items: [{ item: 'A', amount: 1000 }, { item: 'B', amount: '500*2' }] }).amount, 2000);
  assert.equal(normalizeTx({ type: 'income', amount: '', items: [{ amount: 7 }] }).amount, 7);
  assert.equal(normalizeTx({ amount: 1500, items: [{ amount: 1000 }, { amount: 1000 }] }).amount, 1500, '금액이 있으면 그대로');
  assert.equal(normalizeTx({ type: 'transfer', items: [{ amount: 1 }] }).amount, undefined, '지출·수입만');
  const raw = { date: '2026.12.7', amount: '1,000' };
  normalizeTx(raw);
  assert.deepEqual(raw, { date: '2026.12.7', amount: '1,000' });
});

test('normalizeConfig: 모르는 키(예전 storeAliases·importIgnore 포함)는 값 그대로 아는 키 뒤에 보존한다', () => {
  const old = { importIgnore: ['i1', 'i1', ''], storeAliases: { cu: 'CU', bad: 1 } };
  const c = normalizeConfig({ theme: { dark: true }, ...old, ...defaultConfig() });
  assert.deepEqual([c.theme, c.importIgnore, c.storeAliases], [{ dark: true }, old.importIgnore, old.storeAliases], '정리하지 않고 그대로');
  assert.deepEqual(normalizeConfig(c), c, '두 번 정리해도 같다');
  const text = serializeConfig(c);
  assert.deepEqual(normalizeConfig(JSON.parse(text)), c, '쓰고 다시 읽어도 같다');
  assert.ok(text.indexOf('"cards"') < text.indexOf('"theme"') && text.indexOf('"theme"') < text.indexOf('"storeAliases"'), '아는 키 다음에 원래 순서로');
});

test('normalizeConfig: catAliases 는 글자 → 글자 맵, 비면 뺀다', () => {
  const c = normalizeConfig({ ...defaultConfig(), catAliases: { 야식: '간식', bad: 1, '': '외식' } });
  assert.deepEqual(c.catAliases, { 야식: '간식' });
  assert.ok(!('catAliases' in normalizeConfig({ ...defaultConfig(), catAliases: {} })));
  assert.ok(!('catAliases' in normalizeConfig({ ...defaultConfig(), catAliases: 'x' })));
});

test('unionConfig: 있는 값은 그대로, 없는 분류·소분류·계좌·카드·키만 더하고 더한 것을 알려 준다 (원래 설정은 그대로)', () => {
  const cur = normalizeConfig({
    ...defaultConfig(),
    categories: [{ name: 'Food', subs: ['식품'] }],
    accounts: [{ id: 'cash', name: '내 현금', kind: 'cash' }],
    catAliases: { 점심: '외식' },
  });
  const before = structuredClone(cur);
  const inc = {
    categories: [{ name: 'Food', subs: ['식품', '외식', ''] }, { name: '새 분류', subs: ['a'] }, { subs: ['이름 없음'] }],
    accounts: [{ id: 'cash', name: '덮어쓰면 안 됨', kind: 'cash' }, { id: 'bank', name: '은행', kind: 'bank' }, { name: 'id 없음' }],
    cards: [{ id: 'c1', name: '카드' }],
    catAliases: { 점심: '회사', 야식: '간식' },
    vault: { v: 1, salt: 's' }, settings: { theme: 'dark' }, version: 9,
  };
  const { config: c, added } = unionConfig(cur, inc);
  assert.deepEqual(cur, before, '원래 설정은 바꾸지 않는다');
  assert.deepEqual(c.categories.map((x) => [x.name, x.subs]), [['Food', ['식품', '외식']], ['새 분류', ['a']]]);
  assert.deepEqual(c.accounts.map((a) => [a.id, a.name]), [['cash', '내 현금'], ['bank', '은행']]);
  assert.deepEqual(c.cards.map((a) => a.id), ['c1']);
  assert.deepEqual(c.catAliases, { 점심: '외식', 야식: '간식' }, '있는 별칭은 그대로');
  assert.deepEqual([c.vault, c.settings, c.version], [{ v: 1, salt: 's' }, { theme: 'dark' }, 1]);
  assert.deepEqual(added, ['소분류 Food/외식', '분류 새 분류', '계좌 은행', '카드 카드', '분류 별칭 1개', '설정 vault', '설정 settings']);
  assert.deepEqual(unionConfig(c, inc).added, [], '두 번 합쳐도 더할 것이 없다');
  assert.deepEqual(unionConfig(cur, null), { config: cur, added: [] });
  // 이미 금고가 있으면 다른 금고로 바꾸지 않는다
  assert.deepEqual(unionConfig({ ...cur, vault: { v: 1, salt: 'mine' } }, inc).config.vault, { v: 1, salt: 'mine' });
});

/* ---------- 파일 읽기 ---------- */
test('parseFiles: hasConfig, 객체가 아닌 항목·중복 id 는 경고만 (오류 아님 → 저장을 멈추지 않는다)', () => {
  const r = parseFiles({
    'tx/2026.json': JSON.stringify([{ id: 'a', date: '2026-12-01', amount: 1 }, 'oops', { id: 'b', date: '2026-12-02', amount: 2 }]),
    'tx/agent.json': JSON.stringify({ source: 'card', transactions: [{ id: 'a', date: '2026.12.1', amount: '1' }, { id: 'b', date: '2026-12-02', amount: 3 }, 7] }),
  });
  assert.equal(r.hasConfig, false);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.txs.map((t) => t.id), ['a', 'b', 'b-2']);
  assert.equal(r.placement.get('a'), 'tx/2026.json', '같은 내용(정리하면 같음)은 앞의 것 하나만');
  assert.equal(r.txs.find((t) => t.id === 'b-2').amount, 3, '내용이 다르면 둘 다, 뒤의 것은 -2');
  assert.equal(r.placement.get('b-2'), 'tx/agent.json');
  assert.equal(r.warnings.length, 4);
  assert.ok(r.warnings.some((w) => w.path === 'tx/2026.json' && /2번째 항목/.test(w.message)));
  assert.ok(r.warnings.some((w) => w.path === 'tx/agent.json' && /3번째 항목/.test(w.message)));
  assert.ok(r.warnings.some((w) => w.message.includes('id a') && w.message.includes('tx/2026.json, tx/agent.json')));
  assert.ok(r.warnings.some((w) => w.message.includes('b-2') && w.message.includes('tx/2026.json, tx/agent.json')));
  assert.equal(r.rawConfig, null);
  const partial = parseFiles({ 'config.json': '{"cards":[]}' });
  assert.deepEqual([partial.hasConfig, partial.rawConfig], [true, { cards: [] }], '빠진 항목은 rawConfig 로 확인');
  assert.ok(partial.config.categories.length > 0, 'config 는 기본값을 채운 것');
  assert.equal(parseFiles({ 'config.json': '[]' }).hasConfig, false);
  assert.equal(parseFiles({ 'config.json': '{"x":' }).errors.length, 1, 'JSON 오류는 여전히 오류');
});

test('parseFiles: 중복 id 규칙 — 새로 붙이는 -2 는 적힌 id 를 피하고, 같은 내용의 세 번째는 -2 와 합친다', () => {
  const r = parseFiles({
    'tx/a.json': JSON.stringify([{ id: 'x', amount: 1 }, { id: 'x', amount: 2 }]),
    'tx/b.json': JSON.stringify([{ id: 'x-2', amount: 3 }, { id: 'x', amount: 2 }]),
  });
  assert.deepEqual(r.txs.map((t) => [t.id, t.amount]), [['x', 1], ['x-3', 2], ['x-2', 3]]);
  assert.equal(r.warnings.length, 2);
});

test('parseFiles: id 없는 문서는 h + 64bit 내용 해시, 같은 내용은 서로 다른 거래(-2, -3)', () => {
  const doc = { date: '2026-12-07', amount: 4500, store: '카페' };
  const r = parseFiles({ 'tx/2026.json': JSON.stringify([doc, doc, doc, { ...doc, amount: 5000 }]) });
  const h = 'h' + hash64(stable(doc));
  assert.match(h, /^h[0-9a-z]{13}$/);
  assert.deepEqual(r.txs.slice(0, 3).map((t) => t.id), [h, h + '-2', h + '-3']);
  assert.match(r.txs[3].id, /^h[0-9a-z]{13}$/);
  assert.deepEqual(r.warnings, []);
  assert.equal(parseFiles({ 'tx/2026.json': JSON.stringify([doc]) }).txs[0].id, h, '어디서 읽어도 같은 id');
});

/* ---------- 파일 쓰기: 바꾸지 않은 것은 건드리지 않는다 ---------- */
const CONFIG_TEXT = JSON.stringify({ ...defaultConfig(), cards: [{ id: 'card-a', name: '신용카드 A', kind: 'credit' }] });
const APP = serializeTxFile([
  { id: 't1', date: '2026-12-01 09:00', cat: '외식', amount: 9000, store: '김밥집' },
  { id: 't2', date: '2026-12-02 12:00', cat: '외식', amount: 12000, store: '식당' },
]);
// 다른 도구가 쓴 파일: wrapper, 남다른 키 순서·들여쓰기, 모르는 키와 빈 값, 내역 합계와 다른 금액(배송비), 객체가 아닌 항목
const AGENT_DOCS = [
  { amount: 29500, date: '2026-12-20 18:00', id: 'o1', item: '주문 #o1', items: [{ item: '상품A', amount: 27000 }], orderNo: 'o1', note: null, tags: [] },
  { id: 'o2', date: '2026-12-19', amount: '12,000', cat: '온라인' },
  'not a doc',
];
const AGENT = JSON.stringify({ source: 'card-a', fetchedAt: '2026-12-21T09:00:00+09:00', transactions: AGENT_DOCS }, null, 1);
const REMOTE = { 'config.json': CONFIG_TEXT, 'tx/2026.json': APP, 'tx/agent.json': AGENT, 'README.md': '# 데이터 아님' };
const load = (files) => { const p = parseFiles(files); return { config: p.config, txs: p.txs }; };
const edit = (ds, id, patch) => ({ config: ds.config, txs: ds.txs.map((t) => (t.id === id ? canonicalTx({ ...t, ...patch }) : t)) });

test('buildFiles: 다른 문서를 고쳐도 외부 파일(wrapper·키 순서·모르는 키·합계와 다른 금액)과 config 는 글자 그대로', () => {
  assert.deepEqual(buildFiles(load(REMOTE), REMOTE), { 'config.json': CONFIG_TEXT, 'tx/2026.json': APP, 'tx/agent.json': AGENT }, '아무것도 안 바뀌면 모두 그대로');
  const out = buildFiles(edit(load(REMOTE), 't1', { amount: 9500 }), REMOTE);
  assert.equal(out['tx/agent.json'], AGENT);
  assert.equal(out['config.json'], CONFIG_TEXT);
  assert.ok(!('README.md' in out));
  assert.deepEqual(JSON.parse(out['tx/2026.json']).map((t) => [t.id, t.amount]), [['t2', 12000], ['t1', 9500]]);
  assert.ok(out['tx/2026.json'].includes(JSON.stringify(JSON.parse(APP)[0])), '같은 파일의 안 바뀐 문서도 원래 JSON');
  const o1 = parseFiles(out).txs.find((t) => t.id === 'o1');
  assert.equal(o1.amount, 29500, '실제 낸 금액은 그대로');
  assert.equal(o1.item, '주문 #o1');
});

test('buildFiles: wrapper 파일의 문서를 고치면 wrapper·meta·다른 문서의 원래 JSON 은 지키고 고친 문서만 정리', () => {
  const ds = load(REMOTE);
  const o2 = ds.txs.find((t) => t.id === 'o2');
  const text = buildFiles(edit(ds, 'o2', { memo: '확인' }), REMOTE)['tx/agent.json'];
  const j = JSON.parse(text);
  assert.deepEqual(Object.keys(j), ['source', 'fetchedAt', 'transactions']);
  assert.equal(j.source, 'card-a');
  assert.equal(j.fetchedAt, '2026-12-21T09:00:00+09:00');
  assert.ok(text.includes(JSON.stringify(AGENT_DOCS[0])), 'o1 은 원래 객체 그대로 (키 순서·빈 값·금액)');
  assert.deepEqual(j.transactions.map((t) => t.id ?? t), ['o1', 'o2', 'not a doc'], '최신순, 객체가 아닌 항목은 버리지 않고 맨 뒤에');
  assert.deepEqual(j.transactions[1], canonicalTx({ ...o2, memo: '확인' }));
  assert.equal(text.split('\n').filter((l) => /^\s*\{"/.test(l)).length, 2, '한 줄에 한 건');
});

test('buildFiles: 연도 파일의 문서는 날짜의 연도가 바뀌면 그 연도 파일로, 다른 파일의 문서는 제자리', () => {
  const ds = edit(edit(load(REMOTE), 't2', { date: '2025-12-31 23:00' }), 'o2', { date: '2025-12-19' });
  const out = buildFiles(ds, REMOTE);
  assert.deepEqual(JSON.parse(out['tx/2026.json']).map((t) => t.id), ['t1']);
  assert.deepEqual(JSON.parse(out['tx/2025.json']).map((t) => t.id), ['t2']);
  assert.deepEqual(JSON.parse(out['tx/agent.json']).transactions.filter((t) => t.id).map((t) => t.id), ['o1', 'o2']);
  const fresh = buildFiles({ config: ds.config, txs: [...ds.txs, { id: 'n1', date: '2027-01-01', amount: 1 }] }, REMOTE);
  assert.deepEqual(JSON.parse(fresh['tx/2027.json']).map((t) => t.id), ['n1'], '새 문서는 연도 파일');
});

test('buildFiles: 안 바뀐 문서는 날짜를 읽을 수 없거나 다른 연도 파일에 있어도 옮기거나 다시 쓰지 않는다', () => {
  const files = { 'tx/2026.json': JSON.stringify([{ id: 'odd', date: '12/17/2026', amount: 1 }, { id: 'old', date: '2025-01-01', amount: 2 }, { id: 'k', date: '2026-12-08', amount: 3 }]) };
  const ds = load(files);
  assert.deepEqual(buildFiles(ds, files), { 'config.json': serializeConfig(ds.config), 'tx/2026.json': files['tx/2026.json'] });
  const out = buildFiles(edit(ds, 'k', { amount: 4 }), files);
  assert.deepEqual(Object.keys(out).sort(), ['config.json', 'tx/2026.json']);
  assert.deepEqual(JSON.parse(out['tx/2026.json']).map((t) => t.id).sort(), ['k', 'odd', 'old']);
  const memo = buildFiles(edit(ds, 'odd', { memo: 'm' }), files);
  assert.deepEqual(JSON.parse(memo['tx/2026.json']).find((t) => t.id === 'odd'), { id: 'odd', date: '12/17/2026', amount: 1, memo: 'm' }, '고쳐도 날짜를 못 읽으면 제자리');
});

test('buildFiles: 파일의 마지막 문서를 지우면 빈 배열 (wrapper 면 그 안에)', () => {
  const files = { 'tx/2026.json': JSON.stringify([{ id: 'a', date: '2026-12-01', amount: 1 }]), 'tx/w.json': JSON.stringify({ source: 'x', transactions: [{ id: 'w1', date: '2026-12-01', amount: 1 }] }) };
  const out = buildFiles({ config: defaultConfig(), txs: [] }, files);
  assert.equal(out['tx/2026.json'], '[]\n');
  assert.equal(out['tx/w.json'], '{\n  "source": "x",\n  "transactions": []\n}\n');
  assert.deepEqual(JSON.parse(buildFiles({ config: defaultConfig(), txs: [] }, REMOTE)['tx/agent.json']).transactions, ['not a doc']);
});

test('buildFiles: config.json 은 내용이 같으면 글자 그대로, 바뀌었거나 없으면 정리해서', () => {
  const ds = load(REMOTE);
  assert.equal(buildFiles(ds, REMOTE)['config.json'], CONFIG_TEXT);
  const changed = { ...ds, config: normalizeConfig({ ...ds.config, catAliases: { 야식: '간식' } }) };
  const text = buildFiles(changed, REMOTE)['config.json'];
  assert.equal(text, serializeConfig(changed.config));
  assert.deepEqual(JSON.parse(text).catAliases, { 야식: '간식' });
  assert.equal(buildFiles(ds, {})['config.json'], serializeConfig(ds.config));
});

test('buildFiles: 저장소 하위 폴더(prefix)에서도 같은 규칙', () => {
  const files = { 'data/config.json': CONFIG_TEXT, 'data/tx/2026.json': APP, 'data/tx/agent.json': AGENT, 'tx/2026.json': '[oops' };
  const P = parseFiles(files, 'data/');
  assert.deepEqual([P.hasConfig, P.errors], [true, []], '폴더 밖 파일은 읽지 않는다');
  const ds = edit({ config: P.config, txs: P.txs }, 't2', { date: '2027-01-02 09:00' });
  const out = buildFiles(ds, files, 'data/');
  assert.deepEqual(Object.keys(out).sort(), ['data/config.json', 'data/tx/2026.json', 'data/tx/2027.json', 'data/tx/agent.json']);
  assert.equal(out['data/config.json'], CONFIG_TEXT);
  assert.equal(out['data/tx/agent.json'], AGENT);
  assert.deepEqual(JSON.parse(out['data/tx/2027.json']).map((t) => t.id), ['t2']);
});

test('buildFiles: id 없는 문서는 다시 쓰는 파일에서도 원래 객체 그대로 (다시 읽으면 같은 id)', () => {
  const files = { 'tx/2026.json': JSON.stringify([{ date: '2026-12-07', amount: 4500, store: '카페' }, { id: 'k', date: '2026-12-08', amount: 1 }]) };
  const ds = load(files);
  const h = ds.txs.find((t) => t.store === '카페').id;
  const out = buildFiles(edit(ds, 'k', { amount: 2 }), files);
  assert.ok(out['tx/2026.json'].includes('{"date":"2026-12-07","amount":4500,"store":"카페"}'));
  assert.equal(parseFiles(out).txs.find((t) => t.store === '카페').id, h);
});

test('buildFiles: 이름을 바꿔 읽은 중복 id 는 적어서 다시 쓰고, 같은 내용의 사본은 문서를 고치거나 지울 때 함께 정리', () => {
  const x = { id: 'x', date: '2026-12-01', amount: 1 };
  const files = {
    'tx/a.json': JSON.stringify([x]),
    'tx/b.json': JSON.stringify([{ id: 'x', date: '2026-12-02', amount: 2 }, { id: 'y', date: '2026-12-03', amount: 3 }]),
    'tx/c.json': JSON.stringify([x]),
  };
  const ds = load(files);
  assert.deepEqual(ds.txs.map((t) => t.id), ['x', 'x-2', 'y']);
  const out = buildFiles(ds, files);
  assert.equal(out['tx/a.json'], files['tx/a.json']);
  assert.equal(out['tx/c.json'], files['tx/c.json'], '같은 내용의 사본은 그대로 둔다');
  assert.deepEqual(JSON.parse(out['tx/b.json']), [{ id: 'y', date: '2026-12-03', amount: 3 }, { id: 'x-2', date: '2026-12-02', amount: 2 }]);
  const again = parseFiles(out);
  assert.deepEqual(again.txs.map((t) => t.id).sort(), ['x', 'x-2', 'y'], '다시 읽어도 같은 id');
  assert.equal(again.warnings.length, 1, '사본 경고만 남는다');

  const fixed = parseFiles(buildFiles(edit(load(out), 'x', { memo: '고침' }), out));
  assert.deepEqual(fixed.txs.map((t) => [t.id, t.memo]).sort(), [['x', '고침'], ['x-2', undefined], ['y', undefined]], '고치면 사본도 정리 (되살아나지 않는다)');
  assert.deepEqual(fixed.warnings, []);
  const gone = parseFiles(buildFiles({ config: ds.config, txs: load(out).txs.filter((t) => t.id !== 'x') }, out));
  assert.deepEqual(gone.txs.map((t) => t.id).sort(), ['x-2', 'y'], '지우면 사본도 함께');
});
