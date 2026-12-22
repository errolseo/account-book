// 자산 대화상자: 계좌 상세(잔액 추이·변동 내역), 잔액 설정, 청구서 상세, 계좌·포인트 편집, 카드·결제수단 편집
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { won, num, sum, fmtMD, nowStr, readDateText, randomId, same, josa } from '../../lib/util.ts';
import { parseAmount } from '../../lib/expr.ts';
import { ACCOUNT_KINDS, CARD_KINDS } from '../../lib/model.ts';
import { cycleText, getAccount, type HistoryEntry, type LedgerEvent, type Statement, type StatementStatus } from '../../lib/ledger.ts';
import { fmtUnits, fmtUnitsSigned, unitOf } from '../../lib/format.ts';
import { store } from '../../lib/store.ts';
import type { Account, Card, Config, Entity, Tx } from '../../lib/types.ts';
import { useData, go } from '../../state/hooks.ts';
import { editTx, newTx } from '../../actions.ts';
import { openOverlay } from '../../components/ui/overlay.tsx';
import { Modal, FormError, confirmDialog } from '../../components/ui/Modal.tsx';
import { Button, IconButton } from '../../components/ui/Button.tsx';
import { Field, FieldGroup, Input } from '../../components/ui/Field.tsx';
import { Select } from '../../components/ui/Select.tsx';
import { Chip } from '../../components/ui/Chip.tsx';
import { toast } from '../../components/ui/Toast.tsx';
import { cn } from '../../components/ui/cn.ts';
import { LineChart } from '../../components/charts.tsx';
import { TxRow } from '../../components/tx.tsx';
import { Icon } from '../../components/Icon.tsx';
import { accountOptions, methodGroups } from '../../components/options.ts';
import { billNote, billPreset, payNote, soonOf, stmtPays } from './view.ts';
import { clashMessage, countRefs, dependents, earnRefs, keepOldName, nameClash, removeEntity, restoreEntity, takenKeys, type Removed } from './entity.ts';

/* ---------- 공용 조각 ---------- */
export const STATUS: Record<StatementStatus, [string, string]> = {
  paid: ['출금 완료', 'text-good-ink [background:color-mix(in_srgb,var(--good)_14%,var(--surface))]'],
  billed: ['청구 확정', 'text-ink [background:color-mix(in_srgb,var(--warn)_26%,var(--surface))]'],
  open: ['이용 중', 'bg-accent-wash text-accent-ink'],
};
export function StatusPill({ status, label }: { status: StatementStatus; label?: string }) {
  return <span className={cn('inline-flex h-[22px] items-center rounded-full px-2 text-xs font-semibold whitespace-nowrap', STATUS[status][1])}>{label ?? STATUS[status][0]}</span>;
}
export function Stat({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-[12px] bg-surface-2 px-3.5 py-3">
      <span className="text-[12.5px] text-ink-2">{label}</span>
      <b className="num truncate text-[18px] font-bold tracking-[-0.02em]">{value}</b>
      {sub && <small className="text-[12px] text-ink-2">{sub}</small>}
    </div>
  );
}
const Stats = ({ children }: { children: ReactNode }) => <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">{children}</div>;
/** '가 · 나' — 줄이 모자라면 · 에서만 넘긴다 */
export const Parts = ({ list }: { list: string[] }) => <>{list.map((x, i) => <span key={i}>{i > 0 && '\u00a0· '}<span className="whitespace-nowrap">{x}</span></span>)}</>;

