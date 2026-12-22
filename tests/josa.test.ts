// 받침에 맞는 조사: '스타벅스코리아’을(를)' 대신 '스타벅스코리아’를'
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { josa } from '../src/lib/util.ts';

test('한글 끝 글자의 받침으로 고른다', () => {
  assert.equal(josa('스타벅스코리아', '을/를'), '를');
  assert.equal(josa('주거래 통장', '이/가'), '이');
  assert.equal(josa('현금', '이/가'), '이');
  assert.equal(josa('신용카드', '은/는'), '는');
  assert.equal(josa('생활비 통장', '은/는'), '은');
  assert.equal(josa('국밥집', '과/와'), '과');
  assert.equal(josa('카페', '과/와'), '와');
});

test('으로/로: ㄹ 받침과 받침 없음은 로', () => {
  assert.equal(josa('서울', '으로/로'), '로');
  assert.equal(josa('카드', '으로/로'), '로');
  assert.equal(josa('통장', '으로/로'), '으로');
});

test('숫자는 읽는 소리로 (0 영·십·백…, 1 일, 2 이, 3 삼 …)', () => {
  assert.equal(josa('GS25', '을/를'), '를'); // 오
  assert.equal(josa('이마트24', '을/를'), '를'); // 사
  assert.equal(josa('카드 1', '을/를'), '을'); // 일
  assert.equal(josa('3', '이/가'), '이'); // 삼
  assert.equal(josa('10', '이/가'), '이'); // 십
  assert.equal(josa('7', '으로/로'), '로'); // 칠 (ㄹ)
  assert.equal(josa('6', '으로/로'), '으로'); // 육
});

test('대문자 약어는 글자 이름으로 (L 엘, M 엠, N 엔, R 알)', () => {
  assert.equal(josa('CU', '을/를'), '를'); // 유
  assert.equal(josa('KCP', '이/가'), '가'); // 피
  assert.equal(josa('SKT', '은/는'), '는');
  assert.equal(josa('HM', '이/가'), '이'); // 엠
  assert.equal(josa('GS리테일 MR', '으로/로'), '로'); // 알 (ㄹ)
});

test('대문자 낱말은 짧은 약어(세 글자 이하, 모음 하나 이하)만 글자 이름으로 읽는다 (money-6)', () => {
  // 낱말처럼 읽는 이름(네이버, 쿠팡, 원)은 글자 이름으로 읽으면 틀리므로 두 조사를 함께 적는다
  assert.equal(josa('NAVER', '이/가'), '이(가)');
  assert.equal(josa('COUPANG', '을/를'), '을(를)');
  assert.equal(josa('CJ ONE', '이/가'), '이(가)');
  assert.equal(josa('TOSS', '은/는'), '은(는)');
  assert.equal(josa('GOOGLE', '으로/로'), '(으)로');
  // 약어는 그대로
  assert.equal(josa('IBK', '을/를'), '를');
  assert.equal(josa('KB', '이/가'), '가');
  assert.equal(josa('SSG', '이/가'), '가');
  assert.equal(josa('NH', '으로/로'), '로');
  assert.equal(josa('KEB', '은/는'), '는');
});

test('읽는 법을 모르면 두 조사를 함께 적는다', () => {
  assert.equal(josa('Goods', '을/를'), '을(를)');
  assert.equal(josa('me/data', '은/는'), '은(는)');
  assert.equal(josa('', '이/가'), '이(가)');
  assert.equal(josa('🍚', '이/가'), '이(가)');
  assert.equal(josa('card-a', '으로/로'), '(으)로');
});

test('끝의 따옴표·괄호·공백은 건너뛴다', () => {
  assert.equal(josa('‘현금’', '이/가'), '이');
  assert.equal(josa('"카페" ', '을/를'), '를');
  assert.equal(josa('신용카드 (구)', '을/를'), '를');
});
