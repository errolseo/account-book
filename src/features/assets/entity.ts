// 계좌·카드 편집의 계산: 이름을 바꿔도 이름으로 적은 거래가 그대로 이어지게, 지울 때 참조하는 거래·카드 세기,
// 다른 계좌·카드가 이미 쓰는 이름 막기
import { findEntity, resolve } from '../../lib/ledger.ts';
import { payList, earnList, isPoint } from '../../lib/model.ts';
import type { Card, Config, Entity, Tx } from '../../lib/types.ts';
import { josa } from '../../lib/util.ts';

/**
 * 이름을 바꾸면 예전 이름을 별칭(aliases)으로 남긴다. 장부는 결제수단·계좌를 id → 이름 → 별칭 순으로 찾으므로
 * 'pay: 신한카드'처럼 이름으로 적은 거래가 계속 이 계좌·카드를 가리킨다. 중복, id·새 이름과 같은 별칭은 뺀다
 */
export function keepOldName<T extends Entity>(prev: Entity | null | undefined, next: T): T {
  const old = prev?.name;
  if (typeof old !== 'string' || !old.trim() || old === next.name) return next;
  const list = [...(Array.isArray(next.aliases) ? next.aliases.map(String) : []), old];
  const aliases = [...new Set(list)].filter((x) => x.trim() && x !== next.id && x !== next.name);
  const out: T = { ...next };
  if (aliases.length) out.aliases = aliases; else delete out.aliases;
  return out;
}

/** 계좌·카드를 가리키는 글자: id·이름·별칭 */
const keysOf = (e: Entity) => [e.id, e.name, ...(Array.isArray(e.aliases) ? e.aliases : [])].filter((k) => k != null && k !== '').map(String);
const entities = (cfg: Config) => [...cfg.accounts, ...cfg.cards] as Entity[];

/** 계좌·카드가 이미 쓰는 글자 전부 (새 id 를 고를 때 피한다) */
export const takenKeys = (cfg: Config) => new Set(entities(cfg).flatMap(keysOf));

/**
 * name 을 이미 쓰는 다른 계좌·카드 (id·이름·별칭 중 하나가 같다). selfId 의 것은 빼고 본다. 없으면 null.
 * 장부·가져오기는 이름·별칭으로도 찾으므로(findEntity) 겹치면 그 이름으로 적은 기록이 먼저 등록된 쪽에 붙는다
 */
export function nameClash(cfg: Config, name: string, selfId: string | null): Entity | null {
  if (!name) return null;
  return entities(cfg).find((e) => (selfId == null || e.id !== selfId) && keysOf(e).includes(name)) ?? null;
}

/** nameClash 로 찾은 계좌·카드가 name 을 어떻게 쓰는지 */
export function clashMessage(e: Entity, name: string) {
  if (e.name === name) return `이미 다른 계좌·카드가 쓰는 이름이에요: ${name}`;
  if (String(e.id) === name) return `‘${name}’${josa(name, '은/는')} ${e.name}의 ID라 쓸 수 없어요`;
  return `‘${name}’${josa(name, '은/는')} ${e.name}의 예전 이름(별칭)이에요. 그 이름으로 적은 기록이 ${e.name}${josa(e.name, '을/를')} 가리키니 다른 이름을 쓰세요`;
}

const REF_KEYS = ['account', 'point', 'from', 'to', 'card'] as const;
/** id 의 계좌·카드를 가리키는 거래 수. 결제수단·적립·계좌·보내는/받는 곳·카드를 id·이름·별칭 어느 것으로 적었든 센다 */
export function countRefs(cfg: Config, txs: readonly Tx[], id: string) {
  const hit = (ref: unknown) => findEntity(cfg, ref)?.v.id === id;
  let n = 0;
  for (const t of txs) {
    if (payList(t).some((p) => hit(p.method)) || earnList(t).some((e) => hit(e.point)) || REF_KEYS.some((k) => hit(t[k]))) n++;
  }
  return n;
}

/**
 * id 의 계좌·카드에서 돈이 나가는 다른 카드·간편결제 (출금 계좌·연결 계좌, 간편결제의 실제 결제수단을 끝까지 따라가서).
 * 그 계좌·카드를 지우면 이 카드들의 출금처가 비게 된다
 */
export function dependents(cfg: Config, id: string): Card[] {
  return cfg.cards.filter((c) => c.id !== id && resolve(cfg, c.id).chain.some((e) => e.id === id));
}