/* ---------- 청구서 상세 ---------- */
export function openStatement(cardId: string, key: string) {
  return openOverlay((close) => <StatementDialog cardId={cardId} stmtKey={key} close={close} />);
}
function StatementDialog({ cardId, stmtKey, close }: { cardId: string; stmtKey: string; close: () => void }) {
  useData();
  const cfg = store.config;
  const cs = store.ledger.cards.get(cardId);
  const s = cs?.statements.find((x) => x.key === stmtKey);
  if (!cs || !s) return <Modal title="청구서">이 청구서를 찾을 수 없습니다.</Modal>;
  const view = new Set(store.viewTxs().map((t) => t.id));
  const visible = s.items.filter((i) => view.has(i.tx.id));
  const hiddenItems = s.items.filter((i) => !view.has(i.tx.id));
  const pays = s.payments.filter((p) => view.has(p.tx.id));
  const hiddenPays = s.payments.filter((p) => !view.has(p.tx.id));
  const open = (t: Tx) => { close(); editTx(t); };
  const bill = () => {
    close();
    const opts = { type: 'bill', preset: billPreset(cardId, s) };
    if (s.overrideTx) editTx(s.overrideTx, opts); else newTx(opts);
  };
  return (
    <Modal
      title={`${cs.card.name} · ${s.due} 결제`}
      size="lg"
      footer={<><Button icon="receipt" onClick={bill}>{s.override != null ? '실제 청구액 수정' : '실제 청구액 입력'}</Button><span className="flex-1" /><Button variant="primary" onClick={() => close()}>닫기</Button></>}
    >
      <Stats>
        <Stat label="이용기간" value={s.start ? `${fmtMD(s.start)} ~ ${fmtMD(s.close!)}` : '—'} sub={s.start ? `${s.start.slice(0, 4)}년` : undefined} />
        <Stat label={s.override != null ? '실제 청구액' : '청구 금액'} value={won(s.total)} sub={billNote(s).length ? <Parts list={billNote(s)} /> : undefined} />
        <Stat label="상태" value={<StatusPill status={s.status} label={stmtPays(s).settled ? '결제 기록' : undefined} />} sub={payNote(s) || undefined} />
      </Stats>
      <ul className="flex flex-col">
        {visible.map((i, k) => (
          <TxRow key={`${i.tx.id}:${k}`} cfg={cfg} t={i.tx} showDate onOpen={open} extra={i.inst ? <Chip tone="outline">할부 {i.inst[0]}/{i.inst[1]} · 이번 청구 {won(i.amount)}</Chip> : undefined} />
        ))}
        {hiddenItems.length > 0 && <HiddenLine n={hiddenItems.length} amount={sum(hiddenItems, (i) => i.amount)} />}
      </ul>
      {s.payments.length > 0 && (
        <>
          <h3 className="mt-3 border-t border-line px-2.5 pt-3 pb-1 text-[13px] font-semibold text-ink-2">선결제·결제 기록</h3>
          <ul className="flex flex-col">
            {pays.map((p, k) => (
              <TxRow
                key={`${p.tx.id}:${k}`}
                cfg={cfg}
                t={p.tx}
                showDate
                onOpen={open}
                extra={<Chip tone="outline">{p.settle ? '결제 기록' : '선결제'}{Math.abs(p.amount - (Number(p.tx.amount) || 0)) > 0.5 && ` · 이번 청구 ${won(p.amount)}`}</Chip>}
              />
            ))}
            {hiddenPays.length > 0 && <HiddenLine n={hiddenPays.length} amount={sum(hiddenPays, (p) => p.amount)} />}
          </ul>
        </>
      )}
    </Modal>
  );
}

const HiddenLine = ({ n, amount }: { n: number; amount: number }) => (
  <li className="flex items-center gap-1.5 px-2.5 py-2 text-[13px] text-ink-2"><Icon name="eyeOff" className="size-4" />감춘 내역 {n}건 · {won(amount)}</li>
);

/* ---------- 계좌·포인트 상세 ---------- */
export function openAccountDetail(id: string) {
  if (!getAccount(store.config, id)) return;
  return openOverlay((close) => <AccountDetail id={id} close={close} />);
}
function historyLabel(a: Account, h: HistoryEntry, view: Set<string>): ReactNode {
  if (h.stmt) return <><Icon name="card" className="mr-1 inline size-4 align-[-3px]" />{h.stmt.card.name} 결제 <span className="text-[12.5px] text-ink-2">{h.stmt.start ? `(${fmtMD(h.stmt.start)}~${fmtMD(h.stmt.close!)})` : ''}</span></>;
  if (h.anchor != null) return <><Icon name="scale" className="mr-1 inline size-4 align-[-3px]" />잔액 설정{!h.firstAnchor && <span className="text-[12.5px] text-ink-2"> (계산값과 차이 {fmtUnitsSigned(a, h.delta)})</span>}</>;
  if (h.tx && !view.has(h.tx.id)) return <span className="text-ink-2"><Icon name="eyeOff" className="mr-1 inline size-4 align-[-3px]" />감춘 내역</span>;
  const t = h.tx || ({} as Partial<Tx>);
  return <>{t.store && <b className="font-semibold">{t.store} </b>}{t.item || t.memo || (t.type === 'transfer' ? '이체' : t.type === 'income' ? '수입' : t.type === 'point' ? (h.delta > 0 ? '적립' : '사용·소멸') : '')}</>;
}
/** 잔액 설정 시각: 날짜만 적은 잔액(그날 마감)은 '12-20 마감' */
const atText = (e: Pick<LedgerEvent, 'at' | 'eod'>, from = 0) => (e.eod ? `${e.at.slice(from, 10)} 마감` : e.at.slice(from, 16));

