// The tutorial: an arrow points at the real button, and moves on when the person has done it.
// What to say is worked out from where they are and what they did, so wandering off never breaks it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { DiagramItem, User } from '../../shared/types';
import { isBuiltIn } from '../../shared/builtins';
import type { CanvasEngine } from '../editor/engine';
import type { EditorStore } from '../editor/store';
import { api } from '../api';
import { navigate, useLocation } from '../router';
import { clearToasts, toast } from './dialogs';
import { Icon } from './Icon';
import { reducedMotion, useFadeOut } from './motion';
import { PHONE, touchOnly } from './touch';

/** The open editor, so the tutorial can see what was done. Set by EditorView. */
export const tourLink: { editor: { store: EditorStore; engine: CanvasEngine; leave: (go: () => void) => void } | null } = { editor: null };
export const startTour = () => window.dispatchEvent(new Event('np:tour'));

/** In the editor these come one after the other. */
const TASKS = ['add', 'move', 'turn', 'fill', 'undo', 'name', 'download'] as const;
const BEFORE = 2; // starting a diagram, and choosing the room
const TOTAL = BEFORE + TASKS.length;
const KEY = 'np-tour';
/** Survives a reload, not a new visit. */
interface Progress { user: string; on: boolean; task: number; diagramId: string }
function saved(user: string): Progress {
  const fresh = { user, on: false, task: 0, diagramId: '' };
  try { const p = JSON.parse(sessionStorage.getItem(KEY)!); return p?.user === user ? { ...fresh, ...p } : fresh; } catch { return fresh; }
}

interface Box { x0: number; y0: number; x1: number; y1: number }
type Side = 'below' | 'above' | 'right' | 'left';
interface Say {
  id: string; step: number; title: string; body: ReactNode;
  /** What the arrow points at, on the screen. */
  at: () => Box | null;
  /** To bring it into view when it is scrolled away. */
  el?: () => HTMLElement | undefined;
  sides?: Side[];
  /** Everything else goes a little darker. */
  dim?: boolean;
  /** Shows the movement to make: drag a thing, or drag out a box. */
  hand?: 'move' | 'box';
  /** Nothing has to be done, only read. */
  gotIt?: boolean;
  /** Points at something in a window. */
  over?: boolean;
}

const covered = () => !!document.querySelector('.modal-backdrop:not(.leaving):not(.tour-card), .lightbox, .menu:not(.leaving)');
const onScreen = (r: Box): Box | null => {
  const b = { x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(innerWidth, r.x1), y1: Math.min(innerHeight, r.y1) };
  return b.x1 - b.x0 > 6 && b.y1 - b.y0 > 6 ? b : null;
};
/** There can be two of a button (computer and phone): the one that can be used. */
const usable = (css: string) => [...document.querySelectorAll<HTMLElement>(css)].find((e) => e.offsetWidth > 0 && !e.closest('[inert]'));
/** Scroll to it if it is out of view. Only the page or the side panel: never the editor itself. */
function bring(el: HTMLElement) {
  const side = el.closest('.sidebar'), box = side?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight }, r = el.getBoundingClientRect();
  if ((!side && el.closest('.editor')) || (r.top >= box.top && r.top + Math.min(r.height, 60) <= box.bottom)) return;
  (side ?? window).scrollBy({ top: r.top - box.top - 90, behavior: reducedMotion() ? 'auto' : 'smooth' });
}
function seen(el: HTMLElement | undefined): Box | null {
  if (!el) return null;
  const r = el.getBoundingClientRect(), side = el.closest('.sidebar')?.getBoundingClientRect();
  return onScreen({ x0: r.left, x1: r.right, y0: Math.max(r.top, side?.top ?? 0), y1: Math.min(r.bottom, side?.bottom ?? Infinity) });
}
const point = (css: string) => ({ el: () => usable(css), at: () => seen(usable(css)) });

