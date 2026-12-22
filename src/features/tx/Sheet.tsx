// 시트 보기: 엑셀처럼 칸에 바로 입력하는 내역 표 (날짜·가게·분류·금액·내역).
// 결제수단·메모는 표에 보이지 않고 뒤에서 저장된다: 새 줄을 추가할 때 같은 가게의 지난 기록에서 가장 많이 쓴 결제수단,
// 기록이 없으면 가장 최근 결제수단으로 정하고, 고칠 때는 자세히 편집(연필)에서 고친다. 등록되지 않은 결제수단은 연필 자리에 경고로 보인다.
// 맨 위 줄에 새 내역을 적고 Enter → 추가. 기존 칸을 고치고 Enter/Tab/다른 곳 클릭 → 저장. 읽을 수 없는 값은 칸에 남아 빨갛게 보인다.
// Ctrl/⌘+Z 는 시트에서 한 변경(칸 고치기·추가·삭제·붙여넣기)을 되돌리고, Ctrl/⌘+Shift+Z 는 다시 한다 (sheetUndo.ts).
// 여러 칸을 붙여넣으면(엑셀 복사) 열을 맞춰 보는 창이 뜬다.
// 줄의 연필·휴지통은 마우스를 올리거나 줄에 포커스가 있을 때만 보인다. 터치 화면은 연필만 늘 보이고, 삭제는 편집 창에서.
// 좁은 화면은 날짜를 '19일'처럼 짧게 보이고(시각은 편집 창), 표를 덜 민다.
// 표 안에 세로 스크롤을 두지 않는다: 페이지가 스크롤되고 머리글은 위쪽 바 아래에 붙는다.
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { num, fmtCellDate, todayStr, nowStr, isDataDate } from '../../lib/util.ts';
import { periodOf, anchorYm } from '../../lib/period.ts';
import { txType, catInfo, typeLabel, lineList } from '../../lib/model.ts';
import { netOf, type NetLine } from '../../lib/net.ts';
import { Popover } from '@base-ui/react/popover';
import { entityName, getAccount } from '../../lib/ledger.ts';
import { txTitle, fmtUnitsSigned } from '../../lib/format.ts';
import { isMultiCell, SHEET_COLS, type SheetCol } from '../../lib/paste.ts';
import { EMPTY_DRAFT, SHEET_HEAD, rowKind, rawAmount, draftToTx, fillDraft } from '../../lib/sheet.ts';
import { store } from '../../lib/store.ts';
import type { Config, Tx } from '../../lib/types.ts';
import { getUI, getRoute } from '../../state/hooks.ts';
import { editTx } from '../../actions.ts';
import { Button, IconButton } from '../../components/ui/Button.tsx';
import { toast } from '../../components/ui/Toast.tsx';
import { hasOverlay } from '../../components/ui/overlay.tsx';
import { isTypingTarget } from '../../components/ui/keys.ts';
import { cn, catColor, type CatColor } from '../../components/ui/cn.ts';
import { MonthMark, unknownCat, UNKNOWN_CAT_TIP } from '../../components/tx.tsx';
import { Icon, type IconName } from '../../components/Icon.tsx';
import { openPasteDialog } from './PasteDialog.tsx';
import { sheetHistory, undoKey, type Step } from './sheetUndo.ts';
import { flashRow, useFlash, runUndo, undoNow, deleteRow } from './sheetActions.ts';
import {
  unknownPays, rowName, narrowDate, dayOnlyFor, monthGroups, useNarrow, applyEdit, carryDraft, draftDateText, selectSoon, cellOnStored, CELL_IDLE,
  type CellState, type NewDraft,
} from './sheetView.ts';
import { filterOf, hiddenNote, isFiltered, sheetEmptyText, type ListFilter } from './list.ts';

// 화면을 옮겼다 와도 새 줄에 적던 내용은 남긴다
let savedDraft: NewDraft = { ...EMPTY_DRAFT };
/** '17'처럼 일만 적은 날짜를 읽는 달 (보는 기간, anchorYm) */
const anchorNow = (now: string) => anchorYm(periodOf(getUI().period), now.slice(0, 10));

/** 표에 보이는 열: 거래(날짜·가게) 다음에 내역 줄마다의 분류·금액·내역. 결제수단·메모는 저장만 하고 표에는 보이지 않는다 */
const COLS = ['date', 'store', 'cat', 'amount', 'item'] as const satisfies readonly SheetCol[];
type Col = (typeof COLS)[number];

/**
 * 열 너비 (표는 고정 배치: 넓은 화면에서는 페이지 폭에 맞추고, 좁은 화면에서만 가로로 민다). 남는 폭은 모두 내역.
 * 가게는 한글 12자(더 긴 이름은 끝을 …로 줄인다), 분류는 6자(색 표시 포함), 금액은 99,999,999 가 딱 들어가는 폭: 글꼴마다 글자 폭이 달라(맑은 고딕·애플 SD 고딕·Noto)
 * 그 화면의 칸 글자로 재서 표의 CSS 변수(--col-*)로 정한다 (useColWidths). 재기 전에는 넉넉한 값.
 * 좁은 화면은 날짜가 짧고('19일') 가게·분류 칸도 좁혀서 금액까지 첫 화면에 보인다.
 * 터치 화면의 동작 칸은 연필(또는 추가 단추)만큼
 */