export type Moved = { id: string; key: 'account' | 'via'; prev: string };
/**
 * 지울 계좌·카드를 직접 가리키는 카드의 출금 계좌(간편결제는 실제 결제수단)를 to 로 바꾼다 (cfg 를 고친다).
 * to 가 빈 값이면 그 키를 지운다 (출금 계좌 미지정). 그 카드를 거쳐 결제하는 간편결제는 카드가 옮겨지므로 그대로.
 * 바꾼 것 [{ 카드 id, 키, 예전 값 }] (되돌리기용). 지우기 전에 불러야 한다 (이름·별칭으로 적은 참조도 찾게)
 */
export function retarget(cfg: Config, id: string, to: string) {
  const moved: Moved[] = [];
  for (const c of cfg.cards) {
    const key = c.kind === 'pay' ? 'via' : 'account';
    const ref = c[key];
    if (ref == null || ref === '' || findEntity(cfg, ref)?.v.id !== id) continue;
    moved.push({ id: c.id, key, prev: String(ref) });
    if (to) c[key] = to; else delete c[key];
  }
  return moved;
}

/** 적립 규칙 하나: 그 계좌·카드의 earn 키(포인트 id, 이름 또는 별칭)와 비율 */
export type EarnRule = { list: 'accounts' | 'cards'; id: string; name: string; key: string; rate: number };
/** 이 포인트로 쌓는 다른 계좌·카드의 적립 규칙 (이름·별칭으로 적은 것도). 포인트가 아니면 빈 목록 */
export function earnRefs(cfg: Config, pointId: string): EarnRule[] {
  const out: EarnRule[] = [];
  if (!cfg.accounts.some((a) => a.id === pointId && isPoint(a))) return out;
  for (const list of ['accounts', 'cards'] as const) {
    for (const e of cfg[list] as Entity[]) {
      for (const [key, rate] of Object.entries(e.earn || {})) {
        if (findEntity(cfg, key)?.v.id === pointId) out.push({ list, id: e.id, name: e.name, key, rate });
      }
    }
  }
  return out;
}

export type Removed = { ent: Entity; at: number; moved: Moved[]; to: string; earn?: EarnRule[] };
/**
 * 계좌·카드를 지운다 (cfg 를 고친다). 그것을 출금처로 쓰는 카드·간편결제는 to 로 옮기거나, 빈 값이면 비운다.
 * 되돌리기에 쓸 값을 돌려준다 (없는 id 면 null)
 */
export function removeEntity(cfg: Config, list: 'accounts' | 'cards', id: string, to = ''): Removed | null {
  const arr = cfg[list] as Entity[];
  const at = arr.findIndex((x) => x.id === id);
  if (at < 0) return null;
  const moved = retarget(cfg, id, to); // 지우기 전에: 이름·별칭으로 적은 출금처도 찾게
  // 포인트: 그 포인트로 쌓던 적립 규칙도 지운다 (남으면 새 내역마다 없는 포인트로 적립된다)
  const earn = list === 'accounts' ? earnRefs(cfg, id) : [];
  for (const r of earn) {
    const e = (cfg[r.list] as Entity[]).find((x) => x.id === r.id);
    if (!e?.earn) continue;
    delete e.earn[r.key];
    if (!Object.keys(e.earn).length) delete e.earn;
  }
  const [ent] = arr.splice(at, 1);
  return { ent, at, moved, to, ...(earn.length ? { earn } : {}) };
}

/** removeEntity 되돌리기: 원래 자리에 다시 넣고, 옮긴 카드의 출금처는 그 뒤로 바뀌지 않았을 때만 예전 값으로 (cfg 를 고친다) */
export function restoreEntity(cfg: Config, list: 'accounts' | 'cards', r: Removed) {
  const arr = cfg[list] as Entity[];
  if (!arr.some((x) => x.id === r.ent.id)) arr.splice(Math.min(r.at, arr.length), 0, { ...r.ent });
  for (const m of r.moved) {
    const c = cfg.cards.find((x) => x.id === m.id);
    if (c && (c[m.key] ?? '') === r.to) c[m.key] = m.prev;
  }
  // 지운 적립 규칙: 그사이 같은 포인트로 새로 적은 규칙이 없을 때만
  for (const e of r.earn ?? []) {
    const x = (cfg[e.list] as Entity[]).find((y) => y.id === e.id);
    if (!x || Object.keys(x.earn || {}).some((k) => findEntity(cfg, k)?.v.id === r.ent.id)) continue;
    x.earn = { ...x.earn, [e.key]: e.rate };
  }
}
