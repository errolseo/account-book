// GitHub REST API 클라이언트 (데이터 저장소 읽기/쓰기)
// 여러 파일을 Git Data API로 한 커밋에 원자적으로 저장한다.
// 토큰은 브라우저(localStorage)에만 저장되며 api.github.com 외에는 전송되지 않는다.

import { normPrefix, isDataPath } from './model.ts';

const API = 'https://api.github.com';

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function explain(status: number, msg?: string) {
  if (status === 401) return '토큰이 올바르지 않거나 만료되었습니다';
  if (status === 403) return /rate limit/i.test(msg || '') ? 'GitHub API 사용량 한도를 넘었습니다. 잠시 후 다시 시도하세요' : '권한이 없습니다. 토큰의 Contents 권한(Read and write)을 확인하세요';
  if (status === 404) return '저장소를 찾을 수 없습니다. 이름과 토큰의 저장소 접근 권한을 확인하세요';
  if (status === 409) return '저장소가 비어 있거나 충돌이 발생했습니다';
  if (status === 422) return '다른 곳에서 먼저 저장되어 충돌했습니다';
  return `GitHub 오류 ${status}${msg ? ': ' + msg : ''}`;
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
    if (!res.ok) throw new GitHubError(res.status, explain(res.status, data?.message));
    return data;
  }

  repoInfo(): Promise<RepoInfo> {
    return this.req('GET', '', null, { fresh: true });
  }

  /** 현재 브랜치 head → { commit, tree } / 빈 저장소면 null */
  async head(): Promise<Head | null> {
    let ref;
    try {
      ref = await this.req('GET', `/git/ref/heads/${this.branch}`, null, { fresh: true });
    } catch (e) {
      if (e instanceof GitHubError && (e.status === 409 || e.status === 404)) return null;
      throw e;
    }
    const commit = await this.req('GET', `/git/commits/${ref.object.sha}`);
    return { commit: ref.object.sha, tree: commit.tree.sha };
  }

  /** 트리에서 데이터 파일 목록 → { 경로: blob sha } */
  async listFiles(treeSha: string): Promise<Record<string, string>> {
    const t = await this.req('GET', `/git/trees/${treeSha}?recursive=1`);
    if (t.truncated) throw new GitHubError(0, '저장소 파일이 너무 많아 목록이 잘렸습니다');
    const out: Record<string, string> = {};
    for (const e of t.tree) if (e.type === 'blob' && isDataPath(e.path, this.prefix)) out[e.path] = e.sha;
    return out;
  }

  async blob(sha: string) {
    const b = await this.req('GET', `/git/blobs/${sha}`);
    return decodeB64Utf8(b.content);
  }

  /** 여러 파일을 한 커밋으로. 부모가 바뀌었으면 422 (fast-forward 아님) */
  async commitFiles(files: Record<string, string>, message: string, parent: Head | null): Promise<Head | null> {
    if (!parent) return this.initialCommit(files, message);
    const tree = await this.req('POST', '/git/trees', {
      base_tree: parent.tree,
      tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
    });
    const commit = await this.req('POST', '/git/commits', { message, tree: tree.sha, parents: [parent.commit] });
    await this.req('PATCH', `/git/refs/heads/${this.branch}`, { sha: commit.sha, force: false });
    return { commit: commit.sha, tree: tree.sha };
  }

  /** 빈 저장소: Contents API 로 첫 커밋을 만든다 */
  async initialCommit(files: Record<string, string>, message: string) {
    for (const [path, content] of Object.entries(files)) {
      await this.req('PUT', `/contents/${path.split('/').map(encodeURIComponent).join('/')}`, { message, content: encodeUtf8B64(content) });
    }
    return this.head();
  }
}