function AccountDetail({ id, close }: { id: string; close: () => void }) {
  const { version } = useData();
  const a = getAccount(store.config, id);
  const L = store.ledger;
  const s = L.accounts.get(id);
  const view = useMemo(() => new Set(store.viewTxs().map((t) => t.id)), [version]);
  if (!a || !s) return <Modal title="계좌">이 계좌를 찾을 수 없습니다.</Modal>;
  const isPt = a.kind === 'point';
  // 잔액을 모르는 계좌(잔액 설정 없음): 잔액·추이 대신 기록된 변동만. 포인트는 0에서 시작한 것으로 본다
  const unknown = !isPt && !s.anchored;
  const firstAnchor = s.anchored ? s.history.findIndex((h) => h.anchor != null) : -1;
  const hist = firstAnchor >= 0 ? s.history.slice(firstAnchor) : s.history;
  const soon = soonOf(s, L.horizon);
  const points = hist.slice(-400).map((h) => ({
    at: h.at,
    value: h.balance,
    label: h.stmt ? `${h.stmt.card.name} 결제` : h.anchor != null ? '잔액 설정' : h.tx && view.has(h.tx.id) ? h.tx.store || h.tx.item || h.tx.memo || '' : '감춘 내역',
  }));
  const rows = [...hist].reverse().slice(0, 300);
  const then = (fn: () => void) => () => { close(); fn(); };
  return (
    <Modal title={<span className="flex items-center gap-2">{a.name}<small className="text-[13px] font-medium text-ink-2">{ACCOUNT_KINDS[a.kind] || ''}</small></span>} size="xl">
      <Stats>
        <Stat
          label="현재 잔액"
          value={unknown ? <span className="text-ink-3">잔액 미설정</span> : fmtUnits(a, s.current)}
          sub={s.lastAnchor ? `${atText(s.lastAnchor)} ${s.lastAnchor.eod ? '잔액' : '설정'} 기준` : unknown ? `기록된 변동 ${fmtUnitsSigned(a, s.recorded)}` : '잔액 미설정'}
        />
        {isPt ? (
          <>
            <Stat label="예정 변동" value={fmtUnitsSigned(a, s.projected - s.current)} sub={`${s.upcoming.length}건`} />
            <Stat label={(Number(a.rate) || 1) !== 1 ? '가치' : '예상 잔액'} value={(Number(a.rate) || 1) !== 1 ? won(s.current * (Number(a.rate) || 1)) : fmtUnits(a, s.projected)} />
          </>
        ) : (
          <>
            {/* 잔액을 모르면 잔액 대신 예정 변동만 */}
            <Stat
              label="예상 잔액"
              value={unknown ? '—' : fmtUnits(a, s.soon)}
              sub={!soon.length ? '한 달 안 예정 없음' : `${fmtMD(L.horizon)}까지 ${unknown ? fmtUnitsSigned(a, s.soon - s.current) : `예정 ${soon.length}건 반영`}`}
            />
            <Stat
              label="예정 반영 후"
              value={unknown ? '—' : fmtUnits(a, s.projected)}
              sub={!s.upcoming.length ? '예정 없음' : `할부 포함 전체 ${unknown ? fmtUnitsSigned(a, s.projected - s.current) : `예정 ${s.upcoming.length}건 반영`}`}
            />
          </>
        )}
      </Stats>
      {!unknown && <LineChart points={points} now={L.now} fmt={(v) => fmtUnits(a, v)} />}
      <div className="my-4 flex flex-wrap gap-2">
        <Button variant="primary" icon="scale" onClick={then(() => setBalance(a.id))}>잔액 설정</Button>
        {isPt && <Button icon="star" onClick={then(() => newTx({ type: 'point', preset: { type: 'point', account: a.id } }))}>적립·사용 기록</Button>}
        <Button icon="edit" onClick={then(() => editAccount(a))}>편집</Button>
        <Button icon="list" onClick={then(() => go(`#/tx?acc=${encodeURIComponent(a.id)}&all=1`))}>관련 내역</Button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[14px]">
          <thead>
            <tr className="text-[12.5px] text-ink-2">
              <th className="border-b border-line px-2 py-2 text-left font-semibold">일시</th>
              <th className="border-b border-line px-2 py-2 text-left font-semibold">내용</th>
              <th className="border-b border-line px-2 py-2 text-right font-semibold">변동</th>
              {!unknown && <th className="border-b border-line px-2 py-2 text-right font-semibold">잔액</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((h, i) => {
              const future = h.at > L.now;
              const tx = h.tx && view.has(h.tx.id) ? h.tx : null;
              return (
                <tr
                  key={i}
                  tabIndex={tx ? 0 : undefined}
                  onClick={tx ? then(() => editTx(tx)) : undefined}
                  onKeyDown={tx ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); close(); editTx(tx); } } : undefined}
                  className={cn('border-b border-line/70 last:border-0', tx && 'cursor-pointer hover:bg-surface-2', future && 'text-ink-2')}
                >
                  <td className="num px-2 py-1.5 text-[13px] whitespace-nowrap">{h.stmt ? h.at.slice(2, 10) : atText(h, 2)}{future && <span className="ml-1.5 rounded-full bg-accent-wash px-1.5 py-px text-[11px] font-semibold text-accent-ink">예정</span>}</td>
                  <td className="px-2 py-1.5">{historyLabel(a, h, view)}</td>
                  <td className={cn('num px-2 py-1.5 text-right whitespace-nowrap', h.delta > 0 && 'text-good-ink')}>{h.anchor != null && h.firstAnchor ? '' : fmtUnitsSigned(a, h.delta)}</td>
                  {!unknown && <td className="num px-2 py-1.5 text-right whitespace-nowrap">{fmtUnits(a, h.balance)}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && <p className="py-4 text-[13px] text-ink-2">아직 변동 내역이 없습니다.</p>}
      </div>
    </Modal>
  );
}

/* ---------- 잔액 설정 ---------- */
/** 지금 시각의 실제 잔액 입력 → balance 문서 */
export function setBalance(accountId: string) {
  const a = getAccount(store.config, accountId);
  if (!a) return;
  return openOverlay((close) => <BalanceDialog a={a} close={close} />);
}
function BalanceDialog({ a, close }: { a: Account; close: () => void }) {
  const s = store.ledger.accounts.get(a.id);
  // 기준 시각은 24시간제 글자 'YYYY-MM-DD HH:MM' (브라우저의 날짜 칸은 오전·오후로 나뉘어 고치기 불편)
  const [init] = useState(() => ({ bal: s?.anchored ? String(Math.round(s.current)) : '', at: nowStr() }));
  const [bal, setBal] = useState(init.bal);
  const [at, setAt] = useState(init.at);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const submit = async () => {
    const p = parseAmount(bal);
    if (p.error != null) { setErr(p.error); return; }
    // 시트의 날짜 칸과 같이 읽는다 ('어제 21:00', '12-20 9:05', '15:30' 도). 시각까지 있어야 그 시각의 잔액
    // (비우거나 날짜만이면 저장하지 않는다: 날짜 없는 잔액은 장부가 건너뛴다)
    const date = readDateText(at);
    if (!date || date.length < 16) { setErr('기준 시각을 날짜와 시각까지 적어 주세요 (예: 2026-12-22 14:30)'); return; }
    try {
      await store.saveTx({ type: 'balance', date, account: a.id, balance: p.value });
    } catch (e) { setErr((e as Error).message); return; }
    toast(`${a.name} 잔액을 설정했습니다`);
    close();
  };
  return (
    <Modal
      title={`${a.name} 잔액 설정`}
      size="sm"
      initialFocus={ref}
      dirty={bal !== init.bal || at !== init.at}
      onSubmit={submit}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">저장</Button></>}
    >
      <p className="mb-3 text-[13px] text-ink-2">은행 앱 등에서 확인한 <b className="text-ink">지금 이 시각</b>의 실제 잔액을 입력하세요. 이후 기록되는 거래로 잔액이 계산되고, 카드대금은 결제일에 자동으로 빠집니다.</p>
      <div className="flex flex-col gap-3">
        <Field label={`현재 잔액 (${unitOf(a)})`}><Input ref={ref} inputMode="decimal" value={bal} onValueChange={setBal} placeholder="0" onFocus={(e) => e.currentTarget.select()} /></Field>
        <Field label="기준 시각"><Input value={at} onValueChange={setAt} placeholder="2026-12-22 14:30" autoComplete="off" spellCheck={false} className="num" /></Field>
      </div>
      {s?.anchored && <p className="mt-3 text-[13px] text-ink-2">앱이 계산한 현재 잔액: {fmtUnits(a, s.current)}</p>}
      <FormError>{err}</FormError>
    </Modal>
  );
}

/* ---------- 계좌·포인트 편집 ---------- */
function suggestId(name: string, cfg: Config) {
  let base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20);
  if (!base) base = 'a' + randomId(5);
  const taken = takenKeys(cfg); // id 뿐 아니라 이름·별칭과도 겹치지 않게 (장부는 id 를 먼저 찾는다)
  let id = base, n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}
