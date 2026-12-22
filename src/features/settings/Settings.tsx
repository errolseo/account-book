// 설정: GitHub 데이터 저장소 연결, 감춘 내역 암호, 분류 관리, 백업/가져오기, 원본 JSON 편집, 화면
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { won, num, todayStr, isObj, same, josa } from '../../lib/util.ts';
import { parseAmount } from '../../lib/expr.ts';
import { prettyJSON, normalizeConfig, normPrefix } from '../../lib/model.ts';
import { merge3 } from '../../lib/merge.ts';
import { store as dataStore, NeedVaultError, VaultMismatchError, type Problem, type RepoId } from '../../lib/store.ts';
import { DEMO_PASSWORD } from '../../lib/demo.ts';
import type { Category, Config, Tx } from '../../lib/types.ts';
import { useStore, useUI, setUI, type Theme } from '../../state/hooks.ts';
import { unlock, setupVault, startDemo } from '../../actions.ts';
import { Card, CardHeader } from '../../components/ui/Card.tsx';
import { Button, IconButton } from '../../components/ui/Button.tsx';
import { Field, Input, Textarea, Checkbox } from '../../components/ui/Field.tsx';
import { Select } from '../../components/ui/Select.tsx';
import { Segmented } from '../../components/ui/Segmented.tsx';
import { Chip, ChipButton } from '../../components/ui/Chip.tsx';
import { Modal, FormError, confirmDialog, askPassword } from '../../components/ui/Modal.tsx';
import { openOverlay } from '../../components/ui/overlay.tsx';
import { toast } from '../../components/ui/Toast.tsx';
import { cn, catColor } from '../../components/ui/cn.ts';
import { Badge } from '../../components/tx.tsx';
import { Icon } from '../../components/Icon.tsx';

const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

type PasswordCredentialCtor = new (data: { id: string; password: string }) => Credential;
/**
 * 연결에 쓴 토큰을 브라우저의 비밀번호 관리자에 저장할지 묻는다 (아이디는 저장소 소유자).
 * 저장해 두면 다른 기기의 같은 브라우저 계정에서 토큰 칸을 누를 때 채워진다.
 * Chrome·Edge 는 여기서 바로 저장 창을 띄우고, PasswordCredential 이 없는 브라우저(Safari·Firefox)는
 * 칸의 autocomplete(username·current-password)를 보고 알아서 묻는다
 */
function offerToSaveToken(owner: string, token: string) {
  const PC = (globalThis as { PasswordCredential?: PasswordCredentialCtor }).PasswordCredential;
  if (!PC || !navigator.credentials?.store) return;
  navigator.credentials.store(new PC({ id: owner, password: token })).catch(() => {});
}
type Kind = 'expense' | 'income';
const keyOf = (kind: Kind) => (kind === 'income' ? 'incomeCategories' : 'categories') as 'categories' | 'incomeCategories';

export type ConnectPlan = 'merge' | 'remote' | 'ask-merge' | 'ask-remote' | 'ask-upload';
/**
 * 연결할 때 이 기기의 데이터를 어떻게 할지. 같은 저장소(기억해 둔 병합 기준이 있음)는 묻지 않고 합치고,
 * 이 기기에 기록이 없으면 저장소 데이터만 쓴다. 이 브라우저에서만 쓴 데이터는 빈 저장소에 묻지 않고 올린다.
 * 전에 연결한 다른 저장소에서 온 데이터는 빈 저장소라도 올리기 전에 묻는다(ask-upload).
 * 양쪽 다 있으면 묻는다(ask-*): 기본(첫 포커스)은 잃는 것이 없는 쪽 — 이 브라우저에서만 쓴 데이터나 아직 올리지 못한 변경(unsynced)이
 * 있으면 '합치기', 다른 저장소에 다 올라간 데이터면 '저장소 데이터만'
 */
export function connectPlan(o: { known: boolean; remoteHasData: boolean; localTxs: number; hadRepo: boolean; unsynced?: number }): ConnectPlan {
  if (o.known) return 'merge';
  if (!o.remoteHasData) return o.hadRepo && o.localTxs > 0 ? 'ask-upload' : 'merge';
  if (!o.localTxs) return 'remote';
  return o.hadRepo && !o.unsynced ? 'ask-remote' : 'ask-merge';
}

/** 아직 저장소에 올리지 못한 변경 수 (연결을 해제해도 이 브라우저에 남는다) */
const unsyncedOf = (s: typeof dataStore) => (s.dirty ? Math.max(1, s.changes.length) : 0);

/** 저장소 이름 'me/data'. 비교할 저장소(other)와 브랜치·폴더가 다르면 함께: 'me/data (브랜치 dev, 폴더 ledger)' */
export function repoLabel(r: Pick<RepoId, 'owner' | 'repo'> & Partial<RepoId>, other?: Partial<RepoId> | null) {
  const extra: string[] = [];
  if (other) {
    const branch = r.branch || 'main', prefix = normPrefix(r.prefix);
    if (branch !== (other.branch || 'main')) extra.push(`브랜치 ${branch}`);
    if (prefix !== normPrefix(other.prefix)) extra.push(prefix ? `폴더 ${prefix.slice(0, -1)}` : '저장소 루트');
  }
  return `${r.owner}/${r.repo}${extra.length ? ` (${extra.join(', ')})` : ''}`;
}

/**
 * config.json 직접 편집을 지금 설정에 얹는다. 창을 연 뒤에 바뀐 설정(다른 기기에서 받은 계좌 등)은
 * 살리고 편집한 곳만 바꾼다 (연 때의 설정 base 를 기준으로 3-way). 같은 곳을 양쪽에서 고쳤으면 편집한 값
 */
export function applyConfigEdit(base: Config, edited: Config, current: Config): Config {
  if (current === base) return edited;
  return normalizeConfig(merge3({ config: base }, { config: edited, txs: [] }, { config: current, txs: [] }).config);
}

const SECTION_NAMES = { categories: '지출 분류(categories)', incomeCategories: '수입 분류(incomeCategories)', accounts: '계좌(accounts)', cards: '카드(cards)' } as const;
/** config.json 편집을 저장하면 기본값으로 바뀌거나 빠지는 것 (normalizeConfig 가 조용히 고치는 것). 저장 전에 묻는다 */
export function configLoss(obj: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ['categories', 'incomeCategories', 'accounts', 'cards'] as const) {
    const v = obj[k], cats = k === 'categories' || k === 'incomeCategories';
    if (!Array.isArray(v)) {
      out.push(`${SECTION_NAMES[k]}가 ${v === undefined ? '없어서' : '목록이 아니어서'} ${cats ? '기본 분류로 바뀌어요' : '모두 지워져요'}`);
      continue;
    }
    const bad = v.filter((x) => !isObj(x) || (!cats && (x.id == null || x.id === ''))).length;
    if (bad) out.push(`${SECTION_NAMES[k]}의 ${num(bad)}개는 ${cats ? '객체가 아니어서' : 'id가 없어서'} 빠져요`);
  }
  return out;
}

