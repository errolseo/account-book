// 거래 입력/수정 창. 한 건에 여러 내역(품목별 금액)을 적을 수 있고, 결제수단을 고르면 출금처·결제일·잔액 변화를 미리 보여준다.
import { createContext, useContext, useDeferredValue, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { won, num, nowStr, normDate, isObj, same, fmtMD, addDays } from '../../lib/util.ts';
import { parseAmount } from '../../lib/expr.ts';
import { txType, catInfo, typeLabel, prettyJSON, lineList, extraKeys, normalizeTx } from '../../lib/model.ts';
import { resolve, buildLedger, diffLedgers, type DiffLine } from '../../lib/ledger.ts';
import { lastPay } from '../../lib/infer.ts';
import { chainText, fmtUnits, fmtUnitsSigned } from '../../lib/format.ts';
import { store, CHANGING_PASSWORD } from '../../lib/store.ts';
import type { Config, Tx } from '../../lib/types.ts';
import { unlock, setupVault } from '../../actions.ts';
import { openOverlay } from '../../components/ui/overlay.tsx';
import { Modal, FormError, confirmDialog } from '../../components/ui/Modal.tsx';
import { Button, IconButton } from '../../components/ui/Button.tsx';
import { Field, FieldGroup, Input, Textarea, Checkbox } from '../../components/ui/Field.tsx';
import { Select } from '../../components/ui/Select.tsx';
import { Segmented } from '../../components/ui/Segmented.tsx';
import { Chip, ChipButton } from '../../components/ui/Chip.tsx';
import { Disclosure } from '../../components/ui/Disclosure.tsx';
import { toast } from '../../components/ui/Toast.tsx';
import { cn, nextCatColor } from '../../components/ui/cn.ts';
import { EntityIcon } from '../../components/tx.tsx';
import { Icon } from '../../components/Icon.tsx';
import { NEW_CAT, catGroups, methodGroups, accountOptions } from '../../components/options.ts';
import { shortLabel } from '../assets/view.ts';
import {
  MAIN_TYPES, INSTALLMENTS, AMOUNT_LABEL, initDraft, fromDraft, withAutoEarn, amountUnit, amountPreview, safeParse, earnOffRule, payRemainder,
  flowLines, usesLines, parseLines, switchType, storeFill, copyOf, refundDraft, checkJson, shortAfter, instAllowed,
  type Draft, type LineRow, type EarnRow, type DiscountRow, type FormErr,
} from './draft.ts';

export interface EditorOptions { type?: string; preset?: Partial<Tx> }

export function openEditor(tx: Tx | null = null, opts: EditorOptions = {}) {
  return openOverlay((close) => <Editor tx={tx} opts={opts} close={close} />);
}

/** 저장하려다 막힌 칸들: 칸 옆에 문구를 보이고 테두리를 빨갛게 */
const ErrCtx = createContext<FormErr[]>([]);
/** name 칸 (또는 'name.'으로 시작하는 칸들)의 오류 */
const errsOf = (all: FormErr[], name: string) => all.filter((e) => e.field === name || e.field.startsWith(name + '.'));
const INVALID = 'aria-invalid:border-crit';

/** 칸 아래 오류 문구 (막지 않는 주의는 흐리게) */
function ErrText({ errs }: { errs: FormErr[] }) {
  if (!errs.length) return null;
  return <div className="flex flex-col gap-0.5 text-[12.5px] text-crit-ink">{errs.map((e, i) => <p key={i} className={e.warn ? 'text-ink-2' : undefined}>{e.warn && '주의 · '}{e.message}</p>)}</div>;
}

/** 오류가 나면 커서를 옮길 자리. 선택 상자처럼 data 속성을 넘길 수 없는 칸을 감싼다 (레이아웃은 그대로) */
function ErrSpot({ name, children }: { name: string; children: ReactNode }) {
  return <div data-err={name} className="contents">{children}</div>;
}

/** 자동완성 재료: 가게(빈도순), 가게별 내역, 최근 분류, 마지막 결제수단 */
function suggestions(cfg: Config) {
  const view = store.viewTxs();
  const freq = new Map<string, number>(), items = new Map<string, Map<string, number>>();
  const catFreq = new Map<string, number>();
  const since = addDays(nowStr().slice(0, 10), -120);
  for (const t of view) {
    if (txType(t) !== 'expense') continue;
    if (t.store) {
      freq.set(t.store, (freq.get(t.store) || 0) + 1);
      // 여러 내역이면 요약 대신 각 내역 이름을 제안한다
      const lines = lineList(t);
      const names = lines.length >= 2 ? lines.map((l) => l.item).filter((s): s is string => !!s) : t.item ? [t.item] : [];
      if (names.length && !items.has(t.store)) items.set(t.store, new Map());
      for (const n of names) {
        const m = items.get(t.store)!;
        m.set(n, (m.get(n) || 0) + 1);
      }
    }
    if (t.cat && (t.date || '') >= since) catFreq.set(t.cat, (catFreq.get(t.cat) || 0) + 1);
  }
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
  return {
    stores: top(freq, 400),
    itemsByStore: new Map([...items].map(([s, m]) => [s, top(m, 40)])),
    recentCats: top(catFreq, 8).filter((s) => catInfo(cfg, s).major.name !== '미분류'),
    lastPay: lastPay(cfg, view),
  };
}

/** 환불(refundOf)의 원래 결제 찾기 */
const findTx = (id: string) => store.getTx(id);

function Editor({ tx, opts, close }: { tx: Tx | null; opts: EditorOptions; close: () => void }) {
  const cfg = store.config;
  const sug = useMemo(() => suggestions(cfg), [cfg]);
  // 수정·새 기록·복제 모두 같은 규칙으로 시작한다 (참조 이름 → id, 적립 자동 계산 여부)
  const [start] = useState<Draft>(() => initDraft(cfg, tx ?? { type: opts.type || 'expense', date: nowStr(), ...opts.preset }, { isNew: !tx, lastPay: sug.lastPay, find: findTx }));
  const [d, setD] = useState(start);
  const [tab, setTab] = useState<'form' | 'json'>('form');
  const [json, setJson] = useState('');
  /** JSON 탭으로 넘어갈 때의 내용 (고쳤는지 보려고) */
  const [jsonStart, setJsonStart] = useState('');
  /** 한 번 저장하려다 막힌 뒤로는 고칠 칸을 계속 표시한다 */
  const [showErr, setShowErr] = useState(false);
  const [jsonTried, setJsonTried] = useState(false);
  /** 주의를 보여 준 JSON 글 (그대로 다시 저장하면 저장한다) */
  const [warned, setWarned] = useState<string | null>(null);
  /** 칸과 상관없는 오류 (저장 실패 등) */
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const errRef = useRef<HTMLDivElement>(null);
  /** 모든 문서의 id (잠긴 감춘 내역 포함): JSON 탭에서 다른 내역의 id 를 쓰지 않게 */
  const ids = useMemo(() => new Set(store.data.txs.map((t) => t.id)), []);
  /** 새 기록에서 처음 커서가 갈 칸: 지출은 가게, 수입은 첫 내역, 그 밖은 금액 */
  const firstRef = useRef<HTMLInputElement>(null);
  /**
   * 수정할 때 처음 커서가 갈 곳: 첫 금액 칸.
   * 터치 화면은 키보드가 바로 뜨지 않게 기본 동작(닫기 단추)에 맡긴다
   */
  const editFocus = useMemo<RefObject<HTMLElement | null>>(() => ({
    get current() {
      if (matchMedia('(pointer: coarse)').matches) return null;
      return bodyRef.current?.querySelector<HTMLElement>('[data-err="lines.0.amount"], [data-err="amount"]') ?? null;
    },
  }), []);

  const result = useMemo(() => fromDraft(cfg, d), [cfg, d]);
  const loaded = useMemo(() => fromDraft(cfg, start).tx, [cfg, start]);
  /** 연 뒤로 무엇이든 바꿨는지: ESC·닫기·뒤로 가기로 닫을 때 버릴지 묻는다 */
  const dirty = !same(result.tx, loaded) || (tab === 'json' && json !== jsonStart);
  const jsonCheck = useMemo(() => (tab === 'json' && jsonTried ? checkJson(cfg, json, { selfId: tx?.id, ids }) : null), [cfg, tab, jsonTried, json, tx, ids]);
  const shown = tab === 'json' ? (jsonCheck ? [...jsonCheck.errors, ...jsonCheck.warnings] : []) : showErr ? result.errors : [];

  // 결제 후 흐름 미리보기: 이 거래를 뺀 장부와 넣은 장부의 차이
  const beforeTxs = useMemo(() => store.ledgerTxs().filter((t) => !tx || t.id !== tx.id), [tx]);
  const before = useMemo(() => buildLedger(cfg, beforeTxs), [cfg, beforeTxs]);
  const deferred = useDeferredValue(d);
  const flow = useMemo(() => {
    const { tx: draft, errors, amountOk } = fromDraft(cfg, deferred);
    if (!amountOk || errors.some((e) => e.field === 'date')) return null;
    const after = buildLedger(cfg, [...beforeTxs, { ...draft, id: draft.id || '__draft__' }]);
    return diffLedgers(before, after);
  }, [cfg, deferred, before, beforeTxs]);

  /** 입력값 바꾸기. earn: 적립 자동 계산을 다시 할지 */
  const update = (patch: Partial<Draft>, { earn = false } = {}) => {
    setErr('');
    setD((cur) => {
      const next = { ...cur, ...patch };
      return earn ? withAutoEarn(cfg, next) : next;
    });
  };

  /** 저장을 막는 칸을 표시하고, 화면에서 첫 번째인 칸으로 커서를 옮긴다 */
  const fail = (errs: FormErr[]) => {
    flushSync(() => { if (tab === 'json') setJsonTried(true); else setShowErr(true); });
    const keys = new Set(errs.map((e) => e.field));
    const spot = [...(bodyRef.current?.querySelectorAll<HTMLElement>('[data-err]') ?? [])].find((el) => keys.has(el.dataset.err!));
    const target = spot?.matches('input, textarea, button') ? spot : spot?.querySelector<HTMLElement>('input, textarea, button');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'center' });
  };

  const switchTab = (v: 'form' | 'json') => {
    if (v === tab) return;
    if (v === 'json') {
      const text = prettyJSON(result.tx);
      setJson(text);
      setJsonStart(text);
    } else {
      const obj = safeParse(json);
      if (!isObj(obj)) { fail(checkJson(cfg, json).errors); return; }
      setD(initDraft(cfg, normalizeTx(obj), { isNew: !tx, find: findTx }));
    }
    setJsonTried(false);
    setWarned(null);
    setErr('');
    setTab(v);
  };

  const submit = async () => {
    if (busy) return;
    let doc: Tx;
    if (tab === 'json') {
      // 파일을 읽을 때와 같은 정규화·검사. 주의만 있으면 한 번 보여 주고, 그대로 다시 저장하면 저장한다
      const c = checkJson(cfg, json, { selfId: tx?.id, ids });
      if (c.errors.length || !c.tx) { fail(c.errors); return; }
      if (c.warnings.length && warned !== json) { setWarned(json); fail(c.warnings); return; }
      doc = c.tx;
    } else {
      if (result.errors.length) { fail(result.errors); return; }
      doc = result.tx;
    }
    if (doc.hidden) {
      // 암호를 아직 안 정했으면 여기서 정하고 이어서 저장한다 (정하면 바로 열린 상태)
      if (!store.vault && !(await setupVault('이 내역을 감추려면 먼저 암호를 정하세요.'))) return;
      if (!store.unlocked && !(await unlock())) return;
    }
    setBusy(true);
    try {
      await store.saveTx(doc, tx?.id || null);
      toast(tx ? '수정했습니다' : '저장했습니다');
      close();
    } catch (e) {
      flushSync(() => { setBusy(false); setErr((e as Error).message); });
      errRef.current?.scrollIntoView({ block: 'nearest' });
    }
  };

  /** Ctrl/⌘+Enter: 어느 칸에서든 저장 (JSON·메모 칸 포함) */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void submit();
  };

  const del = async () => {
    if (!tx) return;
    if (!(await confirmDialog({ title: '삭제', message: '이 내역을 삭제할까요?', ok: '삭제', danger: true }))) return;
    const saved = store.deleteTx(tx.id);
    // 되살리지 못하면 까닭을 알린다. 감춘 내역 암호를 바꾸는 중이라 거절되면(잠깐) 끝난 뒤에 다시 누를 수 있게 단추를 다시 단다
    const restore = (): void => {
      try {
        store.restoreTx(saved);
      } catch (e) {
        const msg = (e as Error).message;
        toast(msg, 'error', msg === CHANGING_PASSWORD ? { action: { label: '되돌리기', fn: restore } } : {});
      }
    };
    toast('삭제했습니다', 'info', saved ? { action: { label: '되돌리기', fn: restore } } : {});
    close();
  };
  // 복제: 환불 원거래는 따라가지 않는다
  const dup = () => {
    const src = tab === 'json' ? safeParse(json) : null;
    const copy = copyOf(isObj(src) ? (src as Partial<Tx>) : result.tx, nowStr());
    close();
    openEditor(null, { type: txType(copy), preset: copy });
  };
  // 환불 기록: 이 결제를 가리키는 음수 지출 (적립은 비율만큼 되돌린다). 고치던 내용은 버릴지 먼저 묻는다
  const refund = async () => {
    if (!tx) return;
    if (dirty && !(await confirmDialog({ title: '닫기', message: '작성 중인 내용을 버릴까요?', ok: '버리기', cancel: '계속 작성', danger: true }))) return;
    close();
    openEditor(null, { type: 'expense', preset: refundDraft(tx, nowStr()) });
  };
  const canRefund = !!tx && txType(tx) === 'expense' && Number(tx.amount) > 0 && !tx.refundOf;

  const fixedType = !(MAIN_TYPES as readonly string[]).includes(d.type);
  const blocking = shown.filter((e) => !e.warn);
  const summary = blocking.length ? blocking[0].message + (blocking.length > 1 ? ` 외 ${blocking.length - 1}건` : '')
    : shown.length ? `주의 ${shown.length}건${warned === json ? ' · 저장을 한 번 더 누르면 그대로 저장합니다' : ''}` : '';
  return (
    <Modal
      title={tx ? '내역 수정' : '새 기록'}
      size="lg"
      keepOnOutside
      dirty={dirty}
      initialFocus={tx ? editFocus : firstRef}
      onSubmit={submit}
      footer={(
        <>
          {tx && <Button variant="ghost-danger" icon="trash" onClick={del}><span className="max-sm:sr-only">삭제</span></Button>}
          {tx && <Button variant="ghost" icon="copy" onClick={dup}><span className="max-sm:sr-only">복제</span></Button>}
          {/* 영수증 아이콘만으로는 뜻이 분명하지 않아 폰에서는 아이콘 대신 글자를 보인다 (한 줄에 들어가게) */}
          {canRefund && (
            <Button variant="ghost" title="이 결제의 환불·취소를 기록합니다" onClick={refund}>
              <Icon name="receipt" className="max-sm:hidden" />환불
            </Button>
          )}
          {/* 저장을 막는 문제 요약 (칸은 화면 아래쪽에 있을 수 있다) */}
          <span aria-live="polite" title={summary || undefined} className={cn('min-w-0 flex-1 truncate text-right text-[13px]', blocking.length ? 'text-crit-ink' : 'text-ink-2')}>{summary}</span>
          <Button onClick={() => close()}>취소</Button>
          <Button type="submit" variant="primary" disabled={busy}>저장</Button>
        </>
      )}
    >
      <div ref={bodyRef} onKeyDown={onKeyDown}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {fixedType
            ? <Chip tone="outline" className="h-7 px-3 text-[13px]">{typeLabel(d.type)}</Chip>
            : (
              <Segmented
                aria-label="유형"
                value={d.type}
                onChange={(v) => update(switchType(d, v), { earn: true })}
                items={MAIN_TYPES.map((t) => ({ value: t, label: typeLabel(t) }))}
              />
            )}
          <Segmented size="sm" aria-label="입력 방식" value={tab} onChange={switchTab} items={[{ value: 'form', label: '입력' }, { value: 'json', label: 'JSON' }]} />
        </div>
        <ErrCtx.Provider value={shown}>
          {tab === 'json'
            ? <JsonPane json={json} setJson={(v) => { setJson(v); setErr(''); }} />
            : <FormPane cfg={cfg} d={d} update={update} sug={sug} firstRef={firstRef} isNew={!tx} flow={flow} />}
        </ErrCtx.Provider>
        <div ref={errRef}><FormError>{err}</FormError></div>
      </div>
    </Modal>
  );
}