/**
 * 새 계좌·카드의 id 와 새 이름(또는 바꾼 이름)이 다른 계좌·카드의 id·이름·별칭과 겹치면 그 까닭.
 * 겹치면 이름으로 적은 기록(가져오기·붙여넣기 등)이 다른 쪽에 붙는다. 이름을 그대로 두면 보지 않는다 (예전 데이터 편집은 막지 않게)
 */
function entityError(cfg: Config, self: { id: string; name: string } | null, id: string, name: string) {
  if (!self) {
    if (/\s/.test(id)) return 'ID에는 공백을 쓸 수 없습니다';
    const e = nameClash(cfg, id, null);
    if (e) return String(e.id) === id ? '이미 있는 ID입니다' : `ID ‘${id}’${josa(id, '은/는')} ${e.name}의 이름·별칭과 같아서 쓸 수 없어요`;
  }
  if (!self || self.name !== name) {
    const e = nameClash(cfg, name, self?.id ?? null);
    if (e) return clashMessage(e, name);
  }
  return '';
}
/** 지울 계좌·카드를 가리키는 거래 수: 이름·별칭으로 적은 것, 잠금 해제한 감춘 내역까지 */
const refsTo = (id: string) => countRefs(store.config, store.ledgerTxs(), id);
const pctStr = (r: unknown) => (Number(r) ? String(+(Number(r) * 100).toFixed(4)) : '');
/** '신용카드 B, 체크카드' (넷 이상이면 '… 외 N개') */
const nameList = (l: readonly { name: string }[]) => (l.length > 3 ? `${l.slice(0, 3).map((x) => x.name).join(', ')} 외 ${l.length - 3}개` : l.map((x) => x.name).join(', '));

