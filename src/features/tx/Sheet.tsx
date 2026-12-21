// 시트 보기: 엑셀처럼 칸에 바로 입력하는 내역 표.
// 맨 위 줄에 새 내역을 적고 Enter → 추가. 기존 칸을 고치고 Enter/Tab/다른 곳 클릭 → 저장.
// 여러 칸을 붙여넣으면(엑셀 복사) 열을 맞춰 보는 창이 뜬다.
// 표 안에 세로 스크롤을 두지 않는다: 페이지가 스크롤되고 머리글은 위쪽 바 아래에 붙는다.
import { memo, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { num, fmtCellDate, fmtMonth } from '../../lib/util.ts';
import { txType, catInfo, catIndex, typeLabel } from '../../lib/model.ts';
import { findEntity } from '../../lib/ledger.ts';
import { txTitle } from '../../lib/format.ts';
import { isMultiCell, SHEET_COLS, type SheetCol } from '../../lib/paste.ts';
import { EMPTY_DRAFT, SHEET_HEAD, rowKind, payText, rawAmount, draftToTx, applyCell, sheetTSV, type SheetDraft } from '../../lib/sheet.ts';
import { store } from '../../lib/store.ts';
import type { Config, Tx } from '../../lib/types.ts';
import { getUI, getRoute } from '../../state/hooks.ts';
import { editTx } from '../../actions.ts';
import { Button, IconButton } from '../../components/ui/Button.tsx';
import { toast } from '../../components/ui/Toast.tsx';
import { cn, catColor } from '../../components/ui/cn.ts';
import { Icon } from '../../components/Icon.tsx';
import { openPasteDialog } from './PasteDialog.tsx';

// 화면을 옮겼다 와도 새 줄에 적던 내용은 남긴다
let savedDraft: SheetDraft = { ...EMPTY_DRAFT };
let flashId: string | null = null;

/** 열 너비 (표는 고정 배치: 넓은 화면에서는 페이지 폭에 맞추고, 좁은 화면에서만 가로로 민다) */
const COL_W: Record<SheetCol | 'acts', string> = {
  date: 'w-[11%]', amount: 'w-[9.5%]', cat: 'w-[11%]', store: 'w-[13%]', item: '', pay: 'w-[16%]', memo: 'w-[13%]', acts: 'w-[84px]',
};

const cellInput =
  'block h-9 w-full min-w-0 border-0 bg-transparent px-2 text-[14px] outline-none placeholder:text-ink-3 ' +
  'focus:bg-surface focus:shadow-[inset_0_0_0_2px_var(--accent)] rounded-[6px] [&::-webkit-calendar-picker-indicator]:hidden';

/** 지금 보는 목록 범위 밖으로 추가됐는지 알리기 위해 */
function inScope(t: Tx) {
  const ui = getUI();
  const { params } = getRoute();
  if (params.get('day')) return (t.date || '').startsWith(params.get('day')!);
  return ui.txScope === 'all' || (t.date || '').startsWith(ui.month);
}

export function copySheet(list: Tx[]) {
  return navigator.clipboard.writeText(sheetTSV(store.config, list)).then(
    () => toast(`${num(list.length)}줄을 복사했어요. 엑셀에 붙여넣으세요`),
    () => toast('클립보드에 복사하지 못했어요 (브라우저 권한을 확인하세요)', 'error'),
  );
}

export function Sheet({ cfg, list, all, onCopy }: { cfg: Config; list: Tx[]; all: Tx[]; onCopy: () => void }) {
  const year = getUI().month.slice(0, 4);
  const [flash, setFlash] = useState<string | null>(flashId);
  const tableRef = useRef<HTMLTableElement>(null);

  const onAdded = (id: string) => {
    flashId = id;
    setFlash(id);
    setTimeout(() => { if (flashId === id) { flashId = null; setFlash(null); } }, 1600);
  };

  // 여러 칸짜리 붙여넣기 → 열 맞추기 창
  const onPaste = (e: ClipboardEvent<HTMLTableElement>) => {
    const input = (e.target as HTMLElement).closest('input[data-col]') as HTMLInputElement | null;
    const text = e.clipboardData.getData('text/plain');
    if (!input || !isMultiCell(text)) return;
    e.preventDefault();
    openPasteDialog(text, { startCol: SHEET_COLS.indexOf(input.dataset.col as SheetCol) });
  };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        <p className="min-w-0 flex-1 text-[13px] text-ink-2 max-md:hidden">
          칸에 바로 입력하세요. <kbd>Enter</kbd> 저장 · <kbd>Tab</kbd> 다음 칸 · 금액에 <code>=1900-1800</code> 같은 식 · 엑셀에서 여러 줄을 복사해 붙여넣기
        </p>
        <Button size="sm" icon="upload" onClick={() => openPasteDialog()}>붙여넣기</Button>
        <Button size="sm" icon="copy" onClick={onCopy}>표 복사</Button>
      </div>
      {/* 넓은 화면: overflow-clip(스크롤 영역이 아님) → 머리글 sticky 가 페이지 스크롤에 붙는다. 좁은 화면만 가로 스크롤 */}
      <div className="card-surface max-md:overflow-x-auto md:overflow-clip">
        <table ref={tableRef} onPaste={onPaste} className="w-full table-fixed border-separate border-spacing-0 text-[14px] max-md:min-w-[760px]">
          <colgroup>
            {SHEET_COLS.map((c) => <col key={c} className={COL_W[c]} />)}
            <col className={COL_W.acts} />
          </colgroup>
          <thead>
            <tr>
              {SHEET_COLS.map((c) => (
                <th key={c} className={cn('top-[var(--topbar-h)] z-10 border-b border-line bg-surface-2 px-2 py-2 text-left text-[12.5px] font-semibold text-ink-2 md:sticky', c === 'amount' && 'text-right')}>{SHEET_HEAD[c]}</th>
              ))}
              <th className="top-[var(--topbar-h)] z-10 border-b border-line bg-surface-2 md:sticky"><span className="sr-only">동작</span></th>
            </tr>
          </thead>
          <tbody>
            <NewRow cfg={cfg} all={all} onAdded={onAdded} />
            {list.map((t) => <SheetRow key={t.id} cfg={cfg} t={t} year={year} flash={t.id === flash} />)}
          </tbody>
        </table>
      </div>
      {!list.length && <p className="mt-3 text-[13px] text-ink-2">이 기간에는 아직 내역이 없어요. 맨 위 줄에 적고 Enter를 누르면 추가됩니다.</p>}
      <Datalists cfg={cfg} all={all} />
    </>
  );
}

