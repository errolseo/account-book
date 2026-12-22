// 확인 필요: 홈 위쪽 '확인 필요' 카드에 모을 문제들 (순수 함수 — 앱과 도구가 같이 쓴다)
//   1. 저장소·동기화 오류 (store.problems 의 오류. 알아서 다시 시도 중인 것은 뺀다) → 한 줄, 설정으로
//   2. 저장된 문서 검사(validateTx)의 오류
//   3. 계좌·카드: 출금 계좌가 없는 카드, 연결이 끊긴 간편결제, 여러 계좌·카드가 같이 쓰는 이름
//   4. 저장된 문서 검사의 주의, 장부 문제 (문서 검사와 겹치는 것은 뺀다)
// 문서는 저장된 모양 그대로 검사한다 (감춘 내역은 암호화된 문서: 평문으로 남은 칸만 본다).
// 평문 감춘 내역은 다음 잠금 해제 때 암호화되므로(설정의 '암호화 대기') 내용을 검사하지 않는다.
import { josa } from './util.ts';
import { compareTx, payList, txType } from './model.ts';
import { resolve, getAccount, findEntity, ambiguousKeys, type Ledger } from './ledger.ts';
import { validateTx, type Issue } from './validate.ts';
import type { Problem } from './store.ts';
import type { Config, Entity, Tx } from './types.ts';

export interface Check {
  level: 'error' | 'warn';
  message: string;
  /** 고칠 문서 (편집 창으로) */
  txId?: string;
  /** 고칠 계좌 (계좌 상세로) */
  accountId?: string;
  /** 고칠 카드·간편결제 (카드 설정으로) */
  cardId?: string;
  /** 갈 화면 */
  hash?: string;
}

export interface CheckOpts {
  /** 저장소·동기화 문제 (store.problems). 오류만 한 줄로 모은다 */
  problems?: ReadonlyArray<Pick<Problem, 'level' | 'message' | 'file'>>;
}

/** 저장소가 알아서 다시 시도하는 오류 (네트워크·서버): 기다리면 풀리므로 확인 필요에 넣지 않는다 */
const RETRYING = '잠시 후 자동으로 다시 시도합니다';
/** 장부 문제 중 문서 검사(validateTx)가 이미 알리는 것: 날짜·종류·금액·모르는 결제수단·계좌 */
const COVERED = [/^날짜/, /^알 수 없는 /, /을 읽을 수 없습니다: /, /^잔액 값이 없습니다$/];
/** 장부 문제 중 카드 검사가 카드 한 줄로 알리는 것 (문서마다·청구서마다 생긴다) */
const CARD_ISSUE = /(연결된 계좌가 없습니다|출금 계좌가 지정되지 않았습니다)$/;

/** 홈에 보이지 않는 검사 결과: 평문 감춘 내역(저장소가 암호화함), 줄 합계 차이(금액이 기준, 차액 줄이 붙음) */
const quiet = (i: Issue) => i.field === 'hidden' || i.field === 'id' || (i.field === 'items' && i.level === 'warn');

/**
 * 확인 필요 목록. txs: 저장된 문서 전부 (store.data.txs), ledger: store.ledger.
 * 순서: 저장소 오류 → 문서 오류 → 계좌·카드 → 문서 주의. 같은 종류 안에서는 최신 문서부터.
 */
