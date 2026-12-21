// 자산: 계좌·현금과 포인트를 한 화면에서. 순자산 요약 → 계좌·포인트 목록(나란히) → 카드 청구 → 결제 흐름 → 이달 포인트 내역
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { won, num, sum, pad, daysInYm, fmtMonth, fmtMD, dday, compact } from '../../lib/util.ts';
import { ACCOUNT_KINDS, CARD_KINDS } from '../../lib/model.ts';
import { resolve, cycleText, getAccount, type CardState, type HistoryEntry } from '../../lib/ledger.ts';
import { pointFlows, type PointFlow } from '../../lib/analytics.ts';
import { fmtUnits, fmtUnitsSigned } from '../../lib/format.ts';
import type { Account, Config, Tx } from '../../lib/types.ts';
import { useStore, useUI, useRoute } from '../../state/hooks.ts';
import { editTx, newTx, openAccount } from '../../actions.ts';
import { Card, CardHeader, Empty } from '../../components/ui/Card.tsx';
import { Button, IconButton } from '../../components/ui/Button.tsx';
import { Disclosure } from '../../components/ui/Disclosure.tsx';
import { cn } from '../../components/ui/cn.ts';
import { Tip } from '../../components/ui/Tip.tsx';
import { SegBar } from '../../components/charts.tsx';
import { Table } from '../../components/ChartCard.tsx';
import { Badge, EntityIcon } from '../../components/tx.tsx';
import { Icon } from '../../components/Icon.tsx';
import { editAccount, editCard, editEntity, openStatement, StatusPill, STATUS } from './dialogs.tsx';
import { upcomingLabel } from './AccountCard.tsx';

