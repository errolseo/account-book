// 내역: 날짜별 묶음 목록 / 시트(엑셀처럼 바로 입력), 검색(자유 필드 포함)·필터
// 경로 조건: day(그날), cat(분류), acc(계좌), store(가게: 통계의 가게 순위), q(검색어를 검색 칸에 넣음), all(모든 기간), undated(날짜 확인 필요)
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { won, num, fmtDay, todayStr, debounce } from '../../lib/util.ts';
import { compareTx, txType, TYPE_LABEL } from '../../lib/model.ts';
import { entityName } from '../../lib/ledger.ts';
import { periodOf } from '../../lib/period.ts';
import type { Config, Tx } from '../../lib/types.ts';
import { useData, useUI, useRoute, getUI, getRoute, setUI, setParam, go } from '../../state/hooks.ts';
import { editTx, newTx } from '../../actions.ts';
import { Button } from '../../components/ui/Button.tsx';
import { Input } from '../../components/ui/Field.tsx';
import { Select } from '../../components/ui/Select.tsx';
import { Segmented } from '../../components/ui/Segmented.tsx';
import { Chip } from '../../components/ui/Chip.tsx';
import { Card, Empty } from '../../components/ui/Card.tsx';
import { MonthMark, TxRow } from '../../components/tx.tsx';
import { catFilterGroups } from '../../components/options.ts';
import { Icon } from '../../components/Icon.tsx';
import { cn } from '../../components/ui/cn.ts';
import { Sheet } from './Sheet.tsx';
import { selectTxs, groupDays, totals, isFiltered, emptyText, staleParams, withParams, moreLabel, filterOf, dayTotalText } from './list.ts';

const TYPE_OPTIONS = [{ value: 'all', label: '전체 유형' }, ...Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))];
const STEP = 300;
const setQuery = debounce((v: string) => setUI({ txQuery: v, txLimit: STEP }), 160);
const more = () => setUI({ txLimit: (getUI().txLimit || STEP) + STEP });
const SEARCH_HINT = '검색 — 가게, 내역, #태그, with:엄마, >10000';

/** 지금 주소의 조건을 바꾼다 (뒤로 가기로 돌아올 수 있게) */
function pushParams(patch: Record<string, string | null>) {
  const { name, params } = getRoute();
  const qs = withParams(params, patch);
  go(`#/${name}${qs ? '?' + qs : ''}`);
}
/** 지금 주소의 조건을 고쳐 쓴다 (기록을 남기지 않아 뒤로 가기에 같은 화면이 쌓이지 않는다) */
function replaceParams(patch: Record<string, string | null>) {
  const { name, params } = getRoute();
  const qs = withParams(params, patch);
  const hash = `#/${name}${qs ? '?' + qs : ''}`;
  if (location.hash !== hash) location.replace(hash);
}

export function Transactions() {
  return <TxList />;
}

