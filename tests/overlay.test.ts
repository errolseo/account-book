// 대화상자와 '뒤로' 버튼 (src/components/ui/backstack.ts): 가짜 history 로 열기·닫기·뒤로 가기 흐름을 돌린다.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createBackStack, depthOf, type HistoryLike } from '../src/components/ui/backstack.ts';

/** 브라우저 history 흉내: pushState 는 바로, go() 는 미뤄 두었다가 flush() 때 popstate 와 함께 처리 */
class FakeHistory implements HistoryLike {
  list: Array<{ url: string; state: unknown }>;
  i = 0;
  queue: number[] = [];
  onpop = () => {};
  constructor(url = '#/tx', state: unknown = null) { this.list = [{ url, state }]; }
  get state() { return this.list[this.i].state; }
  get url() { return this.list[this.i].url; }
  pushState(state: unknown) { this.list.splice(this.i + 1, Infinity, { url: this.url, state }); this.i++; }
  replaceState(state: unknown) { this.list[this.i] = { url: this.url, state }; }
  go(delta: number) { this.queue.push(delta); }
  /** 미뤄 둔 history.go 처리 */
  flush() { while (this.queue.length) this.move(this.queue.shift()!); }
  /** 사용자의 뒤로(-1)·앞으로(+1) */
  move(delta: number) {
    const j = Math.max(0, Math.min(this.list.length - 1, this.i + delta));
    if (j === this.i) return;
    this.i = j;
    this.onpop();
  }
  /** location.hash = url: 새 항목이 생기고 popstate 가 바로 온다 */
  navigate(url: string) {
    this.list.splice(this.i + 1, Infinity, { url, state: null });
    this.i++;
    this.onpop();
  }
}

/** 열린 창 목록(맨 뒤가 맨 위). dirty 창을 뒤로 가기로 닫으려 하면 확인창이 하나 더 뜬다 (Modal 과 같은 동작) */
function setup(h = new FakeHistory()) {
  const open: string[] = [];
  const backs: number[] = [];
  let clock = 0;
  const stack = createBackStack(h, {
    open: () => open.length,
    back: (n) => {
      backs.push(n);
      for (const top of open.slice(-n).reverse()) {
        if (top.startsWith('dirty')) open.push('confirm');
        else open.splice(open.lastIndexOf(top), 1);
      }
    },
    now: () => clock,
  });
  h.onpop = () => stack.onPop();
  /** 창 목록이 바뀐 뒤 (실제로는 마이크로태스크에서) */
  const settle = () => { stack.sync(); h.flush(); };
  return { h, open, backs, stack, settle, tick: (ms: number) => { clock += ms; } };
}

test('overlay: 열면 같은 주소로 항목 하나, 그냥 닫으면 거둬들이고 화면은 그대로', () => {
  const { h, open, backs, settle } = setup();
  open.push('editor');
  settle();
  assert.equal(h.list.length, 2);
  assert.equal(depthOf(h.state), 1);
  assert.equal(h.url, '#/tx', '주소는 그대로 (hashchange 없음)');
  open.pop();
  settle();
  assert.equal(h.i, 0);
  assert.equal(depthOf(h.state), 0);
  assert.equal(h.url, '#/tx');
  assert.deepEqual(backs, [], '스스로 닫힌 창은 뒤로 가기로 치지 않는다');
});

test('overlay: 뒤로 가기는 화면 대신 맨 위 창을 닫는다 (창마다 한 번)', () => {
  const { h, open, backs, settle } = setup();
  open.push('detail');
  settle();
  open.push('balance');
  settle();
  assert.equal(depthOf(h.state), 2);
  h.move(-1);
  assert.deepEqual(open, ['detail']);
  assert.deepEqual(backs, [1]);
  settle();
  assert.equal(depthOf(h.state), 1);
  h.move(-1);
  assert.deepEqual(open, []);
  settle();
  assert.equal(h.i, 0);
  assert.equal(h.url, '#/tx', '경로는 바뀌지 않았다');
  assert.equal(h.queue.length, 0);
});

