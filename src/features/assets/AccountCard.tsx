// 계좌 카드: 현재 잔액, 한 달 안의 예정 출금·입금, 그 뒤 예상 잔액 (대시보드 미리보기)
// 잔액 설정이 없는 계좌는 잔액을 모르므로 '잔액 미설정'과 기록된 변동만 보인다 (빨간 표시 없음)
import { num, won, swon, fmtMD } from '../../lib/util.ts';
import { ACCOUNT_KINDS } from '../../lib/model.ts';
import type { AccountState, HistoryEntry } from '../../lib/ledger.ts';
import { store } from '../../lib/store.ts';
import { openAccount } from '../../actions.ts';
import { Icon } from '../../components/Icon.tsx';
import { EntityIcon } from '../../components/tx.tsx';
import { cn } from '../../components/ui/cn.ts';
import { afterLabel, isShort, shortLabel, soonOf } from './view.ts';

/** 잔액: 0 아래면 '−399,900원' (앱의 부호 표기) */
export const signedWon = (v: number) => (v < -0.5 ? swon(v) : won(v));

export function upcomingLabel(u: HistoryEntry) {
  if (u.stmt) return u.stmt.card.name;
  if (u.tx) return u.tx.hidden ? '감춘 내역' : u.tx.store || u.tx.item || u.tx.memo || (typeof u.tx.cat === 'string' && u.tx.cat.split('/').pop()) || '예정 거래';
  return '예정';
}

/** horizon: 예상 잔액에 넣을 예정의 마지막 날 (기본 store.ledger.horizon, 오늘부터 한 달) */
export function AccountCard({ s, horizon = store.ledger.horizon }: { s: AccountState; horizon?: string }) {
  const a = s.account;
  const ups = soonOf(s, horizon), last = ups.at(-1);
  const short = isShort(s), dip = shortLabel(s); // 그 사이 가장 낮을 때 (결제일에 모자라면 뒤에 입금이 있어도 부족)
  // 마지막 예정 뒤가 가장 낮으면 한 줄('잔액 부족 예상 −399,900원')로, 중간에 모자랐다가 채워지면 그때를 따로 한 줄 더
  const dipAtEnd = !!(dip && last && s.lowAt != null && Math.abs(s.soon - s.low) < 0.5);
  const ratio = s.current > 0 ? Math.max(0, Math.min(1, s.soon / s.current)) : 0;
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
      {s.anchored ? (
        <>
          <span className="num text-[20px] font-bold tracking-[-0.02em]">{won(s.current)}</span>
          {last && (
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
          {last && (
            <>
              <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-surface-2">
                <i className={cn('block h-full rounded-full', short ? 'bg-crit' : 'bg-accent')} style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
              </span>
              <span className="flex items-center justify-between gap-2 text-[13px]">
                <span className={cn('flex items-center gap-1', dipAtEnd ? 'font-semibold text-crit-ink' : 'text-ink-2')}>{dipAtEnd && <Icon name="alert" className="size-4" />}{dipAtEnd ? '잔액 부족 예상' : afterLabel(last)}</span>
                <b className="num">{signedWon(s.soon)}</b>
              </span>
            </>
          )}
          {dip && !dipAtEnd ? (
            <span className="flex items-start gap-1 text-[13px] font-semibold text-crit-ink">
              <Icon name="alert" className="mt-px size-4 shrink-0" />
              <span className="min-w-0">{s.lowAt ? '잔액 부족 예상' : '잔액 부족'} · <span className="num whitespace-nowrap">{dip}</span></span>
            </span>
          ) : !last && !dip && <span className="text-[13px] text-ink-3">한 달 안 예정 없음</span>}
        </>
      ) : (
        <>
          <span className="text-[17px] font-semibold text-ink-3">잔액 미설정</span>
          {s.history.length > 0 && <span className="num text-[12.5px] text-ink-2">기록된 변동 {swon(s.recorded)}</span>}
          <span className="flex items-center gap-1 text-[12px] text-ink-2"><Icon name="info" className="size-3.5" />눌러서 현재 잔액을 입력하세요</span>
        </>
      )}
    </button>
  );
}
