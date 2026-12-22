// Small animation helpers, so things slide and ease instead of popping.
// All of them do nothing when the device asks for reduced motion.
import { SMALL } from './touch';
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Slides its contents open and shut. They stay on the page (but can't be used) while shut. */
export function Reveal({ open, children, className = '' }: { open: boolean; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { ref.current?.toggleAttribute('inert', !open); }, [open]);
  return <div ref={ref} className={`reveal ${open ? 'open' : ''} ${className}`}><div>{children}</div></div>;
}

/** Glides to its new height whenever its contents change. */
export function EaseHeight({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let last: number | null = null;
    let anim: Animation | null = null;
    const ro = new ResizeObserver(() => {
      const el = outer.current;
      if (!el || !inner.current) return; // just closed
      const h = inner.current.offsetHeight;
      const from = anim?.playState === 'running' ? el.offsetHeight : last;
      if (from !== null && from !== h && !reducedMotion()) {
        anim?.cancel();
        anim = el.animate([{ height: `${from}px`, overflow: 'clip' }, { height: `${h}px`, overflow: 'clip' }], { duration: 240, easing: EASE });
      }
      last = h;
    });
    ro.observe(inner.current!);
    return () => ro.disconnect();
  }, []);
  return <div ref={outer}><div ref={inner} className="flow">{children}</div></div>;
}

/** When cards are filtered, sorted or removed, the others slide to their new spots. Mark them with data-flip="id". */
export function useSlide(box: RefObject<HTMLElement>) {
  const was = useRef<{ w: number; at: Map<string, { x: number; y: number }> } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) { was.current = null; return; }
    const at = new Map<string, { x: number; y: number }>();
    const prev = was.current?.w === el.offsetWidth && !reducedMotion() ? was.current.at : null;
    for (const c of el.querySelectorAll<HTMLElement>('[data-flip]')) {
      const id = c.dataset.flip!, p = { x: c.offsetLeft, y: c.offsetTop }, old = prev?.get(id);
      at.set(id, p);
      if (old && (old.x !== p.x || old.y !== p.y)) {
        c.animate([{ transform: `translate(${old.x - p.x}px, ${old.y - p.y}px)` }, { transform: 'none' }], { duration: 320, easing: EASE });
      }
    }
    was.current = { w: el.offsetWidth, at };
  });
}

/** Lets a menu or dialog ease out: when it goes away, a lifeless copy fades in its place. */
export function useFadeOut(ref: RefObject<HTMLElement>) {
  useLayoutEffect(() => {
    const el = ref.current!, born = performance.now();
    return () => {
      if (performance.now() - born < 60 || reducedMotion()) return;
      if (el.querySelector<HTMLElement>(':scope > .modal')?.style.transform) return; // swiped away: already off the screen
      const ghost = el.cloneNode(true) as HTMLElement;
      ghost.setAttribute('inert', '');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.classList.add('leaving');
      const scrolled = el.querySelector('.modal-body')?.scrollTop;
      document.body.appendChild(ghost);
      if (scrolled) ghost.querySelector('.modal-body')!.scrollTop = scrolled;
      // phone dialogs slide all the way down, which takes a little longer
      setTimeout(() => ghost.remove(), el.matches('.modal-backdrop') && matchMedia(SMALL).matches ? 270 : 170);
    };
  }, [ref]);
}

/** A row of choices with a highlight that slides to the chosen one. */
export function Segmented<T extends number | string>({ label, value, options, onChange }: { label: string; value: T; options: [T, ReactNode][]; onChange: (v: T) => void }) {
  const at = Math.max(0, options.findIndex(([v]) => v === value));
  return (
    <div className="segmented" role="radiogroup" aria-label={label} style={{ ['--n' as string]: options.length, ['--at' as string]: at }}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}