function JsonPane({ json, setJson }: { json: string; setJson: (v: string) => void }) {
  const errs = errsOf(useContext(ErrCtx), 'json');
  return (
    <>
      <Field label="거래 문서 (JSON) — 알려진 키 외에도 원하는 필드를 자유롭게 추가할 수 있어요">
        {/* 폰·터치 화면은 16px (iOS 가 작은 글자 칸을 누르면 화면을 확대한다) */}
        <Textarea
          value={json}
          onChange={(e) => setJson(e.target.value)}
          rows={16}
          spellCheck={false}
          autoCapitalize="off"
          data-err="json"
          aria-invalid={errs.some((e) => !e.warn) || undefined}
          className={cn('font-mono text-[13px] max-sm:text-[16px] pointer-coarse:text-[16px]', INVALID)}
        />
        <ErrText errs={errs} />
      </Field>
      <p className="mt-2 text-xs text-ink-2">주요 키: date, type(expense·income·transfer·point·balance·bill), cat, amount, expr, store, item, {'items(여러 내역: [{ "cat"(이 줄의 분류, 없으면 거래의 cat), "item", "amount"(할인 전 가격), "discount"(이 줄의 할인), "earn"(이 줄의 적립) }, …])'}, {'discount(할인: 금액 또는 { "이름": 금액, … }. 줄에 적으면 그 줄, 거래에 적으면 결제 전체)'}, pay, installments, earn, from, to, account, tags, memo, hidden, refundOf(환불한 원래 결제의 id)</p>
    </>
  );
}

