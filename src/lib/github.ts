// GitHub REST API 클라이언트 (데이터 저장소 읽기/쓰기)
// 여러 파일을 Git Data API로 한 커밋에 원자적으로 저장한다.
// 토큰은 브라우저(localStorage)에만 저장되며 api.github.com 외에는 전송되지 않는다.

import { normPrefix, isDataPath } from './model.ts';

const API = 'https://api.github.com';

export class GitHubError extends Error {
  /** HTTP 상태. 0 = 네트워크 오류 */
  status: number;
  /** API 사용량 한도 (403/429). retryAfter = 다시 시도할 수 있을 때까지 ms (헤더가 알려 준 경우) */
  rate: boolean;
  retryAfter?: number;
  /** 브랜치 갱신이 fast-forward 가 아님 = 그사이 다른 곳에서 저장함 → 다시 병합할 일 */
  conflict = false;
  constructor(status: number, message: string, opts: { rate?: boolean; retryAfter?: number } = {}) {
    super(message);
    this.status = status;
    this.rate = !!opts.rate;
    this.retryAfter = opts.retryAfter;
  }
  /** 토큰 문제 (만료·잘못됨·권한 없음): 다시 시도해도 소용없다 */
  get auth() { return this.status === 401 || (this.status === 403 && !this.rate); }
  /** 잠시 뒤 다시 시도할 만한 오류: 네트워크, 서버(5xx), 사용량 한도 */
  get transient() { return this.status === 0 || this.status >= 500 || this.rate; }
}

function explain(status: number, msg?: string, rate = false) {
  if (rate) return 'GitHub API 사용량 한도를 넘었습니다';
  if (status === 401) return '토큰이 올바르지 않거나 만료되었습니다';
  if (status === 403) return '권한이 없습니다. 토큰의 Contents 권한(Read and write)을 확인하세요';
  if (status === 404) return '저장소를 찾을 수 없습니다. 이름과 토큰의 저장소 접근 권한을 확인하세요';
  if (status === 409) return '저장소가 비어 있거나 충돌이 발생했습니다';
  if (status === 422) return `GitHub 가 요청을 거부했습니다${msg ? ': ' + msg : ''}`;
  if (status >= 500) return `GitHub 서버 오류 ${status}`;
  return `GitHub 오류 ${status}${msg ? ': ' + msg : ''}`;
}

/** 사용량 한도 응답인지와 기다릴 시간(ms). retry-after(초) 또는 x-ratelimit-reset(에포크 초) */
function rateOf(status: number, header: (k: string) => string | null, msg: string | undefined) {
  if (status !== 403 && status !== 429) return null;
  const after = Number(header('retry-after'));
  const left = header('x-ratelimit-remaining'), reset = Number(header('x-ratelimit-reset'));
  const limited = status === 429 || (Number.isFinite(after) && after > 0) || left === '0' || /rate limit/i.test(msg || '');
  if (!limited) return null;
  const wait = after > 0 ? after * 1000 : reset > 0 ? reset * 1000 - Date.now() : NaN;
  return { retryAfter: Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : undefined };
}

