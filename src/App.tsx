// 앱 틀: 사이드 메뉴(넓은 화면)·아래 탭바(좁은 화면), 위쪽 바(월 이동·감춘 내역·동기화·새 기록), 화면 전환
import { Component, useEffect, type ReactNode } from 'react';
import { store } from './lib/store.ts';
import { fmtMonth, monthAdd, todayStr } from './lib/util.ts';
import { useRoute, useStore, useUI, setUI, type RouteName } from './state/hooks.ts';
import { newTx, toggleHidden, syncNow } from './actions.ts';
import { Icon, type IconName } from './components/Icon.tsx';
import { Button, IconButton } from './components/ui/Button.tsx';
import { Notice } from './components/ui/Card.tsx';
import { OverlayHost } from './components/ui/overlay.tsx';
import { Toaster } from './components/ui/Toast.tsx';
import { TipProvider } from './components/ui/Tip.tsx';
import { cn } from './components/ui/cn.ts';
import { Dashboard } from './features/dashboard/Dashboard.tsx';
import { Transactions } from './features/tx/Transactions.tsx';
import { Assets } from './features/assets/Assets.tsx';
import { Stats } from './features/stats/Stats.tsx';
import { Settings } from './features/settings/Settings.tsx';

const NAV: Array<[RouteName, string, IconName]> = [
  ['dashboard', '홈', 'home'],
  ['tx', '내역', 'list'],
  ['assets', '자산', 'wallet'],
  ['stats', '통계', 'chart'],
  ['settings', '설정', 'settings'],
];
const TITLES: Record<RouteName, string> = { dashboard: '대시보드', tx: '내역', assets: '자산', stats: '통계', settings: '설정' };
const MONTH_VIEWS = new Set<RouteName>(['dashboard', 'tx', 'assets']);
const VIEWS: Record<RouteName, () => ReactNode> = {
  dashboard: () => <Dashboard />,
  tx: () => <Transactions />,
  assets: () => <Assets />,
  stats: () => <Stats />,
  settings: () => <Settings />,
};

const SYNC: Record<string, [string, string]> = {
  local: ['이 브라우저', 'bg-ink-3'],
  synced: ['동기화됨', 'bg-good'],
  dirty: ['저장 대기', 'bg-warn'],
  syncing: ['저장 중…', 'bg-accent animate-pulse'],
  error: ['동기화 오류', 'bg-crit'],
  offline: ['오프라인', 'bg-crit'],
  demo: ['데모', 'bg-[var(--c7)]'],
};

export function App() {
  const { name } = useRoute();
  useStore();
  useGlobalEvents();
  useEffect(() => { document.title = `${TITLES[name]} · 가계부`; window.scrollTo(0, 0); }, [name]);
  return (
    <TipProvider>
      <div className="min-h-dvh nav:grid nav:grid-cols-[216px_minmax(0,1fr)] nav:bg-[linear-gradient(90deg,var(--surface)_0_215px,var(--line)_215px_216px,transparent_216px)]">
        <aside className="sticky top-0 hidden h-dvh flex-col gap-4 border-r border-line bg-surface px-3 py-[18px] nav:flex print:hidden">
          <a href="#/dashboard" className="flex items-center gap-2.5 px-2.5 py-1 text-[17px] font-bold"><img src="icon.svg" alt="" width={28} height={28} />가계부</a>
          <nav aria-label="주 메뉴" className="flex flex-col gap-0.5">
            {NAV.map(([k, label, ic]) => (
              <a
                key={k}
                href={`#/${k}`}
                aria-current={k === name ? 'page' : undefined}
                className={cn('flex items-center gap-3 rounded-[10px] px-3 py-2.5 font-medium text-ink-2 hover:bg-surface-2 hover:text-ink', k === name && 'bg-accent-wash font-semibold text-accent-ink hover:bg-accent-wash hover:text-accent-ink')}
              >
                <Icon name={ic} />{label}
              </a>
            ))}
          </nav>
        </aside>
        <div className="min-w-0">
          <TopBar name={name} />
          <main id="view" tabIndex={-1} className="mx-auto max-w-[1200px] px-3.5 pt-4 pb-28 outline-none sm:px-5 nav:px-7 nav:pt-6 nav:pb-12">
            <ViewBoundary key={name}>{VIEWS[name]()}</ViewBoundary>
          </main>
        </div>
        <nav aria-label="주 메뉴" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface/92 px-1 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] backdrop-blur-md nav:hidden print:hidden">
          {NAV.map(([k, label, ic]) => (
            <a key={k} href={`#/${k}`} aria-current={k === name ? 'page' : undefined} className={cn('grid justify-items-center gap-0.5 py-1 text-[11px] text-ink-2', k === name && 'font-bold text-accent-ink')}>
              <Icon name={ic} className="size-[22px]" />{label}
            </a>
          ))}
        </nav>
      </div>
      <OverlayHost />
      <Toaster />
    </TipProvider>
  );
}