/** 백업을 내려받은 뒤의 알림. 아직 암호화되지 않은 감춘 내역(다른 도구가 쓴 것)이 들어 있으면 그렇다고 */
export function backupNote(txs: readonly Tx[]) {
  const plain = txs.filter((t) => t.hidden && !t.enc).length;
  if (plain) return `백업 파일을 내려받았습니다 · 감춘 내역 ${num(plain)}건은 아직 암호화되지 않은 상태로 들어 있어요`;
  return txs.some((t) => t.hidden) ? '백업 파일을 내려받았습니다 (감춘 내역은 암호화된 상태)' : '백업 파일을 내려받았습니다';
}

/** 가져오기 결과 알림 */
export function importNote(r: { count: number; hidden: number; skippedHidden?: number }) {
  return `${num(r.count)}건을 가져왔습니다${r.hidden ? ` (감춘 내역 ${num(r.hidden)}건 암호화)` : ''}${r.skippedHidden ? ` · 감춘 내역 ${num(r.skippedHidden)}건은 뺐어요` : ''}`;
}

/** 저장소 파일을 GitHub 에서 보는 주소 (브랜치·경로의 / 는 그대로, 나머지는 인코딩) */
export function fileUrl(c: { owner: string; repo: string; branch?: string }, path: string) {
  const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/blob/${enc(c.branch || 'main')}/${enc(path)}`;
}

export function Settings() {
  return (
    <div className="mx-auto flex max-w-[860px] flex-col gap-4">
      <RepoSection />
      <VaultSection />
      <CategoriesSection />
      <DataSection />
      <ThemeSection />
    </div>
  );
}

function KV({ rows }: { rows: Array<[ReactNode, ReactNode] | null> }) {
  return (
    <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[14px]">
      {rows.filter((r): r is [ReactNode, ReactNode] => !!r).map(([k, v], i) => (
        <div key={i} className="contents"><dt className="text-ink-2">{k}</dt><dd className="min-w-0">{v}</dd></div>
      ))}
    </dl>
  );
}

/* ---------- 데이터 저장소 ---------- */
const STATE_TEXT: Record<string, string> = { synced: '동기화됨', dirty: '저장 대기', syncing: '동기화 중…', error: '오류', offline: '오프라인', local: '이 브라우저에만 저장', demo: '데모 모드' };
const DOT: Record<string, string> = { synced: 'bg-good', dirty: 'bg-warn', syncing: 'bg-accent', error: 'bg-crit', offline: 'bg-crit', local: 'bg-ink-3', demo: 'bg-[var(--c7)]' };

function RepoSection() {
  const { store } = useStore();
  const c = store.conn;
  const st = store.status;
  const problems = store.mode === 'demo' ? [] : store.problems;
  return (
    <Card id="sync">
      <CardHeader title="데이터 저장소" icon="cloud" actions={isFresh(store) ? <DemoButton size="sm" /> : undefined} />
      {store.mode === 'demo' ? (
        <>
          <p className="mb-3">지금은 <b>데모 데이터</b>를 보고 있어요. 변경 내용은 저장되지 않습니다. (감춘 내역 데모 암호: <code>{DEMO_PASSWORD}</code>)</p>
          <Button variant="primary" onClick={() => location.reload()}>데모 종료</Button>
        </>
      ) : store.mode === 'github' && c ? (
        <>
          <KV rows={[
            ['저장소', <><code>{c.owner}/{c.repo}</code> · {c.branch}{c.prefix ? <> · <code>{c.prefix}</code></> : null}</>],
            ['상태', <span className="inline-flex items-center gap-1.5"><span className={cn('size-2 rounded-full', DOT[st.state])} />{STATE_TEXT[st.state] || st.state}{store.lastSync && <span className="text-[13px] text-ink-2"> · 마지막 동기화 {store.lastSync}</span>}</span>],
            // 문제 목록에 같은 글이 있으면 거기서만 (파일 형식 오류는 요약을 여기, 파일별 내용은 목록에)
            st.message && !problems.some((p) => p.message === st.message) ? ['메시지', <span className="text-crit-ink">{st.message}</span>] : null,
          ]} />
          <ProblemList problems={problems} repo={c} />
          <div className="flex flex-wrap gap-2">
            {/* 토큰 문제면 '토큰 바꾸기'가 주 버튼 (같은 토큰으로 다시 해 봐야 같은 오류) */}
            <Button variant={store.needsToken ? 'default' : 'primary'} icon="refresh" onClick={() => store.sync()}>지금 동기화</Button>
            <Button variant={store.needsToken ? 'primary' : 'default'} onClick={() => changeToken()}>토큰 바꾸기</Button>
            <Button render={<a href={`https://github.com/${c.owner}/${c.repo}`} target="_blank" rel="noopener noreferrer" />} nativeButton={false}>GitHub에서 보기</Button>
            <Button variant="ghost-danger" onClick={() => disconnectRepo()}>연결 해제</Button>
          </div>
        </>
      ) : (
        <>
          <ProblemList problems={problems} repo={null} />
          <ConnectForm />
        </>
      )}
    </Card>
  );
}

