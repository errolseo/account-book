// 거래 표시 조각: 아이콘, 금액, 결제 칩, 목록 한 줄, 달 경계
import { memo, type ReactNode } from 'react';
import { num, won, swon, fmtMD, fmtTime, isDataDate } from '../lib/util.ts';
import { txType, payList, earnList, catInfo, extraKeys, lineList, ACCOUNT_KINDS, CARD_KINDS, UNCAT } from '../lib/model.ts';
import { resolve, cycleOf, getAccount } from '../lib/ledger.ts';
import { fmtUnits, fmtUnitsSigned, unitOf, chainText, txTitle } from '../lib/format.ts';
import type { Config, Entity, Tx } from '../lib/types.ts';
import { Icon, ACCOUNT_ICON, CARD_ICON, type IconName } from './Icon.tsx';
import { Chip } from './ui/Chip.tsx';
import { cn, catColor, type CatColor } from './ui/cn.ts';

export function entityIconName(ent: Entity | null | undefined): IconName {
  if (!ent) return 'wallet';
  const kind = String(ent.kind ?? '');
  if (kind in CARD_KINDS && !(kind in ACCOUNT_KINDS)) return CARD_ICON[kind] || 'card';
  return ACCOUNT_ICON[kind] || 'wallet';
}
export function EntityIcon({ ent, className }: { ent: Entity | null | undefined; className?: string }) {
  return <Icon name={entityIconName(ent)} className={className} />;
}

const TYPE_ICON: Record<string, IconName> = { income: 'income', transfer: 'transfer', point: 'star', balance: 'scale', bill: 'receipt' };

/** 둥근 네모 아이콘 (분류 이모지 또는 유형 아이콘) */
export function Badge({ color, children, size = 'md', className }: { color?: CatColor | 'income' | 'neutral'; children: ReactNode; size?: 'sm' | 'md'; className?: string }) {
  const bg = color === 'income' ? 'color-mix(in srgb, var(--good) 14%, var(--surface))'
    : color === 'neutral' || color == null ? 'var(--surface-2)'
      : `color-mix(in srgb, ${catColor(color)} 16%, var(--surface))`;
  return (
    <span
      className={cn('grid shrink-0 place-items-center rounded-[11px] text-[17px] leading-none', size === 'sm' ? 'size-8 text-[15px]' : 'size-10', color === 'income' ? 'text-good-ink' : 'text-ink-2', className)}
      style={{ background: bg }}
    >
      {children}
    </span>
  );
}

export function TxIcon({ cfg, t }: { cfg: Config; t: Tx }) {
  const type = txType(t);
  if (type === 'expense') {
    const { major } = catInfo(cfg, t.cat);
    return <Badge color={major.color ?? 0}>{major.icon || '·'}</Badge>;
  }
  if (type === 'income') {
    const { major } = catInfo(cfg, t.cat);
    return <Badge color="income">{major.icon && major.icon !== '·' ? major.icon : <Icon name="income" />}</Badge>;
  }
  return <Badge color="neutral"><Icon name={TYPE_ICON[type] || 'list'} /></Badge>;
}

export function TxAmount({ cfg, t, className }: { cfg: Config; t: Tx; className?: string }) {
  const type = txType(t);
  const amt = Number(t.amount) || 0;
  const cls = cn('num shrink-0 text-right font-bold whitespace-nowrap', className);
  if (type === 'expense') return amt < 0 ? <span className={cn(cls, 'text-good-ink')}>{swon(-amt)}</span> : <span className={cls}>{won(amt)}</span>;
  if (type === 'income') return <span className={cn(cls, 'text-good-ink')}>{swon(amt)}</span>;
  if (type === 'point') {
    const a = getAccount(cfg, t.account ?? t.point ?? t.to);
    return <span className={cn(cls, amt > 0 && 'text-good-ink')}>{fmtUnitsSigned(a, amt)}</span>;
  }
  if (type === 'balance') return <span className={cn(cls, 'font-semibold text-ink-2')}>= {fmtUnits(getAccount(cfg, t.account), Number(t.balance ?? t.amount) || 0)}</span>;
  return <span className={cn(cls, 'font-semibold text-ink-2')}>{won(amt)}</span>;
}

/** 분류 목록에 없는 분류 (비었으면 아님). 통계에서는 '미분류'로 묶인다. 목록 줄·시트 칸이 같은 기준으로 표시한다 */
export const unknownCat = (cfg: Config, cat: unknown) => cat != null && cat !== '' && catInfo(cfg, cat).major === UNCAT;
export const UNKNOWN_CAT_TIP = '분류 목록에 없는 소분류예요. 설정 → 분류에서 추가하면 통계에 반영돼요';

/** 부호를 한 번만 붙인 수: 환불의 몫은 '−1,800' (하이픈 '-' 이 아니라 빼기 부호) */
const signedNum = (v: number) => (v < -0.5 ? `−${num(-v)}` : num(v));

