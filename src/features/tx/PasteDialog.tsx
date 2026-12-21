// 엑셀(구글 시트)에서 복사한 여러 줄 붙여넣기: 열 맞추기 → 미리보기 → 추가
import { useMemo, useRef, useState } from 'react';
import { num, newId } from '../../lib/util.ts';
import { parseTSV, guessMapping, rowsToTxs, FIELDS, dupKey, type PasteField } from '../../lib/paste.ts';
import { store } from '../../lib/store.ts';
import { getUI } from '../../state/hooks.ts';
import { openOverlay } from '../../components/ui/overlay.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { Checkbox, Textarea } from '../../components/ui/Field.tsx';
import { Select } from '../../components/ui/Select.tsx';
import { toast } from '../../components/ui/Toast.tsx';
import { cn } from '../../components/ui/cn.ts';

const FIELD_OPTIONS = Object.entries(FIELDS).map(([value, label]) => ({ value, label }));

export function openPasteDialog(text = '', { startCol = null as number | null } = {}) {
  return openOverlay((close) => <PasteDialog initial={text} startCol={startCol} close={close} />);
}

function PasteDialog({ initial, startCol, close }: { initial: string; startCol: number | null; close: () => void }) {
  const cfg = store.config;
  const month = getUI().month;
  const opts = { year: month.slice(0, 4), month };
  const read = (t: string) => {
    const rows = parseTSV(t);
    const g = guessMapping(cfg, rows, { ...opts, startCol });
    return { rows, map: g.map as PasteField[], header: g.header };
  };
  const [st, setSt] = useState(() => (initial ? read(initial) : { rows: [] as string[][], map: [] as PasteField[], header: false }));
  const [skipDup, setSkipDup] = useState(true);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const c = useMemo(() => {
    const body = st.header ? st.rows.slice(1) : st.rows;
    const { txs, errors } = rowsToTxs(cfg, body, st.map, { ...opts, newId });
    const existing = new Set(store.viewTxs().map(dupKey));
    const dups = txs.filter((t) => existing.has(dupKey(t)));
    const add = skipDup ? txs.filter((t) => !existing.has(dupKey(t))) : txs;
    return { body, errors, dups, add };
  }, [st, skipDup]); // 설정·내역은 창을 연 동안 그대로라고 본다

  const load = (t: string) => {
    const next = read(t);
    if (!next.rows.length) { toast('읽을 수 있는 줄이 없어요', 'warn'); return; }
    setSt(next);
  };
  const add = async () => {
    if (!c.add.length) return;
    setBusy(true);
    await store.importBundle({ txs: c.add }, { op: '붙여넣기' });
    close();
    toast(`${num(c.add.length)}건을 추가했어요${c.dups.length && skipDup ? ` (같은 내역 ${c.dups.length}건은 건너뜀)` : ''}`);
  };

  if (!st.rows.length) {
    return (
      <Modal
        title="엑셀에서 붙여넣기"
        size="lg"
        initialFocus={taRef}
        footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button variant="primary" onClick={() => (text.trim() ? load(text) : taRef.current?.focus())}>읽기</Button></>}
      >
        <p className="mb-3 text-[13px] text-ink-2">엑셀(또는 구글 시트)에서 복사한 줄을 아래에 붙여넣으세요. 첫 줄이 머리글이어도 됩니다.</p>
        <Textarea
          ref={taRef}
          rows={10}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const t = e.clipboardData.getData('text/plain');
            if (!t.trim()) return;
            e.preventDefault();
            load(t);
          }}
          placeholder={'2026-12-17 12:47\t10000\t회사\t[식당] 점심'}
          aria-label="붙여넣을 표"
          className="font-mono text-[13px]"
        />
      </Modal>
    );
  }

  const width = st.map.length;
  const preview = c.body.slice(0, 8);
  const errRows = new Set(c.errors.map((e) => e.row));
  const th = 'border-b border-line px-1.5 py-1.5 text-left align-bottom';
  return (
    <Modal
      title="엑셀에서 붙여넣기"
      size="xl"
      keepOnOutside
      footer={<><span className="flex-1" /><Button onClick={() => close()}>취소</Button><Button variant="primary" disabled={!c.add.length || busy} onClick={add}>{num(c.add.length)}건 추가</Button></>}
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
                    onChange={(v) => setSt((s) => ({ ...s, map: s.map.map((x, j) => (j === i ? (v as PasteField) : x)) }))}
                  />
                </th>
              ))}
            </tr>
            {st.header && (
              <tr className="text-ink-2">
                {Array.from({ length: width }, (_, j) => <th key={j} className={cn(th, 'font-semibold')}>{st.rows[0][j] ?? ''}</th>)}
              </tr>
            )}
          </thead>
          <tbody>
            {preview.map((r, i) => (
              <tr key={i} className={cn('border-b border-line/70 last:border-0', errRows.has(i) && 'bg-crit/8')}>
                {Array.from({ length: width }, (_, j) => <td key={j} className={cn('max-w-[16rem] truncate px-1.5 py-1.5', st.map[j] === 'skip' && 'text-ink-3')}>{r[j] ?? ''}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {c.body.length > preview.length && <p className="mt-2 text-[13px] text-ink-2">… 외 {num(c.body.length - preview.length)}줄</p>}
      <div className="mt-4 flex flex-col gap-2.5">
        <Checkbox checked={st.header} onCheckedChange={(v) => setSt((s) => ({ ...s, header: v }))}>첫 줄은 머리글 (추가하지 않음)</Checkbox>
        <Checkbox checked={skipDup} onCheckedChange={setSkipDup}>
          이미 있는 내역과 같은 줄은 건너뛰기 <span className="text-ink-2">(날짜·금액·분류·가게·내역이 모두 같음){c.dups.length ? ` — ${c.dups.length}줄` : ''}</span>
        </Checkbox>
      </div>
      {c.errors.length > 0 && (
        <div role="alert" className="mt-3 rounded-[10px] bg-crit/10 px-3 py-2 text-[13px] text-crit-ink">
          <b>{c.errors.length}줄은 읽지 못해 건너뜁니다</b>
          <ul className="mt-1 list-disc pl-5">{c.errors.slice(0, 5).map((e) => <li key={e.row}>{e.row + 1}번째 줄: {e.message}</li>)}</ul>
        </div>
      )}
    </Modal>
  );
}