const COL_W: Record<Col | 'acts', string> = {
  date: 'w-[7.5rem] max-md:w-[4rem]',
  store: 'w-[var(--col-store,12rem)] max-md:w-[6rem]',
  cat: 'w-[var(--col-cat,7.75rem)] max-md:w-[5.75rem]',
  amount: 'w-[var(--col-amount,6.25rem)]',
  item: '',
  acts: 'w-[84px] pointer-coarse:w-[3.75rem]',
};
/** 폭을 맞출 가장 긴 값: 가게 한글 12자, 분류 6자, 금액 99,999,999 */
const COL_TEXT = { store: '가'.repeat(12), cat: '가'.repeat(6), amount: '99,999,999' } as const;
/** 칸 안 여백: 칸(td) 2px씩 + 입력 8px씩. 분류는 색 표시(6px + 10px)도. 반올림 여유 2px */
const COL_PAD = { store: 22, cat: 38, amount: 22 } as const;

/**
 * 가게·분류·금액 열 폭을 그 화면의 칸 글자(14px, 터치·좁은 화면은 16px)로 재서 표에 --col-store 등으로 둔다.
 * 화면 폭(좁은 화면의 글자 크기)·터치 여부가 바뀌면 다시 잰다
 */
function useColWidths(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const measure = () => {
      const box = document.createElement('div');
      box.setAttribute('aria-hidden', 'true');
      box.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;left:0;top:0';
      host.parentElement?.append(box);
      for (const k of ['store', 'cat', 'amount'] as const) {
        const span = document.createElement('span');
        span.className = cn(CELL_TEXT, k === 'amount' && 'num');
        span.textContent = COL_TEXT[k];
        box.append(span);
        host.style.setProperty(`--col-${k}`, `${Math.ceil(span.getBoundingClientRect().width) + COL_PAD[k]}px`);
      }
      box.remove();
    };
    measure();
    void document.fonts?.ready.then(measure);
    const coarse = matchMedia('(pointer: coarse)');
    window.addEventListener('resize', measure);
    coarse.addEventListener('change', measure);
    return () => {
      window.removeEventListener('resize', measure);
      coarse.removeEventListener('change', measure);
    };
  }, [ref]);
}

/** 칸 글자 크기. 터치·좁은 화면은 16px (iOS 는 그보다 작은 칸을 누르면 화면을 확대한다) */
const CELL_TEXT = 'text-[14px] max-sm:text-[16px] pointer-coarse:text-[16px]';
/**
 * 칸 입력. 자동완성 목록(list) 단추는 숨기고 자리도 없앤다 (크롬은 display:none 만으로는 글자 칸 오른쪽에 그 자리를 남겨 글자가 일찍 잘린다)
 */
const cellInput =
  `block h-9 w-full min-w-0 border-0 bg-transparent px-2 ${CELL_TEXT} outline-none placeholder:text-ink-3 ` +
  'focus:bg-surface focus:shadow-[inset_0_0_0_2px_var(--accent)] rounded-[6px] ' +
  '[&::-webkit-calendar-picker-indicator]:hidden! [&::-webkit-calendar-picker-indicator]:m-0 [&::-webkit-calendar-picker-indicator]:w-0 [&::-webkit-calendar-picker-indicator]:p-0';
const badCell = 'shadow-[inset_0_0_0_2px_var(--crit)]';
/** 가게 칸: 열(한글 12자)보다 긴 이름은 끝을 … 로 (고칠 때는 다 보인다) */
const STORE_CUT = 'text-ellipsis';
/** 줄 동작(연필·휴지통): 마우스가 있는 화면에서는 줄에 올리거나 포커스가 있을 때만. 자리는 늘 차지해서 아무것도 밀리지 않는다 */
const reveal = 'transition-opacity pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100';

/**
 * 추가하거나 고친 줄이 지금 목록(기간·하루, 유형·분류·계좌·가게·검색어)에서 빠지면 알린다 (글은 list.ts hiddenNote: 목록과 같은 규칙).
 * 지운 것처럼 보이지 않게 알림에서 바로 되돌릴 수 있다
 */
function noteHidden(t: Tx, kind: 'add' | 'edit', step: Step | null) {
  const msg = hiddenNote(store.config, t, filterOf(getUI(), getRoute().params), kind, (id) => store.getTx(id));
  if (msg) toast(msg, 'info', step ? { action: { label: '되돌리기', fn: () => undoNow(step) } } : {});
}

