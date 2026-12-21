// 설정: GitHub 데이터 저장소 연결, 감춘 내역 암호, 분류 관리, 백업/가져오기, 원본 JSON 편집, 화면
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { won, num, todayStr } from '../../lib/util.ts';
import { parseAmount } from '../../lib/expr.ts';
import { prettyJSON, normalizeConfig } from '../../lib/model.ts';
import { store as dataStore, NeedVaultError } from '../../lib/store.ts';
import { makeDemo, DEMO_PASSWORD } from '../../lib/demo.ts';
import type { Category } from '../../lib/types.ts';
import { useStore, useUI, setUI, go, type Theme } from '../../state/hooks.ts';
import { unlock, setupVault } from '../../actions.ts';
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
type Kind = 'expense' | 'income';
const keyOf = (kind: Kind) => (kind === 'income' ? 'incomeCategories' : 'categories') as 'categories' | 'incomeCategories';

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
  return (
    <Card id="sync">
      <CardHeader title="데이터 저장소" icon="cloud" />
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
            st.message ? ['메시지', <span className="text-crit-ink">{st.message}</span>] : null,
          ]} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon="refresh" onClick={() => store.sync()}>지금 동기화</Button>
            <Button render={<a href={`https://github.com/${c.owner}/${c.repo}`} target="_blank" rel="noopener noreferrer" />} nativeButton={false}>GitHub에서 보기</Button>
            <Button
              variant="ghost-danger"
              onClick={async () => {
                if (!(await confirmDialog({ title: '연결 해제', message: '이 브라우저에서 GitHub 연결(토큰)을 지웁니다.\n데이터는 저장소와 이 브라우저 캐시에 그대로 남아요.', ok: '연결 해제' }))) return;
                store.disconnect();
                toast('연결을 해제했습니다');
              }}
            >연결 해제</Button>
          </div>
        </>
      ) : <ConnectForm />}
    </Card>
  );
}

