// 엑셀(구글 시트)에서 복사한 여러 줄 붙여넣기 (시트에서 여러 칸을 붙여넣으면 열린다):
// 열 맞추기 → 미리보기(읽은 날짜·금액, 이미 있는 내역과 같아 보이는 줄, 추가할 내역 요약) → 추가 → 알림의 '되돌리기'
import { useMemo, useState } from 'react';
import { num, newId, todayStr, fmtCellDate } from '../../lib/util.ts';
import { periodOf, anchorYm } from '../../lib/period.ts';
import { parseTSV, guessMapping, FIELDS, type PasteField } from '../../lib/paste.ts';
import { store } from '../../lib/store.ts';
import { getUI } from '../../state/hooks.ts';
import { openOverlay } from '../../components/ui/overlay.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { Checkbox } from '../../components/ui/Field.tsx';
import { Select } from '../../components/ui/Select.tsx';
import { toast } from '../../components/ui/Toast.tsx';
import { cn } from '../../components/ui/cn.ts';
import { planPaste, readNote, pasteSummary, dupNote, type PasteState } from './pastePlan.ts';
import { sheetHistory } from './sheetUndo.ts';
import { undoNow } from './sheetActions.ts';

const FIELD_OPTIONS = Object.entries(FIELDS).map(([value, label]) => ({ value, label }));
/** 미리보기에 보이는 줄 수 */
const PREVIEW = 8;

/** startCol: 붙여넣은 칸의 열 (글자 열의 뜻을 시트 열 순서로 추측할 때) */
export function openPasteDialog(text: string, { startCol = null as number | null } = {}) {
  const rows = parseTSV(text);
  if (!rows.length) { toast('읽을 수 있는 줄이 없어요', 'warn'); return; }
  return openOverlay((close) => <PasteDialog rows={rows} startCol={startCol} close={close} />);
}

