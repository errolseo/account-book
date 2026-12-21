// 거래 표시 조각: 아이콘, 금액, 결제 칩, 목록 한 줄
import type { ReactNode } from 'react';
import { num, won, swon, fmtMD, fmtTime } from '../lib/util.ts';
import { txType, payList, earnList, catInfo, extraKeys, ACCOUNT_KINDS, CARD_KINDS } from '../lib/model.ts';
import { resolve, cycleOf, getAccount } from '../lib/ledger.ts';
import { fmtUnits, fmtUnitsSigned, unitOf, chainText, txTitle } from '../lib/format.ts';
import type { Config, Entity, Tx } from '../lib/types.ts';
import { Icon, ACCOUNT_ICON, CARD_ICON, type IconName } from './Icon.tsx';
import { Chip } from './ui/Chip.tsx';
import { cn, catColor } from './ui/cn.ts';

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
export function Badge({ color, children, size = 'md', className }: { color?: number | 'income' | 'neutral'; children: ReactNode; size?: 'sm' | 'md'; className?: string }) {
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

export function PayChips({ cfg, t }: { cfg: Config; t: Tx }) {
  const pays = payList(t);
  const multi = pays.length > 1;
  return (
    <>
      {pays.map((p, i) => {
        const r = resolve(cfg, p.method);
        let label: string;
        if (r.kind === 'unknown') label = `${p.method}?`;
        else if (r.kind === 'point') label = `${r.account!.name} ${fmtUnits(r.account, p.units ?? p.amount / (Number(r.account!.rate) || 1))}`;
        else {
          label = r.chain[0]?.name ?? p.method;
          if (r.kind === 'credit' && t.date) label += ` · ${fmtMD(cycleOf(r.card!, t.date).due)}`;
          if (multi) label += ` ${num(p.amount)}`;
        }
        return <Chip key={i} tone={r.kind === 'point' ? 'point' : r.kind === 'unknown' ? 'warn' : 'default'} title={chainText(cfg, p.method, t.date)}>{label}</Chip>;
      })}
      {earnList(t).map((e, i) => {
        const a = getAccount(cfg, e.point);
        return <Chip key={`e${i}`} tone="earn" title={`${a?.name || e.point} 적립`}>+{num(e.amount)}{unitOf(a)}</Chip>;
      })}
    </>
  );
}

/** 목록 한 줄 (누르면 편집) */
export function TxRow({ cfg, t, showDate = false, onOpen, extra }: { cfg: Config; t: Tx; showDate?: boolean; onOpen?: (t: Tx) => void; extra?: ReactNode }) {
  const type = txType(t);
  const [title, sub] = txTitle(cfg, t);
  const cat = type === 'expense' || type === 'income' ? catInfo(cfg, t.cat) : null;
  const extras = extraKeys(t).slice(0, 2);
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
            {showDate && t.date && <span className={meta}>{fmtMD(t.date)}</span>}
            {fmtTime(t.date) && <span className={meta}>{fmtTime(t.date)}</span>}
            {cat?.sub && <span className={meta}>{cat.sub}</span>}
            <PayChips cfg={cfg} t={t} />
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
}