/** monthMarks: 연간 보기면 달이 바뀌는 자리에 경계 줄. filter: 목록 조건 (빈 시트의 글) */
export function Sheet({ cfg, list, all, monthMarks, filter }: { cfg: Config; list: Tx[]; all: Tx[]; monthMarks: boolean; filter: ListFilter }) {
  const year = getUI().period.slice(0, 4);
  const flash = useFlash();
  const narrow = useNarrow();
  const dayOnly = narrow && dayOnlyFor(list, monthMarks);
  const tableRef = useRef<HTMLTableElement>(null);
  useColWidths(tableRef);

  // Ctrl/⌘+Z: 칸 밖(삭제한 뒤 등)에 포커스가 있어도 시트의 마지막 변경을 되돌린다. 다른 입력칸·대화상자는 그곳의 되돌리기
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const k = undoKey(e);
      if (!k || e.defaultPrevented || hasOverlay() || isTypingTarget(e.target)) return;
      e.preventDefault();
      runUndo(k);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // 여러 칸짜리 붙여넣기 → 열 맞추기 창
  const onPaste = (e: ClipboardEvent<HTMLTableElement>) => {
    const input = (e.target as HTMLElement).closest('input[data-col]') as HTMLInputElement | null;
    const text = e.clipboardData.getData('text/plain');
    if (!input || !isMultiCell(text)) return;
    e.preventDefault();
    openPasteDialog(text, { startCol: SHEET_COLS.indexOf(input.dataset.col as SheetCol) });
  };

  // 연간 보기는 달마다 묶음(tbody)과 머리 줄. 같은 달이 떨어져 나오면 열쇠만 다르게. 다른 해의 내역이 섞이면(모든 기간) 연도까지
  const withYear = list.some((t) => isDataDate(t.date) && !t.date.startsWith(year));
  const seen = new Map<string, number>();
  const groups = monthGroups(list, monthMarks).map((g) => {
    const n = seen.get(g.ym ?? '') ?? 0;
    seen.set(g.ym ?? '', n + 1);
    return { ...g, key: `${g.ym ?? 'all'}${n ? `-${n}` : ''}` };
  });

  return (
    <>
      {/*
        넓은 화면: overflow-clip(스크롤 영역이 아님) → 머리글 sticky 가 페이지 스크롤에 붙는다. 좁은 화면만 가로 스크롤.
        relative: 표 안의 sr-only(절대 위치) 글이 이 상자 안에 잘리게. 없으면 좁은 화면에서 페이지가 표 폭만큼 넓어져
        아래 탭 막대·알림이 화면 밖으로 밀린다
      */}
      <div className="card-surface relative max-md:overflow-x-auto md:overflow-clip">
        <table ref={tableRef} onPaste={onPaste} className="w-full table-fixed border-separate border-spacing-0 text-[14px] max-md:min-w-155">
          <colgroup>
            {COLS.map((c) => <col key={c} className={COL_W[c]} />)}
            <col className={COL_W.acts} />
          </colgroup>
          <thead>
            <tr>
              {COLS.map((c) => (
                <th key={c} className={cn('top-[var(--topbar-h)] z-10 border-b border-line bg-surface-2 px-2 py-2 text-left text-[12.5px] font-semibold text-ink-2 md:sticky', c === 'amount' && 'text-right')}>{SHEET_HEAD[c]}</th>
              ))}
              <th className="top-[var(--topbar-h)] z-10 border-b border-line bg-surface-2 md:sticky"><span className="sr-only">동작</span></th>
            </tr>
          </thead>
          <tbody>
            <NewRow cfg={cfg} all={all} />
          </tbody>
          {groups.map((g) => (
            <tbody key={g.key}>
              {g.ym != null && <MonthRow ym={g.ym} year={withYear} />}
              {g.rows.map((t) => <SheetRow key={t.id} cfg={cfg} t={t} year={year} flash={t.id === flash} narrow={narrow} dayOnly={dayOnly} />)}
            </tbody>
          ))}
        </table>
      </div>
      {!list.length && <p className="mt-3 text-[13px] text-ink-2">{sheetEmptyText(periodOf(filter.period), todayStr(), isFiltered(filter))}</p>}
      <Datalists cfg={cfg} all={all} />
    </>
  );
}

/**
 * 달 경계 줄: 그 달 묶음(tbody)의 머리. 입력 칸이 없어서 위아래 칸 이동은 이 줄을 건너뛴다.
 * ym '': 날짜를 읽을 수 없거나 없는 줄 묶음 (목록 보기와 같은 이름 '날짜 확인 필요')
 */
function MonthRow({ ym, year }: { ym: string; year: boolean }) {
  return (
    <tr>
      <th scope="rowgroup" colSpan={COLS.length + 1} className="border-b border-line bg-surface px-3 pt-3.5 pb-2 text-left font-normal">
        <MonthMark ym={ym} year={year} label={ym ? undefined : '날짜 확인 필요'} />
      </th>
    </tr>
  );
}

/* ---------- 칸 사이 이동 ---------- */
/** 같은 열의 위아래 칸 (달 묶음이 달라도 표 전체의 줄 순서로) */
function verticalNeighbor(input: HTMLInputElement, dir: 1 | -1) {
  const col = input.dataset.col;
  const tr = input.closest('tr');
  const rows = input.closest('table')?.rows;
  if (!tr || !rows) return null;
  for (let i = tr.rowIndex + dir; i >= 0 && i < rows.length; i += dir) {
    const el = rows[i].querySelector<HTMLInputElement>(`input[data-col="${col}"]`);
    if (el) return el;
  }
  return null;
}
const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229; // 한글 조합 중인 Enter 는 조합 확정용

