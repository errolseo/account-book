// 대화상자와 '뒤로' 버튼. 열린 대화상자마다 history 항목을 하나씩 쌓는다 (주소는 그대로라 해시 경로는 바뀌지 않는다).
// - 뒤로 가기로 항목이 빠지면 맨 위 창부터 닫는다(back). 작성 중인 창은 Modal 이 닫기 전에 묻는다.
// - 창이 다른 방법(ESC·닫기·저장 등)으로 닫히면 쌓아 둔 항목을 history.go(-n) 으로 거둬들인다. 같은 주소끼리라 화면은 그대로다.
// - history.go 는 비동기라, 거둬들이는 중에는 새로 쌓지 않고 그 popstate 를 받은 뒤 다시 맞춘다.
// - 창을 닫으며 다른 화면으로 이동하면(새 항목) 이동을 되돌리지 않도록 거둬들이지 않는다.
//   나중에 뒤로 가기로 그 항목에 닿으면 열린 창이 없으니 한 번 더 뒤로 가서 건너뛴다.

export interface HistoryLike {
  readonly state: unknown;
  pushState(data: unknown, unused: string): void;
  replaceState(data: unknown, unused: string): void;
  go(delta: number): void;
}

const KEY = 'overlay';
/** 거둬들인 popstate 가 이보다 늦으면 오지 않는 것으로 보고 다시 맞춘다 */
const WAIT_MS = 1000;

/** history 항목에 적어 둔 대화상자 깊이 (1 = 첫 창). 대화상자 항목이 아니면 0 */
export function depthOf(state: unknown): number {
  const v = state && typeof state === 'object' ? (state as Record<string, unknown>)[KEY] : undefined;
  return typeof v === 'number' && v > 0 ? v : 0;
}

export function createBackStack(h: HistoryLike, { open, back, now = Date.now }: {
  /** 지금 열려 있는 창 수 (닫히는 중인 창 제외) */
  open: () => number;
  /** 뒤로 가기로 맨 위 창 n 개를 닫는다 */
  back: (n: number) => void;
  now?: () => number;
}) {
  /** 우리가 부른 history.go 의 popstate 를 기다리는 중이면 그 시각 */
  let pending: number | null = null;

  /** 열린 창 수와 history 항목 수를 맞춘다 (창이 열리거나 닫힐 때마다) */
  function sync() {
    if (pending != null && now() - pending < WAIT_MS) return;
    pending = null;
    let depth = depthOf(h.state);
    const want = open();
    if (want < depth) {
      pending = now();
      h.go(want - depth);
      return;
    }
    while (depth < want) h.pushState({ [KEY]: ++depth }, '');
  }

  return {
    sync,
    /** 앱을 열 때: 새로 고침 전 창의 항목이면 표시만 지운다 (그 창은 이미 없다) */
    init() {
      if (depthOf(h.state)) h.replaceState(null, '');
    },
    /** popstate: 우리가 거둬들인 것이 아니면 사용자의 뒤로/앞으로 */
    onPop() {
      const ours = pending != null;
      pending = null;
      if (!ours) {
        const n = open() - depthOf(h.state);
        if (n > 0) back(n);
      }
      sync();
    },
  };
}