export function PayChips({ cfg, t }: { cfg: Config; t: Tx }) {
  const pays = payList(t);
  const multi = pays.length > 1;
  const date = isDataDate(t.date) ? t.date : undefined; // 읽을 수 없는 날짜면 결제일을 붙이지 않는다
  return (
    <>
      {pays.map((p, i) => {
        const r = resolve(cfg, p.method);
        let label: string;
        if (r.kind === 'unknown') label = `${p.method}?`;
        else if (r.kind === 'point') {
          const units = Number(p.units ?? p.amount / (Number(r.account!.rate) || 1)) || 0;
          label = `${r.account!.name} ${units < -0.5 ? `−${fmtUnits(r.account, -units)}` : fmtUnits(r.account, units)}`;
        } else {
          label = r.chain[0]?.name ?? p.method;
          if (r.kind === 'credit' && date) label += ` · ${fmtMD(cycleOf(r.card!, date).due)}`;
          if (multi) label += ` ${signedNum(p.amount)}`;
        }
        return <Chip key={i} tone={r.kind === 'point' ? 'point' : r.kind === 'unknown' ? 'warn' : 'default'} title={chainText(cfg, p.method, date)}>{label}</Chip>;
      })}
      {earnList(t).map((e, i) => {
        const a = getAccount(cfg, e.point);
        // 환불이 되돌린 적립은 '−50P' (부호를 겹쳐 '+-50P' 로 쓰지 않는다)
        return e.amount < 0
          ? <Chip key={`e${i}`} title={`${a?.name || e.point} 적립 되돌림`}>{fmtUnitsSigned(a, e.amount)}</Chip>
          : <Chip key={`e${i}`} tone="earn" title={`${a?.name || e.point} 적립`}>+{num(e.amount)}{unitOf(a)}</Chip>;
      })}
    </>
  );
}

/**
 * 목록 한 줄 (누르면 편집). 같은 거래(t)·설정이면 다시 그리지 않는다.
 * extra: 줄 안의 칩 뒤에 붙일 것
 */
export const TxRow = memo(function TxRow({ cfg, t, showDate = false, onOpen, extra }: {
  cfg: Config; t: Tx; showDate?: boolean; onOpen?: (t: Tx) => void; extra?: ReactNode;
}) {
  const type = txType(t);
  const [title, sub] = txTitle(cfg, t);
  const cat = type === 'expense' || type === 'income' ? catInfo(cfg, t.cat) : null;
  const oddCat = !!cat && unknownCat(cfg, t.cat);
  // 수입의 입금 계좌가 설정에 없으면 시트처럼 알린다 (결제수단은 PayChips 가 '?' 칩으로)
  const oddTo = type === 'income' && resolve(cfg, t.to).kind === 'unknown' ? String(t.to) : '';
  const extras = extraKeys(t).slice(0, 2);
  const lines = lineList(t);
  const dated = isDataDate(t.date);
  const meta = 'text-[12.5px] text-ink-2';
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen?.(t)}
        className={cn('flex w-full cursor-pointer items-center gap-3 rounded-[12px] px-2.5 py-2.5 text-left transition-colors hover:bg-surface-2', t.hidden && 'bg-hidden/5')}
      >
        <TxIcon cfg={cfg} t={t} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate"><b className="font-semibold">{title}</b>{sub && <span className="text-ink-2"> {sub}</span>}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {t.hidden && <Chip tone="hidden"><Icon name="eyeOff" className="size-3.5" />감춤</Chip>}
            {!dated && <Chip tone="warn" title="날짜를 읽을 수 없어요. 눌러서 고쳐 주세요">{t.date ? `날짜 ${String(t.date)}` : '날짜 없음'}</Chip>}
            {dated && showDate && <span className={meta}>{fmtMD(t.date!)}</span>}
            {dated && fmtTime(t.date) && <span className={meta}>{fmtTime(t.date)}</span>}
            {cat?.sub && (oddCat ? <Chip tone="warn" title={UNKNOWN_CAT_TIP}>{cat.sub}</Chip> : <span className={meta}>{cat.sub}</span>)}
            {lines.length >= 2 && <Chip tone="outline" title={lines.map((l) => `${l.item || '(이름 없음)'} ${num(l.amount)}`).join('\n')}>내역 {lines.length}개</Chip>}
            <PayChips cfg={cfg} t={t} />
            {oddTo && <Chip tone="warn" title={`등록되지 않은 입금 계좌예요: ${oddTo}. 눌러서 고쳐 주세요`}>{oddTo}?</Chip>}
            {Number(t.installments) > 1 && <Chip>{t.installments}개월</Chip>}
            {(Array.isArray(t.tags) ? t.tags : []).map((g) => <Chip key={g} tone="outline">#{g}</Chip>)}
            {extras.map((k) => <Chip key={k} tone="mono">{k}: {typeof t[k] === 'object' ? JSON.stringify(t[k]) : String(t[k])}</Chip>)}
            {extra}
          </span>
        </span>
        <TxAmount cfg={cfg} t={t} />
      </button>
    </li>
  );
});

/**
 * 연간 보기에서 달이 바뀌는 자리: "〰〰 12월 〰〰" (달은 줄 가운데). year: 여러 해에 걸친 목록이면 "2025년 12월".
 * label: 달 대신 쓸 이름 (시트의 '날짜 확인 필요' 묶음)
 */
export function MonthMark({ ym, year = false, label }: { ym: string; year?: boolean; label?: string }) {
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-[13.5px]">
      <span aria-hidden className="wavy-rule min-w-6" />
      <b className="font-bold text-ink">{label ?? <>{year && `${+ym.slice(0, 4)}년 `}{+ym.slice(5, 7)}월</>}</b>
      <span aria-hidden className="wavy-rule min-w-6" />
    </div>
  );
}
