// 시트·붙여넣기에서 한 변경을 되돌리기·다시 하기 (Ctrl/⌘+Z, Ctrl/⌘+Shift+Z, 알림의 '되돌리기').
// 이 탭의 메모리에만 최근 30개를 둔다. 연결(저장소·데모)이 바뀌면 비운다.
// 문서는 저장된 모양 그대로(감춘 내역은 암호문과 복호화한 부분) 되살린다.
// 되돌릴 때 그 내역이 그사이 다른 곳(다른 칸·편집 창·동기화)에서 바뀌었으면 건드리지 않는다.
// 잠그면 감춘 내역의 단계는 이름을 '감춘 내역 금액'처럼 바꾸고 복호화한 부분을 버린다 (되돌리기 알림에 가게가 보이지 않게).
// 그 단계도 되돌릴 수 있다(암호문). 잠금을 푼 뒤 되살리면 그 줄을 다시 연다.
import { same } from '../../lib/util.ts';
import { store, sealedVault, CHANGING_PASSWORD, type SavedTx, type Store } from '../../lib/store.ts';
import type { Tx } from '../../lib/types.ts';

/** 되돌리기에 쓰는 스토어 기능 */
export type UndoStore = Pick<Store, 'data' | 'plain' | 'unlocked' | 'mode' | 'conn' | 'restoreTx' | 'deleteTx' | 'mutate' | 'subscribe' | 'unsealAll' | 'emit'>;

/**
 * 내역 하나: 전(null 이면 없던 것) → 후(null 이면 지운 것).
 * part: 고친 칸 이름 ('금액'). 잠그면 감춘 내역 단계의 이름이 '감춘 내역 금액'이 된다
 */
interface DocStep { kind: 'doc'; label: string; id: string; before: SavedTx | null; after: SavedTx | null; part?: string }
/** 붙여넣기처럼 한 번에 넣은 새 문서들 (감춘 내역이 아니다) */
interface AddStep { kind: 'add'; label: string; docs: Tx[] }
export type Step = DocStep | AddStep;
/** done: 되돌린(다시 한) 문서 수. 0 이면 그사이 바뀌어 하지 못함. id: 화면에서 잠깐 표시할 줄 */
export interface UndoResult { step: Step; done: number; total: number; id?: string }

const MAX = 30;
const stored = (s: UndoStore, id: string) => s.data.txs.find((t) => t.id === id) ?? null;
const sizeOf = (step: Step) => (step.kind === 'doc' ? 1 : step.docs.length);

/** 지금 저장된 모양 그대로 (감춘 내역은 금고 id 도: 암호가 바뀐 뒤에는 되살리지 않는다) */
export function snapshot(s: UndoStore, id: string): SavedTx | null {
  const doc = stored(s, id);
  return doc ? { doc, plain: s.plain.get(id) ?? null, ...sealedVault(doc, s.data.config.vault) } : null;
}
/** 지금 그 모양인지 (동기화로 다시 읽어 객체가 바뀌어도 내용이 같으면 같다) */
function isAt(s: UndoStore, id: string, want: SavedTx | null) {
  const cur = stored(s, id);
  return want ? !!cur && same(cur, want.doc) : !cur;
}

export class UndoHistory {
  past: Step[] = [];
  future: Step[] = [];
  private at = '';
  /** 마지막으로 본 잠금 해제 상태 (풀림 → 잠김을 알아채려고) */
  private open = false;
  readonly s: UndoStore;
  constructor(s: UndoStore) {
    this.s = s;
    this.open = s.unlocked;
    s.subscribe(() => this.check()); // 잠그는 즉시 감춘 내역의 이름·복호화한 부분을 버린다
  }

  /** 다른 저장소·데모로 바뀌었으면 쌓인 것을 버리고, 잠겼으면 감춘 내역의 단계를 가린다 */
  private check() {
    const c = this.s.conn;
    const at = [this.s.mode, c?.owner, c?.repo, c?.branch, c?.prefix].join('|');
    if (at !== this.at) { this.past = []; this.future = []; this.at = at; }
    if (this.open && !this.s.unlocked) this.redact();
    this.open = this.s.unlocked;
  }
  /** 감춘 내역(지금 감춘 것 포함)의 단계: 이름은 칸 이름만, 복호화한 부분은 버린다 */
  private redact() {
    const hiddenNow = new Set(this.s.data.txs.filter((t) => t.hidden).map((t) => t.id));
    for (const step of [...this.past, ...this.future]) {
      if (step.kind !== 'doc' || !(step.before?.doc.hidden || step.after?.doc.hidden || hiddenNow.has(step.id))) continue;
      step.label = step.part ? `감춘 내역 ${step.part}` : '감춘 내역';
      if (step.before) step.before = { ...step.before, plain: null };
      if (step.after) step.after = { ...step.after, plain: null };
    }
  }
  private push(step: Step) {
    this.check();
    this.past.push(step);
    if (this.past.length > MAX) this.past.shift();
    this.future = [];
    return step;
  }