const pieces = (s: EditorStore) => s.items.filter((i) => i.type === 'resource' && !isBuiltIn(i));
/** The piece to practice with: the one that is picked, or else the newest. */
function practice(s: EditorStore): DiagramItem | undefined {
  const all = pieces(s), sel = new Set(s.selection);
  return all.find((i) => sel.has(i.id)) ?? all[all.length - 1];
}
function pieceBox(e: NonNullable<typeof tourLink.editor>): Box | null {
  const it = practice(e.store);
  if (!it) return null;
  const b = e.store.aabb(it), c = e.engine.canvas.getBoundingClientRect(), p = e.engine.toScreen(b.minX, b.minY), q = e.engine.toScreen(b.maxX, b.maxY);
  return onScreen({ x0: c.left + p.x - 4, y0: c.top + p.y - 4, x1: c.left + q.x + 4, y1: c.top + q.y + 4 }); // a table is only a few pixels on a phone
}
/** The part of the room that isn't under a panel. */
function floor(e: NonNullable<typeof tourLink.editor>): Box | null {
  const c = e.engine.canvas.getBoundingClientRect(), panel = document.querySelector('.fill-panel.floating')?.getBoundingClientRect();
  return onScreen({ x0: c.left, x1: c.right, y0: c.top, y1: panel?.top ?? c.bottom });
}

/** What was there when a task began, to see what changed. */
interface Before { store: EditorStore; task: number; where: Map<string, DiagramItem>; count: number; filling: boolean; name: string; nameAt: number; redo: boolean }
const takeBefore = (store: EditorStore, task: number): Before => ({
  store, task, where: new Map(store.items.map((i) => [i.id, i])), count: pieces(store).length, filling: false, name: store.event.eventName, nameAt: 0, redo: store.canRedo,
});
function isDone(task: (typeof TASKS)[number], s: EditorStore, b: Before): boolean {
  const changed = (f: (now: DiagramItem, was: DiagramItem) => boolean) => s.items.some((i) => { const w = b.where.get(i.id); return !!w && w !== i && f(i, w); });
  switch (task) {
    case 'add': return pieces(s).length > b.count;
    case 'move': return changed((i, w) => Math.hypot(i.x - w.x, i.y - w.y) > s.ppf * 0.5);
    case 'turn': return changed((i, w) => i.rotation !== w.rotation);
    case 'fill': {
      if (s.tool === 'fill') { b.filling = true; return false; }
      const more = b.filling && pieces(s).length > b.count;
      b.filling = false;
      return more;
    }
    case 'undo': return s.canRedo && !b.redo;
    case 'name': { // a moment after the last letter
      const name = s.event.eventName;
      if (name !== b.name) { b.name = name; b.nameAt = performance.now(); }
      return !!name.trim() && (!b.nameAt || performance.now() - b.nameAt > 1600);
    }
    case 'download': return false; // by clicking it, or "Got it"
  }
}

