import type { ReactElement, ReactNode } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { catColor, type CatColor } from './cn.ts';

/** 차트 툴팁 내용: 제목과 [값, 라벨, 색?] 줄들 */
export interface TipData { t?: string; r: Array<[string, string, CatColor?]> }

export function TipContent({ data }: { data: TipData }) {
  return (
    <div className="min-w-[120px]">
      {data.t && <div className="mb-1 text-xs font-semibold text-ink-2">{data.t}</div>}
      {data.r.map(([v, l, c], i) => (
        <div key={i} className="flex items-center gap-2 text-[13px]">
          {c != null && <i className="size-2 shrink-0 rounded-full" style={{ background: catColor(c) }} />}
          <b className="num font-semibold">{v}</b>
          {l && <span className="truncate text-ink-2">{l}</span>}
        </div>
      ))}
    </div>
  );
}

/**
 * 마우스를 올리면 보이는 보조 설명 (Base UI Tooltip). 터치 기기에서는 보이지 않으므로
 * 중요한 값은 화면이나 표에서도 볼 수 있게 둔다.
 */
export function Tip({ content, children }: { content: ReactNode | TipData; children: ReactElement }) {
  const isData = (c: unknown): c is TipData => !!c && typeof c === 'object' && 'r' in c && Array.isArray((c as TipData).r);
  const body: ReactNode = isData(content) ? <TipContent data={content} /> : content;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={8} className="z-50">
          <Tooltip.Popup className="max-w-[260px] origin-[var(--transform-origin)] rounded-[10px] bg-surface px-3 py-2 text-ink shadow-pop ring-1 ring-line transition-[scale,opacity] duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:opacity-0">
            {body}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export const TipProvider = Tooltip.Provider;