/** 저장소·이 기기의 문제 (파일 오류·경고, 토큰·동기화 오류, 설정 보호, 암호화 대기). 파일이 있으면 GitHub 에서 그 파일을 연다 */
function ProblemList({ problems, repo }: { problems: Problem[]; repo: Parameters<typeof fileUrl>[0] | null }) {
  if (!problems.length) return null;
  return (
    <ul aria-label="확인할 문제" className="mb-4 flex flex-col gap-2 rounded-[10px] bg-surface-2 px-3.5 py-3 text-[13.5px]">
      {problems.map((p, i) => (
        <li key={i} className="flex gap-2">
          <Icon name={p.level === 'error' ? 'alert' : 'info'} className={cn('mt-0.5 size-4', p.level === 'error' ? 'text-crit-ink' : 'text-ink-2')} />
          <span className="min-w-0 break-words">
            <span className="sr-only">{p.level === 'error' ? '오류: ' : '경고: '}</span>
            {p.file && (repo
              ? <a href={fileUrl(repo, p.file)} target="_blank" rel="noopener noreferrer" className="mr-1.5 font-mono text-[12.5px] text-accent-ink underline underline-offset-2">{p.file}</a>
              : <code className="mr-1.5">{p.file}</code>)}
            <span className={p.level === 'error' ? 'text-crit-ink' : undefined}>{p.message}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 처음 쓰는 상태 (이 브라우저에만 저장, 기록 없음): 데모 입구를 '데이터 저장소' 카드 위로 올린다. 기록이 생기면 '데이터' 카드에 */
const isFresh = (s: typeof dataStore) => s.mode === 'local' && !s.data.txs.length;

/** 데모 데이터로 둘러보기. 동기화가 도는 동안은 누를 수 없다 */
function DemoButton({ size, variant = 'default' }: { size?: 'sm'; variant?: 'default' | 'ghost' }) {
  const { store } = useStore();
  return <Button size={size} variant={variant} disabled={store.status.state === 'syncing'} onClick={() => startDemo()}>데모 데이터로 둘러보기</Button>;
}

/* 토큰 바꾸기: 같은 저장소의 토큰만 바꾼다 (새 토큰으로 먼저 확인). 이 브라우저의 데이터와 병합 기준은 그대로 */
function changeToken() {
  return openOverlay((close) => <TokenDialog close={close} />);
}
function TokenDialog({ close }: { close: () => void }) {
  const { store } = useStore();
  const c = store.conn;
  const [token, setToken] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const submit = async () => {
    if (!token.trim()) { setErr('새 토큰을 입력하세요'); return; }
    setBusy(true);
    setErr('');
    try {
      await store.setToken(token);
      if (c) offerToSaveToken(c.owner, token.trim());
      toast('토큰을 바꿨습니다');
      close();
    } catch (ex) {
      setErr((ex as Error).message);
      setBusy(false);
      ref.current?.select();
    }
  };
  return (
    <Modal
      title="토큰 바꾸기"
      size="sm"
      initialFocus={ref}
      onSubmit={submit}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? '확인 중…' : '바꾸기'}</Button></>}
    >
      <p className="mb-3 text-[13.5px] text-ink-2">
        {c && <><code>{c.owner}/{c.repo}</code>에 쓸 </>}새 토큰을 넣으세요. 이 브라우저의 데이터와 동기화 기록은 그대로 둡니다.{' '}
        <a href={TOKEN_URL} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-2">Fine-grained 토큰 만들기</a>
      </p>
      {/* 비밀번호 관리자가 어느 저장값(아이디 = 소유자)의 토큰을 바꾸는지 알도록 */}
      {c && <input type="text" name="username" autoComplete="username" value={c.owner} readOnly hidden />}
      <Field label="새 토큰"><Input ref={ref} type="password" name="token" value={token} onValueChange={setToken} autoComplete="current-password" placeholder="github_pat_…" /></Field>
      <FormError>{err}</FormError>
    </Modal>
  );
}

/* 연결 해제: 토큰만 지우거나(같은 저장소에 다시 연결하면 이어서 씀), 공용 PC 면 이 브라우저의 가계부 데이터도 지우고 새로 시작 */
async function disconnectRepo() {
  const r = await openOverlay<{ wipe: boolean }>((close) => <DisconnectDialog close={close} />);
  if (!r) return;
  dataStore.disconnect({ wipe: r.wipe });
  if (r.wipe) location.reload();
  else toast('연결을 해제했습니다');
}
function DisconnectDialog({ close }: { close: (v?: { wipe: boolean }) => void }) {
  const { store } = useStore();
  const [wipe, setWipe] = useState(false);
  const ok = useRef<HTMLButtonElement>(null);
  const unsynced = unsyncedOf(store);
  const repo = store.conn ? repoLabel(store.conn) : '저장소';
  return (
    <Modal
      title="연결 해제"
      size="sm"
      initialFocus={ok}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button ref={ok} variant={wipe ? 'danger' : 'primary'} onClick={() => close({ wipe })}>연결 해제</Button></>}
    >
      <p className="mb-3">이 브라우저에서 GitHub 연결(토큰)을 지웁니다. 데이터는 저장소에 그대로 있고, 이 브라우저에도 남아 같은 저장소에 다시 연결하면 이어서 씁니다.</p>
      {/* 올리지 못한 변경은 지우지 않아도 알린다: 다른 저장소에 연결하면서 버릴 수 있으므로 */}
      {unsynced > 0 && !wipe && <p className="mb-3 rounded-[10px] bg-warn/15 px-3 py-2 text-[13.5px]">아직 {repo}에 올리지 못한 변경 {num(unsynced)}건이 있어요. 이 브라우저에 남아 있다가 같은 저장소에 다시 연결하면 올라가요.</p>}
      <Checkbox checked={wipe} onCheckedChange={setWipe}>이 브라우저의 가계부 데이터도 지우기 (공용 PC)</Checkbox>
      {wipe && unsynced > 0 && <FormError>아직 {repo}에 올리지 못한 변경 {num(unsynced)}건이 있어요. 지우면 그 변경은 사라집니다. (먼저 ‘지금 동기화’를 하세요)</FormError>}
    </Modal>
  );
}

/**
 * 다른 저장소에 연결할 때 이 기기의 데이터를 어떻게 할지 묻는다 (connectPlan 의 ask-*). from = 이 기기 데이터를 받아 온 예전 저장소,
 * unsynced = 그 저장소에 아직 올리지 못한 변경 수. 닫으면 연결하지 않는다
 */
function askConnect(o: { plan: Exclude<ConnectPlan, 'merge' | 'remote'>; count: number; from: RepoId | null; to: RepoId; unsynced: number }) {
  return openOverlay<'merge' | 'remote'>((close) => <ConnectDialog {...o} close={close} />);
}
function ConnectDialog({ plan, count, from, to, unsynced, close }: Parameters<typeof askConnect>[0] & { close: (v?: 'merge' | 'remote') => void }) {
  const main = useRef<HTMLButtonElement>(null);
  const upload = plan === 'ask-upload';
  // 기본(주 버튼·첫 포커스)은 잃는 것이 없는 쪽: 올리지 못한 변경이 있거나 이 브라우저에서만 쓴 데이터면 합치기(올리기),
  // 예전 저장소에 다 올라간 데이터면 저장소 데이터만(빈 가계부로 시작) — 예전 저장소의 기록을 새 저장소에 옮기지 않는다
  const keep = upload ? unsynced > 0 : plan === 'ask-merge';
  const lost = from && unsynced > 0 ? unsynced : 0;
  const fromName = from ? repoLabel(from, to) : '';
  const mergeLabel = upload ? '올리기' : '합치기', remoteLabel = upload ? '빈 가계부로 시작' : '저장소 데이터만';
  const merge = <Button key="merge" ref={keep ? main : undefined} variant={keep ? 'primary' : 'default'} onClick={() => close('merge')}>{mergeLabel}</Button>;
  const remote = <Button key="remote" ref={keep ? undefined : main} variant={keep ? 'default' : 'primary'} onClick={() => close('remote')}>{remoteLabel}</Button>;
  const ask = upload
    ? `이 저장소는 비어 있어요.\n이 브라우저의 ${num(count)}건은 전에 연결한 ${fromName}에서 온 데이터예요. 이 저장소에 올릴까요?`
    : from
      ? `저장소에 이미 데이터가 있어요.\n이 브라우저의 ${num(count)}건은 전에 연결한 ${fromName}에서 온 데이터예요. ${keep ? '이 저장소 데이터와 합칠까요?' : '이 저장소의 데이터만 쓸까요?'}`
      : `저장소에 이미 데이터가 있어요.\n이 브라우저에만 있는 ${num(count)}건을 저장소 데이터에 합칠까요?`;
  const note = !from
    ? `‘${remoteLabel}’을 고르면 이 브라우저의 기록은 지워져요.`
    : `${mergeLabel === '올리기' ? '올리면' : '합치면'} 그 기록이 이 저장소에도 들어가요.${lost ? '' : ` ‘${remoteLabel}’을 고르면 이 브라우저의 기록은 지워져요 (${fromName}에는 그대로 있어요).`}`;
  return (
    <Modal title={upload ? '빈 저장소에 연결' : '이 기기의 데이터'} size="sm" initialFocus={main} footer={<><span className="flex-1" />{keep ? [remote, merge] : [merge, remote]}</>}>
      <p className="whitespace-pre-line">{ask}</p>
      {lost > 0 && <p className="mt-2 rounded-[10px] bg-warn/15 px-3 py-2 text-[13.5px]">그중 변경 {num(lost)}건은 아직 {fromName}에 올리지 못했어요. ‘{remoteLabel}’을 고르면 그 변경은 사라져요.</p>}
      <p className="mt-2 text-[13px] text-ink-2">{note}</p>
    </Modal>
  );
}

function ConnectForm() {
  const { store } = useStore();
  // 전에 연결했던 저장소(연결 해제해도 기억)로 채운다: 같은 저장소면 묻지 않고 이어서 합친다
  const c = store.conn ?? store.baseRepo;
  const host = location.hostname;
  const pages = host.endsWith('.github.io');
  const [f, setF] = useState({
    owner: c?.owner || (pages ? host.split('.')[0] : ''),
    repo: c?.repo || 'account-book-data', branch: c?.branch || 'main', prefix: c?.prefix || '', token: '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    const conn = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()])) as typeof f;
    if (!conn.owner || !conn.repo || !conn.token) { setErr('소유자, 저장소 이름, 토큰을 입력하세요'); return; }
    setErr('');
    setBusy(true);
    try {
      const info = await store.probe(conn);
      if (!info.private && !(await confirmDialog({ title: '공개 저장소 경고', message: `${info.fullName} 은(는) 공개(public) 저장소입니다.\n가계부 데이터가 누구에게나 보이게 됩니다. 그래도 연결할까요?`, ok: '그래도 연결', danger: true }))) {
        throw new Error('연결을 취소했습니다. private 저장소를 사용하세요.');
      }
      const n = store.data.txs.length, from = store.baseRepo, unsynced = unsyncedOf(store);
      const plan = connectPlan({ known: store.knowsRepo(conn), remoteHasData: info.hasData, localTxs: n, hadRepo: !!from, unsynced });
      const strategy = plan === 'merge' || plan === 'remote' ? plan : await askConnect({ plan, count: n, from, to: { ...conn, prefix: normPrefix(conn.prefix) }, unsynced });
      if (!strategy) throw new Error('연결을 취소했습니다');
      await store.connect(conn, strategy);
      offerToSaveToken(conn.owner, conn.token);
      toast(`${info.fullName}에 연결했습니다`);
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const unsynced = store.baseRepo ? unsyncedOf(store) : 0;
  return (
    <>
      <p className="mb-3">지금은 이 브라우저에만 저장되고 있어요. 가계부 데이터를 <b>private 저장소</b>에 JSON으로 저장하면 여러 기기에서 같이 쓰고, GitHub에서 직접 편집할 수도 있어요.</p>
      {/* 연결을 해제한 뒤에도 전에 연결한 저장소에 올리지 못한 변경이 남아 있으면 알린다 */}
      {unsynced > 0 && store.baseRepo && <p className="mb-3 rounded-[10px] bg-warn/15 px-3 py-2 text-[13.5px]">전에 연결한 {repoLabel(store.baseRepo)}에 아직 올리지 못한 변경 {num(unsynced)}건이 이 브라우저에 있어요. 같은 저장소에 다시 연결하면 올라가요.</p>}
      <ol className="mb-4 flex list-decimal flex-col gap-1 pl-5 text-[13.5px] text-ink-2">
        <li>GitHub에서 <b className="text-ink">private</b> 저장소를 만듭니다 (예: <code>account-book-data</code>).</li>
        <li><a href={TOKEN_URL} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-2">Fine-grained 토큰 만들기</a> → Repository access: <b className="text-ink">Only select repositories</b> → 위 저장소만 선택 → Permissions › Repository › <b className="text-ink">Contents: Read and write</b>.</li>
        <li>아래에 입력하고 연결합니다. 앱은 토큰을 이 브라우저에만 저장하고 api.github.com 외에는 보내지 않아요.</li>
        <li>브라우저가 비밀번호를 저장할지 물으면 저장해 두세요. 다른 기기에서도 토큰 칸을 누르면 채워져요. (공용 PC에서는 저장하지 마세요)</li>
      </ol>
      {/* 로그인 폼처럼: 소유자 = 아이디, 토큰 = 비밀번호 (브라우저의 비밀번호 관리자가 저장·채움) */}
      <form onSubmit={connect} noValidate>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="소유자 (GitHub 사용자명)"><Input name="username" autoComplete="username" value={f.owner} onValueChange={set('owner')} /></Field>
          <Field label="저장소 이름"><Input autoComplete="off" value={f.repo} onValueChange={set('repo')} /></Field>
          <Field label="브랜치"><Input autoComplete="off" value={f.branch} onValueChange={set('branch')} /></Field>
          <Field label="폴더 (선택)"><Input autoComplete="off" value={f.prefix} onValueChange={set('prefix')} placeholder="비우면 저장소 루트" /></Field>
          <Field
            label="토큰"
            className="sm:col-span-2"
            // github.io 는 계정의 모든 Pages 사이트가 한 출처(브라우저 저장 공간)를 같이 쓴다
            hint={pages ? `${host}의 다른 GitHub Pages 사이트도 이 브라우저에 저장된 토큰·데이터를 읽을 수 있어요. 전용 도메인을 권해요.` : undefined}
          >
            <Input type="password" name="token" value={f.token} onValueChange={set('token')} autoComplete="current-password" placeholder="github_pat_…" />
          </Field>
        </div>
        <FormError>{err}</FormError>
        <Button type="submit" variant="primary" icon="cloud" disabled={busy} className="mt-4">{busy ? '확인 중…' : '연결'}</Button>
      </form>
    </>
  );
}

/* ---------- 감춘 내역 ---------- */
/**
 * 암호 변경 창의 안내. GitHub 모드: 먼저 동기화하고, 새 암호를 저장소에 올려야 바뀐다.
 * 로컬 모드에서 전에 연결한 저장소(remembered)를 기억하면 먼저 다시 연결해 동기화해야 한다 (store.changePassword 가 거절한다)
 */
export function passwordChangeNote(mode: string, remembered: RepoId | null) {
  if (mode === 'github') return '먼저 동기화한 뒤 모든 감춘 내역을 새 암호로 다시 암호화해 저장소에 올려요. 올리지 못하면 암호를 바꾸지 않아요.';
  if (remembered) return `전에 연결한 ${repoLabel(remembered)}에 다시 연결해 동기화한 뒤 암호를 바꾸세요.\n연결을 해제한 동안 다른 기기가 올린 감춘 내역도 함께 새 암호로 다시 암호화해야 해요.`;
  return '모든 감춘 내역을 새 암호로 다시 암호화합니다.';
}

/**
 * 감춘 내역 암호 바꾸기. 바꾸지 못하면 창에 까닭을 보인다. 바꾸는 중에 창을 닫으면 끝난 뒤 결과를 알림으로:
 * 창이 닫히는 사이(애니메이션)에 끝난 것도. 바꿨는데 창이 그 값으로 닫히지 못했으면(이미 닫는 중) 알린다.
 * 실패는 창이 알려 주는 열림 여부(dialog.open)로 본다: 열린 창이 오류를 보였으면 다시 알리지 않는다
 */
export async function changeVaultPassword() {
  let last: Promise<void> | null = null; // 마지막으로 시작한 변경
  let shown = false; // 그 실패를 열린 창이 보였는지
  const pw = await askPassword({
    title: '새 암호',
    message: passwordChangeNote(dataStore.mode, dataStore.rememberedRepo),
    confirm: true,
    submit: '변경',
    onSubmit: async (p: string, dialog?: { open: () => boolean }) => {
      const run = dataStore.changePassword(p);
      last = run;
      shown = false;
      try {
        await run;
      } catch (e) {
        if (run === last) shown = dialog ? dialog.open() : true;
        throw e;
      }
    },
  });
  if (pw) { toast('암호를 변경했습니다'); return; }
  if (!last || shown) return;
  (last as Promise<void>).then(() => toast('암호를 변경했습니다'), (e) => toast((e as Error).message, 'error'));
}

function VaultSection() {
  const { store } = useStore();
  const v = store.vault;
  const busy = store.changingPassword; // 암호를 바꾸는 중: 끝날 때까지 금고를 바꾸는 일은 막는다 (잠그기는 된다)
  return (
    <Card id="vault">
      <CardHeader title="감춘 내역" icon="eyeOff" />
      <p className="mb-3 text-[13.5px]">
        감춘 내역은 목록·통계에 보이지 않고, 암호를 입력해야 확인할 수 있어요. 암호에서 브라우저가 키를 만들어(PBKDF2 60만 회 → AES-256-GCM) 분류·가게·내역·메모를 암호화합니다.
        코드나 저장소에는 암호가 저장되지 않으므로, <b>암호를 잊으면 감춘 내역은 복구할 수 없어요.</b>
      </p>
      {v ? (
        <>
          <KV rows={[
            ['상태', <span className="inline-flex items-center gap-1.5"><Icon name={store.unlocked ? 'unlock' : 'lock'} className="size-4" />{store.unlocked ? '잠금 해제됨' : '잠김'} · {num(store.hiddenCount)}건{busy && ' · 암호를 바꾸는 중…'}</span>],
            ['암호화 범위', v.sealAmounts ? '금액·결제수단까지 모두 (잠긴 동안 잔액에 반영 안 됨)' : '분류·가게·내역·메모·태그 (금액·결제수단은 잔액 계산을 위해 평문)'],
          ]} />
          <div className="flex flex-wrap gap-2">
            {store.unlocked
              ? <Button icon="lock" onClick={() => { store.lock(); toast('감춘 내역을 잠갔습니다'); }}>잠그기</Button>
              : <Button variant="primary" icon="unlock" onClick={() => unlock()}>{store.hold ? '새 암호로 잠금 해제' : '잠금 해제'}</Button>}
            <Button disabled={!store.unlocked || busy} onClick={() => changeVaultPassword()}>암호 변경</Button>
            <Button
              disabled={!store.unlocked || busy}
              onClick={async () => {
                const on = !v.sealAmounts;
                const ok = await confirmDialog({
                  title: on ? '금액까지 암호화' : '금액은 평문으로',
                  message: on
                    ? '감춘 내역의 금액·결제수단도 암호화합니다.\n잠긴 동안에는 감춘 내역이 잔액·카드대금 계산에서 빠집니다.'
                    : '감춘 내역의 금액·결제수단을 평문으로 두어, 잠긴 상태에서도 잔액·카드대금이 정확하게 계산되도록 합니다.\n(무엇을 샀는지는 계속 암호화됩니다)',
                  ok: '변경',
                });
                if (!ok) return;
                try { await store.setSealAmounts(on); toast('변경했습니다'); } catch (ex) { toast((ex as Error).message, 'error'); }
              }}
            >{v.sealAmounts ? '금액은 평문으로' : '금액까지 암호화'}</Button>
            <Button
              variant="ghost-danger"
              disabled={busy}
              onClick={async () => {
                const n = store.hiddenCount;
                if (!(await confirmDialog({ title: '감춘 내역 초기화', message: `감춘 내역 ${n}건을 모두 삭제하고 암호를 초기화합니다.\n되돌릴 수 없어요. (GitHub 커밋 기록에는 암호화된 상태로 남습니다)`, ok: `${n}건 삭제`, danger: true }))) return;
                try { store.resetVault(); } catch (ex) { toast((ex as Error).message, 'error'); return; }
                toast('감춘 내역을 초기화했습니다');
              }}
            >암호 분실 · 초기화</Button>
          </div>
        </>
      ) : <Button variant="primary" icon="lock" onClick={() => setupVault()}>암호 설정</Button>}
    </Card>
  );
}

/* ---------- 분류 ---------- */
function CategoriesSection() {
  const { store, version } = useStore();
  const [kind, setKind] = useState<Kind>('expense');
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of store.viewTxs()) if (t.cat) m.set(t.cat, (m.get(t.cat) || 0) + 1);
    return m;
  }, [version]);
  const cats = store.config[keyOf(kind)];
  // 이름으로 찾는다: 그사이 다른 기기에서 순서가 바뀌어도 누른 분류를 옮긴다
  const move = (name: string, dir: -1 | 1) => {
    store.updateConfig((c) => {
      const l = c[keyOf(kind)], i = l.findIndex((x) => x.name === name), j = i + dir;
      if (i >= 0 && j >= 0 && j < l.length) [l[i], l[j]] = [l[j], l[i]];
    }, '분류 순서 변경');
  };
  return (
    <Card id="cats">
      <CardHeader
        title="분류"
        sub="소분류 이름을 바꾸면 기존 거래도 함께 바뀝니다"
        actions={<Segmented size="sm" aria-label="분류 종류" value={kind} onChange={setKind} items={[{ value: 'expense', label: '지출' }, { value: 'income', label: '수입' }]} />}
      />
      <ul className="flex flex-col divide-y divide-line">
        {cats.map((cat, i) => (
          <li key={cat.name} className="flex gap-3 py-3">
            <button type="button" onClick={() => editMajor(kind, cat.name)} aria-label={`${cat.name} 편집`} className="cursor-pointer self-start">
              <Badge color={cat.color ?? 0}>{cat.icon || '·'}</Badge>
            </button>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <b className="font-semibold">{cat.name}</b>
                {cat.fixed && <Chip>고정 지출</Chip>}
                {cat.budget ? <Chip>월 예산 {won(cat.budget)}</Chip> : null}
                <span className="flex-1" />
                <IconButton icon="up" size="sm" label="위로" disabled={i === 0} onClick={() => move(cat.name, -1)} />
                <IconButton icon="down" size="sm" label="아래로" disabled={i === cats.length - 1} onClick={() => move(cat.name, 1)} />
                <IconButton icon="edit" size="sm" label="편집" onClick={() => editMajor(kind, cat.name)} />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {cat.subs.map((s) => (
                  <ChipButton key={s} onClick={() => editSub(kind, cat.name, s)}>{s}{counts.get(s) ? <small className="text-ink-3">{counts.get(s)}</small> : null}</ChipButton>
                ))}
                <ChipButton dashed onClick={() => editSub(kind, cat.name, null)}><Icon name="plus" className="size-3.5" />소분류</ChipButton>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <Button size="sm" icon="plus" className="mt-2" onClick={() => editMajor(kind, null)}>대분류 추가</Button>
    </Card>
  );
}

const COLORS = [1, 2, 3, 4, 5, 6, 7, 8, 0];
/** 대분류 편집. 번호가 아니라 이름으로 찾는다: 창을 연 사이 다른 기기에서 순서가 바뀌어도 다른 분류를 고치지 않게 */
function editMajor(kind: Kind, name: string | null) {
  return openOverlay((close) => <MajorDialog kind={kind} orig={name} close={close} />);
}
const GONE = '그사이 다른 곳에서 이 분류가 바뀌거나 지워졌어요. 창을 닫고 다시 여세요';
function MajorDialog({ kind, orig, close }: { kind: Kind; orig: string | null; close: () => void }) {
  const { store } = useStore();
  const key = keyOf(kind);
  const isNew = orig == null;
  const [fresh] = useState<Category>(() => ({ name: '', icon: '', color: COLORS.find((n) => !store.config[key].some((c) => c.color === n)) ?? 0, subs: [] }));
  const cat: Category = (isNew ? null : store.config[key].find((c) => c.name === orig)) ?? (isNew ? fresh : { name: orig, subs: [] });
  const [init] = useState(() => ({ name: cat.name, icon: cat.icon && cat.icon !== '·' ? cat.icon : '', color: cat.color ?? 0, budget: cat.budget ? String(cat.budget) : '', fixed: !!cat.fixed }));
  const [name, setName] = useState(init.name);
  const [icon, setIcon] = useState(init.icon);
  const [color, setColor] = useState(init.color);
  const [budget, setBudget] = useState(init.budget);
  const [fixed, setFixed] = useState(init.fixed);
  const [err, setErr] = useState('');
  const dirty = name !== init.name || icon !== init.icon || color !== init.color || budget !== init.budget || fixed !== init.fixed;
  const ref = useRef<HTMLInputElement>(null);
  const submit = () => {
    const n = name.trim();
    if (!n) { setErr('이름을 입력하세요'); return; }
    if (!isNew && !store.config[key].some((c) => c.name === orig)) { setErr(GONE); return; }
    if (store.config[key].some((c) => c.name === n && c.name !== orig)) { setErr('같은 이름의 대분류가 있습니다'); return; }
    const b = budget.trim() ? parseAmount(budget) : null;
    if (b && b.error != null) { setErr(`예산: ${b.error}`); return; }
    store.updateConfig((c) => {
      const at = isNew ? -1 : c[key].findIndex((x) => x.name === orig);
      const next: Category = at >= 0 ? c[key][at] : { name: n, subs: [] };
      next.name = n;
      next.icon = icon.trim() || '·';
      next.color = color;
      if (kind === 'expense') {
        if (b?.value) next.budget = b.value; else delete next.budget;
        if (fixed) next.fixed = true; else delete next.fixed;
      }
      if (at < 0) c[key].push(next);
    }, `분류 ${isNew ? '추가' : '수정'}: ${n}`);
    close();
  };
  const del = async () => {
    if (isNew) return;
    if (!(await confirmDialog({ title: '대분류 삭제', message: `'${cat.name}'과 소분류 ${cat.subs.length}개를 삭제할까요?\n해당 거래는 ‘미분류’로 보입니다 (거래 자체는 남아요).`, ok: '삭제', danger: true }))) return;
    store.updateConfig((c) => { c[key] = c[key].filter((x) => x.name !== orig); }, `분류 삭제: ${orig}`);
    close();
  };
  return (
    <Modal
      title={isNew ? '대분류 추가' : `${cat.name} 편집`}
      size="sm"
      initialFocus={ref}
      dirty={dirty}
      onSubmit={submit}
      footer={<>{!isNew && <Button variant="ghost-danger" icon="trash" onClick={del}>삭제</Button>}<span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">저장</Button></>}
    >
      <div className="flex flex-col gap-3">
        <Field label="이름"><Input ref={ref} value={name} onValueChange={setName} placeholder="예: 10. Pet" /></Field>
        <Field label="아이콘 (이모지 한 글자)"><Input value={icon} onValueChange={setIcon} maxLength={4} placeholder="🐶" /></Field>
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-semibold text-ink-2">색 (분류마다 고정)</legend>
          <div role="radiogroup" className="flex flex-wrap gap-2">
            {COLORS.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={n === color}
                aria-label={`색 ${n}`}
                onClick={() => setColor(n)}
                className={cn('size-8 cursor-pointer rounded-full ring-offset-2 ring-offset-surface transition-shadow', n === color && 'ring-2 ring-ink')}
                style={{ background: catColor(n) }}
              />
            ))}
          </div>
        </fieldset>
        {kind === 'expense' && (
          <>
            <Field label="월 예산 (선택)"><Input value={budget} onValueChange={setBudget} inputMode="decimal" placeholder="예: 500000" /></Field>
            <Checkbox checked={fixed} onCheckedChange={setFixed}>고정 지출로 집계 (대시보드 ‘고정 지출’)</Checkbox>
          </>
        )}
      </div>
      <FormError>{err}</FormError>
    </Modal>
  );
}

/** 소분류 편집 (major: 연 때의 대분류 이름, sub: 소분류 이름, 새로 만들면 null). 저장할 때 지금 설정에서 이름으로 다시 찾는다 */
function editSub(kind: Kind, major: string, sub: string | null) {
  return openOverlay((close) => <SubDialog kind={kind} major={major} sub={sub} close={close} />);
}
function SubDialog({ kind, major, sub, close }: { kind: Kind; major: string; sub: string | null; close: () => void }) {
  const { store } = useStore();
  const key = keyOf(kind);
  const cats = store.config[key];
  const isNew = sub == null;
  const old = sub ?? '';
  const used = useMemo(() => (old ? store.viewTxs().filter((t) => t.cat === old).length : 0), [old, store]);
  const allSubs = [...store.config.categories, ...store.config.incomeCategories].flatMap((c) => c.subs);
  const [name, setName] = useState(old);
  const [to, setTo] = useState(major);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const submit = async () => {
    const n = name.trim();
    if (!n) { setErr('이름을 입력하세요'); return; }
    const cur = store.config[key];
    // 대분류를 바꾸지 않았으면 지금 그 소분류가 든 대분류에 그대로 둔다 (그사이 다른 기기에서 옮겼어도)
    const stay = !isNew && to === major;
    if (!isNew && !cur.some((c) => c.subs.includes(old))) { setErr(GONE); return; }
    if (!stay && !cur.some((c) => c.name === to)) { setErr(GONE); return; }
    if (n !== old && allSubs.includes(n)) { setErr('이미 있는 소분류입니다 (소분류 이름은 겹칠 수 없어요)'); return; }
    store.updateConfig((c) => {
      // 지금 그 소분류가 든 대분류에서 빼고, 같은 대분류면 같은 자리에 다시 넣는다
      const from = isNew ? undefined : c[key].find((x) => x.subs.includes(old));
      const at = from ? from.subs.indexOf(old) : -1;
      if (from) from.subs = from.subs.filter((s) => s !== old);
      const dest = (stay && from) || c[key].find((x) => x.name === to)!;
      if (from === dest && at >= 0) dest.subs.splice(at, 0, n); else dest.subs.push(n);
      // 감춘 내역을 고치지 못하면(잠김·암호를 바꾸는 중: rewriteTxs 가 건너뛴다) 예전 이름을 새 이름으로 잇는다
      if (!isNew && n !== old && store.hiddenCount && (!store.unlocked || store.changingPassword)) c.catAliases = { ...(c.catAliases || {}), [old]: n };
    }, isNew ? `소분류 추가: ${n}` : `소분류 수정: ${old} → ${n}`);
    if (!isNew && n !== old) {
      const cnt = await store.rewriteTxs((t) => (t.cat === old ? { ...t, cat: n } : null), `분류 이름 변경 ${old} → ${n}`);
      toast(`이름을 바꾸고 거래 ${cnt}건에 반영했습니다`);
    }
    close();
  };
  const del = async () => {
    let target = '';
    if (used) {
      const pick = await openOverlay<string>((c2) => <MoveDialog old={old} used={used} others={allSubs.filter((s) => s !== old)} close={c2} />);
      if (pick === undefined) return;
      target = pick;
    } else if (!(await confirmDialog({ title: '삭제', message: `'${old}'${josa(old, '을/를')} 삭제할까요?`, ok: '삭제', danger: true }))) return;
    store.updateConfig((c) => { for (const m of c[key]) m.subs = m.subs.filter((s) => s !== old); }, `소분류 삭제: ${old}`);
    if (target) await store.rewriteTxs((t) => (t.cat === old ? { ...t, cat: target } : null), `분류 이동 ${old} → ${target}`);
    close();
  };
  return (
    <Modal
      title={isNew ? `${major}에 소분류 추가` : `소분류: ${old}`}
      size="sm"
      initialFocus={ref}
      dirty={name !== old || to !== major}
      onSubmit={submit}
      footer={<>{!isNew && <Button variant="ghost-danger" icon="trash" onClick={del}>삭제</Button>}<span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">저장</Button></>}
    >
      <div className="flex flex-col gap-3">
        <Field label="이름"><Input ref={ref} value={name} onValueChange={setName} /></Field>
        <Field label="대분류"><Select value={to} onChange={setTo} options={cats.map((c) => ({ value: c.name, label: c.name }))} /></Field>
        {!isNew && <p className="text-[13px] text-ink-2">이 분류의 거래 {num(used)}건{store.hiddenCount && !store.unlocked ? ' (감춘 내역 제외)' : ''}. 이름을 바꾸면 거래도 함께 바뀝니다.</p>}
      </div>
      <FormError>{err}</FormError>
    </Modal>
  );
}
function MoveDialog({ old, used, others, close }: { old: string; used: number; others: string[]; close: (v?: string) => void }) {
  const [to, setTo] = useState('');
  return (
    <Modal
      title={`'${old}' 삭제`}
      size="sm"
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button variant="danger" onClick={() => close(to)}>삭제</Button></>}
    >
      <p className="mb-3">이 분류를 쓰는 거래 {num(used)}건을 어떻게 할까요?</p>
      <Field label="다른 소분류로 옮기기">
        <Select value={to} onChange={setTo} options={[{ value: '', label: '옮기지 않음 (미분류로 표시)' }, ...others.map((s) => ({ value: s, label: s }))]} placeholder="옮기지 않음 (미분류로 표시)" />
      </Field>
    </Modal>
  );
}

/* ---------- 데이터 ---------- */
function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** 백업 내보내기. 아직 암호화되지 않은 감춘 내역(다른 도구가 쓴 것)이 있으면 먼저 잠금을 해제해 암호화하고 내보낸다 */
async function exportBackup() {
  const store = dataStore;
  const plain = store.data.txs.filter((t) => t.hidden && !t.enc).length;
  if (plain && store.vault && !store.unlocked && !(await unlock(`감춘 내역 ${num(plain)}건이 아직 암호화되지 않았어요. 잠금을 해제하면 암호화한 뒤 내보내요.`))) {
    const ok = await confirmDialog({ title: '백업 내보내기', message: `감춘 내역 ${num(plain)}건을 암호화하지 않은 채 내보낼까요?\n백업 파일에서 그 내역의 가게·내역·메모를 읽을 수 있어요.`, ok: '그대로 내보내기', danger: true });
    if (!ok) { toast('내보내기를 취소했습니다'); return; }
  }
  download(`account-book-backup-${todayStr().replace(/-/g, '')}.json`, JSON.stringify(store.exportBundle(), null, 1));
  const note = backupNote(store.data.txs);
  toast(note, note.includes('암호화되지 않은') ? 'warn' : 'info');
}

/** 감춘 내역을 빼고 다시 가져올 수 있는 오류 (금고 정보 없이 온 암호문 등) */
const SKIPPABLE = ['다른 암호로 암호화된 감춘 내역이 들어 있어 가져올 수 없습니다', '암호 정보(vault)가 없는 감춘 내역은 열 수 없어 가져올 수 없습니다'];
type ImportResult = Awaited<ReturnType<typeof dataStore.importBundle>>;

/**
 * 백업·변환 파일 가져오기. 평문 감춘 내역이 있으면 암호를 정하거나 잠금을 해제하고 다시 한다.
 * 감춘 내역이 다른 암호로 암호화되어 있으면(암호를 바꾸기 전의 백업) 백업할 때의 암호를 묻거나, 감춘 내역만 빼고 가져온다
 */
export async function importData(obj: unknown) {
  const store = dataStore;
  let opts: { skipHidden?: boolean } = {};
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      toast(importNote(await store.importBundle(obj, opts)));
      return;
    } catch (e) {
      if (e instanceof NeedVaultError) {
        const ok = store.vault
          ? await unlock(`가져올 파일에 감춘 내역 ${e.count}건이 있어요. 암호를 입력하면 암호화해서 저장합니다.`)
          : await setupVault(`가져올 파일에 감춘 내역 ${e.count}건이 있어요. 먼저 감춘 내역 암호를 정하세요.`);
        if (!ok) { toast('가져오기를 취소했습니다'); return; }
        continue;
      }
      const mismatch = e instanceof VaultMismatchError ? e : null;
      if (!mismatch && !SKIPPABLE.includes((e as Error).message)) { toast((e as Error).message, 'error'); return; }
      const r = await chooseForeign(obj, mismatch?.hidden ?? null, (e as Error).message);
      if (!r) { toast('가져오기를 취소했습니다'); return; }
      if (r === 'skip') { opts = { skipHidden: true }; continue; }
      toast(importNote(r));
      return;
    }
  }
}

/** 다른 암호의 감춘 내역: 고르기 → (백업할 때의 암호면) 잠금 해제 → 백업 암호로 가져오기. 암호 창을 닫으면 다시 고른다 */
async function chooseForeign(obj: unknown, hidden: number | null, message: string): Promise<ImportResult | 'skip' | undefined> {
  for (;;) {
    const pick = await openOverlay<'password' | 'skip'>((close) => <ForeignDialog hidden={hidden} message={message} close={close} />);
    if (pick !== 'password') return pick;
    // 백업의 감춘 내역을 지금 암호로 다시 봉인하므로 지금 금고가 열려 있어야 한다
    if (!dataStore.unlocked && !(await unlock('백업의 감춘 내역을 지금 암호로 다시 암호화하려면 먼저 잠금을 해제하세요.'))) continue;
    let res: ImportResult | undefined;
    const pw = await askPassword({
      title: '백업할 때의 암호',
      message: '이 백업을 내보낼 때 쓰던 감춘 내역 암호를 입력하세요. 그 내역을 지금 암호로 다시 암호화해서 가져와요.',
      submit: '가져오기',
      onSubmit: async (p) => { res = await dataStore.importBundle(obj, { password: p }); },
    });
    if (pw && res) return res;
  }
}
function ForeignDialog({ hidden, message, close }: { hidden: number | null; message: string; close: (v?: 'password' | 'skip') => void }) {
  const main = useRef<HTMLButtonElement>(null);
  const known = hidden != null; // 백업의 금고를 안다: 백업할 때의 암호로 열 수 있다
  return (
    <Modal
      title="다른 암호의 감춘 내역"
      size="sm"
      initialFocus={main}
      footer={(
        <>
          <span className="flex-1" />
          <Button onClick={() => close()}>취소</Button>
          <Button ref={known ? undefined : main} variant={known ? 'default' : 'primary'} onClick={() => close('skip')}>감춘 내역 빼고 가져오기</Button>
          {known && <Button ref={main} variant="primary" onClick={() => close('password')}>백업할 때의 암호 입력</Button>}
        </>
      )}
    >
      <p>{known ? `이 백업의 감춘 내역 ${num(hidden)}건은 지금과 다른 암호로 암호화되어 있어요 (암호를 바꾸기 전에 만든 백업 등).` : message}</p>
      <p className="mt-2 text-[13px] text-ink-2">
        {known ? '백업할 때의 암호를 입력하면 그 내역도 지금 암호로 다시 암호화해서 가져와요. 암호를 모르면 감춘 내역만 빼고 나머지를 가져올 수 있어요.' : '감춘 내역만 빼고 나머지를 가져올 수 있어요.'}
      </p>
    </Modal>
  );
}

async function importFile(file: File) {
  let obj: unknown;
  try { obj = JSON.parse(await file.text()); } catch (e) { toast(`JSON을 읽을 수 없습니다: ${(e as Error).message}`, 'error'); return; }
  await importData(obj);
}

function DataSection() {
  const { store } = useStore();
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <Card>
      <CardHeader title="데이터" icon="download" />
      <div className="flex flex-wrap gap-2">
        <Button icon="download" onClick={() => exportBackup()}>백업 내보내기</Button>
        <Button icon="upload" onClick={() => fileRef.current?.click()}>가져오기</Button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) importFile(file); }} />
        <Button icon="code" onClick={() => openOverlay((close) => <ConfigDialog close={close} />)}>config.json 직접 편집</Button>
        {store.mode !== 'demo' && !isFresh(store) && <DemoButton variant="ghost" />}
      </div>
      <p className="mt-3 text-[13px] text-ink-2">가져오기: 이 앱의 백업 파일 또는 <code>{'{"txs": [...]}'}</code> 형식. 같은 id 는 덮어쓰고, <code>"hidden": true</code> 인 평문 내역은 암호화해서 저장합니다.</p>
    </Card>
  );
}

