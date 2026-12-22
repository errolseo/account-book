import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { store, type NotifyAction } from './lib/store.ts';
import { applyTheme, go } from './state/hooks.ts';
import { toast } from './components/ui/Toast.tsx';
import { App } from './App.tsx';

applyTheme();
// 앱 안의 '사진으로 추가'를 없애면서: 그 기능이 이 브라우저에 저장해 둔 Claude API 키를 남겨 두지 않는다
try { localStorage.removeItem('ab:claude'); } catch { /* 저장소를 쓸 수 없는 브라우저 */ }
// 스토어 알림. action 이 있으면 알림 안의 버튼(예: '보기')이 그 화면으로 이동한다
store.notify = (msg, kind, action?: NotifyAction) =>
  toast(msg, kind, action ? { action: { label: action.label, fn: () => go(action.hash) } } : {});
store.init();
if (store.firstRun && !location.hash) location.hash = '#/settings';
keepLocalData();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

/**
 * 로컬 모드에서는 이 브라우저 저장소가 유일한 사본이다. 기록이 생기면 한 번, 저장 공간이 모자랄 때
 * 브라우저가 지우지 않게 요청한다 (Chrome 은 조용히 정하고, Firefox 는 한 번 묻는다)
 */
function keepLocalData() {
  const ask = () => {
    if (store.mode !== 'local' || !store.data.txs.length) return;
    off();
    navigator.storage?.persisted?.().then((kept) => kept || navigator.storage.persist()).catch(() => {});
  };
  const off = store.subscribe(ask);
  ask();
}