type FirstRef = React.RefObject<HTMLInputElement | null>;

function FormPane({ cfg, d, update, sug, firstRef, isNew, flow }: {
  cfg: Config; d: Draft; update: Update; sug: ReturnType<typeof suggestions>;
  firstRef: FirstRef; isNew: boolean; flow: DiffLine[] | null;
}) {
  const unit = amountUnit(cfg, d);
  const label = AMOUNT_LABEL[d.type] || '금액';
  const lined = usesLines(d);
  const pl = lined ? parseLines(d.lines, d.discounts) : null;
  // 식·단위로 적은 금액은 읽은 값을 보여 준다 ('120만' = 1,200,000원)
  const preview = lined ? null : amountPreview(d.amount, unit);
  const extra = extraKeys(d.base);
  const errs = useContext(ErrCtx);
  const amountErrs = errsOf(errs, 'amount');
  const dateErrs = errsOf(errs, 'date');

  return (
    <div className="flex flex-col gap-4">
      {/* 금액 */}
      <div className="flex flex-col gap-1.5">
        <label className={cn('flex items-baseline gap-2 border-b-2 border-line pb-1 focus-within:border-accent', amountErrs.length > 0 && 'border-crit')}>
          <span className="sr-only">{lined ? `${label} (내역 합계)` : label}</span>
          {/* 지출·수입은 내역 줄의 합계를 보여 준다. 누르면 내역 금액 칸으로 간다 */}
          <input
            ref={lined ? undefined : firstRef}
            data-err={lined ? undefined : 'amount'}
            aria-invalid={amountErrs.length > 0 || undefined}
            value={pl ? (pl.lines.length ? num(pl.total) : '') : d.amount}
            readOnly={lined}
            tabIndex={lined ? -1 : undefined}
            onFocus={lined ? () => focusLine(emptyAmountLine(d), 'amount') : undefined}
            onChange={(e) => { if (!lined) update({ amount: e.target.value }, { earn: true }); }}
            inputMode="decimal"
            enterKeyHint="done"
            placeholder={label}
            autoComplete="off"
            className={cn(
              'num min-w-0 flex-1 bg-transparent text-[30px] font-bold tracking-[-0.02em] outline-none placeholder:text-[22px] placeholder:font-semibold placeholder:text-ink-3',
              lined && 'cursor-pointer',
            )}
          />
          <span className="text-[18px] font-semibold text-ink-2">{unit}</span>
        </label>
        {((pl && pl.lines.length > 1) || preview) && (
          <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
            {pl && pl.lines.length > 1 && <span className="text-ink-2">내역 {pl.lines.length}개의 합계</span>}
            {preview && <span className={cn('num ml-auto', preview.error ? 'text-crit-ink' : 'text-ink-2')}>{preview.text}</span>}
          </div>
        )}
        {!preview && <ErrText errs={amountErrs} />}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="날짜" className="sm:col-span-2">
          {/* 24시간제 글자 칸 (브라우저의 날짜 칸은 오전·오후로 나뉘어 고치기 불편). 시트처럼 '어제 21:30'도 읽는다 */}
          <Input value={String(d.date)} onValueChange={(v) => update({ date: v, dateOnly: false })} placeholder="2026-12-22 14:30" autoComplete="off" spellCheck={false} data-err="date" aria-invalid={dateErrs.length > 0 || undefined} className={cn('num', INVALID)} />
          <ErrText errs={dateErrs} />
        </Field>
        <TypeFields cfg={cfg} d={d} update={update} sug={sug} isNew={isNew} firstRef={firstRef} />
      </div>

      <Flow d={d} lines={flow} />

      <Disclosure
        defaultOpen={!!(d.memo || d.tags || d.hidden || extra.length)}
        triggerClassName="rounded-[8px] py-1 text-[14px] font-semibold text-ink-2 hover:text-ink"
        trigger={<span className="flex-1">메모 · 태그 · 감추기{extra.length ? ` · 추가 필드 ${extra.length}` : ''}</span>}
      >
        <div className="flex flex-col gap-3 pt-2">
          <Field label="메모"><Textarea value={d.memo} onChange={(e) => update({ memo: e.target.value })} rows={2} /></Field>
          <Field label="태그 (공백으로 구분)"><Input value={d.tags} onValueChange={(v) => update({ tags: v })} placeholder="여행 오사카" autoComplete="off" /></Field>
          <Checkbox checked={d.hidden} onCheckedChange={(v) => update({ hidden: v })}>
            <span className="inline-flex items-center gap-1"><Icon name="eyeOff" className="size-4" />감춘 내역으로 저장</span>
            <small className="block text-ink-2">암호를 입력해야 보이고, 분류·가게·내역은 암호화됩니다{store.vault ? '' : '. 처음 저장할 때 암호를 정합니다'}</small>
          </Checkbox>
          {extra.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-ink-2">
              추가 필드 (JSON 탭에서 편집):
              {extra.map((k) => <Chip key={k} tone="mono">{k}: {typeof d.base[k] === 'object' ? JSON.stringify(d.base[k]) : String(d.base[k])}</Chip>)}
            </div>
          )}
        </div>
      </Disclosure>
    </div>
  );
}