function TopBar({ name }: { name: RouteName }) {
  const ui = useUI();
  const st = store.status.state;
  const [label, dot] = SYNC[st] || [st, 'bg-ink-3'];
  const showMonth = MONTH_VIEWS.has(name);
  const unlocked = store.unlocked;
  return (
    <header
      className={cn(
        'sticky top-0 z-30 grid h-[var(--topbar-h)] items-center gap-3 border-b border-line bg-plane/88 px-3.5 backdrop-blur-md backdrop-saturate-150 sm:px-5 nav:px-7 print:hidden',
        showMonth ? 'grid-cols-[auto_1fr_auto] nav:grid-cols-[1fr_auto_1fr]' : 'grid-cols-[1fr_auto]',
      )}
    >
      <h1 className={cn('truncate text-[19px] font-bold', showMonth && 'max-nav:hidden')}>{TITLES[name]}</h1>
      {showMonth && (
        <div role="group" aria-label="월 선택" className="flex items-center gap-1 justify-self-start rounded-full border border-line bg-surface p-[3px] nav:justify-self-center">
          <IconButton icon="left" label="이전 달" size="sm" className="rounded-full" onClick={() => setUI({ month: monthAdd(ui.month, -1) })} />
          <button type="button" title="이번 달로" onClick={() => setUI({ month: todayStr().slice(0, 7) })} className="min-w-[92px] cursor-pointer rounded-[8px] px-1 py-1 text-[14px] font-semibold sm:min-w-[110px] sm:px-2.5 sm:text-[15px]">
            {fmtMonth(ui.month)}
          </button>
          <IconButton icon="right" label="다음 달" size="sm" className="rounded-full" onClick={() => setUI({ month: monthAdd(ui.month, 1) })} />
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        <IconButton
          icon={unlocked ? 'eye' : 'eyeOff'}
          label={unlocked ? '감춘 내역 잠그기' : '감춘 내역 확인하기'}
          active={unlocked}
          aria-pressed={unlocked}
          onClick={toggleHidden}
        />
        <button
          type="button"
          onClick={syncNow}
          title={store.status.message || label}
          className={cn(
            'inline-flex h-[34px] cursor-pointer items-center justify-center gap-2 rounded-full border border-line bg-surface text-[13px] font-semibold text-ink-2 hover:bg-surface-2',
            'w-[34px] sm:w-auto sm:px-3', st === 'error' && 'text-crit-ink',
          )}
        >
          <span className={cn('size-2 shrink-0 rounded-full', dot)} />
          <span className="max-sm:sr-only">{label}</span>
        </button>
        <Button variant="primary" icon="plus" onClick={() => newTx()} className="max-sm:w-[38px] max-sm:px-0" aria-label="새 기록">
          <span className="max-sm:hidden">기록</span>
        </Button>
      </div>
    </header>
  );
}

/** 브라우저 이벤트: 단축키 n, 탭 전환·온라인 복귀 때 동기화, 닫기 전 저장, 날짜 바뀜 */
function useGlobalEvents() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('input,textarea,select,[role=dialog],[role=listbox],[contenteditable=true]')) return;
      if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
        e.preventDefault();
        newTx();
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        store.refreshClock();
        if (store.mode === 'github') store.sync();
      } else if (store.mode === 'github' && store.dirty) store.sync();
    };
    const onOnline = () => { if (store.mode === 'github') store.sync(); };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (store.mode === 'github' && store.dirty) {
        store.sync();
        e.preventDefault();
        e.returnValue = '';
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    window.addEventListener('beforeunload', onUnload);
    const timer = setInterval(() => store.refreshClock(), 5 * 60 * 1000);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeunload', onUnload);
      clearInterval(timer);
    };
  }, []);
}

/** 화면 하나가 오류로 그려지지 않아도 메뉴·위쪽 바는 살아 있게 */
class ViewBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error(error); }
  render() {
    if (this.state.error) {
      return (
        <Notice>
          <b>화면을 그리는 중 오류가 났습니다</b>
          <p className="text-[13px] text-ink-2">{this.state.error.message}</p>
          <Button size="sm" className="mt-2" onClick={() => this.setState({ error: null })}>다시 시도</Button>
        </Notice>
      );
    }
    return this.props.children;
  }
}