/* ---------- 새 줄 ---------- */
function NewRow({ cfg, all }: { cfg: Config; all: Tx[] }) {
  const [draft, setDraftState] = useState<NewDraft>(savedDraft);
  const [errors, setErrors] = useState<Partial<Record<SheetCol, string>>>({});
  const rowRef = useRef<HTMLTableRowElement>(null);
  /** 칸에 들어온 뒤 글자를 쳤는지: 쳤으면 Ctrl/⌘+Z 는 그 칸의 글자 되돌리기, 아니면 시트의 되돌리기 */
  const typed = useRef(false);
  const errId = useId();
  const setDraft = (next: NewDraft) => { savedDraft = next; setDraftState(next); };
  /** 칸 하나를 적은 대로 (날짜 칸을 고치면 남긴 날이 아니라 적은 글로 읽는다) */
  const put = (c: SheetCol, v: string) => setDraft({ ...savedDraft, [c]: v, carried: c === 'date' ? false : savedDraft.carried });
  const input = (c: SheetCol) => rowRef.current?.querySelector<HTMLInputElement>(`input[data-col="${c}"]`) ?? null;
  /** 칸의 글. 남긴 날은 지금 보는 달에 맞춰 짧게 (draftDateText) */
  const shown = (c: SheetCol) => {
    if (c !== 'date') return draft[c];
    const now = nowStr();
    return draftDateText(draft, now, anchorNow(now));
  };

  const add = async () => {
    const d0 = savedDraft;
    // 표에 없는 결제수단은 추가할 때마다 정한다: 가게(또는 '[가게] 내용')의 지난 기록, 없으면 가장 최근 것. 빈 분류도 그 기록으로
    const d = fillDraft(cfg, all, d0);
    const ui = getUI();
    const now = nowStr();
    const r = draftToTx(cfg, d, { month: anchorNow(now), now });
    if (r.error != null) {
      setErrors({ [r.col]: r.error });
      input(r.col)?.focus(); // 보이지 않는 열(결제·메모)이면 알림만
      toast(r.error, 'warn');
      return;
    }
    const t = r.tx;
    const year = ui.period.slice(0, 4);
    // 같은 날 여러 건을 이어 쓰기 쉽게 그날만 남기고 비운다: 보는 기간을 바꿔도 그날로, 칸에는 짧게 (carryDraft). 저장이 비동기라 먼저 비워 둔다
    setDraft(carryDraft(d0, t.date!));
    setErrors({});
    flashRow(t.id);
    typed.current = false;
    const di = input('date');
    if (di) { di.focus(); selectSoon(di, typed); }
    try {
      await store.saveTx(t);
    } catch (e) {
      setDraft(d0); // 입력한 내용은 돌려놓는다
      toast(`추가하지 못했어요: ${(e as Error).message}`, 'error');
      return;
    }
    noteHidden(t, 'add', sheetHistory.added(t.id, rowName(cfg, t, year)));
  };

  /** 가게·내역을 적고 나가면 빈 분류를 그 가게(또는 같은 내역)의 지난 기록으로 미리 보인다. 결제수단은 추가할 때 정한다 */
  const autofill = () => {
    const d = savedDraft;
    if (d.cat.trim() || (!d.store.trim() && !d.item.trim())) return;
    const cat = fillDraft(cfg, all, d).cat;
    if (cat) setDraft({ ...d, cat });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>, c: SheetCol) => {
    if (composing(e)) return;
    const k = undoKey(e);
    if (k) {
      if (typed.current) return;
      e.preventDefault();
      runUndo(k);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.shiftKey) { add(); return; }
      const next = verticalNeighbor(e.currentTarget, -1);
      if (next) next.focus(); else e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      put(c, '');
      setErrors((x) => ({ ...x, [c]: undefined }));
    }
  };

  const info = draft.cat.trim() ? catInfo(cfg, draft.cat.trim()) : null;
  const cell = (c: SheetCol, placeholder: string, extra?: { list?: string; right?: boolean }) => (
    <td className="border-b border-line p-0.5">
      <div className="flex items-center">
        {c === 'cat' && info && <i aria-hidden className="ml-1.5 size-2.5 shrink-0 rounded-[3px]" style={{ background: catColor(info.major.color ?? 0) }} />}
        <input
          data-col={c}
          value={shown(c)}
          placeholder={placeholder}
          aria-label={`새 내역 ${SHEET_HEAD[c]}`}
          aria-invalid={errors[c] ? true : undefined}
          aria-describedby={errors[c] ? `${errId}${c}` : undefined}
          title={errors[c] || ''}
          list={extra?.list}
          autoComplete="off"
          spellCheck={false}
          onFocus={() => { typed.current = false; }}
          onChange={(e) => { typed.current = true; put(c, e.target.value); if (errors[c]) setErrors((x) => ({ ...x, [c]: undefined })); }}
          onKeyDown={(e) => onKeyDown(e, c)}
          onBlur={c === 'store' || c === 'item' ? autofill : undefined}
          className={cn(cellInput, extra?.right && 'text-right', c === 'store' && STORE_CUT, errors[c] && badCell)}
        />
        {errors[c] && <span id={`${errId}${c}`} className="sr-only">{errors[c]}</span>}
      </div>
    </td>
  );
  return (
    <tr ref={rowRef} className="bg-accent-wash/50">
      {cell('date', '오늘')}
      {cell('store', '가게', { list: 'dl-sheet-store' })}
      {cell('cat', '분류', { list: 'dl-sheet-cat' })}
      {cell('amount', '금액', { right: true })}
      {cell('item', '내역')}
      <td className="border-b border-line px-1.5 text-right"><Button size="sm" variant="primary" onClick={add} title="추가 (Enter). 결제수단·할부까지 자세히 적으려면 표 밖에서 N">추가</Button></td>
    </tr>
  );
}

