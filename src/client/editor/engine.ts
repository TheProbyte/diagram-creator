// The canvas engine: renders the room map + items and handles every pointer
// interaction (select, marquee, move + snap, rotate, resize, pan, pinch zoom,
// manager crop / restricted-area editing). Drags update `store.transient`
// and redraw directly; React is only notified when an action is committed.
import type { DiagramItem, RestrictedZone, ShapeItem, Tape, TextItem } from '../../shared/types';
import { reducedMotion } from '../ui/motion';
import { isBuiltIn } from '../../shared/builtins';
import { aabbOverlap, distToLine, distToSegment, lineEndpoints, lineMiddle, pointInPoly, polyAABB, rectPoly, rotatePt, unionAABB, type AABB, type Poly } from '../../shared/geometry';
import { drawItem, FONT } from './render';
import { fmtFeet, snapMove, type Guide, type Measure, type SnapMemo } from './snapping';
import { norm, uid, type EditorStore, type FillFixed, type Frame } from './store';

type Pt = { x: number; y: number };
/** How close (screen px) a tape end must be to a wall, piece or other tape to grab it. */
const TAPE_SNAP = 9;
/** Color for tables that are too close together. */
const TIGHT = '#d9480f';

type Dir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type Handle =
  | { kind: 'rotate'; x: number; y: number }
  | { kind: 'resize'; dir: Dir; x: number; y: number }
  | { kind: 'lineEnd'; end: 0 | 1; x: number; y: number }
  | { kind: 'lineBend'; x: number; y: number }
  | { kind: 'crop'; dir: Dir; x: number; y: number }
  | { kind: 'zone'; dir: Dir; zoneId: string; x: number; y: number };

type Interaction =
  | { kind: 'none' }
  | { kind: 'pending'; sx: number; sy: number; hitId: string | null; shift: boolean; toggleOff?: string[]; lockedId?: string; nearId?: string; touch: boolean; pointerType: string; longPress?: number }
  | { kind: 'move'; startW: { x: number; y: number }; orig: Map<string, DiagramItem>; box: AABB; others: AABB[]; memo: SnapMemo; frame: Frame | null; last?: { x: number; y: number }; before?: string[] }
  | { kind: 'marquee'; sx: number; sy: number; ex: number; ey: number; add: boolean; base: string[] }
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'rotate'; pid: number; at: { x: number; y: number }; touch: boolean; snap?: boolean; snapUntil?: number; c: { x: number; y: number }; a0: number; orig: Map<string, DiagramItem>; frame: Frame; labelAt: { x: number; y: number } }
  | { kind: 'resize'; dir: Dir; item: DiagramItem; w0: number; h0: number; draftW0?: number; draftH0?: number }
  | { kind: 'lineEnd'; end: 0 | 1; item: ShapeItem }
  | { kind: 'lineBend'; item: ShapeItem }
  | { kind: 'crop'; dir: Dir; crop0: { x: number; y: number; w: number; h: number } }
  | { kind: 'zoneMove'; zoneId: string; startW: { x: number; y: number }; zone0: RestrictedZone }
  | { kind: 'zoneResize'; zoneId: string; dir: Dir; zone0: RestrictedZone }
  | { kind: 'tapeMove'; from: Tape; start: Pt; moved: boolean; last: Pt }
  | { kind: 'tape'; id: string; isNew: boolean; moved: boolean; start: Pt; fixed: Pt; last: Pt }
  | { kind: 'fill'; fixed: Pt; start: Pt; was: AABB | null; exact: FillFixed | null }
  | { kind: 'fillMove'; from: Pt; was: AABB; exact: FillFixed | null }
  | { kind: 'pinch' };

const DIRS: [Dir, number, number][] = [['nw', -1, -1], ['n', 0, -1], ['ne', 1, -1], ['e', 1, 0], ['se', 1, 1], ['s', 0, 1], ['sw', -1, 1], ['w', -1, 0]];
const CURSORS: Record<Dir, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };
const DEG = Math.PI / 180;

export interface EngineCallbacks {
  /** `at`: where on the map. `tapeId`: the measurement that was clicked, if any. */
  onContextMenu: (clientX: number, clientY: number, on: { item: boolean; at: Pt; tapeId?: string }) => void;
  onEditText: (id: string) => void;
  onMeasured: (px: number) => void;
}

const GLIDE_MS = 260;
const SLIDE_MS = 200;
const easeOut = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

interface Pose { x: number; y: number; rotation: number; grow?: number }
const poseOf = (f: { cx: number; cy: number; angle: number }): Pose => ({ x: f.cx, y: f.cy, rotation: f.angle });
const samePose = (a: Pose, b: Pose) => a.x === b.x && a.y === b.y && a.rotation === b.rotation;
const between = (a: Pose, b: Pose, e: number): Pose => ({
  x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e,
  rotation: a.rotation + ((((b.rotation - a.rotation) % 360) + 540) % 360 - 180) * e, // the short way around
  grow: (a.grow ?? 1) + ((b.grow ?? 1) - (a.grow ?? 1)) * e,
});

export class CanvasEngine {
  readonly mapCanvas: HTMLCanvasElement;
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private mctx: CanvasRenderingContext2D;
  private dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  private vw = 0;
  private vh = 0;
  scale = 1;
  ox = 0;
  oy = 0;
  private fitScale = 1;
  private raf = 0;
  private mapDirty = true;
  private it: Interaction = { kind: 'none' };
  private handles: Handle[] = [];
  private guides: Guide[] = [];
  private measures: Measure[] = [];
  private rotLabel: { text: string; x: number; y: number; t: number; hint?: boolean } | null = null;
  /** Phones: mention the two-finger snap the first few times. */
  private snapHint = false;
  private hoverId: string | null = null;
  /** Text being typed right now: its box is on top, so it isn't drawn underneath too. */
  editing: string | null = null;
  private pointers = new Map<number, { x: number; y: number; type: string }>();
  private pinch: { d: number; cx: number; cy: number; scale: number; ox: number; oy: number } | null = null;
  /** The measurement being dragged right now. Finished ones are in store.tapes. */
  tape: Tape | null = null;
  private tapeButtons: { id: string; x: number; y: number; label: { x: number; y: number; w: number; h: number } }[] = [];
  private probe: CanvasRenderingContext2D | null = null;
  private spaceDown = false;
  private ctrlDown = false;
  private polyCache = new WeakMap<DiagramItem, Poly[]>();
  private cacheRev = -1;
  private cachePpf = 0;
  private ro: ResizeObserver;
  private unsub: (() => void)[] = [];
  private lastTap = { t: 0, id: '' as string | null };

  constructor(private host: HTMLDivElement, private store: EditorStore, private image: HTMLImageElement | null, private cb: EngineCallbacks) {
    this.mapCanvas = document.createElement('canvas');
    this.canvas = document.createElement('canvas');
    for (const c of [this.mapCanvas, this.canvas]) {
      c.style.position = 'absolute';
      c.style.inset = '0';
      c.style.width = '100%';
      c.style.height = '100%';
      host.appendChild(c);
    }
    this.canvas.style.touchAction = 'none';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', 'Room setup diagram canvas');
    this.ctx = this.canvas.getContext('2d')!;
    this.mctx = this.mapCanvas.getContext('2d', { alpha: false })!;

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize(true);

    const c = this.canvas;
    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, ev: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(ev, fn as EventListener, opts);
      this.unsub.push(() => el.removeEventListener(ev, fn as EventListener, opts));
    };
    on(c, 'pointerdown', (e) => this.onDown(e));
    on(c, 'pointermove', (e) => this.onMove(e));
    on(c, 'pointerup', (e) => this.onUp(e));
    on(c, 'pointercancel', (e) => this.onUp(e, true));
    on(c, 'wheel', (e) => this.onWheel(e), { passive: false });
    on(c, 'contextmenu', (e) => this.onContextMenu(e));
    on(c, 'dblclick', (e) => this.onDblClick(e));
    // without this a phone thinks a quick swipe is still rolling, and ignores the next tap on a button
    on(c, 'touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    on(window, 'keydown', (e) => this.onKey(e, true));
    on(window, 'keyup', (e) => this.onKey(e, false));
    on(window, 'blur', () => { this.spaceDown = false; this.ctrlDown = false; this.updateCursor(); });
    this.unsub.push(store.onDraw(() => this.schedule()));
  }

  destroy() {
    this.stopGlide();
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.unsub.forEach((u) => u());
    this.mapCanvas.remove();
    this.canvas.remove();
  }

  setImage(img: HTMLImageElement | null) {
    this.image = img;
    this.mapDirty = true;
    this.schedule();
  }

  // ------------------------------------------------------------------ view
  /** Area the view fits to: crop normally, whole image while editing the map. */
  private get fitArea(): AABB {
    const m = this.store.map;
    if (!m.imgW) return { minX: 0, minY: 0, maxX: 1000, maxY: 700 };
    if (this.store.mode === 'mapEdit') return { minX: 0, minY: 0, maxX: m.imgW, maxY: m.imgH };
    return this.store.bounds;
  }

  private resize(first = false) {
    const r = this.host.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const prevCenter = this.vw ? this.toWorld(this.vw / 2, this.vh / 2) : null;
    this.vw = r.width;
    this.vh = r.height;
    for (const c of [this.mapCanvas, this.canvas]) {
      c.width = Math.round(r.width * this.dpr);
      c.height = Math.round(r.height * this.dpr);
    }
    const oldFit = this.fitScale;
    this.computeFit();
    if (first || !prevCenter) this.fit();
    else {
      // keep the same relative zoom + center
      this.scale = Math.max(this.fitScale, this.scale * (this.fitScale / oldFit));
      this.ox = this.vw / 2 - prevCenter.x * this.scale;
      this.oy = this.vh / 2 - prevCenter.y * this.scale;
      this.clamp();
    }
    this.mapDirty = true;
    this.draw();
  }

  private computeFit() {
    const a = this.fitArea;
    const pad = this.vw < 600 ? 12 : 28;
    const w = a.maxX - a.minX, h = a.maxY - a.minY;
    this.fitScale = Math.min((this.vw - pad * 2) / w, (this.vh - pad * 2) / h);
  }

  fit() {
    this.computeFit();
    const a = this.fitArea;
    this.scale = this.fitScale;
    this.ox = (this.vw - (a.maxX - a.minX) * this.scale) / 2 - a.minX * this.scale;
    this.oy = (this.vh - (a.maxY - a.minY) * this.scale) / 2 - a.minY * this.scale;
    this.viewChanged();
  }

