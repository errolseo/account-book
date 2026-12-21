import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { store } from './lib/store.ts';
import { applyTheme } from './state/hooks.ts';
import { toast } from './components/ui/Toast.tsx';
import { App } from './App.tsx';

applyTheme();
store.notify = (msg, kind) => toast(msg, kind);
store.init();
if (store.firstRun && !location.hash) location.hash = '#/settings';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
