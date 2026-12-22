// @ts-nocheck — 금액 입력: 한국어 단위(만·천·백·억)를 읽는다 (spec4 §2, shell-7)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { parseAmount, evalExpr } from '../src/lib/expr.ts';
import { readAmountCell } from '../src/lib/sheet.ts';
import { readAmount, rowsToTxs } from '../src/lib/paste.ts';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';
import { amountPreview } from '../src/features/editor/draft.ts';

test('parseAmount: 만·천 단위', () => {
  const v = (s) => parseAmount(s).value;
  assert.equal(v('120만'), 1200000);
  assert.equal(v('12만원'), 120000);
  assert.equal(v('3.5만'), 35000);
  assert.equal(v('1만 2천'), 12000);
  assert.equal(v('1만 2500원'), 12500);
  assert.equal(v('1,200원'), 1200);
  assert.equal(v('2만5천원'), 25000);
  assert.equal(v('5천'), 5000);
  assert.equal(v('천원'), 1000);
  assert.equal(v('만원'), 10000);
  assert.equal(v('천만'), 10000000);
  assert.equal(v('1억 2천만'), 120000000);
  assert.equal(v('2천5백'), 2500);
  assert.equal(v('-3만'), -30000);
  assert.deepEqual(parseAmount('120만'), { value: 1200000, expr: null }, '단위는 식이 아니다');
  assert.deepEqual(parseAmount('=1만+2천'), { value: 12000, expr: '1만+2천' }, '식 안에서도');
  assert.equal(evalExpr('3만*2'), 60000);
  // 숫자는 예전 그대로
  assert.deepEqual(parseAmount('12000'), { value: 12000, expr: null });
  assert.equal(v('10900*97%'), 10573);
});

test('parseAmount: 단위를 잘못 쓰면 오류', () => {
  for (const bad of ['만만', '천천', '백천', '1만2만', '만두', '3천원짜리', '억만']) assert.ok(parseAmount(bad).error, bad);
});

test('시트·붙여넣기 금액 칸도 단위를 읽는다', () => {
  assert.equal(readAmountCell('12만원').value, 120000);
  assert.equal(readAmountCell('1만 2천').value, 12000);
  assert.ok(readAmountCell('만두').error);
  assert.equal(readAmount('3.5만').value, 35000);
  assert.equal(readAmount('₩12만').value, 120000);
});

test('parseAmount: 뒤 단위를 줄여 쓴 금액은 어느 쪽인지 알 수 없어 오류 (money-3)', () => {
  const e = (s) => parseAmount(s).error;
  // 말로는 '3만5' = 3만5천이지만 글자 그대로는 30,005: 짐작하지 않고 적은 그대로 되묻는다
  assert.equal(e('3만5'), "'3만5'는 3만5천인지 30,005인지 알 수 없어요. 3만5천이나 35,000처럼 적어 주세요");
  assert.equal(e('1만5'), "'1만5'는 1만5천인지 10,005인지 알 수 없어요. 1만5천이나 15,000처럼 적어 주세요");
  assert.equal(e('4천5'), "'4천5'는 4천5백인지 4,005인지 알 수 없어요. 4천5백이나 4,500처럼 적어 주세요");
  assert.equal(e('2천5'), "'2천5'는 2천5백인지 2,005인지 알 수 없어요. 2천5백이나 2,500처럼 적어 주세요");
  assert.equal(e('1억2'), "'1억2'는 1억2천만인지 100,000,002인지 알 수 없어요. 1억2천만이나 120,000,000처럼 적어 주세요");
  assert.equal(e('1억2천'), "'1억2천'은 1억2천만인지 100,002,000인지 알 수 없어요. 1억2천만이나 120,000,000처럼 적어 주세요");
  assert.equal(e('2억5천'), "'2억5천'은 2억5천만인지 200,005,000인지 알 수 없어요. 2억5천만이나 250,000,000처럼 적어 주세요");
  assert.equal(e('1억 5000'), "'1억 5000'은 1억 5000만인지 100,005,000인지 알 수 없어요. 1억 5000만이나 150,000,000처럼 적어 주세요", '적은 그대로 (띄어쓰기)');
  assert.equal(e('1억2천5'), "'1억2천5'는 1억2천5백만인지 100,002,005인지 알 수 없어요. 1억2천5백만이나 125,000,000처럼 적어 주세요");
  assert.equal(e('=2000+3만5원'), "'3만5'는 3만5천인지 30,005인지 알 수 없어요. 3만5천이나 35,000처럼 적어 주세요", '식 안의 금액도');
  for (const s of ['15만5', '2만3', '-3만5', '1만 5', '1억 2천', '1억 50', '1만 2천 5', '3백5', '1조2', '=1만5+1']) assert.ok(e(s), s);
  // 시트 칸·붙여넣기도 같은 규칙
  assert.equal(readAmountCell('3만5').error, "금액: '3만5'는 3만5천인지 30,005인지 알 수 없어요. 3만5천이나 35,000처럼 적어 주세요");
  assert.ok(readAmount('1억2천').error);
  // 어느 쪽인지 분명한 것은 그대로 읽는다
  const v = (s) => parseAmount(s).value;
  assert.equal(v('1만 500'), 10500);
  assert.equal(v('1만 5000'), 15000);
  assert.equal(v('1만50'), 10050);
  assert.equal(v('3만5천'), 35000);
  assert.equal(v('2천5백'), 2500);
  assert.equal(v('1억 2천만'), 120000000);
  assert.equal(v('1억 5000만'), 150000000);
  assert.equal(v('1억2천만5천'), 120005000);
  assert.equal(v('1억 2천만 500'), 120000500);
  assert.equal(v('1억 12345'), 100012345);
  assert.equal(v('1조 2천억'), 1200000000000);
  assert.equal(v('3십5'), 35);
  assert.equal(v('120만'), 1200000);
  assert.equal(v('1.5만'), 15000);
  assert.equal(v('=1만+2천'), 12000);
});