  refit() {
    this.computeFit();
    this.fit();
  }

  get minScale() { return this.fitScale; }
  get maxScale() { return this.fitScale * 24; }

  zoomAt(factor: number, sx = this.vw / 2, sy = this.vh / 2) {
    const ns = Math.min(this.maxScale, Math.max(this.minScale, this.scale * factor));
    const w = this.toWorld(sx, sy);
    this.scale = ns;
    this.ox = sx - w.x * ns;
    this.oy = sy - w.y * ns;
    this.viewChanged();
  }

  // ---- the same moves, but gliding there instead of jumping (for buttons and shortcuts)
  smoothFit() { this.glide(() => this.fit()); }
  private covered = 0;
  /** A panel covers this many pixels at the bottom. The room moves into the space that is left, with this part of it in view. */
  coverBottom(px: number, show?: AABB | null) {
    if (px === this.covered && !show) return;
    this.covered = px;
    this.glide(() => {
      if (show) {
        const free = this.vh - px, top = this.toScreen(0, show.minY).y - 44, over = this.toScreen(0, show.maxY).y + 16 - free;
        if (top < 0) this.oy -= top; else if (over > 0) this.oy -= Math.min(over, top);
      }
      this.clamp();
    });
  }
  smoothZoom(factor: number) { this.glide(() => this.zoomAt(factor)); }

