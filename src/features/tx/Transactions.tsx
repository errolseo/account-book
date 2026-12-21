// 내역: 날짜별 묶음 목록 / 시트(엑셀처럼 바로 입력), 검색(자유 필드 포함)·필터
import { useEffect, useMemo, useRef, useState } from 'react';
import { won, num, fmtDay, fmtMonth, debounce } from '../../lib/util.ts';
import { txType, catInfo, TYPE_LABEL } from '../../lib/model.ts';
import { entityName } from '../../lib/ledger.ts';
import { parseQuery, matchTx, touches } from '../../lib/analytics.ts';
import type { Tx } from '../../lib/types.ts';
import { useStore, useUI, useRoute, setUI, setParam } from '../../state/hooks.ts';
import { editTx, newTx } from '../../actions.ts';
import { Button } from '../../components/ui/Button.tsx';
import { Input } from '../../components/ui/Field.tsx';
import { Select } from '../../components/ui/Select.tsx';
import { Segmented } from '../../components/ui/Segmented.tsx';
import { Chip } from '../../components/ui/Chip.tsx';
import { Card, Empty } from '../../components/ui/Card.tsx';
import { TxRow } from '../../components/tx.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Sheet, copySheet } from './Sheet.tsx';

const TYPE_OPTIONS = [{ value: 'all', label: '전체 유형' }, ...Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))];
const byDateDesc = (a: Tx, b: Tx) => ((a.date || '') < (b.date || '') ? 1 : (a.date || '') > (b.date || '') ? -1 : 0);
const setQuery = debounce((v: string) => setUI({ txQuery: v, txLimit: 300 }), 160);

export function Transactions() {
  const { store, version } = useStore();
  const ui = useUI();
  const { params } = useRoute();
  const cfg = store.config;
  const day = params.get('day'), catP = params.get('cat'), acc = params.get('acc');
  const scope = ui.txScope || 'month';
  const typeF = ui.txType || 'all';
  const view = ui.txView === 'sheet' ? 'sheet' : 'list';

  const { all, list } = useMemo(() => {
    const all = store.viewTxs();
    let list = all;
    if (day) list = list.filter((t) => (t.date || '').startsWith(day));
    else if (scope === 'month') list = list.filter((t) => (t.date || '').startsWith(ui.month));
    if (typeF !== 'all') list = list.filter((t) => txType(t) === typeF);
    if (catP) list = list.filter((t) => t.cat === catP || catInfo(cfg, t.cat).major.name === catP);
    if (acc) list = list.filter((t) => touches(cfg, t, acc));
    const parsed = parseQuery(ui.txQuery);
    if (parsed.length) list = list.filter((t) => matchTx(cfg, t, parsed));
    return { all, list: [...list].sort(byDateDesc) };
  }, [version, day, catP, acc, scope, typeF, ui.month, ui.txQuery]);

  let exp = 0, inc = 0;
  for (const t of list) {
    if (txType(t) === 'expense') exp += Number(t.amount) || 0;
    else if (txType(t) === 'income') inc += Number(t.amount) || 0;
  }
  const limit = ui.txLimit || 300;
  const shown = list.slice(0, limit);
  const filtered = !!(ui.txQuery || catP || day || acc);

  return (
    <div className="flex flex-col gap-3">
      <Filters day={day} catP={catP} acc={acc} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[14px] text-ink-2">
        <span>{num(list.length)}건</span>
        <span>지출 <b className="num text-ink">{won(exp)}</b></span>
        {inc > 0 && <span>수입 <b className="num text-good-ink">{won(inc)}</b></span>}
        {!store.unlocked && store.hiddenCount > 0 && <span className="inline-flex items-center gap-1 text-[13px] text-ink-3"><Icon name="eyeOff" className="size-4" />감춘 내역 제외</span>}
      </div>
      {view === 'sheet'
        ? <Sheet cfg={cfg} list={shown} all={all} onCopy={() => copySheet(list)} />
        : list.length
          ? <DayGroups list={shown} />
          : (
            <Card>
              <Empty action={<><Button variant="primary" icon="plus" onClick={() => newTx()}>기록하기</Button><Button icon="table" onClick={() => setUI({ txView: 'sheet' })}>시트에서 엑셀처럼 입력</Button></>}>
                {filtered ? '조건에 맞는 내역이 없습니다.' : '아직 기록이 없습니다.'}
              </Empty>
            </Card>
          )}
      {list.length > limit && (
        <div className="flex justify-center py-2">
          <Button onClick={() => setUI({ txLimit: limit + 300 })}>{num(list.length - limit)}건 더 보기</Button>
        </div>
      )}
    </div>
  );
}