/* ---------- 기존 줄 ---------- */
const SheetRow = memo(function SheetRow({ cfg, t, year, flash, narrow, dayOnly }: { cfg: Config; t: Tx; year: string; flash: boolean; narrow: boolean; dayOnly: boolean }) {
  // 저장된 줄의 내용 (칸의 rev). 감춘 내역은 저장소가 바뀔 때마다 새 객체라 객체가 아니라 내용으로 본다
  const rev = useMemo(() => JSON.stringify(t), [t]);
  const kind = rowKind(t);
  const name = rowName(cfg, t, year);
  const unknown = unknownPays(cfg, t);
  // 좁은 화면: '19일'만 (고칠 때는 날짜만, 시각은 그대로 남는다)
  const date = narrow ? narrowDate(t.date, year, dayOnly) : { value: fmtCellDate(t.date, year), raw: undefined };
  const acts = (
    <td className="border-b border-line px-1 whitespace-nowrap">
      <span className="flex items-center justify-end">
        {t.hidden && <span title="감춘 내역" className="px-1 text-hidden"><Icon name="eyeOff" className="size-4" /></span>}
        {unknown.length
          ? (
            // 표에 결제 칸이 없으니 등록되지 않은 결제수단은 연필 자리에 늘 보이게 (tx-ui#7)
            <IconButton
              icon="alert"
              size="sm"
              label={`등록되지 않은 결제수단: ${unknown.join(', ')} — 눌러서 고치기`}
              onClick={() => editTx(t)}
              className="text-ink [background:color-mix(in_srgb,var(--warn)_25%,var(--surface))] hover:text-ink hover:[background:color-mix(in_srgb,var(--warn)_40%,var(--surface))]"
            />
          )
          : <IconButton icon="edit" size="sm" label={`자세히 편집: ${name}`} title="자세히 편집 (결제수단·메모·여러 내역·할부·적립·감추기)" onClick={() => editTx(t)} className={reveal} />}
        <IconButton icon="trash" size="sm" label={`삭제: ${name}`} title="삭제" onClick={() => deleteRow(t, name)} className={cn(reveal, 'pointer-coarse:hidden')} />
      </span>
    </td>
  );
  const rowCls = cn(
    'group transition-colors duration-700',
    t.hidden && 'bg-hidden/6',
    flash && 'bg-good/18 duration-0',
  );
  if (kind === 'other') {
    const type = txType(t);
    const [ttl, st] = txTitle(cfg, t);
    // 포인트·잔액 설정은 그 계좌의 단위: 원이 아니면(포인트 P·마일 등) 숫자만
    return (
      <tr data-id={t.id} className={cn(rowCls, 'text-ink-2')}>
        <td className="truncate border-b border-line px-2 py-2 num">{date.value}</td>
        {/* 유형(이체·잔액 설정 …)은 가게·분류 자리에: 금액 칸에는 금액만 (좁은 화면의 금액 칸이 좁다) */}
        <td colSpan={2} className="truncate border-b border-line px-2 py-2 text-[12.5px] text-ink-3">{typeLabel(type)}</td>
        <td className="truncate border-b border-line px-2 py-2 text-right num">{num(t.amount ?? t.balance)}</td>
        <td className="truncate border-b border-line px-2 py-2">{ttl}{st && <span className="text-ink-3"> {st}</span>}</td>
        {acts}
      </tr>
    );
  }
  const { major } = catInfo(cfg, t.cat);
  const knownCat = !unknownCat(cfg, t.cat); // 목록 보기(TxRow)·확인 필요와 같은 기준 ('대분류/소분류'·분류 별칭은 아는 분류)
  const income = kind === 'income';
  const save = (col: SheetCol) => (value: string) => commitCell(t.id, col, value, name);
  // 금액 칸은 최종 금액: 할인과 적립(원화 가치)까지 뺀 금액 (lib/net.ts). 칸을 고칠 때는 낸 금액(원문)을 고친다.
  // 내역 줄로 나뉜 거래: 윗줄에 첫 내역, 나머지 내역은 아래 줄에 (가게 자리에 ㄴ). 줄마다 분류·금액·내역.
  // 거래 전체 할인·적립은 줄마다 나눠 그 줄의 할인·적립으로. 줄의 분류·금액·내역은 자세히 편집에서 고친다
  // (줄마다 분류를 적지 않았으면 윗줄의 분류 칸은 거래의 분류라 바로 고칠 수 있다)
  const { net, lines } = netOf(cfg, t);
  const multi = lines.length > 0;
  const lineCats = multi && lineList(t).some((l) => l.cat);
  const lineCat = (l: NetLine) => {
    const hit = catInfo(cfg, l.cat), odd = unknownCat(cfg, l.cat);
    return (
      <LinesCell t={t} col="cat" title={odd ? UNKNOWN_CAT_TIP : hit.major.name} warn={odd} className="gap-2">
        {l.cat && <i aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ background: catColor(hit.major.color ?? 0) }} />}
        <span className="min-w-0 truncate">{l.cat}</span>
      </LinesCell>
    );
  };
  const lineAmount = (l: NetLine) => (
    <LinesCell t={t} col="amount" title={EDIT_TIP} className={cn('justify-end num', income && 'text-good-ink')}>
      {num(l.net)}
    </LinesCell>
  );
  // 내역 칸에는 이름만. 할인·적립은 아이콘으로 (누르면 팝업)
  const lineItem = (l: NetLine) => (
    <ItemCell t={t} title={EDIT_TIP} text={l.item}>
      <DetailPop icon="tag" title="할인" rows={l.discounts.map((x) => [x.name || '할인', num(-x.amount)])} />
      <DetailPop icon="point" title="적립" rows={l.earns.map((e) => [entityName(cfg, e.point), fmtUnitsSigned(getAccount(cfg, e.point), e.amount)])} />
    </ItemCell>
  );
  return (
    <>
    <tr data-id={t.id} className={rowCls}>
      <Cell col="date" value={date.value} raw={date.raw} rev={rev} label={name} onCommit={save('date')} />
      <Cell col="store" value={t.store || ''} rev={rev} label={name} list="dl-sheet-store" className={STORE_CUT} onCommit={save('store')} />
      {lineCats
        ? lineCat(lines[0])
        : (
          <Cell
            col="cat"
            value={t.cat || ''}
            rev={rev}
            label={name}
            list="dl-sheet-cat"
            warn={!knownCat}
            title={knownCat ? major.name : UNKNOWN_CAT_TIP}
            swatch={t.cat ? major.color ?? 0 : null}
            onCommit={save('cat')}
          />
        )}
      {multi
        ? lineAmount(lines[0])
        : <Cell col="amount" value={num(net)} raw={rawAmount(t)} rev={rev} label={name} title={t.expr ? `=${t.expr}` : undefined} right className={income ? 'text-good-ink' : undefined} onCommit={save('amount')} />}
      {multi
        ? lineItem(lines[0])
        : <Cell col="item" value={t.item || ''} rev={rev} label={name} onCommit={save('item')} />}
      {acts}
    </tr>
    {multi && lines.slice(1).map((l, i) => (
      <tr key={i} data-line-of={t.id} className={rowCls}>
        <td className="border-b border-line" />
        <td aria-hidden className="border-b border-line py-2 pl-2.5 text-ink-3">ㄴ</td>
        {lineCat(l)}
        {lineAmount(l)}
        {lineItem(l)}
        <td className="border-b border-line" />
      </tr>
    ))}
    </>
  );
});