test('편집 창 금액 칸: 식뿐 아니라 단위로 적은 금액도 읽은 값을 보여 준다 (extra)', () => {
  assert.deepEqual(amountPreview('120만', '원'), { text: '= 1,200,000원', error: false });
  assert.deepEqual(amountPreview('1억 2천만', '원'), { text: '= 120,000,000원', error: false });
  assert.deepEqual(amountPreview('3만5천', 'P'), { text: '= 35,000P', error: false });
  assert.deepEqual(amountPreview('=1900-1800', '원'), { text: '= 100원', error: false }, '식은 예전처럼');
  assert.equal(amountPreview('12000', '원'), null, '숫자만 적으면 따로 보이지 않는다');
  assert.equal(amountPreview('1,200', '원'), null);
  assert.equal(amountPreview(' ', '원'), null);
  assert.deepEqual(amountPreview('3만5', '원'), { text: "⚠ '3만5'는 3만5천인지 30,005인지 알 수 없어요. 3만5천이나 35,000처럼 적어 주세요", error: true });
});

test('시트 칸·붙여넣기: 알 수 없는 줄임의 오류는 적은 그대로 인용하고, 읽은 값·식(expr)은 예전과 같다 (money-3, 통합)', () => {
  // 시트 칸: 띄어쓰기도 적은 그대로
  assert.equal(readAmountCell('1억 5000').error, "금액: '1억 5000'은 1억 5000만인지 100,005,000인지 알 수 없어요. 1억 5000만이나 150,000,000처럼 적어 주세요");
  assert.equal(readAmount('₩1억 5000').error, "'1억 5000'은 1억 5000만인지 100,005,000인지 알 수 없어요. 1억 5000만이나 150,000,000처럼 적어 주세요");
  // 식은 정리한 글자로 남긴다 (띄어쓰기·끝의 원을 뺀 모양 그대로)
  assert.deepEqual(readAmountCell('1,000 + 500원'), { value: 1500, expr: '1,000+500' });
  assert.deepEqual(readAmount('₩ 1,000 + 500'), { value: 1500, expr: '1,000+500' });
  // 붙여넣기: 그 줄의 오류에 어떻게 적을지 알린다 (다른 읽을 수 없는 금액은 예전 글 그대로)
  let n = 0;
  const r = rowsToTxs(normalizeConfig(defaultConfig()), [['2026-12-01', '3만5', '커피'], ['2026-12-02', 'abc', '버스'], ['2026-12-03', '35,000', '책']], ['date', 'amount', 'item'], { now: '2026-12-21 09:30', newId: () => `p${++n}` });
  assert.deepEqual(r.errors, [
    { row: 0, message: "금액: '3만5'는 3만5천인지 30,005인지 알 수 없어요. 3만5천이나 35,000처럼 적어 주세요" },
    { row: 1, message: '금액을 읽을 수 없습니다 (abc)' },
  ]);
  assert.deepEqual(r.txs.map((t) => t.amount), [35000]);
});
