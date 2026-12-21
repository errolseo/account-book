// React 에서 쓰는 상태: 데이터 스토어 구독, 화면 설정(UI), 해시 라우팅
import { useSyncExternalStore } from 'react';
import { store } from '../lib/store.ts';
import { todayStr } from '../lib/util.ts';

/** 데이터 스토어를 구독한다. 반환값 version 은 메모이제이션 키로 쓴다 */
export function useStore() {
  const version = useSyncExternalStore(store.subscribe, store.getVersion);
  return { store, version };
}

/* ---------- 화면 설정 (보던 달, 테마, 내역 보기 방식 등) ---------- */
export type Theme = 'system' | 'light' | 'dark';
export interface UIState {
  month: string;
  theme: Theme;
  txView: 'list' | 'sheet';
  txScope: 'month' | 'all';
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
  theme: 'system', txView: 'list', txScope: 'month', txType: 'all', tables: {},
  ...saved,
  // 열 때는 항상 이번 달, 검색어·더 보기는 새로
  month: todayStr().slice(0, 7), txQuery: '', txLimit: 300,
};
if ((ui.txView as string) !== 'list' && (ui.txView as string) !== 'sheet') ui.txView = 'list';
const uiListeners = new Set<() => void>();

export function getUI() { return ui; }
export function setUI(patch: Partial<UIState>) {
  ui = { ...ui, ...patch };
  const { month: _m, txQuery: _q, txLimit: _l, ...keep } = ui;
  try { localStorage.setItem(UI_KEY, JSON.stringify(keep)); } catch { /* 저장 공간 부족 */ }
  applyTheme();
  uiListeners.forEach((fn) => fn());
}
export function useUI() {
  return useSyncExternalStore((fn) => { uiListeners.add(fn); return () => { uiListeners.delete(fn); }; }, getUI);
}
export function applyTheme() {
  if (ui.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = ui.theme;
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
