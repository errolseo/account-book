// 금액 입력용 안전한 사칙연산 계산기 (eval 사용 안 함)
// 예: "=1900-1800", "6,500-460+(12,900+3,000-910)*3", "438000*0.7*0.8-1160", "10900*97%"

export function evalExpr(input: unknown): number {
  let s = String(input ?? '').trim();
  if (s.startsWith('=')) s = s.slice(1);
  s = s.replace(/[×xX]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-')
    .replace(/,/g, '').replace(/원/g, '').replace(/\s+/g, '');
  if (!s) throw new Error('금액을 입력하세요');
  let i = 0;

  function number(): number {
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(s.slice(i));
    if (!m) throw new Error(i < s.length ? `"${s[i]}" 앞에 숫자가 필요합니다` : '식이 끝나지 않았습니다');
    i += m[0].length;
    let v = parseFloat(m[0]);
    if (s[i] === '%') { i++; v /= 100; }
    return v;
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