/* ---------- 칸 사이 이동 ---------- */
function verticalNeighbor(input: HTMLInputElement, dir: 1 | -1) {
  const col = input.dataset.col;
  let row = input.closest('tr')?.[dir > 0 ? 'nextElementSibling' : 'previousElementSibling'] as Element | null;
  while (row) {
    const el = row.querySelector<HTMLInputElement>(`input[data-col="${col}"]`);
    if (el) return el;
    row = dir > 0 ? row.nextElementSibling : row.previousElementSibling;
  }
  return null;
}
const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229; // 한글 조합 중인 Enter 는 조합 확정용

/* ---------- 새 줄 ---------- */
function NewRow({ cfg, all, onAdded }: { cfg: Config; all: Tx[]; onAdded: (id: string) => void }) {
  const [draft, setDraftState] = useState<SheetDraft>(savedDraft);
  const [errors, setErrors] = useState<Partial<Record<SheetCol, string>>>({});
  const rowRef = useRef<HTMLTableRowElement>(null);
  const setDraft = (next: SheetDraft) => { savedDraft = next; setDraftState(next); };
  const input = (c: SheetCol) => rowRef.current?.querySelector<HTMLInputElement>(`input[data-col="${c}"]`) ?? null;

  const add = async () => {
    const d = savedDraft;
    const ui = getUI();
    const r = draftToTx(cfg, d, { month: ui.month });
    if (r.error != null) {
      setErrors({ [r.col]: r.error });
      input(r.col)?.focus();
      toast(r.error, 'warn');
      return;
    }
    const t = r.tx;
    // 같은 날 여러 건을 이어 쓰기 쉽게 날짜(일)만 남기고 비운다. 저장이 비동기라 먼저 비워 둔다
    setDraft({ ...EMPTY_DRAFT, date: d.date.trim() ? fmtCellDate(t.date!.slice(0, 10), ui.month.slice(0, 4)) : '' });
    setErrors({});
    onAdded(t.id);
    const di = input('date');
    if (di) { di.focus(); requestAnimationFrame(() => di.select()); }
    try {
      await store.saveTx(t);
    } catch (e) {
      setDraft(d); // 입력한 내용은 돌려놓는다
      toast(`추가하지 못했어요: ${(e as Error).message}`, 'error');
      return;
    }
    if (!inScope(t)) toast(`${fmtMonth(t.date!.slice(0, 7))} 내역으로 추가했어요 (지금 보는 기간이 아니라 목록에는 안 보여요)`);
  };

  /** 같은 가게의 마지막 내역으로 비어 있는 분류·결제수단을 채운다 */
  const autofill = () => {
    const s = savedDraft.store.trim();
    if (!s) return;
    let last: Tx | null = null;
    for (const t of all) if (t.store === s && (!last || (t.date || '') > (last.date || ''))) last = t;
    if (!last) return;
    const next = { ...savedDraft };
    if (!next.cat.trim() && last.cat) next.cat = last.cat;
    const pay = payText(cfg, last);
    if (!next.pay.trim() && pay) next.pay = pay;
    setDraft(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>, c: SheetCol) => {
    if (composing(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.shiftKey) { add(); return; }
      const next = verticalNeighbor(e.currentTarget, -1);
      if (next) next.focus(); else e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setDraft({ ...savedDraft, [c]: '' });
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
          value={draft[c]}
          placeholder={placeholder}
          aria-label={`새 내역 ${SHEET_HEAD[c]}`}
          aria-invalid={errors[c] ? true : undefined}
          title={errors[c] || ''}
          list={extra?.list}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => { setDraft({ ...savedDraft, [c]: e.target.value }); if (errors[c]) setErrors((x) => ({ ...x, [c]: undefined })); }}
          onKeyDown={(e) => onKeyDown(e, c)}
          onBlur={c === 'store' ? autofill : undefined}
          className={cn(cellInput, extra?.right && 'text-right', errors[c] && 'shadow-[inset_0_0_0_2px_var(--crit)]')}
        />
      </div>
    </td>
  );
  return (
    <tr ref={rowRef} className="bg-accent-wash/50">
      {cell('date', '오늘')}
      {cell('amount', '금액', { right: true })}
      {cell('cat', '분류', { list: 'dl-sheet-cat' })}
      {cell('store', '가게', { list: 'dl-sheet-store' })}
      {cell('item', '내역')}
      {cell('pay', '결제수단', { list: 'dl-sheet-pay' })}
      {cell('memo', '메모')}
      <td className="border-b border-line px-1.5 text-right"><Button size="sm" variant="primary" onClick={add} title="추가 (Enter)">추가</Button></td>
    </tr>
  );
}

/* ---------- 기존 줄 ---------- */
const SheetRow = memo(function SheetRow({ cfg, t, year, flash }: { cfg: Config; t: Tx; year: string; flash: boolean }) {
  const kind = rowKind(t);
  const acts = (
    <td className="border-b border-line px-1 whitespace-nowrap">
      <span className="flex items-center justify-end">
        {t.hidden && <span title="감춘 내역" className="px-1 text-hidden"><Icon name="eyeOff" className="size-4" /></span>}
        <IconButton icon="edit" size="sm" label="자세히 편집 (할부·나눠 결제·적립·감추기)" onClick={() => editTx(t)} />
        <IconButton
          icon="trash"
          size="sm"
          label="삭제"
          onClick={() => {
            const saved = store.deleteTx(t.id);
            if (saved) toast('삭제했습니다', 'info', { action: { label: '되돌리기', fn: () => store.restoreTx(saved) } });
          }}
        />
      </span>
    </td>
  );
  const rowCls = cn(
    'transition-colors duration-700',
    t.hidden && 'bg-hidden/6',
    flash && 'bg-good/18 duration-0',
  );
  if (kind === 'other') {
    const type = txType(t);
    const [ttl, st] = txTitle(cfg, t);
    return (
      <tr className={cn(rowCls, 'text-ink-2')}>
        <td className="truncate border-b border-line px-2 py-2 num">{fmtCellDate(t.date, year)}</td>
        <td className="truncate border-b border-line px-2 py-2 text-right num"><small className="text-ink-3">{typeLabel(type)}</small> {num(t.amount ?? t.balance)}</td>
        <td colSpan={5} className="truncate border-b border-line px-2 py-2">{ttl}{st && <span className="text-ink-3"> {st}</span>}{t.memo && <span className="text-ink-3"> · {t.memo}</span>}</td>
        {acts}
      </tr>
    );
  }
  const { major } = catInfo(cfg, t.cat);
  const knownCat = !t.cat || catIndex(cfg).has(t.cat);
  const payRef = txType(t) === 'income' ? t.to : typeof t.pay === 'string' ? t.pay : null;
  const knownPay = payRef == null || payRef === '' || !!findEntity(cfg, payRef);
  const income = kind === 'income';
  const save = (col: SheetCol) => (value: string) => commitCell(t.id, col, value);
  return (
    <tr className={rowCls}>
      <Cell col="date" value={fmtCellDate(t.date, year)} onCommit={save('date')} />
      <Cell col="amount" value={num(t.amount)} raw={rawAmount(t)} title={t.expr ? `=${t.expr}` : undefined} right className={income ? 'text-good-ink' : undefined} onCommit={save('amount')} />
      <Cell
        col="cat"
        value={t.cat || ''}
        list="dl-sheet-cat"
        warn={!knownCat}
        title={knownCat ? major.name : '분류 목록에 없는 소분류예요. 설정 → 분류에서 추가하면 통계에 반영돼요'}
        swatch={t.cat ? major.color ?? 0 : null}
        onCommit={save('cat')}
      />
      <Cell col="store" value={t.store || ''} list="dl-sheet-store" onCommit={save('store')} />
      <Cell col="item" value={t.item || ''} onCommit={save('item')} />
      {kind === 'split'
        ? <td className="truncate border-b border-line px-2 py-2 text-ink-2" title="나눠 낸 결제는 자세히 편집에서 고쳐요">{payText(cfg, t)}</td>
        : <Cell col="pay" value={payText(cfg, t)} list="dl-sheet-pay" placeholder={income ? '입금 계좌' : ''} warn={!knownPay} title={knownPay ? undefined : '등록되지 않은 결제수단이에요. 자산에서 카드·계좌를 추가하세요'} onCommit={save('pay')} />}
      <Cell col="memo" value={t.memo || ''} onCommit={save('memo')} />
      {acts}
    </tr>
  );
});

async function commitCell(id: string, col: SheetCol, value: string) {
  const t = store.getTx(id);
  if (!t) return;
  const r = applyCell(store.config, t, col, value);
  if (r.error != null) { toast(r.error, 'warn'); return; }
  if (r.unchanged) return;
  try {
    await store.saveTx(r.tx, id);
  } catch (e) {
    toast(`저장하지 못했어요: ${(e as Error).message}`, 'error');
  }
}

/**
 * 고칠 수 있는 칸. 보일 때는 표시값(value), 고칠 때는 원문(raw: 금액 식).
 * 칸을 떠나면(Tab·Enter·클릭) 바뀐 경우에만 저장한다. Esc 는 되돌리기.
 */
function Cell({ col, value, raw, onCommit, list, right, warn, title, swatch = null, placeholder, className }: {
  col: SheetCol; value: string; raw?: string; onCommit: (v: string) => Promise<void> | void;
  list?: string; right?: boolean; warn?: boolean; title?: string; swatch?: number | null; placeholder?: string; className?: string;
}) {
  const [edit, setEdit] = useState<{ value: string; orig: string } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => { setPending(null); }, [value]); // 저장돼서 표시값이 바뀌면 임시 값은 버린다
  const shown = edit ? edit.value : pending ?? value;
  const finish = async (el: HTMLInputElement) => {
    if (!edit) return;
    const { value: v, orig } = edit;
    setEdit(null);
    if (v === orig) return;
    setPending(v);
    await onCommit(v);
    setPending(null);
    if (document.activeElement !== el) el.scrollLeft = 0;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const next = verticalNeighbor(e.currentTarget, e.shiftKey ? -1 : 1);
      if (next) next.focus(); else e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (edit) setEdit({ ...edit, value: edit.orig });
      e.currentTarget.select();
    }
  };
  let body: ReactNode = (
    <input
      data-col={col}
      value={shown}
      list={list}
      placeholder={placeholder}
      aria-label={SHEET_HEAD[col]}
      autoComplete="off"
      spellCheck={false}
      onFocus={(e) => {
        const orig = raw ?? value;
        setEdit({ value: orig, orig });
        if (raw != null) { const el = e.currentTarget; requestAnimationFrame(() => el.select()); }
      }}
      onChange={(e) => setEdit((s) => ({ orig: s?.orig ?? raw ?? value, value: e.target.value }))}
      onBlur={(e) => finish(e.currentTarget)}
      onKeyDown={onKeyDown}
      className={cn(cellInput, right && 'num text-right', className)}
    />
  );
  if (swatch != null) {
    body = (
      <div className="flex items-center">
        <i aria-hidden className="ml-1.5 size-2.5 shrink-0 rounded-[3px]" style={{ background: catColor(swatch) }} />
        {body}
      </div>
    );
  }
  return <td title={title} className={cn('border-b border-line p-0.5', warn && 'bg-warn/15')}>{body}</td>;
}

/** 입력 도움말: 분류(소분류), 자주 쓴 가게, 결제수단 이름 */
const Datalists = memo(function Datalists({ cfg, all }: { cfg: Config; all: Tx[] }) {
  const subs = [...new Set([...cfg.categories, ...cfg.incomeCategories].flatMap((c) => c.subs))];
  const freq = new Map<string, number>();
  for (const t of all) if (t.store) freq.set(t.store, (freq.get(t.store) || 0) + 1);
  const stores = [...freq].sort((a, b) => b[1] - a[1]).slice(0, 400).map(([s]) => s);
  const pays = [...cfg.cards, ...cfg.accounts].map((e) => e.name).filter(Boolean);
  const opts = (arr: string[]) => arr.map((v) => <option key={v} value={v} />);
  return (
    <>
      <datalist id="dl-sheet-cat">{opts(subs)}</datalist>
      <datalist id="dl-sheet-store">{opts(stores)}</datalist>
      <datalist id="dl-sheet-pay">{opts(pays)}</datalist>
    </>
  );
});