export function Assets() {
  const { store, version } = useStore();
  const ui = useUI();
  const { params } = useRoute();
  const cfg = store.config, L = store.ledger;
  const ym = ui.month;

  const d = useMemo(() => {
    const accs = cfg.accounts.filter((a) => a.kind !== 'point');
    const states = accs.map((a) => L.accounts.get(a.id)!).filter(Boolean);
    const cardStates = cfg.cards.filter((c) => (c.kind || 'credit') === 'credit').map((c) => L.cards.get(c.id)!).filter(Boolean);
    const from = `${ym}-01`, to = `${ym}-${pad(daysInYm(ym))}`;
    const flows = pointFlows(cfg, L, { from, to });
    const cash = sum(states, (s) => s.current);
    const projected = sum(states, (s) => s.projected);
    const outstanding = sum(cardStates, (c) => c.outstanding);
    const ptValue = sum(flows, (f) => (f.state?.current || 0) * f.rate);
    return { accs, states, cardStates, flows, from, to, cash, projected, outstanding, ptValue };
  }, [version, ym]);

  // 예전 포인트 화면 링크(#/points, #/assets?focus=points) → 포인트 목록으로 스크롤
  const focus = params.get('focus') || (location.hash.startsWith('#/points') ? 'points' : '');
  useEffect(() => {
    if (focus) document.getElementById(`assets-${focus}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [focus]);

  const empty = !cfg.accounts.length && !cfg.cards.length;
  return (
    <div className="flex flex-col gap-4">
      <NetWorth cash={d.cash} ptValue={d.ptValue} outstanding={d.outstanding} projected={d.projected} states={d.states} flows={d.flows} />
      {empty && (
        <Card>
          <Empty action={<><Button variant="primary" icon="plus" onClick={() => editAccount()}>계좌 추가</Button><Button icon="plus" onClick={() => editCard()}>카드·결제수단</Button><Button icon="star" onClick={() => editAccount(null, { kind: 'point' })}>포인트 추가</Button></>}>
            계좌·카드·포인트를 등록하면 카드 결제분이 언제 어느 계좌에서 빠져나가는지, 포인트가 얼마나 쌓였는지 한 화면에서 볼 수 있어요.
          </Empty>
        </Card>
      )}
      {!empty && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <AccountsCard accs={d.accs} cfg={cfg} />
          <PointsCard flows={d.flows} cfg={cfg} ym={ym} />
        </div>
      )}
      {!empty && <CardsCard cardStates={d.cardStates} cfg={cfg} today={L.today} />}
      {!empty && <ChainsCard cfg={cfg} />}
      {d.flows.length > 0 && <PointHistory flows={d.flows} from={d.from} to={d.to} ym={ym} now={L.now} />}
    </div>
  );
}

/* ---------- 순자산 요약 ---------- */
function NetWorth({ cash, ptValue, outstanding, projected, states, flows }: {
  cash: number; ptValue: number; outstanding: number; projected: number;
  states: Array<{ account: Account; current: number }>; flows: PointFlow[];
}) {
  const net = cash + ptValue - outstanding;
  const parts = [
    ...states.filter((s) => s.current > 0).map((s, i) => ({ name: s.account.name, value: s.current, color: (i % 7) + 1 })),
    ...(ptValue > 0 ? [{ name: `포인트 ${flows.length}개`, value: ptValue, color: 7 }] : []),
  ];
  const stat = (label: string, value: ReactNode, sub: string, tone?: string) => (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[12.5px] text-ink-2">{label}</span>
      <b className={cn('num truncate text-[17px] font-bold tracking-[-0.02em]', tone)}>{value}</b>
      <small className="truncate text-[12px] text-ink-3">{sub}</small>
    </div>
  );
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
        <div className="min-w-0">
          <span className="text-[14px] font-semibold text-ink-2">순자산</span>
          <div className="num text-[32px] leading-tight font-extrabold tracking-[-0.03em] sm:text-[36px]">{num(net)}<span className="ml-0.5 text-[20px] font-bold">원</span></div>
        </div>
        <span className="pb-1.5 text-[12.5px] text-ink-3">계좌 + 포인트 가치 − 카드 미결제</span>
      </div>
      {parts.length > 0 && <SegBar parts={parts} label="자산 구성" className="h-2.5" />}
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-line pt-4 sm:grid-cols-4">
        {stat('계좌·현금', won(cash), `${states.length}개`)}
        {stat('포인트 가치', won(ptValue), `${flows.length}개 · 원 환산`)}
        {stat('카드 미결제', outstanding ? `−${won(outstanding)}` : won(0), '결제일이 남은 청구·이용분', outstanding ? 'text-crit-ink' : undefined)}
        {stat('예정 반영 후', won(projected), '계좌 · 예정 출금·입금 반영')}
      </div>
    </Card>
  );
}

/* ---------- 계좌·현금 / 포인트 목록 ---------- */
function Row({ ent, title, sub, value, valueSub, tone, onClick }: { ent: Account; title: string; sub: ReactNode; value: ReactNode; valueSub?: ReactNode; tone?: 'crit'; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className={cn('grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-[11px] px-2 py-2.5 text-left transition-colors hover:bg-surface-2', tone === 'crit' && 'bg-crit/5')}>
        <Badge size="sm" color="neutral"><EntityIcon ent={ent} className="size-[18px]" /></Badge>
        <span className="flex min-w-0 flex-col">
          <b className="truncate font-semibold">{title}</b>
          <small className="truncate text-[12.5px] text-ink-2">{sub}</small>
        </span>
        <span className="flex min-w-0 flex-col items-end">
          <b className="num text-[15.5px] font-bold whitespace-nowrap">{value}</b>
          {valueSub && <small className="num text-[12.5px] whitespace-nowrap text-ink-2">{valueSub}</small>}
        </span>
      </button>
    </li>
  );
}

function upcomingTip(ups: HistoryEntry[]) {
  return { t: '예정 변동', r: ups.slice(0, 8).map((u): [string, string] => [`${u.delta > 0 ? '+' : '−'}${num(Math.abs(u.delta))}`, `${fmtMD(u.at)} ${upcomingLabel(u)}`]) };
}

function AccountsCard({ accs, cfg }: { accs: Account[]; cfg: Config }) {
  const { store } = useStore();
  const L = store.ledger;
  const total = sum(accs, (a) => L.accounts.get(a.id)?.current || 0);
  return (
    <Card id="assets-accounts">
      <CardHeader title="계좌·현금" icon="wallet" sub={accs.length ? won(total) : undefined} actions={<Button size="sm" icon="plus" onClick={() => editAccount()}>계좌</Button>} />
      {accs.length ? (
        <ul className="-mx-2 flex flex-col">
          {accs.map((a) => {
            const s = L.accounts.get(a.id)!;
            const known = s.anchored || s.history.length > 0;
            const ups = s.upcoming.filter((u) => Math.abs(u.delta) > 0.5);
            const change = s.projected - s.current;
            const short = s.projected < 0;
            const valueSub = !known ? undefined : ups.length
              ? <Tip content={upcomingTip(ups)}><span className={cn('inline-flex items-center gap-1', short && 'font-semibold text-crit-ink')}>{short && <Icon name="alert" className="size-3.5" />}예정 {change > 0 ? '+' : change < 0 ? '−' : ''}{compact(Math.abs(change))} → {won(s.projected)}</span></Tip>
              : '예정 없음';
            return (
              <Row
                key={a.id}
                ent={a}
                title={a.name}
                sub={<>{ACCOUNT_KINDS[a.kind] || a.kind}{!s.anchored && <span className="text-ink-3"> · 잔액 미설정</span>}{a.memo && <span className="text-ink-3"> · {a.memo}</span>}</>}
                value={known ? won(s.current) : <span className="text-ink-3">—</span>}
                valueSub={valueSub}
                tone={short ? 'crit' : undefined}
                onClick={() => openAccount(a.id)}
              />
            );
          })}
        </ul>
      ) : <p className="text-[14px] text-ink-2">계좌를 추가하고 현재 잔액을 입력하세요.</p>}
      {cfg.accounts.some((a) => a.kind !== 'point' && !L.accounts.get(a.id)?.anchored) && (
        <p className="mt-2 flex items-center gap-1 text-[12.5px] text-ink-2"><Icon name="info" className="size-3.5" />잔액 미설정 계좌는 눌러서 지금 잔액을 입력하세요</p>
      )}
    </Card>
  );
}

function rulesOf(cfg: Config, a: Account) {
  const out: string[] = [];
  for (const c of cfg.cards) if (c.earn && c.earn[a.id]) out.push(`${c.name} ${+(c.earn[a.id] * 100).toFixed(3)}%`);
  if (a.stores?.length && a.storeRate) out.push(`${a.stores.join('·')}에서 ${+(a.storeRate * 100).toFixed(3)}%`);
  return out;
}

function PointsCard({ flows, cfg, ym }: { flows: PointFlow[]; cfg: Config; ym: string }) {
  const total = sum(flows, (f) => (f.state?.current || 0) * f.rate);
  const earned = sum(flows, (f) => f.earned * f.rate), used = sum(flows, (f) => f.used * f.rate);
  return (
    <Card id="assets-points">
      <CardHeader
        title="포인트"
        icon="point"
        sub={flows.length ? `≈ ${won(total)}` : undefined}
        actions={(
          <>
            {flows.length > 0 && <Button size="sm" icon="star" onClick={() => newTx({ type: 'point', preset: { type: 'point' } })}>기록</Button>}
            <Button size="sm" icon="plus" onClick={() => editAccount(null, { kind: 'point' })}>포인트</Button>
          </>
        )}
      />
      {flows.length ? (
        <>
          <ul className="-mx-2 flex flex-col">
            {flows.map((f) => {
              const a = f.account, cur = f.state?.current || 0;
              const rules = rulesOf(cfg, a);
              const showWon = f.rate !== 1 || (a.unit && a.unit !== '원' && a.unit !== 'P');
              return (
                <Row
                  key={a.id}
                  ent={a}
                  title={a.name}
                  sub={rules.length ? `자동 적립: ${rules.join(', ')}` : a.memo || '자동 적립 규칙 없음'}
                  value={fmtUnits(a, cur)}
                  valueSub={(
                    <>
                      {showWon && <>≈ {won(cur * f.rate)} · </>}
                      <span className="text-good-ink">+{num(f.earned)}</span> / −{num(f.used)}
                    </>
                  )}
                  onClick={() => openAccount(a.id)}
                />
              );
            })}
          </ul>
          <p className="mt-2 flex flex-wrap gap-x-3 border-t border-line pt-3 text-[13px] text-ink-2">
            <span>{fmtMonth(ym)}</span>
            <span>적립 <b className="num text-good-ink">{won(earned)}</b> 상당</span>
            <span>사용 <b className="num text-ink">{won(used)}</b> 상당</span>
          </p>
        </>
      ) : (
        <Empty action={<Button variant="primary" icon="plus" onClick={() => editAccount(null, { kind: 'point' })}>포인트 추가</Button>}>
          네이버페이·편의점 멤버십·카드 포인트·마일리지 등을 추가하면 결제 시 사용/적립을 함께 기록하고 잔액을 관리할 수 있어요.
        </Empty>
      )}
    </Card>
  );
}

/* ---------- 신용카드 청구 ---------- */
function CardsCard({ cardStates, cfg, today }: { cardStates: CardState[]; cfg: Config; today: string }) {
  return (
    <Card>
      <CardHeader title="신용카드 청구" icon="card" sub="이용기간별 청구 금액과 결제일" actions={<Button size="sm" icon="plus" onClick={() => editCard()}>카드·결제수단</Button>} />
      {cardStates.length ? (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {cardStates.map((cs) => <CardBlock key={cs.card.id} cs={cs} cfg={cfg} today={today} />)}
        </div>
      ) : <p className="text-[14px] text-ink-2">등록된 신용카드가 없습니다.</p>}
    </Card>
  );
}

function CardBlock({ cs, cfg, today }: { cs: CardState; cfg: Config; today: string }) {
  const c = cs.card;
  const acc = getAccount(cfg, c.account);
  const list = [...cs.statements].reverse();
  const cur = cs.current;
  const stat = (label: string, value: string, sub: string) => (
    <div className="flex min-w-0 flex-col">
      <span className="text-[12px] text-ink-2">{label}</span>
      <b className="num truncate text-[16px] font-bold">{value}</b>
      <small className="truncate text-[11.5px] text-ink-3">{sub}</small>
    </div>
  );
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-[12px] border border-line p-3.5">
      <header className="flex items-center gap-2.5">
        <Badge size="sm" color="neutral"><EntityIcon ent={c} className="size-[18px]" /></Badge>
        <div className="min-w-0 flex-1">
          <b className="block truncate font-semibold">{c.name}</b>
          <small className={cn('block truncate text-[12px]', acc ? 'text-ink-2' : 'text-crit-ink')}>{acc ? `${acc.name}에서 출금` : '출금 계좌 미지정'} · {cycleText(c)}</small>
        </div>
        <IconButton icon="edit" label={`${c.name} 편집`} size="sm" onClick={() => editCard(c)} />
      </header>
      <div className="grid grid-cols-3 gap-2">
        {stat('이번 이용기간', won(cur ? cur.amount : 0), cur && cur.start ? `${fmtMD(cur.start)}~${fmtMD(cur.close!)} · ${fmtMD(cur.due)} 결제` : '—')}
        {stat('다음 결제', cs.next ? won(cs.next.amount) : '없음', cs.next ? `${fmtMD(cs.next.due)} · ${dday(cs.next.due, today)} · ${STATUS[cs.next.status][0]}` : '')}
        {stat('미결제 합계', won(cs.outstanding), '할부 잔액 포함')}
      </div>
      {list.length > 0 && (
        <Disclosure trigger={<span className="flex-1 text-[13px] font-semibold text-ink-2">청구서 {list.length}개</span>} triggerClassName="rounded-[8px] px-1 py-1 hover:bg-surface-2">
          <Table
            className="mt-1"
            cols={[{ label: '결제일' }, { label: '이용기간' }, { label: '금액', right: true }, { label: '상태' }, { label: '' }]}
            rows={list.slice(0, 24).map((s) => ({
              key: s.key,
              cells: [
                <span className="num whitespace-nowrap">{s.due}</span>,
                <span className="num text-[13px] whitespace-nowrap text-ink-2">{s.start ? `${fmtMD(s.start)}~${fmtMD(s.close!)}` : '—'}</span>,
                <>{won(s.amount)}{s.override != null && <div className="text-[11.5px] text-ink-2" title={`계산값 ${won(s.charges - s.paid)}`}>실제 청구액</div>}</>,
                <StatusPill status={s.status} />,
                <Button variant="link" size="sm" className="text-[13px]" onClick={() => openStatement(c.id, s.key)}>상세</Button>,
              ],
            }))}
          />
        </Disclosure>
      )}
    </article>
  );
}

/* ---------- 결제수단 → 출금처 ---------- */
function ChainsCard({ cfg }: { cfg: Config }) {
  const rows = cfg.cards.map((c) => {
    const r = resolve(cfg, c.id);
    let when = '';
    if (r.kind === 'credit') when = `매월 ${Number(r.card?.payDay) || 14}일 출금`;
    else if (r.kind === 'debit' || r.kind === 'account') when = '즉시 출금';
    else if (r.kind === 'point') when = '포인트 차감';
    return { id: c.id, chain: r.chain, when, broken: r.kind === 'unknown' || ((r.kind === 'credit' || r.kind === 'debit') && !r.account) };
  });
  return (
    <Card>
      <CardHeader title="결제수단 → 출금처" icon="transfer" sub="결제하면 어디서 언제 빠져나가는지" />
      {rows.length ? (
        <ul className="flex flex-col divide-y divide-line">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-1.5 py-2">
              {r.chain.map((e, i) => {
                const isAcc = String(e.kind) in ACCOUNT_KINDS && !(String(e.kind) in CARD_KINDS);
                return (
                  <span key={e.id + i} className="contents">
                    {i > 0 && <Icon name="arrow" className="size-4 text-ink-3" />}
                    <button
                      type="button"
                      onClick={() => editEntity(e.id)}
                      className={cn('inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[13.5px] font-medium transition-colors hover:bg-surface-2', isAcc ? 'border-transparent bg-surface-2' : 'border-line')}
                    >
                      <EntityIcon ent={e} className="size-4 text-ink-2" />{e.name}
                    </button>
                  </span>
                );
              })}
              <span className="ml-auto pl-2 text-[13px] text-ink-2">
                {r.broken ? <span className="inline-flex items-center gap-1 text-crit-ink"><Icon name="alert" className="size-4" />출금 계좌 미지정</span> : r.when}
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="text-[14px] text-ink-2">등록된 카드·간편결제가 없습니다. 카드를 등록하면 결제일에 연결 계좌에서 빠져나가는 금액을 미리 계산해요.</p>}
    </Card>
  );
}

/* ---------- 이달 포인트 적립·사용 ---------- */
function PointHistory({ flows, from, to, ym, now }: { flows: PointFlow[]; from: string; to: string; ym: string; now: string }) {
  const { store } = useStore();
  const [limit, setLimit] = useState(12);
  const view = new Set(store.viewTxs().map((t) => t.id));
  const events: Array<HistoryEntry & { acc: Account }> = [];
  for (const f of flows) {
    for (const h of f.state?.history || []) {
      const d = h.at.slice(0, 10);
      if (d < from || d > to) continue;
      events.push({ ...h, acc: f.account });
    }
  }
  events.sort((a, b) => (a.at < b.at ? 1 : -1));
  const label = (h: HistoryEntry) => {
    if (h.anchor != null) return '잔액 설정';
    if (h.tx && !view.has(h.tx.id)) return '감춘 내역';
    const t = h.tx || ({} as Partial<Tx>);
    const what = t.store ? `${t.store}${t.item ? ' · ' + t.item : ''}` : t.item || t.memo || '';
    if (t.type === 'point') return what || (h.delta > 0 ? '적립' : '사용·소멸');
    if (t.type === 'transfer') return `전환 ${what}`.trim();
    return `${h.delta > 0 ? '적립' : '사용'} · ${what}`;
  };
  return (
    <Card>
      <CardHeader title={`${fmtMonth(ym)} 포인트 적립·사용`} icon="star" sub={events.length ? `${events.length}건` : undefined} />
      {events.length ? (
        <ul className="-mx-2 flex flex-col">
          {events.slice(0, limit).map((h, i) => {
            const tx = h.tx && view.has(h.tx.id) ? h.tx : null;
            return (
              <li key={i}>
                <button
                  type="button"
                  disabled={!tx}
                  onClick={tx ? () => editTx(tx) : undefined}
                  className="flex w-full items-center gap-3 rounded-[11px] px-2 py-2 text-left enabled:cursor-pointer enabled:hover:bg-surface-2"
                >
                  <Badge size="sm" color="neutral"><EntityIcon ent={h.acc} className="size-[18px]" /></Badge>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate"><b className="font-semibold">{h.acc.name}</b> <span className="text-ink-2">{label(h)}</span></span>
                    <span className="num text-[12.5px] text-ink-2">{fmtMD(h.at)} {h.at.slice(11, 16)}{h.at > now && <span className="ml-1.5 rounded-full bg-accent-wash px-1.5 text-[11px] font-semibold text-accent-ink">예정</span>}</span>
                  </span>
                  <span className={cn('num shrink-0 font-bold whitespace-nowrap', h.delta > 0 && h.anchor == null && 'text-good-ink', h.anchor != null && 'font-semibold text-ink-2')}>
                    {h.anchor != null ? `= ${fmtUnits(h.acc, h.balance)}` : fmtUnitsSigned(h.acc, h.delta)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : <p className="text-[14px] text-ink-2">이 달의 포인트 변동이 없습니다.</p>}
      {events.length > limit && (
        <div className="mt-2 flex justify-center"><Button size="sm" onClick={() => setLimit((n) => n + 30)}>{num(events.length - limit)}건 더 보기</Button></div>
      )}
    </Card>
  );
}
