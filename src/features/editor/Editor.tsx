// 거래 입력/수정 창. 금액 칸은 수식 입력 가능, 결제수단을 고르면 출금처·결제일·잔액 변화를 미리 보여준다.
import { useDeferredValue, useMemo, useRef, useState, type ReactNode } from 'react';
import { won, num, nowStr, normDate, clone, isObj, fmtMD, addDays } from '../../lib/util.ts';
import { parseAmount } from '../../lib/expr.ts';
import { txType, payList, canonicalTx, catInfo, typeLabel, prettyJSON } from '../../lib/model.ts';
import { resolve, buildLedger, diffLedgers, type DiffLine } from '../../lib/ledger.ts';
import { chainText, fmtUnits } from '../../lib/format.ts';
import { store } from '../../lib/store.ts';
import type { Config, Tx } from '../../lib/types.ts';
import { unlock } from '../../actions.ts';
import { openOverlay } from '../../components/ui/overlay.tsx';
import { Modal, FormError, confirmDialog } from '../../components/ui/Modal.tsx';
import { Button, IconButton } from '../../components/ui/Button.tsx';
import { Field, FieldGroup, Input, Textarea, Checkbox } from '../../components/ui/Field.tsx';
import { Select } from '../../components/ui/Select.tsx';
import { Segmented } from '../../components/ui/Segmented.tsx';
import { Chip, ChipButton } from '../../components/ui/Chip.tsx';
import { Disclosure } from '../../components/ui/Disclosure.tsx';
import { toast } from '../../components/ui/Toast.tsx';
import { cn } from '../../components/ui/cn.ts';
import { EntityIcon } from '../../components/tx.tsx';
import { Icon } from '../../components/Icon.tsx';
import { NEW_CAT, catGroups, methodGroups, accountOptions } from '../../components/options.ts';
import { MAIN_TYPES, INSTALLMENTS, AMOUNT_LABEL, toDraft, fromDraft, withAutoEarn, amountUnit, safeParse, type Draft } from './draft.ts';

export interface EditorOptions { type?: string; preset?: Partial<Tx> }

export function openEditor(tx: Tx | null = null, opts: EditorOptions = {}) {
  return openOverlay((close) => <Editor tx={tx} opts={opts} close={close} />);
}

/** 자동완성 재료: 가게(빈도순), 가게별 내역, 가게별 최근 거래, 최근 분류, 마지막 결제수단 */
function suggestions(cfg: Config) {
  const view = store.viewTxs();
  const freq = new Map<string, number>(), items = new Map<string, Map<string, number>>(), lastByStore = new Map<string, Tx>();
  const catFreq = new Map<string, number>();
  const since = addDays(nowStr().slice(0, 10), -120);
  let lastPayTx: Tx | null = null;
  for (const t of view) {
    if (txType(t) !== 'expense') continue;
    if (t.pay && (!lastPayTx || (t.date || '') > (lastPayTx.date || ''))) lastPayTx = t;
    if (t.store) {
      freq.set(t.store, (freq.get(t.store) || 0) + 1);
      const prev = lastByStore.get(t.store);
      if (!prev || (t.date || '') > (prev.date || '')) lastByStore.set(t.store, t);
      if (t.item) {
        if (!items.has(t.store)) items.set(t.store, new Map());
        const m = items.get(t.store)!;
        m.set(t.item, (m.get(t.item) || 0) + 1);
      }
    }
    if (t.cat && (t.date || '') >= since) catFreq.set(t.cat, (catFreq.get(t.cat) || 0) + 1);
  }
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
  return {
    stores: top(freq, 400),
    itemsByStore: new Map([...items].map(([s, m]) => [s, top(m, 40)])),
    lastByStore,
    recentCats: top(catFreq, 8).filter((s) => catInfo(cfg, s).major.name !== '미분류'),
    lastPay: lastPayTx ? payList(lastPayTx)[0]?.method || '' : '',
  };
}