function TypeFields({ cfg, d, update, sug, isNew, firstRef }: { cfg: Config; d: Draft; update: Update; sug: ReturnType<typeof suggestions>; isNew: boolean; firstRef: FirstRef }) {
  const pickCat = async (v: string, kind: 'expense' | 'income') => {
    if (v === NEW_CAT) {
      const name = await addCategory(kind);
      if (name) update({ cat: name });
      return;
    }
    update({ cat: v });
  };
  const date = normDate(String(d.date).replace('T', ' '));
  const full = 'sm:col-span-2';
  const hint = (text: ReactNode) => <p className={cn('text-[12.5px] text-ink-2', full)}>{text}</p>;
  const errs = useContext(ErrCtx);
  /** 제안 목록 id: 편집기가 둘 열려도 겹치지 않게 */
  const uid = useId();
  const bad = (name: string) => errs.some((e) => e.field === name);
  /** 계좌·카드를 고르는 칸 (오류면 빨간 테두리와 문구) */
  const pick = (name: string, select: (invalid: string | false) => ReactNode) => (
    <><ErrSpot name={name}>{select(bad(name) && 'border-crit')}</ErrSpot><ErrText errs={errsOf(errs, name)} /></>
  );

  if (d.type === 'expense') {
    // 할부: 신용카드를 고르면. 모르는 카드 이름·빈 결제수단으로 가져온 할부도 보이게 (저장할 때 남는다)
    const hasCredit = d.pays.some((p) => resolve(cfg, p.method).kind === 'credit') || (d.inst > 1 && instAllowed(cfg, d.pays));
    const rem = payRemainder(d);
    /** 결제 금액 칸: 나눠 낼 때, 또는 한 줄에 금액이 적혀 있을 때 (총액과 다른 예전 문서) */
    const showAmounts = d.pays.length > 1 || !!String(d.pays[0]?.amount ?? '').trim();
    const setPay = (i: number, patch: Partial<Draft['pays'][number]>) => update({ pays: d.pays.map((p, j) => (j === i ? { ...p, ...patch } : p)), payTouched: true }, { earn: true });
    // 새 기록에서 가게를 고르면, 그 가게(지점명·별칭 차이 포함)에서 주로 쓴 분류·결제수단으로 빈 칸을 채운다
    const onStoreDone = () => {
      if (!isNew) return;
      const patch = storeFill(cfg, store.viewTxs(), d);
      if (Object.keys(patch).length) update(patch, { earn: true });
    };
    const storeList = `dl-store${uid}`, itemList = `dl-item${uid}`;
    return (
      <>
        <Field label="가게" className={full}>
          <Input
            ref={firstRef}
            value={d.store}
            onValueChange={(v) => update({ store: v }, { earn: true })}
            onBlur={onStoreDone}
            onKeyDown={(e) => {
              // Enter: 저장하지 않고 첫 내역으로 (칸을 떠나면서 그 가게의 지난 분류·결제수단을 채운다)
              if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              focusLine(0);
            }}
            enterKeyHint="next"
            list={storeList}
            autoComplete="off"
            placeholder="예: CU"
          />
        </Field>
        {/* 가게 → 분류 → 내역 순. 내역이 둘 이상이면 분류는 내역 줄마다 (Lines) */}
        {d.lines.length <= 1 && (
          <>
            <Field label="분류" className={sug.recentCats.length ? full : undefined}>
              <Select value={d.cat} onChange={(v) => pickCat(v, 'expense')} groups={catGroups(cfg, 'expense')} placeholder="분류 선택" />
            </Field>
            {sug.recentCats.length > 0 && (
              <div className={cn('-mt-1 flex flex-wrap gap-1.5', full)}>
                {sug.recentCats.map((s) => <ChipButton key={s} on={s === d.cat} onClick={() => update({ cat: s })}>{s}</ChipButton>)}
              </div>
            )}
          </>
        )}
        <Lines cfg={cfg} d={d} update={update} list={itemList} placeholder="예: 삼각김밥" />
        <FieldGroup legend="결제" className={full}>
          {d.pays.map((p, i) => (
            <div key={i} className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <ErrSpot name={`pays.${i}.method`}>
                  <Select value={p.method} onChange={(v) => setPay(i, { method: v })} groups={methodGroups(cfg)} placeholder="결제수단 선택" aria-label={`결제수단 ${i + 1}`} className={cn('min-w-0 flex-1', bad(`pays.${i}.method`) && 'border-crit')} />
                </ErrSpot>
                {showAmounts && (
                  <Input
                    value={p.amount}
                    onValueChange={(v) => setPay(i, { amount: v })}
                    inputMode="decimal"
                    placeholder={rem != null ? `나머지 ${num(rem)}` : '나머지'}
                    aria-label={`결제 금액 ${i + 1}`}
                    data-err={`pays.${i}.amount`}
                    aria-invalid={bad(`pays.${i}.amount`) || undefined}
                    className={cn('w-28 text-right', INVALID)}
                  />
                )}
                {d.pays.length > 1 && (
                  <IconButton icon="x" size="sm" label="결제수단 삭제" onClick={() => {
                    const pays = d.pays.filter((_, j) => j !== i);
                    if (pays.length === 1) pays[0] = { ...pays[0], amount: '' };
                    update({ pays }, { earn: true });
                  }} />
                )}
              </div>
              {p.method && <span className="pl-1 text-[12.5px] text-ink-2">{chainText(cfg, p.method, date)}</span>}
            </div>
          ))}
          <ErrText errs={errsOf(errs, 'pays')} />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="link" icon="plus" onClick={() => update({ pays: [...d.pays, { method: '', amount: '' }], payTouched: true })}>결제수단 나누기 (포인트 사용 등)</Button>
            <span className="flex-1" />
            {hasCredit && (
              <Select
                size="sm"
                value={String(d.inst)}
                onChange={(v) => update({ inst: +v || 1 })}
                options={INSTALLMENTS.map((n) => ({ value: String(n), label: n === 1 ? '일시불' : `${n}개월 할부` }))}
                aria-label="할부"
                className="w-auto"
              />
            )}
          </div>
          {!cfg.cards.length && cfg.accounts.length <= 1 && <p className="text-[12.5px] text-ink-2">자산 화면에서 카드·계좌를 등록하면 출금처와 잔액 변화를 미리 볼 수 있어요.</p>}
        </FieldGroup>
        <Earns cfg={cfg} d={d} update={update} />
        <datalist id={storeList}>{sug.stores.map((s) => <option key={s} value={s} />)}</datalist>
        <datalist id={itemList}>{(sug.itemsByStore.get(d.store) || []).map((s) => <option key={s} value={s} />)}</datalist>
      </>
    );
  }
  if (d.type === 'income') {
    return (
      <>
        {d.lines.length <= 1 && <Field label="분류"><Select value={d.cat} onChange={(v) => pickCat(v, 'income')} groups={catGroups(cfg, 'income')} placeholder="분류 선택" /></Field>}
        <Field label="입금 계좌" className={d.lines.length > 1 ? full : undefined}>{pick('to', (x) => <Select value={d.to} onChange={(v) => update({ to: v })} options={accountOptions(cfg, { includePoints: true })} placeholder="계좌 선택" className={x || undefined} />)}</Field>
        <Lines cfg={cfg} d={d} update={update} placeholder="예: 12월 급여" firstRef={firstRef} />
      </>
    );
  }
  if (d.type === 'transfer') {
    return (
      <>
        <Field label="보내는 곳">{pick('from', (x) => <Select value={d.from} onChange={(v) => update({ from: v })} groups={methodGroups(cfg)} placeholder="출금 계좌·카드" className={x || undefined} />)}</Field>
        <Field label="받는 곳">{pick('to', (x) => <Select value={d.to} onChange={(v) => update({ to: v })} groups={methodGroups(cfg)} placeholder="입금 계좌·카드·포인트" className={x || undefined} />)}</Field>
        <Field label="받는 금액 (다를 때만)" className={full}>
          <Input value={d.toAmount} onValueChange={(v) => update({ toAmount: v })} inputMode="decimal" placeholder="환전·포인트 전환·수수료 등" data-err="toAmount" aria-invalid={bad('toAmount') || undefined} className={INVALID} />
          <ErrText errs={errsOf(errs, 'toAmount')} />
        </Field>
        {hint('신용카드를 받는 곳으로 고르면 카드대금 선결제로 처리되어 다음 청구액에서 빠집니다.')}
      </>
    );
  }
  if (d.type === 'point') {
    return (
      <>
        <Field label="포인트">{pick('account', (x) => <Select value={d.account} onChange={(v) => update({ account: v })} options={accountOptions(cfg, { kind: 'point' })} placeholder="포인트 선택" className={x || undefined} />)}</Field>
        <Field label="구분">
          <Segmented value={d.pointMode} onChange={(v) => update({ pointMode: v })} items={[{ value: 'earn', label: '적립' }, { value: 'use', label: '사용·소멸' }]} className="self-start" />
        </Field>
      </>
    );
  }
  if (d.type === 'balance') {
    return (
      <>
        <Field label="계좌" className={full}>{pick('account', (x) => <Select value={d.account} onChange={(v) => update({ account: v })} options={accountOptions(cfg, { includePoints: true })} placeholder="계좌 선택" className={x || undefined} />)}</Field>
        {hint('이 시각의 실제 잔액을 입력하면 이후 거래로 현재 잔액을 계산합니다.')}
      </>
    );
  }
  if (d.type === 'bill') {
    return (
      <>
        <Field label="카드" className={full}>{pick('card', (x) => <Select value={d.card} onChange={(v) => update({ card: v })} groups={methodGroups(cfg, { accounts: false, points: false, creditOnly: true })} placeholder="신용카드 선택" className={x || undefined} />)}</Field>
        {hint('날짜는 결제일로 입력하세요. 계산된 청구액 대신 이 금액이 출금됩니다 (연회비·할인 반영).')}
      </>
    );
  }
  return null;
}

