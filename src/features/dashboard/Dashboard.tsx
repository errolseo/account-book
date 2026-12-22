// 홈: 고른 기간(한 달 또는 그 해 전체)의 지출(오늘까지, 오늘 뒤 날짜는 '예정'으로 따로), 확인 필요,
// 요약 타일, 계좌 잔액 미리보기(카드대금 예정 반영), 분류·일별·월별, 최근 내역
import { useMemo, useState } from 'react';
import { won, swon, num, compact, pct, fmtMonth, fmtMD, dday } from '../../lib/util.ts';
import { compareTx, isPoint } from '../../lib/model.ts';
import type { Period } from '../../lib/period.ts';
import { periodStats, pointFlows } from '../../lib/analytics.ts';
import type { Ledger, Statement } from '../../lib/ledger.ts';
import { checkItems, groupChecks, type CheckGroup } from '../../lib/checks.ts';
import { txTitle } from '../../lib/format.ts';
import type { Category, Config, Tx } from '../../lib/types.ts';
import { useData, useStore, usePeriod, setUI, go } from '../../state/hooks.ts';
import { editTxById, editTx, newTx, openAccount, startDemo } from '../../actions.ts';
import { Card, CardHeader, Tile, Notice, Empty } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { Chip } from '../../components/ui/Chip.tsx';
import { Meter } from '../../components/ui/Meter.tsx';
import { Disclosure } from '../../components/ui/Disclosure.tsx';
import { cn } from '../../components/ui/cn.ts';
import { ChartCard, Table } from '../../components/ChartCard.tsx';
import { ColumnChart, Sparkline, SegBar, CalendarHeat, RankList, presentMajors, monthlyTrend } from '../../components/charts.tsx';
import { Badge, TxRow } from '../../components/tx.tsx';
import { Icon, type IconName } from '../../components/Icon.tsx';
import { AccountCard } from '../assets/AccountCard.tsx';
import { editEntity } from '../assets/dialogs.tsx';

const Link = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} className="inline-flex items-center gap-0.5 text-[13px] font-semibold text-accent-ink hover:underline">{children}<Icon name="right" className="size-4" /></a>
);

/** 최근 내역 줄 수 */
const RECENT = 6;
/** 소분류 없이 적은 지출의 이름 (analytics.aggregate) */
const NO_SUB = '(소분류 없음)';

/** 분류 한 줄: 이번 기간 금액과 비교 기간 금액 (비교하지 않으면 prev 0) */
export interface MajorRow { major: Category; total: number; count: number; subs: Map<string, number>; prev: number }

/**
 * 홈 숫자 (순수 계산). 합계·평균·차트·최근 내역은 오늘(지금)까지, 오늘 뒤 날짜의 지출은 planned(예정)로 따로.
 * compare 가 false 면(비교 기간에 지출이 없거나 아직 오지 않은 기간) 비교·증감을 보이지 않는다.
 */
export function homeData(cfg: Config, txs: Tx[], L: Ledger, period: Period) {
  const today = L.today, curYm = today.slice(0, 7);
  const st = periodStats(cfg, txs, period, today);
  const { A, P, el, compare } = st;
  const { series, avg } = monthlyTrend(cfg, txs, period.ym ?? `${period.year}-12`, today);
  const unpaid: Statement[] = [];
  for (const cs of L.cards.values()) for (const s of cs.unpaid) if (Math.abs(s.amount) > 0.5) unpaid.push(s);
  unpaid.sort((a, b) => (a.due < b.due ? -1 : 1));
  const flows = el.future ? [] : pointFlows(cfg, L, { from: period.from, to: el.current ? today : period.to });
  const recent = txs.filter((t) => (t.date || '').startsWith(period.key) && (t.date || '') <= L.now).sort(compareTx).slice(0, RECENT);
  // 분류: 이번 기간에 쓴 것 + 비교하면 비교 기간에만 쓴 것(0원, '▼'로 줄어든 만큼)
  const majors: MajorRow[] = presentMajors(cfg, ...(compare ? [A, P] : [A])).map((major) => {
    const m = A.byMajor.get(major.name);
    return { major, total: m?.total ?? 0, count: m?.count ?? 0, subs: m?.subs ?? new Map(), prev: compare ? P.byMajor.get(major.name)?.total ?? 0 : 0 };
  }).sort((a, b) => b.total - a.total || b.prev - a.prev);
  return {
    ...st, today, series, avg, unpaid, flows, recent, majors,
    /** 스파크라인: 이번 달까지 (앞으로 올 달은 0이 아니라 아직 없는 달) */
    spark: series.filter((r) => r.ym <= curYm).map((r) => r.total),
    /** 예산 배수: 한 달 예산 × (한 달이면 1, 연도면 기록을 시작한 달부터 이번 달까지) */
    budgetMonths: period.isYear ? Math.max(1, avg.span) : 1,
  };
}