export function Tour({ user, onSeen }: { user: User; onSeen: () => void }) {
  const loc = useLocation();
  const [card, setCard] = useState<'welcome' | 'done' | null>(null);
  const [say, setSay] = useState<Say | null>(null);
  const [cheer, setCheer] = useState('');
  const go = useRef<Progress>(null!);
  go.current ??= saved(user.id);
  const [on, setOn] = useState(go.current.on);
  const keep = (p: Partial<Progress>) => { go.current = { ...go.current, ...p }; sessionStorage.setItem(KEY, JSON.stringify(go.current)); if (p.on !== undefined) setOn(p.on); };

  // the first time, on the first page they see. Someone in the middle of a diagram is left alone.
  useEffect(() => { if (!user.tourAt && !go.current.on && (loc.path === '/' || loc.path === '/new')) setCard((c) => c ?? 'welcome'); }, [user.tourAt, loc.path]);
  useEffect(() => {
    const again = () => { clearToasts(); keep({ on: false }); setCard('welcome'); };
    window.addEventListener('np:tour', again);
    return () => window.removeEventListener('np:tour', again);
  }, []);

  const markSeen = () => { onSeen(); api.tourSeen().catch(() => {}); };
  const begin = () => {
    setCard(null);
    ours.current = null;
    keep({ on: true, task: 0, diagramId: '' });
    if (location.pathname !== '/' && location.pathname !== '/new') { const e = tourLink.editor; if (e) e.leave(() => navigate('/')); else navigate('/'); }
  };
  const stop = () => {
    const was = go.current;
    setCard(null);
    keep({ on: false });
    markSeen();
    const phone = matchMedia(PHONE).matches, where = !tourLink.editor ? (phone ? 'behind the ? at the top' : 'at the top of My Diagrams') : phone ? 'in the ⋯ menu' : 'at the bottom of the screen';
    toast(`No problem! “Tutorial” is always ${where}.`, 'info', 8000, was.on ? { label: 'Bring it back', onClick: () => keep({ ...was }) } : undefined, 'tour');
  };

  const ours = useRef<EditorStore | null>(null); // the diagram being made in the tutorial
  const before = useRef<Before | null>(null);
  const busy = useRef(0); // the cheer is showing
  const next = useCallback((praise = true) => {
    const move = () => {
      busy.current = 0;
      setCheer('');
      let task = go.current.task + 1;
      if ((task === 1 || task === 2) && tourLink.editor && !pieces(tourLink.editor.store).length) task = 3; // skipped adding: nothing to move or turn
      if (tourLink.editor?.store.tool === 'fill') tourLink.editor.store.setTool('select');
      if (task < TASKS.length) keep({ task });
      else { keep({ on: false }); markSeen(); setCard('done'); }
    };
    if (!praise) return move();
    setCheer(['Nice!', 'You got it!', 'Great!'][go.current.task % 3]);
    busy.current = window.setTimeout(move, 1000);
  }, [onSeen]);
  useEffect(() => () => clearTimeout(busy.current), []);

  /** What to say right now, or nothing (a window is open, something is loading, or they're somewhere else). */
  const look = (): Say | null => {
    const tap = touchOnly() || matchMedia(PHONE).matches, Click = tap ? 'Tap' : 'Click', phone = matchMedia(PHONE).matches;
    const path = location.pathname, e = tourLink.editor, p = go.current;
    const tile = document.querySelector('.start-with:not(.leaving *)');
    if (tile && path.startsWith('/new/')) return { id: 'empty', step: 2, over: true, title: `${Click} “Empty room”`, body: 'The other ones already have furniture in them. Those are handy next time!', sides: ['below', 'above', 'right'], ...point('.start-with .start-tile:first-child') };
    if (covered()) return null;
    if (path === '/') {
      const mine = p.diagramId && usable(`[data-flip="${p.diagramId}"]`);
      return mine ? { id: 'back', step: BEFORE + p.task + 1, title: `${Click} your diagram`, body: 'It’s saved. Open it to keep going.', dim: true, sides: ['above', 'right', 'left', 'below'], ...point(`[data-flip="${p.diagramId}"]`) }
        : { id: 'new', step: 1, title: `${Click} New Diagram`, body: 'Every setup starts here.', dim: true, sides: ['below', 'left'], ...point('.page-actions .btn-primary') };
    }
    if (path === '/new') {
      const deep = new URLSearchParams(location.search).has('at') || new URLSearchParams(location.search).has('q');
      return { id: deep ? 'room' : 'campus', step: 2, title: deep ? 'Pick your room' : 'Where is your event?', body: deep ? `${Click} the one you’re using. Just practicing? Any room is fine.` : `${Click} the campus.`, sides: ['above', 'below'], ...point('.page .grid') };
    }
    if (!e || !/^\/(new|d)\/./.test(path)) return null;
    if (path.startsWith('/new/')) ours.current = e.store;
    if (e.store !== ours.current && path !== `/d/${p.diagramId}`) return null; // one of their own diagrams: leave it alone
    if (e.store.diagramId && p.diagramId !== e.store.diagramId) keep({ diagramId: e.store.diagramId });
    if (e.store.mode !== 'normal') return null;
    return inEditor(e, Click, phone);
  };

  const inEditor = (e: NonNullable<typeof tourLink.editor>, Click: string, phone: boolean): Say | null => {
    const s = e.store;
    let task = go.current.task;
    if (task < 4 && !s.furniture.length) keep({ task: (task = 4) }); // a room without furniture
    if ((task === 1 || task === 2) && !pieces(s).length) keep({ task: (task = 0) }); // it was deleted
    if (before.current?.store !== s || before.current.task !== task) before.current = takeBefore(s, task);
    if (!busy.current && isDone(TASKS[task], s, before.current)) next();
    const step = BEFORE + task + 1, open = !!document.querySelector('.editor.drawer-open');
    if (s.transient || s.fillDragging) return null; // out of the way while dragging
    if (phone && open && task > 0) return null;
    const pick: Say = { id: 'pick', step, title: `${Click} your piece`, body: 'So we know which one you mean.', sides: ['below', 'above'], at: () => pieceBox(e) };
    switch (TASKS[task]) {
      case 'add': return phone && !open
        ? { id: 'add0', step, title: 'Tap Add', body: 'This is where the furniture is.', dim: true, sides: ['above'], ...point('.dock .main') }
        : { id: 'add', step, title: 'Add some furniture', body: `${Click} anything in the list, like a table.`, sides: phone ? ['above', 'below'] : ['right'], ...point('.res-grid') };
      case 'move': return s.selection.length ? { id: 'move', step, title: 'Now move it', body: 'Press on it, hold, and drag it where you want it.', hand: 'move', sides: ['left', 'right', 'below', 'above'], at: () => pieceBox(e) } : { ...pick, id: 'move', title: 'Now move it', body: 'Press on it, hold, and drag it where you want it.', hand: 'move', sides: ['left', 'right', 'below', 'above'] };
      case 'turn': return s.selection.length ? { id: 'turn', step, title: `${Click} Turn`, body: 'It turns to face another way.', sides: ['above', 'below'], ...point('.float-bar [data-tour="rotate"]') } : pick;
      case 'fill': return s.tool !== 'fill'
        ? { id: 'fill', step, title: 'Need lots of chairs?', body: <>{Click} <b>Fill area</b>. It makes whole rows at once.</>, dim: true, sides: phone ? ['above'] : ['right'], ...point('[data-tour="fill"]') }
        : !s.fillPreview.length ? { id: 'box', step, title: 'Drag a box on the floor', body: 'Press, hold, and drag. It fills with chairs as you go.', hand: 'box', at: () => floor(e) }
        : { id: 'fillAdd', step, title: `Like it? ${Click} Add`, body: phone ? 'Or drag a corner to change the size.' : 'Or change the rows and seats first. Up to you.', sides: phone ? ['above'] : ['right'], ...point('.fill-panel .fill-foot .btn-primary') };
      case 'undo': return { id: 'undo', step, title: 'Made a mistake?', body: <><b>Undo</b> takes back the last thing you did. You can’t break anything.</>, dim: true, gotIt: true, sides: ['below'], ...point('[data-tour="undo"]') };
      case 'name': return { id: 'name', step, title: 'Name your event', body: <>{Click} here and type a name. Everything <b>saves by itself</b>.</>, dim: true, sides: ['below'], ...point('.name-input, .tb-title') };
      case 'download': return { id: 'download', step, title: 'Finished? Download it', body: <>You get a picture of your room. Attach that picture to your event request in <b>Rock</b>.</>, dim: true, gotIt: true, sides: ['below'], ...point('.tb-export') };
    }
  };

  const ring = useRef<HTMLDivElement>(null), bubble = useRef<HTMLDivElement>(null), arrow = useRef<HTMLDivElement>(null), hand = useRef<HTMLDivElement>(null);
  const now = useRef<Say | null>(null);
  const lookRef = useRef(look);
  lookRef.current = look;

  useEffect(() => {
    if (!on || card) { now.current = null; setSay(null); return; }
    let raf = 0, checked = 0, last: Box | null = null;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - checked > 90) {
        checked = t;
        const v = busy.current ? now.current : lookRef.current();
        if (v?.id !== now.current?.id || v?.step !== now.current?.step) {
          setSay(v);
          const el = v?.el?.();
          if (el) bring(el);
          if (v) clearToasts(); // on phones they'd cover the buttons
          last = null;
        }
        now.current = v;
      }
      const v = now.current, b = bubble.current;
      if (!v || !b) return;
      const at = v.at() ?? (busy.current ? last : null);
      if (at) last = at;
      const show = !!at;
      for (const el of [b, ring.current, arrow.current, hand.current]) if (el) el.style.visibility = show ? 'visible' : 'hidden';
      if (at) place(v, at, b, ring.current, arrow.current, hand.current);
    };
    raf = requestAnimationFrame(loop);
    // the last thing to do is a click that opens a window
    const click = (e: MouseEvent) => { if (now.current?.id === 'download' && (e.target as HTMLElement).closest?.('.tb-export')) next(false); };
    window.addEventListener('click', click, true);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('click', click, true); };
  }, [on, card, next]);

  if (card === 'done') return <DoneCard onClose={() => { setCard(null); keep({ diagramId: '' }); }} diagramId={go.current.diagramId} />;
  if (card === 'welcome') return (
    <Card>
      <div className="tour-art"><BigArrow /></div>
      <h2>{user.tourAt ? 'Let’s go through it again' : `Hi${user.name ? ` ${user.name.split(' ')[0]}` : ''}! Let’s make a diagram together`}</h2>
      <p>Follow the <b className="tour-green">green arrow</b> and do what it says. It only takes a couple of minutes, and you can’t break anything.</p>
      <button className="btn btn-primary btn-lg btn-block" autoFocus onClick={begin}>Show me how</button>
      <button className="tour-out" onClick={stop}>Oh, I think I can figure it out</button>
    </Card>
  );
  if (!on || !say) return null;
  return (
    <div className={`tour ${say.over ? 'over' : ''}`}>
      {!cheer && !say.hand && <div ref={ring} key={`r${say.id}`} className={`tour-ring ${say.dim ? 'dim' : ''}`} />}
      {!cheer && say.hand && <div ref={hand} key={`h${say.id}`} className={`tour-hand ${say.hand} ${touchOnly() ? 'finger' : ''}`} aria-hidden="true"><i /><Pointer /></div>}
      {!cheer && say.hand !== 'box' && <div ref={arrow} key={`a${say.id}`} className="tour-arrow" aria-hidden="true"><BigArrow /></div>}
      <div ref={bubble} key={say.id} className={`tour-bubble ${cheer ? 'cheer' : ''} ${say.hand ? 'see-through' : ''}`} role="dialog" aria-label="Tutorial" aria-live="polite">
        {cheer ? <h3><Icon name="check" size={24} /> {cheer}</h3> : <>
          <div className="tour-steps"><span>Step {say.step} of {TOTAL}</span><i><b style={{ width: `${(say.step / TOTAL) * 100}%` }} /></i></div>
          <h3>{say.title}</h3>
          <p>{say.body}</p>
          <div className="tour-foot">
            <button className="tour-out" onClick={stop}>I think I can figure it out</button>
            {say.gotIt ? <button className="btn btn-primary btn-sm" onClick={() => next(false)}>Got it</button>
              : say.step > BEFORE && say.id !== 'back' && <button className="btn btn-sm" onClick={() => next(false)}>Skip this step</button>}
          </div>
        </>}
      </div>
    </div>
  );
}

