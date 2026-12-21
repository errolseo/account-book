// 앱 상태: 데이터셋, 로컬 캐시, GitHub 동기화, 감춘 내역 금고
//
// 데이터셋 = { config, txs }. 감춘 내역은 메모리/캐시/원격 어디에서나 항상 암호화된 형태로만 저장되고,
// 복호화본은 잠금 해제 중에만 메모리(this.plain)에 있다.
// React 는 subscribe/getVersion 으로 변경을 구독한다 (useSyncExternalStore).

import { GitHub, GitHubError, gitBlobSha, type Connection, type Head } from './github.ts';
import { parseFiles, buildFiles, normalizeConfig, defaultConfig, canonicalTx, describeTx, normPrefix, type FileError } from './model.ts';
import { merge3 } from './merge.ts';
import { buildLedger, type Ledger } from './ledger.ts';
import * as V from './vault.ts';
import { clone, newId, nowStr, debounce, isObj, type Debounced } from './util.ts';
import type { Config, Dataset, Tx, TxDraft, Vault } from './types.ts';

const LS = { conn: 'ab:conn', cache: 'ab:cache' };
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

interface RemoteFile { sha: string; text: string }
interface Remote { commit: string | null; tree: string | null; files: Record<string, RemoteFile> }
const texts = (files: Record<string, RemoteFile> | undefined) => Object.fromEntries(Object.entries(files || {}).map(([p, f]) => [p, f.text]));

export type SyncState = 'local' | 'synced' | 'dirty' | 'syncing' | 'error' | 'offline' | 'demo';
export type NotifyKind = 'info' | 'warn' | 'error';
interface Change { op: string; label: string; rev: number }
export interface SavedTx { doc: Tx; plain: { enc: string; tx: Tx } | null }

export class NeedVaultError extends Error {
  code = 'NEED_VAULT';
  count: number;
  constructor(count: number) {
    super(`감춘 내역 ${count}건을 암호화하려면 먼저 암호를 설정하거나 잠금을 해제하세요`);
    this.count = count;
  }
}

export class Store {
  listeners = new Set<() => void>();
  version = 0;
  mode: 'local' | 'github' | 'demo' = 'local';
  conn: Connection | null = null;
  data: Dataset = { config: defaultConfig(), txs: [] };
  remote: Remote | null = null;
  dirty = false;
  rev = 0;
  changes: Change[] = [];
  status: { state: SyncState; message: string } = { state: 'local', message: '' };
  fileErrors: FileError[] = [];
  lastSync: string | null = null;
  firstRun = false;
  key: CryptoKey | null = null;
  plain = new Map<string, { enc: string; tx: Tx }>(); // id → 복호화본
  private _ledger: Ledger | null = null;
  private _view: Tx[] | null = null;
  syncing: Promise<void> | null = null;
  syncQueued = false;
  notify: (message: string, kind?: NotifyKind) => void = () => {};
  autoSync: Debounced<[]> = debounce(() => { this.sync(); }, 2500);

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getVersion = () => this.version;
  emit() { this.version++; for (const fn of this.listeners) fn(); }
  setStatus(state: SyncState, message = '') { this.status = { state, message }; this.emit(); }
  get config(): Config { return this.data.config; }
  get prefix() { return normPrefix(this.conn?.prefix); }

  init() {
    this.conn = readLS(LS.conn);
    const cache = readLS(LS.cache);
    if (cache && cache.data) {
      this.data = { config: normalizeConfig(cache.data.config), txs: Array.isArray(cache.data.txs) ? cache.data.txs : [] };
      this.remote = cache.remote || null;
      this.dirty = !!cache.dirty;
      this.changes = Array.isArray(cache.changes) ? cache.changes : [];
      this.lastSync = cache.lastSync || null;
    }
    this.firstRun = !cache && !this.conn;
    this.mode = this.conn?.token ? 'github' : 'local';
    this.status = { state: this.mode === 'github' ? (this.dirty ? 'dirty' : 'synced') : 'local', message: '' };
    if (this.mode === 'github') this.sync();
  }

  persist() {
    if (this.mode === 'demo') return;
    const ok = writeLS(LS.cache, { v: 1, data: this.data, remote: this.remote, dirty: this.dirty, changes: this.changes.slice(-100), lastSync: this.lastSync });
    if (!ok) this.notify('브라우저 저장 공간이 부족해 로컬 캐시를 저장하지 못했습니다', 'error');
  }
  invalidate() { this._ledger = null; this._view = null; }
  refreshClock() { this._ledger = null; this.emit(); }