type Update = (p: Partial<Draft>, o?: { earn?: boolean }) => void;

/** 금액이 비어 있는 첫 줄 (없으면 마지막 줄) */
const emptyAmountLine = (d: Draft) => {
  const i = d.lines.findIndex((l) => !String(l.amount).trim());
  return i >= 0 ? i : d.lines.length - 1;
};

/** 내역 칸으로 바로 이동 (다음 글자가 이전 칸에 들어가지 않도록 같은 이벤트 안에서) */
const focusLine = (i: number, field: 'item' | 'amount' = 'item') =>
  document.querySelector<HTMLInputElement>(`input[data-line="${i}"][data-field="${field}"]`)?.focus();

/** 칸의 금액 (비었거나 읽을 수 없으면 null) */
const amountOrNull = (s: string | undefined) => {
  const p = String(s ?? '').trim() ? parseAmount(String(s)) : null;
  return p && p.error == null ? p.value : null;
};
const filledDiscount = (r: DiscountRow) => !!(r.name.trim() || String(r.amount).trim());
/** 할인이나 적립을 적은 내역 줄 */
const hasDetail = (l: LineRow) => (l.discounts ?? []).some(filledDiscount) || (l.earns ?? []).some((e) => e.point || String(e.amount).trim());
const EMPTY_DISCOUNT: DiscountRow = { name: '', amount: '' };

/**
 * 할인 칸들: 줄마다 이름(비워도 됨)·금액·지우기. 내역 줄 아래(ㄴ)와 거래 전체 할인이 같이 쓴다.
 * field: 오류 칸의 앞부분 ('lines.0.discounts', 'discounts'). label: 읽기 도우미가 읽을 이름 ('내역 1 할인', '전체 할인')
 */