/** 계좌·카드를 지우고(그것에서 돈이 나가던 카드는 to 로 옮기거나 비우고) 되돌리기 알림을 띄운다 */
function removeWithUndo(list: 'accounts' | 'cards', ent: Entity, to: string) {
  const what = list === 'accounts' ? '계좌' : '카드';
  let removed = null as Removed | null;
  store.updateConfig((c) => { removed = removeEntity(c, list, ent.id, to); }, `${what} 삭제: ${ent.name}`);
  const r = removed;
  if (!r) return;
  toast(`${ent.name}${josa(ent.name, '을/를')} 삭제했습니다`, 'info', {
    action: { label: '되돌리기', fn: () => store.updateConfig((c) => restoreEntity(c, list, r), `${what} 삭제 되돌리기: ${ent.name}`) },
  });
}

/**
 * 계좌 삭제 확인: 그 계좌를 참조하는 거래 수와, 그 계좌에서 돈이 나가는 카드·간편결제(다른 계좌로 옮길 수 있게).
 * 닫힐 때 옮길 계좌 id ('' = 옮기지 않고 비우기), 취소면 undefined
 */
function DeleteAccountDialog({ acc, close }: { acc: Account; close: (to?: string) => void }) {
  const [snap] = useState(() => {
    const cfg = store.config;
    const others = accountOptions(cfg, { includePoints: acc.kind === 'point' }).filter((o) => o.value !== acc.id);
    const earn = earnRefs(cfg, acc.id).filter((r, i, all) => all.findIndex((x) => x.list === r.list && x.id === r.id) === i);
    return { n: refsTo(acc.id), deps: dependents(cfg, acc.id), others, earn };
  });
  const [to, setTo] = useState('');
  const okRef = useRef<HTMLButtonElement>(null);
  const { n, deps, others, earn } = snap;
  const none = '옮기지 않음 (출금 계좌 미지정)';
  return (
    <Modal
      title="삭제"
      size="sm"
      initialFocus={okRef}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button ref={okRef} variant="danger" onClick={() => close(to)}>삭제</Button></>}
    >
      <div className="whitespace-pre-line">{`'${acc.name}'${josa(acc.name, '을/를')} 삭제할까요?`}{n > 0 && `\n이 계좌를 참조하는 거래 ${num(n)}건은 남지만 잔액 계산에서 빠집니다.`}</div>
      {deps.length > 0 && (
        <>
          <p className="mt-3 rounded-[10px] bg-warn/15 px-3 py-2 text-[13.5px]">{nameList(deps)}{josa(nameList(deps), '은/는')} 이 계좌에서 돈이 나가요. 다른 계좌로 옮기지 않으면 출금 계좌가 비게 돼요.</p>
          {others.length > 0 && (
            <Field label="옮길 계좌" className="mt-3">
              <Select value={to} onChange={setTo} options={[{ value: '', label: none }, ...others]} placeholder={none} />
            </Field>
          )}
        </>
      )}
      {earn.length > 0 && <p className="mt-3 text-[13.5px]">{nameList(earn)}에 있는 이 포인트의 적립 규칙도 함께 지워요.</p>}
      <p className="mt-3 text-[13px] text-ink-2">삭제한 뒤 알림의 ‘되돌리기’로 되살릴 수 있어요.</p>
    </Modal>
  );
}
const kindOptions = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }));

