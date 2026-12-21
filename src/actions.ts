// 어느 화면에서나 쓰는 동작: 새 기록, 거래 편집, 감춘 내역 잠금 해제, 계좌 열기, 동기화
import { store } from './lib/store.ts';
import type { Tx } from './lib/types.ts';
import { toast } from './components/ui/Toast.tsx';
import { askPassword } from './components/ui/Modal.tsx';
import { go } from './state/hooks.ts';
import { openEditor, type EditorOptions } from './features/editor/Editor.tsx';
import { openAccountDetail, setBalance } from './features/assets/dialogs.tsx';

export const newTx = (opts: EditorOptions = {}) => openEditor(null, opts);
export const editTx = (t: Tx, opts: EditorOptions = {}) => openEditor(t, opts);

export function editTxById(id: string) {
  const t = store.getTx(id);
  if (t) openEditor(t);
  else toast('감춘 내역은 잠금을 해제해야 볼 수 있어요', 'warn');
}

/** 감춘 내역을 연다. 이미 열려 있으면 바로 true */
export async function unlock(message = '') {
  if (store.unlocked) return true;
  if (!store.vault) {
    toast('먼저 설정에서 감춘 내역 암호를 정하세요', 'warn');
    go('#/settings');
    return false;
  }
  const pw = await askPassword({
    title: '감춘 내역 확인',
    message: message || '암호를 입력하면 감춘 내역이 보입니다. (이 탭을 닫거나 잠그면 다시 숨겨져요)',
    submit: '확인',
    onSubmit: (p) => store.unlock(p),
  });
  if (pw) toast('감춘 내역을 표시합니다');
  return !!pw;
}

export function toggleHidden() {
  if (store.unlocked) {
    store.lock();
    toast('감춘 내역을 숨겼습니다');
  } else unlock();
}

export function syncNow() {
  if (store.mode === 'github') store.sync();
  else go('#/settings');
}

/** 계좌를 연다: 잔액을 한 번도 안 적었으면 잔액 입력, 아니면 상세 */
export function openAccount(id: string) {
  const s = store.ledger.accounts.get(id);
  if (s && !s.anchored && !s.history.length) setBalance(id);
  else openAccountDetail(id);
}

/** 감춘 내역 암호 정하기 */
export async function setupVault(message = '') {
  const pw = await askPassword({
    title: '감춘 내역 암호 설정',
    message: `${message ? message + '\n\n' : ''}이 암호로 감춘 내역을 암호화합니다. 어디에도 저장되지 않으니 꼭 기억해 두세요.`,
    confirm: true,
    submit: '설정',
    onSubmit: (p) => store.setupVault(p),
  });
  if (pw) toast('감춘 내역 암호를 설정했습니다');
  return !!pw;
}
