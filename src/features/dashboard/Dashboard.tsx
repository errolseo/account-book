// 대시보드: 이번 달 지출, 요약 타일, 계좌 잔액 미리보기(카드대금 예정 반영), 분류·일별·월별, 최근 내역
import { useMemo } from 'react';
import { won, num, compact, pct, monthAdd, daysInYm, fmtMonth, fmtMD, dday, pad } from '../../lib/util.ts';
import { aggregate, monthlySeries, pointFlows } from '../../lib/analytics.ts';
import type { Statement } from '../../lib/ledger.ts';
import { useStore, useUI, setUI, go } from '../../state/hooks.ts';
import { editTxById, editTx } from '../../actions.ts';
import { Card, CardHeader, Tile, Notice, Empty } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { Chip } from '../../components/ui/Chip.tsx';
import { Meter } from '../../components/ui/Meter.tsx';
import { Disclosure } from '../../components/ui/Disclosure.tsx';
import { cn } from '../../components/ui/cn.ts';
import { ChartCard, Table } from '../../components/ChartCard.tsx';
import { ColumnChart, Sparkline, SegBar, CalendarHeat, RankList } from '../../components/charts.tsx';
import { Badge, TxRow } from '../../components/tx.tsx';
import { Icon, type IconName } from '../../components/Icon.tsx';
import { AccountCard } from '../assets/AccountCard.tsx';

const Link = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} className="inline-flex items-center gap-0.5 text-[13px] font-semibold text-accent-ink hover:underline">{children}<Icon name="right" className="size-4" /></a>
);