function Editor({ tx, opts, close }: { tx: Tx | null; opts: EditorOptions; close: () => void }) {
  const cfg = store.config;
  const sug = useMemo(() => suggestions(cfg), [cfg]);
  const [d, setD] = useState<Draft>(() => {
    const base = tx ? clone(tx) : { type: opts.type || 'expense', date: nowStr(), ...opts.preset };
    const dr = toDraft(base);
    if (!tx && dr.type === 'expense' && !dr.pays[0].method && sug.lastPay) dr.pays[0].method = sug.lastPay;
    return withAutoEarn(cfg, dr);
  });
  const [tab, setTab] = useState<'form' | 'json'>('form');
  const [json, setJson] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);

  // 결제 후 흐름 미리보기: 이 거래를 뺀 장부와 넣은 장부의 차이
  const beforeTxs = useMemo(() => store.ledgerTxs().filter((t) => !tx || t.id !== tx.id), [tx]);
  const before = useMemo(() => buildLedger(cfg, beforeTxs), [cfg, beforeTxs]);
  const deferred = useDeferredValue(d);
  const flow = useMemo(() => {
    const { tx: draft, errors } = fromDraft(cfg, deferred);
    if (errors.some((e) => e.startsWith('금액') || e.startsWith('날짜'))) return null;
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

  const switchTab = (v: 'form' | 'json') => {
    if (v === tab) return;
    if (v === 'json') {
      setJson(prettyJSON(fromDraft(cfg, d).tx));
    } else {
      const obj = safeParse(json);
      if (!isObj(obj)) { setErr('JSON 오류: 객체({ }) 하나여야 합니다'); return; }
      setD(toDraft(obj as Partial<Tx>));
    }
    setErr('');
    setTab(v);
  };

  const submit = async () => {
    let doc: Tx | null = null;
    let errors: string[] = [];
    if (tab === 'json') {
      const obj = safeParse(json);
      if (!isObj(obj)) errors.push('JSON 형식이 올바르지 않습니다 (객체 { } 하나여야 합니다)');
      else {
        doc = canonicalTx({ ...obj, date: normDate(obj.date) });
        if (!/^\d{4}-\d{2}-\d{2}/.test(doc.date || '')) errors.push('date 가 필요합니다 (예: "2026-12-21 12:30")');
        if (typeof doc.amount === 'string') {
          const p = parseAmount(doc.amount);
          if (p.error != null) errors.push(`amount: ${p.error}`);
          else { doc.amount = p.value; if (p.expr) doc.expr = p.expr; }
        }
      }
    } else ({ tx: doc, errors } = fromDraft(cfg, d));
    if (errors.length || !doc) { setErr(errors.join('\n')); return; }
    if (doc.hidden) {
      if (!store.vault) { setErr('감춘 내역을 쓰려면 먼저 설정 › 감춘 내역에서 암호를 정하세요.'); return; }
      if (!store.unlocked && !(await unlock())) return;
    }
    setBusy(true);
    try {
      await store.saveTx(doc, tx?.id || null);
      toast(tx ? '수정했습니다' : '저장했습니다');
      close();
    } catch (e) {
      setBusy(false);
      setErr((e as Error).message);
    }
  };

  const del = async () => {
    if (!tx) return;
    if (!(await confirmDialog({ title: '삭제', message: '이 내역을 삭제할까요?', ok: '삭제', danger: true }))) return;
    const saved = store.deleteTx(tx.id);
    toast('삭제했습니다', 'info', saved ? { action: { label: '되돌리기', fn: () => store.restoreTx(saved) } } : {});
    close();
  };
  const dup = () => {
    const src = tab === 'json' ? safeParse(json) : null;
    const copy: Partial<Tx> = isObj(src) ? { ...(src as Partial<Tx>) } : { ...fromDraft(cfg, d).tx };
    delete copy.id;
    copy.date = nowStr();
    close();
    openEditor(null, { type: txType(copy), preset: copy });
  };

  const fixedType = !(MAIN_TYPES as readonly string[]).includes(d.type);
  return (
    <Modal
      title={tx ? '내역 수정' : '새 기록'}
      size="lg"
      keepOnOutside
      initialFocus={tx ? undefined : amountRef}
      onSubmit={submit}
      footer={(
        <>
          {tx && <Button variant="ghost-danger" icon="trash" onClick={del}><span className="max-sm:sr-only">삭제</span></Button>}
          {tx && <Button variant="ghost" icon="copy" onClick={dup}><span className="max-sm:sr-only">복제</span></Button>}
          <span className="flex-1" />
          <Button onClick={() => close()}>취소</Button>
          <Button type="submit" variant="primary" disabled={busy}>저장</Button>
        </>
      )}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        {fixedType
          ? <Chip tone="outline" className="h-7 px-3 text-[13px]">{typeLabel(d.type)}</Chip>
          : (
            <Segmented
              aria-label="유형"
              value={d.type}
              onChange={(v) => update({ type: v, cat: '' }, { earn: true })}
              items={MAIN_TYPES.map((t) => ({ value: t, label: typeLabel(t) }))}
            />
          )}
        <Segmented size="sm" aria-label="입력 방식" value={tab} onChange={switchTab} items={[{ value: 'form', label: '입력' }, { value: 'json', label: 'JSON' }]} />
      </div>
      {tab === 'json'
        ? <JsonPane json={json} setJson={(v) => { setJson(v); setErr(''); }} />
        : <FormPane cfg={cfg} d={d} update={update} sug={sug} amountRef={amountRef} isNew={!tx} flow={flow} />}
      <FormError>{err}</FormError>
    </Modal>
  );
}

function JsonPane({ json, setJson }: { json: string; setJson: (v: string) => void }) {
  return (
    <>
      <Field label="거래 문서 (JSON) — 알려진 키 외에도 원하는 필드를 자유롭게 추가할 수 있어요">
        <Textarea value={json} onChange={(e) => setJson(e.target.value)} rows={16} spellCheck={false} autoCapitalize="off" className="font-mono text-[13px]" />
      </Field>
      <p className="mt-2 text-xs text-ink-2">주요 키: date, type(expense·income·transfer·point·balance·bill), cat, amount, expr, store, item, pay, installments, earn, from, to, account, tags, memo, hidden</p>
    </>
  );
}

const CALC_KEYS: Array<[string, string]> = [['+', '+'], ['-', '−'], ['*', '×'], ['/', '÷'], ['(', '('], [')', ')']];

function FormPane({ cfg, d, update, sug, amountRef, isNew, flow }: {
  cfg: Config; d: Draft; update: (p: Partial<Draft>, o?: { earn?: boolean }) => void; sug: ReturnType<typeof suggestions>;
  amountRef: React.RefObject<HTMLInputElement | null>; isNew: boolean; flow: DiffLine[] | null;
}) {
  const unit = amountUnit(cfg, d);
  const label = AMOUNT_LABEL[d.type] || '금액';
  const p = String(d.amount).trim() ? parseAmount(d.amount) : null;
  const evalText = !p ? '' : p.error != null ? `⚠ ${p.error}` : p.expr ? `= ${num(p.value)}${unit}` : '';
  const dateValue = `${String(d.date).replace(' ', 'T').slice(0, 16)}${String(d.date).length === 10 ? 'T00:00' : ''}`;
  const insertKey = (k: string) => {
    const el = amountRef.current;
    if (!el) return;
    const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? s;
    const v = el.value.slice(0, s) + k + el.value.slice(e);
    update({ amount: v }, { earn: true });
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + 1, s + 1); });
  };
  const extra = Object.keys(d.extra);

  return (
    <div className="flex flex-col gap-4">
      {/* 금액 */}
      <div className="flex flex-col gap-1.5">
        <label className="flex items-baseline gap-2 border-b-2 border-line pb-1 focus-within:border-accent">
          <span className="sr-only">{label}</span>
          <input
            ref={amountRef}
            value={d.amount}
            onChange={(e) => update({ amount: e.target.value }, { earn: true })}
            inputMode="decimal"
            enterKeyHint="done"
            placeholder={label}
            autoComplete="off"
            className="num min-w-0 flex-1 bg-transparent text-[30px] font-bold tracking-[-0.02em] outline-none placeholder:text-[22px] placeholder:font-semibold placeholder:text-ink-3"
          />
          <span className="text-[18px] font-semibold text-ink-2">{unit}</span>
        </label>
        <div className="flex flex-wrap items-center gap-1">
          <div aria-label="계산 기호" className="flex gap-1">
            {CALC_KEYS.map(([k, l]) => (
              <button key={k} type="button" tabIndex={-1} onClick={() => insertKey(k)} className="h-8 w-9 cursor-pointer rounded-[8px] bg-surface-2 text-[15px] font-semibold text-ink-2 hover:bg-surface-3">{l}</button>
            ))}
          </div>
          <span className={cn('num ml-auto text-[14px]', p?.error != null ? 'text-crit-ink' : 'text-ink-2')}>{evalText}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="날짜" className="sm:col-span-2">
          <Input type="datetime-local" value={dateValue} onValueChange={(v) => update({ date: v, dateOnly: false })} />
        </Field>
        <TypeFields cfg={cfg} d={d} update={update} sug={sug} isNew={isNew} />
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
            <small className="block text-ink-2">암호를 입력해야 보이고, 분류·가게·내역은 암호화됩니다</small>
          </Checkbox>
          {extra.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-ink-2">
              추가 필드 (JSON 탭에서 편집):
              {extra.map((k) => <Chip key={k} tone="mono">{k}: {typeof d.extra[k] === 'object' ? JSON.stringify(d.extra[k]) : String(d.extra[k])}</Chip>)}
            </div>
          )}
        </div>
      </Disclosure>
    </div>
  );
}

