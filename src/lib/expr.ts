// 금액 입력용 안전한 사칙연산 계산기 (eval 사용 안 함)
// 예: "=1900-1800", "6,500-460+(12,900+3,000-910)*3", "438000*0.7*0.8-1160", "10900*97%"
// 한국어 단위도 읽는다: "120만", "12만원", "3.5만", "1만 2천", "1억 2천만", "천원"
// 뒤 단위를 줄여 쓴 "3만5"(3만5천? 30,005?)·"1억2천"(1억2천만? 1억2천?)은 짐작하지 않고 오류로 되묻는다
import { num, josa } from './util.ts';

/** 단위: 십·백·천은 한 묶음 안에서, 만·억·조는 묶음을 끝낸다 ('1억 2천만' = 1억 + 2천×만). 큰 단위부터 차례로 */
const SMALL: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const BIG: Record<string, number> = { 만: 1e4, 억: 1e8, 조: 1e12 };
const UNIT_NAME: Record<number, string> = { 10: '십', 100: '백', 1000: '천', 1e4: '만', 1e8: '억' };

export function evalExpr(input: unknown): number {
  const raw = String(input ?? '').trim().replace(/^=/, '');
  // 계산할 글자와 그 글자가 원래 있던 자리 (오류에 적은 그대로 보이려고)
  let s = '';
  const at: number[] = [];
  for (let k = 0; k < raw.length; k++) {
    const c = raw[k];
    if (/[\s,원]/.test(c)) continue;
    s += /[×xX]/.test(c) ? '*' : c === '÷' ? '/' : /[−–]/.test(c) ? '-' : c;
    at.push(k);
  }
  if (!s) throw new Error('금액을 입력하세요');
  let i = 0;

  const digits = () => {
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    return parseFloat(m[0]);
  };
  function number(): number {
    const start = i;
    let total = 0, section = 0, cur = digits(), lastSmall = Infinity, lastBig = Infinity, unit = 0, tail = i;
    for (let u = s[i]; u in SMALL || u in BIG; u = s[i]) {
      const small = u in SMALL, k = small ? SMALL[u] : BIG[u];
      // 같은 단위가 겹치거나(만만), 작은 단위 뒤에 큰 단위가 거꾸로 오거나(백천), 숫자 없는 큰 단위가 가운데 오면(억만) 오류
      if (k >= (small ? lastSmall : lastBig) || (!small && cur == null && !section && i > start)) throw new Error(`해석할 수 없는 문자: "${u}"`);
      i++;
      if (small) { section += (cur ?? 1) * k; lastSmall = k; } else { total += (section + (cur ?? (section ? 0 : 1))) * k; section = 0; lastSmall = Infinity; lastBig = k; }
      unit = k;
      tail = i;
      cur = digits();
    }
    if (cur == null && i === start) throw new Error(i < s.length ? `"${s[i]}" 앞에 숫자가 필요합니다` : '식이 끝나지 않았습니다');
    if (unit) vague(start, total, section, cur, s.slice(tail, i), unit, lastBig);
    let v = total + section + (cur ?? 0);
    if (s[i] === '%') { i++; v /= 100; }
    return v;
  }
  /**
   * 뒤 단위를 줄여 쓴 금액이면 오류: 말로는 빠진 단위를 붙여 읽는다('3만5' = 3만5천, '1억2천' = 1억2천만).
   * 백·천·만·억·조 바로 뒤 끝의 한 자리 수('3만5', '4천5', '1억2'), 억·조 뒤에서 만(조는 억)으로 닫지 않은 묶음('1억2천')이나 네 자리 이하 수('1억 5000')
   */
  function vague(start: number, total: number, section: number, cur: number | null, tail: string, unit: number, lastBig: number) {
    const one = unit >= 100 && /^\d$/.test(tail);
    const open = lastBig >= 1e8 && lastBig < Infinity && (section > 0 || (unit === lastBig && /^\d{1,4}$/.test(tail)));
    if (!one && !open) return;
    // 말로 읽은 값: 끝의 한 자리는 한 단위 아래(만 → 천, 억 → 천만), 억·조 뒤의 묶음은 만·억으로 닫는다
    const down = !one ? 1 : unit >= 1e8 ? 1000 : unit / 10, close = open ? lastBig / 1e4 : 1;
    const literal = total + section + (cur ?? 0), meant = total + (section + (cur ?? 0) * down) * close;
    if (literal === meant) return; // 어느 쪽으로 읽어도 같다 ('1억 0', '3만0')
    const text = raw.slice(at[start], at[i - 1] + 1), said = text + (one ? UNIT_NAME[down] : '') + (open ? UNIT_NAME[close] : '');
    throw new Error(`'${text}'${josa(text, '은/는')} ${said}인지 ${num(literal)}인지 알 수 없어요. ${said}이나 ${num(meant)}처럼 적어 주세요`);
  }
  function factor(): number {
    const c = s[i];
    if (c === '+') { i++; return factor(); }
    if (c === '-') { i++; return -factor(); }
    if (c === '(') {
      i++;
      const v = expr();
      if (s[i] !== ')') throw new Error('괄호가 닫히지 않았습니다');
      i++;
      return v;
    }
    return number();
  }
  function term(): number {
    let v = factor();
    while (s[i] === '*' || s[i] === '/') {
      const op = s[i++];
      const r = factor();
      if (op === '/' && r === 0) throw new Error('0으로 나눌 수 없습니다');
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  function expr(): number {
    let v = term();
    while (s[i] === '+' || s[i] === '-') {
      const op = s[i++];
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  const v = expr();
  if (i < s.length) throw new Error(`해석할 수 없는 문자: "${s[i]}"`);
  if (!Number.isFinite(v)) throw new Error('계산 결과가 올바르지 않습니다');
  return v;
}

/** 연산자가 들어간 식인지 (맨 앞의 = 와 음수 부호는 제외) */
export const isExpr = (input: unknown) => /[-+*/×xX÷()%−]/.test(String(input ?? '').trim().replace(/^=?\s*-?/, ''));

export type AmountResult = { value: number; expr: string | null; error?: undefined } | { error: string; value?: undefined; expr?: undefined };

/** 입력 문자열 → { value(원 단위 반올림), expr(식이면 원문) } 또는 { error } */
export function parseAmount(input: unknown, { round = true } = {}): AmountResult {
  try {
    const v = evalExpr(input);
    const value = round ? Math.round(v) : Math.round(v * 100) / 100;
    const expr = isExpr(input) ? String(input).trim().replace(/^=\s*/, '') : null;
    return { value: Object.is(value, -0) ? 0 : value, expr };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
