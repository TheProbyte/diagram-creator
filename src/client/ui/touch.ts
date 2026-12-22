// Phone and tablet helpers.
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';

/** The editor switches to its phone layout below this width (same number as in app.css). */
export const PHONE = '(max-width: 820px)';
export const SMALL = '(max-width: 640px)';
/** No mouse, so no keyboard shortcuts worth mentioning either. */
export const touchOnly = () => matchMedia('(hover: none)').matches;

export function useMedia(query: string) {
  return useSyncExternalStore(
    (changed) => { const m = matchMedia(query); m.addEventListener('change', changed); return () => m.removeEventListener('change', changed); },
    () => matchMedia(query).matches,
  );
}

/** Drag a bottom sheet down to close it: from its top edge anywhere, or from its contents once they're scrolled to the top. */
export function useSwipeDown(ref: RefObject<HTMLElement>, onClose: () => void, query: string) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let y0 = 0, x0 = 0, t0 = 0, dy = 0, state: 'idle' | 'ready' | 'dragging' = 'idle';
    const start = (e: TouchEvent) => {
      const t = e.target as HTMLElement;
      state = 'idle';
      if (e.touches.length > 1 || !matchMedia(query).matches || t.closest('input[type=range], .numslider-pop')) return;
      if (!t.closest('.sheet-head, .modal-head')) {
        for (let n: HTMLElement | null = t; n; n = n.parentElement) { if (n.scrollTop > 0) return; if (n === el) break; }
      }
      state = 'ready';
      y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; t0 = performance.now(); dy = 0;
    };
    const move = (e: TouchEvent) => {
      if (state === 'idle') return;
      dy = e.touches[0].clientY - y0;
      if (state === 'ready') {
        const dx = Math.abs(e.touches[0].clientX - x0);
        if (Math.max(dx, Math.abs(dy)) < 8) return;
        if (dy <= dx) { state = 'idle'; return; } // scrolling, or a sideways swipe
        state = 'dragging';
        el.style.animation = 'none';
        el.style.transition = 'none';
      }
      if (e.cancelable) e.preventDefault();
      el.style.transform = `translateY(${Math.max(0, dy)}px)`;
    };
    const end = () => {
      if (state !== 'dragging') return;
      state = 'idle';
      const away = dy > Math.min(110, el.offsetHeight / 3) || (dy > 30 && dy / (performance.now() - t0) > 0.5);
      el.style.transition = 'transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)';
      el.style.transform = away ? 'translateY(100%)' : 'translateY(0)';
      setTimeout(() => {
        if (away) close.current();
        setTimeout(() => { el.style.transform = el.style.transition = ''; }, 40);
      }, 190);
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [ref, query]);
}

/** Keeps --kb at the height of the on-screen keyboard, so sheets sit above it. */
export function watchKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const set = () => document.documentElement.style.setProperty('--kb', `${vv.scale > 1.05 ? 0 : Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop))}px`);
  vv.addEventListener('resize', set);
  vv.addEventListener('scroll', set);
}
