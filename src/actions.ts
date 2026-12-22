// 어느 화면에서나 쓰는 동작: 새 기록, 거래 편집, 감춘 내역 잠금 해제, 계좌 열기, 동기화, 데모
import { store } from './lib/store.ts';
import { makeDemo, DEMO_PASSWORD } from './lib/demo.ts';
import { todayStr } from './lib/util.ts';
import type { Tx } from './lib/types.ts';
import { toast } from './components/ui/Toast.tsx';
import { askPassword } from './components/ui/Modal.tsx';
import { go, setUI } from './state/hooks.ts';
import { openEditor, type EditorOptions } from './features/editor/Editor.tsx';
import { openAccountDetail, setBalance } from './features/assets/dialogs.tsx';

export const newTx = (opts: EditorOptions = {}) => openEditor(null, opts);
export const editTx = (t: Tx, opts: EditorOptions = {}) => openEditor(t, opts);

export function editTxById(id: string) {
  const t = store.getTx(id);
  if (t) openEditor(t);
  else toast('감춘 내역은 잠금을 해제해야 볼 수 있어요', 'warn');
}

/**
 * 감춘 내역을 연다. 이미 열려 있으면 바로 true.
 * 다른 기기에서 암호를 바꿔 이 기기의 변경을 못 올리고 있으면(store.hold) 새 암호를 묻는다
 * (예전 암호가 먼저 필요하면 store.unlock 이 창 안에 그렇게 알려 준다)
 */
export async function unlock(message = '') {
  if (store.unlocked) return true;
  if (!store.vault) {
    toast('먼저 설정에서 감춘 내역 암호를 정하세요', 'warn');
    go('#/settings');
    return false;
  }
  const hold = !!store.hold;
  const pw = await askPassword({
    title: hold ? '새 암호로 감춘 내역 열기' : '감춘 내역 확인',
    message: hold
      ? [message, '다른 기기에서 감춘 내역 암호를 바꿨어요. 바뀐 새 암호를 입력하세요.\n이 기기에서 바꾼 감춘 내역을 새 암호로 다시 암호화해 저장합니다.'].filter(Boolean).join('\n\n')
      : message || '암호를 입력하면 감춘 내역이 보입니다. (이 탭을 닫거나 잠그면 다시 숨겨져요)',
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

/**
 * 위쪽 저장 상태 버튼. 다시 해도 소용없는 경우는 고칠 곳으로 보낸다:
 * 토큰 문제는 설정(토큰 바꾸기), 다른 기기의 암호 변경으로 멈췄으면 새 암호 입력
 */
export function syncNow() {
  if (store.mode !== 'github' || store.needsToken) go('#/settings');
  else if (store.hold) unlock();
  else store.sync();
}

/** 데모 데이터로 둘러보기 (저장하지 않음, 끝내면 새로 고침). 진행 중이던 동기화는 스토어가 멈춘다 */
let demoStarting = false;
export async function startDemo() {
  if (demoStarting || store.mode === 'demo') return;
  demoStarting = true;
  try {
    store.enterDemo(await makeDemo());
  } finally {
    demoStarting = false;
  }
  setUI({ period: todayStr().slice(0, 7) });
  go('#/dashboard');
  toast(`데모 모드입니다 · 감춘 내역 암호: ${DEMO_PASSWORD}`);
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