  /* ---------- 조회 ---------- */
  /** 화면 표시용 거래: 잠금 상태면 감춘 내역 제외, 해제 상태면 복호화본 */
  viewTxs(): Tx[] {
    if (this._view) return this._view;
    const out: Tx[] = [];
    for (const t of this.data.txs) {
      if (!t.hidden) { out.push(t); continue; }
      if (!this.key) continue;
      if (!t.enc) { out.push(t); continue; }
      const p = this.plain.get(t.id);
      if (p && p.enc === t.enc) out.push(p.tx);
    }
    return (this._view = out);
  }
  /** 장부 계산용: 감춘 내역의 금액도 반영 (해제 상태면 복호화본 사용) */
  ledgerTxs(): Tx[] {
    return this.data.txs.map((t) => {
      if (t.hidden && t.enc) {
        const p = this.plain.get(t.id);
        if (p && p.enc === t.enc) return p.tx;
      }
      return t;
    });
  }
  get ledger(): Ledger { return (this._ledger ||= buildLedger(this.config, this.ledgerTxs(), nowStr())); }
  get hiddenCount() { return this.data.txs.reduce((n, t) => n + (t.hidden ? 1 : 0), 0); }
  getTx(id: string): Tx | null {
    const t = this.data.txs.find((x) => x.id === id);
    if (t && t.hidden && t.enc) return this.plain.get(id)?.tx || null;
    return t || null;
  }

  /* ---------- 변경 ---------- */
  mutate(fn: (d: Dataset) => void, change?: { op: string; label: string }) {
    const d = { config: this.data.config, txs: this.data.txs };
    fn(d);
    this.data = d;
    this.rev++;
    this.dirty = true;
    if (change) this.changes.push({ ...change, rev: this.rev });
    this.invalidate();
    this.persist();
    if (this.mode === 'github') {
      this.status = { state: 'dirty', message: '' };
      this.autoSync();
    }
    this.emit();
  }

  /** 거래 저장 (추가/수정). tx 는 평문. prevId 는 수정 대상의 원래 id */
  async saveTx(tx: TxDraft, prevId: string | null = null): Promise<Tx> {
    const id = String(tx.id || prevId || newId());
    const plain = canonicalTx({ ...tx, id });
    let doc = plain;
    if (plain.hidden) {
      if (!this.key) throw new NeedVaultError(1);
      doc = await V.seal(this.key, plain, this.config.vault);
      this.plain.set(id, { enc: doc.enc!, tx: plain });
    } else {
      this.plain.delete(id);
    }
    const target = prevId || id;
    const existed = this.data.txs.some((t) => t.id === target);
    this.mutate((d) => {
      const i = d.txs.findIndex((t) => t.id === target);
      d.txs = i >= 0 ? d.txs.map((t, j) => (j === i ? doc : t)) : [doc, ...d.txs];
    }, { op: existed ? '수정' : '추가', label: describeTx(plain) });
    return plain;
  }

  /** 삭제. 되돌리기용으로 지운 문서(암호문 그대로)와 복호화본을 돌려준다 */
  deleteTx(id: string): SavedTx | null {
    const t = this.data.txs.find((x) => x.id === id);
    if (!t) return null;
    const plain = this.plain.get(id) || null;
    const label = describeTx(plain?.tx || t);
    this.plain.delete(id);
    this.mutate((d) => { d.txs = d.txs.filter((x) => x.id !== id); }, { op: '삭제', label });
    return { doc: t, plain };
  }

  /** deleteTx 가 돌려준 값으로 되살린다 */
  restoreTx(saved: SavedTx | null) {
    if (!saved?.doc) return;
    if (saved.plain) this.plain.set(saved.doc.id, saved.plain);
    this.mutate((d) => { d.txs = [saved.doc, ...d.txs.filter((x) => x.id !== saved.doc.id)]; }, { op: '되돌리기', label: describeTx(saved.plain?.tx || saved.doc) });
  }

  updateConfig(fn: (c: Config) => void, label = '설정 변경') {
    this.mutate((d) => {
      const c = clone(d.config);
      fn(c);
      d.config = normalizeConfig(c);
    }, { op: '설정', label });
  }