export function checkItems(cfg: Config, txs: readonly Tx[], ledger: Ledger, opts: CheckOpts = {}): Check[] {
  const head: Check[] = [], errors: Check[] = [], entities: Check[] = [], warnings: Check[] = [];

  const errs = (opts.problems || []).filter((p) => p.level === 'error' && !p.message.includes(RETRYING));
  if (errs.length === 1) head.push({ level: 'error', message: errs[0].file ? `${errs[0].file}: ${errs[0].message}` : errs[0].message, hash: '#/settings' });
  else if (errs.length) head.push({ level: 'error', message: `데이터 오류 ${errs.length}건`, hash: '#/settings' });

  const skip = (t: Tx) => !!t.hidden && !t.enc;
  const docs = [...txs].sort(compareTx);
  const ids = new Set(txs.map((t) => t.id));
  const skipped = new Set(docs.filter(skip).map((t) => t.id)); // 장부의 문서는 잠금 해제한 평문일 수 있어 저장된 문서로 가린다
  const seen = new Set<string>();
  const add = (c: Check) => {
    const key = `${c.txId}\u0000${c.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    (c.level === 'error' ? errors : warnings).push(c);
  };
  /** 쓰인 결제수단·카드 (출금 계좌 검사는 쓰인 카드만) */
  const used = new Set<Entity>();
  for (const t of docs) {
    if (skipped.has(t.id)) continue;
    for (const i of validateTx(cfg, t, { ids })) if (!quiet(i)) add({ level: i.level, message: i.message, txId: t.id });
    const type = txType(t);
    if (type === 'expense') for (const p of payList(t)) for (const e of resolve(cfg, p.method).chain) used.add(e);
    else if (type === 'transfer') for (const e of resolve(cfg, t.from).chain) used.add(e);
  }

  // 장부 문제: 문서 검사와 겹치는 것, 카드 설정 문제는 빼고 문서마다 (최신순)
  const order = new Map(docs.map((t, i) => [t.id, i]));
  const issues = ledger.issues
    .filter((is) => is.tx && !skipped.has(is.tx.id) && !CARD_ISSUE.test(is.message) && !COVERED.some((re) => re.test(is.message)))
    .sort((a, b) => (order.get(a.tx!.id) ?? 0) - (order.get(b.tx!.id) ?? 0));
  for (const is of issues) add({ level: 'warn', message: is.message, txId: is.tx!.id });

  // 쓰인 카드: 신용·체크카드는 출금 계좌가, 간편결제는 이어지는 카드·계좌가 있어야 잔액에 반영된다
  for (const c of cfg.cards) {
    if (!used.has(c)) continue;
    if (c.kind === 'pay') {
      if (resolve(cfg, c.id).kind === 'unknown') entities.push({ level: 'warn', message: `${c.name}에 연결된 카드·계좌가 없습니다`, cardId: c.id });
    } else if (!getAccount(cfg, c.account)) {
      const none = c.account == null || c.account === '';
      entities.push({ level: 'warn', message: none ? `${c.name}의 출금 계좌가 지정되지 않았습니다` : `${c.name}의 출금 계좌를 찾을 수 없습니다: ${c.account}`, cardId: c.id });
    }
  }
  // 여러 계좌·카드가 같이 쓰는 이름·별칭: 그 이름으로 적은 기록은 먼저 나온 하나에 붙는다 → 그 계좌·카드로
  const all = [...cfg.accounts, ...cfg.cards] as Entity[];
  const keysOf = (e: Entity) => [e.id, e.name, ...(Array.isArray(e.aliases) ? e.aliases : [])].filter((k) => k != null && k !== '').map(String);
  for (const key of ambiguousKeys(cfg).keys()) {
    const owners = all.filter((e) => keysOf(e).includes(key));
    const names = owners.map((e) => String(e.name || e.id));
    const label = owners.map((e, i) => (names.indexOf(names[i]) !== names.lastIndexOf(names[i]) ? `${names[i]} (${e.id})` : names[i])).join(', ');
    const win = findEntity(cfg, key);
    const message = `이름 "${key}"${josa(key, '이/가')} 여러 계좌·카드에 쓰였습니다: ${label}`;
    entities.push(win?.t === 'card' ? { level: 'warn', message, cardId: win.v.id } : { level: 'warn', message, accountId: win?.v.id });
  }
  return [...head, ...errors, ...entities, ...warnings];
}

/** 확인 필요 한 줄: 같은 문제가 있는 문서들을 묶은 것 (txIds 는 최신순, 첫 문서부터 고친다) */
export interface CheckGroup extends Check { count: number; txIds: string[] }

/** 같은 문제(수준·문구)인 문서 검사를 한 줄로 묶는다. 계좌·카드·화면 이동은 그대로 한 줄씩. 순서는 처음 나온 자리 */
export function groupChecks(checks: readonly Check[]): CheckGroup[] {
  const out: CheckGroup[] = [];
  const byKey = new Map<string, CheckGroup>();
  for (const c of checks) {
    if (c.txId == null) { out.push({ ...c, count: 1, txIds: [] }); continue; }
    const key = `${c.level}\u0000${c.message}`;
    const g = byKey.get(key);
    if (g) { g.count++; g.txIds.push(c.txId); continue; }
    const first: CheckGroup = { ...c, count: 1, txIds: [c.txId] };
    byKey.set(key, first);
    out.push(first);
  }
  return out;
}
