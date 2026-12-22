// 앱 상태: 데이터셋, 로컬 캐시, GitHub 동기화, 감춘 내역 금고
//
// 데이터셋 = { config, txs }. 감춘 내역은 메모리·캐시·원격 어디에서나 암호화된 형태로 저장된다.
// 복호화한 부분(secret)은 잠금 해제 중에만 메모리(this.plain)에 있고, 화면에는 지금 문서의 평문 부분과 합쳐 보인다.
// 다른 도구가 평문으로 쓴 감춘 내역은 캐시에 남기지 않고(omit → 다음 동기화 때 저장소에서 되살림),
// 잠금을 해제한 기기가 암호화해서 저장소의 평문을 바꾼다.
// 캐시에는 데이터와 병합 기준(원격 파일의 sha)만 둔다. 원격 파일 내용은 필요할 때 sha 로 다시 받는다.
// React 는 subscribe 로 구독한다: getVersion(동기화 상태까지 모든 변경) / getDataVersion(화면 데이터가 바뀔 때만).

import { GitHub, GitHubError, gitBlobSha, type Connection, type Head } from './github.ts';
import { parseFiles, buildFiles, normalizeConfig, defaultConfig, canonicalTx, describeTx, normPrefix, unionConfig, yearFile, CONFIG_FILE, type FileError } from './model.ts';
import { merge3 } from './merge.ts';
import { buildLedger, type Ledger } from './ledger.ts';
import * as V from './vault.ts';
import { clone, newId, nowStr, debounce, isObj, same, type Debounced } from './util.ts';
import type { Config, Dataset, Tx, TxDraft, Vault } from './types.ts';

const LS = { conn: 'ab:conn', cache: 'ab:cache', ui: 'ab:ui' };
const readLS = (k: string) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const writeLS = (k: string, v: unknown) => {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch (e) {
    console.warn(e);
    return false;
  }
};

/** 네트워크·서버 오류 뒤 자동 재시도 간격 (바뀐 것이 남아 있는 동안, 마지막 값으로 계속) */
const BACKOFF = [5_000, 15_000, 60_000, 300_000];
/** 탭이 다시 보이거나 포커스를 받을 때, 마지막 동기화가 이보다 오래됐으면 당겨 온다 */
const WAKE_AFTER = 60_000;
/** 탭이 보이는 동안 당겨 오는 간격 (열어 둔 탭에도 새 커밋이 들어오게) */
const PULL_EVERY = 10 * 60_000;
/** 저장 충돌(그사이 다른 곳에서 저장)이면 다시 받아 병합하는 횟수 */
const MAX_TRY = 4;
/** config.json 에서 빠지면 '기본값으로 초기화'가 아니라 '안 바뀜'으로 보는 항목 (앱은 늘 쓴다) */
const SECTIONS = ['categories', 'incomeCategories', 'accounts', 'cards'] as const;
const TOKEN_EXPIRED = '토큰이 만료되었거나 올바르지 않습니다. 설정 › 데이터 저장소에서 새 토큰으로 바꿔 주세요';
const TOKEN_DENIED = '토큰에 이 저장소의 쓰기 권한(Contents: Read and write)이 없습니다. 설정 › 데이터 저장소에서 토큰을 바꿔 주세요';
const INTERRUPTED = '그사이 데모 보기나 다른 연결이 시작되어 멈췄습니다. 다시 시도하세요';
const RETRY_NOTE = ' · 잠시 후 자동으로 다시 시도합니다';
/** 바꾼 암호를 올리는 동안 감춘 내역을 봉인하는 일 (바꾸지 못해 되돌리면 새 암호로 봉인한 것은 열 수 없다) */
export const CHANGING_PASSWORD = '감춘 내역 암호를 바꾸는 중이에요. 끝난 뒤에 다시 하세요';
/** 지운(되돌릴) 감춘 내역의 암호문이 지금 금고의 것이 아니다: 되살리면 어느 암호로도 열 수 없다 */
export const RESTORE_OTHER_VAULT = '감춘 내역 암호가 그사이 바뀌어 되살릴 수 없어요';

/** 원격 파일. text = null 이면 아직 안 받음 (캐시에는 sha 만 둔다) */
interface RemoteFile { sha: string; text: string | null }
interface Remote { commit: string | null; tree: string | null; files: Record<string, RemoteFile> }
/** 저장소 식별 (토큰 제외). 같은 저장소에 다시 연결하면 기억해 둔 병합 기준을 쓴다 */
export interface RepoId { owner: string; repo: string; branch: string; prefix: string }
type Parsed = ReturnType<typeof parseFiles>;