function DiscountRows({ rows, onChange, field, label, sub, bad }: {
  rows: DiscountRow[]; onChange: (rows: DiscountRow[]) => void; field: string; label: string; sub?: boolean; bad: (field: string) => boolean;
}) {
  const set = (j: number, patch: Partial<DiscountRow>) => onChange(rows.map((r, k) => (k === j ? { ...r, ...patch } : r)));
  const tag = (j: number) => (rows.length > 1 ? `${label} ${j + 1}` : label);
  return rows.map((r, j) => (
    <div key={j} className="flex items-center gap-2">
      {sub && <span aria-hidden className="pl-2 text-ink-3">ㄴ</span>}
      <Input value={r.name} onValueChange={(v) => set(j, { name: v })} autoComplete="off" placeholder="할인 이름" aria-label={`${tag(j)} 이름`} className="min-w-0 flex-1" />
      <Input
        data-err={`${field}.${j}.amount`}
        value={r.amount}
        onValueChange={(v) => set(j, { amount: v })}
        inputMode="decimal"
        autoComplete="off"
        placeholder="할인 금액"
        aria-label={`${tag(j)} 금액`}
        aria-invalid={bad(`${field}.${j}.amount`) || undefined}
        className="num w-28 text-right aria-invalid:border-crit sm:w-36"
      />
      <IconButton
        icon="x"
        size="sm"
        label={`${tag(j)} 삭제`}
        disabled={sub && rows.length === 1 && !filledDiscount(r)}
        onClick={() => onChange(rows.length > 1 || !sub ? rows.filter((_, k) => k !== j) : [EMPTY_DISCOUNT])}
      />
    </div>
  ));
}

/**
 * 내역 줄: 줄마다 (분류·)이름·금액, 총액은 합계. 한 줄로 시작하고 `내역 추가`로 늘린다. 분류는 내역이 둘 이상일 때 줄마다.
 * 지출은 `할인·적립`을 누르면 줄마다 아래에 할인(여러 건)·적립 칸이 열리고, 거래 전체에 붙는 할인도 적을 수 있다:
 * 줄 금액은 할인 전 가격, 합계는 줄마다 금액 - 줄 할인의 합에서 전체 할인을 뺀 것.
 * Enter: 이름 → 금액 → 다음 줄(마지막이면 새 줄). 비어 있는 마지막 줄에서 Enter 는 저장 (Ctrl/⌘+Enter 는 편집기 전체에서).
 */