export function Dashboard() {
  const { store, version } = useStore();
  const ui = useUI();
  const ym = ui.month;
  const cfg = store.config, L = store.ledger;

  const d = useMemo(() => {
    const txs = store.viewTxs();
    const today = L.today, curYm = today.slice(0, 7);
    const isCur = ym === curYm, isFuture = ym > curYm;
    const days = daysInYm(ym);
    const A = aggregate(cfg, txs, { from: `${ym}-01`, to: `${ym}-${pad(days)}` });
    const pym = monthAdd(ym, -1);
    const cmpDay = isCur ? Math.min(+today.slice(8, 10), daysInYm(pym)) : daysInYm(pym);
    const P = aggregate(cfg, txs, { from: `${pym}-01`, to: `${pym}-${pad(cmpDay)}` });
    const series = monthlySeries(cfg, txs, ym, 12);
    const elapsed = isCur ? +today.slice(8, 10) : isFuture ? 0 : days;
    const unpaid: Statement[] = [];
    for (const cs of L.cards.values()) for (const s of cs.unpaid) if (Math.abs(s.amount) > 0.5) unpaid.push(s);
    unpaid.sort((a, b) => (a.due < b.due ? -1 : 1));
    const flows = pointFlows(cfg, L, { from: `${ym}-01`, to: `${ym}-${pad(days)}` });
    const recent = txs.filter((t) => (t.date || '').startsWith(ym)).sort((a, b) => ((a.date || '') < (b.date || '') ? 1 : -1)).slice(0, 8);
    return { A, P, series, elapsed, isCur, today, curYm, unpaid, flows, recent };
  }, [version, ym]);

  const { A, P, series, elapsed, isCur, today, curYm, unpaid, flows, recent } = d;

  // 히어로
  const delta = A.total - P.total;
  const hero = (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-semibold text-ink-2">{fmtMonth(ym)} 지출</span>
        {store.unlocked && A.hiddenTotal > 0 && <Chip tone="hidden"><Icon name="eye" className="size-3.5" />감춘 내역 포함</Chip>}
      </div>
      <div className="flex items-end justify-between gap-4">
        <div className="num text-[34px] leading-tight font-extrabold tracking-[-0.03em] sm:text-[40px]">{num(A.total)}<span className="ml-0.5 text-[20px] font-bold">원</span></div>
        <Sparkline values={series.map((r) => r.total)} width={132} height={40} />
      </div>
      {(P.total > 0 || A.total > 0) && (
        <div className={cn('flex flex-wrap items-center gap-1 text-[14px]', delta > 0 ? 'text-crit-ink' : 'text-good-ink')}>
          <Icon name={delta > 0 ? 'income' : 'down'} className="size-4" />
          <span className="text-ink">{isCur ? '지난달 같은 기간' : '지난달'}보다 <b>{won(Math.abs(delta))}</b> {delta > 0 ? '더 썼어요' : '덜 썼어요'}</span>
          <span className="text-ink-3">({won(P.total)})</span>
        </div>
      )}
    </Card>
  );

  // 요약 타일
  const nextDue = unpaid[0]?.due;
  const nextSum = unpaid.filter((s) => s.due === nextDue).reduce((t, s) => t + s.amount, 0);
  const outstanding = unpaid.reduce((t, s) => t + s.amount, 0);
  const earnedWon = flows.reduce((t, f) => t + f.earned * f.rate, 0);
  const tiles: Array<{ label: string; value: string; sub: string; icon?: IconName; onClick?: () => void } | null> = [
    { label: '일평균', value: elapsed ? won(A.total / elapsed) : '—', sub: elapsed ? `${elapsed}일 기준` : '' },
    cfg.categories.some((c) => c.fixed) ? { label: '고정 지출', value: won(A.fixed), sub: A.total ? `지출의 ${pct(A.fixed / A.total)}` : '' } : null,
    {
      label: '다음 카드 결제', value: nextDue ? won(nextSum) : '없음',
      sub: nextDue ? `${fmtMD(nextDue)} · ${dday(nextDue, today)}${outstanding !== nextSum ? ` · 미결제 총 ${compact(outstanding)}` : ''}` : '등록된 카드 청구 없음',
      onClick: () => go('#/assets'),
    },
    { label: '포인트', value: `결제 ${won(A.pointPaid)}`, sub: `적립 ${won(earnedWon)} 상당`, onClick: () => go('#/assets?focus=points') },
    A.incomeCount ? { label: '수입', value: won(A.income), sub: `수입 − 지출 ${won(A.income - A.total)}` } : null,
    store.unlocked && A.hiddenTotal ? { label: '감춘 지출', value: won(A.hiddenTotal), sub: '이번 달', icon: 'eyeOff' } : null,
  ];

  // 계좌 미리보기
  const accs = cfg.accounts.filter((a) => a.kind !== 'point').map((a) => L.accounts.get(a.id)!).filter(Boolean);

  // 분류
  const majors = [...A.byMajor.values()].sort((a, b) => b.total - a.total);
  const catTable = (
    <Table
      cols={[{ label: '분류' }, { label: '금액', right: true }, { label: '비중', right: true }, { label: '지난달 같은 기간', right: true }]}
      rows={majors.map((m) => ({ key: m.major.name, cells: [m.major.name, won(m.total), pct(m.total / (A.total || 1), 1), won(P.byMajor.get(m.major.name)?.total || 0)] }))}
    />
  );
  const catChart = majors.length ? (
    <div className="flex flex-col gap-3">
      <SegBar parts={majors.map((m) => ({ name: m.major.name, value: m.total, color: m.major.color ?? 0 }))} label="분류별 지출 비중" />
      <ul className="-mx-1.5 flex flex-col">
        {majors.map((m) => {
          const prev = P.byMajor.get(m.major.name)?.total || 0;
          const dd = m.total - prev;
          const budget = Number(m.major.budget) || 0;
          const used = budget ? m.total / budget : 0;
          const subs = [...m.subs].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
          return (
            <li key={m.major.name}>
              <Disclosure
                triggerClassName="rounded-[10px] px-1.5 py-2 hover:bg-surface-2"
                trigger={(
                  <span className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5">
                    <Badge size="sm" color={m.major.color ?? 0}>{m.major.icon || '·'}</Badge>
                    <span className="flex min-w-0 flex-col">
                      <b className="truncate font-semibold">{m.major.name}</b>
                      <small className="text-[12px] text-ink-2">{m.count}건 · {pct(m.total / (A.total || 1))}</small>
                    </span>
                    <span className="flex flex-col items-end">
                      <b className="num font-bold">{won(m.total)}</b>
                      {(prev > 0 || m.total > 0) && <small className={cn('num text-[12px]', dd > 0 ? 'text-crit-ink' : 'text-good-ink')}>{dd > 0 ? '▲' : dd < 0 ? '▼' : ''} {compact(Math.abs(dd))}</small>}
                    </span>
                    {budget > 0 && (
                      <span className="col-span-2 col-start-2 flex flex-col gap-1">
                        <Meter value={Math.min(100, used * 100)} tone={used > 1 ? 'crit' : used > 0.85 ? 'warn' : 'accent'} label={`${m.major.name} 예산 사용률`} />
                        <small className={cn('flex items-center gap-1 text-[12px]', used > 1 ? 'font-semibold text-crit-ink' : 'text-ink-2')}>
                          {used > 1 ? <><Icon name="alert" className="size-3.5" />예산 초과 {won(m.total - budget)}</> : `예산 ${won(budget)} 중 ${pct(used)}`}
                        </small>
                      </span>
                    )}
                  </span>
                )}
              >
                <div className="flex flex-col gap-2 pt-1 pb-3 pl-[3.25rem]">
                  <RankList items={subs} limit={12} />
                  <Link href={`#/tx?cat=${encodeURIComponent(m.major.name)}`}>내역 보기</Link>
                </div>
              </Disclosure>
            </li>
          );
        })}
      </ul>
    </div>
  ) : <p className="text-[14px] text-ink-2">이 달의 지출이 없습니다.</p>;

  // 일별
  const dayRows = [...A.byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const calTable = <Table cols={[{ label: '날짜' }, { label: '지출', right: true }]} rows={dayRows.map(([dd, v]) => ({ key: dd, cells: [dd, won(v)] }))} />;

  // 월별
  const done = series.filter((r) => r.ym < curYm && r.total > 0);
  const avg = done.length ? done.reduce((t, r) => t + r.total, 0) / done.length : null;
  const items = series.map((r) => {
    const top = [...r.byMajor].sort((a, b) => b[1] - a[1]).slice(0, 3);
    return { key: r.ym, label: `${+r.ym.slice(5)}월`, value: r.total, tip: { t: fmtMonth(r.ym), r: [[won(r.total), '지출'] as [string, string], ...top.map(([n, v]) => [won(v), n] as [string, string])] } };
  });
  const monTable = <Table cols={[{ label: '월' }, { label: '지출', right: true }, { label: '건수', right: true }]} rows={series.map((r) => ({ key: r.ym, cells: [fmtMonth(r.ym), won(r.total), r.count] }))} />;

  const issues = L.issues.filter((i) => i.tx);

  return (
    <div className="flex flex-col gap-4">
      {hero}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
        {tiles.filter((t) => !!t).map((t) => <Tile key={t.label} label={t.label} value={t.value} sub={t.sub} icon={t.icon} onClick={t.onClick} />)}
      </section>
      <Card>
        <CardHeader title="계좌 잔액 미리보기" sub="카드대금 등 예정 출금 반영" actions={<Link href="#/assets">자산</Link>} />
        {accs.length ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{accs.map((s) => <AccountCard key={s.account.id} s={s} />)}</div>
        ) : (
          <Empty action={<Button variant="primary" icon="plus" onClick={() => go('#/assets')}>계좌·카드 등록</Button>}>
            계좌를 등록하고 현재 잔액을 입력하면, 카드 결제분이 언제 어느 계좌에서 빠져나가는지와 예상 잔액을 보여줘요.
          </Empty>
        )}
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard id="dash-cat" title="분류별 지출" sub={isCur ? '지난달 같은 기간과 비교' : undefined} chart={catChart} table={catTable} />
        <ChartCard id="dash-cal" title="일별 지출" chart={<CalendarHeat ym={ym} byDay={A.byDay} today={today} onPick={(day) => go(`#/tx?day=${day}`)} />} table={calTable} />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          id="dash-mon"
          title="월별 추이"
          sub={avg ? `완료된 달 평균 ${won(avg)}` : undefined}
          chart={<ColumnChart items={items} highlight={ym} avg={avg} onPick={(k) => setUI({ month: k })} />}
          table={monTable}
        />
        <Card>
          <CardHeader title="최근 내역" actions={<Link href="#/tx">전체</Link>} />
          {recent.length
            ? <ul className="-mx-2.5 flex flex-col">{recent.map((t) => <TxRow key={t.id} cfg={cfg} t={t} showDate onOpen={editTx} />)}</ul>
            : <p className="text-[14px] text-ink-2">이 달의 내역이 없습니다.</p>}
        </Card>
      </div>
      {issues.length > 0 && (
        <Notice>
          <b>확인이 필요한 내역 {issues.length}건</b>
          <ul className="mt-1 text-[13px]">
            {issues.slice(0, 5).map((i, n) => (
              <li key={n}><button type="button" className="cursor-pointer text-left text-accent-ink hover:underline" onClick={() => editTxById(i.tx!.id)}>{i.tx!.date?.slice(0, 10)} · {i.message}</button></li>
            ))}
          </ul>
        </Notice>
      )}
    </div>
  );
}
