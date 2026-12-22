// React 에서 쓰는 상태: 데이터 스토어 구독, 화면 설정(UI), 해시 라우팅
import { useSyncExternalStore } from 'react';
import { store } from '../lib/store.ts';
import { todayStr } from '../lib/util.ts';
import { periodOf, type Period } from '../lib/period.ts';

/** 데이터 스토어를 구독한다. 반환값 version 은 메모이제이션 키로 쓴다 */
export function useStore() {
  const version = useSyncExternalStore(store.subscribe, store.getVersion);
  return { store, version };
}
/** 데이터가 바뀔 때만 다시 그린다 (동기화 상태만 바뀔 때는 그대로). version 은 메모이제이션 키 */
export function useData() {
  const version = useSyncExternalStore(store.subscribe, store.getDataVersion);
  return { store, version };
}

/* ---------- 화면 설정 (보던 달, 테마, 내역 보기 방식 등) ---------- */
export type Theme = 'system' | 'light' | 'dark';
export interface UIState {
  /** 보는 기간: 'YYYY-MM' 한 달, 'YYYY' 그 해 전체 (lib/period.ts) */
  period: string;
  theme: Theme;
  txView: 'list' | 'sheet';
  txType: string;
  txQuery: string;
  txLimit: number;
  /** 차트 카드별 '표로 보기' */
  tables: Record<string, boolean>;
}
const UI_KEY = 'ab:ui';
const readUI = (): Partial<UIState> => { try { return JSON.parse(localStorage.getItem(UI_KEY) || '{}') || {}; } catch { return {}; } };
const saved = readUI();
let ui: UIState = {
  theme: 'system', txView: 'list', tables: {},
  ...saved,
  // 열 때는 항상 이번 달, 검색어·더 보기·유형 필터는 새로 (지난번 필터가 남아 내역이 빠져 보이지 않게)
  period: todayStr().slice(0, 7), txQuery: '', txLimit: 300, txType: 'all',
};
if ((ui.txView as string) !== 'list' && (ui.txView as string) !== 'sheet') ui.txView = 'list';
for (const k of ['month', 'txScope']) delete (ui as unknown as Record<string, unknown>)[k]; // 예전 설정
const uiListeners = new Set<() => void>();

export function getUI() { return ui; }
export function setUI(patch: Partial<UIState>) {
  ui = { ...ui, ...patch };
  const { period: _p, txQuery: _q, txLimit: _l, txType: _t, ...keep } = ui; // 지금 보는 동안만 쓰는 값은 저장하지 않는다
  try { localStorage.setItem(UI_KEY, JSON.stringify(keep)); } catch { /* 저장 공간 부족 */ }
  applyTheme();
  uiListeners.forEach((fn) => fn());
}
export function useUI() {
  return useSyncExternalStore((fn) => { uiListeners.add(fn); return () => { uiListeners.delete(fn); }; }, getUI);
}
/** 지금 보는 기간 (연도·월 선택) */
export function usePeriod(): Period {
  return periodOf(useUI().period);
}
export function applyTheme() {
  if (ui.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = ui.theme;
  // 브라우저 테두리(주소창 등) 색: index.html 의 theme-color 두 개(라이트·다크 미디어)를 화면 설정에 맞춘다. 시스템이면 원래 값
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
  for (const m of metas) m.dataset.os ??= m.content;
  const forced = ui.theme === 'light' || ui.theme === 'dark' ? metas.find((m) => m.media.includes(ui.theme))?.dataset.os : undefined;
  for (const m of metas) m.content = forced ?? m.dataset.os ?? m.content;
}

/* ---------- 해시 라우팅 (#/tx?day=2026-12-17) ---------- */
export const ROUTES = ['dashboard', 'tx', 'assets', 'stats', 'settings'] as const;
export type RouteName = (typeof ROUTES)[number];
export interface Route { name: RouteName; params: URLSearchParams }

const ALIASES: Record<string, RouteName> = { points: 'assets' }; // 예전 포인트 화면 → 자산
let routeCache: { hash: string; route: Route } | null = null;
function readRoute(): Route {
  const hash = location.hash;
  if (routeCache?.hash === hash) return routeCache.route;
  const [raw, qs] = hash.replace(/^#\/?/, '').split('?');
  const name = (ROUTES as readonly string[]).includes(raw) ? (raw as RouteName) : ALIASES[raw] || 'dashboard';
  const route = { name, params: new URLSearchParams(qs || '') };
  routeCache = { hash, route };
  return route;
}
/** 지금 경로 (이벤트 처리 중에 읽을 때) */
export const getRoute = readRoute;
export function useRoute() {
  return useSyncExternalStore((fn) => { window.addEventListener('hashchange', fn); return () => window.removeEventListener('hashchange', fn); }, readRoute);
}
export function go(hash: string) {
  if (location.hash !== hash) location.hash = hash;
}
/** 지금 화면의 쿼리 값 하나를 바꾼다 (값이 비면 지움) */
export function setParam(key: string, value: string | null) {
  const { name, params } = readRoute();
  const p = new URLSearchParams(params);
  if (value) p.set(key, value); else p.delete(key);
  const qs = p.toString();
  go(`#/${name}${qs ? '?' + qs : ''}`);
}
