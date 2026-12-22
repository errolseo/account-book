// 3-way 병합: 마지막 동기화본(base) 기준으로 이 기기(local)와 원격(remote)의 변경을 합친다.
// 문서는 id 로 비교하므로, 폰과 PC에서 각각 다른 거래를 추가해도 둘 다 살아남는다.
// 같은 거래를 양쪽에서 고쳤으면 필드별로 합친다 (암호화된 감춘 내역은 문서 통째로).
// 같은 필드를 양쪽에서 다르게 고친 경우에만 충돌이며, 이때는 이 기기의 값을 택한다.
// 단 다른 기기에서 감춘 문서를 이 기기가 (감춘 것을 받기 전의) 평문으로 고쳤으면 감춘 쪽을 남긴다:
// 평문 수정이 감춤을 되돌리지 않게. 그런 문서 id 는 hiddenKept 로 알려, 키가 있으면 저장소가 수정을 다시 얹는다.

import { same, isObj } from './util.ts';
import { ALIAS_MAPS } from './model.ts';
import type { Tx } from './types.ts';

type Doc = Record<string, unknown>;
const MAPS = new Set<string>(ALIAS_MAPS);
const isPrim = (x: unknown) => x === null || typeof x !== 'object';
/** 문자열 같은 원시값 목록이거나 없음(마지막 항목을 지우면 키가 빠지므로 빈 목록으로 본다) */
const primList = (x: unknown) => x === undefined || (Array.isArray(x) && x.every(isPrim));
const sealed = (d: Doc | undefined) => d?.enc != null;

function keyOf(arr: unknown): 'id' | 'name' | null {
  if (!Array.isArray(arr) || !arr.length) return null;
  if (arr.every((x) => isObj(x) && x.id != null)) return 'id';
  if (arr.every((x) => isObj(x) && typeof x.name === 'string')) return 'name';
  return null;
}

/** 원시값 목록(소분류·태그 등): 양쪽의 추가·삭제를 모두 반영. 한쪽에만 키가 있었는데 비면 키를 뺀다 */
function mergeList(b: unknown, l: unknown, r: unknown) {
  const L = Array.isArray(l) ? l : [], R = Array.isArray(r) ? r : [];
  const bs = new Set(Array.isArray(b) ? b : []), ls = new Set(L), rs = new Set(R);
  const out = L.filter((x) => rs.has(x) || !bs.has(x));
  for (const x of R) if (!ls.has(x) && !bs.has(x)) out.push(x);
  return out.length || (Array.isArray(l) && Array.isArray(r)) ? out : undefined;
}

interface Side { config: unknown; txs: Tx[] }

export function merge3(base: { config?: unknown; txs?: Tx[] }, local: Side, remote: Side) {
  let conflicts = 0;
  /** 다른 기기에서 감춘(암호화한) 문서를 이 기기가 평문으로 고쳐, 감춘 쪽(원격)을 남긴 거래 id */
  const hiddenKept: string[] = [];

  /** fields: 양쪽에서 고친 문서를 필드별로 합친다 (거래 문서용) */
  function mergeDocs(b: Doc[] | undefined, l: Doc[], r: Doc[], key: string, fields = false): Doc[] {
    const B = new Map((b || []).map((x) => [x[key], x]));
    const L = new Map(l.map((x) => [x[key], x]));
    const R = new Map(r.map((x) => [x[key], x]));
    const out: Doc[] = [];
    for (const id of new Set([...L.keys(), ...R.keys()])) {
      const bv = B.get(id), lv = L.get(id), rv = R.get(id);
      if (lv && rv) {
        if (same(lv, rv) || same(lv, bv)) out.push(rv);
        else if (same(rv, bv)) out.push(lv);
        else if (fields && !sealed(bv) && !sealed(lv) && sealed(rv)) { hiddenKept.push(String(id)); out.push(rv); }
        else if (fields && !sealed(bv) && !sealed(lv) && !sealed(rv)) out.push(mergeFields(bv, lv, rv));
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

  /** 거래 한 건: 필드마다 3-way (값은 통째로, 원시값 목록은 추가·삭제를 합친다). 같은 필드를 서로 다르게 고쳤으면 이 기기 값 */
  function mergeFields(b: Doc | undefined, l: Doc, r: Doc): Doc {
    const out: Doc = {};
    for (const k of new Set([...Object.keys(l), ...Object.keys(r)])) {
      const bk = b?.[k], lk = l[k], rk = r[k];
      let v: unknown;
      if (same(lk, bk)) v = rk;
      else if (same(rk, bk) || same(lk, rk)) v = lk;
      else if (primList(lk) && primList(rk)) v = mergeList(bk, lk, rk);
      else { conflicts++; v = lk; }
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  /** top: 설정 객체 자체 (별칭 맵은 그 바로 아래 키) */
  function mergeVal(b: unknown, l: unknown, r: unknown, top = false): unknown {
    if (same(l, b)) return r;
    if (same(r, b) || same(l, r)) return l;
    const k = keyOf(l) || keyOf(r);
    if (k && Array.isArray(l) && Array.isArray(r)) return mergeDocs(Array.isArray(b) ? b : [], l, r, k);
    if (primList(l) && primList(r)) return mergeList(b, l, r);
    if (isObj(l) && isObj(r)) {
      const out: Doc = {};
      for (const key of new Set([...Object.keys(l), ...Object.keys(r)])) {
        const v = (top && MAPS.has(key) ? mergeMap : mergeVal)(isObj(b) ? b[key] : undefined, l[key], r[key]);
        if (v !== undefined) out[key] = v;
      }
      return out;
    }
    conflicts++;
    return l;
  }

  /** 별칭 맵: 마지막 항목을 지우면 키가 빠지므로(normalizeConfig) 없는 쪽은 빈 맵으로 보고 항목별로 합친다. 비면 키를 뺀다 */
  function mergeMap(b: unknown, l: unknown, r: unknown): unknown {
    const map = (x: unknown) => x === undefined || isObj(x);
    if (!map(b) || !map(l) || !map(r)) return mergeVal(b, l, r);
    const out = mergeVal(b ?? {}, l ?? {}, r ?? {}) as Doc;
    return Object.keys(out).length ? out : undefined;
  }

  const config = mergeVal(base.config, local.config, remote.config, true);
  const txs = mergeDocs(base.txs as Doc[] | undefined, local.txs as Doc[], remote.txs as Doc[], 'id', true) as Tx[];
  return { config, txs, conflicts, hiddenKept };
}