const GAP = 52, EDGE = 10;
/** Put the bubble next to what it is about, wherever there is room, with the arrow in between. */
function place(v: Say, at: Box, b: HTMLElement, ring: HTMLElement | null, arrow: HTMLElement | null, hand: HTMLElement | null) {
  const w = b.offsetWidth, h = b.offsetHeight, W = innerWidth, H = innerHeight;
  const cx = (at.x0 + at.x1) / 2, cy = (at.y0 + at.y1) / 2;
  const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), Math.max(lo, hi));
  if (ring) Object.assign(ring.style, { transform: `translate(${at.x0 - 5}px, ${at.y0 - 5}px)`, width: `${at.x1 - at.x0 + 10}px`, height: `${at.y1 - at.y0 + 10}px` });
  if (b.classList.contains('cheer')) { b.style.transform = `translate(${(W - w) / 2}px, ${W < 820 ? 120 : 90}px)`; return; }
  if (v.hand === 'box') { // on the floor itself
    const bw = Math.min(260, (at.x1 - at.x0) * 0.5), bh = Math.min(150, (at.y1 - at.y0) * 0.32), y = clamp(at.y0 + 12, EDGE, H - h - EDGE);
    const mid = Math.max((at.y0 + at.y1) / 2, y + h + 20 + bh / 2);
    b.style.transform = `translate(${clamp(cx - w / 2, EDGE, W - w - EDGE)}px, ${y}px)`;
    if (hand) { hand.style.transform = `translate(${cx - bw / 2}px, ${mid - bh / 2}px)`; hand.style.setProperty('--w', `${bw}px`); hand.style.setProperty('--h', `${bh}px`); }
    return;
  }
  // a selected piece has its toolbar above it and the turn handle below it
  const up = v.hand ? 74 : 0, down = v.hand ? 44 : 0;
  const fits: Record<Side, boolean> = {
    below: at.y1 + down + GAP + h + EDGE <= H, above: at.y0 - up - GAP - h - EDGE >= 0,
    right: at.x1 + GAP + w + EDGE <= W, left: at.x0 - GAP - w - EDGE >= 0,
  };
  const order: Side[] = v.sides ?? ['below', 'above', 'right', 'left'];
  const side = order.find((s) => fits[s]) ?? order[0];
  let x: number, y: number, ax: number, ay: number;
  if (side === 'below' || side === 'above') {
    x = clamp(cx - w / 2, EDGE, W - w - EDGE);
    y = clamp(side === 'below' ? at.y1 + down + GAP : at.y0 - up - GAP - h, EDGE, H - h - EDGE);
    ax = clamp(cx, x + 24, x + w - 24);
    ay = side === 'below' ? y - GAP / 2 : y + h + GAP / 2;
  } else {
    x = clamp(side === 'right' ? at.x1 + GAP : at.x0 - GAP - w, EDGE, W - w - EDGE);
    y = clamp(v.hand ? cy - 24 : cy - h / 2, EDGE, H - h - EDGE); // not over the toolbar of the piece
    ax = side === 'right' ? x - GAP / 2 : x + w + GAP / 2;
    ay = clamp(cy, y + 24, y + h - 24);
  }
  b.style.transform = `translate(${x}px, ${y}px)`;
  if (arrow && v.hand && (side === 'below' || side === 'above')) arrow.style.visibility = 'hidden'; // it would point at the turn handle
  if (arrow) arrow.style.transform = `translate(${ax}px, ${ay}px) rotate(${{ below: 180, above: 0, right: 90, left: -90 }[side]}deg)`;
  if (hand) hand.style.transform = `translate(${cx}px, ${cy}px)`;
}