function TypeFields({ cfg, d, update, sug, isNew }: { cfg: Config; d: Draft; update: (p: Partial<Draft>, o?: { earn?: boolean }) => void; sug: ReturnType<typeof suggestions>; isNew: boolean }) {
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

  if (d.type === 'expense') {
    const hasCredit = d.pays.some((p) => resolve(cfg, p.method).kind === 'credit');
    const setPay = (i: number, patch: Partial<Draft['pays'][number]>) => update({ pays: d.pays.map((p, j) => (j === i ? { ...p, ...patch } : p)), payTouched: true }, { earn: true });
    // 새 기록에서 가게를 고르면, 그 가게의 마지막 거래로 비어 있는 분류·결제수단을 채운다
    const onStoreDone = () => {
      if (!isNew) return;
      const last = sug.lastByStore.get(d.store.trim());
      if (!last) return;
      const patch: Partial<Draft> = {};
      if (!d.cat && last.cat) patch.cat = last.cat;
      if (!d.payTouched && last.pay) patch.pays = [{ method: payList(last)[0].method, amount: '' }];
      if (Object.keys(patch).length) update(patch, { earn: true });
    };
    return (
      <>
        <Field label="분류" className={sug.recentCats.length ? full : undefined}>
          <Select value={d.cat} onChange={(v) => pickCat(v, 'expense')} groups={catGroups(cfg, 'expense')} placeholder="분류 선택" />
        </Field>
        {sug.recentCats.length > 0 && (
          <div className={cn('-mt-1 flex flex-wrap gap-1.5', full)}>
            {sug.recentCats.map((s) => <ChipButton key={s} on={s === d.cat} onClick={() => update({ cat: s })}>{s}</ChipButton>)}
          </div>
        )}
        <Field label="가게">
          <Input value={d.store} onValueChange={(v) => update({ store: v }, { earn: true })} onBlur={onStoreDone} list="dl-store" autoComplete="off" placeholder="예: CU" />
        </Field>
        <Field label="내역">
          <Input value={d.item} onValueChange={(v) => update({ item: v })} list="dl-item" autoComplete="off" placeholder="예: 삼각김밥" />
        </Field>
        <FieldGroup legend="결제" className={full}>
          {d.pays.map((p, i) => (
            <div key={i} className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <Select value={p.method} onChange={(v) => setPay(i, { method: v })} groups={methodGroups(cfg)} placeholder="결제수단 선택" aria-label={`결제수단 ${i + 1}`} className="min-w-0 flex-1" />
                {d.pays.length > 1 && (
                  <>
                    <Input value={p.amount} onValueChange={(v) => setPay(i, { amount: v })} inputMode="decimal" placeholder="나머지" aria-label={`결제 금액 ${i + 1}`} className="w-28 text-right" />
                    <IconButton icon="x" size="sm" label="결제수단 삭제" onClick={() => {
                      const pays = d.pays.filter((_, j) => j !== i);
                      if (pays.length === 1) pays[0] = { ...pays[0], amount: '' };
                      update({ pays }, { earn: true });
                    }} />
                  </>
                )}
              </div>
              {p.method && <span className="pl-1 text-[12.5px] text-ink-2">{chainText(cfg, p.method, date)}</span>}
            </div>
          ))}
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
        <datalist id="dl-store">{sug.stores.map((s) => <option key={s} value={s} />)}</datalist>
        <datalist id="dl-item">{(sug.itemsByStore.get(d.store) || []).map((s) => <option key={s} value={s} />)}</datalist>
      </>
    );
  }
  if (d.type === 'income') {
    return (
      <>
        <Field label="분류"><Select value={d.cat} onChange={(v) => pickCat(v, 'income')} groups={catGroups(cfg, 'income')} placeholder="분류 선택" /></Field>
        <Field label="입금 계좌"><Select value={d.to} onChange={(v) => update({ to: v })} options={accountOptions(cfg, { includePoints: true })} placeholder="계좌 선택" /></Field>
        <Field label="내역" className={full}><Input value={d.item} onValueChange={(v) => update({ item: v })} placeholder="예: 12월 급여" autoComplete="off" /></Field>
      </>
    );
  }
  if (d.type === 'transfer') {
    return (
      <>
        <Field label="보내는 곳"><Select value={d.from} onChange={(v) => update({ from: v })} groups={methodGroups(cfg)} placeholder="출금 계좌·카드" /></Field>
        <Field label="받는 곳"><Select value={d.to} onChange={(v) => update({ to: v })} groups={methodGroups(cfg)} placeholder="입금 계좌·카드·포인트" /></Field>
        <Field label="받는 금액 (다를 때만)" className={full}><Input value={d.toAmount} onValueChange={(v) => update({ toAmount: v })} inputMode="decimal" placeholder="환전·포인트 전환·수수료 등" /></Field>
        {hint('신용카드를 받는 곳으로 고르면 카드대금 선결제로 처리되어 다음 청구액에서 빠집니다.')}
      </>
    );
  }
  if (d.type === 'point') {
    return (
      <>
        <Field label="포인트"><Select value={d.account} onChange={(v) => update({ account: v })} options={accountOptions(cfg, { kind: 'point' })} placeholder="포인트 선택" /></Field>
        <Field label="구분">
          <Segmented value={d.pointMode} onChange={(v) => update({ pointMode: v })} items={[{ value: 'earn', label: '적립' }, { value: 'use', label: '사용·소멸' }]} className="self-start" />
        </Field>
      </>
    );
  }
  if (d.type === 'balance') {
    return (
      <>
        <Field label="계좌" className={full}><Select value={d.account} onChange={(v) => update({ account: v })} options={accountOptions(cfg, { includePoints: true })} placeholder="계좌 선택" /></Field>
        {hint('이 시각의 실제 잔액을 입력하면 이후 거래로 현재 잔액을 계산합니다.')}
      </>
    );
  }
  if (d.type === 'bill') {
    return (
      <>
        <Field label="카드" className={full}><Select value={d.card} onChange={(v) => update({ card: v })} groups={methodGroups(cfg, { accounts: false, points: false })} placeholder="카드 선택" /></Field>
        {hint('날짜는 결제일로 입력하세요. 계산된 청구액 대신 이 금액이 출금됩니다 (연회비·할인 반영).')}
      </>
    );
  }
  return null;
}

