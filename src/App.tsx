// 앱 틀: 위쪽 바(메뉴·기간 선택·감춘 내역·저장 상태), 좁은 화면은 아래 탭바와 새 내역 버튼(+), 화면 전환
import { Activity, Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { store } from './lib/store.ts';
import { useRoute, useStore, type Route, type RouteName } from './state/hooks.ts';
import { newTx, toggleHidden, syncNow } from './actions.ts';
import { Icon, type IconName } from './components/Icon.tsx';
import { Button, IconButton } from './components/ui/Button.tsx';
import { Notice } from './components/ui/Card.tsx';
import { OverlayHost, hasOverlay } from './components/ui/overlay.tsx';
import { Toaster } from './components/ui/Toast.tsx';
import { TipProvider } from './components/ui/Tip.tsx';
import { cn } from './components/ui/cn.ts';
import { isShortcut } from './components/ui/keys.ts';
import { PeriodPicker } from './components/PeriodPicker.tsx';
import { PageScrollbar } from './components/PageScrollbar.tsx';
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
const TITLES: Record<RouteName, string> = { dashboard: '홈', tx: '내역', assets: '자산', stats: '통계', settings: '설정' };
/** 기간(연도·월)을 고르는 화면 */
const PERIOD_VIEWS = new Set<RouteName>(['dashboard', 'tx', 'assets', 'stats']);
/** 화면마다 한 번 만든 요소를 계속 쓴다. 화면은 스토어·경로·화면 설정을 스스로 구독하므로 App이 다시 그려져도 따라 그려지지 않는다 */
const VIEWS: Record<RouteName, ReactNode> = {
  dashboard: <Dashboard />,
  tx: <Transactions />,
  assets: <Assets />,
  stats: <Stats />,
  settings: <Settings />,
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
/** 상태 글자들. 가장 긴 글자의 폭을 늘 차지해서, 글자가 바뀌어도 옆 버튼이 움직이지 않게 */
const SYNC_LABELS = [...new Set(Object.values(SYNC).map(([label]) => label))];

export function App() {
  const route = useRoute();
  const { name } = route;
  useStore();
  useGlobalEvents();
  useScrollMemory(route);
  const heading = useRef<HTMLHeadingElement>(null);
  useRouteFocus(name, heading);
  useEffect(() => { document.title = `${TITLES[name]} · 가계부`; }, [name]);
  // 한 번 연 화면은 다른 화면으로 가도 버리지 않고 숨겨 둔다(Activity). 다시 오면 새로 그리지 않고 바로 보인다.
  // 숨겨진 동안은 구독을 끊어 일하지 않고, 다시 보일 때 그사이 바뀐 데이터·기간이 있으면 그 부분만 다시 그린다.
  // 열어 보지 않은 화면은 미리 만들지 않으므로 처음 여는 속도는 그대로다.
  const [opened, setOpened] = useState<RouteName[]>(() => [name]);
  if (!opened.includes(name)) setOpened([...opened, name]);
  // 좁은 화면(아래 탭바)에서 새 내역을 여는 버튼. 설정에는 두지 않는다
  const fab = name !== 'settings';
  return (
    <TipProvider>
      <div className="min-h-dvh">
        {/* 키보드 사용자를 위한 건너뛰기 (#view 링크는 해시 경로로 읽히므로 버튼으로 포커스만 옮긴다) */}
        <button
          type="button"
          onClick={() => heading.current?.focus()}
          className="fixed top-2 left-2 z-[70] -translate-y-[200%] cursor-pointer rounded-[10px] bg-surface px-3 py-2 text-[14px] font-semibold text-accent-ink ring-1 ring-line focus:translate-y-0 focus:shadow-pop print:hidden"
        >
          본문으로 건너뛰기
        </button>
        <TopBar name={name} />
        <main
          id="view"
          tabIndex={-1}
          className={cn(
            'mx-auto max-w-[1200px] px-3.5 pt-4 outline-none sm:px-5 nav:px-7 nav:pt-6 nav:pb-12',
            // 맨 아래 줄이 탭바·+ 버튼에 가리지 않게
            fab ? 'pb-[calc(9rem+env(safe-area-inset-bottom))]' : 'pb-28',
          )}
        >
          <h1 ref={heading} tabIndex={-1} className="sr-only outline-none">{TITLES[name]}</h1>
          {opened.map((k) => (
            <Activity key={k} mode={k === name ? 'visible' : 'hidden'}>
              <ViewBoundary>{VIEWS[k]}</ViewBoundary>
            </Activity>
          ))}
        </main>
        <nav aria-label="주 메뉴" data-tabbar className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface/92 px-1 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] backdrop-blur-md nav:hidden print:hidden">
          {NAV.map(([k, label, ic]) => (
            <a key={k} href={`#/${k}`} aria-current={k === name ? 'page' : undefined} className={cn('grid justify-items-center gap-0.5 py-1 text-[11px] text-ink-2', k === name && 'font-bold text-accent-ink')}>
              <Icon name={ic} className="size-[22px]" />
              {label}
            </a>
          ))}
        </nav>
        {fab && (
          <button
            type="button"
            aria-label="새 내역"
            title="새 내역"
            onClick={() => newTx()}
            className="fixed right-4 bottom-[calc(72px+env(safe-area-inset-bottom))] z-30 grid size-14 cursor-pointer place-items-center rounded-full bg-accent text-white shadow-[0_4px_14px_rgba(0,0,0,.22)] transition-[background-color,scale] hover:bg-accent-hover active:scale-95 nav:hidden print:hidden"
          >
            <Icon name="plus" className="size-7" />
          </button>
        )}
      </div>
      <PageScrollbar />
      <OverlayHost />
      <Toaster aboveFab={fab} />
    </TipProvider>
  );
}

/** 위쪽 바: 넓은 화면은 로고·메뉴, 가운데는 비우고 오른쪽에 감춘 내역·저장 상태·기간 선택. 좁은 화면은 기간 선택이 왼쪽 */
function TopBar({ name }: { name: RouteName }) {
  const st = store.status.state;
  const [label, dot] = SYNC[st] || [st, 'bg-ink-3'];
  const unlocked = store.unlocked;
  return (
    <header data-topbar className="sticky top-0 z-30 h-[var(--topbar-h)] border-b border-line bg-plane/88 backdrop-blur-md backdrop-saturate-150 print:hidden">
      <div className="mx-auto flex h-full max-w-[1200px] items-center gap-2 px-3.5 sm:px-5 nav:gap-5 nav:px-7">
        <a href="#/dashboard" className="hidden shrink-0 items-center gap-2 text-[16px] font-bold nav:flex">
          <img src="icon.svg" alt="" width={24} height={24} />가계부
        </a>
        <nav aria-label="주 메뉴" className="hidden items-center gap-0.5 nav:flex">
          {NAV.map(([k, text, ic]) => (
            <a
              key={k}
              href={`#/${k}`}
              aria-current={k === name ? 'page' : undefined}
              className={cn(
                'flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[14.5px] font-medium text-ink-2 hover:bg-surface-2 hover:text-ink',
                k === name && 'bg-accent-wash font-semibold text-accent-ink hover:bg-accent-wash hover:text-accent-ink',
              )}
            >
              <Icon name={ic} className="size-[18px]" />{text}
            </a>
          ))}
        </nav>
        <span className="flex-1" />
        <div className="flex items-center gap-2">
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
            {/* 모든 상태 글자를 한 칸에 겹쳐 두고 지금 것만 보인다: 폭은 가장 긴 글자로 고정 */}
            <span className="grid text-center max-sm:sr-only">
              {(SYNC_LABELS.includes(label) ? SYNC_LABELS : [...SYNC_LABELS, label]).map((l) => (
                <span key={l} aria-hidden={l !== label || undefined} className={cn('col-start-1 row-start-1', l !== label && 'invisible')}>{l}</span>
              ))}
            </span>
          </button>
        </div>
        {/* 넓은 화면은 맨 오른쪽, 좁은 화면은 맨 왼쪽. 설정에는 기간이 없지만 자리는 남겨 다른 버튼이 움직이지 않게 */}
        <div
          className={cn('max-nav:order-first', !PERIOD_VIEWS.has(name) && 'invisible')}
          inert={!PERIOD_VIEWS.has(name)}
          aria-hidden={!PERIOD_VIEWS.has(name) || undefined}
        >
          <PeriodPicker />
        </div>
      </div>
    </header>
  );
}

/** 브라우저 이벤트: 단축키 N(새 내역), 숨을 때·온라인 복귀 때 동기화, 닫기 전 저장, 날짜 바뀜 */
function useGlobalEvents() {
  useEffect(() => {
    // 물리 키로 본다: 대문자·CapsLock·한글 자판(ㅜ)에서도 된다. 입력 중이거나 대화상자가 열려 있으면 무시
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e, 'KeyN') || hasOverlay()) return;
      e.preventDefault();
      newTx();
    };
    // 다시 보일 때 당겨 오기는 스토어가 한다(1분 간격으로 줄여서). 여기서는 시각만 새로 하고, 숨을 때 못 올린 변경을 올린다
    const onVis = () => {
      if (document.visibilityState === 'visible') store.refreshClock();
      else if (store.mode === 'github' && store.dirty) store.sync();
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

/**
 * 화면마다 스크롤 위치를 기억한다. 메뉴로 다른 화면에 갔다 오면 보던 자리로 돌아가고,
 * 다른 조건으로 들어오면(예: 통계에서 날짜를 눌러 그날 내역) 맨 위에서 시작한다.
 * 같은 화면 안에서 필터만 바뀌면 스크롤은 그대로 둔다.
 */
function useScrollMemory(route: Route) {
  /** 화면별 마지막 위치와 그때의 조건(쿼리) */
  const memo = useRef(new Map<RouteName, { query: string; y: number }>());
  const here = useRef<{ name: RouteName; query: string } | null>(null);
  useEffect(() => {
    history.scrollRestoration = 'manual'; // 앞으로/뒤로 갈 때 브라우저가 따로 옮기지 않게
    const onScroll = () => {
      const h = here.current;
      if (h) memo.current.set(h.name, { query: h.query, y: window.scrollY });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  // 화면이 바뀐 직후, 그리기 전에 옮겨서 맨 위가 잠깐 보이지 않게
  useLayoutEffect(() => {
    const query = route.params.toString();
    const prev = here.current;
    here.current = { name: route.name, query };
    const m = memo.current.get(route.name);
    if (prev?.name === route.name) {
      if (m) m.query = query;
      return;
    }
    window.scrollTo(0, m && m.query === query ? m.y : 0);
  }, [route]);
}

/**
 * 다른 화면으로 가면 새 화면의 제목으로 포커스를 옮긴다 (처음 열 때와 같은 화면 안의 필터 변경은 제외).
 * 누른 링크가 든 화면은 숨겨져 포커스가 사라지므로, 스크린리더가 새 화면을 알리고 다음 Tab 이 본문부터 가게.
 * 스크롤은 useScrollMemory 가 맞춘 자리 그대로 둔다.
 */
function useRouteFocus(name: RouteName, target: RefObject<HTMLElement | null>) {
  const prev = useRef(name);
  useEffect(() => {
    if (prev.current === name) return;
    prev.current = name;
    if (!hasOverlay()) target.current?.focus({ preventScroll: true }); // 열린 대화상자의 포커스는 뺏지 않는다
  }, [name, target]);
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