const BigArrow = () => <svg width="34" height="40" viewBox="0 0 34 40"><path d="M12 3h10a2 2 0 0 1 2 2v14h6a2 2 0 0 1 1.5 3.3l-13 14.6a2 2 0 0 1-3 0l-13-14.6A2 2 0 0 1 4 19h6V5a2 2 0 0 1 2-2z" /></svg>;
const Pointer = () => <svg width="30" height="34" viewBox="0 0 30 34"><path d="M3 2l21 13.5-9.3 1.9 5.4 10.3-4.6 2.4-5.4-10.4L3 26z" /></svg>;

/** A window that only its own buttons close, so a stray click doesn't end the tutorial. */
function Card({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useFadeOut(ref);
  useLayoutEffect(clearToasts, []);
  return <div ref={ref} className="modal-backdrop tour-card"><div className="modal-shade" /><div className="modal" role="dialog" aria-modal="true" aria-label="Tutorial"><div className="modal-body">{children}</div></div></div>;
}

function DoneCard({ diagramId, onClose }: { diagramId: string; onClose: () => void }) {
  // a window opened by Download comes first
  const [clear, setClear] = useState(false);
  useEffect(() => { const t = setInterval(() => setClear(!covered()), 250); return () => clearInterval(t); }, []);
  if (!clear) return null;
  const remove = () => {
    onClose();
    const gone = () => {
      navigate('/');
      api.deleteDiagram(diagramId).then(() => {
        window.dispatchEvent(new Event('np:diagrams'));
        toast('Practice diagram deleted.', 'info', 6000, { label: 'Undo', onClick: () => { api.restoreDiagram(diagramId).then(() => window.dispatchEvent(new Event('np:diagrams'))).catch((e) => toast(e.message, 'error')); } });
      }).catch((e) => toast(e.message, 'error'));
    };
    if (tourLink.editor) tourLink.editor.leave(gone); else gone();
  };
  return (
    <Card>
      <div className="tour-art"><Icon name="check" size={36} /></div>
      <h2>You did it!</h2>
      <p>That’s all there is to it. {diagramId ? <>Your diagram is saved in <b>My Diagrams</b>.</> : ''} If you ever forget, look for <b>Tutorial</b> to see this again.</p>
      <button className="btn btn-primary btn-lg btn-block" autoFocus onClick={onClose}>{diagramId ? 'Keep my diagram' : 'Done'}</button>
      {diagramId && <button className="tour-out" onClick={remove}>Delete it, I was just practicing</button>}
    </Card>
  );
}