const EDIT_TIP = '눌러서 자세히 편집';

/**
 * 여러 내역 줄의 내역 칸: 이름(누르면 자세히 편집)과 그 뒤의 할인·적립 아이콘(DetailPop).
 * 칸 어디를 눌러도 자세히 편집이고, 아이콘과 팝업 안을 누를 때만 열지 않는다
 */
function ItemCell({ t, title, text, children }: { t: Tx; title?: string; text: string; children?: ReactNode }) {
  return (
    <td className="border-b border-line p-0.5">
      <div onClick={() => editTx(t)} className="flex h-8 min-w-0 cursor-pointer items-center gap-0.5 rounded-[6px] px-1.5 hover:bg-surface-2">
        <button type="button" data-col="item" title={title} className="min-w-0 cursor-pointer truncate text-left">{text}</button>
        {children}
      </div>
    </td>
  );
}

const POP_TONE: Partial<Record<IconName, string>> = { tag: 'text-accent-ink', point: 'text-good-ink' };
/** 할인·적립 아이콘: 누르면 [이름, 금액] 줄을 팝업으로. 줄이 없으면 그리지 않는다 */
function DetailPop({ icon, title, rows }: { icon: IconName; title: string; rows: Array<[string, string]> }) {
  if (!rows.length) return null;
  return (
    // 팝업은 포털이지만 React 이벤트는 여기까지 올라온다: 칸의 '자세히 편집'으로 번지지 않게
    <span onClick={(e) => e.stopPropagation()} className="contents">
      <Popover.Root>
        <Popover.Trigger
          aria-label={`${title} ${rows.length}건 보기`}
          title={title}
          className={cn('inline-grid size-6 shrink-0 cursor-pointer place-items-center rounded-[6px] hover:bg-surface data-popup-open:bg-surface', POP_TONE[icon])}
        >
          <Icon name={icon} className="size-4" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={6} className="z-50">
            <Popover.Popup className="max-w-[280px] min-w-[160px] origin-[var(--transform-origin)] rounded-[10px] bg-surface px-3 py-2 text-ink shadow-pop ring-1 ring-line outline-none transition-[scale,opacity] duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:opacity-0">
              <Popover.Title className="mb-1 text-xs font-semibold text-ink-2">{title}</Popover.Title>
              <ul className="flex flex-col gap-0.5 text-[13px]">
                {rows.map(([name, value], i) => (
                  <li key={i} className="flex items-baseline justify-between gap-4">
                    <span className="min-w-0 truncate">{name}</span>
                    <b className="num shrink-0 font-semibold">{value}</b>
                  </li>
                ))}
              </ul>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </span>
  );
}