function TxList() {
  const { store, version } = useData();
  const ui = useUI();
  const { params } = useRoute();
  const cfg = store.config;
  const q = params.get('q');
  const view = ui.txView === 'sheet' ? 'sheet' : 'list';
  // 목록과 시트(추가·고친 줄이 빠졌는지 알림)가 같은 조건으로
  const f = filterOf(ui, params);
  const { day = null, cat: catP = null, acc = null, store: storeP = null } = f;
  const all = !!f.all, undated = !!f.undated;

  // #/tx?q=… 로 들어오면 그 검색어로 (통계의 순위 등)
  useEffect(() => {
    if (q != null && q !== getUI().txQuery) { setQuery.cancel(); setUI({ txQuery: q, txLimit: STEP }); }
  }, [q]);
  // 이 화면을 보는 중에 위쪽 바의 기간을 바꾸면: 그 기간 밖의 하루·모든 기간·날짜 확인 필요 조건을 지우고, 목록 맨 위로
  const seen = useRef<string | null>(null);
  useLayoutEffect(() => {
    const prev = seen.current;
    seen.current = ui.period;
    if (prev == null || prev === ui.period) return;
    const stale = staleParams(getRoute().params, ui.period);
    if (stale.length) replaceParams(Object.fromEntries(stale.map((k) => [k, null])));
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }, [ui.period]);
  useLayoutEffect(() => () => { seen.current = null; }, []); // 숨겨진 동안 바뀐 기간은 따지지 않는다

  // 데이터가 바뀔 때만 다시 정렬 (동기화 상태만 바뀔 때는 그대로)
  const sorted = useMemo(() => [...store.viewTxs()].sort(compareTx), [version]);
  const { list, outside, undated: undatedN } = useMemo(() => selectTxs(cfg, sorted, f), [sorted, f.period, day, all, undated, f.type, catP, acc, storeP, f.query]);
  const { exp, inc } = useMemo(() => totals(list), [list]);
  const limit = ui.txLimit || STEP;
  const shown = useMemo(() => list.slice(0, limit), [list, limit]);
  const filtered = isFiltered(f);
  // 연간·모든 기간 보기면 달이 바뀌는 자리에 경계 표시 (모든 기간은 연도까지)
  const monthMarks = !day && !undated && (all || ui.period.length === 4);
  const today = todayStr();
  const period = periodOf(ui.period);
  const current = today >= period.from && today <= period.to;

  const clearFilters = () => {
    setQuery.cancel();
    setUI({ txQuery: '', txType: 'all', txLimit: STEP });
    pushParams({ day: null, cat: null, acc: null, store: null, q: null, all: null, undated: null });
  };

  return (
    <div className="flex flex-col gap-3">
      <Filters day={day} catP={catP} acc={acc} storeP={storeP} all={all} undated={undated} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[14px] text-ink-2">
        <span>{num(list.length)}건</span>
        <span>지출 <b className="num text-ink">{won(exp)}</b></span>
        {inc > 0 && <span>수입 <b className="num text-good-ink">{won(inc)}</b></span>}
        {!store.unlocked && store.hiddenCount > 0 && <span className="inline-flex items-center gap-1 text-[13px] text-ink-3"><Icon name="eyeOff" className="size-4" />감춘 내역 제외</span>}
        {outside > 0 && (
          <span>다른 기간에도 {num(outside)}건 · <Button variant="link" onClick={() => pushParams({ all: '1', day: null })}>모든 기간 보기</Button></span>
        )}
        {undatedN > 0 && <Button variant="link" onClick={() => pushParams({ undated: '1' })}>날짜 확인 필요 {num(undatedN)}건</Button>}
      </div>
      {view === 'sheet'
        ? <Sheet cfg={cfg} list={shown} all={store.viewTxs()} monthMarks={monthMarks} filter={f} />
        : list.length
          ? <DayGroups cfg={cfg} list={shown} monthMarks={monthMarks} withYear={all} />
          : (
            <Card>
              <Empty
                action={filtered
                  ? <><Button variant="primary" onClick={clearFilters}>조건 지우기</Button><Button icon="plus" onClick={() => newTx()}>기록하기</Button></>
                  : current
                    ? <><Button variant="primary" icon="plus" onClick={() => newTx()}>기록하기</Button><Button icon="table" onClick={() => setUI({ txView: 'sheet' })}>시트에서 엑셀처럼 입력</Button></>
                    : <><Button variant="primary" onClick={() => setUI({ period: today.slice(0, 7), txLimit: STEP })}>이번 달로</Button><Button icon="plus" onClick={() => newTx()}>기록하기</Button></>}
              >
                {emptyText(period, today, filtered)}
              </Empty>
            </Card>
          )}
      {list.length > limit && <More rest={list.length - limit} />}
    </div>
  );
}

/** 남은 내역: 끝에 가까워지면 저절로 더 불러오고, 단추는 그래도 남겨 둔다 */
function More({ rest }: { rest: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    // 새로 만들 때마다 지금 보이는지 한 번 알려 준다: 불러온 뒤에도 아직 가까우면 이어서 더
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) more(); }, { rootMargin: '0px 0px 1500px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [rest]);
  return (
    <div ref={ref} className="flex justify-center py-2">
      <Button onClick={more}>{moreLabel(rest, STEP)}</Button>
    </div>
  );
}

/** 날짜별 묶음. monthMarks: 달이 바뀌는 자리에 경계 표시 (withYear: 연도까지) */
const DayGroups = memo(function DayGroups({ cfg, list, monthMarks, withYear }: { cfg: Config; list: Tx[]; monthMarks: boolean; withYear: boolean }) {
  const groups = useMemo(() => groupDays(list), [list]);
  return (
    <div className="flex flex-col gap-3">
      {groups.map(({ day, txs }, i) => {
        const ym = day.slice(0, 7);
        const newMonth = monthMarks && !!ym && ym !== groups[i - 1]?.day.slice(0, 7);
        return (
          <Fragment key={day || '?'}>
            {newMonth && <h2 className={cn('px-1', i > 0 && 'pt-3')}><MonthMark ym={ym} year={withYear} /></h2>}
            <DaySection cfg={cfg} day={day} txs={txs} />
          </Fragment>
        );
      })}
    </div>
  );
});

