// 3-way 병합: 마지막 동기화본(base) 기준으로 이 기기(local)와 원격(remote)의 변경을 합친다.
// 문서는 id 로 비교하므로, 폰과 PC에서 각각 다른 거래를 추가해도 둘 다 살아남는다.
// 같은 문서를 양쪽에서 다르게 고친 경우에만 충돌이며, 이때는 이 기기의 값을 택한다.

import { same, isObj } from './util.ts';
import type { Tx } from './types.ts';

type Doc = Record<string, unknown>;
const isPrim = (x: unknown) => x === null || typeof x !== 'object';

function keyOf(arr: unknown): 'id' | 'name' | null {
  if (!Array.isArray(arr) || !arr.length) return null;
  if (arr.every((x) => isObj(x) && x.id != null)) return 'id';
  if (arr.every((x) => isObj(x) && typeof x.name === 'string')) return 'name';
  return null;
}

interface Side { config: unknown; txs: Tx[] }

export function merge3(base: { config?: unknown; txs?: Tx[] }, local: Side, remote: Side) {
  let conflicts = 0;

  function mergeDocs(b: Doc[] | undefined, l: Doc[], r: Doc[], key: string): Doc[] {
    const B = new Map((b || []).map((x) => [x[key], x]));
    const L = new Map(l.map((x) => [x[key], x]));
    const R = new Map(r.map((x) => [x[key], x]));
    const out: Doc[] = [];
    for (const id of new Set([...L.keys(), ...R.keys()])) {
      const bv = B.get(id), lv = L.get(id), rv = R.get(id);
      if (lv && rv) {
        if (same(lv, rv) || same(lv, bv)) out.push(rv);
        else if (same(rv, bv)) out.push(lv);
        else if (isObj(lv) && isObj(rv) && key !== 'id') out.push(mergeVal(bv, lv, rv) as Doc);
        else { conflicts++; out.push(lv); }
      } else if (lv) {
        if (bv && same(lv, bv)) continue; // 원격에서 삭제됨
        out.push(lv); // 이 기기에서 추가(또는 수정 후 원격 삭제 → 보존)
      } else if (rv) {
        if (bv && same(rv, bv)) continue; // 이 기기에서 삭제됨
        out.push(rv);
      }
    }
    return out;
  }

  function mergeVal(b: unknown, l: unknown, r: unknown): unknown {
    if (same(l, b)) return r;
    if (same(r, b) || same(l, r)) return l;
    const k = keyOf(l) || keyOf(r);
    if (k && Array.isArray(l) && Array.isArray(r)) return mergeDocs(Array.isArray(b) ? b : [], l, r, k);
    if (Array.isArray(l) && Array.isArray(r) && l.every(isPrim) && r.every(isPrim)) {
      // 문자열 목록(소분류 등): 양쪽의 추가·삭제를 모두 반영
      const bs = new Set(Array.isArray(b) ? b : []), ls = new Set(l), rs = new Set(r);
      const out = l.filter((x) => rs.has(x) || !bs.has(x));
      for (const x of r) if (!ls.has(x) && !bs.has(x)) out.push(x);
      return out;
    }
    if (isObj(l) && isObj(r)) {
      const out: Doc = {};
      for (const key of new Set([...Object.keys(l), ...Object.keys(r)])) {
        const v = mergeVal(isObj(b) ? b[key] : undefined, l[key], r[key]);
        if (v !== undefined) out[key] = v;
      }
      return out;
    }
    conflicts++;
    return l;
  }

  const config = mergeVal(base.config, local.config, remote.config);
  const txs = mergeDocs(base.txs as Doc[] | undefined, local.txs as Doc[], remote.txs as Doc[], 'id') as Tx[];
  return { config, txs, conflicts };
}