export function decodeB64Utf8(b64: string) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
export function encodeUtf8B64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** git 의 blob sha (sha1("blob <len>\0" + 내용)) — 원격과 같은 파일인지 비교용 */
export async function gitBlobSha(text: string) {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const buf = new Uint8Array(head.length + body.length);
  buf.set(head);
  buf.set(body, head.length);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', buf));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface Connection { owner: string; repo: string; branch?: string; token: string; prefix?: string }
export interface Head { commit: string; tree: string }

// GitHub API 응답 중 쓰는 부분만
interface RepoInfo { private?: boolean; full_name?: string; permissions?: { push?: boolean } }

export class GitHub {
  owner: string;
  repo: string;
  branch: string;
  token: string;
  prefix: string;

  constructor({ owner, repo, branch, token, prefix }: Connection) {
    this.owner = String(owner || '').trim();
    this.repo = String(repo || '').trim();
    this.branch = String(branch || 'main').trim();
    this.token = String(token || '').trim();
    this.prefix = normPrefix(prefix);
  }

  /** 브랜치 이름의 경로 표기 (feature/x 같은 / 는 그대로) */
  get refPath() { return this.branch.split('/').map(encodeURIComponent).join('/'); }

  async req(method: string, path: string, body?: unknown, { fresh = false } = {}): Promise<any> {
    let url = `${API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${path}`;
    if (fresh) url += (url.includes('?') ? '&' : '?') + '_=' + Date.now(); // 브라우저 캐시 우회 (변하는 자원만)
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new GitHubError(0, '네트워크 오류: GitHub에 연결할 수 없습니다');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const rate = rateOf(res.status, (k) => res.headers?.get?.(k) ?? null, data?.message);
      throw new GitHubError(res.status, explain(res.status, data?.message, !!rate), { rate: !!rate, retryAfter: rate?.retryAfter });
    }
    return data;
  }

  repoInfo(): Promise<RepoInfo> {
    return this.req('GET', '', null, { fresh: true });
  }

  /**
   * 현재 브랜치 head → { commit, tree } / 빈 저장소면 null.
   * known 과 같은 커밋이면 커밋을 다시 받지 않는다 (바뀐 게 없을 때 요청 1번).
   * 브랜치가 없는데 저장소가 비어 있지 않으면 오류 (기본 브랜치에 잘못 쓰지 않도록).
   */
  async head(known?: { commit: string | null; tree: string | null } | null): Promise<Head | null> {
    let ref;
    try {
      ref = await this.req('GET', `/git/ref/heads/${this.refPath}`, null, { fresh: true });
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
      if (e.status === 409) return null; // 빈 저장소
      if (e.status === 404 && (await this.isEmpty())) return null;
      if (e.status === 404) throw new GitHubError(404, `브랜치 '${this.branch}' 가 저장소에 없습니다. 설정에서 브랜치 이름을 확인하세요`);
      throw e;
    }
    const sha: string = ref.object.sha;
    if (known && known.commit === sha && known.tree) return { commit: sha, tree: known.tree };
    const commit = await this.req('GET', `/git/commits/${sha}`);
    return { commit: sha, tree: commit.tree.sha };
  }

  /** 브랜치가 하나도 없는 빈 저장소인지 (저장소 자체를 못 찾으면 그 오류) */
  async isEmpty() {
    try {
      const list = await this.req('GET', '/branches?per_page=1', null, { fresh: true });
      return Array.isArray(list) && list.length === 0;
    } catch (e) {
      if (e instanceof GitHubError && e.status === 409) return true;
      throw e;
    }
  }

  /** 트리에서 데이터 파일 목록 → { 경로: blob sha } */
  async listFiles(treeSha: string): Promise<Record<string, string>> {
    const t = await this.req('GET', `/git/trees/${treeSha}?recursive=1`);
    if (t.truncated) throw new Error('저장소 파일이 너무 많아 목록이 잘렸습니다');
    const out: Record<string, string> = {};
    for (const e of t.tree) if (e.type === 'blob' && isDataPath(e.path, this.prefix)) out[e.path] = e.sha;
    return out;
  }

  async blob(sha: string) {
    const b = await this.req('GET', `/git/blobs/${sha}`);
    return decodeB64Utf8(b.content);
  }

  /**
   * 여러 파일을 한 커밋으로. 부모가 바뀌었으면 브랜치 갱신(PATCH)이 422/409 → conflict 표시한 오류
   * (그사이 다른 곳에서 저장함 → 다시 병합). 트리·커밋 만들기의 422 는 요청 자체의 오류다.
   * 브랜치 갱신이 네트워크·서버 오류면 응답만 잃었을 수 있다: 브랜치가 이미 이 커밋이면 저장된 것으로 본다
   */
  async commitFiles(files: Record<string, string>, message: string, parent: Head | null): Promise<Head | null> {
    if (!parent) return this.initialCommit(files, message);
    const tree = await this.req('POST', '/git/trees', {
      base_tree: parent.tree,
      tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
    });
    const commit = await this.req('POST', '/git/commits', { message, tree: tree.sha, parents: [parent.commit] });
    const done = { commit: commit.sha, tree: tree.sha };
    try {
      await this.req('PATCH', `/git/refs/heads/${this.refPath}`, { sha: commit.sha, force: false });
    } catch (e) {
      if (e instanceof GitHubError && (e.status === 422 || e.status === 409)) throw conflict(e.status);
      if (e instanceof GitHubError && (e.status === 0 || e.status >= 500) && (await this.head().catch(() => null))?.commit === commit.sha) return done;
      throw e;
    }
    return done;
  }

  /**
   * 빈 저장소: Contents API 로 첫 커밋을 만든다 (연결한 브랜치에).
   * 그사이 다른 곳에서 첫 커밋을 만들었으면(이미 있는 파일 → 422) conflict 로 알린다 (다시 받아 병합)
   */
  async initialCommit(files: Record<string, string>, message: string) {
    try {
      for (const [path, content] of Object.entries(files)) {
        await this.req('PUT', `/contents/${path.split('/').map(encodeURIComponent).join('/')}`, { message, content: encodeUtf8B64(content), branch: this.branch });
      }
    } catch (e) {
      if (e instanceof GitHubError && (e.status === 422 || e.status === 409) && (await this.head().catch(() => null))) throw conflict(e.status);
      throw e;
    }
    return this.head();
  }
}

/** 그사이 다른 곳에서 저장함 → 다시 받아 병합할 일 */
function conflict(status: number) {
  const c = new GitHubError(status, '다른 곳에서 먼저 저장되어 충돌했습니다');
  c.conflict = true;
  return c;
}