function PasteDialog({ rows, startCol, close }: { rows: string[][]; startCol: number | null; close: () => void }) {
  const cfg = store.config;
  const month = anchorYm(periodOf(getUI().period), todayStr());
  const year = month.slice(0, 4);
  const opts = { year, month, newId };
  const [st, setSt] = useState<PasteState>(() => {
    const g = guessMapping(cfg, rows, { ...opts, startCol });
    return { rows, map: g.map as PasteField[], header: g.header };
  });
  const [skipDup, setSkipDup] = useState(true);
  /** 열 뜻·머리글·건너뛰기를 바꿨으면 ESC·닫기·뒤로 가기 때 버릴지 묻는다 */
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const change = (fn: (s: PasteState) => PasteState) => { setSt(fn); setTouched(true); };

  // 설정·내역은 창을 연 동안 그대로라고 본다. 같은 배열이어야 분류 추측의 색인을 다시 만들지 않는다
  const existing = useMemo(() => store.viewTxs(), []);
  const byId = useMemo(() => new Map(existing.map((t) => [t.id, t])), [existing]);
  const p = useMemo(() => planPaste(cfg, existing, st, opts), [st]);
  const dups = p.txs.filter((t) => p.dupOf.has(t.id));
  const add = skipDup ? p.txs.filter((t) => !p.dupOf.has(t.id)) : p.txs;

  const submit = async () => {
    if (!add.length || busy) return;
    setBusy(true);
    try {
      await store.importBundle({ txs: add }, { op: '붙여넣기' });
    } catch (e) {
      setBusy(false);
      toast(`추가하지 못했어요: ${(e as Error).message}`, 'error');
      return;
    }
    const step = sheetHistory.addedMany(add.map((t) => t.id), `붙여넣은 ${num(add.length)}건`);
    close();
    const skipped = skipDup && dups.length ? ` (같아 보이는 ${num(dups.length)}줄은 건너뜀)` : '';
    toast(`${num(add.length)}건을 추가했어요${skipped}`, 'info', step ? { action: { label: '되돌리기', fn: () => undoNow(step) } } : {});
  };

  const width = st.map.length;
  const preview = p.body.slice(0, PREVIEW);
  const summary = pasteSummary(add);
  const th = 'border-b border-line px-1.5 py-1.5 text-left align-bottom';
  const dupTip = dups.slice(0, 5).map((t) => `${fmtCellDate(t.date, year)} ${num(t.amount)}원 → ${dupNote(cfg, byId, p.dupOf.get(t.id), year)}`).join('\n');
  return (
    <Modal
      title="엑셀에서 붙여넣기"
      size="xl"
      keepOnOutside
      dirty={touched}
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button variant="primary" disabled={!add.length || busy} onClick={submit}>{num(add.length)}건 추가</Button></>}
    >
      <p className="mb-3 text-[13px] text-ink-2">열마다 무엇인지 확인하세요. 내용을 보고 추측했어요.</p>
      <div className="overflow-x-auto rounded-[10px] border border-line">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr>
              {st.map.map((f, i) => (
                <th key={i} className={cn(th, 'min-w-[7.5rem]')}>
                  <Select
                    size="sm"
                    value={f}
                    options={FIELD_OPTIONS}
                    aria-label={`${i + 1}번째 열`}
                    onChange={(v) => change((s) => ({ ...s, map: s.map.map((x, j) => (j === i ? (v as PasteField) : x)) }))}
                  />
                </th>
              ))}
              <th className={th}><span className="sr-only">상태</span></th>
            </tr>
            {st.header && (
              <tr className="text-ink-2">
                {Array.from({ length: width }, (_, j) => <th key={j} className={cn(th, 'font-semibold')}>{st.rows[0][j] ?? ''}</th>)}
                <th className={th} />
              </tr>
            )}
          </thead>
          <tbody>
            {preview.map((r, i) => {
              const t = p.byRow[i];
              const hits = t ? p.dupOf.get(t.id) : undefined;
              return (
                <tr key={i} className={cn('border-b border-line/70 align-top last:border-0', !t && 'bg-crit/8', hits && skipDup && 'text-ink-3')}>
                  {Array.from({ length: width }, (_, j) => {
                    const note = readNote(st.map[j], r[j] ?? '', t, opts);
                    return (
                      <td key={j} className={cn('max-w-[16rem] px-1.5 py-1.5', st.map[j] === 'skip' && 'text-ink-3')}>
                        <span className="block truncate">{r[j] ?? ''}</span>
                        {/* 어떻게 읽었는지 (원문과 다를 때만): 12-17 → 2026-12-17, =1900-1800 → 100 */}
                        {note && <span className={cn('block truncate text-[11.5px]', t ? 'text-ink-3' : 'text-crit-ink')}>{note}</span>}
                      </td>
                    );
                  })}
                  <td className="px-1.5 py-1.5 text-[11.5px] whitespace-nowrap text-ink-3" title={hits ? `이미 있는 내역: ${dupNote(cfg, byId, hits, year)}` : undefined}>
                    {hits ? (skipDup ? '건너뜀' : '이미 있음') : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-[13px] text-ink-2">
        <span>{p.body.length > preview.length ? `… 외 ${num(p.body.length - preview.length)}줄` : ''}</span>
        {/* 추가할 내역 요약: 연도·기간을 잘못 읽었는지 한눈에 */}
        {summary && <span className="num">{summary}</span>}
      </div>
      <div className="mt-4 flex flex-col gap-2.5">
        <Checkbox checked={st.header} onCheckedChange={(v) => change((s) => ({ ...s, header: v }))}>첫 줄은 머리글 (추가하지 않음)</Checkbox>
        <Checkbox checked={skipDup} onCheckedChange={(v) => { setSkipDup(v); setTouched(true); }}>
          이미 있는 내역과 같아 보이는 줄은 건너뛰기{' '}
          <span className="text-ink-2" title={dupTip || undefined}>(날짜·금액·결제수단·가게가 맞음){dups.length ? ` — ${num(dups.length)}줄` : ''}</span>
        </Checkbox>
      </div>
      {p.errors.length > 0 && (
        <div role="alert" className="mt-3 rounded-[10px] bg-crit/10 px-3 py-2 text-[13px] text-crit-ink">
          <b>{p.errors.length}줄은 읽지 못해 건너뜁니다</b>
          <ul className="mt-1 list-disc pl-5">{p.errors.slice(0, 5).map((e) => <li key={e.row}>{e.row + 1}번째 줄: {e.message}</li>)}</ul>
        </div>
      )}
    </Modal>
  );
}