/**
 * 칸에서 바로 고칠 수 없는 값 (누르면 자세히 편집). col: 그 열 (줄이 빠져 포커스를 옮길 때 같은 열을 찾는다).
 * warn: 알 수 없는 분류 (고칠 수 있는 칸처럼 노란 바탕)
 */
function LinesCell({ t, col, title, warn, className, children }: { t: Tx; col: SheetCol; title?: string; warn?: boolean; className?: string; children: ReactNode }) {
  return (
    <td className={cn('border-b border-line p-0.5', warn && 'bg-warn/15')}>
      <button
        type="button"
        data-col={col}
        title={title}
        onClick={() => editTx(t)}
        className={cn('flex h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-1.5 text-left hover:bg-surface-2', className)}
      >
        {children}
      </button>
    </td>
  );
}

/**
 * 칸 하나를 저장한다 (되돌리기에 쌓는다). 저장하지 못하면 그 까닭: 칸에 남아 빨갛게 보인다
 * (나눠 낸 결제의 금액을 고칠 수 없을 때 등, lib/sheet.ts applyCell). 환불 줄은 원래 결제를 넘겨 적립 되돌리기도 다시 계산한다
 */
async function commitCell(id: string, col: SheetCol, value: string, name: string): Promise<string | null> {
  const t = store.getTx(id);
  if (!t) return null;
  const r = applyEdit(store.config, t, col, value, (x) => store.getTx(x));
  if (r.error != null) return r.error;
  if (r.unchanged) return null;
  const done = sheetHistory.edit(id, `${name} ${SHEET_HEAD[col]}`, SHEET_HEAD[col]);
  try {
    await store.saveTx(r.tx, id);
  } catch (e) {
    return `저장하지 못했어요: ${(e as Error).message}`;
  }
  noteHidden(r.tx, 'edit', done());
  return null;
}

/** 포커스가 옮겨 가던 곳: 그 줄(id·표 안의 순서)과 열 */
interface Spot { el: HTMLElement; table: HTMLTableElement; id?: string; index: number; col?: string }
function spotOf(next: EventTarget | null): Spot | null {
  if (!(next instanceof HTMLElement)) return null;
  const tr = next.closest('tr'), table = tr?.closest('table');
  return tr && table ? { el: next, table, id: tr.dataset.id, index: tr.rowIndex, col: next.dataset.col } : null;
}
/**
 * 고친 줄이 목록에서 빠지거나(다른 달·조건 밖) 다른 자리로 옮겨 그려지면, 그 줄로 가던 포커스(Tab)가 페이지로 떨어진다.
 * 그러면 가려던 칸으로: 줄이 옮겨 갔으면 그 줄, 빠졌으면 그 자리에 온 줄(없으면 윗줄)의 같은 열. 포커스가 다른 곳에 있으면 그대로 (uitx-5)
 */
function refocus(s: Spot) {
  requestAnimationFrame(() => {
    const a = document.activeElement;
    if (a && a !== document.body) return;
    if (s.el.isConnected) { s.el.focus(); return; }
    const sel = `[data-col="${s.col ?? 'date'}"]`; // 칸(input) 또는 여러 내역 줄의 단추
    const rows = s.table.rows;
    const moved = s.id ? [...rows].find((r) => r.dataset.id === s.id) : undefined;
    let el = moved?.querySelector<HTMLElement>(sel) ?? null;
    for (let i = s.index; !el && i < rows.length; i++) el = rows[i].querySelector<HTMLElement>(sel);
    for (let i = Math.min(s.index, rows.length) - 1; !el && i >= 0; i--) el = rows[i].querySelector<HTMLElement>(sel);
    el?.focus();
  });
}

/**
 * 고칠 수 있는 칸. 보일 때는 표시값(value), 고칠 때는 원문(raw: 금액 식, 좁은 화면의 날짜).
 * 칸을 떠나면(Tab·Enter·클릭) 바뀐 경우에만 저장한다. 저장하지 못한 값은 고치거나 Esc 를 누르거나 저장된 줄이 바뀔 때까지 칸에 남는다.
 * Esc 는 저장된 값으로 되돌리기. label: 줄 이름 (스크린리더가 '금액 · 12-17 스타벅스'처럼 읽는다).
 * rev: 저장된 줄의 내용. 편집 창·되돌리기·동기화로 바뀌면 이 칸의 글자가 그대로여도 저장하지 못한 값을 버린다 (ui-1)
 */