  /** 여러 거래 문서를 한 번에 바꾼다 (분류 이름 변경 등). fn(평문 tx) → 새 tx | null(변경 없음) */
  async rewriteTxs(fn: (t: Tx) => Tx | null | undefined, label: string) {
    const updates = new Map<string, Tx>();
    for (const t of this.data.txs) {
      const plain = t.hidden && t.enc ? this.plain.get(t.id)?.tx : t;
      if (!plain) continue; // 잠긴 감춘 내역은 건너뜀
      const next = fn(plain);
      if (!next) continue;
      const canon = canonicalTx(next);
      if (canon.hidden && this.key) {
        const doc = await V.seal(this.key, canon, this.config.vault);
        this.plain.set(t.id, { enc: doc.enc!, tx: canon });
        updates.set(t.id, doc);
      } else if (!canon.hidden) updates.set(t.id, canon);
    }
    if (updates.size) this.mutate((d) => { d.txs = d.txs.map((t) => updates.get(t.id) || t); }, { op: '수정', label: `${label} (${updates.size}건)` });
    return updates.size;
  }

  /* ---------- 감춘 내역 금고 ---------- */
  get vault(): Vault | null { return this.config.vault || null; }
  get unlocked() { return !!this.key; }

  async setupVault(password: string, opts: { iterations?: number; sealAmounts?: boolean } = {}) {
    if (this.vault) throw new Error('이미 암호가 설정되어 있습니다');
    const { vault, key } = await V.createVault(password, opts);
    this.key = key;
    this.updateConfig((c) => { c.vault = vault; }, '감춘 내역 암호 설정');
    await this.sealPending();
  }

  async unlock(password: string) {
    if (!this.vault) throw new Error('감춘 내역 암호가 설정되어 있지 않습니다');
    this.key = await V.openVault(this.vault, password);
    const failed = await this.unsealAll();
    this.invalidate();
    this.emit();
    await this.sealPending();
    if (failed) this.notify(`감춘 내역 ${failed}건을 복호화하지 못했습니다 (다른 암호로 저장된 데이터)`, 'error');
  }

  lock() {
    this.key = null;
    this.plain.clear();
    this.invalidate();
    this.emit();
  }

  async unsealAll() {
    const key = this.key;
    if (!key) return 0;
    let failed = 0;
    await Promise.all(this.data.txs.map(async (t) => {
      if (!t.hidden || !t.enc) return;
      const c = this.plain.get(t.id);
      if (c && c.enc === t.enc) return;
      try {
        this.plain.set(t.id, { enc: t.enc, tx: await V.unseal(key, t) });
      } catch {
        failed++;
      }
    }));
    this.invalidate();
    return failed;
  }

  /** 평문으로 남은 감춘 내역(직접 입력/가져오기)을 암호화 */
  async sealPending() {
    if (!this.key) return 0;
    const pending = this.data.txs.filter((t) => t.hidden && !t.enc);
    if (!pending.length) return 0;
    const sealed = new Map<string, Tx>();
    for (const t of pending) {
      const plain = canonicalTx(t);
      const doc = await V.seal(this.key, plain, this.vault ?? undefined);
      sealed.set(t.id, doc);
      this.plain.set(t.id, { enc: doc.enc!, tx: plain });
    }
    this.mutate((d) => { d.txs = d.txs.map((t) => sealed.get(t.id) || t); }, { op: '암호화', label: `감춘 내역 ${pending.length}건` });
    return pending.length;
  }

  async resealAll(nextVault: Vault, nextKey: CryptoKey) {
    await this.unsealAll();
    const out = new Map<string, { doc: Tx; plain: Tx }>();
    for (const t of this.data.txs) {
      if (!t.hidden) continue;
      const plain = t.enc ? this.plain.get(t.id)?.tx : canonicalTx(t);
      if (!plain) throw new Error('복호화하지 못한 감춘 내역이 있어 중단했습니다');
      out.set(t.id, { doc: await V.seal(nextKey, plain, nextVault), plain });
    }
    this.key = nextKey;
    this.plain.clear();
    for (const [id, { doc, plain }] of out) this.plain.set(id, { enc: doc.enc!, tx: plain });
    this.mutate((d) => {
      d.config = normalizeConfig({ ...clone(d.config), vault: nextVault });
      d.txs = d.txs.map((t) => out.get(t.id)?.doc || t);
    }, { op: '설정', label: '감춘 내역 다시 암호화' });
  }