const texts = (files: Record<string, RemoteFile>) => {
  const out: Record<string, string> = {};
  for (const [p, f] of Object.entries(files)) {
    if (f.text == null) throw new Error(`내부 오류: ${p} 내용을 받기 전에 읽으려 했습니다`); // 빠진 파일로 읽으면 중복·삭제가 생긴다
    out[p] = f.text;
  }
  return out;
};
const readRemote = (r: unknown): Remote | null => {
  if (!isObj(r) || !isObj(r.files)) return null;
  const files: Record<string, RemoteFile> = {};
  for (const [p, f] of Object.entries(r.files)) if (isObj(f) && typeof f.sha === 'string') files[p] = { sha: f.sha, text: typeof f.text === 'string' ? f.text : null };
  return { commit: typeof r.commit === 'string' ? r.commit : null, tree: typeof r.tree === 'string' ? r.tree : null, files };
};
const isRepo = (x: unknown): x is RepoId => isObj(x) && typeof x.owner === 'string' && typeof x.repo === 'string';
const repoOf = (c: Connection | RepoId): RepoId => ({ owner: c.owner.trim(), repo: c.repo.trim(), branch: (c.branch || 'main').trim(), prefix: normPrefix(c.prefix) });
const sameRepo = (a: RepoId | null | undefined, b: Connection | RepoId | null | undefined) => {
  if (!a || !b) return false;
  const x = repoOf(a), y = repoOf(b);
  return x.owner.toLowerCase() === y.owner.toLowerCase() && x.repo.toLowerCase() === y.repo.toLowerCase() && x.branch === y.branch && x.prefix === y.prefix;
};
const isPlainHidden = (t: Tx) => !!t.hidden && !t.enc;
const byId = <T extends { id: string }>(list: readonly T[]) => new Map(list.map((t) => [t.id, t]));
/** 감춘 내역의 변경 설명 (describeTx 와 같다): 커밋 메시지·캐시에 내용을 남기지 않는다 */
const HIDDEN_LABEL = '감춘 내역';
/** 봉인된 문서의 평문 부분에 이 금고가 감추는 키가 있다 (금액까지 암호화를 켜기 전의 설정으로 봉인한 문서 등). keep = plainKeys(금고) */
const exposes = (t: Tx, keep: readonly string[]) => Object.keys(t).some((k) => k !== 'enc' && !keep.includes(k));
const strMap = (v: unknown) => new Map(isObj(v) ? Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string') : []);
/** id → 파일 을 캐시에 파일별 id 목록으로 (경로를 문서마다 되풀이하지 않게) */
const byPath = (m: ReadonlyMap<string, string>) => {
  if (!m.size) return undefined;
  const out: Record<string, string[]> = {};
  for (const [id, p] of m) (out[p] ||= []).push(id);
  return out;
};
const fromPaths = (v: unknown) => {
  const m = new Map<string, string>();
  if (isObj(v)) for (const [p, ids] of Object.entries(v)) if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') m.set(id, p);
  return m;
};

export type SyncState = 'local' | 'synced' | 'dirty' | 'syncing' | 'error' | 'offline' | 'demo';
export type NotifyKind = 'info' | 'warn' | 'error';
/** 알림 안의 버튼: 누르면 hash 로 이동 */
export interface NotifyAction { label: string; hash: string }
/** 설정 화면에 보일 문제 (파일 오류, 경고, 동기화·토큰 오류) */
export interface Problem { level: 'error' | 'warn'; file?: string; message: string }
/** 마지막으로 원격에서 받은 변경 (다른 기기가 쓴 것만 센다) */
export interface LastPull { at: string; added: number; changed: number }
/** 아직 올리지 않은 변경 하나 (커밋 메시지용). ids: 다룬 거래 — 그 거래가 감춘 내역이 되면 설명을 HIDDEN_LABEL 로 바꾼다 */
interface Change { op: string; label: string; rev: number; ids?: string[] }
/** 복호화한 부분 (enc 가 같을 때만 유효) */
interface Secret { enc: string; secret: Record<string, unknown> }
/** resealAll 직전 상태 (바꾼 금고를 올리지 못하면 되돌린다). after = 다시 봉인한 데이터, mark = 그 변경 */
interface ResealUndo {
  data: Dataset;
  dirty: boolean;
  changes: Change[];
  key: CryptoKey | null;
  keyVault: string | null;
  plain: Map<string, Secret>;
  badEnc: Set<string>;
  after: Dataset;
  mark: Change | null;
}
export interface SavedTx {
  doc: Tx;
  plain: Secret | null;
  /** 지울 때 있던 파일 (tx/연도.json 이 아닐 때만). 지운 것이 올라간 뒤 되살려도 그 파일로 돌아간다 */
  path?: string;
  /** 봉인한 감춘 내역이면 그때의 금고 id (vaultId): 그사이 금고(암호)가 바뀌었으면 되살리지 않는다 (restoreTx) */
  vault?: string | null;
}
/** 봉인한 감춘 내역을 남길 때 그 금고 id (되살릴 때 같은 금고인지 본다) */
export const sealedVault = (doc: Tx, vault: Vault | null | undefined) => (doc.hidden && doc.enc ? { vault: V.vaultId(vault) } : {});

export class NeedVaultError extends Error {
  code = 'NEED_VAULT';
  count: number;
  constructor(count: number) {
    super(`감춘 내역 ${count}건을 암호화하려면 먼저 암호를 설정하거나 잠금을 해제하세요`);
    this.count = count;
  }
}

/**
 * 가져올 백업의 감춘 내역이 다른 암호(금고)로 암호화되어 있다 (암호를 바꾸기 전에 내보낸 백업 등).
 * importBundle 을 { password: 백업할 때의 암호 } 로 다시 부르면 열어서 지금 암호로 다시 봉인하고,
 * { skipHidden: true } 면 그 감춘 내역만 빼고 가져온다
 */
export class VaultMismatchError extends Error {
  name = 'VaultMismatchError';
  /** 다른 암호로 암호화된 감춘 내역 수 */
  hidden: number;
  constructor(hidden: number) {
    super(`다른 암호로 암호화된 감춘 내역 ${hidden}건이 들어 있어요. 백업할 때의 암호를 입력하거나, 감춘 내역을 빼고 가져오세요`);
    this.hidden = hidden;
  }
}
/** 저장소 데이터 파일 형식 오류 (파일별 내용은 problems) */
class FileFormatError extends Error {}

/** 원격에서 새로 생기거나 바뀐 문서 수. 이 기기에도 같은 것이 있으면(메아리) 세지 않고, 감춘 내역도 세지 않는다 */
function remoteNews(base: readonly Tx[], remote: readonly Tx[], local: readonly Tx[], maybe: (id: string) => boolean) {
  const B = byId(base), L = byId(local);
  let added = 0, changed = 0;
  for (const r of remote) {
    if (r.hidden || !maybe(r.id)) continue;
    const b = B.get(r.id), l = L.get(r.id);
    if (l && same(l, r)) continue;
    if (!b) {
      if (!l) added++;
    } else if (!same(b, r)) changed++;
  }
  return { added, changed };
}

export class Store {
  listeners = new Set<() => void>();
  version = 0;
  /** 화면 데이터(설정·거래·잠금 상태)가 바뀔 때만 오른다 */
  dataVersion = 0;
  mode: 'local' | 'github' | 'demo' = 'local';
  conn: Connection | null = null;
  /** 병합 기준(remote)이 어느 저장소의 것인지. 연결을 해제해도 남아서 같은 저장소에 다시 연결할 때 쓴다 */
  baseRepo: RepoId | null = null;
  data: Dataset = { config: defaultConfig(), txs: [] };
  remote: Remote | null = null;
  dirty = false;
  rev = 0;
  changes: Change[] = [];
  status: { state: SyncState; message: string } = { state: 'local', message: '' };
  /** 마지막으로 읽은 원격 파일의 오류(저장을 멈춤)와 경고 */
  fileErrors: FileError[] = [];
  fileWarnings: FileError[] = [];
  lastSync: string | null = null;
  lastPull: LastPull | null = null;
  /** 토큰 문제(401/403)로 멈춤: 설정에서 토큰을 바꿔야 한다 */
  needsToken = false;
  firstRun = false;
  key: CryptoKey | null = null;
  plain = new Map<string, Secret>(); // id → 복호화한 부분
  /** 다른 기기에서 암호가 바뀌었는데 예전 암호로 봉인한 내역을 아직 못 올림: 새 암호로 잠금을 해제하면 다시 봉인한다 */
  hold: { vault: Vault; ids: string[] } | null = null;
  syncing: Promise<void> | null = null;
  syncQueued = false;
  notify: (message: string, kind?: NotifyKind, action?: NotifyAction) => void = () => {};
  autoSync: Debounced<[]> = debounce(() => { this.sync(); }, 2500);
  /** 타이머 (테스트에서 바꿔 끼운다) */
  setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms);
  clearTimer: (t: unknown) => void = (t) => clearTimeout(t as ReturnType<typeof setTimeout>);
  delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  private keyVault: string | null = null; // 키를 만든 금고 (vaultId)
  private holdKey: CryptoKey | null = null; // hold 중 예전 암호의 키 (메모리에만)
  /**
   * 이 기기에서 암호를 바꾼 뒤, 새 금고가 저장소에 올라갈 때까지 예전 암호의 키 (GitHub 모드, 메모리에만. 잠그면 버린다 — 바꾸는 중이면 끝날 때).
   * from·next = 예전·새 금고의 vaultId. 그사이 다른 기기가 예전 암호로 올린 감춘 내역을 동기화 때 새 암호로 다시 봉인한다
   */
  private prevKey: { key: CryptoKey; from: string; next: string } | null = null;
  /** '저장소 데이터만'·다른 저장소로 연결했다: 첫 동기화에서 금고가 달라 잠글 때 다른 기기 탓으로 알리지 않는다 */
  private switched = false;
  /**
   * 바꾼 암호(새 금고 next)를 올리는 중 (changePassword). key = 새 금고의 키: 그사이 잠가도 끝날 때까지 둔다 (메모리에만.
   * 올리기 전 병합에서 다른 기기가 예전 암호로 올린 것을 새 암호로 다시 봉인한다). 그동안 감춘 내역을 봉인하는 일은 거절하고,
   * 캐시에는 바꾸기 전의 모습(undo)에 그사이 고친 것을 얹어 쓴다 (올라가기 전에 탭을 닫으면 바꾸기 전 그대로 열린다)
   */
  private staging: { key: CryptoKey; next: string; undo: ResealUndo | null } | null = null;
  /** changePassword 가 진행 중 (먼저 동기화하는 것부터 끝날 때까지) */
  private changing = false;
  /** tx/연도.json 이 아닌 파일에 있는 문서의 파일 (마지막 동기화 기준, 캐시에도). 지운 내역을 되살리면 그 파일로 */
  private placed = new Map<string, string>();
  /** 되살린 문서를 둘 파일 (원격에 없는 동안 buildFiles 에 넘긴다) */
  private hints = new Map<string, string>();
  private badEnc = new Set<string>(); // 이 키로 열리지 않은 암호문 (알림을 한 번만)
  private omitted: string[] = []; // 캐시에 남기지 않은 평문 감춘 내역 id (다음 동기화 때 되살린다)
  private reparse = false; // 예전 형식 캐시: 한 번은 원격을 다시 읽는다
  private configProblems: Problem[] = [];
  private syncProblem: Problem | null = null;
  private editProblem: Problem | null = null;
  private storageFull = false;
  private gen = 0; // 연결·데모 전환마다 오른다. 진행 중이던 동기화는 이 값이 바뀌면 아무것도 쓰지 않고 멈춘다
  private retryN = 0;
  private retryTimer: unknown = null;
  private lastTryAt = 0;
  private listening = false;
  private clock = '';
  private _ledger: Ledger | null = null;
  private _view: Tx[] | null = null;

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getVersion = () => this.version;
  getDataVersion = () => this.dataVersion;
  emit() { this.version++; for (const fn of this.listeners) fn(); }
  setStatus(state: SyncState, message = '') { this.status = { state, message }; this.emit(); }
  get config(): Config { return this.data.config; }
  get prefix() { return normPrefix(this.conn?.prefix); }
  /** 화면 데이터가 바뀜: 계산 캐시를 버리고 dataVersion 을 올린다 (emit 은 따로) */
  private touch() { this._ledger = null; this._view = null; this.dataVersion++; }

  init() {
    this.conn = readLS(LS.conn);
    const cache = readLS(LS.cache);
    if (cache && cache.data) this.loadCache(cache);
    this.firstRun = !cache && !this.conn;
    this.mode = this.conn?.token ? 'github' : 'local';
    this.status = { state: this.mode === 'github' ? (this.dirty ? 'dirty' : 'synced') : 'local', message: '' };
    this.listen();
    if (this.mode === 'github') this.sync();
  }

  private loadCache(c: Record<string, unknown>) {
    const d = isObj(c.data) ? c.data : {};
    this.data = { config: normalizeConfig(d.config), txs: Array.isArray(d.txs) ? (d.txs.filter(isObj) as Tx[]) : [] };
    this.omitted = Array.isArray(c.omit) ? c.omit.map(String) : [];
    this.remote = readRemote(c.remote);
    this.baseRepo = isRepo(c.repo) ? repoOf(c.repo) : this.remote && this.conn ? repoOf(this.conn) : null; // 예전 캐시: 지금 연결의 것
    this.dirty = !!c.dirty;
    this.changes = Array.isArray(c.changes) ? c.changes : [];
    this.lastSync = typeof c.lastSync === 'string' ? c.lastSync : null;
    this.fileWarnings = Array.isArray(c.warnings) ? c.warnings : [];
    this.configProblems = Array.isArray(c.problems) ? c.problems : [];
    this.placed = fromPaths(c.placed);
    this.hints = strMap(c.hints);
    this.reparse = c.v !== 2;
    this.touch();
  }

  /** 탭이 다시 보일 때·포커스·보이는 동안 주기적으로 당겨 오기, 다른 탭의 캐시 변경 받기 */
  private listen() {
    if (this.listening || typeof window === 'undefined' || typeof document === 'undefined') return;
    this.listening = true;
    const wake = () => { if (document.visibilityState === 'visible') this.wake(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('storage', (e) => { if (e.storageArea === localStorage) this.onStorage(e.key, e.newValue); });
    setInterval(() => { if (document.visibilityState === 'visible') this.wake(PULL_EVERY); }, 60_000);
  }

  /** 마지막 동기화 시도가 minAge 보다 오래됐으면 당겨 온다 (원격이 그대로면 요청 1번으로 끝난다) */
  wake(minAge = WAKE_AFTER) {
    if (this.mode !== 'github' || this.syncing || this.needsToken) return;
    if (Date.now() - this.lastTryAt < minAge) return;
    this.sync();
  }

  /**
   * 같은 브라우저의 다른 탭이 캐시·연결을 바꿨다: 덮어쓰지 않도록 그 내용을 받아들인다.
   * 다른 저장소로 연결을 바꿨으면 그 탭이 쓸 캐시를 기다린다 (이 탭의 예전 기준으로 동기화하지 않는다)
   */
  onStorage(key: string | null, value: string | null) {
    if (this.mode === 'demo') return;
    if (key === null) { this.persist(); return; } // 다른 곳에서 저장 공간을 통째로 비웠다: 이 탭의 데이터는 다시 저장한다
    if (key !== LS.conn && key !== LS.cache) return;
    let v: unknown;
    try { v = value ? JSON.parse(value) : null; } catch { return; }
    if (key === LS.conn) {
      const conn = isObj(v) && typeof v.owner === 'string' && typeof v.repo === 'string' ? (v as unknown as Connection) : null;
      const mode = conn?.token ? 'github' : 'local';
      const same = sameRepo(this.baseRepo, conn);
      if (mode === 'local' || !same) {
        this.stopTimers();
        this.gen++;
      }
      this.clearSyncState(!same);
      this.conn = conn;
      this.mode = mode;
      this.status = { state: mode === 'github' ? (this.dirty ? 'dirty' : 'synced') : 'local', message: '' };
      this.emit();
      if (mode === 'github' && same) this.sync(); // 토큰만 바뀜
      return;
    }
    if (isObj(v) && v.data) {
      this.loadCache(v);
      this.rev++; // 진행 중인 동기화는 이것을 '동기화 중에 생긴 변경'으로 다시 얹는다
      // 다른 탭에서 바꾼 감춘 내역도 연다 (그 탭에서 암호를 바꿨으면 잠근다)
      if (this.key && V.vaultId(this.vault) !== this.keyVault) this.lockStale('감춘 내역 암호 설정이 바뀌어 잠갔어요. 다시 여세요');
      else if (this.key) this.unsealAll().then(() => this.emit());
    } else this.clearLocal(); // 다른 탭에서 이 브라우저의 데이터를 지웠다
    this.emit();
  }

  persist() {
    if (this.mode === 'demo') return;
    const st = this.staging;
    if (st && !st.undo) return; // 다시 봉인하는 중: 캐시는 바꾸기 전 그대로
    this.scrubChanges();
    // 바꾼 암호를 올리는 중이면 바꾸기 전의 모습으로 (새 금고가 저장소에 올라간 뒤에는 지금 그대로)
    const cur = st?.undo && this.remoteVaultId() !== st.next ? this.beforeChange(st.undo) : this;
    // 평문 감춘 내역(다른 도구가 쓴 것)은 캐시에 남기지 않는다. 다음 동기화 때 저장소에서 되살린다
    const plainIds = cur.data.txs.filter(isPlainHidden).map((t) => t.id);
    const txs = plainIds.length ? cur.data.txs.filter((t) => !isPlainHidden(t)) : cur.data.txs;
    const remote = this.remote && {
      commit: this.remote.commit, tree: this.remote.tree,
      files: Object.fromEntries(Object.entries(this.remote.files).map(([p, f]) => [p, { sha: f.sha }])),
    };
    const map = (m: Map<string, string>) => (m.size ? Object.fromEntries(m) : undefined);
    const ok = writeLS(LS.cache, {
      v: 2, data: { config: cur.data.config, txs }, omit: [...this.omitted, ...plainIds], repo: this.baseRepo, remote,
      dirty: cur.dirty, changes: cur.changes.slice(-100), lastSync: this.lastSync, warnings: this.fileWarnings, problems: this.configProblems,
      placed: byPath(this.placed), hints: map(this.hints),
    });
    const was = this.storageFull;
    this.storageFull = !ok;
    if (!ok && !was) this.notify('브라우저 저장 공간이 부족해 로컬 캐시를 저장하지 못했습니다', 'error'); // 문제 목록에는 계속 남는다
  }

  /**
   * 감춘 내역이 된 문서를 다룬 예전 변경 설명(보통 내역일 때 만든 평문)을 HIDDEN_LABEL 로 바꾼다.
   * 올리기 전에 감췄거나 다른 기기에서 감춘 내역의 가게·내역·금액이 캐시와 커밋 메시지에 남지 않게 (txs: 올릴 데이터)
   */
  private scrubChanges(txs: readonly Tx[] = this.data.txs) {
    if (!this.changes.some((c) => c.ids?.length && c.label !== HIDDEN_LABEL)) return;
    const hidden = new Set<string>();
    for (const t of txs) if (t.hidden) hidden.add(t.id);
    if (!hidden.size) return;
    this.changes = this.changes.map((c) => (c.label !== HIDDEN_LABEL && c.ids?.some((id) => hidden.has(id)) ? { ...c, label: HIDDEN_LABEL } : c));
  }

  /** 시각이 바뀌었으면 장부(예정·지난 일)를 다시 계산한다 */
  refreshClock() {
    if (nowStr() === this.clock) return;
    this._ledger = null;
    this.dataVersion++;
    this.emit();
  }

  /* ---------- 문제 ---------- */
  /** 설정 화면에 보일 문제: 파일 오류(파일 경로), 동기화·토큰 오류, 설정 보호, 읽기 경고, 암호화 대기 */
  get problems(): Problem[] {
    const out: Problem[] = this.fileErrors.map((e) => ({ level: 'error' as const, file: e.path, message: e.message }));
    if (this.syncProblem) out.push(this.syncProblem);
    if (this.storageFull) out.push({ level: 'error', message: '브라우저 저장 공간이 부족해 이 기기의 변경을 캐시에 저장하지 못했습니다' });
    out.push(...this.configProblems);
    if (this.editProblem) out.push(this.editProblem);
    for (const w of this.fileWarnings) out.push({ level: 'warn', file: w.path, message: w.message });
    const waiting = this.key ? 0 : this.data.txs.filter(isPlainHidden).length + this.omitted.length;
    if (waiting) out.push({ level: 'warn', message: `감춘 내역 ${waiting}건이 암호화를 기다리고 있어요 (암호화 대기). 잠금을 해제하면 암호화해서 저장합니다` });
    return out;
  }

  /* ---------- 조회 ---------- */
  /** 화면용 평문: 감춘 내역은 잠금 해제 중에만 (지금 문서의 평문 부분 + 복호화한 부분), 아니면 null */
  private viewOf(t: Tx): Tx | null {
    if (!t.hidden) return t;
    if (!this.key) return null;
    if (!t.enc) return t;
    const p = this.plain.get(t.id);
    return p && p.enc === t.enc ? V.compose(t, p.secret) : null;
  }
  /** 화면 표시용 거래: 잠긴 감춘 내역은 빠진다 */
  viewTxs(): Tx[] {
    if (this._view) return this._view;
    const out: Tx[] = [];
    for (const t of this.data.txs) {
      const v = this.viewOf(t);
      if (v) out.push(v);
    }
    return (this._view = out);
  }
  /** 장부 계산용: 감춘 내역의 금액도 반영 (해제 상태면 복호화본) */
  ledgerTxs(): Tx[] {
    return this.data.txs.map((t) => (t.hidden && t.enc ? this.viewOf(t) ?? t : t));
  }
  get ledger(): Ledger { return (this._ledger ||= buildLedger(this.config, this.ledgerTxs(), (this.clock = nowStr()))); }
  get hiddenCount() { return this.data.txs.reduce((n, t) => n + (t.hidden ? 1 : 0), 0) + this.omitted.length; }
  /** id 로 거래 하나. 잠긴 감춘 내역은 null */
  getTx(id: string): Tx | null {
    const t = this.data.txs.find((x) => x.id === id);
    return t ? this.viewOf(t) : null;
  }

  /* ---------- 변경 ---------- */
  /** change.ids: 설명이 거래 내용을 담으면 그 거래 id (나중에 감추면 설명을 지운다) */
  mutate(fn: (d: Dataset) => void, change?: { op: string; label: string; ids?: string[] }) {
    const d = { config: this.data.config, txs: this.data.txs };
    fn(d);
    this.data = d;
    this.rev++;
    this.dirty = true;
    if (change) this.changes.push({ ...change, rev: this.rev });
    this.touch();
    this.persist();
    if (this.mode === 'github') {
      this.status = { state: 'dirty', message: '' };
      this.autoSync();
    }
    if (this.key && V.vaultId(this.vault) !== this.keyVault) this.lockStale('감춘 내역 암호 설정이 바뀌어 잠갔어요. 다시 여세요');
    this.emit();
  }

  /** 거래 저장 (추가/수정). tx 는 평문. prevId 는 수정 대상의 원래 id */
  async saveTx(tx: TxDraft, prevId: string | null = null): Promise<Tx> {
    const id = String(tx.id || prevId || newId());
    const plain = canonicalTx({ ...tx, id });
    let doc = plain;
    if (plain.hidden) {
      const key = this.editKey();
      if (!key) throw new NeedVaultError(1);
      const s = await V.sealParts(key, plain, this.config.vault);
      this.checkSealed(key, 1);
      doc = s.doc;
      this.plain.set(id, { enc: doc.enc!, secret: s.secret });
    } else {
      this.plain.delete(id);
    }
    const target = prevId || id;
    const existed = this.data.txs.some((t) => t.id === target);
    this.mutate((d) => {
      const i = d.txs.findIndex((t) => t.id === target);
      d.txs = i >= 0 ? d.txs.map((t, j) => (j === i ? doc : t)) : [doc, ...d.txs];
    }, { op: existed ? '수정' : '추가', label: describeTx(plain), ids: target === id ? [id] : [id, target] });
    return plain;
  }

  /** 삭제. 되돌리기용으로 지운 문서(암호문 그대로)와 복호화본, 있던 파일을 돌려준다 */
  deleteTx(id: string): SavedTx | null {
    const t = this.data.txs.find((x) => x.id === id);
    if (!t) return null;
    const plain = this.plain.get(id) || null;
    const v = this.viewOf(t) ?? t;
    const path = this.placed.get(id);
    this.plain.delete(id);
    this.mutate((d) => {
      d.txs = d.txs.filter((x) => x.id !== id);
    }, { op: '삭제', label: describeTx(v), ids: [id] });
    return { doc: t, plain, ...(path ? { path } : {}), ...sealedVault(t, this.config.vault) };
  }

  /**
   * deleteTx 가 돌려준 값으로 되살린다 (지운 것이 이미 올라갔으면 원래 파일로).
   * 봉인한 감춘 내역은 남길 때와 같은 금고일 때만 (암호를 바꾼 뒤·바꾸지 못해 되돌린 뒤의 예전 암호문은 열 수 없다), 암호를 바꾸는 중에는 되살리지 않는다
   */
  restoreTx(saved: SavedTx | null) {
    if (!saved?.doc) return;
    if (saved.doc.hidden) {
      if (this.changing) throw new Error(CHANGING_PASSWORD);
      if (saved.doc.enc && saved.vault !== undefined && saved.vault !== V.vaultId(this.config.vault)) throw new Error(RESTORE_OTHER_VAULT);
    }
    const id = saved.doc.id;
    if (saved.plain) this.plain.set(id, saved.plain);
    if (saved.path) this.hints.set(id, saved.path);
    const v = saved.plain ? V.compose(saved.doc, saved.plain.secret) : saved.doc;
    this.mutate((d) => {
      d.txs = [saved.doc, ...d.txs.filter((x) => x.id !== id)];
    }, { op: '되돌리기', label: describeTx(v), ids: [id] });
  }

  updateConfig(fn: (c: Config) => void, label = '설정 변경') {
    this.mutate((d) => {
      const c = clone(d.config);
      fn(c);
      d.config = normalizeConfig(c);
    }, { op: '설정', label });
  }

  /**
   * 여러 거래 문서를 한 번에 바꾼다 (분류 이름 변경 등). fn(평문 tx) → 새 tx | null(변경 없음).
   * 감춘 내역은 잠겼거나 암호를 바꾸는 중이면 건너뛴다 (분류 이름은 설정의 catAliases 로 잇는다)
   */
  async rewriteTxs(fn: (t: Tx) => Tx | null | undefined, label: string) {
    const key = this.changing ? null : this.sealKey();
    const updates = new Map<string, Tx>(), secrets = new Map<string, Secret>();
    for (const t of this.data.txs) {
      const plain = this.viewOf(t);
      if (!plain) continue; // 잠긴 감춘 내역은 건너뜀
      const next = fn(plain);
      if (!next) continue;
      const canon = canonicalTx(next);
      if (canon.hidden) {
        if (!key) continue;
        const s = await V.sealParts(key, canon, this.config.vault);
        updates.set(t.id, s.doc);
        secrets.set(t.id, { enc: s.doc.enc!, secret: s.secret });
      } else updates.set(t.id, canon);
    }
    if (key && key !== this.key) return 0; // 그사이 잠김
    if (key && this.changing) { // 그사이 암호를 바꾸기 시작했다: 감춘 내역은 건너뛴다
      for (const id of secrets.keys()) updates.delete(id);
      secrets.clear();
    }
    for (const [id, s] of secrets) this.plain.set(id, s);
    if (updates.size) this.mutate((d) => { d.txs = d.txs.map((t) => updates.get(t.id) || t); }, { op: '수정', label: `${label} (${updates.size}건)` });
    return updates.size;
  }

  /* ---------- 감춘 내역 금고 ---------- */
  get vault(): Vault | null { return this.config.vault || null; }
  get unlocked() { return !!this.key; }
  /** 감춘 내역 암호를 바꾸는 중 (changePassword 가 끝날 때까지). 그동안 감춘 내역을 봉인하는 일은 거절한다 */
  get changingPassword() { return this.changing; }
  /** 이 금고의 키 (잠겼거나 키가 다른 금고의 것이면 null) */
  private keyFor(vault: Vault | null | undefined) { return this.key && this.keyVault === V.vaultId(vault) ? this.key : null; }
  /** 지금 금고로 봉인할 키. 키가 낡았으면(다른 기기에서 암호 변경) 잠그고 null — 낡은 키로는 봉인하지 않는다 */
  private sealKey() {
    const k = this.keyFor(this.vault);
    if (!k && this.key) this.lockForeign();
    return k;
  }
  /**
   * 감춘 내역을 고쳐 봉인할 키 (sealKey). 암호를 바꾸는 중이면 거절한다:
   * 바꾼 암호를 올리지 못해 되돌리면 그사이 새 키로 봉인한 것은 어느 암호로도 열 수 없다
   */
  private editKey() {
    if (this.changing) throw new Error(CHANGING_PASSWORD);
    return this.sealKey();
  }
  /** 봉인한 뒤 확인: 그사이 잠갔거나 암호를 바꾸기 시작했으면 쓰지 않는다 */
  private checkSealed(key: CryptoKey | null, n: number) {
    if (key && this.changing) throw new Error(CHANGING_PASSWORD);
    if (key && key !== this.key) throw new NeedVaultError(n); // 그사이 잠김
  }
  /** 암호를 바꾸는 중 새 금고의 키: 그사이 잠갔어도 올리기 전 병합에서 쓴다 */
  private stagedKey(vault: Vault | null | undefined) {
    return this.staging && this.staging.next === V.vaultId(vault) ? this.staging.key : null;
  }
  private lockStale(message: string) {
    this.lock();
    this.notify(message, 'warn');
  }
  /**
   * 키가 지금 금고의 것이 아니게 됐다: 잠그고 알린다. 다른 저장소로 연결을 바꾼 뒤(switched)면 다른 기기 탓이 아니다:
   * 금고가 없으면 조용히, 다르면 그 저장소의 암호로 열라고
   */
  private lockForeign() {
    if (!this.switched) {
      this.lockStale(this.vault ? '다른 기기에서 감춘 내역 암호가 바뀌어 잠갔어요. 새 암호로 다시 여세요' : '다른 기기에서 감춘 내역 암호를 초기화해 잠갔어요');
    } else if (this.vault) this.lockStale('연결한 저장소의 감춘 내역 암호가 달라 잠갔어요. 그 저장소의 암호로 여세요');
    else this.lock();
  }

  async setupVault(password: string, opts: { iterations?: number; sealAmounts?: boolean } = {}) {
    if (this.vault) throw new Error('이미 암호가 설정되어 있습니다');
    const { vault, key } = await V.createVault(password, opts);
    this.key = key;
    this.keyVault = V.vaultId(vault);
    this.updateConfig((c) => { c.vault = vault; }, '감춘 내역 암호 설정');
    await this.sealPending();
  }

  async unlock(password: string) {
    if (this.hold) {
      const h = this.hold;
      const next = await V.openVault(h.vault, password).catch(() => null);
      if (next) return this.resealHeld(h, next);
      const old = this.vault ? await V.openVault(this.vault, password).catch(() => null) : null;
      if (!old) throw new Error('암호가 올바르지 않습니다');
      this.holdKey = old;
      throw new Error('예전 암호를 확인했어요. 이제 다른 기기에서 바꾼 새 암호를 입력하세요');
    }
    if (!this.vault) throw new Error('감춘 내역 암호가 설정되어 있지 않습니다');
    const vault = this.vault;
    const key = await V.openVault(vault, password);
    if (V.vaultId(vault) !== V.vaultId(this.vault)) throw new Error('감춘 내역 암호가 방금 바뀌었습니다. 다시 입력하세요');
    this.key = key;
    this.keyVault = V.vaultId(vault);
    this.badEnc.clear();
    const failed = await this.unsealAll();
    this.touch();
    this.emit();
    await this.sealPending();
    if (failed) this.notify(`감춘 내역 ${failed}건을 복호화하지 못했습니다 (다른 암호로 저장된 데이터)`, 'error');
  }

  /** hold: 예전 암호로 봉인한 내역을 새 금고의 키로 다시 봉인하고 새 금고를 쓴다 */
  private async resealHeld(h: { vault: Vault; ids: string[] }, key: CryptoKey) {
    const old = this.holdKey;
    const out = new Map<string, { doc: Tx; secret: Record<string, unknown> }>();
    for (const id of h.ids) {
      const t = this.data.txs.find((x) => x.id === id);
      if (!t?.enc) continue;
      const secret = old ? await V.openSecret(old, t.enc).catch(() => null) : null;
      if (!secret) {
        if (await V.openSecret(key, t.enc).then(() => true, () => false)) continue; // 이미 새 암호
        throw new Error('이 기기에서 바꾼 감춘 내역은 예전 암호로 암호화되어 있어요. 먼저 예전 암호를 입력한 다음 새 암호를 입력하세요');
      }
      out.set(id, await V.sealParts(key, V.compose(t, secret), h.vault));
    }
    this.key = key;
    this.keyVault = V.vaultId(h.vault);
    this.hold = null;
    this.holdKey = null;
    this.badEnc.clear();
    this.plain.clear();
    for (const [id, s] of out) this.plain.set(id, { enc: s.doc.enc!, secret: s.secret });
    this.mutate((d) => {
      d.config = normalizeConfig({ ...clone(d.config), vault: h.vault });
      d.txs = d.txs.map((t) => out.get(t.id)?.doc || t);
    }, { op: '암호화', label: `감춘 내역 ${out.size}건 (새 암호)` });
    await this.unsealAll(); // 나머지(예전 암호 그대로인 것)는 동기화가 원격의 새 암호본으로 바꾼다
    this.touch();
    this.emit();
  }

  lock() {
    this.key = null;
    this.keyVault = null;
    if (!this.staging) this.prevKey = null; // 바꾼 암호를 올리는 중이면 끝날 때 버린다 (올리기 전 병합에 쓴다)
    this.plain.clear();
    this.badEnc.clear();
    this.touch();
    this.emit();
  }

  /** 암호화된 감춘 내역을 연다. 새로 열지 못한 수(이 키로 처음 실패한 것만)를 돌려준다 */
  async unsealAll() {
    const key = this.key;
    if (!key) return 0;
    let failed = 0, opened = 0;
    await Promise.all(this.data.txs.map(async (t) => {
      if (!t.hidden || !t.enc || this.plain.get(t.id)?.enc === t.enc || this.badEnc.has(t.enc)) return;
      try {
        const secret = await V.openSecret(key, t.enc);
        if (this.key !== key) return; // 그사이 잠김
        this.plain.set(t.id, { enc: t.enc, secret });
        opened++;
      } catch {
        failed++;
        this.badEnc.add(t.enc);
      }
    }));
    if (opened) this.touch();
    return this.key === key ? failed : 0;
  }

  /**
   * 평문으로 남은 감춘 내역(직접 입력/가져오기/다른 도구)을 암호화한다. 이 금고의 나눔과 다르게 봉인된 문서도 다시 봉인한다:
   * 평문으로 둘 키(환불의 refundOf 등)를 암호문 안에 둔 예전 문서(잠긴 동안에도 장부가 그 키를 읽도록),
   * 평문 부분에 감출 키가 있는 문서(금액까지 암호화를 켜기 전의 설정으로 다른 기기가 봉인한 것)
   */
  async sealPending() {
    if (this.changing) return 0; // 암호를 바꾸는 중: 끝난 뒤 (다음 동기화·잠금 해제 때)
    const key = this.sealKey();
    if (!key) return 0;
    const keep = V.plainKeys(this.config.vault);
    const pending = this.data.txs.flatMap((t): Array<[Tx, Tx]> => { // [지금 문서, 봉인할 평문]
      if (isPlainHidden(t)) return [[t, canonicalTx(t)]];
      const p = t.hidden && t.enc ? this.plain.get(t.id) : undefined;
      const off = p && p.enc === t.enc && (exposes(t, keep) || Object.keys(p.secret).some((k) => keep.includes(k)));
      return off ? [[t, V.compose(t, p.secret)]] : [];
    });
    if (!pending.length) return 0;
    const sealed = new Map<string, { was: Tx; doc: Tx; secret: Secret }>();
    for (const [was, t] of pending) {
      const s = await V.sealParts(key, t, this.config.vault);
      sealed.set(t.id, { was, doc: s.doc, secret: { enc: s.doc.enc!, secret: s.secret } });
    }
    if (key !== this.key || this.changing) return 0;
    // 그사이 바뀐 문서(동기화 등)는 그대로 둔다
    const done = this.data.txs.filter((t) => sealed.get(t.id)?.was === t);
    if (!done.length) return 0;
    for (const t of done) this.plain.set(t.id, sealed.get(t.id)!.secret);
    this.mutate((d) => { d.txs = d.txs.map((t) => (sealed.get(t.id)?.was === t ? sealed.get(t.id)!.doc : t)); }, { op: '암호화', label: `감춘 내역 ${done.length}건` });
    return done.length;
  }

  /** 모든 감춘 내역을 새 금고(nextKey)로 다시 봉인하고 그 금고를 쓴다. 되돌릴 때 쓸 바꾸기 직전 상태를 돌려준다 */
  async resealAll(nextVault: Vault, nextKey: CryptoKey): Promise<ResealUndo> {
    await this.unsealAll();
    const key = this.key;
    const out = new Map<string, { doc: Tx; secret: Record<string, unknown> }>();
    for (const t of this.data.txs) {
      if (!t.hidden) continue;
      const plain = t.enc ? this.viewOf(t) : canonicalTx(t);
      if (!plain) throw new Error('복호화하지 못한 감춘 내역이 있어 중단했습니다');
      out.set(t.id, await V.sealParts(nextKey, plain, nextVault));
    }
    if (!key || key !== this.key) throw new Error('먼저 잠금을 해제하세요'); // 그사이 잠김: 새 키로 열어 두지 않는다
    // 여기서 mutate 까지는 기다리지 않는다 (되돌릴 상태가 바꾼 데이터의 바로 앞)
    const undo = { data: this.data, dirty: this.dirty, changes: this.changes.slice(), key: this.key, keyVault: this.keyVault, plain: new Map(this.plain), badEnc: new Set(this.badEnc) };
    this.key = nextKey;
    this.keyVault = V.vaultId(nextVault);
    this.plain.clear();
    this.badEnc.clear();
    for (const [id, { doc, secret }] of out) this.plain.set(id, { enc: doc.enc!, secret });
    this.mutate((d) => {
      d.config = normalizeConfig({ ...clone(d.config), vault: nextVault });
      d.txs = d.txs.map((t) => out.get(t.id)?.doc || t);
    }, { op: '설정', label: '감춘 내역 다시 암호화' });
    return { ...undo, after: this.data, mark: this.changes.at(-1) ?? null };
  }

  /**
   * resealAll 하기 전의 모습 (되돌리기·바꾸는 중의 캐시). 그사이 데이터가 그대로면 바꾸기 전 그대로(설정·문서·변경),
   * 바뀌었으면(그사이 고친 내역·동기화가 얹은 변경) 다시 봉인한 문서와 금고만 바꾸기 전 것으로
   */
  private beforeChange(u: ResealUndo): { data: Dataset; dirty: boolean; changes: Change[] } {
    if (this.data === u.after) return { data: u.data, dirty: u.dirty, changes: u.changes };
    const old = byId(u.data.txs), sealed = new Set(u.after.txs.flatMap((t) => (t.enc ? [t.enc] : [])));
    const cfg = this.data.config;
    return {
      data: {
        config: V.vaultId(cfg.vault) === V.vaultId(u.after.config.vault) ? normalizeConfig({ ...clone(cfg), vault: u.data.config.vault }) : cfg,
        txs: this.data.txs.map((t) => (t.enc && sealed.has(t.enc) ? old.get(t.id) ?? t : t)),
      },
      dirty: this.dirty,
      changes: this.changes.filter((c) => c !== u.mark),
    };
  }

  /**
   * resealAll 을 되돌린다 (바꾼 금고를 저장소에 올리지 못함): beforeChange 의 모습과 바꾸기 전의 키.
   * 그사이 잠갔거나 다른 키로 열었으면(nextKey 가 아님) 잠근 채로 둔다. 데모로 바뀌었으면 그대로 둔다 (캐시는 바꾸기 전 그대로)
   */
  private async undoReseal(u: ResealUndo, prevKey: Store['prevKey'], nextKey: CryptoKey) {
    if (this.mode === 'demo') return;
    const back = this.beforeChange(u);
    this.data = back.data;
    this.dirty = back.dirty;
    this.changes = back.changes;
    if (this.key === nextKey) {
      this.key = u.key;
      this.keyVault = u.keyVault;
      this.plain = u.plain;
      this.badEnc = u.badEnc;
      this.prevKey = prevKey;
    } else {
      this.key = null;
      this.keyVault = null;
      this.plain.clear();
      this.badEnc.clear();
      this.prevKey = null;
    }
    this.rev++;
    this.touch();
    await this.unsealAll(); // 그사이 받은 것 (예전 키)
    this.emit();
  }

  /** 로컬 모드에서 병합 기준을 기억하는 저장소 (연결을 해제했지만 데이터는 남김). 암호를 바꾸려면 먼저 다시 연결해 동기화한다 */
  get rememberedRepo(): RepoId | null { return this.mode === 'local' && this.remote && this.baseRepo ? this.baseRepo : null; }

  /**
   * 암호 변경: 모든 감춘 내역을 새 암호로 다시 봉인한다. 다른 기기가 예전 암호로 올린 감춘 내역을 받지 못한 채 바꾸면
   * 그 내역은 어느 암호로도 열 수 없게 되므로:
   * - GitHub 모드: 먼저 동기화하고(받지 못하면 바꾸지 않는다), 다시 봉인한 뒤 새 금고를 올려야 끝난다. 올리기 전 병합에서는
   *   그사이 다른 기기가 예전 암호로 올린 것도 새 암호로 다시 봉인한다 (prevKey, 그사이 잠가도). 올리지 못하면 바꾸기 전 그대로
   *   되돌린다 (금고·키·문서·변경. 그사이 잠갔으면 잠근 채로). 올리는 동안 캐시에는 바꾸기 전의 모습에 그사이 고친 것을 얹어 쓴다
   * - 로컬 모드: 전에 연결한 저장소를 기억하고 있으면 바꾸지 않는다 (다시 연결해 합칠 때 같은 일이 생긴다)
   * 끝날 때까지(changingPassword) 감춘 내역을 봉인하는 일은 거절한다 (CHANGING_PASSWORD)
   */
  async changePassword(newPassword: string) {
    if (this.changing) throw new Error(CHANGING_PASSWORD);
    if (!this.sealKey()) throw new Error('먼저 잠금을 해제하세요');
    if (this.rememberedRepo) throw new Error('저장소에 다시 연결해 동기화한 뒤 암호를 바꾸세요');
    this.changing = true;
    this.emit();
    try {
      await this.changePasswordNow(newPassword);
    } finally {
      this.changing = false;
      this.emit();
    }
  }

  private async changePasswordNow(newPassword: string) {
    if (this.mode !== 'github') {
      const { vault, key } = await V.createVault(newPassword, { sealAmounts: !!this.vault?.sealAmounts });
      await this.resealAll(vault, key);
      return;
    }
    const gen = this.gen;
    await this.settle();
    if (gen !== this.gen) throw new Error(INTERRUPTED);
    const { state, message } = this.status;
    if (state === 'error' || state === 'offline' || this.hold) throw new Error('먼저 동기화해야 암호를 바꿀 수 있어요' + (message ? `: ${message}` : ''));
    if (!this.sealKey()) throw new Error('먼저 잠금을 해제하세요'); // 그사이 다른 기기에서 암호가 바뀌어 잠김
    this.stopTimers(); // 다시 봉인하는 동안 다른 동기화가 끼지 않게 (올리기는 아래에서 바로 한다)
    const { vault, key } = await V.createVault(newPassword, { sealAmounts: !!this.vault?.sealAmounts });
    if (!this.sealKey()) throw new Error('먼저 잠금을 해제하세요'); // 그사이 잠김
    const old = this.key!, from = this.keyVault!, prev = this.prevKey;
    const next = V.vaultId(vault)!;
    // 다시 봉인하는 사이에 끝나는 동기화가 예전 키를 버리지 않도록 먼저 둔다 (그 동기화의 금고는 아직 from)
    this.prevKey = { key: old, from, next };
    const st: NonNullable<Store['staging']> = { key, next, undo: null };
    this.staging = st;
    try {
      try {
        st.undo = await this.resealAll(vault, key);
      } catch (e) {
        this.prevKey = prev;
        throw e;
      }
      await this.settle();
      if (gen === this.gen && this.remoteVaultId() === next) return;
      const why = gen !== this.gen ? INTERRUPTED : this.status.message.replace(RETRY_NOTE, '');
      await this.undoReseal(st.undo, prev, key);
      throw new Error(`바꾼 암호를 저장소에 올리지 못해 바꾸지 않았어요${why ? `: ${why}` : ''}`);
    } finally {
      this.staging = null;
      if (!this.key) this.prevKey = null; // 그사이 잠갔다: 예전 키도 버린다
      this.persist();
    }
  }

  /** 동기화하고, 이어서 예약된 동기화까지 기다린다 */
  private async settle() {
    await this.sync();
    while (this.syncing) await this.syncing;
  }

  /** 마지막으로 맞춘 원격(병합 기준)의 금고 id (config.json 을 받지 않았으면 null) */
  private remoteVaultId() {
    const text = this.remote?.files[this.prefix + CONFIG_FILE]?.text;
    if (text == null) return null;
    try {
      const c: unknown = JSON.parse(text);
      return isObj(c) && isObj(c.vault) ? V.vaultId(c.vault as Partial<Vault>) : null;
    } catch {
      return null;
    }
  }

  async setSealAmounts(flag: boolean) {
    const key = this.editKey();
    if (!key || !this.vault) throw new Error('먼저 잠금을 해제하세요');
    const vault = { ...this.vault };
    if (flag) vault.sealAmounts = true; else delete vault.sealAmounts;
    await this.resealAll(vault, key);
  }

  /** 암호 분실 시: 감춘 내역 전부 삭제 + 금고 초기화 */
  resetVault() {
    if (this.changing) throw new Error(CHANGING_PASSWORD);
    const n = this.hiddenCount;
    this.key = null;
    this.keyVault = null;
    this.plain.clear();
    this.badEnc.clear();
    this.hold = null;
    this.holdKey = null;
    this.prevKey = null;
    this.omitted = []; // 캐시에 없던 평문 감춘 내역도 되살리지 않는다 (= 삭제)
    this.mutate((d) => {
      const c = clone(d.config);
      delete c.vault;
      d.config = normalizeConfig(c);
      d.txs = d.txs.filter((t) => !t.hidden);
    }, { op: '삭제', label: `감춘 내역 ${n}건 및 암호 초기화` });
  }

  /* ---------- 가져오기 / 내보내기 ---------- */
  exportBundle() {
    return { app: 'account-book', version: 1, exportedAt: nowStr(), config: this.data.config, txs: this.data.txs };
  }

  /**
   * 백업/변환 파일 가져오기. 같은 id 는 덮어쓴다. 평문 감춘 내역은 암호화 후 저장.
   * 다른 암호(금고)로 봉인된 감춘 내역이 있으면 VaultMismatchError. 다시 부를 때:
   * - password: 백업할 때의 암호로 백업의 금고를 열어 그 내역을 지금 암호로 다시 봉인한다 (지금 금고가 잠금 해제되어 있어야 한다)
   * - skipHidden: 그 감춘 내역만 빼고 가져온다 (돌려주는 skippedHidden = 뺀 수). 금고 정보 없는 목록의 열리지 않는 암호문에도 쓴다
   */
  async importBundle(obj: unknown, { op = '가져오기', password, skipHidden = false }: { op?: string; password?: string; skipHidden?: boolean } = {}): Promise<{ count: number; hidden: number; skippedHidden?: number }> {
    let cfg: Record<string, unknown> | null = null, list: unknown = [];
    if (Array.isArray(obj)) list = obj;
    else if (isObj(obj)) {
      cfg = isObj(obj.config) ? obj.config : null;
      list = obj.txs || obj.transactions || [];
    }
    if (!Array.isArray(list)) throw new Error('거래 목록(txs)을 찾을 수 없습니다');
    const parsed = parseFiles({ 'tx/import.json': JSON.stringify(list) }).txs;
    if (this.changing && parsed.some((t) => t.hidden)) throw new Error(CHANGING_PASSWORD);
    const curVault = this.vault, inVault = isObj(cfg?.vault) ? (cfg.vault as unknown as Vault) : undefined;
    const sealedIn = parsed.filter((t) => t.hidden && t.enc);
    const foreign = '다른 암호로 암호화된 감춘 내역이 들어 있어 가져올 수 없습니다';
    const skip = new Set<string>(); // 빼고 가져올 감춘 내역
    const reseal = new Map<string, Tx>(); // 백업의 암호로 연 평문 → 지금 암호로 다시 봉인
    if (sealedIn.length) {
      if (inVault && curVault && V.vaultId(inVault) !== V.vaultId(curVault)) {
        if (skipHidden) for (const t of sealedIn) skip.add(t.id);
        else if (password == null) throw new VaultMismatchError(sealedIn.length);
        else {
          if (!this.sealKey()) throw new Error('먼저 잠금을 해제하세요');
          const old = await V.openVault(inVault, password).catch(() => null);
          if (!old) throw new Error('백업의 암호가 맞지 않습니다');
          for (const t of sealedIn) {
            const s = await V.openSecret(old, t.enc!).catch(() => null);
            if (!s) throw new Error('백업의 감춘 내역 중 그 암호로도 열리지 않는 것이 있어요. 감춘 내역을 빼고 가져오세요');
            reseal.set(t.id, V.compose(t, s));
          }
        }
      } else if (!inVault && !curVault) {
        if (!skipHidden) throw new Error('암호 정보(vault)가 없는 감춘 내역은 열 수 없어 가져올 수 없습니다');
        for (const t of sealedIn) skip.add(t.id);
      } else if (!inVault) {
        // 금고 정보 없이 온 암호문(백업이 아닌 목록): 지금 암호로 열리는지 직접 확인한다
        const key = this.sealKey();
        if (!key) throw new NeedVaultError(sealedIn.length);
        for (const t of sealedIn) {
          if (await V.openSecret(key, t.enc!).then(() => true, () => false)) continue;
          if (!skipHidden) throw new Error(foreign);
          skip.add(t.id);
        }
      }
    }
    const plainHidden = parsed.filter(isPlainHidden);
    const toSeal = plainHidden.length + reseal.size;
    const key = toSeal ? this.sealKey() : null;
    if (toSeal && !key) throw reseal.size ? new Error('먼저 잠금을 해제하세요') : new NeedVaultError(plainHidden.length);
    const docs: Tx[] = [], secrets = new Map<string, Secret>();
    for (const t of parsed) {
      if (skip.has(t.id)) continue;
      const plain = reseal.get(t.id) ?? (isPlainHidden(t) ? t : null);
      if (plain) {
        const s = await V.sealParts(key!, canonicalTx(plain), this.vault ?? undefined);
        secrets.set(t.id, { enc: s.doc.enc!, secret: s.secret });
        docs.push(s.doc);
      } else docs.push(canonicalTx(t));
    }
    this.checkSealed(key, toSeal);
    for (const [id, s] of secrets) this.plain.set(id, s);
    const byNew = byId(docs);
    this.mutate((d) => {
      if (cfg) d.config = unionConfig(d.config, cfg).config;
      d.txs = [...d.txs.filter((t) => !byNew.has(t.id)), ...docs];
    }, { op, label: `${docs.length}건` });
    const failed = await this.unsealAll();
    if (failed) this.notify(`가져온 감춘 내역 ${failed}건을 복호화하지 못했습니다`, 'error');
    this.emit();
    const res = { count: docs.length, hidden: plainHidden.length + sealedIn.length - skip.size };
    return skip.size ? { ...res, skippedHidden: skip.size } : res;
  }

  /** config.json 직접 편집. 암호화된 감춘 내역이 있으면 vault 는 지우거나 바꾸지 않는다 (못 여는 내역이 생기므로) */
  replaceConfig(cfg: unknown) {
    const next = normalizeConfig(cfg);
    const cur = this.vault;
    const sealed = this.data.txs.filter((t) => t.hidden && t.enc).length;
    this.editProblem = null;
    if (cur && sealed && !same(next.vault ?? null, cur)) {
      next.vault = cur;
      const message = `감춘 내역 ${sealed}건이 지금 암호로 암호화되어 있어 vault 는 바꾸지 않았습니다. 암호는 설정 › 감춘 내역에서 바꾸세요`;
      this.editProblem = { level: 'warn', file: this.prefix + CONFIG_FILE, message };
      this.notify(message, 'warn');
    }
    this.mutate((d) => { d.config = next; }, { op: '설정', label: 'config.json 직접 편집' });
  }

  /* ---------- 데모 ---------- */
  /** 데모 데이터로 바꾼다. 진행 중이던 동기화는 멈추고(세대 번호) 아무것도 저장하지 않는다 */
  enterDemo(dataset: Dataset, key: CryptoKey | null = null) {
    this.stopTimers();
    this.gen++;
    this.mode = 'demo';
    this.data = { config: normalizeConfig(dataset.config), txs: dataset.txs };
    this.key = key;
    this.keyVault = key ? V.vaultId(dataset.config.vault) : null;
    this.plain.clear();
    this.badEnc.clear();
    this.hold = null;
    this.holdKey = null;
    this.prevKey = null;
    this.omitted = [];
    this.fileErrors = [];
    this.fileWarnings = [];
    this.configProblems = [];
    this.syncProblem = null;
    this.needsToken = false;
    this.touch();
    this.status = { state: 'demo', message: '' };
    if (key) this.unsealAll().then(() => this.emit());
    this.emit();
  }

  /* ---------- GitHub 동기화 ---------- */
  gh() { return new GitHub(this.conn!); }

  /** 같은 저장소(소유자·이름·브랜치·폴더)의 병합 기준을 기억하고 있는지: 그러면 다시 연결해도 3-way 로 합친다 */
  knowsRepo(conn: Connection | RepoId) { return !!this.remote && sameRepo(this.baseRepo, conn); }

  /** 원격 파일 목록과 내용. 커밋이 그대로면 기억해 둔 것을 쓰고, sha 가 같은 파일은 다시 받지 않는다 */
  async fetchRemote(gh: GitHub, head: Head | null): Promise<Remote> {
    if (!head) return { commit: null, tree: null, files: {} };
    const prev = this.remote;
    if (prev && prev.commit === head.commit) return this.loadTexts(gh, prev);
    const shas = await gh.listFiles(head.tree);
    const files: Record<string, RemoteFile> = {};
    for (const [path, sha] of Object.entries(shas)) {
      const p = prev?.files[path];
      files[path] = p && p.sha === sha ? p : { sha, text: null };
    }
    return this.loadTexts(gh, { commit: head.commit, tree: head.tree, files }, prev);
  }

  /** 내용이 없는 파일을 sha 로 받는다 (같은 sha 는 known 에서). lenient: 받을 수 없는 파일은 빼고 (병합 기준용) */
  private async loadTexts(gh: GitHub, r: Remote, known?: Remote | null, lenient = false): Promise<Remote> {
    const need = Object.entries(r.files).filter(([, f]) => f.text == null);
    if (!need.length) return r;
    const bySha = new Map<string, string>();
    for (const src of [r, known]) for (const f of Object.values(src?.files || {})) if (f.text != null) bySha.set(f.sha, f.text);
    const files = { ...r.files };
    await Promise.all(need.map(async ([p, f]) => {
      try {
        files[p] = { sha: f.sha, text: bySha.get(f.sha) ?? (await gh.blob(f.sha)) };
      } catch (e) {
        if (lenient && e instanceof GitHubError && e.status === 404) delete files[p];
        else throw e;
      }
    }));
    return { ...r, files };
  }

  /** 연결 전 확인: 저장소 접근, 공개 여부, 데이터 존재 여부 */
  async probe(conn: Connection) {
    const gh = new GitHub(conn);
    const info = await gh.repoInfo();
    const head = await gh.head();
    const files = head ? await gh.listFiles(head.tree) : {};
    return { private: !!info.private, fullName: info.full_name || `${conn.owner}/${conn.repo}`, empty: !head, hasData: Object.keys(files).length > 0, canPush: info.permissions ? !!info.permissions.push : true };
  }

  /**
   * strategy: 'remote' = 원격 데이터 사용(이 기기 데이터 버림) / 'merge' = 이 기기 데이터를 원격에 합침.
   * 같은 저장소에 다시 연결하면 기억해 둔 병합 기준으로 합친다 (원격의 수정·삭제가 되돌아가지 않는다)
   */
  async connect(conn: Connection, strategy: 'merge' | 'remote' = 'merge') {
    this.stopTimers();
    const gen = ++this.gen;
    this.syncQueued = false;
    if (this.syncing) await this.syncing; // 이전 동기화는 세대가 바뀌어 곧 멈춘다
    if (gen !== this.gen) throw new Error(INTERRUPTED); // 그사이 데모·다른 연결
    const next: Connection = { ...repoOf(conn), token: conn.token.trim() };
    const known = this.knowsRepo(next);
    this.conn = next;
    writeLS(LS.conn, next);
    this.mode = 'github';
    this.clearSyncState(!known || strategy === 'remote');
    // 저장소 데이터만·다른 저장소: 예전 데이터의 암호 변경·hold 에 쓰던 키는 버린다. 지금 키는 금고가 같으면 그대로 쓴다 (동기화가 판단)
    this.switched = strategy === 'remote' || !known;
    if (this.switched) {
      this.prevKey = null;
      this.holdKey = null;
    }
    if (strategy === 'remote') {
      this.data = { config: defaultConfig(), txs: [] };
      this.dirty = false;
      this.changes = [];
      this.plain.clear();
      this.omitted = [];
      this.remote = null;
      this.touch();
    } else if (!known) {
      this.remote = null; // 다른 저장소: 기준 없이 합친다
      this.omitted = [];
      this.dirty = true;
      this.changes.push({ op: '연결', label: '이 기기의 데이터 올리기', rev: this.rev });
    }
    if (!this.remote) this.forgetPlacement();
    this.baseRepo = repoOf(next);
    this.persist();
    await this.sync();
    if (this.status.state === 'error') throw new Error(this.status.message);
  }

  /** 같은 저장소의 토큰만 바꾼다 (새 토큰으로 먼저 확인). 데이터와 병합 기준은 그대로 */
  async setToken(token: string) {
    if (!this.conn) throw new Error('연결된 저장소가 없습니다');
    const t = token.trim();
    if (!t) throw new Error('토큰을 입력하세요');
    const conn = { ...this.conn, token: t };
    const gen0 = this.gen;
    const info = await new GitHub(conn).repoInfo();
    if (info.permissions && !info.permissions.push) throw new Error('이 토큰으로는 저장소에 저장할 수 없습니다. 토큰의 Contents 권한(Read and write)을 확인하세요');
    if (gen0 !== this.gen) throw new Error(INTERRUPTED); // 그사이 데모·연결 해제·다른 연결
    this.stopTimers();
    const gen = ++this.gen;
    if (this.syncing) await this.syncing;
    if (gen !== this.gen) throw new Error(INTERRUPTED);
    this.conn = conn;
    writeLS(LS.conn, conn);
    this.mode = 'github';
    this.needsToken = false;
    this.syncProblem = null;
    await this.sync();
  }

  /**
   * 연결 해제: 토큰을 지운다. 데이터와 병합 기준은 이 브라우저에 남는다 (같은 저장소에 다시 연결할 때 씀).
   * wipe: 이 브라우저의 가계부 데이터(캐시·연결·화면 설정)도 지운다 (공용 PC)
   */
  disconnect(opts: { wipe?: boolean } = {}) {
    this.stopTimers();
    this.gen++;
    this.conn = null;
    writeLS(LS.conn, null);
    this.mode = 'local';
    this.clearSyncState();
    if (opts.wipe) {
      this.clearLocal();
      writeLS(LS.cache, null);
      writeLS(LS.ui, null);
    } else this.persist();
    this.setStatus('local');
  }

  /** 동기화 오류·토큰 문제·hold 를 지운다. repo: 저장소에서 읽은 파일 오류·경고도 (다른 저장소·연결 해제) */
  private clearSyncState(repo = true) {
    if (repo) {
      this.fileErrors = [];
      this.fileWarnings = [];
      this.configProblems = [];
    }
    this.syncProblem = null;
    this.needsToken = false;
    this.hold = null;
    this.holdKey = null;
  }

  /** 메모리의 데이터를 비운다 (지우기) */
  private clearLocal() {
    this.data = { config: defaultConfig(), txs: [] };
    this.remote = null;
    this.forgetPlacement();
    this.prevKey = null;
    this.baseRepo = null;
    this.dirty = false;
    this.changes = [];
    this.omitted = [];
    this.lastSync = null;
    this.lastPull = null;
    this.editProblem = null;
    this.storageFull = false;
    this.clearSyncState();
    this.key = null;
    this.keyVault = null;
    this.plain.clear();
    this.badEnc.clear();
    this.touch();
  }

  /**
   * 다른 기기에서 감춘(봉인한) 문서를 이 기기에서는 받기 전의 평문으로 고쳤다 (merge3 의 hiddenKept: 병합은 감춘 쪽을 남긴다).
   * 이 금고의 키로 열리면 고친 내용을 필드별로 얹어 다시 봉인한다. 키가 없거나 열리지 않으면 감춘 쪽 그대로 두고 lost 로 센다
   */
  private async reapplyHidden(ids: readonly string[], next: Dataset, base: readonly Tx[], local: readonly Tx[], key: CryptoKey | null) {
    const N = byId(next.txs), B = byId(base), L = byId(local), out = new Map<string, Tx>();
    let lost = 0, conflicts = 0;
    for (const id of ids) {
      const r = N.get(id), l = L.get(id);
      const secret = key && r?.enc ? await V.openSecret(key, r.enc).catch(() => null) : null;
      if (!r || !l || !secret) { lost++; continue; }
      const b = B.get(id);
      const m = merge3({ txs: b ? [b] : [] }, { config: undefined, txs: [l] }, { config: undefined, txs: [V.compose(r, secret)] });
      const t = m.txs.find((x) => x.id === id);
      if (!t) { lost++; continue; }
      conflicts += m.conflicts;
      // 감춤은 되돌리지 않는다 (이 기기에서 감춤을 푼 것도 다른 기기의 감춤이 이긴다)
      const s = await V.sealParts(key!, canonicalTx({ ...t, hidden: true }), next.config.vault);
      out.set(id, s.doc);
      if (key === this.key) this.plain.set(id, { enc: s.doc.enc!, secret: s.secret }); // 잠겼으면 복호화한 부분을 두지 않는다
    }
    return { next: out.size ? { config: next.config, txs: next.txs.map((t) => out.get(t.id) ?? t) } : next, lost, conflicts };
  }

  /**
   * 올리기 전에 지금 금고(key)로 봉인한다: 평문 감춘 내역(다른 도구가 쓴 것 등), 평문 부분에 이 금고가 감추는 키가 있는 문서
   * (금액까지 암호화를 켜기 전의 설정으로 다른 기기가 봉인한 것), 바꾸기 전의 암호로 봉인된 문서(이 기기에서 암호를 바꾼 뒤
   * 다른 기기가 예전 암호로 올린 것: prevKey 로 열린다). 그 밖의 봉인 문서는 열어 보지 않는다
   */
  private async sealForSync(next: Dataset, key: CryptoKey) {
    const vault = next.config.vault, keep = V.plainKeys(vault);
    const prev = this.prevKey && this.prevKey.next === V.vaultId(vault) ? this.prevKey.key : null;
    const out = new Map<string, Tx>();
    for (const t of next.txs) {
      if (!t.hidden) continue;
      let plain: Tx | null = null;
      if (!t.enc) plain = canonicalTx(t);
      else if (prev || exposes(t, keep)) {
        const p = this.plain.get(t.id);
        const mine = p?.enc === t.enc ? p.secret : await V.openSecret(key, t.enc).catch(() => null);
        const secret = mine ?? (prev ? await V.openSecret(prev, t.enc).catch(() => null) : null);
        if (secret && (!mine || exposes(t, keep))) plain = V.compose(t, secret);
      }
      if (!plain) continue;
      const s = await V.sealParts(key, plain, vault);
      out.set(t.id, s.doc);
      if (key === this.key) this.plain.set(t.id, { enc: s.doc.enc!, secret: s.secret }); // 잠겼으면 복호화한 부분을 두지 않는다
    }
    return { next: out.size ? { config: next.config, txs: next.txs.map((t) => out.get(t.id) ?? t) } : next, n: out.size };
  }

  /** 원격 파일 위치를 잊는다 (병합 기준을 버릴 때: 다른 저장소의 경로는 쓸모없다) */
  private forgetPlacement() {
    this.placed = new Map();
    this.hints = new Map();
  }

  /**
   * 동기화한 원격의 위치를 기억한다: tx/연도.json 이 아닌 파일에 있는 문서만 (나머지는 지운 뒤 되살려도 그 연도 파일로 간다).
   * 되살린 문서의 hints 는 원격에 자리를 잡았거나 그사이 다시 지웠으면 버린다
   */
  private notePlacement(placement: ReadonlyMap<string, string>, txs: readonly Tx[]) {
    const placed = new Map<string, string>();
    for (const t of txs) {
      const p = placement.get(t.id);
      if (p && p !== yearFile(t, this.prefix)) placed.set(t.id, p);
    }
    this.placed = placed;
    if (!this.hints.size) return;
    const have = new Set(this.data.txs.map((t) => t.id));
    for (const id of [...this.hints.keys()]) if (placement.has(id) || !have.has(id)) this.hints.delete(id);
  }

  private stopTimers() {
    this.autoSync.cancel();
    if (this.retryTimer != null) this.clearTimer(this.retryTimer);
    this.retryTimer = null;
    this.retryN = 0;
  }

  /** 바뀐 것이 남아 있으면 점점 길게 기다렸다가 다시 시도한다 (사용량 한도면 GitHub 가 알려 준 시간) */
  private scheduleRetry(after?: number) {
    if (!this.dirty || this.mode !== 'github') return false;
    const ms = after != null ? Math.min(after + 1000, 3_600_000) : BACKOFF[Math.min(this.retryN, BACKOFF.length - 1)];
    this.retryN++;
    if (this.retryTimer != null) this.clearTimer(this.retryTimer);
    this.retryTimer = this.setTimer(() => { this.retryTimer = null; this.sync(); }, ms);
    return true;
  }

  sync(): Promise<void> {
    if (this.mode !== 'github') return Promise.resolve();
    if (this.syncing) {
      this.syncQueued = true;
      return this.syncing;
    }
    this.autoSync.cancel();
    if (this.retryTimer != null) this.clearTimer(this.retryTimer);
    this.retryTimer = null;
    this.syncing = this._sync().finally(() => {
      this.syncing = null;
      if (this.syncQueued) {
        this.syncQueued = false;
        this.sync();
      }
    });
    return this.syncing;
  }

  commitMessage(rev0: number, extra: Change[] = []) {
    const ch = [...this.changes.filter((c) => c.rev <= rev0), ...extra];
    const counts: Record<string, number> = {};
    for (const c of ch) counts[c.op] = (counts[c.op] || 0) + 1;
    const title = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ') || '데이터 정리';
    const body = ch.slice(-30).map((c) => `- ${c.op}: ${c.label}`).join('\n');
    return `가계부: ${title}${body ? '\n\n' + body : ''}`;
  }

  /**
   * 원격 설정에서 빠진 부분은 '안 바뀜'으로 본다 (다른 도구가 config.json 을 지웠거나 일부만 쓴 경우).
   * 통째로 없으면 기준본(없으면 이 기기)의 설정, 분류·계좌·카드가 빠지면 그 항목의 이전 값. (vault 는 병합 뒤에 본다)
   */
  private remoteConfig(R: Parsed, B: Parsed | null, local: Config) {
    const file = this.prefix + CONFIG_FILE, problems: Problem[] = [];
    const prior = (k: string) => (B?.rawConfig && k in B.rawConfig ? B.rawConfig[k] : local[k]);
    const has = R.hasConfig && !!R.rawConfig;
    // config.json 이 통째로 없으면 기준본(없으면 이 기기)의 설정 그대로
    const raw: Record<string, unknown> = { ...(has ? R.rawConfig : B?.rawConfig ?? local) }, missing: string[] = [];
    if (!has) problems.push({ level: 'warn', file, message: 'config.json 이 저장소에 없어 이 기기의 설정(분류·계좌·카드·감춘 내역)을 그대로 씁니다. 다음에 저장할 때 다시 만듭니다' });
    for (const k of SECTIONS) {
      if (Array.isArray(raw[k])) continue;
      const v = prior(k);
      if (Array.isArray(v)) { raw[k] = v; missing.push(k); }
    }
    if (has && missing.length) problems.push({ level: 'warn', file, message: `config.json 에 ${missing.join(', ')} 항목이 없어 이전 값을 그대로 씁니다` });
    return { config: normalizeConfig(raw), problems };
  }

  /**
   * 다른 기기에서 암호를 바꿨는데(원격 금고 ≠ 기준 금고 = 이 기기 금고), 이 기기가 예전 암호로 봉인한 새·수정 내역이 있으면
   * 올리지 않고 멈춘다 (올리면 새 암호로 열 수 없다). 새 암호로 잠금을 해제하면 다시 봉인해서 올린다
   */
  private checkHold(B: Parsed, local: Dataset, remoteVault: Vault | undefined) {
    const bv = V.vaultId(B.config.vault), rv = V.vaultId(remoteVault), lv = V.vaultId(local.config.vault);
    if (!bv || !rv || rv === bv || lv !== bv) return;
    const base = byId(B.txs);
    const ids = local.txs.filter((t) => t.hidden && t.enc && base.get(t.id)?.enc !== t.enc).map((t) => t.id);
    if (!ids.length) return;
    this.hold = { vault: remoteVault!, ids };
    if (this.key && this.keyVault === lv) this.holdKey = this.key;
    if (this.key) this.lock();
    throw new Error(`다른 기기에서 감춘 내역 암호가 바뀌었어요. 이 기기에서 바꾼 감춘 내역 ${ids.length}건을 새 암호로 다시 암호화해야 저장할 수 있어요. 감춘 내역 잠금을 새 암호로 해제하세요`);
  }

  /** 이 기기에 없던 평문 감춘 내역(캐시에 안 남긴 것)을 기준본(없으면 원격)에서 되살린다. 이 기기에서 바꿀 수 없는 것이라 그대로 넣는다 */
  private restoreOmitted(base: readonly Tx[] | null, remote: readonly Tx[]) {
    if (!this.omitted.length) return;
    const have = new Set(this.data.txs.map((t) => t.id)), B = base && byId(base), R = byId(remote);
    const back = this.omitted.map((id) => B?.get(id) ?? R.get(id)).filter((t): t is Tx => !!t && !have.has(t.id));
    this.omitted = [];
    if (!back.length) return;
    this.data = { config: this.data.config, txs: [...this.data.txs, ...back] };
    this.touch();
  }

  /**
   * next 를 데이터로 삼되 내용이 같은 문서는 지금 객체를 그대로 쓴다 (화면이 다시 계산하지 않게). 바뀐 것이 있으면 true.
   * suspect(id) 가 false 인 문서는 같은 것으로 본다 (기준과 내용이 같은 파일에 있던 것: 비교 비용을 아낀다)
   */
  private adopt(next: Dataset, suspect: (id: string) => boolean) {
    const cur = this.data, old = byId(cur.txs);
    let changed = cur.txs.length !== next.txs.length;
    const txs = next.txs.map((t) => {
      const c = old.get(t.id);
      if (c && (c === t || !suspect(t.id) || same(c, t))) return c;
      changed = true;
      return t;
    });
    const cfgSame = cur.config === next.config || same(cur.config, next.config);
    if (!changed && cfgSame) return false;
    this.data = { config: cfgSame ? cur.config : next.config, txs: changed ? txs : cur.txs };
    return true;
  }

  private finish() {
    this.lastSync = nowStr();
    this.syncProblem = null;
    this.needsToken = false;
    this.retryN = 0;
    this.hold = null;
    this.holdKey = null;
    this.status = { state: this.dirty ? 'dirty' : 'synced', message: '' };
    this.emit();
  }

  async _sync() {
    const gen = this.gen;
    const live = () => gen === this.gen && this.mode === 'github';
    this.lastTryAt = Date.now();
    this.status = { state: 'syncing', message: '' };
    this.emit();
    try {
      const gh = this.gh();
      if (this.remote && !sameRepo(this.baseRepo, this.conn)) {
        // 다른 저장소의 기준으로는 합치지 않는다 (다른 탭에서 연결을 바꾼 경우 등): 기준 없이 합친다
        this.remote = null;
        this.forgetPlacement();
        this.omitted = [];
        this.dirty = true;
      }
      for (let attempt = 0; ; attempt++) {
        if (attempt > 1) await this.delay(400 * 2 ** (attempt - 2) * (1 + Math.random())); // 충돌이 거듭되면 조금씩 기다린다
        if (!live()) return;
        const head = await gh.head(this.remote);
        if (!live()) return;
        // 원격도 이 기기도 그대로: 트리·파일을 받지 않고 끝
        if (head && this.remote?.commit === head.commit && !this.dirty && !this.omitted.length && !this.reparse) {
          this.finish();
          return;
        }
        const remote = await this.fetchRemote(gh, head);
        if (!live()) return;
        const R = parseFiles(texts(remote.files), this.prefix);
        this.fileErrors = R.errors;
        this.fileWarnings = R.warnings;
        if (R.errors.length) {
          throw new FileFormatError(`데이터 파일 형식 오류 (${R.errors.map((e) => e.path).join(', ')}). GitHub에서 JSON을 고친 뒤 다시 동기화하세요. 이 기기의 변경은 보관 중입니다.`);
        }
        const prev = this.remote;
        const sameBase = !!prev && prev.commit === remote.commit;
        const base = prev && this.dirty && !sameBase ? await this.loadTexts(gh, prev, remote, true) : null;
        if (!live()) return;
        const B = base ? parseFiles(texts(base.files), this.prefix) : null;
        this.restoreOmitted(B?.txs ?? null, R.txs);
        const rev0 = this.rev, local0 = this.data, wasDirty = this.dirty;
        const remoteEmpty = Object.keys(remote.files).length === 0;
        const rc = this.remoteConfig(R, B, local0.config);
        let next: Dataset, conflicts = 0, kept: string[] = [];
        if (remoteEmpty) next = local0;
        else if (!wasDirty) next = { config: rc.config, txs: R.txs };
        else if (sameBase) next = local0;
        else {
          // 서로 따로 만든 금고(암호)를 합치면 한쪽 감춘 내역을 영영 못 연다 → 멈춘다.
          // (한쪽에서 암호를 바꾼 경우는 base 가 다른 쪽과 같으므로 통과)
          const sl = local0.config.vault?.salt, sr = rc.config.vault?.salt, sb = B?.config.vault?.salt;
          if (sl && sr && sl !== sr && sb !== sl && sb !== sr) {
            throw new Error('이 기기와 저장소에 서로 다른 감춘 내역 암호가 있어 합칠 수 없습니다. 설정에서 연결을 해제한 뒤 "저장소 데이터만"으로 다시 연결하거나, 한쪽 감춘 내역을 정리하세요. 이 기기의 데이터는 그대로 보관 중입니다.');
          }
          if (B) this.checkHold(B, local0, rc.config.vault);
          const m = merge3(B ? { config: B.config, txs: B.txs } : { config: undefined, txs: [] }, local0, { config: rc.config, txs: R.txs });
          next = { config: normalizeConfig(m.config), txs: m.txs };
          conflicts = m.conflicts;
          kept = m.hiddenKept;
        }
        // 암호화된 감춘 내역이 남는데 금고가 빠지면 되살린다 (그 내역을 못 열게 되므로)
        const sealedLeft = next.txs.filter((t) => t.enc).length;
        if (!next.config.vault && sealedLeft) {
          const v = rc.config.vault ?? local0.config.vault ?? B?.config.vault;
          if (v) {
            next = { config: { ...next.config, vault: v }, txs: next.txs };
            if (R.hasConfig) rc.problems.push({ level: 'warn', file: this.prefix + CONFIG_FILE, message: `config.json 에서 감춘 내역 암호(vault)가 빠졌지만 암호화된 감춘 내역 ${sealedLeft}건이 있어 그대로 둡니다` });
          }
        }
        // 이 금고의 키가 있을 때만 (낡은 키로는 봉인하지 않는다). 바꾼 암호를 올리는 중이면 그사이 잠갔어도 새 금고의 키로
        const key = this.keyFor(next.config.vault) ?? this.stagedKey(next.config.vault);
        let sealedNow = 0, lost = 0;
        // 다른 기기에서 감춘 내역을 이 기기에서 (받기 전의) 평문으로 고쳤다: 고친 내용을 감춘 문서에 얹어 다시 봉인 (못 하면 감춘 쪽 그대로)
        if (kept.length) {
          const r = await this.reapplyHidden(kept, next, B?.txs ?? [], local0.txs, key);
          next = r.next;
          lost = r.lost;
          conflicts += r.conflicts;
        }
        // 다른 도구가 쓴 평문 감춘 내역, 금액까지 암호화를 켜기 전의 설정·바꾸기 전의 암호로 봉인된 내역: 지금 금고로 봉인해서 올린다
        if (key) {
          const s = await this.sealForSync(next, key);
          next = s.next;
          sealedNow = s.n;
        }
        // 평문 감춘 내역은 저장소에 있던 그대로일 때만 쓴다 (새로 평문을 내보내지 않는다)
        const rmap = byId(R.txs);
        if (next.txs.some((t) => isPlainHidden(t) && !same(rmap.get(t.id), t))) {
          throw new Error('암호화되지 않은 감춘 내역이 있어 저장을 멈췄습니다. 잠금을 해제하면 자동으로 암호화됩니다.');
        }
        let newRemote = remote, placement = R.placement, configWritten = false;
        if (wasDirty || remoteEmpty || sealedNow) {
          const files = buildFiles(next, texts(remote.files), this.prefix, this.hints);
          const changed: Record<string, string> = {};
          for (const [p, t] of Object.entries(files)) if (remote.files[p]?.text !== t) changed[p] = t;
          if (Object.keys(changed).length) {
            if (!live()) return;
            const extra = sealedNow ? [{ op: '암호화', label: `감춘 내역 ${sealedNow}건`, rev: rev0 }] : [];
            this.scrubChanges(next.txs); // 올릴 데이터에서 감춘 내역인 문서의 예전 설명은 커밋 메시지에 쓰지 않는다
            let res: Head | null;
            try {
              res = await gh.commitFiles(changed, this.commitMessage(rev0, extra), head);
            } catch (e) {
              if (!(e instanceof GitHubError && e.conflict)) throw e;
              if (attempt + 1 < MAX_TRY) continue; // 그사이 다른 곳에서 저장함 → 다시 받아 병합
              const again = new GitHubError(e.status, '저장 충돌이 반복되었습니다');
              again.conflict = true;
              throw again;
            }
            if (!live()) return; // 저장은 됐지만 그사이 데모·연결이 바뀜: 결과는 받지 않는다 (다음 동기화가 다시 맞춘다)
            const nf = { ...remote.files };
            for (const [p, t] of Object.entries(changed)) nf[p] = { sha: await gitBlobSha(t), text: t };
            configWritten = this.prefix + CONFIG_FILE in changed;
            newRemote = { commit: res?.commit ?? null, tree: res?.tree ?? null, files: nf };
            const P = parseFiles(texts(newRemote.files), this.prefix);
            next = { config: P.config, txs: P.txs };
            placement = P.placement;
          }
        }
        if (!live()) return;
        // 받은 것 알림: 다른 기기가 쓴 것만 센다 (이 기기의 메아리는 빼고)
        const moved = (from: Remote | null, to: Remote, p: string | undefined) => !from || !p || from.files[p]?.sha !== to.files[p]?.sha;
        const pulled = prev && !sameBase && !this.reparse
          ? remoteNews(wasDirty ? (B?.txs ?? []) : local0.txs, R.txs, local0.txs, (id) => moved(prev, remote, R.placement.get(id)))
          : null;
        this.remote = newRemote;
        this.baseRepo = repoOf(this.conn!);
        this.reparse = false;
        this.configProblems = configWritten ? [] : rc.problems; // config.json 을 다시 썼으면 해결됨
        this.notePlacement(placement, next.txs);
        // 새 금고로 올리면서 예전 암호의 내역을 다시 봉인했다(key), 또는 금고가 그사이 다른 것으로 바뀌었다: 예전 키는 버린다.
        // 아직 예전 금고면(암호를 바꾸는 중에 끝난 동기화) 그대로 둔다
        const vid = V.vaultId(next.config.vault);
        if (this.prevKey && vid !== this.prevKey.from && (key || vid !== this.prevKey.next)) this.prevKey = null;
        if (this.rev !== rev0) {
          // 동기화 중에 생긴 변경은 결과 위에 다시 얹는다
          const m = merge3(local0, this.data, next);
          this.data = { config: normalizeConfig(m.config), txs: m.txs };
          this.changes = this.changes.filter((c) => c.rev > rev0);
          this.dirty = true;
          lost += m.hiddenKept.length;
          this.touch();
        } else {
          if (this.adopt(next, (id) => moved(prev, newRemote, placement.get(id)))) this.touch();
          this.changes = [];
          this.dirty = false;
        }
        if (pulled && (pulled.added || pulled.changed)) {
          this.lastPull = { at: nowStr(), ...pulled };
          if (pulled.added) {
            this.notify(`새 내역 ${pulled.added}건을 받았어요`, 'info', { label: '보기', hash: '#/tx' });
          }
        }
        if (conflicts) this.notify(`다른 기기에서도 같은 내역을 고쳐 ${conflicts}곳은 이 기기의 내용으로 저장했습니다`, 'warn');
        if (lost) this.notify(`다른 기기에서 감춘 내역 ${lost}건은 이 기기에서 고친 내용을 저장하지 못했어요. 잠금을 해제한 뒤 다시 고쳐 주세요`, 'warn');
        if (this.key && V.vaultId(this.vault) !== this.keyVault) this.lockForeign();
        this.switched = false;
        this.persist();
        const failed = await this.unsealAll();
        if (failed) this.notify(`감춘 내역 ${failed}건을 복호화하지 못했습니다 (다른 암호로 저장된 데이터)`, 'error');
        if (!live()) return;
        if (this.key) await this.sealPending(); // 받은 내역 중 이 금고의 나눔과 다르게 봉인된 것 (평문으로 둘 키가 암호문 안에 있는 등)
        if (!live()) return;
        this.finish();
        if (this.dirty) this.autoSync();
        return;
      }
    } catch (e) {
      if (gen !== this.gen) return;
      console.error(e);
      const ge = e instanceof GitHubError ? e : null;
      this.needsToken = !!ge?.auth;
      let message = ge?.auth ? (ge.status === 401 ? TOKEN_EXPIRED : TOKEN_DENIED) : (e as Error).message;
      if (ge && (ge.transient || ge.conflict) && this.scheduleRetry(ge.retryAfter)) message += RETRY_NOTE;
      this.syncProblem = e instanceof FileFormatError ? null : { level: 'error', message };
      this.status = { state: ge?.status === 0 ? 'offline' : 'error', message };
      this.emit();
    }
  }
}

export const store = new Store();
