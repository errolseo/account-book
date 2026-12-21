// 계좌 카드: 현재 잔액, 예정 출금·입금, 예상 잔액 (대시보드 미리보기)
import { num, won, fmtMD } from '../../lib/util.ts';
import { ACCOUNT_KINDS } from '../../lib/model.ts';
import type { AccountState, HistoryEntry } from '../../lib/ledger.ts';
import { openAccount } from '../../actions.ts';
import { Icon } from '../../components/Icon.tsx';
import { EntityIcon } from '../../components/tx.tsx';
import { cn } from '../../components/ui/cn.ts';

export function upcomingLabel(u: HistoryEntry) {
  if (u.stmt) return u.stmt.card.name;
  if (u.tx) return u.tx.hidden ? '감춘 내역' : u.tx.store || u.tx.item || u.tx.memo || '예정 거래';
  return '예정';
}

export function AccountCard({ s }: { s: AccountState }) {
  const a = s.account;
  const ups = s.upcoming.filter((u) => Math.abs(u.delta) > 0.5);
  const ratio = s.current > 0 ? Math.max(0, Math.min(1, s.projected / s.current)) : 0;
  const short = s.projected < 0;
  const known = s.anchored || s.history.length > 0;
  return (
    <button
      type="button"
      onClick={() => openAccount(a.id)}
      className={cn('flex min-w-0 cursor-pointer flex-col gap-2 rounded-[12px] border border-line bg-surface p-3.5 text-left transition-colors hover:bg-surface-2', short && 'border-crit/50 bg-crit/5')}
    >
      <span className="flex min-w-0 items-center gap-2">
        <EntityIcon ent={a} className="size-[18px] shrink-0 text-ink-2" />
        <b className="truncate font-semibold">{a.name}</b>
        <small className="ml-auto shrink-0 text-[12px] text-ink-3">{ACCOUNT_KINDS[a.kind] || ''}</small>
      </span>
      {known ? (
        <>
          <span className="num text-[20px] font-bold tracking-[-0.02em]">{won(s.current)}</span>
          {ups.length > 0 && (
            <span className="flex flex-col gap-0.5 text-[12.5px]">
              {ups.slice(0, 3).map((u, i) => (
                <span key={i} className="grid grid-cols-[2.6rem_minmax(0,1fr)_auto] gap-2 text-ink-2">
                  <span className="num">{fmtMD(u.at)}</span>
                  <span className="truncate">{upcomingLabel(u)}</span>
                  <span className={cn('num', u.delta > 0 ? 'text-good-ink' : 'text-ink')}>{u.delta > 0 ? '+' : '−'}{num(Math.abs(u.delta))}</span>
                </span>
              ))}
              {ups.length > 3 && <span className="pl-[3.1rem] text-ink-3">외 {ups.length - 3}건</span>}
            </span>
          )}
          {ups.length > 0 ? (
            <>
              <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-surface-2">
                <i className={cn('block h-full rounded-full', short ? 'bg-crit' : 'bg-accent')} style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
              </span>
              <span className="flex items-center justify-between gap-2 text-[13px]">
                <span className={cn('flex items-center gap-1', short ? 'font-semibold text-crit-ink' : 'text-ink-2')}>{short && <Icon name="alert" className="size-4" />}{short ? '잔액 부족 예상' : '예상 잔액'}</span>
                <b className="num">{won(s.projected)}</b>
              </span>
            </>
          ) : <span className="text-[13px] text-ink-3">예정 출금 없음</span>}
          {!s.anchored && <span className="flex items-center gap-1 text-[12px] text-ink-2"><Icon name="info" className="size-3.5" />잔액 미설정 — 눌러서 현재 잔액을 입력하세요</span>}
        </>
      ) : (
        <>
          <span className="text-[17px] font-semibold text-ink-3">잔액 미설정</span>
          <span className="flex items-center gap-1 text-[12px] text-ink-2"><Icon name="info" className="size-3.5" />눌러서 현재 잔액을 입력하세요</span>
        </>
      )}
    </button>
  );
}