  async changePassword(newPassword: string) {
    if (!this.key) throw new Error('먼저 잠금을 해제하세요');
    const { vault, key } = await V.createVault(newPassword, { sealAmounts: !!this.vault?.sealAmounts });
    await this.resealAll(vault, key);
  }

  async setSealAmounts(flag: boolean) {
    if (!this.key || !this.vault) throw new Error('먼저 잠금을 해제하세요');
    const vault = { ...this.vault };
    if (flag) vault.sealAmounts = true; else delete vault.sealAmounts;
    await this.resealAll(vault, this.key);
  }

  /** 암호 분실 시: 감춘 내역 전부 삭제 + 금고 초기화 */
  resetVault() {
    const n = this.hiddenCount;
    this.key = null;
    this.plain.clear();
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

  /** 백업/변환 파일 가져오기. 같은 id 는 덮어쓴다. 평문 감춘 내역은 암호화 후 저장 */
  async importBundle(obj: unknown, { op = '가져오기' } = {}) {
    let cfg: Record<string, unknown> | null = null, list: unknown = [];
    if (Array.isArray(obj)) list = obj;
    else if (isObj(obj)) {
      cfg = isObj(obj.config) ? obj.config : null;
      list = obj.txs || obj.transactions || [];
    }
    if (!Array.isArray(list)) throw new Error('거래 목록(txs)을 찾을 수 없습니다');
    const parsed = parseFiles({ 'tx/import.json': JSON.stringify(list) }).txs;
    const curVault = this.vault, inVault = cfg?.vault as Vault | undefined;
    const sealedIn = parsed.filter((t) => t.hidden && t.enc);
    if (sealedIn.length && curVault && inVault && inVault.salt !== curVault.salt) {
      throw new Error('다른 암호로 암호화된 감춘 내역이 들어 있어 가져올 수 없습니다');
    }
    const plainHidden = parsed.filter((t) => t.hidden && !t.enc);
    if (plainHidden.length && !this.key) throw new NeedVaultError(plainHidden.length);
    const docs: Tx[] = [];
    for (const t of parsed) {
      if (t.hidden && !t.enc) {
        const plain = canonicalTx(t);
        const doc = await V.seal(this.key!, plain, this.vault ?? undefined);
        this.plain.set(t.id, { enc: doc.enc!, tx: plain });
        docs.push(doc);
      } else docs.push(canonicalTx(t));
    }
    const byId = new Map(docs.map((t) => [t.id, t]));
    this.mutate((d) => {
      if (cfg) d.config = normalizeConfig(unionConfig(clone(d.config), cfg));
      d.txs = [...d.txs.filter((t) => !byId.has(t.id)), ...docs];
    }, { op, label: `${docs.length}건` });
    await this.unsealAll();
    this.invalidate();
    this.emit();
    return { count: docs.length, hidden: plainHidden.length + sealedIn.length };
  }

  replaceConfig(cfg: unknown) {
    this.mutate((d) => { d.config = normalizeConfig(cfg); }, { op: '설정', label: 'config.json 직접 편집' });
  }

  /* ---------- 데모 ---------- */
  enterDemo(dataset: Dataset, key: CryptoKey | null = null) {
    this.autoSync.cancel();
    this.mode = 'demo';
    this.data = { config: normalizeConfig(dataset.config), txs: dataset.txs };
    this.key = key;
    this.plain.clear();
    this.invalidate();
    this.status = { state: 'demo', message: '' };
    if (key) this.unsealAll().then(() => this.emit());
    this.emit();
  }

  /* ---------- GitHub 동기화 ---------- */
  gh() { return new GitHub(this.conn!); }

  async fetchRemote(gh: GitHub, head: Head | null): Promise<Remote> {
    if (!head) return { commit: null, tree: null, files: {} };
    if (this.remote && this.remote.commit === head.commit) return this.remote;
    const shas = await gh.listFiles(head.tree);
    const files: Record<string, RemoteFile> = {};
    await Promise.all(Object.entries(shas).map(async ([path, sha]) => {
      const prev = this.remote?.files?.[path];
      files[path] = prev && prev.sha === sha ? prev : { sha, text: await gh.blob(sha) };
    }));
    return { commit: head.commit, tree: head.tree, files };
  }

  /** 연결 전 확인: 저장소 접근, 공개 여부, 데이터 존재 여부 */
  async probe(conn: Connection) {
    const gh = new GitHub(conn);
    const info = await gh.repoInfo();
    const head = await gh.head();
    const files = head ? await gh.listFiles(head.tree) : {};
    return { private: !!info.private, fullName: info.full_name || `${conn.owner}/${conn.repo}`, empty: !head, hasData: Object.keys(files).length > 0, canPush: info.permissions ? !!info.permissions.push : true };
  }

  /** strategy: 'remote' = 원격 데이터 사용(이 기기 데이터 버림) / 'merge' = 이 기기 데이터를 원격에 합침 */
  async connect(conn: Connection, strategy: 'merge' | 'remote' = 'merge') {
    this.conn = { owner: conn.owner.trim(), repo: conn.repo.trim(), branch: (conn.branch || 'main').trim(), prefix: normPrefix(conn.prefix), token: conn.token.trim() };
    writeLS(LS.conn, this.conn);
    this.mode = 'github';
    this.remote = null;
    if (strategy === 'remote') {
      this.data = { config: defaultConfig(), txs: [] };
      this.dirty = false;
      this.changes = [];
      this.plain.clear();
    } else {
      this.dirty = true;
      this.changes.push({ op: '연결', label: '이 기기의 데이터 올리기', rev: this.rev });
    }
    this.persist();
    await this.sync();
    if (this.status.state === 'error') throw new Error(this.status.message);
  }

  disconnect() {
    this.autoSync.cancel();
    this.conn = null;
    writeLS(LS.conn, null);
    this.mode = 'local';
    this.remote = null;
    this.persist();
    this.setStatus('local');
  }

  sync(): Promise<void> {
    if (this.mode !== 'github') return Promise.resolve();
    if (this.syncing) {
      this.syncQueued = true;
      return this.syncing;
    }
    this.autoSync.cancel();
    this.syncing = this._sync().finally(() => {
      this.syncing = null;
      if (this.syncQueued) {
        this.syncQueued = false;
        this.sync();
      }
    });
    return this.syncing;
  }

  commitMessage(rev0: number) {
    const ch = this.changes.filter((c) => c.rev <= rev0);
    const counts: Record<string, number> = {};
    for (const c of ch) counts[c.op] = (counts[c.op] || 0) + 1;
    const title = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ') || '데이터 정리';
    const body = ch.slice(-30).map((c) => `- ${c.op}: ${c.label}`).join('\n');
    return `가계부: ${title}${body ? '\n\n' + body : ''}`;
  }

  async _sync() {
    this.status = { state: 'syncing', message: '' };
    this.emit();
    try {
      const gh = this.gh();
      for (let attempt = 0; attempt < 4; attempt++) {
        const rev0 = this.rev, local0 = this.data, wasDirty = this.dirty;
        const head = await gh.head();
        const remote = await this.fetchRemote(gh, head);
        const R = parseFiles(texts(remote.files), this.prefix);
        this.fileErrors = R.errors;
        if (R.errors.length) {
          throw new Error(`데이터 파일 형식 오류 (${R.errors.map((e) => e.path).join(', ')}). GitHub에서 JSON을 고친 뒤 다시 동기화하세요. 이 기기의 변경은 보관 중입니다.`);
        }
        const remoteEmpty = Object.keys(remote.files).length === 0;
        let next: Dataset;
        if (remoteEmpty) next = local0;
        else if (!wasDirty) next = { config: R.config, txs: R.txs };
        else if (this.remote && this.remote.commit === remote.commit) next = local0;
        else {
          const B = this.remote ? parseFiles(texts(this.remote.files), this.prefix) : { config: undefined, txs: [] };
          // 서로 따로 만든 금고(암호)를 합치면 한쪽 감춘 내역을 영영 못 연다 → 멈춘다.
          // (한쪽에서 암호를 바꾼 경우는 base 가 다른 쪽과 같으므로 통과)
          const sl = local0.config?.vault?.salt, sr = R.config?.vault?.salt, sb = B.config?.vault?.salt;
          if (sl && sr && sl !== sr && sb !== sl && sb !== sr) {
            throw new Error('이 기기와 저장소에 서로 다른 감춘 내역 암호가 있어 합칠 수 없습니다. 설정에서 연결을 해제한 뒤 "저장소 데이터만"으로 다시 연결하거나, 한쪽 감춘 내역을 정리하세요. 이 기기의 데이터는 그대로 보관 중입니다.');
          }
          const m = merge3(B, local0, R);
          next = { config: normalizeConfig(m.config), txs: m.txs };
          if (m.conflicts) this.notify(`같은 항목이 다른 기기에서도 수정되어 ${m.conflicts}건은 이 기기의 내용으로 저장했습니다`, 'warn');
        }
        // 평문 감춘 내역이 원격으로 나가지 않도록 차단
        if (next.txs.some((t) => t.hidden && !t.enc)) {
          if (!this.key) throw new Error('암호화되지 않은 감춘 내역이 있어 저장을 멈췄습니다. 잠금을 해제하면 자동으로 암호화됩니다.');
          const txs: Tx[] = [];
          for (const t of next.txs) txs.push(t.hidden && !t.enc ? await V.seal(this.key, canonicalTx(t), next.config.vault) : t);
          next = { config: next.config, txs };
        }
        let newRemote: Remote = remote;
        if (wasDirty || remoteEmpty) {
          const files = buildFiles(next, texts(remote.files), this.prefix);
          const changed: Record<string, string> = {};
          for (const [p, t] of Object.entries(files)) if (remote.files[p]?.text !== t) changed[p] = t;
          if (Object.keys(changed).length) {
            try {
              const res = await gh.commitFiles(changed, this.commitMessage(rev0), head);
              const nf = { ...remote.files };
              for (const [p, t] of Object.entries(changed)) nf[p] = { sha: await gitBlobSha(t), text: t };
              newRemote = { commit: res?.commit ?? null, tree: res?.tree ?? null, files: nf };
            } catch (e) {
              if (e instanceof GitHubError && (e.status === 422 || e.status === 409)) continue; // 그사이 다른 기기가 저장함 → 다시 병합
              throw e;
            }
          }
          const P = parseFiles(texts(newRemote.files), this.prefix);
          next = { config: P.config, txs: P.txs };
        }
        this.remote = newRemote;
        if (this.rev !== rev0) {
          // 동기화 중에 생긴 변경은 결과 위에 다시 얹는다
          const m = merge3(local0, this.data, next);
          this.data = { config: normalizeConfig(m.config), txs: m.txs };
          this.changes = this.changes.filter((c) => c.rev > rev0);
          this.dirty = true;
        } else {
          this.data = next;
          this.changes = [];
          this.dirty = false;
        }
        this.lastSync = nowStr();
        this.invalidate();
        this.persist();
        await this.unsealAll();
        this.status = { state: this.dirty ? 'dirty' : 'synced', message: '' };
        this.emit();
        if (this.dirty) this.autoSync();
        return;
      }
      throw new Error('저장 충돌이 반복되었습니다. 잠시 후 다시 시도하세요');
    } catch (e) {
      console.error(e);
      this.status = { state: e instanceof GitHubError && e.status === 0 ? 'offline' : 'error', message: (e as Error).message };
      this.emit();
    }
  }
}

/** 가져온 설정을 현재 설정에 합친다 (분류·소분류·계좌·카드 추가, 기존 값 유지) */
function unionConfig(cur: Config, inc: Record<string, unknown>): Config {
  const out = cur;
  for (const key of ['categories', 'incomeCategories'] as const) {
    for (const c of (inc[key] as unknown[]) || []) {
      if (!isObj(c)) continue;
      const mine = out[key].find((x) => x.name === c.name);
      if (!mine) out[key].push(c as Config['categories'][number]);
      else for (const s of (c.subs as string[]) || []) if (!mine.subs.includes(s)) mine.subs.push(s);
    }
  }
  for (const key of ['accounts', 'cards'] as const) {
    for (const a of (inc[key] as unknown[]) || []) {
      if (isObj(a) && !(out[key] as Array<{ id: string }>).some((x) => x.id === a.id)) (out[key] as unknown[]).push(a);
    }
  }
  if (!out.vault && inc.vault) out.vault = inc.vault as Vault;
  for (const k of Object.keys(inc)) if (!(k in out)) out[k] = inc[k];
  return out;
}

export const store = new Store();
