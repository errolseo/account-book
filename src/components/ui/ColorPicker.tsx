// 분류 색 고르기: 팔레트(라이트·다크 테마마다 맞춘 18색) + 직접 고르기(브라우저 색 선택기·#RRGGBB 입력)
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../Icon.tsx';
import { Input } from './Field.tsx';
import { CAT_PALETTE, catColor, colorKey, normHex, paletteIndex, cn, type CatColor } from './cn.ts';

const COLS = 9;
const RAINBOW = 'conic-gradient(#ec4647, #f2a600, #7cb518, #00a7c9, #257de0, #b03ac4, #ec4647)';

/** 지금 테마에서 보이는 색 (#rrggbb). 색 선택기와 색 코드 칸의 처음 값 */
function shownHex(c: CatColor): string {
  const hex = normHex(c);
  if (hex) return hex;
  const v = typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(`--c${paletteIndex(c)}`);
  return normHex(v) ?? '#9e9e9e';
}

export interface ColorPickerProps {
  value: CatColor;
  onChange: (c: CatColor) => void;
  /** 다른 분류가 쓰는 색: colorKey → 분류 이름들 (팔레트에 점으로 표시) */
  used?: ReadonlyMap<string, string[]>;
  /** 고른 색으로 그린 미리보기 (예: 분류 아이콘) */
  preview?: ReactNode;
  legend?: string;
}

export function ColorPicker({ value, onChange, used, preview, legend = '색' }: ColorPickerProps) {
  const custom = normHex(value);
  const sel = custom ? -1 : CAT_PALETTE.findIndex((p) => p.n === paletteIndex(value));
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  // 색 코드 칸: 적는 중에는 적은 글자 그대로, 아니면 지금 색
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const hex = shownHex(value);

  const pick = (i: number) => {
    onChange(CAT_PALETTE[i].n);
    setDraft(null);
    setBad(false);
    refs.current[i]?.focus();
  };
  // 라디오 묶음처럼: 방향키로 옮기며 고른다 (위·아래는 한 줄씩), Home·End 는 처음·끝
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = CAT_PALETTE.length;
    const step = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLS, ArrowUp: -COLS } as Record<string, number>)[e.key];
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : step != null ? (i + step + n) % n : null;
    if (to == null) return;
    e.preventDefault();
    pick(to);
  };
  const typed = (v: string) => {
    setDraft(v);
    setBad(false);
    const h = /^#?[0-9a-f]{6}$/i.test(v.trim()) ? normHex('#' + v.trim().replace(/^#/, '')) : null;
    if (h) onChange(h);
  };
  const leave = () => {
    if (draft == null) return;
    const h = normHex('#' + draft.trim().replace(/^#/, ''));
    if (h) { onChange(h); setDraft(null); } else if (draft.trim()) setBad(true);
    else setDraft(null);
  };
  const usedBy = (c: CatColor) => used?.get(colorKey(c)) ?? [];

  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-[13px] font-semibold text-ink-2">{legend}</legend>
      <div role="radiogroup" aria-label="팔레트" className="grid w-max grid-cols-9 gap-2">
        {CAT_PALETTE.map((p, i) => {
          const others = usedBy(p.n);
          const label = p.name + (others.length ? ` · ${others.join(', ')}에서 사용 중` : '');
          const on = i === sel;
          return (
            <button
              key={p.n}
              ref={(el) => { refs.current[i] = el; }}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={label}
              title={label}
              tabIndex={(sel < 0 ? i === 0 : on) ? 0 : -1}
              onClick={() => pick(i)}
              onKeyDown={(e) => onKey(e, i)}
              className={cn('grid size-7 cursor-pointer place-items-center rounded-full ring-offset-2 ring-offset-surface transition-shadow', on && 'ring-2 ring-ink')}
              style={{ background: catColor(p.n) }}
            >
              {on ? <Icon name="check" className="size-4 text-white drop-shadow-[0_0_1px_rgba(0,0,0,.6)]" />
                : others.length > 0 && <i aria-hidden className="size-1.5 rounded-full bg-white/90 shadow-[0_0_1px_rgba(0,0,0,.5)]" />}
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {/* 직접 고르기: 둥근 견본을 누르면 브라우저의 색 선택기가 열린다 (위에 투명한 색 입력을 겹침) */}
        <label
          title="직접 고르기"
          className={cn('relative grid size-7 shrink-0 cursor-pointer place-items-center rounded-full ring-offset-2 ring-offset-surface focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent', custom && 'ring-2 ring-ink')}
          style={{ background: custom ?? RAINBOW }}
        >
          <input
            type="color"
            aria-label="직접 고르기 (색 선택기)"
            value={hex}
            onChange={(e) => { const h = normHex(e.target.value); if (h) { onChange(h); setDraft(null); setBad(false); } }}
            className="absolute inset-0 size-full cursor-pointer rounded-full opacity-0"
          />
          {custom && <Icon name="check" className="pointer-events-none size-4 text-white drop-shadow-[0_0_1px_rgba(0,0,0,.6)]" />}
        </label>
        <span className="text-[13.5px] text-ink-2">직접 고르기</span>
        <Input
          aria-label="색 코드"
          value={draft ?? hex.toUpperCase()}
          onValueChange={typed}
          onBlur={leave}
          // 다 적지 않은 색 코드(#abc 등)에서 Enter: 창을 저장하기 전에 먼저 색으로 바꾼다
          onKeyDown={(e) => { if (e.key === 'Enter' && draft != null && !/^#?[0-9a-f]{6}$/i.test(draft.trim())) { e.preventDefault(); leave(); } }}
          maxLength={7}
          spellCheck={false}
          autoComplete="off"
          placeholder="#RRGGBB"
          aria-invalid={bad || undefined}
          className="num h-9 w-[6.5rem] font-mono text-[13.5px]"
        />
        {preview && <span className="ml-auto flex items-center gap-2">{preview}</span>}
      </div>
      {bad && <p className="mt-1.5 text-[13px] text-crit-ink">#RRGGBB 형식으로 적어 주세요 (예: #3A7BD5)</p>}
      {used && used.size > 0 && <p className="mt-1.5 text-[12.5px] text-ink-3">점이 찍힌 색은 다른 대분류가 쓰고 있어요</p>}
    </fieldset>
  );
}