/** 하루치 (day '' = 날짜 확인 필요). 같은 거래들이면 다시 그리지 않는다 (더 불러올 때 위쪽 날짜는 그대로) */
const DaySection = memo(function DaySection({ cfg, day, txs }: { cfg: Config; day: string; txs: Tx[] }) {
  const total = txs.reduce((s, t) => s + (txType(t) === 'expense' ? Number(t.amount) || 0 : 0), 0);
  const totalText = dayTotalText(total); // 환불이 더 큰 날은 '+10,000원' (환불 줄의 금액처럼)
  return (
    <section className="card-surface px-2.5 pt-2 pb-1.5">
      <header className="flex items-center justify-between px-2.5 pt-1 pb-1.5 text-[13.5px]">
        <b className="font-semibold">{day ? fmtDay(day) : '날짜 확인 필요'}</b>
        {totalText ? <span className={cn('num', total < 0 ? 'text-good-ink' : 'text-ink-2')}>{totalText}</span> : null}
      </header>
      <ul className="flex flex-col">{txs.map((t) => <TxRow key={t.id} cfg={cfg} t={t} onOpen={editTx} />)}</ul>
    </section>
  );
}, (a, b) => a.cfg === b.cfg && a.day === b.day && a.txs.length === b.txs.length && a.txs.every((t, i) => t === b.txs[i]));

/** 좁은 화면 (Tailwind sm 미만) */
const NARROW = '(max-width: 639.98px)';
function useNarrow() {
  return useSyncExternalStore(
    (cb) => { const m = matchMedia(NARROW); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => matchMedia(NARROW).matches,
    () => false,
  );
}

function Filters({ day, catP, acc, storeP, all, undated }: { day: string | null; catP: string | null; acc: string | null; storeP: string | null; all: boolean; undated: boolean }) {
  const { store } = useData();
  const ui = useUI();
  const narrow = useNarrow();
  const cfg = store.config;
  const [q, setQ] = useState(ui.txQuery);
  const typing = useRef(false);
  useEffect(() => { if (!typing.current) setQ(ui.txQuery); }, [ui.txQuery]);
  // 지출·수입의 대분류와 소분류 (홈·통계의 소분류 링크 #/tx?cat=관리 도 목록에 있는 값)
  const catGroupsF = useMemo(() => [{ label: '　', options: [{ value: 'all', label: '전체 분류' }] }, ...catFilterGroups(cfg)], [cfg]);
  const chip = (label: string, key: string, aria: string) => (
    <Chip tone="filter">
      {label}
      <button type="button" aria-label={aria} onClick={() => setParam(key, null)} className="grid size-5 cursor-pointer place-items-center rounded-full hover:bg-accent/15"><Icon name="x" className="size-3.5" /></button>
    </Chip>
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[14rem] flex-1">
          <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 size-[18px] -translate-y-1/2 text-ink-3" />
          <Input
            type="search"
            value={q}
            onValueChange={(v) => {
              typing.current = true;
              setQ(v);
              setQuery(v);
              setTimeout(() => { typing.current = false; }, 200);
              if (getRoute().params.has('q')) replaceParams({ q: null }); // 고쳐 쓰면 주소의 검색어는 지운다
            }}
            placeholder={narrow ? '검색' : SEARCH_HINT}
            title={SEARCH_HINT}
            aria-label="검색"
            className="pl-9"
          />
        </label>
        <Select value={ui.txType || 'all'} onChange={(v) => setUI({ txType: v || 'all', txLimit: STEP })} options={TYPE_OPTIONS} aria-label="유형" className="w-[8.25rem]" />
        <Select value={catP || 'all'} onChange={(v) => setParam('cat', v && v !== 'all' ? v : null)} groups={catGroupsF} aria-label="분류" className="w-auto min-w-[7.5rem]" />
        <Segmented
          size="sm"
          aria-label="보기"
          value={ui.txView === 'sheet' ? 'sheet' : 'list'}
          onChange={(v) => setUI({ txView: v, txLimit: STEP })} // 바꾼 보기는 처음 300건부터 (시트가 한꺼번에 수천 줄을 그리지 않게)
          items={[{ value: 'list', label: '목록', icon: 'list' }, { value: 'sheet', label: '시트', icon: 'table', title: '엑셀처럼 칸에 바로 입력' }]}
        />
      </div>
      {(day || catP || acc || storeP || all || undated) && (
        <div className="flex flex-wrap gap-2">
          {all && chip('모든 기간', 'all', '모든 기간 보기 해제')}
          {undated && chip('날짜 확인 필요', 'undated', '날짜 확인 필요 보기 해제')}
          {day && chip(fmtDay(day), 'day', '날짜 필터 해제')}
          {catP && chip(catP, 'cat', '분류 필터 해제')}
          {acc && chip(entityName(cfg, acc), 'acc', '계좌 필터 해제')}
          {storeP && chip(storeP, 'store', '가게 필터 해제')}
        </div>
      )}
    </>
  );
}