function Lines({ cfg, d, update, list, placeholder, firstRef }: { cfg: Config; d: Draft; update: Update; list?: string; placeholder: string; firstRef?: FirstRef }) {
  const { lines, bad, total } = parseLines(d.lines, d.discounts);
  const all = useContext(ErrCtx);
  const errs = [...errsOf(all, 'lines'), ...errsOf(all, 'discounts')];
  /** 저장하려다 막힌 뒤에는 아직 금액을 안 적은 줄도 표시한다 */
  const invalid = (i: number) => bad.has(i) || errs.some((e) => e.field === `lines.${i}.amount`);
  const badField = (field: string) => errs.some((e) => e.field === field);
  const [opened, setOpened] = useState(false);
  const canDetail = d.type === 'expense';
  // 적어 둔 할인·적립은 유형과 상관없이 보인다 (보이지 않는 값이 저장되지 않게)
  const detail = (canDetail && opened) || d.lines.some(hasDetail) || d.discounts.length > 0;
  const points = cfg.accounts.some((a) => a.kind === 'point');
  const many = d.lines.length > 1;
  const set = (i: number, patch: Partial<LineRow>) => update({ lines: d.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }, { earn: true });
  const setTxDiscounts = (discounts: DiscountRow[]) => update({ discounts }, { earn: true });
  // 줄을 늘리거나 줄인 뒤 곧바로 커서를 옮기려면 화면에 먼저 반영해야 한다
  const add = () => {
    flushSync(() => update({ lines: [...d.lines, { item: '', amount: '' }] }));
    focusLine(d.lines.length);
  };
  const remove = (i: number) => {
    if (!many) { // 한 줄뿐이면 지우기만 한다
      flushSync(() => update({ lines: [{ item: '', amount: '' }] }, { earn: true }));
      focusLine(0);
      return;
    }
    const rest = d.lines.filter((_, j) => j !== i);
    // 한 줄만 남으면 분류는 다시 위의 분류 칸으로: 남은 줄의 분류를 거래의 분류로
    if (rest.length === 1) {
      const { cat = '', ...only } = rest[0];
      flushSync(() => update({ lines: [only], cat: cat || d.cat }, { earn: true }));
    } else flushSync(() => update({ lines: rest }, { earn: true }));
    focusLine(Math.min(i, rest.length - 1));
  };
  /** 줄의 분류 고르기 (내역이 둘 이상일 때 줄마다). 비워 둔 줄은 거래의 분류(d.cat)를 보인다 */
  const kind = d.type === 'income' ? 'income' : 'expense';
  const setCat = async (i: number, v: string) => {
    const name = v === NEW_CAT ? await addCategory(kind) : v;
    if (name) set(i, { cat: name });
  };
  const onKeyDown = (i: number, field: 'item' | 'amount') => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return; // 한글 조합 중
    if (e.ctrlKey || e.metaKey) return; // 저장은 편집기의 onKeyDown 이 맡는다
    const last = i === d.lines.length - 1;
    const row = d.lines[i];
    if (last && !row.item.trim() && !String(row.amount).trim()) return;
    e.preventDefault();
    if (field === 'item') focusLine(i, 'amount');
    else if (last) add();
    else focusLine(i + 1);
  };
  return (
    <FieldGroup legend={many ? `내역 ${lines.length}개` : '내역'} className="sm:col-span-2">
      <ol className="flex flex-col gap-2">
        {d.lines.map((l, i) => {
          const empty = !l.item.trim() && !String(l.amount).trim();
          const earns = l.earns?.length ? l.earns : [{ point: '', amount: '' }];
          const setEarn = (j: number, patch: Partial<EarnRow>) => set(i, { earns: earns.map((e, k) => (k === j ? { ...e, ...patch } : e)) });
          const discounts = l.discounts?.length ? l.discounts : [EMPTY_DISCOUNT];
          const off = discounts.filter((r) => String(r.amount).trim()).map((r) => amountOrNull(r.amount));
          const price = amountOrNull(l.amount);
          const paid = price != null && off.length && off.every((x) => x != null) ? price - off.reduce<number>((s, x) => s + x!, 0) : null;
          const where = many ? `내역 ${i + 1} ` : '내역 ';
          return (
            <li key={i} className="flex flex-col gap-1.5">
              <div className={cn('flex items-center gap-2', many && 'max-sm:flex-wrap')}>
              {many && (
                <Select
                  value={l.cat || d.cat}
                  onChange={(v) => setCat(i, v)}
                  groups={catGroups(cfg, kind)}
                  placeholder="분류 선택"
                  aria-label={`내역 ${i + 1} 분류`}
                  className="max-sm:w-full sm:w-36 sm:shrink-0"
                />
              )}
              <Input
                ref={i === 0 ? firstRef : undefined}
                data-line={i}
                data-field="item"
                value={l.item}
                onValueChange={(v) => set(i, { item: v })}
                onKeyDown={onKeyDown(i, 'item')}
                list={list}
                autoComplete="off"
                enterKeyHint="next"
                placeholder={i === 0 ? placeholder : '내역'}
                aria-label={many ? `내역 ${i + 1}` : '내역'}
                className="min-w-0 flex-1"
              />
              <Input
                data-line={i}
                data-field="amount"
                data-err={`lines.${i}.amount`}
                value={l.amount}
                onValueChange={(v) => set(i, { amount: v })}
                onKeyDown={onKeyDown(i, 'amount')}
                inputMode="decimal"
                autoComplete="off"
                enterKeyHint="next"
                placeholder="금액"
                aria-label={many ? `내역 ${i + 1} 금액` : '금액'}
                aria-invalid={invalid(i) || undefined}
                className="num w-28 text-right aria-invalid:border-crit sm:w-36"
              />
              <IconButton
                icon="x"
                size="sm"
                label={many ? `내역 ${i + 1} 삭제` : '내역 지우기'}
                disabled={!many && empty && !hasDetail(l)}
                onClick={() => remove(i)}
              />
              </div>
              {detail && (
                <DiscountRows rows={discounts} onChange={(rows) => set(i, { discounts: rows })} field={`lines.${i}.discounts`} label={`${where}할인`} sub bad={badField} />
              )}
              {detail && (
                <div className="flex flex-wrap items-center gap-2 pl-7">
                  <Button variant="link" icon="plus" onClick={() => set(i, { discounts: [...discounts, EMPTY_DISCOUNT] })}>할인 추가</Button>
                  {paid != null && <span className="num text-[13px] text-ink-2">= {num(paid)}</span>}
                  {/* 좁은 화면에서는 적립 칸이 다음 줄로 내려간다 (포인트 이름이 잘리지 않게) */}
                  {points && earns.map((e, j) => (
                    <span key={j} className="flex min-w-52 flex-1 items-center gap-2">
                      <Select
                        value={e.point}
                        onChange={(v) => setEarn(j, { point: v })}
                        options={accountOptions(cfg, { kind: 'point' })}
                        placeholder="적립 포인트"
                        aria-label={many ? `내역 ${i + 1} 적립 포인트` : '내역 적립 포인트'}
                        className={cn('min-w-0 flex-1', badField(`lines.${i}.earns.${j}.point`) && 'border-crit')}
                      />
                      <Input
                        data-err={`lines.${i}.earns.${j}.amount`}
                        value={e.amount}
                        onValueChange={(v) => setEarn(j, { amount: v })}
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="적립"
                        aria-label={many ? `내역 ${i + 1} 적립량` : '내역 적립량'}
                        aria-invalid={badField(`lines.${i}.earns.${j}.amount`) || undefined}
                        className="num w-24 text-right aria-invalid:border-crit"
                      />
                    </span>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {d.discounts.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] text-ink-2">전체 할인</span>
          <DiscountRows rows={d.discounts} onChange={setTxDiscounts} field="discounts" label="전체 할인" bad={badField} />
        </div>
      )}
      <ErrText errs={errs} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="link" icon="plus" onClick={add}>내역 추가</Button>
        {canDetail && !detail && <Button variant="link" onClick={() => setOpened(true)}>할인·적립</Button>}
        {detail && <Button variant="link" icon="plus" onClick={() => setTxDiscounts([...d.discounts, EMPTY_DISCOUNT])}>전체 할인 추가</Button>}
        <span className="flex-1" />
        {(many || d.discounts.length > 0) && <span className="text-[13.5px] text-ink-2">합계 <b className="num font-semibold text-ink">{won(total)}</b></span>}
      </div>
    </FieldGroup>
  );
}

function Earns({ cfg, d, update }: { cfg: Config; d: Draft; update: Update }) {
  const errs = errsOf(useContext(ErrCtx), 'earns');
  if (!cfg.accounts.some((a) => a.kind === 'point')) return null;
  const bad = (name: string) => errs.some((e) => e.field === name);
  const setRow = (i: number, patch: Partial<Draft['earns'][number]>) => update({ earns: d.earns.map((e, j) => (j === i ? { ...e, ...patch } : e)), earnTouched: true });
  return (
    <FieldGroup legend="적립" className="sm:col-span-2">
      {d.earns.map((e, i) => (
        <div key={i} className="flex items-center gap-2">
          <ErrSpot name={`earns.${i}.point`}>
            <Select value={e.point} onChange={(v) => setRow(i, { point: v })} options={accountOptions(cfg, { kind: 'point' })} placeholder="포인트 선택" aria-label="적립 포인트" className={cn('min-w-0 flex-1', bad(`earns.${i}.point`) && 'border-crit')} />
          </ErrSpot>
          <Input value={e.amount} onValueChange={(v) => setRow(i, { amount: v })} inputMode="decimal" aria-label="적립량" data-err={`earns.${i}.amount`} aria-invalid={bad(`earns.${i}.amount`) || undefined} className={cn('w-28 text-right', INVALID)} />
          <IconButton icon="x" size="sm" label="적립 삭제" onClick={() => update({ earns: d.earns.filter((_, j) => j !== i), earnTouched: true })} />
        </div>
      ))}
      <ErrText errs={errs} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="link" icon="plus" onClick={() => update({ earns: [...d.earns, { point: '', amount: '' }], earnTouched: true })}>적립 추가</Button>
        {!d.earnTouched && d.earns.length > 0 && <span className="text-[12.5px] text-ink-2">결제수단·가게 규칙으로 자동 계산됨</span>}
        {/* 직접 고친 적립을 규칙대로 되돌리기 (규칙과 다를 때만) */}
        {d.earnTouched && earnOffRule(cfg, d) && (
          <Button variant="link" title="결제수단·가게 규칙으로 다시 계산합니다" onClick={() => update({ earnTouched: false }, { earn: true })}>자동 계산</Button>
        )}
      </div>
    </FieldGroup>
  );
}

/** 결제 후 흐름: 어느 카드 청구서·계좌 잔액이 어떻게 바뀌는지 */
function Flow({ d, lines }: { d: Draft; lines: DiffLine[] | null }) {
  if (d.type === 'expense' && !d.pays.some((p) => p.method)) {
    return <p className="flex items-center gap-1.5 rounded-[10px] bg-surface-2 px-3 py-2.5 text-[13px] text-ink-2"><Icon name="info" className="size-4 shrink-0" />결제수단을 고르면 어디서·언제 빠져나가는지와 잔액 변화를 미리 보여드려요.</p>;
  }
  if (!lines || !lines.length) return null;
  const dueOf = new Map<string, Set<string>>();
  for (const l of lines) {
    if (l.type === 'card' && l.card.account) {
      if (!dueOf.has(l.card.account)) dueOf.set(l.card.account, new Set());
      dueOf.get(l.card.account)!.add(l.stmt.due);
    }
  }
  /** 출금일: 하루면 그날, 할부처럼 여러 날이면 '1/14 외 11회' */
  const dueText = (id: string) => {
    const dues = [...(dueOf.get(id) || [])].sort();
    return dues.length > 1 ? `${fmtMD(dues[0])} 외 ${dues.length - 1}회` : dues.map(fmtMD).join('');
  };
  return (
    <section aria-live="polite" className="rounded-[12px] bg-surface-2 px-3.5 py-3">
      <h4 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-ink-2"><Icon name="arrow" className="size-4" />결제 후 흐름</h4>
      <ul className="flex flex-col gap-2">
        {flowLines(lines).map((l, i) => {
          if (l.type === 'plan') { // 할부: 달마다 한 줄씩 늘어놓지 않고 한 줄로
            return (
              <li key={i} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5">
                <EntityIcon ent={l.card} className="size-[18px] text-ink-2" />
                <span className="flex min-w-0 flex-col"><b className="truncate text-[14px] font-semibold">{l.card.name}</b><small className="truncate text-[12px] text-ink-2">{fmtMD(l.due)}부터 {l.count}회 결제{Math.abs(l.first - l.per) > 0.5 ? ` · 첫 달 ${won(l.first)}` : ''}</small></span>
                <span className="num text-right text-[13px] whitespace-nowrap">월 <b>{won(l.per)}</b></span>
              </li>
            );
          }
          if (l.type === 'card') {
            const s = l.stmt;
            return (
              <li key={i} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5">
                <EntityIcon ent={l.card} className="size-[18px] text-ink-2" />
                <span className="flex min-w-0 flex-col"><b className="truncate text-[14px] font-semibold">{l.card.name}</b><small className="truncate text-[12px] text-ink-2">{fmtMD(s.due)} 결제 예정{s.start ? ` · ${fmtMD(s.start)}~${fmtMD(s.close!)} 사용분` : ''}</small></span>
                <span className="num text-right text-[13px] whitespace-nowrap"><s className="text-ink-3">{won(l.before)}</s> → <b>{won(l.after)}</b></span>
              </li>
            );
          }
          const a = l.account;
          const immediate = Math.abs(l.dCur) > 0.001;
          // 잔액 설정이 없는 계좌는 잔액을 모르니 바뀌는 금액만 보인다 (포인트는 기록의 합이 곧 잔액)
          const known = l.after.anchored || a.kind === 'point';
          const from = immediate ? l.before.current : l.before.projected;
          const to = immediate ? l.after.current : l.after.projected;
          const when = immediate ? (l.dCur < 0 ? '즉시 출금' : '즉시 입금') : `${dueText(a.id)} 출금${known ? ' 후 예상 잔액' : ''}`;
          // 잔액 부족 예상: 한 달 안에 한 번이라도 0 아래로 (결제일에 모자라면 뒤에 입금이 있어도 그날 출금은 실패한다). 언제·얼마인지 한 줄 더
          const short = shortAfter(l) ? shortLabel(l.after) ?? '' : null;
          return (
            <li key={i} className={cn('grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5', short != null && 'text-crit-ink')}>
              <EntityIcon ent={a} className="size-[18px] text-ink-2" />
              <span className="flex min-w-0 flex-col">
                <b className="truncate text-[14px] font-semibold text-ink">{a.name}</b>
                <small className="truncate text-[12px] text-ink-2">
                  {a.kind === 'point' ? (l.dCur >= 0 ? '적립' : '사용') : when}
                  {!known && ' · 잔액 미설정'}
                </small>
              </span>
              <span className="num text-right text-[13px] whitespace-nowrap text-ink">
                {known ? <><s className="text-ink-3">{fmtUnits(a, from)}</s> → <b>{fmtUnits(a, to)}</b></> : <b>{fmtUnitsSigned(a, to - from)}</b>}
              </span>
              {/* 금액 칸 아래까지 써서 좁은 화면에서도 잘리지 않게 (언제·얼마가 이 줄의 요점) */}
              {short != null && <small className="col-span-2 col-start-2 -mt-2 text-[12px] font-semibold break-keep text-crit-ink">잔액 부족 예상{short && ` · ${short}`}</small>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ---------- 새 소분류 추가 ---------- */
/** 새 소분류 추가 (대분류 선택 또는 새 대분류) → 추가된 소분류 이름 */
export function addCategory(kind: 'expense' | 'income' = 'expense', presetMajor = '') {
  return openOverlay<string>((close) => <AddCategory kind={kind} presetMajor={presetMajor} close={close} />);
}
const NEW_MAJOR = '__new';
function AddCategory({ kind, presetMajor, close }: { kind: 'expense' | 'income'; presetMajor: string; close: (v?: string) => void }) {
  const key = kind === 'income' ? 'incomeCategories' : 'categories';
  const majors = store.config[key];
  const [major, setMajor] = useState(presetMajor || majors[0]?.name || NEW_MAJOR);
  const [newMajor, setNewMajor] = useState('');
  const [sub, setSub] = useState('');
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const submit = () => {
    const name = sub.trim();
    const majorName = major === NEW_MAJOR ? newMajor.trim() : major;
    const all = [...store.config.categories, ...store.config.incomeCategories];
    if (!name || !majorName) { setErr('이름을 입력하세요'); return; }
    if (all.some((c) => c.subs.includes(name))) { setErr('이미 있는 소분류입니다 (소분류 이름은 겹칠 수 없어요)'); return; }
    store.updateConfig((c) => {
      let m = c[key].find((x) => x.name === majorName);
      if (!m) {
        m = { name: majorName, icon: '·', color: nextCatColor(c[key].map((x) => x.color)), subs: [] };
        c[key].push(m);
      }
      m.subs.push(name);
    }, `분류 추가: ${majorName} › ${name}`);
    close(name);
  };
  return (
    <Modal
      title={kind === 'income' ? '수입 분류 추가' : '분류 추가'}
      size="sm"
      initialFocus={ref}
      onSubmit={submit}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button type="submit" variant="primary">추가</Button></>}
    >
      <div className="flex flex-col gap-3">
        <Field label="대분류">
          <Select
            value={major}
            onChange={setMajor}
            options={[...majors.map((c) => ({ value: c.name, label: `${c.icon && c.icon !== '·' ? c.icon + ' ' : ''}${c.name}` })), { value: NEW_MAJOR, label: '＋ 새 대분류…' }]}
          />
        </Field>
        {major === NEW_MAJOR && <Field label="새 대분류 이름"><Input value={newMajor} onValueChange={setNewMajor} placeholder="예: 10. Pet" /></Field>}
        <Field label="소분류 이름"><Input ref={ref} value={sub} onValueChange={setSub} placeholder="예: 사료" /></Field>
      </div>
      <FormError>{err}</FormError>
    </Modal>
  );
}
