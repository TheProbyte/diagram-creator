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

/** Phones: hold a new sheet just off the screen until it has been drawn once. Otherwise the slide starts
    while the phone is still busy drawing it, and the first part of the movement is skipped. */
export function slideInOncePainted(el: HTMLElement) {
  if (!matchMedia(SMALL).matches) return;
  el.style.animationPlayState = 'paused';
  let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => { el.style.animationPlayState = ''; }); });
  return () => cancelAnimationFrame(raf);
}

/** How far past its own height a sheet goes to be gone, shadow included (same number as in app.css). */
const PAST = 48;

/** Drag a bottom sheet down to close it: from its top edge anywhere, or from its contents once they're
    scrolled to the top. The dark background fades with your finger, and letting go carries on at your speed. */
export function useSwipeDown(ref: RefObject<HTMLElement>, onClose: () => void, query: string) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let y0 = 0, x0 = 0, dy = 0, speed = 0, lastY = 0, lastT = 0, height = 1;
    let state: 'idle' | 'ready' | 'dragging' | 'settling' = 'idle';
    let shade: HTMLElement | null = null;
    const place = (y: number) => {
      el.style.transform = `translateY(${y}px)`;
      if (shade) shade.style.opacity = String(1 - y / height);
    };
    const ease = (how: string) => {
      el.style.transition = how && `transform ${how}`;
      if (shade) shade.style.transition = how && `opacity ${how}`;
    };
    const start = (e: TouchEvent) => {
      const t = e.target as HTMLElement;
      if (state === 'settling') return;
      state = 'idle';
      if (e.touches.length > 1 || !matchMedia(query).matches || t.closest('input[type=range], .numslider-pop')) return;
      if (!t.closest('.sheet-head, .modal-head')) {
        for (let n: HTMLElement | null = t; n; n = n.parentElement) { if (n.scrollTop > 0) return; if (n === el) break; }
      }
      state = 'ready';
      y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; dy = 0;
    };
    const move = (e: TouchEvent) => {
      if (state !== 'ready' && state !== 'dragging') return;
      const y = e.touches[0].clientY, now = performance.now();
      if (state === 'ready') {
        const dx = Math.abs(e.touches[0].clientX - x0), down = y - y0;
        if (down > 0 && down >= dx && e.cancelable) e.preventDefault(); // or the list starts bouncing underneath
        if (Math.max(dx, Math.abs(down)) < 5) return;
        if (down <= dx) { state = 'idle'; return; } // scrolling, or a sideways swipe
        state = 'dragging';
        y0 = y; lastY = y; lastT = now; speed = 0; // start from here, so it doesn't jump
        height = el.offsetHeight + PAST;
        shade = el.parentElement!.querySelector<HTMLElement>('.modal-shade, .sheet-cover.on');
        el.style.animation = 'none';
        if (shade) shade.style.animation = 'none';
        ease('none');
      }
      if (e.cancelable) e.preventDefault();
      dy = Math.max(0, y - y0);
      if (now > lastT) { speed = speed * 0.4 + ((y - lastY) / (now - lastT)) * 0.6; lastY = y; lastT = now; }
      place(dy);
    };
    const end = () => {
      if (state !== 'dragging') { if (state !== 'settling') state = 'idle'; return; }
      if (performance.now() - lastT > 80) speed = 0; // held still before letting go
      const away = speed > 0.35 || (speed > -0.2 && dy > Math.min(140, height * 0.35));
      const left = away ? height - dy : dy;
      const ms = Math.round(away ? Math.min(360, Math.max(180, (1.6 * left) / Math.max(speed, 0.01))) : 300);
      state = 'settling';
      ease(`${ms}ms ${away ? 'cubic-bezier(0.3, 0.5, 0.5, 1)' : 'cubic-bezier(0.32, 0.72, 0, 1)'}`);
      place(away ? height : 0);
      setTimeout(() => {
        if (away) close.current(); // by now it's fully off the screen, so nothing is seen to vanish
        requestAnimationFrame(() => requestAnimationFrame(() => {
          state = 'idle';
          for (const n of [el, shade]) if (n) n.style.transform = n.style.transition = n.style.opacity = '';
        }));
      }, ms + 20);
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