function Earns({ cfg, d, update }: { cfg: Config; d: Draft; update: (p: Partial<Draft>) => void }) {
  if (!cfg.accounts.some((a) => a.kind === 'point')) return null;
  const setRow = (i: number, patch: Partial<Draft['earns'][number]>) => update({ earns: d.earns.map((e, j) => (j === i ? { ...e, ...patch } : e)), earnTouched: true });
  return (
    <FieldGroup legend="적립" className="sm:col-span-2">
      {d.earns.map((e, i) => (
        <div key={i} className="flex items-center gap-2">
          <Select value={e.point} onChange={(v) => setRow(i, { point: v })} options={accountOptions(cfg, { kind: 'point' })} placeholder="포인트 선택" aria-label="적립 포인트" className="min-w-0 flex-1" />
          <Input value={e.amount} onValueChange={(v) => setRow(i, { amount: v })} inputMode="decimal" aria-label="적립량" className="w-28 text-right" />
          <IconButton icon="x" size="sm" label="적립 삭제" onClick={() => update({ earns: d.earns.filter((_, j) => j !== i), earnTouched: true })} />
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="link" icon="plus" onClick={() => update({ earns: [...d.earns, { point: '', amount: '' }], earnTouched: true })}>적립 추가</Button>
        {!d.earnTouched && d.earns.length > 0 && <span className="text-[12.5px] text-ink-2">결제수단·가게 규칙으로 자동 계산됨</span>}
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
  const dueOf = new Map<string, string[]>();
  for (const l of lines) {
    if (l.type === 'card' && l.card.account) {
      if (!dueOf.has(l.card.account)) dueOf.set(l.card.account, []);
      dueOf.get(l.card.account)!.push(fmtMD(l.stmt.due));
    }
  }
  return (
    <section aria-live="polite" className="rounded-[12px] bg-surface-2 px-3.5 py-3">
      <h4 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-ink-2"><Icon name="arrow" className="size-4" />결제 후 흐름</h4>
      <ul className="flex flex-col gap-2">
        {lines.map((l, i) => {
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
          const from = immediate ? l.before.current : l.before.projected;
          const to = immediate ? l.after.current : l.after.projected;
          const when = immediate ? (l.dCur < 0 ? '즉시 출금' : '즉시 입금') : `${(dueOf.get(a.id) || []).join('·')} 출금 후 예상 잔액`;
          const short = (immediate ? l.after.projected : to) < 0 && a.kind !== 'point';
          return (
            <li key={i} className={cn('grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5', short && 'text-crit-ink')}>
              <EntityIcon ent={a} className="size-[18px] text-ink-2" />
              <span className="flex min-w-0 flex-col">
                <b className="truncate text-[14px] font-semibold text-ink">{a.name}</b>
                <small className="truncate text-[12px] text-ink-2">
                  {a.kind === 'point' ? (l.dCur >= 0 ? '적립' : '사용') : when}
                  {short && <span className="font-semibold text-crit-ink"> · 잔액 부족 예상</span>}
                </small>
              </span>
              <span className="num text-right text-[13px] whitespace-nowrap text-ink"><s className="text-ink-3">{fmtUnits(a, from)}</s> → <b>{fmtUnits(a, to)}</b></span>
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
        const used = new Set(c[key].map((x) => x.color));
        const color = [1, 2, 3, 4, 5, 6, 7, 8].find((n) => !used.has(n)) ?? 0;
        m = { name: majorName, icon: '·', color, subs: [] };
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