export function Dashboard() {
  const { store, version } = useData();
  const period = usePeriod();
  const ym = period.ym; // 한 달을 볼 때만
  const cfg = store.config;
  const d = useMemo(() => homeData(store.config, store.viewTxs(), store.ledger, period), [version, period.key]);

  // 기록이 하나도 없으면 0원 타일·빈 차트 대신 시작 안내 (확인할 저장소 오류는 그대로 위에)
  if (!store.data.txs.length) {
    return (
      <div className="flex flex-col gap-4">
        <CheckCard />
        <Welcome />
      </div>
    );
  }

  const { A, P, prev, planned, el, compare, series, avg, today, unpaid, flows, recent, majors, spark, budgetMonths } = d;
  const unit = period.isYear ? '이 해' : '이 달';

  // 히어로: 오늘까지의 지출, 오늘 뒤 날짜는 예정 칩, 비교 기간에 기록이 있을 때만 비교
  const delta = A.total - P.total;
  const hero = (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-semibold text-ink-2">{period.label} 지출</span>
        {planned.count > 0 && <Chip title={`오늘 뒤 날짜로 적은 지출 ${num(planned.count)}건 (합계에는 넣지 않음)`}>예정 {won(planned.total)}</Chip>}
        {store.unlocked && A.hiddenTotal > 0 && <Chip tone="hidden"><Icon name="eye" className="size-3.5" />감춘 내역 포함</Chip>}
      </div>
      {/* 좁은 화면(320px 등)·큰 합계: 글자를 조금 줄이고 추이 그래프를 좁히며(72~132px), 그래도 모자라면 그래프를 아래 줄로 (화면 밖으로 넘치지 않게) */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="num min-w-0 text-[clamp(28px,9.5vw,34px)] leading-tight font-extrabold tracking-[-0.03em] [overflow-wrap:anywhere] sm:text-[40px]">{num(A.total)}<span className="ml-0.5 text-[20px] font-bold">원</span></div>
        <Sparkline values={spark} width={132} height={40} className="mr-1 ml-auto max-w-[132px] min-w-0 flex-[1_1_72px]" />
      </div>
      {compare && (
        <div className={cn('flex flex-wrap items-center gap-1 text-[14px]', delta > 0 ? 'text-crit-ink' : 'text-good-ink')}>
          <Icon name={delta > 0 ? 'income' : 'down'} className="size-4" />
          <span className="text-ink">{prev.label}보다 <b>{won(Math.abs(delta))}</b> {delta > 0 ? '더 썼어요' : '덜 썼어요'}</span>
          <span className="text-ink-3">({won(P.total)})</span>
        </div>
      )}
    </Card>
  );

  // 요약 타일. 카드·포인트 타일은 그런 계좌가 있을 때만 (설정에 따라 정해져 기간을 바꿔도 그대로)
  const nextDue = unpaid[0]?.due;
  const nextSum = unpaid.filter((s) => s.due === nextDue).reduce((t, s) => t + s.amount, 0);
  const outstanding = unpaid.reduce((t, s) => t + s.amount, 0);
  const earnedWon = flows.reduce((t, f) => t + f.earned * f.rate, 0); // 환불로 되돌린 적립을 뺀 값이라 음수일 수 있다
  const tiles: Array<{ label: string; value: string; sub: string; icon?: IconName; onClick?: () => void } | null> = [
    period.isYear
      ? { label: '월평균', value: avg.avg != null ? won(avg.avg) : '—', sub: avg.avg != null ? `완료된 ${avg.months}개월 평균` : '' }
      : { label: '일평균', value: el.days ? won(A.total / el.days) : '—', sub: el.days ? `${el.days}일 기준` : '' },
    cfg.categories.some((c) => c.fixed) ? { label: '고정 지출', value: won(A.fixed), sub: A.total ? `지출의 ${pct(A.fixed / A.total)}` : '' } : null,
    cfg.cards.some((c) => c.kind !== 'debit' && c.kind !== 'pay') ? {
      label: '다음 카드 결제', value: nextDue ? won(nextSum) : '없음',
      sub: nextDue ? `${fmtMD(nextDue)} · ${dday(nextDue, today)}${outstanding !== nextSum ? ` · 미결제 총 ${compact(outstanding)}` : ''}` : '등록된 카드 청구 없음',
      onClick: () => go('#/assets'),
    } : null,
    cfg.accounts.some(isPoint) ? { label: '포인트', value: `결제 ${won(A.pointPaid)}`, sub: `적립 ${earnedWon < -0.5 ? swon(earnedWon) : won(earnedWon)} 상당`, onClick: () => go('#/assets?focus=points') } : null,
    { label: '수입', value: A.incomeCount ? won(A.income) : '—', sub: A.incomeCount ? `수입 − 지출 ${won(A.income - A.total)}` : '' },
    store.unlocked && A.hiddenTotal ? { label: '감춘 지출', value: won(A.hiddenTotal), sub: period.label, icon: 'eyeOff' } : null,
  ];

  // 계좌 미리보기
  const accs = cfg.accounts.filter((a) => a.kind !== 'point').map((a) => store.ledger.accounts.get(a.id)!).filter(Boolean);

  // 분류
  const catTable = (
    <Table
      cols={[{ label: '분류' }, { label: '금액', right: true }, { label: '비중', right: true }, ...(compare ? [{ label: prev.label, right: true }] : [])]}
      rows={majors.map((m) => ({ key: m.major.name, cells: [m.major.name, won(m.total), pct(m.total / (A.total || 1), 1), ...(compare ? [won(m.prev)] : [])] }))}
    />
  );
  const majorLine = (m: MajorRow) => {
    const dd = m.total - m.prev;
    const budget = (Number(m.major.budget) || 0) * budgetMonths; // 예산은 한 달 기준
    const used = budget ? m.total / budget : 0;
    return (
      <span className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5">
        <Badge size="sm" color={m.major.color ?? 0}>{m.major.icon || '·'}</Badge>
        <span className="flex min-w-0 flex-col">
          <b className={cn('truncate font-semibold', !m.count && 'text-ink-2')}>{m.major.name}</b>
          <small className="text-[12px] text-ink-2">{m.count}건 · {pct(m.total / (A.total || 1))}</small>
        </span>
        <span className="flex flex-col items-end">
          <b className={cn('num font-bold', !m.count && 'text-ink-2')}>{won(m.total)}</b>
          {compare && <small className={cn('num text-[12px]', dd > 0 ? 'text-crit-ink' : 'text-good-ink')}>{dd > 0 ? '▲' : dd < 0 ? '▼' : ''} {compact(Math.abs(dd))}</small>}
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
    );
  };
  const catChart = majors.length ? (
    <div className="flex flex-col gap-3">
      <SegBar parts={majors.map((m) => ({ name: m.major.name, value: m.total, color: m.major.color ?? 0 }))} label="분류별 지출 비중" />
      <ul className="-mx-1.5 flex flex-col">
        {majors.map((m) => {
          // 이번 기간에 쓰지 않은 분류(비교 기간에만 있음)는 펼칠 것이 없다: 화살표 자리만 비워 금액 줄을 맞춘다
          if (!m.count) return <li key={m.major.name} className="flex items-center gap-2.5 px-1.5 py-2">{majorLine(m)}<span aria-hidden className="size-4 shrink-0" /></li>;
          const subs = [...m.subs]
            .map(([name, value]) => ({ name, value, href: name === NO_SUB ? undefined : `#/tx?cat=${encodeURIComponent(name)}` }))
            .sort((a, b) => b.value - a.value);
          return (
            <li key={m.major.name}>
              <Disclosure triggerClassName="rounded-[10px] px-1.5 py-2 hover:bg-surface-2" trigger={majorLine(m)}>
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
  ) : <p className="text-[14px] text-ink-2">{unit}의 지출이 없습니다.</p>;
  const catCard = (
    <ChartCard id="dash-cat" title="분류별 지출" sub={compare ? `${prev.label}과 비교` : undefined} chart={catChart} table={majors.length ? catTable : undefined} />
  );

  // 일별 (한 달을 볼 때)
  const dayRows = [...A.byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const calTable = <Table cols={[{ label: '날짜' }, { label: '지출', right: true }]} rows={dayRows.map(([dd, v]) => ({ key: dd, cells: [dd, won(v)] }))} />;

  // 월별: 평균은 완료된 달만 (통계·월평균 타일과 같은 값)
  const items = series.map((r) => {
    const top = [...r.byMajor].sort((a, b) => b[1] - a[1]).slice(0, 3);
    return { key: r.ym, label: `${+r.ym.slice(5)}월`, value: r.total, tip: { t: fmtMonth(r.ym), r: [[won(r.total), '지출'] as [string, string], ...top.map(([n, v]) => [won(v), n] as [string, string])] } };
  });
  const monTable = <Table cols={[{ label: '월' }, { label: '지출', right: true }, { label: '건수', right: true }]} rows={series.map((r) => ({ key: r.ym, cells: [fmtMonth(r.ym), won(r.total), r.count] }))} />;
  const monthly = (
    <ChartCard
      id="dash-mon"
      title={period.isYear ? `${period.label} 월별 지출` : '월별 추이'}
      sub={avg.avg != null ? `완료된 ${avg.months}개월 평균 ${won(avg.avg)}` : undefined}
      chart={<ColumnChart items={items} highlight={ym} avg={avg.avg} onPick={(k) => setUI({ period: k })} />}
      table={series.some((r) => r.count) ? monTable : undefined}
    />
  );

  const recentCard = (
    <Card className={ym ? undefined : 'lg:col-span-2'}>
      <CardHeader title="최근 내역" actions={<Link href="#/tx">전체</Link>} />
      {recent.length
        ? <ul className="-mx-2.5 flex flex-col">{recent.map((t) => <TxRow key={t.id} cfg={cfg} t={t} showDate onOpen={editTx} />)}</ul>
        : <p className="text-[14px] text-ink-2">{unit}의 내역이 없습니다.</p>}
    </Card>
  );

  return (
    <div className="flex flex-col gap-4">
      {hero}
      <CheckCard />
      {/* 폰(두 칸)에서 홀수 개면 마지막 타일을 한 줄 전체로 (빈 칸을 남기지 않는다) */}
      <section className="grid grid-cols-2 gap-3 max-sm:[&>:last-child:nth-child(odd)]:col-span-2 sm:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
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
      {/* 카드는 제 높이대로 (옆 카드 높이에 맞춰 늘이면 아래가 빈다) */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {catCard}
        {/* 연도 전체를 볼 때는 달력 대신 월별 추이 */}
        {ym
          ? <ChartCard id="dash-cal" title="일별 지출" chart={<CalendarHeat ym={ym} byDay={A.byDay} today={today} onPick={(day) => go(`#/tx?day=${day}`)} />} table={dayRows.length ? calTable : undefined} />
          : monthly}
      </div>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {ym && monthly}
        {recentCard}
      </div>
    </div>
  );
}

/* ---------- 확인 필요 ---------- */
/** 처음에 보이는 줄 수 (나머지는 '모두 보기') */
const CHECK_ROWS = 4;

/** 확인 필요: 저장소 오류, 고칠 문서·계좌·카드 (lib/checks.ts). 없으면 아무것도 그리지 않는다 */
function CheckCard() {
  const { store } = useStore(); // 토큰·저장소 오류는 데이터가 그대로여도 바뀐다. 문서 검사는 데이터가 바뀔 때만
  const data = store.getDataVersion();
  const errors = store.problems.filter((p) => p.level === 'error');
  const errKey = errors.map((p) => `${p.file ?? ''}|${p.message}`).join('\n');
  const rows = useMemo(() => groupChecks(checkItems(store.config, store.data.txs, store.ledger, { problems: errors })), [data, errKey]);
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, CHECK_ROWS);
  return (
    <Notice tone="warn">
      <h3 className="font-bold">확인 필요</h3>
      <ul className="-mx-1.5 mt-1 flex flex-col">
        {shown.map((r) => <li key={`${r.level}|${r.message}|${r.txIds[0] ?? r.accountId ?? r.cardId ?? r.hash ?? ''}`}><CheckRow r={r} /></li>)}
      </ul>
      {rows.length > CHECK_ROWS && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1 cursor-pointer text-[13px] font-semibold text-accent-ink hover:underline">
          {all ? '접기' : `모두 보기 (${rows.length - CHECK_ROWS}개 더)`}
        </button>
      )}
    </Notice>
  );
}

/** 한 줄: 문서 문제는 그 문서(같은 문제가 여럿이면 가장 최근 것)를 편집 창으로, 계좌는 상세, 카드는 설정, 나머지는 그 화면으로 */
function CheckRow({ r }: { r: CheckGroup }) {
  const { store } = useStore();
  const id = r.txIds[0];
  let sub = '';
  if (id) {
    const t = store.getTx(id); // 잠긴 감춘 내역은 null: 내용을 보이지 않는다
    sub = t ? [t.date ? fmtMD(t.date) : '', txTitle(store.config, t)[0]].filter(Boolean).join(' ') : '감춘 내역';
    if (r.count > 1) sub += ` 외 ${r.count - 1}건`;
  }
  const open = () => {
    if (id) editTxById(id);
    else if (r.accountId) openAccount(r.accountId);
    else if (r.cardId) editEntity(r.cardId);
    else if (r.hash) go(r.hash);
  };
  return (
    <button type="button" onClick={open} className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] px-1.5 py-1.5 text-left text-[14px] hover:bg-surface/70">
      <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2">
        {/* 문구는 줄을 바꿔서라도 다 보이고(잘리면 금액·기준일이 빠진다), 어느 문서인지는 한 줄로 */}
        <span className={cn('break-keep', r.level === 'error' && 'font-semibold text-crit-ink')}>{r.message}</span>
        {sub && <span className="min-w-0 truncate text-[12.5px] text-ink-2">{sub}</span>}
      </span>
      <Icon name="right" className="size-4 shrink-0 text-ink-3" />
    </button>
  );
}

/* ---------- 처음 ---------- */
/** 기록이 하나도 없을 때: 시작 안내 */
function Welcome() {
  const { store } = useStore();
  const local = store.mode === 'local';
  return (
    <Card>
      <Empty
        action={(
          <>
            <Button variant="primary" icon="plus" onClick={() => newTx()}>기록하기</Button>
            {local && <Button icon="cloud" onClick={() => go('#/settings')}>저장소 연결</Button>}
            {/* 저장소에서 처음 받아 오는 중에는 데모로 바꾸지 않게 (받은 데이터가 데모를 덮거나 섞이지 않도록) */}
            <Button variant="ghost" disabled={store.status.state === 'syncing'} onClick={() => startDemo()}>데모 데이터로 둘러보기</Button>
          </>
        )}
      >
        <b className="mb-1 block text-[16px] text-ink">아직 기록이 없습니다</b>
        <span className="break-keep">{local ? '새 내역을 적거나 GitHub 저장소를 연결하면' : '새 내역을 적으면'} 이번 달 지출과 계좌 잔액을 여기서 볼 수 있어요.</span>
      </Empty>
    </Card>
  );
}

