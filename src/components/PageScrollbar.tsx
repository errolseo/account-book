import { memo, useLayoutEffect, useRef, useSyncExternalStore, type PointerEvent } from 'react';

/** 마우스를 쓰는 화면. 이때만 기본 페이지 스크롤바를 숨기고 이 막대를 띄운다 (index.css와 같은 조건) */
const FINE = '(hover: hover) and (pointer: fine)';
const PAD = 3; // 트랙 위아래 여백
const MIN_THUMB = 36; // 손잡이 최소 길이

function useMedia(query: string) {
  return useSyncExternalStore(
    (cb) => {
      const m = matchMedia(query);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}

/**
 * 페이지 스크롤바. 기본 스크롤바는 자리를 차지해서 스크롤이 생기는 순간 화면을 옆으로 밀어내므로 숨기고(index.css),
 * 내용 위에 겹쳐 뜨는 막대를 대신 그린다. 스크롤할 내용이 없으면 손잡이도 바탕도 보이지 않는다.
 * 위쪽 바 아래부터 (좁은 화면이면 아래 탭 위까지) 걸쳐 있고, 손잡이를 끌거나 빈 곳을 눌러 한 화면씩 넘길 수 있다.
 * 터치 화면은 기본 스크롤바가 원래 겹쳐 뜨므로 그리지 않는다.
 */
export function PageScrollbar() {
  return useMedia(FINE) ? <Bar /> : null;
}

const Bar = memo(function Bar() {
  const root = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  /** 마지막으로 그린 크기: 트랙 길이(여백 제외), 손잡이 길이, 스크롤 가능한 거리, 보이는 높이 */
  const geo = useRef({ track: 0, size: 0, max: 0, view: 0 });
  const drag = useRef<{ y: number; from: number } | null>(null);

  useLayoutEffect(() => {
    const el = root.current!;
    const th = thumb.current!;
    const se = document.scrollingElement || document.documentElement;
    let frame = 0;
    const update = () => {
      frame = 0;
      const vh = window.innerHeight;
      const max = se.scrollHeight - vh;
      const top = document.querySelector('[data-topbar]')?.getBoundingClientRect().bottom ?? 0;
      const tab = document.querySelector('[data-tabbar]');
      const bottom = tab && tab.getClientRects().length ? Math.max(0, vh - tab.getBoundingClientRect().top) : 0;
      const view = vh - top - bottom;
      const track = view - PAD * 2;
      if (max < 1 || track < MIN_THUMB) {
        el.style.display = 'none';
        return;
      }
      el.style.display = '';
      el.style.top = `${top}px`;
      el.style.bottom = `${bottom}px`;
      const size = Math.max(MIN_THUMB, Math.round((track * vh) / se.scrollHeight));
      geo.current = { track, size, max, view };
      th.style.height = `${size}px`;
      th.style.transform = `translateY(${PAD + (track - size) * Math.min(1, Math.max(0, se.scrollTop / max))}px)`;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    // 화면이 바뀌거나 목록이 늘어나 내용 높이가 바뀔 때
    const ro = new ResizeObserver(schedule);
    ro.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      ro.disconnect();
    };
  }, []);

  const onTrackDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.target === thumb.current) return;
    e.preventDefault();
    // 빈 곳을 누르면 그쪽으로 한 화면 (기본 스크롤바처럼)
    const dir = e.clientY < thumb.current!.getBoundingClientRect().top ? -1 : 1;
    window.scrollBy({ top: dir * Math.max(40, geo.current.view - 40), behavior: 'smooth' });
  };
  const onThumbDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); // 끄는 동안 글자가 선택되지 않게
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, from: window.scrollY };
    root.current!.dataset.dragging = '';
  };
  const onThumbMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const { track, size, max } = geo.current;
    window.scrollTo({ top: d.from + ((e.clientY - d.y) * max) / Math.max(1, track - size), behavior: 'instant' });
  };
  const onThumbUp = () => {
    drag.current = null;
    delete root.current!.dataset.dragging;
  };

  return (
    <div
      ref={root}
      aria-hidden
      onPointerDown={onTrackDown}
      style={{ display: 'none' }}
      className="group fixed right-0 z-20 w-3 print:hidden"
    >
      <div
        ref={thumb}
        onPointerDown={onThumbDown}
        onPointerMove={onThumbMove}
        onPointerUp={onThumbUp}
        onPointerCancel={onThumbUp}
        onLostPointerCapture={onThumbUp}
        className="absolute inset-x-[3px] top-0 rounded-full bg-[var(--scroll-thumb)] transition-colors hover:bg-[var(--scroll-thumb-hover)] group-data-[dragging]:bg-[var(--scroll-thumb-hover)]"
      />
    </div>
  );
});