function Cell({ col, value, raw, rev, label, onCommit, list, right, warn, title, swatch = null, placeholder, className }: {
  col: SheetCol; value: string; raw?: string; rev: string; label: string; onCommit: (v: string) => Promise<string | null>;
  list?: string; right?: boolean; warn?: boolean; title?: string; swatch?: CatColor | null; placeholder?: string; className?: string;
}) {
  const [st, setSt] = useState<CellState>(CELL_IDLE);
  const { edit, pending, bad } = st;
  const set = (patch: Partial<CellState>) => setSt((s) => ({ ...s, ...patch }));
  /** 칸에 들어온 뒤 글자를 쳤는지: 쳤으면 Ctrl/⌘+Z 는 그 칸의 글자 되돌리기, 아니면 시트의 되돌리기 */
  const typed = useRef(false);
  const errId = useId();
  const orig = raw ?? value;
  // 저장된 줄이 바뀌면(저장·되돌리기·편집 창·동기화) 임시 값과 저장하지 못한 값은 버리고, 칸에 있지만 아직 치지 않았으면 새 값을 보인다
  useEffect(() => {
    const ty = typed.current;
    setSt((s) => cellOnStored(s, orig, ty));
  }, [value, orig, rev]);
  const shown = edit ? edit.value : bad ? bad.value : pending ?? value;
  /** next: 포커스가 옮겨 가는 곳 (blur 의 relatedTarget) */
  const finish = async (el: HTMLInputElement, next: EventTarget | null) => {
    if (!edit) return;
    const v = edit.value;
    if (v === edit.orig) { set({ edit: null, bad: null }); return; } // 저장된 값 그대로
    if (bad && v === bad.value) { set({ edit: null }); return; } // 같은 잘못된 값: 알림을 되풀이하지 않는다
    set({ edit: null, pending: v });
    const spot = spotOf(next);
    const error = await onCommit(v);
    set({ pending: null, bad: error ? { value: v, error } : null });
    if (error) toast(error, 'warn');
    else if (spot) refocus(spot);
    if (document.activeElement !== el) el.scrollLeft = 0;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    const k = undoKey(e);
    if (k) {
      if (typed.current) return;
      e.preventDefault();
      runUndo(k);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const next = verticalNeighbor(e.currentTarget, e.shiftKey ? -1 : 1);
      if (next) next.focus(); else e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSt((s) => ({ ...s, edit: s.edit && { ...s.edit, value: s.edit.orig }, bad: null }));
      typed.current = false;
      e.currentTarget.select();
    }
  };
  let body: ReactNode = (
    <input
      data-col={col}
      value={shown}
      list={list}
      placeholder={placeholder}
      aria-label={`${SHEET_HEAD[col]} · ${label}`}
      aria-invalid={bad ? true : undefined}
      aria-describedby={bad ? errId : undefined}
      title={bad?.error}
      autoComplete="off"
      spellCheck={false}
      onFocus={(e) => {
        typed.current = false;
        set({ edit: { value: bad ? bad.value : orig, orig } });
        if (raw != null || bad) selectSoon(e.currentTarget, typed);
      }}
      onChange={(e) => {
        typed.current = true;
        const v = e.target.value;
        setSt((s) => ({ ...s, edit: { orig: s.edit?.orig ?? orig, value: v } }));
      }}
      onBlur={(e) => finish(e.currentTarget, e.relatedTarget)}
      onKeyDown={onKeyDown}
      className={cn(cellInput, right && 'num text-right', className, bad && badCell)}
    />
  );
  if (swatch != null) {
    body = (
      <div className="flex items-center">
        {swatch != null && <i aria-hidden className="ml-1.5 size-2.5 shrink-0 rounded-[3px]" style={{ background: catColor(swatch) }} />}
        {body}
      </div>
    );
  }
  return (
    <td title={title} className={cn('border-b border-line p-0.5', warn && 'bg-warn/15')}>
      {body}
      {bad && <span id={errId} className="sr-only">{bad.error}</span>}
    </td>
  );
}

/** 입력 도움말: 분류(소분류), 자주 쓴 가게, 결제수단 이름 */
const Datalists = memo(function Datalists({ cfg, all }: { cfg: Config; all: Tx[] }) {
  const subs = [...new Set([...cfg.categories, ...cfg.incomeCategories].flatMap((c) => c.subs))];
  const freq = new Map<string, number>();
  for (const t of all) if (t.store) freq.set(t.store, (freq.get(t.store) || 0) + 1);
  const stores = [...freq].sort((a, b) => b[1] - a[1]).slice(0, 400).map(([s]) => s);
  const opts = (arr: string[]) => arr.map((v) => <option key={v} value={v} />);
  return (
    <>
      <datalist id="dl-sheet-cat">{opts(subs)}</datalist>
      <datalist id="dl-sheet-store">{opts(stores)}</datalist>
    </>
  );
});