  private gliding: { raf: number; to: { scale: number; ox: number; oy: number } } | null = null;
  private stopGlide() {
    if (this.gliding) cancelAnimationFrame(this.gliding.raf);
    this.gliding = null;
  }
  private glide(move: () => void) {
    const view = () => ({ scale: this.scale, ox: this.ox, oy: this.oy });
    const from = view();
    if (this.gliding) Object.assign(this, this.gliding.to); // clicked again while moving: carry on from where it was headed
    this.stopGlide();
    move();
    if (reducedMotion()) return;
    const to = view();
    Object.assign(this, from);
    const mid = (v: typeof to) => ({ x: (this.vw / 2 - v.ox) / v.scale, y: (this.vh / 2 - v.oy) / v.scale });
    const a = mid(from), b = mid(to), t0 = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / GLIDE_MS), e = easeOut(t);
      if (t >= 1) { this.gliding = null; Object.assign(this, to); this.viewChanged(); return; }
      this.scale = from.scale * (to.scale / from.scale) ** e;
      this.ox = this.vw / 2 - (a.x + (b.x - a.x) * e) * this.scale;
      this.oy = this.vh / 2 - (a.y + (b.y - a.y) * e) * this.scale;
      this.viewChanged();
      this.gliding!.raf = requestAnimationFrame(step);
    };
    this.gliding = { to, raf: requestAnimationFrame(step) };
    this.viewChanged();
  }

  /** Keeps the room in view. At "fit" it sits dead center; the further in you zoom, the freer it gets.
      The freedom grows gradually, so zooming never makes the room jump. */
  private clamp() {
    const a = this.fitArea, zoomed = Math.max(0, this.scale / this.fitScale - 1);
    const hold = (min: number, max: number, view: number, now: number) => {
      const size = (max - min) * this.scale;
      const room = Math.max(0, (size - view) / 2) + Math.min(120, this.vw * 0.25, view * 0.6 * zoomed);
      const middle = (view - size) / 2 - min * this.scale;
      return Math.min(middle + room, Math.max(middle - room, now));
    };
    this.ox = hold(a.minX, a.maxX, this.vw, this.ox);
    this.oy = hold(a.minY, a.maxY, this.vh - this.covered, this.oy);
  }

  private viewChanged() {
    this.clamp();
    const tl = this.toWorld(0, 0), br = this.toWorld(this.vw, this.vh);
    const b = this.fitArea;
    this.store.viewport = {
      minX: Math.max(tl.x, b.minX), minY: Math.max(tl.y, b.minY),
      maxX: Math.min(br.x, b.maxX), maxY: Math.min(br.y, b.maxY),
    };
    const pct = Math.round((this.scale / this.fitScale) * 100);
    if (pct !== this.store.zoomPct) {
      this.store.zoomPct = pct;
      this.zoomListener?.(pct);
    }
    this.mapDirty = true;
    this.schedule();
  }
  zoomListener: ((pct: number) => void) | null = null;

  toWorld(sx: number, sy: number) { return { x: (sx - this.ox) / this.scale, y: (sy - this.oy) / this.scale }; }
  toScreen(x: number, y: number) { return { x: x * this.scale + this.ox, y: y * this.scale + this.oy }; }

  private local(e: { clientX: number; clientY: number }) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // ------------------------------------------------------------------ hit testing
  private polys(item: DiagramItem): Poly[] {
    if (this.cacheRev !== this.store.rev || this.cachePpf !== this.store.ppf) {
      this.polyCache = new WeakMap();
      this.cacheRev = this.store.rev;
      this.cachePpf = this.store.ppf;
    }
    let p = this.polyCache.get(item);
    if (!p) { p = this.store.polys(item); this.polyCache.set(item, p); }
    return p;
  }

  /** The closest item within a fingertip of this point. Whole-room views make a chair only a few pixels wide. */
  private nearItem(sx: number, sy: number): string | null {
    let best: string | null = null, bestD = 18;
    for (const it of this.store.liveItems) {
      if (it.locked) continue;
      const b = polyAABB(this.polys(it));
      const a = this.toScreen(b.minX, b.minY), z = this.toScreen(b.maxX, b.maxY);
      const d = Math.hypot(Math.max(a.x - sx, 0, sx - z.x), Math.max(a.y - sy, 0, sy - z.y));
      if (d < bestD) { best = it.id; bestD = d; }
    }
    return best;
  }

  private hitItem(sx: number, sy: number): string | null {
    const w = this.toWorld(sx, sy);
    const tol = 4 / this.scale;
    const items = this.store.liveItems;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.type === 'shape' && it.shape === 'line') {
        if (distToLine(w, it) <= Math.max(it.height / 2, 0) + tol * 2 || ((it.tipStart || it.tipEnd) && this.polys(it).some((p) => pointInPoly(w, p)))) return it.id;
        continue;
      }
      const ps = this.polys(it);
      const box = polyAABB(ps);
      if (w.x < box.minX - tol || w.x > box.maxX + tol || w.y < box.minY - tol || w.y > box.maxY + tol) continue;
      if (ps.some((p) => pointInPoly(w, p))) return it.id;
      // small items: allow a few pixels of slop
      if ((box.maxX - box.minX) * this.scale < 14 || (box.maxY - box.minY) * this.scale < 14) return it.id;
    }
    return null;
  }

  private hitHandle(sx: number, sy: number, touch: boolean): Handle | null {
    const r = touch ? 20 : 10;
    let best: Handle | null = null, bd = Infinity;
    for (const h of this.handles) {
      const d = Math.hypot(h.x - sx, h.y - sy);
      if (d <= r && d < bd) { best = h; bd = d; }
    }
    return best;
  }

  private hitZone(sx: number, sy: number): RestrictedZone | null {
    const d = this.store.mapDraft;
    if (!d) return null;
    const w = this.toWorld(sx, sy);
    for (let i = d.zones.length - 1; i >= 0; i--) {
      const z = d.zones[i];
      if (pointInPoly(w, rectPoly(z.x, z.y, z.w, z.h, z.rotation))) return z;
    }
    return null;
  }

  // ------------------------------------------------------------------ pointer
  private onDown(e: PointerEvent) {
    this.canvas.focus({ preventScroll: true });
    this.stopGlide();
    const p = this.local(e);
    this.pointers.set(e.pointerId, { ...p, type: e.pointerType });
    this.canvas.setPointerCapture(e.pointerId);

    if (this.pointers.size === 2 && this.it.kind === 'rotate') {
      // turning with one finger: a second one anywhere snaps the angle, like Shift
      this.it.snap = true;
      this.doRotate(this.it.at, true);
      try { localStorage.setItem('np-snap-hint', '9'); } catch { /* private window */ }
      return;
    }
    if (this.pointers.size === 2) {
      // two fingers: pinch zoom + pan. Cancel whatever single-finger action started.
      this.cancelInteraction();
      const [a, b] = [...this.pointers.values()];
      this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, scale: this.scale, ox: this.ox, oy: this.oy };
      this.it = { kind: 'pinch' };
      return;
    }
    if (this.pointers.size > 2) return;

    const touch = e.pointerType === 'touch';
    if (e.button === 1 || this.spaceDown || (this.store.tool === 'pan' && e.button === 0)) {
      e.preventDefault();
      this.it = { kind: 'pan', sx: p.x, sy: p.y, ox: this.ox, oy: this.oy };
      this.updateCursor();
      return;
    }
    if (e.button !== 0) return;

    const s = this.store;
    // ---- manager map editing
    if (s.mode === 'mapEdit' && s.mapDraft) {
      const d = s.mapDraft;
      if (d.measuring) {
        const w = this.toWorld(p.x, p.y);
        if (!d.measuring.a || d.measuring.b) d.measuring = { a: w };
        else {
          d.measuring = { a: d.measuring.a, b: w };
          this.cb.onMeasured(Math.hypot(w.x - d.measuring.a!.x, w.y - d.measuring.a!.y));
        }
        s.requestDraw();
        return;
      }
      const h = this.hitHandle(p.x, p.y, touch);
      if (h?.kind === 'crop') { this.it = { kind: 'crop', dir: h.dir, crop0: { ...d.crop } }; return; }
      if (h?.kind === 'zone') {
        const z = d.zones.find((z) => z.id === h.zoneId);
        if (z) { this.it = { kind: 'zoneResize', zoneId: z.id, dir: h.dir, zone0: { ...z } }; return; }
      }
      const z = this.hitZone(p.x, p.y);
      if (z) {
        d.selectedZone = z.id;
        this.it = { kind: 'zoneMove', zoneId: z.id, startW: this.toWorld(p.x, p.y), zone0: { ...z } };
        s.emit();
        return;
      }
      d.selectedZone = null;
      s.emit();
      this.it = { kind: 'pan', sx: p.x, sy: p.y, ox: this.ox, oy: this.oy };
      return;
    }

    const tapeX = s.mode === 'normal' && this.hitTapeX(p, touch);
    if (tapeX) { s.setTapes(s.tapes.filter((t) => t.id !== tapeX)); return; }

    if (s.tool === 'measure') {
      // grab an end to adjust it, or start a new measurement
      const near = (e: { x: number; y: number }) => { const q = this.toScreen(e.x, e.y); return Math.hypot(q.x - p.x, q.y - p.y) < (touch ? 24 : 11); };
      const old = [...s.tapes].reverse().find((t) => near(t.a) || near(t.b));
      const fixed = old ? (near(old.b) ? old.a : old.b) : this.toWorld(p.x, p.y);
      this.it = { kind: 'tape', id: old?.id ?? uid(), isNew: !old, moved: false, start: p, fixed, last: p };
      return;
    }

    if (s.tool === 'fill') {
      const w = this.toWorld(p.x, p.y), b = s.fillBox, r = (touch ? 24 : 12) / this.scale;
      const corner = b && [b.minX, b.maxX].flatMap((x) => [b.minY, b.maxY].map((y) => ({ x, y }))).find((c) => Math.hypot(c.x - w.x, c.y - w.y) < r);
      if (b && corner) this.it = { kind: 'fill', fixed: { x: corner.x === b.minX ? b.maxX : b.minX, y: corner.y === b.minY ? b.maxY : b.minY }, start: p, was: b, exact: s.fillFixed };
      else if (b && w.x > b.minX && w.x < b.maxX && w.y > b.minY && w.y < b.maxY) this.it = { kind: 'fillMove', from: w, was: b, exact: s.fillFixed };
      else if (s.fillEdit) this.it = { kind: 'pan', sx: p.x, sy: p.y, ox: this.ox, oy: this.oy }; // changing a block never starts another one
      else this.it = { kind: 'fill', fixed: this.inRoom(w), start: p, was: b, exact: s.fillFixed };
      return;
    }

    // a finished measurement can be picked up by its label, even when furniture is underneath
    const label = s.mode === 'normal' && this.hitTapeLabel(p);
    if (label) { s.select([]); this.it = { kind: 'tapeMove', from: label, start: p, moved: false, last: p }; return; }

    // ---- handles on the current selection
    const h = this.hitHandle(p.x, p.y, touch);
    if (h && s.selection.length) {
      if (h.kind === 'rotate' && s.frame) {
        const f = s.frame;
        const w = this.toWorld(p.x, p.y);
        if (touch) {
          try {
            const seen = Number(localStorage.getItem('np-snap-hint') ?? 0);
            this.snapHint = seen < 3;
            if (this.snapHint) localStorage.setItem('np-snap-hint', String(seen + 1));
          } catch { this.snapHint = false; }
        }
        const orig = new Map(s.selectedItems.map((i) => [i.id, i]));
        const hs = this.toScreen(f.cx, f.cy);
        // label sits just above the selection and stays put while rotating
        const reach = (Math.hypot(f.w, f.h) / 2) * this.scale;
        this.it = { kind: 'rotate', pid: e.pointerId, at: p, touch, c: { x: f.cx, y: f.cy }, a0: Math.atan2(w.y - f.cy, w.x - f.cx), orig, frame: { ...f }, labelAt: { x: hs.x, y: Math.max(20, hs.y - reach - 24) } };
        return;
      }
      if (h.kind === 'resize') {
        const item = s.selectedItems[0];
        const sz = s.localSize(item);
        const def = s.resourceDraft;
        this.it = { kind: 'resize', dir: h.dir, item, w0: sz.w, h0: sz.h, draftW0: def?.width, draftH0: def?.height };
        return;
      }
      if (h.kind === 'lineEnd') {
        const item = s.selectedItems[0] as ShapeItem;
        this.it = { kind: 'lineEnd', end: h.end, item };
        return;
      }
      if (h.kind === 'lineBend') { this.it = { kind: 'lineBend', item: s.selectedItems[0] as ShapeItem }; return; }
    }

    // Locked items act like part of the floor: a click selects them, a drag starts a selection box.
    let under = this.hitItem(p.x, p.y);
    // a near miss with a finger still counts: a tap selects it, a drag moves it only if it was already selected
    const near = touch && !under && s.mode === 'normal' ? this.nearItem(p.x, p.y) : null;
    if (near && s.selection.includes(near)) under = near;
    const add = e.shiftKey || s.several;
    const tape = !under && !add && s.mode === 'normal' ? this.hitTape(p, touch) : null;
    if (tape) {
      s.select([]);
      this.it = tape.end ? { kind: 'tape', id: tape.t.id, isNew: false, moved: false, start: p, fixed: tape.end === 'a' ? tape.t.b : tape.t.a, last: p }
        : { kind: 'tapeMove', from: tape.t, start: p, moved: false, last: p };
      return;
    }
    const lockedId = under && s.itemById(under)?.locked ? under : undefined;
    const hitId = lockedId ? null : under;
    this.it = { kind: 'pending', sx: p.x, sy: p.y, hitId, lockedId, nearId: near ?? undefined, shift: add, touch, pointerType: e.pointerType };
    if (hitId) {
      const selected = s.selection.includes(hitId);
      if (add && s.mode === 'normal') {
        // toggle membership (whole group)
        const group = s.expandGroups([hitId]);
        // Already selected: only deselect if this turns out to be a click, so Shift+drag can move it.
        if (selected) this.it.toggleOff = group;
        else s.select([...this.unlockedSelection(), ...group]);
      } else if (!selected) s.select([hitId]);
      if (touch) {
        const it = this.it;
        it.longPress = window.setTimeout(() => {
          if (this.it === it) {
            this.it = { kind: 'none' };
            this.cb.onContextMenu(e.clientX, e.clientY, { item: true, at: this.toWorld(p.x, p.y) });
          }
        }, 550);
      }
    }
  }

  private onMove(e: PointerEvent) {
    const p = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { ...p, type: e.pointerType });
    this.ctrlDown = e.ctrlKey || e.metaKey;
    const it = this.it;
    const s = this.store;

    if (it.kind === 'pinch' && this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const pz = this.pinch;
      const ns = Math.min(this.maxScale, Math.max(this.minScale, pz.scale * (d / pz.d)));
      const wx = (pz.cx - pz.ox) / pz.scale, wy = (pz.cy - pz.oy) / pz.scale;
      this.scale = ns;
      this.ox = cx - wx * ns;
      this.oy = cy - wy * ns;
      this.viewChanged();
      return;
    }

    if (it.kind === 'rotate' && e.pointerId !== it.pid) return; // the finger that's only there to snap

    if (it.kind === 'none') {
      if (e.pointerType === 'mouse') this.updateHover(p.x, p.y);
      return;
    }

    if (it.kind === 'pending') {
      const moved = Math.hypot(p.x - it.sx, p.y - it.sy) > (it.touch ? 8 : 3);
      if (!moved) return;
      if (it.longPress) clearTimeout(it.longPress);
      if (it.hitId) this.startMove(it.sx, it.sy, e.altKey);
      else if (it.touch && !s.several) this.it = { kind: 'pan', sx: it.sx, sy: it.sy, ox: this.ox, oy: this.oy };
      else this.it = { kind: 'marquee', sx: it.sx, sy: it.sy, ex: p.x, ey: p.y, add: it.shift, base: it.shift ? this.unlockedSelection() : [] };
    }

    const cur = this.it;
    switch (cur.kind) {
      case 'pan':
        this.ox = cur.ox + (p.x - cur.sx);
        this.oy = cur.oy + (p.y - cur.sy);
        this.viewChanged();
        break;
      case 'marquee': {
        cur.ex = p.x; cur.ey = p.y;
        const a = this.toWorld(Math.min(cur.sx, cur.ex), Math.min(cur.sy, cur.ey));
        const b = this.toWorld(Math.max(cur.sx, cur.ex), Math.max(cur.sy, cur.ey));
        const rect = { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
        const hits = s.items.filter((i) => !i.locked && aabbOverlap(polyAABB(this.polys(i)), rect)).map((i) => i.id);
        const next = s.expandGroups([...new Set([...cur.base, ...hits])]);
        s.selection = next;
        s.frame = s.computeFrame();
        s.requestDraw();
        break;
      }
      case 'fill': {
        if (!s.fillDragging && Math.hypot(p.x - cur.start.x, p.y - cur.start.y) < 6) break;
        const w = this.inRoom(this.toWorld(p.x, p.y)), f = cur.fixed;
        s.fillDragging = true;
        s.fillFixed = null; // back to whatever fits
        s.fillBox = { minX: Math.min(f.x, w.x), minY: Math.min(f.y, w.y), maxX: Math.max(f.x, w.x), maxY: Math.max(f.y, w.y) };
        s.requestDraw();
        break;
      }
      case 'fillMove': {
        const w = this.toWorld(p.x, p.y), b = cur.was, k = s.bounds, stay = (d: number, lo: number, hi: number) => Math.min(Math.max(d, lo), hi);
        const dx = stay(w.x - cur.from.x, k.minX - b.minX, k.maxX - b.maxX), dy = stay(w.y - cur.from.y, k.minY - b.minY, k.maxY - b.maxY);
        s.fillDragging = true;
        s.moveFillBox({ minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy });
        s.requestDraw();
        break;
      }
      case 'tape': this.doTape(p, e); break;
      case 'tapeMove': this.doTapeMove(p, e); break;
      case 'move': this.doMove(p, e); break;
      case 'rotate': this.doRotate(p, e.ctrlKey || e.metaKey || e.shiftKey); break;
      case 'resize': this.doResize(p, e); break;
      case 'lineEnd': this.doLineEnd(p, e); break;
      case 'lineBend': this.doLineBend(p); break;
      case 'crop': this.doCrop(p, cur); break;
      case 'zoneMove': {
        const w = this.toWorld(p.x, p.y);
        const d = s.mapDraft!;
        d.zones = d.zones.map((z) => (z.id === cur.zoneId ? { ...z, x: cur.zone0.x + w.x - cur.startW.x, y: cur.zone0.y + w.y - cur.startW.y } : z));
        s.requestDraw();
        break;
      }
      case 'zoneResize': {
        const w = this.toWorld(p.x, p.y);
        const d = s.mapDraft!;
        const z0 = cur.zone0;
        const r = resizeRect({ cx: z0.x, cy: z0.y, w: z0.w, h: z0.h, angle: z0.rotation }, cur.dir, w, e.shiftKey, e.altKey, 4 / this.scale * 4);
        d.zones = d.zones.map((z) => (z.id === cur.zoneId ? { ...z, x: r.cx, y: r.cy, w: r.w, h: r.h } : z));
        s.requestDraw();
        break;
      }
    }
  }

  private onUp(e: PointerEvent, cancelled = false) {
    this.pointers.delete(e.pointerId);
    const it = this.it;
    const s = this.store;
    if (it.kind === 'pinch') {
      if (this.pointers.size === 0) { this.it = { kind: 'none' }; this.pinch = null; }
      return;
    }
    if (it.kind === 'rotate' && e.pointerId !== it.pid) {
      // fingers rarely lift together: keep the snapped angle for a moment
      it.snap = false;
      it.snapUntil = performance.now() + 300;
      return;
    }
    if (cancelled) { this.cancelInteraction(); return; }
    switch (it.kind) {
      case 'pending': {
        if (it.longPress) clearTimeout(it.longPress);
        if (it.toggleOff) s.select(s.selection.filter((id) => !it.toggleOff!.includes(id)));
        else if (it.nearId && !it.hitId && it.shift && !s.itemById(it.nearId)?.locked) s.select([...this.unlockedSelection(), ...s.expandGroups([it.nearId])]);
        else if (it.lockedId && !it.shift && s.mode === 'normal') s.select([it.lockedId]);
        else if (!it.hitId && !it.shift && s.mode === 'normal') s.select(it.nearId ? [it.nearId] : []);
        else if (it.hitId && !it.shift && s.selection.length > 1 && !s.selectionIsGroup) {
          // click on one item of a multi-selection selects just that item (or its group)
          s.select([it.hitId]);
        }
        // double-tap on touch to edit text
        if (it.touch && it.hitId) {
          const now = performance.now();
          if (this.lastTap.id === it.hitId && now - this.lastTap.t < 350) {
            const item = s.itemById(it.hitId);
            if (item?.type === 'text') this.cb.onEditText(item.id);
          }
          this.lastTap = { t: now, id: it.hitId };
        }
        break;
      }
      case 'marquee':
        s.emit();
        break;
      case 'tape':
      case 'tapeMove':
        this.finishTape();
        break;
      case 'fill':
      case 'fillMove':
        s.fillDragging = false;
        s.emit();
        break;
      case 'move':
      case 'rotate':
      case 'resize':
      case 'lineEnd':
      case 'lineBend': {
        if (s.transient) {
          const frame = s.frame;
          const t = s.transient;
          const copies = s.ghosts.map((g) => t.get(g.id) ?? g);
          s.commit([...s.items.map((i) => t.get(i.id) ?? i), ...copies]);
          if ((it.kind === 'move' || it.kind === 'rotate') && frame) { s.frame = frame; s.emit(); }
        }
        if (it.kind === 'resize' && s.resourceDraft) s.emit();
        if (it.kind === 'rotate' && this.rotLabel) this.rotLabel.t = performance.now();
        this.guides = [];
        this.measures = [];
        break;
      }
      case 'crop':
      case 'zoneMove':
      case 'zoneResize':
        s.emit();
        break;
    }
    this.it = { kind: 'none' };
    this.updateCursor();
    this.schedule();
  }

  private cancelInteraction() {
    const it = this.it;
    if (it.kind === 'pending' && it.longPress) clearTimeout(it.longPress);
    if (this.store.transient) {
      this.store.transient = null;
      this.store.ghosts = [];
      if (it.kind === 'move' && it.before) this.store.selection = it.before;
      this.store.frame = this.store.computeFrame();
      this.store.recomputeConflicts();
    }
    if (it.kind === 'fill' || it.kind === 'fillMove') {
      this.store.fillDragging = false;
      this.store.fillBox = it.was;
      this.store.fillFixed = it.exact;
      this.store.requestDraw();
    }
    this.guides = [];
    this.measures = [];
    this.tape = null;
    this.rotLabel = null;
    this.it = { kind: 'none' };
    this.schedule();
  }

  private inRoom(w: Pt): Pt {
    const b = this.store.bounds;
    return { x: Math.min(b.maxX, Math.max(b.minX, w.x)), y: Math.min(b.maxY, Math.max(b.minY, w.y)) };
  }

  private unlockedSelection() { return this.store.selectedItems.filter((i) => !i.locked).map((i) => i.id); }

  private startMove(sx: number, sy: number, copy = false) {
    const s = this.store;
    const before = copy ? [...s.selection] : undefined;
    const copies = copy ? s.startCopyDrag() : null;
    if (copy && !copies) { this.it = { kind: 'none' }; return; }
    if (copy) this.canvas.style.cursor = 'copy';
    const sel = new Set(s.selection);
    const orig = new Map((copies ?? s.selectedItems.filter((i) => !i.locked)).map((i) => [i.id, i]));
    const box = unionAABB([...orig.values()].map((i) => polyAABB(this.polys(i))));
    const others = s.items.filter((i) => !sel.has(i.id)).map((i) => polyAABB(this.polys(i)));
    this.it = { kind: 'move', startW: this.toWorld(sx, sy), orig, box, others, memo: {}, frame: s.frame ? { ...s.frame } : null, before };
  }

  private doMove(p: { x: number; y: number }, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const it = this.it as Extract<Interaction, { kind: 'move' }>;
    const s = this.store;
    const w = this.toWorld(p.x, p.y);
    let dx = w.x - it.startW.x, dy = w.y - it.startW.y;
    it.last = p;
    // Shift: move in a perfectly straight line, whichever way you have dragged further
    const lock = e.shiftKey ? (Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y') : undefined;
    if (lock === 'x') dy = 0;
    if (lock === 'y') dx = 0;
    this.guides = [];
    this.measures = [];
    if (s.snapEnabled && !(e.ctrlKey || e.metaKey)) {
      const box = { minX: it.box.minX + dx, minY: it.box.minY + dy, maxX: it.box.maxX + dx, maxY: it.box.maxY + dy };
      const r = snapMove(box, it.others, this.scale, s.ppf, it.memo, lock, s.tapes);
      it.memo = r.memo;
      dx += r.dx; dy += r.dy;
      this.guides = r.guides;
      this.measures = r.measures;
    } else it.memo = {};
    const t = new Map<string, DiagramItem>();
    if (s.builtIns?.floor) {
      const back = s.inside([...it.orig.values()].filter(isBuiltIn).map((o) => ({ ...o, x: o.x + dx, y: o.y + dy })));
      if (back.dx || back.dy) { this.guides = []; this.measures = []; }
      dx += back.dx; dy += back.dy;
    }
    for (const [id, o] of it.orig) t.set(id, { ...o, x: o.x + dx, y: o.y + dy });
    s.transient = t;
    if (it.frame) s.frame = { ...it.frame, cx: it.frame.cx + dx, cy: it.frame.cy + dy };
    this.liveConflicts();
    this.schedule();
  }

  /** Where a tape end wants to be: another tape's end or middle, or a piece's center. */
  private tapePoint(w: Pt, skip?: string): Pt | null {
    const s = this.store, r = TAPE_SNAP / this.scale;
    let best: Pt | null = null, d = r;
    const tryAt = (q: Pt) => { const k = Math.hypot(q.x - w.x, q.y - w.y); if (k < d) { d = k; best = { x: q.x, y: q.y }; } };
    for (const t of s.tapes) if (t.id !== skip) { tryAt(t.a); tryAt(t.b); tryAt({ x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }); }
    for (const it of s.items) tryAt(it);
    return best;
  }

  /** Slide a point along x or y onto the nearest wall edge on the map, or the edge of a piece. */
  private tapeEdge(w: Pt, axis: 'x' | 'y'): Pt {
    const s = this.store, r = TAPE_SNAP / this.scale, other = axis === 'x' ? 'y' : 'x';
    let best = w[axis], d = r;
    const tryAt = (v: number) => { const k = Math.abs(v - w[axis]); if (k < d) { d = k; best = v; } };
    for (const it of s.items) {
      const b = s.aabb(it);
      const [lo, hi, plo, phi] = axis === 'x' ? [b.minX, b.maxX, b.minY, b.maxY] : [b.minY, b.maxY, b.minX, b.maxX];
      if (w[other] > plo && w[other] < phi) { tryAt(lo); tryAt(hi); }
    }
    this.mapEdges(w, axis, r).forEach(tryAt);
    return axis === 'x' ? { x: best, y: w.y } : { x: w.x, y: best };
  }

  /** Dark/light edges in the map picture along a short line through `w`, in map px. */
  private mapEdges(w: Pt, axis: 'x' | 'y', r: number): number[] {
    const m = this.store.map, img = this.image;
    if (!img || !m.imgW) return [];
    const n = Math.ceil(r) + 2, len = n * 2 + 1;
    const x0 = Math.floor(w.x) - (axis === 'x' ? n : 0), y0 = Math.floor(w.y) - (axis === 'y' ? n : 0);
    const cw = axis === 'x' ? len : 1, ch = axis === 'x' ? 1 : len;
    const c = this.probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    c.canvas.width = cw; c.canvas.height = ch;
    c.fillStyle = '#fff';
    c.fillRect(0, 0, cw, ch);
    c.drawImage(img, -x0, -y0, m.imgW, m.imgH);
    const px = c.getImageData(0, 0, cw, ch).data;
    const lum = Array.from({ length: len }, (_, i) => px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11);
    const step = lum.map((_, i) => (i && i < len - 1 ? Math.abs(lum[i + 1] - lum[i - 1]) : 0));
    const start = axis === 'x' ? x0 : y0;
    return step.flatMap((v, i) => (v > 70 && v >= step[i - 1] && v > step[i + 1] ? [start + i + 0.5] : []));
  }

  private doTape(p: Pt, e: { shiftKey: boolean; ctrlKey?: boolean; metaKey?: boolean }) {
    const it = this.it as Extract<Interaction, { kind: 'tape' }>;
    const snap = this.store.snapEnabled && !(e.ctrlKey || e.metaKey);
    it.last = p;
    if (!it.moved && Math.hypot(p.x - it.start.x, p.y - it.start.y) < 4) return; // still just a click
    it.moved = true;
    let a = it.fixed, b = this.toWorld(p.x, p.y);
    if (snap && it.isNew) a = this.tapePoint(a, it.id) ?? a;
    const aOnPoint = a !== it.fixed;
    const to = snap && !e.shiftKey ? this.tapePoint(b, it.id) : null;
    if (to) b = to;
    else {
      // Level or upright: always with Shift, and by itself when the hand is nearly there
      const dx = b.x - a.x, dy = b.y - a.y, long = Math.hypot(dx, dy) * this.scale > 30;
      const off = Math.min(Math.abs(dx), Math.abs(dy)) / (Math.max(Math.abs(dx), Math.abs(dy)) || 1);
      if (e.shiftKey || (snap && long && off < 0.07)) {
        const axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
        b = axis === 'x' ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
        if (snap && long) {
          b = this.tapeEdge(b, axis);
          if (it.isNew && !aOnPoint) a = this.tapeEdge(a, axis);
        }
      }
    }
    this.tape = { id: it.id, a, b };
    this.schedule();
  }

  /** Slide a whole measurement around: same length, same angle. Shift keeps it going straight. */
  private doTapeMove(p: Pt, e: { shiftKey: boolean; ctrlKey?: boolean; metaKey?: boolean }) {
    const it = this.it as Extract<Interaction, { kind: 'tapeMove' }>;
    it.last = p;
    if (!it.moved && Math.hypot(p.x - it.start.x, p.y - it.start.y) < 4) return;
    it.moved = true;
    const { a, b } = it.from;
    let dx = (p.x - it.start.x) / this.scale, dy = (p.y - it.start.y) / this.scale;
    if (e.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
    else if (this.store.snapEnabled && !(e.ctrlKey || e.metaKey)) {
      // its middle or an end lands on the center of a piece, or on another measurement
      for (const q of [{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, a, b]) {
        const to = this.tapePoint({ x: q.x + dx, y: q.y + dy }, it.from.id);
        if (to) { dx = to.x - q.x; dy = to.y - q.y; break; }
      }
    }
    this.tape = { id: it.from.id, a: { x: a.x + dx, y: a.y + dy }, b: { x: b.x + dx, y: b.y + dy } };
    this.schedule();
  }

  private hitTapeLabel(p: Pt): Tape | undefined {
    const hit = this.tapeButtons.find(({ label: l }) => Math.abs(p.x - l.x) < l.w / 2 + 2 && Math.abs(p.y - l.y) < l.h / 2 + 4);
    return hit && this.store.tapes.find((t) => t.id === hit.id);
  }

  /** The measurement line under this point, and which end if it's right at one. */
  private hitTape(p: Pt, touch: boolean): { t: Tape; end?: 'a' | 'b' } | null {
    const w = this.toWorld(p.x, p.y);
    for (const t of [...this.store.tapes].reverse()) {
      if (distToSegment(w, t.a, t.b) * this.scale > (touch ? 18 : 9)) continue;
      const reach = Math.min(touch ? 22 : 10, (Math.hypot(t.a.x - t.b.x, t.a.y - t.b.y) * this.scale) / 4); // leave the middle free on short ones
      const at = (e: Pt) => Math.hypot(e.x - w.x, e.y - w.y) * this.scale < reach;
      return { t, end: at(t.a) ? 'a' : at(t.b) ? 'b' : undefined };
    }
    return null;
  }

  private finishTape() {
    const t = this.tape, s = this.store;
    this.tape = null;
    if (!t || Math.hypot(t.a.x - t.b.x, t.a.y - t.b.y) * this.scale < 4) return;
    s.setTapes(s.tapes.some((x) => x.id === t.id) ? s.tapes.map((x) => (x.id === t.id ? t : x)) : [...s.tapes, t]);
  }

  private hitTapeX(p: Pt, touch: boolean) {
    return this.tapeButtons.find((b) => Math.hypot(b.x - p.x, b.y - p.y) < (touch ? 20 : 12))?.id;
  }

  /** The box being filled, with its size on top and grips in the corners. */
  private drawFill(ctx: CanvasRenderingContext2D) {
    const s = this.store, b = s.fillBox;
    if (!b || s.tool !== 'fill' || s.mode !== 'normal') return;
    if (s.fillLine) {
      const p = this.toScreen(s.fillLine.a.x, s.fillLine.a.y), q = this.toScreen(s.fillLine.b.x, s.fillLine.b.y);
      ctx.strokeStyle = '#e8497a';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    }
    const a = this.toScreen(b.minX, b.minY), z = this.toScreen(b.maxX, b.maxY);
    ctx.fillStyle = 'rgba(47,124,246,0.07)';
    ctx.fillRect(a.x, a.y, z.x - a.x, z.y - a.y);
    ctx.strokeStyle = '#2f7cf6';
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 5]);
    ctx.strokeRect(a.x, a.y, z.x - a.x, z.y - a.y);
    ctx.setLineDash([]);
    ctx.fillStyle = '#fff';
    for (const x of [a.x, z.x]) for (const y of [a.y, z.y]) { ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    const size = `${fmtFeet((b.maxX - b.minX) / s.ppf)} × ${fmtFeet((b.maxY - b.minY) / s.ppf)}`;
    this.pill(ctx, s.fillText ? `${s.fillText} · ${size}` : size, (a.x + z.x) / 2, a.y > 46 ? a.y - 22 : a.y + 22, '#2f7cf6', 14);
  }

  /** Gaps between tables that are too small to walk through. Never part of the setup sheet. */
  private drawTight(ctx: CanvasRenderingContext2D) {
    const s = this.store;
    if (s.mode !== 'normal') return;
    const spots = s.tightSpots;
    ctx.lineCap = 'round';
    for (const t of spots) {
      const a = this.toScreen(t.a.x, t.a.y), b = this.toScreen(t.b.x, t.b.y);
      for (const [w, c] of [[7, 'rgba(255,255,255,0.9)'], [4, TIGHT]] as [number, string][]) {
        ctx.strokeStyle = c;
        ctx.lineWidth = w;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }
    ctx.lineCap = 'butt';
    for (const t of spots) {
      const a = this.toScreen(t.a.x, t.a.y), b = this.toScreen(t.b.x, t.b.y);
      // zoomed far out with a full room, the numbers would cover everything
      if (spots.length > 12 && Math.hypot(a.x - b.x, a.y - b.y) < 24) continue;
      this.pill(ctx, fmtFeet(t.feet), (a.x + b.x) / 2, (a.y + b.y) / 2, TIGHT, 12);
    }
  }

  /** A small colored label centered on a point, kept on screen. */
  private pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, px: number) {
    ctx.font = `700 ${px}px ${FONT}`;
    const w = ctx.measureText(text).width + px, h = px + 9;
    const cx = Math.min(Math.max(x, w / 2 + 6), this.vw - w / 2 - 6);
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.5;
    roundRect(ctx, cx - w / 2, y - h / 2, w, h, h / 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, y + 1);
  }

  private drawTapes(ctx: CanvasRenderingContext2D) {
    this.tapeButtons = [];
    if (this.store.mode !== 'normal') return;
    for (const t of this.store.tapes) if (t.id !== this.tape?.id) this.drawTape(ctx, t, true);
    if (this.tape) this.drawTape(ctx, this.tape, this.it.kind === 'tapeMove');
  }

  private drawTape(ctx: CanvasRenderingContext2D, t: Tape, done: boolean) {
    const a = this.toScreen(t.a.x, t.a.y), b = this.toScreen(t.b.x, t.b.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const len = Math.hypot(a.x - b.x, a.y - b.y);
    const color = '#d6336c';
    ctx.lineCap = 'round';
    for (const [w, c] of [[6, 'rgba(255,255,255,0.9)'], [2.5, color]] as [number, string][]) {
      ctx.strokeStyle = c;
      ctx.lineWidth = w;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.lineCap = 'butt';
    const r = this.store.tool === 'measure' ? 6 : 4;
    ctx.fillStyle = '#fff';
    for (const e of [a, b]) { ctx.beginPath(); ctx.arc(e.x, e.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    if (len > 40) { // the middle, to line things up with
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(mid.x, mid.y - 7); ctx.lineTo(mid.x + 7, mid.y); ctx.lineTo(mid.x, mid.y + 7); ctx.lineTo(mid.x - 7, mid.y); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // label beside the middle, so the middle stays visible
    const text = fmtFeet(Math.hypot(t.a.x - t.b.x, t.a.y - t.b.y) / this.store.ppf);
    ctx.font = `700 15px ${FONT}`;
    const tw = ctx.measureText(text).width, w = tw + (done ? 44 : 20), h = 28;
    const n = len ? { x: (a.y - b.y) / len, y: (b.x - a.x) / len } : { x: 0, y: -1 };
    const flip = n.y > 0.01 || (Math.abs(n.y) <= 0.01 && n.x < 0) ? -1 : 1; // above a level tape, right of an upright one
    const away = 12 + (Math.abs(n.x) * w + Math.abs(n.y) * h) / 2;
    const x = mid.x + n.x * flip * away, y = mid.y + n.y * flip * away;
    ctx.fillStyle = color;
    roundRect(ctx, x - w / 2, y - h / 2, w, h, 8);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x - w / 2 + 10, y + 1);
    if (!done) return;
    const bx = x + w / 2 - 15;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(bx - 4, y - 4); ctx.lineTo(bx + 4, y + 4); ctx.moveTo(bx + 4, y - 4); ctx.lineTo(bx - 4, y + 4); ctx.stroke();
    this.tapeButtons.push({ id: t.id, x: bx, y, label: { x, y, w, h } });
  }

  private doRotate(p: { x: number; y: number }, snapKey: boolean) {
    const it = this.it as Extract<Interaction, { kind: 'rotate' }>;
    it.at = p;
    const s = this.store;
    const w = this.toWorld(p.x, p.y);
    let delta = (Math.atan2(w.y - it.c.y, w.x - it.c.x) - it.a0) / DEG;
    const single = it.orig.size === 1 ? [...it.orig.values()][0] : null;
    const base = single ? single.rotation : it.frame.angle;
    if (snapKey || it.snap || performance.now() < (it.snapUntil ?? 0)) delta = Math.round((base + delta) / 15) * 15 - base;
    const t = new Map<string, DiagramItem>();
    for (const [id, o] of it.orig) {
      const r = rotatePt(o.x - it.c.x, o.y - it.c.y, delta);
      t.set(id, { ...o, x: it.c.x + r.x, y: it.c.y + r.y, rotation: norm(o.rotation + delta) });
    }
    const back = s.inside([...t.values()]);
    if (back.dx || back.dy) for (const i of back.items) t.set(i.id, i);
    s.transient = t;
    s.frame = { ...it.frame, cx: it.frame.cx + back.dx, cy: it.frame.cy + back.dy, angle: norm(it.frame.angle + delta) };
    const shown = Math.round(norm(base + delta)) % 360;
    this.rotLabel = { text: `${shown}°`, x: it.labelAt.x, y: it.labelAt.y, t: 0, hint: it.touch && !it.snap && this.snapHint };
    this.liveConflicts();
    this.schedule();
  }

  private doResize(p: { x: number; y: number }, e: PointerEvent) {
    const it = this.it as Extract<Interaction, { kind: 'resize' }>;
    const s = this.store;
    const w = this.toWorld(p.x, p.y);
    const o = it.item;
    const minSize = 6 / this.scale;
    if (o.type === 'text') {
      // corner drag scales the font size, anchored at the opposite corner
      const [, sx, sy] = DIRS.find((d) => d[0] === it.dir)!;
      const anchorL = { x: (-sx * it.w0) / 2, y: (-sy * it.h0) / 2 };
      const anchor = rotatePt(anchorL.x, anchorL.y, o.rotation);
      const ax = o.x + anchor.x, ay = o.y + anchor.y;
      const d0 = Math.hypot(it.w0, it.h0);
      const d1 = Math.hypot(w.x - ax, w.y - ay);
      const k = Math.max(0.1, d1 / d0);
      const fontSize = Math.max(2, (o as TextItem).fontSize * k);
      const kk = fontSize / (o as TextItem).fontSize;
      const c = rotatePt((sx * it.w0 * kk) / 2, (sy * it.h0 * kk) / 2, o.rotation);
      s.transient = new Map([[o.id, { ...o, fontSize, x: ax + c.x, y: ay + c.y } as TextItem]]);
    } else {
      const r = resizeRect({ cx: o.x, cy: o.y, w: it.w0, h: it.h0, angle: o.rotation }, it.dir, w, e.shiftKey, e.altKey, minSize);
      if (o.type === 'shape') {
        s.transient = new Map([[o.id, { ...o, x: r.cx, y: r.cy, width: r.w, height: r.h }]]);
      } else if (o.type === 'resource' && s.resourceDraft && it.draftW0 && it.draftH0) {
        // manager calibration: resize the resource definition itself
        const ppf = s.ppf;
        s.resourceDraft = { ...s.resourceDraft, width: round2(r.w / ppf), height: round2(r.h / ppf) };
        s.transient = new Map([[o.id, { ...o, x: r.cx, y: r.cy }]]);
        this.resizeListener?.();
      }
    }
    s.frame = s.computeFrame();
    this.liveConflicts();
    this.schedule();
  }
  resizeListener: (() => void) | null = null;

  private doLineEnd(p: { x: number; y: number }, e: PointerEvent) {
    const it = this.it as Extract<Interaction, { kind: 'lineEnd' }>;
    const s = this.store;
    let w = this.toWorld(p.x, p.y);
    const ends = lineEndpoints(it.item);
    const fixed = ends[it.end === 0 ? 1 : 0];
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      const ang = Math.round(Math.atan2(w.y - fixed.y, w.x - fixed.x) / (15 * DEG)) * 15 * DEG;
      const len = Math.hypot(w.x - fixed.x, w.y - fixed.y);
      w = { x: fixed.x + Math.cos(ang) * len, y: fixed.y + Math.sin(ang) * len };
    }
    const a = it.end === 0 ? w : fixed, b = it.end === 0 ? fixed : w;
    const len = Math.max(2 / this.scale, Math.hypot(b.x - a.x, b.y - a.y));
    const rot = norm(Math.atan2(b.y - a.y, b.x - a.x) / DEG);
    const k = len / it.item.width; // a curve keeps its form
    const bend = it.item.bendX != null ? { bendX: it.item.bendX * k, bendY: (it.item.bendY ?? 0) * k } : {};
    s.transient = new Map([[it.item.id, { ...it.item, ...bend, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: len, rotation: rot }]]);
    s.frame = s.computeFrame();
    this.schedule();
  }

  /** Pull the middle of a line to curve it. Near the straight line it snaps back to straight. */
  private doLineBend(p: { x: number; y: number }) {
    const { item } = this.it as Extract<Interaction, { kind: 'lineBend' }>;
    const s = this.store, w = this.toWorld(p.x, p.y);
    const at = rotatePt(w.x - item.x, w.y - item.y, -item.rotation);
    const straight = Math.abs(at.y) * this.scale < 7;
    const side = Math.abs(at.x) * this.scale < 7 ? 0 : Math.max(-item.width * 0.6, Math.min(item.width * 0.6, at.x));
    s.transient = new Map([[item.id, { ...item, bendX: straight ? undefined : side, bendY: straight ? undefined : at.y }]]);
    s.frame = s.computeFrame();
    this.schedule();
  }

  private doCrop(p: { x: number; y: number }, it: Extract<Interaction, { kind: 'crop' }>) {
    const s = this.store;
    const d = s.mapDraft!;
    const w = this.toWorld(p.x, p.y);
    const m = s.map;
    const c = it.crop0;
    let x1 = c.x, y1 = c.y, x2 = c.x + c.w, y2 = c.y + c.h;
    const min = 20;
    if (it.dir.includes('w')) x1 = Math.min(x2 - min, Math.max(0, w.x));
    if (it.dir.includes('e')) x2 = Math.max(x1 + min, Math.min(m.imgW, w.x));
    if (it.dir.includes('n')) y1 = Math.min(y2 - min, Math.max(0, w.y));
    if (it.dir.includes('s')) y2 = Math.max(y1 + min, Math.min(m.imgH, w.y));
    d.crop = { x: Math.round(x1), y: Math.round(y1), w: Math.round(x2 - x1), h: Math.round(y2 - y1) };
    this.mapDirty = true;
    s.requestDraw();
  }

  private liveConflicts() {
    // full check is fast enough thanks to the spatial grid; keeps red highlights live while dragging
    this.store.recomputeConflicts();
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    this.stopGlide();
    const p = this.local(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dy = e.deltaY * unit;
    const k = e.ctrlKey ? 0.012 : 0.0018; // trackpad pinch sends ctrlKey + small deltas
    this.zoomAt(Math.exp(-dy * k), p.x, p.y);
  }

  private onContextMenu(e: MouseEvent) {
    e.preventDefault();
    if (this.store.mode !== 'normal') return;
    const p = this.local(e);
    const id = this.hitItem(p.x, p.y);
    if (id && !this.store.selection.includes(id)) this.store.select([id]);
    const w = this.toWorld(p.x, p.y);
    const tapeId = id ? undefined : this.store.tapes.find((t) => distToSegment(w, t.a, t.b) * this.scale < 9)?.id;
    if (!id) this.store.select([]);
    this.cb.onContextMenu(e.clientX, e.clientY, { item: !!id, at: w, tapeId });
  }

  private onDblClick(e: MouseEvent) {
    const p = this.local(e);
    const id = this.hitItem(p.x, p.y);
    const item = id ? this.store.itemById(id) : null;
    if (item?.type === 'text' && !item.locked && this.store.mode === 'normal') {
      this.store.select([item.id]);
      this.cb.onEditText(item.id);
    }
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    this.ctrlDown = e.ctrlKey || e.metaKey;
    // pressing or releasing Shift mid-drag straightens or frees the move right away
    if (e.key === 'Shift' && this.it.kind === 'move' && this.it.last) this.doMove(this.it.last, e);
    if (e.key === 'Shift' && this.it.kind === 'tape') this.doTape(this.it.last, e);
    if (e.key === 'Shift' && this.it.kind === 'tapeMove') this.doTapeMove(this.it.last, e);
    if (e.key === 'Alt' && this.it.kind !== 'none') e.preventDefault(); // keep Alt+drag from opening the browser menu
    if (e.code === 'Space') {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable || t.tagName === 'BUTTON' || t.tagName === 'SELECT')) return;
      e.preventDefault();
      if (this.spaceDown !== down) { this.spaceDown = down; this.updateCursor(); }
    }
  }

  private updateHover(sx: number, sy: number) {
    const h = this.hitHandle(sx, sy, false);
    let cursor = 'default';
    let hover: string | null = null;
    if (this.spaceDown || this.store.tool === 'pan') cursor = 'grab';
    else if (this.store.mode === 'mapEdit') {
      if (this.store.mapDraft?.measuring) cursor = 'crosshair';
      else if (h && (h.kind === 'crop' || h.kind === 'zone')) cursor = CURSORS[h.dir];
      else if (this.hitZone(sx, sy)) cursor = 'move';
      else cursor = 'grab';
    } else if (this.store.mode === 'normal' && this.hitTapeX({ x: sx, y: sy }, false)) cursor = 'pointer';
    else if (this.store.mode === 'normal' && this.hitTapeLabel({ x: sx, y: sy })) cursor = 'move';
    else if (this.store.tool === 'measure') cursor = 'crosshair';
    else if (this.store.tool === 'fill') {
      const b = this.store.fillBox, w = this.toWorld(sx, sy), r = 12 / this.scale;
      const nx = b && (Math.abs(w.x - b.minX) < r ? 'w' : Math.abs(w.x - b.maxX) < r ? 'e' : ''), ny = b && (Math.abs(w.y - b.minY) < r ? 'n' : Math.abs(w.y - b.maxY) < r ? 's' : '');
      cursor = nx && ny ? CURSORS[(ny + nx) as Dir] : b && w.x > b.minX && w.x < b.maxX && w.y > b.minY && w.y < b.maxY ? 'move' : 'crosshair';
    }
    else if (h) {
      cursor = h.kind === 'rotate' ? 'grab' : h.kind === 'resize' ? rotatedCursor(h.dir, this.store.frame?.angle ?? 0) : 'crosshair';
    } else {
      hover = this.hitItem(sx, sy);
      if (hover) cursor = this.store.itemById(hover)?.locked ? 'pointer' : 'move';
      else if (this.store.mode === 'normal') { const t = this.hitTape({ x: sx, y: sy }, false); if (t) cursor = t.end ? 'crosshair' : 'move'; }
    }
    if (hover !== this.hoverId) { this.hoverId = hover; this.schedule(); }
    this.canvas.style.cursor = cursor;
  }

  private updateCursor() {
    const it = this.it;
    this.canvas.style.cursor = it.kind === 'pan' ? 'grabbing' : this.spaceDown || this.store.tool === 'pan' ? 'grab' : this.store.tool === 'measure' || this.store.tool === 'fill' ? 'crosshair' : 'default';
  }

  // ------------------------------------------------------------------ drawing
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  // ---- items slide to their new place after undo, line up, turn, paste…
  // (never while something is being dragged: then they must stick to the pointer)
  private seen: Map<string, Pose> | null = null; // where each item was last asked to be
  private slides = new Map<string, { from: Pose; t0: number }>();
  private frameNow: EditorStore['frame'] = null;
  private frameSlide: { from: NonNullable<EditorStore['frame']>; sel: string; t0: number } | null = null;
  private frameSeen: { f: NonNullable<EditorStore['frame']>; sel: string } | null = null;

  private slideItems(items: DiagramItem[]): DiagramItem[] {
    const now = performance.now();
    const still = this.it.kind !== 'none' || this.store.mode !== 'normal' || reducedMotion();
    if (still) this.slides.clear();
    const seen = new Map<string, Pose>();
    const out = items.map((i) => {
      const to = { x: i.x, y: i.y, rotation: i.rotation }, was = this.seen?.get(i.id);
      seen.set(i.id, to);
      if (still || !this.seen) return i;
      const s = this.slides.get(i.id);
      if (!was) this.slides.set(i.id, { from: { ...to, grow: 0.8 }, t0: now }); // new: grows into place
      else if (!samePose(was, to)) this.slides.set(i.id, { from: s ? between(s.from, was, easeOut((now - s.t0) / SLIDE_MS)) : was, t0: now });
      const mv = this.slides.get(i.id);
      if (!mv) return i;
      if (now - mv.t0 >= SLIDE_MS) { this.slides.delete(i.id); return i; }
      const p = between(mv.from, to, easeOut((now - mv.t0) / SLIDE_MS));
      return Object.assign({}, i, p);
    });
    this.seen = seen;
    for (const id of this.slides.keys()) if (!seen.has(id)) this.slides.delete(id);

    // the blue selection box travels with them
    const f = this.store.frame, sel = this.store.selection.join();
    const old = this.frameSeen;
    this.frameSeen = f && { f, sel };
    if (!f || !old || old.sel !== sel || !this.slides.size) this.frameSlide = null;
    else if (!samePose(poseOf(old.f), poseOf(f))) this.frameSlide = { from: this.frameNow ?? old.f, sel, t0: now };
    this.frameNow = f;
    if (f && this.frameSlide) {
      const e = easeOut((now - this.frameSlide.t0) / SLIDE_MS), g = this.frameSlide.from, p = between(poseOf(g), poseOf(f), e);
      this.frameNow = { cx: p.x, cy: p.y, angle: p.rotation, w: g.w + (f.w - g.w) * e, h: g.h + (f.h - g.h) * e };
    }
    if (this.slides.size) this.schedule();
    return out;
  }

  private draw() {
    if (!this.vw) return;
    if (this.mapDirty) { this.drawMap(); this.mapDirty = false; }
    const ctx = this.ctx;
    const s = this.store;
    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr * this.scale, 0, 0, dpr * this.scale, dpr * this.ox, dpr * this.oy);
    ctx.imageSmoothingEnabled = true;

    const items = this.slideItems(s.liveItems);
    const tl = this.toWorld(-50, -50), br = this.toWorld(this.vw + 50, this.vh + 50);
    const view = { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y };
    const mapEdit = s.mode === 'mapEdit';
    if (mapEdit) ctx.globalAlpha = 0.35;
    for (const it of items) {
      if (it.id === this.editing || !aabbOverlap(polyAABB(this.polys(it)), view)) continue; // offscreen culling
      const grow = (it as { grow?: number }).grow ?? 1;
      if (grow !== 1) {
        ctx.save();
        ctx.translate(it.x * (1 - grow), it.y * (1 - grow));
        ctx.scale(grow, grow);
      }
      drawItem(ctx, it, s.lookup, s.ppf, { scale: this.scale, conflict: s.conflicts.has(it.id) });
      if (grow !== 1) ctx.restore();
    }
    ctx.globalAlpha = 1;
    if (s.fillPreview.length && s.mode === 'normal') {
      ctx.globalAlpha = 0.72;
      for (const it of s.fillPreview) if (aabbOverlap(polyAABB(this.polys(it)), view)) drawItem(ctx, it, s.lookup, s.ppf, { scale: this.scale });
      ctx.globalAlpha = 1;
    }

    if (mapEdit) this.drawMapEditOverlay(ctx);

    // ---- screen-space overlay
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.handles = mapEdit ? [...this.pendingHandles] : [];
    if (!mapEdit && !this.editing) this.drawSelection(ctx, items);
    this.drawGuides(ctx);
    const it = this.it;
    if (it.kind === 'marquee') {
      const x = Math.min(it.sx, it.ex), y = Math.min(it.sy, it.ey);
      ctx.fillStyle = 'rgba(47,124,246,0.08)';
      ctx.fillRect(x, y, Math.abs(it.ex - it.sx), Math.abs(it.ey - it.sy));
      ctx.strokeStyle = '#2f7cf6';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x + 0.5, y + 0.5, Math.abs(it.ex - it.sx), Math.abs(it.ey - it.sy));
      ctx.setLineDash([]);
    }
    this.drawPulse(ctx);
    this.drawRotLabel(ctx);
    this.drawTight(ctx);
    this.drawTapes(ctx);
    this.drawFill(ctx);
    this.overlayListener?.(this.selectionBox());
  }

  /** Two soft rings around the selection: "here it is". */
  pulse() { this.pulseAt = performance.now(); this.schedule(); }
  private pulseAt = 0;
  private drawPulse(ctx: CanvasRenderingContext2D) {
    const f = this.frameNow, t = (performance.now() - this.pulseAt) / 650;
    if (!f || t >= 2 || reducedMotion()) return;
    const k = t % 1, grow = 4 + 26 * easeOut(k);
    const c = this.toScreen(f.cx, f.cy), w = f.w * this.scale + grow * 2, h = f.h * this.scale + grow * 2;
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(f.angle * DEG);
    ctx.globalAlpha = 1 - k;
    ctx.strokeStyle = '#2f7cf6';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(12, grow));
    ctx.stroke();
    ctx.restore();
    this.schedule();
  }

  /** Called after every redraw with the selection's box on screen (null = nothing to attach a toolbar to). */
  overlayListener: ((box: AABB | null) => void) | null = null;

  private selectionBox(): AABB | null {
    const s = this.store, f = this.frameNow;
    if (!f || !s.selection.length || s.mode !== 'normal' || (this.it.kind !== 'none' && this.it.kind !== 'pending')) return null;
    const pts = rectPoly(f.cx, f.cy, f.w, f.h, f.angle).map((p) => this.toScreen(p.x, p.y));
    // keep clear of the rotate handle too, whichever side it is on
    for (const h of this.handles) if (h.kind === 'rotate') pts.push({ x: h.x, y: h.y - 16 }, { x: h.x, y: h.y + 16 });
    return polyAABB([pts]);
  }

  private drawMap() {
    const ctx = this.mctx;
    const s = this.store;
    const dpr = this.dpr;
    const bg = getComputedStyle(this.host).getPropertyValue('--canvas-bg').trim() || '#e9e7e1';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.mapCanvas.width, this.mapCanvas.height);
    const m = s.map;
    if (!m.imgW) return;
    ctx.setTransform(dpr * this.scale, 0, 0, dpr * this.scale, dpr * this.ox, dpr * this.oy);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const mapEdit = s.mode === 'mapEdit';
    const crop = s.mapDraft?.crop ?? m.crop;
    ctx.save();
    if (!mapEdit) {
      ctx.shadowColor = 'rgba(0,0,0,0.18)';
      ctx.shadowBlur = 18 * this.scale;
      ctx.fillStyle = '#fff';
      ctx.fillRect(crop.x, crop.y, crop.w, crop.h);
      ctx.shadowColor = 'transparent';
      ctx.beginPath();
      ctx.rect(crop.x, crop.y, crop.w, crop.h);
      ctx.clip();
    } else {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, m.imgW, m.imgH);
    }
    if (this.image) ctx.drawImage(this.image, 0, 0, m.imgW, m.imgH);
    ctx.restore();
    if (mapEdit) {
      // dim what's outside the working area
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.rect(0, 0, m.imgW, m.imgH);
      ctx.rect(crop.x, crop.y, crop.w, crop.h);
      ctx.fill('evenodd');
    }
  }

  private drawMapEditOverlay(ctx: CanvasRenderingContext2D) {
    const s = this.store;
    const d = s.mapDraft;
    if (!d) return;
    const px = 1 / this.scale;
    for (const z of d.zones) {
      ctx.save();
      ctx.translate(z.x, z.y);
      ctx.rotate(z.rotation * DEG);
      ctx.fillStyle = 'rgba(220, 38, 38, 0.28)';
      ctx.fillRect(-z.w / 2, -z.h / 2, z.w, z.h);
      ctx.strokeStyle = z.id === d.selectedZone ? '#2f7cf6' : 'rgba(220, 38, 38, 0.9)';
      ctx.lineWidth = 2 * px;
      ctx.strokeRect(-z.w / 2, -z.h / 2, z.w, z.h);
      ctx.restore();
    }
    // crop frame
    const c = d.crop;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * px;
    ctx.setLineDash([8 * px, 6 * px]);
    ctx.strokeRect(c.x, c.y, c.w, c.h);
    ctx.setLineDash([]);
    if (d.measuring?.a) {
      const a = d.measuring.a, b = d.measuring.b;
      ctx.fillStyle = '#e8497a';
      ctx.strokeStyle = '#e8497a';
      ctx.lineWidth = 3 * px;
      ctx.beginPath(); ctx.arc(a.x, a.y, 5 * px, 0, Math.PI * 2); ctx.fill();
      if (b) {
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.beginPath(); ctx.arc(b.x, b.y, 5 * px, 0, Math.PI * 2); ctx.fill();
      }
    }
    // handles (screen space computed now, drawn later in overlay pass)
    const pushHandles = (cx: number, cy: number, w: number, h: number, angle: number, make: (dir: Dir, x: number, y: number) => Handle) => {
      for (const [dir, sx, sy] of DIRS) {
        const o = rotatePt((sx * w) / 2, (sy * h) / 2, angle);
        const sp = this.toScreen(cx + o.x, cy + o.y);
        this.pendingHandles.push(make(dir, sp.x, sp.y));
      }
    };
    this.pendingHandles = [];
    pushHandles(c.x + c.w / 2, c.y + c.h / 2, c.w, c.h, 0, (dir, x, y) => ({ kind: 'crop', dir, x, y }));
    const z = d.zones.find((z) => z.id === d.selectedZone);
    if (z) pushHandles(z.x, z.y, z.w, z.h, z.rotation, (dir, x, y) => ({ kind: 'zone', dir, zoneId: z.id, x, y }));
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    for (const h of this.pendingHandles) this.drawSquareHandle(ctx, h.x, h.y, h.kind === 'crop' ? '#ffffff' : '#ffffff', h.kind === 'crop' ? '#111' : '#2f7cf6');
    ctx.restore();
  }
  private pendingHandles: Handle[] = [];

  private drawSquareHandle(ctx: CanvasRenderingContext2D, x: number, y: number, fill: string, stroke: string) {
    const r = matchMedia('(pointer: coarse)').matches ? 7 : 5;
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.rect(x - r, y - r, r * 2, r * 2);
    ctx.fill();
    ctx.stroke();
  }

  private drawSelection(ctx: CanvasRenderingContext2D, items: DiagramItem[]) {
    const s = this.store;
    const blue = '#2f7cf6';
    // hover outline
    if (this.hoverId && !s.selection.includes(this.hoverId) && this.it.kind === 'none') {
      const item = items.find((i) => i.id === this.hoverId);
      if (item) this.outlineItem(ctx, item, 'rgba(47,124,246,0.55)', []);
    }
    if (!s.selection.length || !this.frameNow) return;
    const sel = new Set(s.selection);
    const live = items.filter((i) => sel.has(i.id));
    if (live.length > 1 && live.length <= 400) for (const it of live) this.outlineItem(ctx, it, 'rgba(47,124,246,0.6)', []);
    const f = this.frameNow;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
      const o = rotatePt((x * f.w) / 2, (y * f.h) / 2, f.angle);
      return this.toScreen(f.cx + o.x, f.cy + o.y);
    });
    const single = live.length === 1 ? live[0] : null;
    const isLine = single?.type === 'shape' && single.shape === 'line';
    const locked = s.selectionLocked;
    ctx.strokeStyle = locked ? '#7b786f' : blue;
    ctx.lineWidth = 1.5;
    if (!isLine || locked) {
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      corners.forEach((c, i) => (i ? ctx.lineTo(c.x, c.y) : ctx.moveTo(c.x, c.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (locked || this.it.kind === 'move' || this.it.kind === 'marquee') return;

    const coarse = matchMedia('(pointer: coarse)').matches;
    // resize handles
    const editingResource = s.mode === 'resourceEdit' && single?.type === 'resource' && !s.resourceDraft?.parts?.length;
    if (single && (single.type === 'shape' || single.type === 'text' || editingResource) && !isLine) {
      for (const [dir, sx, sy] of DIRS) {
        if (single.type === 'text' && (sx === 0 || sy === 0)) continue;
        const o = rotatePt((sx * f.w) / 2, (sy * f.h) / 2, f.angle);
        const sp = this.toScreen(f.cx + o.x, f.cy + o.y);
        // skip side handles when the item is tiny on screen
        if ((sx === 0 || sy === 0) && Math.min(f.w, f.h) * this.scale < 28) continue;
        this.handles.push({ kind: 'resize', dir, x: sp.x, y: sp.y });
        this.drawSquareHandle(ctx, sp.x, sp.y, '#ffffff', blue);
      }
    }
    if (isLine && single) {
      const ends = lineEndpoints(single as ShapeItem);
      ends.forEach((e, i) => {
        const sp = this.toScreen(e.x, e.y);
        this.handles.push({ kind: 'lineEnd', end: i as 0 | 1, x: sp.x, y: sp.y });
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = blue;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(sp.x, sp.y, coarse ? 9 : 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      });
      const m = lineMiddle(single as ShapeItem), sp = this.toScreen(m.x, m.y);
      if ((single as ShapeItem).width * this.scale > (coarse ? 90 : 60)) {
        this.handles.push({ kind: 'lineBend', x: sp.x, y: sp.y });
        ctx.fillStyle = blue;
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(sp.x, sp.y, coarse ? 9 : 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    // rotation handle: small circle below the selection, no connecting line. A line is turned by its ends.
    if (s.mode !== 'mapEdit' && !isLine) {
      const gap = 22 + (coarse ? 8 : 0);
      const halfScreenH = (f.h * this.scale) / 2;
      const o = rotatePt(0, (halfScreenH + gap) / this.scale, f.angle);
      const sp = this.toScreen(f.cx + o.x, f.cy + o.y);
      const r = coarse ? 16 : 13;
      this.handles.push({ kind: 'rotate', x: sp.x, y: sp.y });
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = 'rgba(0,0,0,0.12)';
      ctx.lineWidth = 1;
      ctx.shadowColor = 'rgba(0,0,0,0.2)';
      ctx.shadowBlur = 6;
      ctx.beginPath(); ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.stroke();
      // standard clockwise arrow (24×24 icon path)
      const k = (r * 1.2) / 24;
      ctx.save();
      ctx.translate(sp.x - 12 * k, sp.y - 12 * k);
      ctx.scale(k, k);
      ctx.strokeStyle = '#333';
      ctx.lineWidth = 2.6;
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.stroke(ROTATE_ICON);
      ctx.restore();
    }
  }

  private outlineItem(ctx: CanvasRenderingContext2D, item: DiagramItem, color: string, dash: number[]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash(dash);
    const ps = item.type === 'resource' ? [rectFor(this.store, item)] : this.polys(item);
    for (const poly of ps) {
      ctx.beginPath();
      poly.forEach((v, i) => {
        const sp = this.toScreen(v.x, v.y);
        if (i) ctx.lineTo(sp.x, sp.y); else ctx.moveTo(sp.x, sp.y);
      });
      ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  private drawGuides(ctx: CanvasRenderingContext2D) {
    if (!this.guides.length && !this.measures.length) return;
    const pink = '#e8497a';
    ctx.strokeStyle = pink;
    ctx.lineWidth = 1;
    for (const g of this.guides) {
      const a = this.toScreen(g.x1, g.y1), b = this.toScreen(g.x2, g.y2);
      ctx.beginPath(); ctx.moveTo(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5); ctx.lineTo(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5); ctx.stroke();
    }
    ctx.font = `600 11px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const m of this.measures) {
      const a = this.toScreen(m.x1, m.y1), b = this.toScreen(m.x2, m.y2);
      ctx.strokeStyle = pink;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      const vertical = Math.abs(b.x - a.x) < Math.abs(b.y - a.y);
      const cap = 4;
      ctx.beginPath();
      if (vertical) { ctx.moveTo(a.x - cap, a.y); ctx.lineTo(a.x + cap, a.y); ctx.moveTo(b.x - cap, b.y); ctx.lineTo(b.x + cap, b.y); }
      else { ctx.moveTo(a.x, a.y - cap); ctx.lineTo(a.x, a.y + cap); ctx.moveTo(b.x, b.y - cap); ctx.lineTo(b.x, b.y + cap); }
      ctx.stroke();
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const tw = ctx.measureText(m.label).width + 10;
      ctx.fillStyle = pink;
      roundRect(ctx, mx - tw / 2, my - 9, tw, 18, 9);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(m.label, mx, my + 0.5);
    }
  }

  private drawRotLabel(ctx: CanvasRenderingContext2D) {
    const l = this.rotLabel;
    if (!l) return;
    if (!l.t && this.it.kind !== 'rotate') l.t = performance.now(); // never outlives the turn
    let alpha = 1;
    if (l.t) {
      alpha = 1 - (performance.now() - l.t) / 600;
      if (alpha <= 0) { this.rotLabel = null; return; }
      this.schedule();
    }
    ctx.globalAlpha = alpha;
    ctx.font = `600 13px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(l.text).width + 16;
    const x = l.x, y = l.y - 0;
    ctx.fillStyle = 'rgba(20,20,20,0.85)';
    roundRect(ctx, x - tw / 2, y - 13, tw, 26, 13);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(l.text, x, y + 0.5);
    if (l.hint) {
      const hint = 'Hold a second finger to snap';
      const hw = ctx.measureText(hint).width + 20, hx = Math.min(this.vw - hw / 2 - 8, Math.max(hw / 2 + 8, x));
      const hy = y > 50 ? y - 32 : y + 32;
      ctx.fillStyle = 'rgba(20,20,20,0.85)';
      roundRect(ctx, hx - hw / 2, hy - 13, hw, 26, 13);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(hint, hx, hy + 0.5);
    }
    ctx.globalAlpha = 1;
  }

  /** Redraw everything including the map (after theme change, crop change, etc.). */
  invalidate() {
    this.mapDirty = true;
    this.schedule();
  }
}

// ---------------------------------------------------------------------------

/** Outline rectangle for a resource (oriented box; composites use their whole footprint). */
function rectFor(s: EditorStore, item: DiagramItem): Poly {
  const sz = s.localSize(item);
  return rectPoly(item.x, item.y, sz.w, sz.h, item.rotation);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const ROTATE_ICON = new Path2D('M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5');

function rotatedCursor(dir: Dir, angle: number): string {
  const order: Dir[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
  const idx = (order.indexOf(dir) + Math.round(((angle % 360) + 360) % 360 / 45)) % 8;
  return CURSORS[order[idx]];
}

/** Resize an oriented rectangle by dragging one handle; the opposite side stays put. */
export function resizeRect(f: Frame, dir: Dir, w: { x: number; y: number }, keepAspect: boolean, fromCenter: boolean, min: number): Frame {
  const [, sx, sy] = DIRS.find((d) => d[0] === dir)!;
  const p = rotatePt(w.x - f.cx, w.y - f.cy, -f.angle);
  let nw = f.w, nh = f.h, lcx = 0, lcy = 0;
  if (fromCenter) {
    if (sx) nw = Math.max(min, Math.abs(p.x) * 2);
    if (sy) nh = Math.max(min, Math.abs(p.y) * 2);
  } else {
    const ax = (-sx * f.w) / 2, ay = (-sy * f.h) / 2;
    if (sx) nw = Math.max(min, sx * (p.x - ax));
    if (sy) nh = Math.max(min, sy * (p.y - ay));
  }
  if (keepAspect && sx && sy) {
    const k = Math.max(nw / f.w, nh / f.h);
    nw = f.w * k; nh = f.h * k;
  }
  if (!fromCenter) {
    if (sx) lcx = (-sx * f.w) / 2 + (sx * nw) / 2;
    if (sy) lcy = (-sy * f.h) / 2 + (sy * nh) / 2;
  }
  const c = rotatePt(lcx, lcy, f.angle);
  return { cx: f.cx + c.x, cy: f.cy + c.y, w: nw, h: nh, angle: f.angle };
}

export { uid };