test('overlay: 작성 중인 창은 뒤로 가기에 먼저 묻고, 계속 쓰면 다시 뒤로 가기를 받을 수 있다', () => {
  const { h, open, settle } = setup();
  open.push('dirty-editor');
  settle();
  h.move(-1);
  assert.deepEqual(open, ['dirty-editor', 'confirm'], '창은 그대로, 확인창이 뜬다');
  settle();
  assert.equal(depthOf(h.state), 2, '편집 창과 확인창 몫으로 다시 쌓는다');
  // '계속 작성'
  open.pop();
  settle();
  assert.equal(depthOf(h.state), 1);
  assert.deepEqual(open, ['dirty-editor']);
  // 다시 뒤로 → 확인창 → '버리기'
  h.move(-1);
  settle();
  assert.deepEqual(open, ['dirty-editor', 'confirm']);
  open.pop();
  settle();
  open.pop();
  settle();
  assert.equal(h.i, 0);
  assert.equal(depthOf(h.state), 0);
  assert.equal(h.url, '#/tx');
});

test('overlay: 확인창이 떠 있을 때 뒤로 가기는 확인창만 닫는다 (= 계속 작성)', () => {
  const { h, open, settle } = setup();
  open.push('dirty-editor');
  settle();
  h.move(-1);
  settle();
  h.move(-1);
  assert.deepEqual(open, ['dirty-editor']);
  settle();
  assert.equal(depthOf(h.state), 1);
});

test('overlay: 닫고 바로 다른 창을 열면 (복제·잔액 설정) 항목을 그대로 물려받는다', () => {
  const { h, open, settle } = setup();
  open.push('editor');
  settle();
  open.pop();
  open.push('editor-copy');
  settle();
  assert.equal(h.list.length, 2);
  assert.equal(depthOf(h.state), 1);
  assert.equal(h.queue.length, 0);
});

test('overlay: 창을 닫으며 다른 화면으로 가면 이동을 되돌리지 않는다', () => {
  const { h, open, settle } = setup(new FakeHistory('#/assets'));
  open.push('detail');
  settle();
  // '관련 내역': close(); go('#/tx?acc=a')
  open.pop();
  h.navigate('#/tx?acc=a');
  settle();
  assert.equal(h.url, '#/tx?acc=a', '이동한 화면 그대로');
  // 뒤로 한 번이면 원래 화면으로 (거둬들이지 못한 창 항목은 건너뛴다)
  h.move(-1);
  settle();
  assert.equal(h.url, '#/assets');
  assert.equal(h.i, 0);
  assert.equal(depthOf(h.state), 0);
});

test('overlay: 거둬들이는 중(history.go 대기)에는 새로 쌓지 않고, popstate 뒤에 맞춘다', () => {
  const { h, open, stack } = setup();
  open.push('a');
  stack.sync();
  open.pop();
  stack.sync();
  assert.deepEqual(h.queue, [-1]);
  open.push('b');
  stack.sync();
  assert.equal(h.list.length, 2, 'go(-1) 이 끝나기 전에는 pushState 하지 않는다');
  h.flush();
  assert.equal(h.i, 1);
  assert.equal(depthOf(h.state), 1);
  assert.equal(h.list.length, 2);
});

test('overlay: go() 의 popstate 가 오지 않아도 1초 뒤에는 다시 맞춘다', () => {
  const { h, open, stack, tick } = setup();
  open.push('a');
  stack.sync();
  open.pop();
  stack.sync();
  h.queue = []; // 브라우저가 처리하지 않음
  open.push('b');
  stack.sync();
  assert.equal(h.i, 1, '아직 기다린다');
  tick(1001);
  stack.sync();
  assert.equal(depthOf(h.state), 1);
});

test('overlay: 새로 고침 전의 창 항목에서 시작하면 표시만 지운다', () => {
  const h = new FakeHistory('#/tx', { overlay: 2 });
  const { open, stack, settle } = setup(h);
  stack.init();
  assert.equal(depthOf(h.state), 0);
  assert.equal(h.list.length, 1);
  open.push('editor');
  settle();
  assert.equal(h.list.length, 2, '그다음 창은 새 항목을 쌓는다');
  h.move(-1);
  assert.deepEqual(open, []);
});

test('overlay: 앞으로 가기로 닫힌 창의 항목에 닿으면 되돌아온다', () => {
  const { h, open, settle } = setup();
  open.push('a');
  settle();
  h.move(-1);
  settle();
  assert.deepEqual(open, []);
  h.move(1);
  settle();
  assert.equal(h.i, 0);
  assert.deepEqual(open, []);
});

test('overlay: depthOf 는 다른 상태 값을 무시한다', () => {
  assert.equal(depthOf(null), 0);
  assert.equal(depthOf({}), 0);
  assert.equal(depthOf({ overlay: '2' }), 0);
  assert.equal(depthOf({ overlay: -1 }), 0);
  assert.equal(depthOf({ overlay: 3 }), 3);
});
