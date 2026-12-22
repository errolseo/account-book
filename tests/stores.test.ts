// @ts-nocheck — 가게 이름: 적립 규칙의 앞부분 맞추기는 낱말 경계에서만 (money-9), 업종 이름(백화점·면세점·편의점…)은 지점명이 아니다 (core-11)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { earnFor } from '../src/lib/ledger.ts';
import { aggregate } from '../src/lib/analytics.ts';
import { normStore, storePrefix } from '../src/lib/util.ts';

const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'bank', name: '통장', kind: 'bank' },
    { id: 'cvs-pt', name: '편의점 멤버십', kind: 'point', unit: 'P', rate: 1, stores: ['CU', 'GS25'], storeRate: 0.01 },
  ],
  cards: [{ id: 'cc', name: '카드', kind: 'credit', account: 'bank' }],
});
const m = (list) => Object.fromEntries(list.map((e) => [e.point, e.amount]));

/* ---------- 적립 규칙 (money-9) ---------- */
test('earnFor: 가게 규칙 CU 는 CUCKOO·CUBE·Curves 에 붙지 않는다', () => {
  assert.deepEqual(earnFor(cfg, [{ method: 'cc', amount: 39900 }], 'CUCKOO 렌탈', 39900), [], '예전: 399 적립');
  assert.deepEqual(earnFor(cfg, [], 'CUBE 엔터', 1000), []);
  assert.deepEqual(earnFor(cfg, [], 'Curves 역삼점', 1000), []);
  assert.deepEqual(earnFor(cfg, [], 'GS칼텍스 주유소', 50000), []);
  assert.deepEqual(earnFor(cfg, [], 'SECURITY 주차장', 1000), []);
  for (const store of ['CU', 'CU 역삼점', 'CU역삼점', '편의점 CU', 'cu', 'GS25', 'GS25 역삼', 'gs25역삼', 'ＧＳ２５ 강남점']) {
    assert.deepEqual(m(earnFor(cfg, [], store, 1000)), { 'cvs-pt': 10 }, store);
  }
});

test('storePrefix: 정규화한 가게 이름이 정규화한 이름으로 시작하는지, 낱말 경계에서만', () => {
  assert.equal(storePrefix('cu', 'cu'), true);
  assert.equal(storePrefix('cu역삼점', 'cu'), true, '영문 뒤 한글');
  assert.equal(storePrefix('gs25역삼', 'gs25'), true);
  assert.equal(storePrefix('gs25', 'gs'), true, '영문 뒤 숫자');
  assert.equal(storePrefix('스타벅스코리아', '스타벅스'), true, '한글 이름은 붙여 써도');
  assert.equal(storePrefix('cuckoo렌탈', 'cu'), false, '영문 뒤 영문');
  assert.equal(storePrefix('gs250', 'gs25'), false, '숫자 뒤 숫자');
  assert.equal(storePrefix('security', 'cu'), false);
  assert.equal(storePrefix('cu', ''), false);
  assert.equal(storePrefix('', 'cu'), false);
});

/* ---------- 업종 이름은 지점명이 아니다 (core-11) ---------- */
test('normStore: 끝의 업종 이름(백화점·면세점·편의점·정육점…)은 남기고, 지점명(…점)만 뺀다', () => {
  assert.notEqual(normStore('롯데 면세점'), normStore('롯데 백화점'));
  const cases = {
    '롯데 면세점': '롯데면세점',
    '롯데 백화점': '롯데백화점',
    '동네 편의점': '동네편의점',
    '이마트 정육점': '이마트정육점',
    '교보 문고 서점': '교보문고서점',
    '학교 매점': '학교매점',
    '동네 문구점': '동네문구점',
    '스타벅스 강남역점': '스타벅스',
    '롯데백화점 본점': '롯데백화점',
    '롯데 백화점 잠실점': '롯데백화점',
    '신세계 직영점': '신세계',
    '이마트 강서점': '이마트', // 강서 + 점: 서점이 아니다
    '홈플러스 원주점': '홈플러스', // 원주 + 점: 주점이 아니다
    '편의점': '편의점',
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(normStore(input), want, input);
});

test('aggregate: 롯데 면세점과 롯데 백화점은 다른 가게', () => {
  const txs = [
    { id: 'a', date: '2026-12-01', amount: 300000, store: '롯데 면세점' },
    { id: 'b', date: '2026-12-02', amount: 50000, store: '롯데 백화점' },
    { id: 'c', date: '2026-12-03', amount: 50000, store: '롯데 백화점' },
  ];
  assert.deepEqual([...aggregate(defaultConfig(), txs).byStore], [['롯데 면세점', 300000], ['롯데 백화점', 100000]]);
});