function DayGroups({ list }: { list: Tx[] }) {
  const { store } = useStore();
  const cfg = store.config;
  const groups = new Map<string, Tx[]>();
  for (const t of list) {
    const d = (t.date || '').slice(0, 10);
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d)!.push(t);
  }
  return (
    <div className="flex flex-col gap-3">
      {[...groups].map(([d, arr]) => {
        const total = arr.reduce((s, t) => s + (txType(t) === 'expense' ? Number(t.amount) || 0 : 0), 0);
        return (
          <section key={d} className="card-surface px-2.5 pt-2 pb-1.5">
            <header className="flex items-center justify-between px-2.5 pt-1 pb-1.5 text-[13.5px]">
              <b className="font-semibold">{d ? fmtDay(d) : '날짜 없음'}</b>
              {total ? <span className="num text-ink-2">−{num(total)}원</span> : null}
            </header>
            <ul className="flex flex-col">{arr.map((t) => <TxRow key={t.id} cfg={cfg} t={t} onOpen={editTx} />)}</ul>
          </section>
        );
      })}
    </div>
  );
}

function Filters({ day, catP, acc }: { day: string | null; catP: string | null; acc: string | null }) {
  const { store } = useStore();
  const ui = useUI();
  const cfg = store.config;
  const [q, setQ] = useState(ui.txQuery);
  const typing = useRef(false);
  useEffect(() => { if (!typing.current) setQ(ui.txQuery); }, [ui.txQuery]);
  const catOptions = [{ value: '', label: '전체 분류' }, ...cfg.categories.map((c) => ({ value: c.name, label: `${c.icon && c.icon !== '·' ? c.icon + ' ' : ''}${c.name}` }))];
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
            onValueChange={(v) => { typing.current = true; setQ(v); setQuery(v); setTimeout(() => { typing.current = false; }, 200); }}
            placeholder="검색 — 가게, 내역, #태그, with:엄마, >10000"
            aria-label="검색"
            className="pl-9"
          />
        </label>
        <Select value={ui.txType || 'all'} onChange={(v) => setUI({ txType: v || 'all', txLimit: 300 })} options={TYPE_OPTIONS} aria-label="유형" className="w-auto min-w-[7.5rem]" />
        <Select value={catP || ''} onChange={(v) => setParam('cat', v || null)} options={catOptions} placeholder="전체 분류" aria-label="분류" className="w-auto min-w-[7.5rem]" />
        {!day && (
          <Segmented
            size="sm"
            aria-label="기간"
            value={ui.txScope || 'month'}
            onChange={(v) => setUI({ txScope: v, txLimit: 300 })}
            items={[{ value: 'month', label: fmtMonth(ui.month) }, { value: 'all', label: '전체 기간' }]}
          />
        )}
        <Segmented
          size="sm"
          aria-label="보기"
          value={ui.txView === 'sheet' ? 'sheet' : 'list'}
          onChange={(v) => setUI({ txView: v })}
          items={[{ value: 'list', label: '목록', icon: 'list' }, { value: 'sheet', label: '시트', icon: 'table', title: '엑셀처럼 칸에 바로 입력' }]}
        />
      </div>
      {(day || catP || acc) && (
        <div className="flex flex-wrap gap-2">
          {day && chip(fmtDay(day), 'day', '날짜 필터 해제')}
          {catP && chip(catP, 'cat', '분류 필터 해제')}
          {acc && chip(entityName(cfg, acc), 'acc', '계좌 필터 해제')}
        </div>
      )}
    </>
  );
}