  /**
   * 칸 고치기: 저장 전에 부르고, 저장한 뒤 돌려받은 함수를 부르면 한 단계로 쌓인다 (바뀐 것이 없으면 쌓지 않는다 → null).
   * part: 고친 칸 이름 (잠근 뒤의 이름 '감춘 내역 금액')
   */
  edit(id: string, label: string, part?: string) {
    const before = snapshot(this.s, id);
    return (): Step | null => {
      const after = snapshot(this.s, id);
      if (!before || !after || same(before.doc, after.doc)) return null;
      return this.push(part ? { kind: 'doc', label, id, before, after, part } : { kind: 'doc', label, id, before, after });
    };
  }
  /** 새 내역을 저장한 뒤 */
  added(id: string, label: string) {
    const after = snapshot(this.s, id);
    return after ? this.push({ kind: 'doc', label, id, before: null, after }) : null;
  }
  /** store.deleteTx 가 돌려준 값으로 */
  deleted(saved: SavedTx, label: string) {
    return this.push({ kind: 'doc', label, id: saved.doc.id, before: saved, after: null });
  }
  /** 한 번에 넣은 새 문서들 (붙여넣기) */
  addedMany(ids: readonly string[], label: string) {
    const docs = ids.map((id) => stored(this.s, id)).filter((t): t is Tx => !!t);
    return docs.length ? this.push({ kind: 'add', label, docs }) : null;
  }

  /** 마지막 변경을 되돌린다. 되돌릴 것이 없으면 null */
  undo(): UndoResult | null {
    this.check();
    const step = this.past.pop();
    if (!step) return null;
    const r = this.run(step, true, () => this.past.push(step));
    if (r.done) this.future.push(step); // 그사이 바뀌어 못 했으면 버린다
    return r;
  }
  redo(): UndoResult | null {
    this.check();
    const step = this.future.pop();
    if (!step) return null;
    const r = this.run(step, false, () => this.future.push(step));
    if (r.done) this.past.push(step);
    return r;
  }
  /** 알림의 '되돌리기': 그 단계를 (뒤에 다른 변경이 있어도) 되돌린다. 이미 되돌렸으면 null */
  undoStep(step: Step): UndoResult | null {
    this.check();
    const i = this.past.lastIndexOf(step);
    if (i < 0) return null;
    if (i === this.past.length - 1) return this.undo();
    this.past.splice(i, 1); // 순서를 건너뛴 되돌리기는 다시 하기에 넣지 않는다
    return this.run(step, true, () => this.past.splice(i, 0, step));
  }

  /**
   * 감춘 내역 암호를 바꾸는 중이라 거절되면(잠깐) 그 단계를 있던 자리에 두어 끝난 뒤에 다시 할 수 있게 한다.
   * 다른 오류(그사이 금고가 바뀐 감춘 내역 등)는 다시 해도 안 되므로 버린다. 거절은 아무것도 바꾸기 전에 난다 (store.restoreTx)
   */
  private run(step: Step, back: boolean, keep: () => void): UndoResult {
    try {
      return this.apply(step, back);
    } catch (e) {
      if ((e as Error).message === CHANGING_PASSWORD) keep();
      throw e;
    }
  }

  private apply(step: Step, back: boolean): UndoResult {
    const s = this.s, total = sizeOf(step);
    if (step.kind === 'doc') {
      const from = back ? step.after : step.before, to = back ? step.before : step.after;
      if (!isAt(s, step.id, from)) return { step, done: 0, total };
      if (to) {
        // 잠겨 있으면 복호화한 부분은 메모리에 두지 않는다 (잠금을 풀면 다시 연다)
        s.restoreTx({ ...to, plain: s.unlocked ? to.plain : null });
        // 잠근 사이 복호화한 부분을 버린 단계: 열려 있으면 바로 다시 열어 줄이 보이게
        if (s.unlocked && !to.plain && to.doc.hidden && to.doc.enc) void s.unsealAll().then(() => s.emit());
        return { step, done: 1, total, id: step.id };
      }
      // 지울 때 돌려받은 값(있던 파일 등)으로 바꿔 두어야 다음에 되살릴 때 정확하다
      const saved = s.deleteTx(step.id);
      if (saved) { if (back) step.after = saved; else step.before = saved; }
      return { step, done: 1, total };
    }
    // 붙여넣기: 되돌리기는 그대로인 것만 한 번에 빼고, 다시 하기는 빠진 것만 한 번에 넣는다
    if (back) {
      const drop = new Set(step.docs.filter((d) => same(stored(s, d.id), d)).map((d) => d.id));
      if (drop.size) s.mutate((ds) => { ds.txs = ds.txs.filter((t) => !drop.has(t.id)); }, { op: '되돌리기', label: step.label });
      return { step, done: drop.size, total };
    }
    const add = step.docs.filter((d) => !stored(s, d.id));
    if (add.length) s.mutate((ds) => { ds.txs = [...add, ...ds.txs]; }, { op: '다시 하기', label: step.label });
    return { step, done: add.length, total };
  }
}

/** 앱에서 쓰는 하나 (시트와 붙여넣기 창이 함께 쓴다) */
export const sheetHistory = new UndoHistory(store);

/** Ctrl/⌘+Z → 'undo', Ctrl/⌘+Shift+Z·Ctrl+Y → 'redo'. 자판(한글·영문)과 상관없이 물리 키로 본다 */
export function undoKey(e: { code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): 'undo' | 'redo' | null {
  if (e.altKey || !(e.ctrlKey || e.metaKey)) return null;
  if (e.code === 'KeyZ') return e.shiftKey ? 'redo' : 'undo';
  if (e.code === 'KeyY' && e.ctrlKey && !e.metaKey && !e.shiftKey) return 'redo';
  return null;
}