export function editAccount(acc: Account | null = null, { kind = 'bank' } = {}) {
  return openOverlay((close) => <AccountForm acc={acc} initKind={kind} close={close} />);
}
function AccountForm({ acc, initKind, close }: { acc: Account | null; initKind: string; close: () => void }) {
  const [init] = useState(() => ({
    name: acc?.name || '', kind: String(acc?.kind || initKind), id: acc?.id || '', bal: '',
    unit: acc?.unit || 'P', rate: String(acc?.rate ?? 1), stores: (acc?.stores || []).join(', '), storeRate: pctStr(acc?.storeRate), memo: acc?.memo || '',
  }));
  const [f, setF] = useState(init);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const isPt = f.kind === 'point';
  const submit = async () => {
    const name = f.name.trim();
    if (!name) { setErr('이름을 입력하세요'); return; }
    const cfg = store.config; // 창을 연 뒤에 바뀐 설정으로 본다
    const id = acc ? acc.id : f.id.trim() || suggestId(name, cfg);
    const bad = entityError(cfg, acc, id, name);
    if (bad) { setErr(bad); return; }
    // 처음 잔액은 계좌를 만들기 전에 읽는다 (읽지 못하면 아무것도 만들지 않고 알린다)
    let opening: number | null = null;
    if (!acc && f.bal.trim()) {
      const p = parseAmount(f.bal);
      if (p.error != null) { setErr(`현재 잔액: ${p.error}`); return; }
      opening = p.value;
    }
    const next: Account = keepOldName(acc, { ...(acc || {}), id, name, kind: f.kind }); // 예전 이름은 별칭으로
    for (const k of ['unit', 'rate', 'stores', 'storeRate', 'memo']) delete next[k];
    if (f.memo.trim()) next.memo = f.memo.trim();
    if (isPt) {
      next.unit = f.unit.trim() || 'P';
      const r = parseFloat(f.rate);
      if (Number.isFinite(r) && r !== 1) next.rate = r;
      const stores = f.stores.split(',').map((s) => s.trim()).filter(Boolean);
      if (stores.length) next.stores = stores;
      const sr = parseFloat(f.storeRate);
      if (Number.isFinite(sr) && sr > 0) next.storeRate = sr / 100;
    }
    store.updateConfig((c) => {
      const i = c.accounts.findIndex((x) => x.id === id);
      if (i >= 0) c.accounts[i] = next; else c.accounts.push(next);
    }, `${acc ? '계좌 수정' : '계좌 추가'}: ${name}`);
    if (opening != null) {
      try {
        await store.saveTx({ type: 'balance', date: nowStr(), account: id, balance: opening });
      } catch (e) {
        toast(`${name}${josa(name, '을/를')} 만들었지만 잔액을 저장하지 못했습니다: ${(e as Error).message}`, 'error');
        close();
        return;
      }
    }
    toast('저장했습니다');
    close();
  };
  const del = async () => {
    if (!acc) return;
    const to = await openOverlay<string>((done) => <DeleteAccountDialog acc={acc} close={done} />);
    if (to == null) return;
    removeWithUndo('accounts', acc, to);
    close();
  };
  return (
    <Modal
      title={acc ? `${acc.name} 편집` : isPt ? '포인트 추가' : '계좌 추가'}
      initialFocus={ref}
      onSubmit={submit}
      keepOnOutside
      dirty={!same(f, init)}
      footer={<>{acc && <Button variant="ghost-danger" icon="trash" onClick={del}>삭제</Button>}<span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">저장</Button></>}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="이름"><Input ref={ref} value={f.name} onValueChange={set('name')} placeholder={isPt ? '예: 네이버페이 포인트' : '예: 주거래 통장'} /></Field>
        <Field label="종류"><Select value={f.kind} onChange={set('kind')} options={kindOptions(ACCOUNT_KINDS)} /></Field>
        <Field label={`ID ${acc ? '(변경 불가)' : '(JSON에서 참조하는 이름)'}`}><Input value={f.id} onValueChange={set('id')} readOnly={!!acc} placeholder="자동" /></Field>
        {!acc && <Field label="현재 잔액 (선택)"><Input value={f.bal} onValueChange={set('bal')} inputMode="decimal" placeholder="지금 잔액" /></Field>}
        {isPt && (
          <>
            <Field label="단위"><Input value={f.unit} onValueChange={set('unit')} placeholder="P, 마일, 원" /></Field>
            <Field label="1단위 가치 (원)"><Input value={f.rate} onValueChange={set('rate')} inputMode="decimal" /></Field>
            <Field label="자동 적립 가게 (쉼표로 구분)"><Input value={f.stores} onValueChange={set('stores')} placeholder="CU, GS25" /></Field>
            <Field label="가게 적립률 (%)"><Input value={f.storeRate} onValueChange={set('storeRate')} inputMode="decimal" placeholder="1" /></Field>
          </>
        )}
        <Field label="메모" className="sm:col-span-2"><Input value={f.memo} onValueChange={set('memo')} placeholder={isPt ? '유효기간, 전환 조건 등' : '계좌번호 끝자리 등'} /></Field>
      </div>
      <FormError>{err}</FormError>
    </Modal>
  );
}

/* ---------- 카드·결제수단 편집 ---------- */
export function editCard(card: Card | null = null, { kind = 'credit' } = {}) {
  return openOverlay((close) => <CardForm card={card} initKind={kind} close={close} />);
}
const OFFSETS = [{ value: '1', label: '마감 다음 달' }, { value: '0', label: '마감한 달' }, { value: '2', label: '마감 2개월 후' }];
function CardForm({ card, initKind, close }: { card: Card | null; initKind: string; close: () => void }) {
  const cfg = store.config;
  const [init] = useState(() => ({
    name: card?.name || '', kind: String(card?.kind || initKind || 'credit'), id: card?.id || '',
    via: card?.via || '', account: card?.account || '',
    payDay: String(card?.payDay ?? 14), closeDay: String(card?.closeDay ?? 31), payMonthOffset: String(card?.payMonthOffset ?? 1),
    memo: card?.memo || '',
  }));
  const [f, setF] = useState(init);
  const [earn0] = useState<Array<{ pt: string; rate: string }>>(() => Object.entries(card?.earn || {}).map(([pt, r]) => ({ pt, rate: pctStr(r) })));
  const [earn, setEarn] = useState(earn0);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const pts = cfg.accounts.filter((a) => a.kind === 'point');
  const clampDay = (v: string, d: number) => Math.min(31, Math.max(1, parseInt(v, 10) || d));
  const cycle = cycleText({ id: '', name: '', kind: 'credit', payDay: clampDay(f.payDay, 14), closeDay: clampDay(f.closeDay, 31), payMonthOffset: +f.payMonthOffset });
  const submit = () => {
    const name = f.name.trim();
    if (!name) { setErr('이름을 입력하세요'); return; }
    const now = store.config; // 창을 연 뒤에 바뀐 설정으로 본다
    const id = card ? card.id : f.id.trim() || suggestId(name, now);
    const bad = entityError(now, card, id, name);
    if (bad) { setErr(bad); return; }
    if (f.kind === 'pay' && f.via === id) { setErr('자기 자신을 연결할 수 없습니다'); return; }
    const next: Card = keepOldName(card, { ...(card || {}), id, name, kind: f.kind }); // 예전 이름은 별칭으로
    for (const k of ['account', 'via', 'payDay', 'closeDay', 'payMonthOffset', 'earn', 'memo']) delete next[k];
    if (f.kind === 'pay') { if (f.via) next.via = f.via; } else if (f.account) next.account = f.account;
    if (f.kind === 'credit') {
      next.payDay = clampDay(f.payDay, 14);
      next.closeDay = clampDay(f.closeDay, 31);
      next.payMonthOffset = +f.payMonthOffset;
    }
    const e: Record<string, number> = {};
    for (const r of earn) {
      const v = parseFloat(r.rate);
      if (r.pt && Number.isFinite(v) && v > 0) e[r.pt] = v / 100;
    }
    if (Object.keys(e).length) next.earn = e;
    if (f.memo.trim()) next.memo = f.memo.trim();
    store.updateConfig((c) => {
      const i = c.cards.findIndex((x) => x.id === id);
      if (i >= 0) c.cards[i] = next; else c.cards.push(next);
    }, `${card ? '카드 수정' : '카드 추가'}: ${name}`);
    toast('저장했습니다');
    close();
  };
  const del = async () => {
    if (!card) return;
    const n = refsTo(card.id);
    const deps = dependents(store.config, card.id);
    const message = [
      `'${card.name}'${josa(card.name, '을/를')} 삭제할까요?`,
      n ? `이 수단을 쓴 거래 ${num(n)}건은 남지만 출금 계산에서 빠집니다.` : '',
      deps.length ? `${nameList(deps)}${josa(nameList(deps), '은/는')} 이 카드로 결제해요. 삭제하면 실제 결제수단이 비게 돼요.` : '',
    ].filter(Boolean).join('\n');
    if (!(await confirmDialog({ title: '삭제', message, ok: '삭제', danger: true }))) return;
    removeWithUndo('cards', card, '');
    close();
  };
  return (
    <Modal
      title={card ? `${card.name} 편집` : '카드·결제수단 추가'}
      initialFocus={ref}
      onSubmit={submit}
      keepOnOutside
      dirty={!same(f, init) || !same(earn, earn0)}
      footer={<>{card && <Button variant="ghost-danger" icon="trash" onClick={del}>삭제</Button>}<span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">저장</Button></>}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="이름"><Input ref={ref} value={f.name} onValueChange={set('name')} placeholder={f.kind === 'pay' ? '예: 네이버페이 (현대카드)' : '예: 현대카드 M'} /></Field>
        <Field label="종류"><Select value={f.kind} onChange={set('kind')} options={kindOptions(CARD_KINDS)} /></Field>
        <Field label={`ID ${card ? '(변경 불가)' : '(JSON에서 참조하는 이름)'}`}><Input value={f.id} onValueChange={set('id')} readOnly={!!card} placeholder="자동" /></Field>
        {f.kind === 'pay'
          ? <Field label="실제 결제수단" hint="간편결제로 결제하면 여기서 고른 카드/계좌에서 실제로 빠져나갑니다. 간편결제 자체 적립은 아래에 입력하세요."><Select value={f.via} onChange={set('via')} groups={methodGroups(cfg)} placeholder="연결된 카드·계좌·포인트" /></Field>
          : <Field label={f.kind === 'debit' ? '연결 계좌' : '결제(출금) 계좌'}><Select value={f.account} onChange={set('account')} options={accountOptions(cfg)} placeholder="계좌 선택" /></Field>}
        {f.kind === 'credit' && (
          <>
            <Field label="결제일"><Input type="number" min={1} max={31} value={f.payDay} onValueChange={set('payDay')} /></Field>
            <Field label="이용기간 마감일 (31 = 말일)"><Input type="number" min={1} max={31} value={f.closeDay} onValueChange={set('closeDay')} /></Field>
            <Field label="마감 후 결제 시점"><Select value={f.payMonthOffset} onChange={set('payMonthOffset')} options={OFFSETS} /></Field>
            <p className="self-end pb-2 text-[13px] text-ink-2">{cycle}</p>
          </>
        )}
        <FieldGroup legend="결제 시 적립 규칙" className="sm:col-span-2">
          {pts.length ? (
            <>
              {earn.map((r, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,1fr)_6rem_auto_auto] items-center gap-2">
                  <Select value={r.pt} onChange={(v) => setEarn((l) => l.map((x, j) => (j === i ? { ...x, pt: v } : x)))} options={accountOptions(cfg, { kind: 'point' })} placeholder="포인트" />
                  <Input value={r.rate} onValueChange={(v) => setEarn((l) => l.map((x, j) => (j === i ? { ...x, rate: v } : x)))} inputMode="decimal" aria-label="적립률 %" className="text-right" />
                  <span className="text-ink-2">%</span>
                  <IconButton icon="x" label="적립 규칙 삭제" size="sm" onClick={() => setEarn((l) => l.filter((_, j) => j !== i))} />
                </div>
              ))}
              <Button variant="link" icon="plus" className="self-start" onClick={() => setEarn((l) => [...l, { pt: '', rate: '1' }])}>적립 규칙 추가</Button>
              <p className="text-xs text-ink-2">예: 1% → 1만원 결제 시 100P. 마일리지는 1,000원당 1마일이면 0.1%</p>
            </>
          ) : <p className="text-[13px] text-ink-2">자산 화면에서 포인트를 먼저 추가하면 적립 규칙을 정할 수 있어요.</p>}
        </FieldGroup>
        <Field label="메모" className="sm:col-span-2"><Input value={f.memo} onValueChange={set('memo')} placeholder="혜택, 실적 조건 등" /></Field>
      </div>
      <FormError>{err}</FormError>
    </Modal>
  );
}

export function editEntity(id: string) {
  const cfg = store.config;
  const card = cfg.cards.find((x) => x.id === id);
  if (card) return editCard(card);
  const acc = cfg.accounts.find((x) => x.id === id);
  if (acc) return editAccount(acc);
}

export type { Statement };