function ConfigDialog({ close }: { close: () => void }) {
  const { store } = useStore();
  // 연 때의 설정(base): 저장할 때 그사이 받은 변경(다른 기기의 계좌 등)을 지우지 않고 편집한 곳만 얹는다
  const [base] = useState(() => store.config);
  const [initial] = useState(() => prettyJSON(base));
  const [text, setText] = useState(initial);
  const [err, setErr] = useState('');
  // 암호화된 감춘 내역이 있으면 스토어가 vault 를 지키므로(바꾸거나 지워도 그대로) 미리 알려 둔다
  const sealed = !!store.vault && store.data.txs.some((t) => t.hidden && t.enc);
  const submit = async () => {
    let obj: unknown;
    try { obj = JSON.parse(text); } catch (ex) { setErr(`JSON 오류: ${(ex as Error).message}`); return; }
    if (!isObj(obj)) { setErr('최상위는 객체({ })여야 합니다'); return; }
    const loss = configLoss(obj);
    if (loss.length && !(await confirmDialog({ title: '저장하면 바뀌는 것', message: `${loss.join('\n')}\n\n그래도 저장할까요?`, ok: '저장', danger: true }))) return;
    const moved = !same(store.config, base);
    store.replaceConfig(applyConfigEdit(base, normalizeConfig(obj), store.config));
    toast(moved ? '설정을 저장했습니다 (그사이 바뀐 설정과 합쳤어요)' : '설정을 저장했습니다');
    close();
  };
  return (
    <Modal
      title="config.json"
      size="xl"
      keepOnOutside
      dirty={text !== initial}
      onSubmit={submit}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">저장</Button></>}
    >
      <p className="mb-3 text-[13px] text-ink-2">
        분류·계좌·카드·포인트 설정 원본입니다. 앱이 모르는 키도 그대로 보존돼요.
        {sealed && ' 감춘 내역이 있는 동안 vault(감춘 내역 암호)는 고치거나 지워도 바뀌지 않아요. 암호는 위의 ‘감춘 내역’에서 바꾸세요.'}
      </p>
      <Textarea value={text} onChange={(e) => { setText(e.target.value); setErr(''); }} rows={22} spellCheck={false} aria-label="config.json" className="font-mono text-[12.5px]" />
      <FormError>{err}</FormError>
    </Modal>
  );
}

/* ---------- 화면 ---------- */
function ThemeSection() {
  const ui = useUI();
  return (
    <Card>
      <CardHeader title="화면" icon="settings" />
      <Segmented<Theme>
        aria-label="테마"
        value={ui.theme || 'system'}
        onChange={(v) => setUI({ theme: v })}
        items={[{ value: 'system', label: '시스템' }, { value: 'light', label: '라이트' }, { value: 'dark', label: '다크' }]}
      />
    </Card>
  );
}