function ConnectForm() {
  const { store } = useStore();
  const c = store.conn;
  const host = location.hostname;
  const [f, setF] = useState({
    owner: c?.owner || (host.endsWith('.github.io') ? host.split('.')[0] : ''),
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
      let strategy: 'merge' | 'remote' = 'merge';
      if (info.hasData) {
        strategy = 'remote';
        if (store.data.txs.length) {
          const merge = await confirmDialog({ title: '이 기기의 데이터', message: `저장소에 이미 데이터가 있어요.\n이 브라우저에 있는 ${store.data.txs.length}건을 저장소 데이터에 합칠까요?\n(취소하면 저장소 데이터만 사용합니다)`, ok: '합치기', cancel: '저장소 데이터만' });
          strategy = merge ? 'merge' : 'remote';
        }
      }
      await store.connect(conn, strategy);
      toast(`${info.fullName}에 연결했습니다`);
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="mb-3">지금은 이 브라우저에만 저장되고 있어요. 가계부 데이터를 <b>private 저장소</b>에 JSON으로 저장하면 여러 기기에서 같이 쓰고, GitHub에서 직접 편집할 수도 있어요.</p>
      <ol className="mb-4 flex list-decimal flex-col gap-1 pl-5 text-[13.5px] text-ink-2">
        <li>GitHub에서 <b className="text-ink">private</b> 저장소를 만듭니다 (예: <code>account-book-data</code>).</li>
        <li><a href={TOKEN_URL} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-2">Fine-grained 토큰 만들기</a> → Repository access: <b className="text-ink">Only select repositories</b> → 위 저장소만 선택 → Permissions › Repository › <b className="text-ink">Contents: Read and write</b>.</li>
        <li>아래에 입력하고 연결합니다. 토큰은 이 브라우저에만 저장되고 api.github.com 외에는 보내지 않아요.</li>
      </ol>
      <form onSubmit={connect} autoComplete="off" noValidate>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="소유자 (GitHub 사용자명)"><Input value={f.owner} onValueChange={set('owner')} /></Field>
          <Field label="저장소 이름"><Input value={f.repo} onValueChange={set('repo')} /></Field>
          <Field label="브랜치"><Input value={f.branch} onValueChange={set('branch')} /></Field>
          <Field label="폴더 (선택)"><Input value={f.prefix} onValueChange={set('prefix')} placeholder="비우면 저장소 루트" /></Field>
          <Field label="토큰" className="sm:col-span-2"><Input type="password" value={f.token} onValueChange={set('token')} autoComplete="off" placeholder="github_pat_…" /></Field>
        </div>
        <FormError>{err}</FormError>
        <Button type="submit" variant="primary" icon="cloud" disabled={busy} className="mt-4">{busy ? '확인 중…' : '연결'}</Button>
      </form>
    </>
  );
}

/* ---------- 감춘 내역 ---------- */
function VaultSection() {
  const { store } = useStore();
  const v = store.vault;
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
            ['상태', <span className="inline-flex items-center gap-1.5"><Icon name={store.unlocked ? 'unlock' : 'lock'} className="size-4" />{store.unlocked ? '잠금 해제됨' : '잠김'} · {num(store.hiddenCount)}건</span>],
            ['암호화 범위', v.sealAmounts ? '금액·결제수단까지 모두 (잠긴 동안 잔액에 반영 안 됨)' : '분류·가게·내역·메모·태그 (금액·결제수단은 잔액 계산을 위해 평문)'],
          ]} />
          <div className="flex flex-wrap gap-2">
            {store.unlocked
              ? <Button icon="lock" onClick={() => { store.lock(); toast('감춘 내역을 잠갔습니다'); }}>잠그기</Button>
              : <Button variant="primary" icon="unlock" onClick={() => unlock()}>잠금 해제</Button>}
            <Button
              disabled={!store.unlocked}
              onClick={async () => {
                const pw = await askPassword({ title: '새 암호', message: '모든 감춘 내역을 새 암호로 다시 암호화합니다.', confirm: true, submit: '변경', onSubmit: (p) => store.changePassword(p) });
                if (pw) toast('암호를 변경했습니다');
              }}
            >암호 변경</Button>
            <Button
              disabled={!store.unlocked}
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
              onClick={async () => {
                const n = store.hiddenCount;
                if (!(await confirmDialog({ title: '감춘 내역 초기화', message: `감춘 내역 ${n}건을 모두 삭제하고 암호를 초기화합니다.\n되돌릴 수 없어요. (GitHub 커밋 기록에는 암호화된 상태로 남습니다)`, ok: `${n}건 삭제`, danger: true }))) return;
                store.resetVault();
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
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    store.updateConfig((c) => { const l = c[keyOf(kind)]; [l[i], l[j]] = [l[j], l[i]]; }, '분류 순서 변경');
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
            <button type="button" onClick={() => editMajor(kind, i)} aria-label={`${cat.name} 편집`} className="cursor-pointer self-start">
              <Badge color={cat.color ?? 0}>{cat.icon || '·'}</Badge>
            </button>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <b className="font-semibold">{cat.name}</b>
                {cat.fixed && <Chip>고정 지출</Chip>}
                {cat.budget ? <Chip>월 예산 {won(cat.budget)}</Chip> : null}
                <span className="flex-1" />
                <IconButton icon="up" size="sm" label="위로" disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton icon="down" size="sm" label="아래로" disabled={i === cats.length - 1} onClick={() => move(i, 1)} />
                <IconButton icon="edit" size="sm" label="편집" onClick={() => editMajor(kind, i)} />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {cat.subs.map((s, j) => (
                  <ChipButton key={s} onClick={() => editSub(kind, i, j)}>{s}{counts.get(s) ? <small className="text-ink-3">{counts.get(s)}</small> : null}</ChipButton>
                ))}
                <ChipButton dashed onClick={() => editSub(kind, i, null)}><Icon name="plus" className="size-3.5" />소분류</ChipButton>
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
function editMajor(kind: Kind, i: number | null) {
  return openOverlay((close) => <MajorDialog kind={kind} i={i} close={close} />);
}
function MajorDialog({ kind, i, close }: { kind: Kind; i: number | null; close: () => void }) {
  const { store } = useStore();
  const key = keyOf(kind);
  const isNew = i == null;
  const cat: Category = isNew
    ? { name: '', icon: '', color: COLORS.find((n) => !store.config[key].some((c) => c.color === n)) ?? 0, subs: [] }
    : store.config[key][i];
  const [name, setName] = useState(cat.name);
  const [icon, setIcon] = useState(cat.icon && cat.icon !== '·' ? cat.icon : '');
  const [color, setColor] = useState(cat.color ?? 0);
  const [budget, setBudget] = useState(cat.budget ? String(cat.budget) : '');
  const [fixed, setFixed] = useState(!!cat.fixed);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const submit = () => {
    const n = name.trim();
    if (!n) { setErr('이름을 입력하세요'); return; }
    if (store.config[key].some((c, j) => c.name === n && j !== i)) { setErr('같은 이름의 대분류가 있습니다'); return; }
    const b = budget.trim() ? parseAmount(budget) : null;
    if (b && b.error != null) { setErr(`예산: ${b.error}`); return; }
    store.updateConfig((c) => {
      const next: Category = isNew ? { name: n, subs: [] } : c[key][i!];
      next.name = n;
      next.icon = icon.trim() || '·';
      next.color = color;
      if (kind === 'expense') {
        if (b?.value) next.budget = b.value; else delete next.budget;
        if (fixed) next.fixed = true; else delete next.fixed;
      }
      if (isNew) c[key].push(next);
    }, `분류 ${isNew ? '추가' : '수정'}: ${n}`);
    close();
  };
  const del = async () => {
    if (isNew) return;
    if (!(await confirmDialog({ title: '대분류 삭제', message: `'${cat.name}'과 소분류 ${cat.subs.length}개를 삭제할까요?\n해당 거래는 ‘미분류’로 보입니다 (거래 자체는 남아요).`, ok: '삭제', danger: true }))) return;
    store.updateConfig((c) => { c[key].splice(i!, 1); }, `분류 삭제: ${cat.name}`);
    close();
  };
  return (
    <Modal
      title={isNew ? '대분류 추가' : `${cat.name} 편집`}
      size="sm"
      initialFocus={ref}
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

function editSub(kind: Kind, i: number, j: number | null) {
  return openOverlay((close) => <SubDialog kind={kind} i={i} j={j} close={close} />);
}
function SubDialog({ kind, i, j, close }: { kind: Kind; i: number; j: number | null; close: () => void }) {
  const { store } = useStore();
  const key = keyOf(kind);
  const cats = store.config[key];
  const isNew = j == null;
  const old = isNew ? '' : cats[i].subs[j];
  const used = useMemo(() => (old ? store.viewTxs().filter((t) => t.cat === old).length : 0), [old, store]);
  const allSubs = [...store.config.categories, ...store.config.incomeCategories].flatMap((c) => c.subs);
  const [name, setName] = useState(old);
  const [to, setTo] = useState(String(i));
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const submit = async () => {
    const n = name.trim();
    const dest = +to;
    if (!n) { setErr('이름을 입력하세요'); return; }
    if (n !== old && allSubs.includes(n)) { setErr('이미 있는 소분류입니다 (소분류 이름은 겹칠 수 없어요)'); return; }
    store.updateConfig((c) => {
      if (!isNew) c[key][i].subs = c[key][i].subs.filter((s) => s !== old);
      const list = c[key][dest].subs;
      if (!isNew && dest === i) list.splice(j!, 0, n); else list.push(n);
      if (!isNew && n !== old && store.hiddenCount && !store.unlocked) c.catAliases = { ...(c.catAliases || {}), [old]: n };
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
    } else if (!(await confirmDialog({ title: '삭제', message: `'${old}'을(를) 삭제할까요?`, ok: '삭제', danger: true }))) return;
    store.updateConfig((c) => { c[key][i].subs = c[key][i].subs.filter((s) => s !== old); }, `소분류 삭제: ${old}`);
    if (target) await store.rewriteTxs((t) => (t.cat === old ? { ...t, cat: target } : null), `분류 이동 ${old} → ${target}`);
    close();
  };
  return (
    <Modal
      title={isNew ? `${cats[i].name}에 소분류 추가` : `소분류: ${old}`}
      size="sm"
      initialFocus={ref}
      onSubmit={submit}
      footer={<>{!isNew && <Button variant="ghost-danger" icon="trash" onClick={del}>삭제</Button>}<span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">저장</Button></>}
    >
      <div className="flex flex-col gap-3">
        <Field label="이름"><Input ref={ref} value={name} onValueChange={setName} /></Field>
        <Field label="대분류"><Select value={to} onChange={setTo} options={cats.map((c, k) => ({ value: String(k), label: c.name }))} /></Field>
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

async function importFile(file: File) {
  const store = dataStore;
  let obj: unknown;
  try { obj = JSON.parse(await file.text()); } catch (e) { toast(`JSON을 읽을 수 없습니다: ${(e as Error).message}`, 'error'); return; }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await store.importBundle(obj);
      toast(`${num(r.count)}건을 가져왔습니다${r.hidden ? ` (감춘 내역 ${r.hidden}건 암호화)` : ''}`);
      return;
    } catch (e) {
      if (!(e instanceof NeedVaultError)) { toast((e as Error).message, 'error'); return; }
      const ok = store.vault
        ? await unlock(`가져올 파일에 감춘 내역 ${e.count}건이 있어요. 암호를 입력하면 암호화해서 저장합니다.`)
        : await setupVault(`가져올 파일에 감춘 내역 ${e.count}건이 있어요. 먼저 감춘 내역 암호를 정하세요.`);
      if (!ok) { toast('가져오기를 취소했습니다'); return; }
    }
  }
}

function DataSection() {
  const { store } = useStore();
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <Card>
      <CardHeader title="데이터" icon="download" />
      <div className="flex flex-wrap gap-2">
        <Button icon="download" onClick={() => {
          download(`account-book-backup-${todayStr().replace(/-/g, '')}.json`, JSON.stringify(store.exportBundle(), null, 1));
          toast('백업 파일을 내려받았습니다 (감춘 내역은 암호화된 상태)');
        }}>백업 내보내기</Button>
        <Button icon="upload" onClick={() => fileRef.current?.click()}>가져오기</Button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) importFile(file); }} />
        <Button icon="code" onClick={() => openOverlay((close) => <ConfigDialog close={close} />)}>config.json 직접 편집</Button>
        {store.mode !== 'demo' && (
          <Button variant="ghost" onClick={async () => {
            const ds = await makeDemo();
            store.enterDemo(ds);
            setUI({ month: todayStr().slice(0, 7) });
            go('#/dashboard');
            toast(`데모 모드입니다 · 감춘 내역 암호: ${DEMO_PASSWORD}`);
          }}>데모 데이터로 둘러보기</Button>
        )}
      </div>
      <p className="mt-3 text-[13px] text-ink-2">가져오기: 이 앱의 백업 파일 또는 <code>{'{"txs": [...]}'}</code> 형식. 같은 id 는 덮어쓰고, <code>"hidden": true</code> 인 평문 내역은 암호화해서 저장합니다.</p>
    </Card>
  );
}

function ConfigDialog({ close }: { close: () => void }) {
  const { store } = useStore();
  const [text, setText] = useState(() => prettyJSON(store.config));
  const [err, setErr] = useState('');
  const submit = () => {
    let obj: unknown;
    try { obj = JSON.parse(text); } catch (ex) { setErr(`JSON 오류: ${(ex as Error).message}`); return; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { setErr('최상위는 객체({ })여야 합니다'); return; }
    store.replaceConfig(normalizeConfig(obj));
    toast('설정을 저장했습니다');
    close();
  };
  return (
    <Modal
      title="config.json"
      size="xl"
      keepOnOutside
      onSubmit={submit}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">저장</Button></>}
    >
      <p className="mb-3 text-[13px] text-ink-2">분류·계좌·카드·포인트 설정 원본입니다. 앱이 모르는 키도 그대로 보존돼요. (vault 항목은 감춘 내역 복호화에 필요하니 지우지 마세요)</p>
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
