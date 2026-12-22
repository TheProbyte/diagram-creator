// The canvas engine: renders the room map + items and handles every pointer
// interaction (select, marquee, move + snap, rotate, resize, pan, pinch zoom,
// manager crop / restricted-area editing). Drags update `store.transient`
// and redraw directly; React is only notified when an action is committed.
import type { DiagramItem, RestrictedZone, ShapeItem, TextItem } from '../../shared/types';
import { aabbOverlap, distToSegment, lineEndpoints, pointInPoly, polyAABB, rectPoly, rotatePt, unionAABB, type AABB, type Poly } from '../../shared/geometry';
import { drawItem, FONT } from './render';
import { fmtFeet, snapMove, type Guide, type Measure, type SnapMemo } from './snapping';
import { norm, uid, type EditorStore, type Frame } from './store';

type Dir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type Handle =
  | { kind: 'rotate'; x: number; y: number }
  | { kind: 'resize'; dir: Dir; x: number; y: number }
  | { kind: 'lineEnd'; end: 0 | 1; x: number; y: number }
  | { kind: 'crop'; dir: Dir; x: number; y: number }
  | { kind: 'zone'; dir: Dir; zoneId: string; x: number; y: number };

type Interaction =
  | { kind: 'none' }
  | { kind: 'pending'; sx: number; sy: number; hitId: string | null; shift: boolean; toggleOff?: string[]; lockedId?: string; touch: boolean; pointerType: string; longPress?: number }
  | { kind: 'move'; startW: { x: number; y: number }; orig: Map<string, DiagramItem>; box: AABB; others: AABB[]; memo: SnapMemo; frame: Frame | null; last?: { x: number; y: number }; before?: string[] }
  | { kind: 'marquee'; sx: number; sy: number; ex: number; ey: number; add: boolean; base: string[] }
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'rotate'; c: { x: number; y: number }; a0: number; orig: Map<string, DiagramItem>; frame: Frame; labelAt: { x: number; y: number } }
  | { kind: 'resize'; dir: Dir; item: DiagramItem; w0: number; h0: number; draftW0?: number; draftH0?: number }
  | { kind: 'lineEnd'; end: 0 | 1; item: ShapeItem }
  | { kind: 'crop'; dir: Dir; crop0: { x: number; y: number; w: number; h: number } }
  | { kind: 'zoneMove'; zoneId: string; startW: { x: number; y: number }; zone0: RestrictedZone }
  | { kind: 'zoneResize'; zoneId: string; dir: Dir; zone0: RestrictedZone }
  | { kind: 'tape'; fixed: { x: number; y: number }; last: { x: number; y: number } }
  | { kind: 'pinch' };

const DIRS: [Dir, number, number][] = [['nw', -1, -1], ['n', 0, -1], ['ne', 1, -1], ['e', 1, 0], ['se', 1, 1], ['s', 0, 1], ['sw', -1, 1], ['w', -1, 0]];
const CURSORS: Record<Dir, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };
const DEG = Math.PI / 180;

export interface EngineCallbacks {
  onContextMenu: (clientX: number, clientY: number, onItem: boolean) => void;
  onEditText: (id: string) => void;
  onMeasured: (px: number) => void;
}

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
  private rotLabel: { text: string; x: number; y: number; t: number } | null = null;
  private hoverId: string | null = null;
  private pointers = new Map<number, { x: number; y: number; type: string }>();
  private pinch: { d: number; cx: number; cy: number; scale: number; ox: number; oy: number } | null = null;
  /** Measuring tape ends, in map px. Only on screen: never saved or printed. */
  tape: { a: { x: number; y: number }; b: { x: number; y: number } } | null = null;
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
    on(window, 'keydown', (e) => this.onKey(e, true));
    on(window, 'keyup', (e) => this.onKey(e, false));
    on(window, 'blur', () => { this.spaceDown = false; this.ctrlDown = false; this.updateCursor(); });
    this.unsub.push(store.onDraw(() => this.schedule()));
  }

  destroy() {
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

  private clamp() {
    const a = this.fitArea;
    const margin = Math.min(120, this.vw * 0.25);
    const mw = (a.maxX - a.minX) * this.scale, mh = (a.maxY - a.minY) * this.scale;
    if (mw <= this.vw) this.ox = (this.vw - mw) / 2 - a.minX * this.scale;
    else this.ox = Math.min(margin - a.minX * this.scale, Math.max(this.vw - margin - a.maxX * this.scale, this.ox));
    if (mh <= this.vh) this.oy = (this.vh - mh) / 2 - a.minY * this.scale;
    else this.oy = Math.min(margin - a.minY * this.scale, Math.max(this.vh - margin - a.maxY * this.scale, this.oy));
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

  private hitItem(sx: number, sy: number): string | null {
    const w = this.toWorld(sx, sy);
    const tol = 4 / this.scale;
    const items = this.store.liveItems;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.type === 'shape' && it.shape === 'line') {
        const [a, b] = lineEndpoints(it);
        if (distToSegment(w, a, b) <= Math.max(it.height / 2, 0) + tol * 2) return it.id;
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
    const p = this.local(e);
    this.pointers.set(e.pointerId, { ...p, type: e.pointerType });
    this.canvas.setPointerCapture(e.pointerId);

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

    if (s.tool === 'measure') {
      // grab an end to adjust it, or start a new measurement
      const near = (e: { x: number; y: number }) => { const q = this.toScreen(e.x, e.y); return Math.hypot(q.x - p.x, q.y - p.y) < (touch ? 24 : 11); };
      const t = this.tape;
      const fixed = t && near(t.b) ? t.a : t && near(t.a) ? t.b : this.toWorld(p.x, p.y);
      this.it = { kind: 'tape', fixed, last: p };
      this.doTape(p, e.shiftKey);
      return;
    }

    // ---- handles on the current selection
    const h = this.hitHandle(p.x, p.y, touch);
    if (h && s.selection.length) {
      if (h.kind === 'rotate' && s.frame) {
        const f = s.frame;
        const w = this.toWorld(p.x, p.y);
        const orig = new Map(s.selectedItems.map((i) => [i.id, i]));
        const hs = this.toScreen(f.cx, f.cy);
        // label sits just above the selection and stays put while rotating
        const reach = (Math.hypot(f.w, f.h) / 2) * this.scale;
        this.it = { kind: 'rotate', c: { x: f.cx, y: f.cy }, a0: Math.atan2(w.y - f.cy, w.x - f.cx), orig, frame: { ...f }, labelAt: { x: hs.x, y: Math.max(20, hs.y - reach - 24) } };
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
    }

    // Locked items act like part of the floor: a click selects them, a drag starts a selection box.
    const under = this.hitItem(p.x, p.y);
    const lockedId = under && s.itemById(under)?.locked ? under : undefined;
    const hitId = lockedId ? null : under;
    this.it = { kind: 'pending', sx: p.x, sy: p.y, hitId, lockedId, shift: e.shiftKey, touch, pointerType: e.pointerType };
    if (hitId) {
      const selected = s.selection.includes(hitId);
      if (e.shiftKey && s.mode === 'normal') {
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
            this.cb.onContextMenu(e.clientX, e.clientY, true);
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

    if (it.kind === 'none') {
      if (e.pointerType === 'mouse') this.updateHover(p.x, p.y);
      return;
    }

    if (it.kind === 'pending') {
      const moved = Math.hypot(p.x - it.sx, p.y - it.sy) > (it.touch ? 8 : 3);
      if (!moved) return;
      if (it.longPress) clearTimeout(it.longPress);
      if (it.hitId) this.startMove(it.sx, it.sy, e.altKey);
      else if (it.touch) this.it = { kind: 'pan', sx: it.sx, sy: it.sy, ox: this.ox, oy: this.oy };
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
      case 'tape': this.doTape(p, e.shiftKey); break;
      case 'move': this.doMove(p, e); break;
      case 'rotate': this.doRotate(p, e); break;
      case 'resize': this.doResize(p, e); break;
      case 'lineEnd': this.doLineEnd(p, e); break;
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
    if (cancelled) { this.cancelInteraction(); return; }
    switch (it.kind) {
      case 'pending': {
        if (it.longPress) clearTimeout(it.longPress);
        if (it.toggleOff) s.select(s.selection.filter((id) => !it.toggleOff!.includes(id)));
        else if (it.lockedId && !it.shift && s.mode === 'normal') s.select([it.lockedId]);
        else if (!it.hitId && !it.shift && s.mode === 'normal') s.select([]);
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
        if (this.tape && Math.hypot(this.tape.a.x - this.tape.b.x, this.tape.a.y - this.tape.b.y) * this.scale < 4) this.tape = null; // just a click
        break;
      case 'move':
      case 'rotate':
      case 'resize':
      case 'lineEnd': {
        if (s.transient) {
          const frame = s.frame;
          const t = s.transient;
          const copies = s.ghosts.map((g) => t.get(g.id) ?? g);
          s.commit([...s.items.map((i) => t.get(i.id) ?? i), ...copies]);
          if (it.kind !== 'resize' && it.kind !== 'lineEnd' && frame) { s.frame = frame; s.emit(); }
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
    this.guides = [];
    this.measures = [];
    this.it = { kind: 'none' };
    this.schedule();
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
      const r = snapMove(box, it.others, this.scale, s.ppf, it.memo, lock);
      it.memo = r.memo;
      dx += r.dx; dy += r.dy;
      this.guides = r.guides;
      this.measures = r.measures;
    } else it.memo = {};
    const t = new Map<string, DiagramItem>();
    for (const [id, o] of it.orig) t.set(id, { ...o, x: o.x + dx, y: o.y + dy });
    s.transient = t;
    if (it.frame) s.frame = { ...it.frame, cx: it.frame.cx + dx, cy: it.frame.cy + dy };
    this.liveConflicts();
    this.schedule();
  }

  private doTape(p: { x: number; y: number }, straight: boolean) {
    const it = this.it as Extract<Interaction, { kind: 'tape' }>;
    it.last = p;
    const a = it.fixed;
    let b = this.toWorld(p.x, p.y);
    if (straight) {
      // Shift: perfectly level, upright or diagonal
      const step = Math.PI / 4, ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / step) * step;
      const len = (b.x - a.x) * Math.cos(ang) + (b.y - a.y) * Math.sin(ang);
      b = { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
    }
    this.tape = { a, b };
    this.schedule();
  }

  private drawTape(ctx: CanvasRenderingContext2D) {
    if (this.store.tool !== 'measure' || this.store.mode !== 'normal') { this.tape = null; return; }
    if (!this.tape) return;
    const a = this.toScreen(this.tape.a.x, this.tape.a.y), b = this.toScreen(this.tape.b.x, this.tape.b.y);
    const color = '#d6336c';
    ctx.lineCap = 'round';
    for (const [w, c] of [[6, 'rgba(255,255,255,0.9)'], [2.5, color]] as [number, string][]) {
      ctx.strokeStyle = c;
      ctx.lineWidth = w;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.lineCap = 'butt';
    for (const e of [a, b]) {
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(e.x, e.y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    const text = fmtFeet(Math.hypot(this.tape.a.x - this.tape.b.x, this.tape.a.y - this.tape.b.y) / this.store.ppf);
    ctx.font = `700 16px ${FONT}`;
    const w = ctx.measureText(text).width + 20, h = 30;
    // sit on the middle of the tape, or beside it when the tape is too short to show behind the label
    const short = Math.hypot(a.x - b.x, a.y - b.y) < w + 30;
    const x = Math.min(this.vw - w / 2 - 6, Math.max(w / 2 + 6, (a.x + b.x) / 2));
    const y = Math.min(this.vh - h / 2 - 6, Math.max(h / 2 + 6, short ? Math.min(a.y, b.y) - 28 : (a.y + b.y) / 2));
    ctx.fillStyle = color;
    roundRect(ctx, x - w / 2, y - h / 2, w, h, 8);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 1);
  }

  private doRotate(p: { x: number; y: number }, e: PointerEvent) {
    const it = this.it as Extract<Interaction, { kind: 'rotate' }>;
    const s = this.store;
    const w = this.toWorld(p.x, p.y);
    let delta = (Math.atan2(w.y - it.c.y, w.x - it.c.x) - it.a0) / DEG;
    const single = it.orig.size === 1 ? [...it.orig.values()][0] : null;
    const base = single ? single.rotation : it.frame.angle;
    if (e.ctrlKey || e.metaKey || e.shiftKey) delta = Math.round((base + delta) / 15) * 15 - base;
    const t = new Map<string, DiagramItem>();
    for (const [id, o] of it.orig) {
      const r = rotatePt(o.x - it.c.x, o.y - it.c.y, delta);
      t.set(id, { ...o, x: it.c.x + r.x, y: it.c.y + r.y, rotation: norm(o.rotation + delta) });
    }
    s.transient = t;
    s.frame = { ...it.frame, angle: norm(it.frame.angle + delta) };
    const shown = Math.round(norm(base + delta)) % 360;
    this.rotLabel = { text: `${shown}°`, x: it.labelAt.x, y: it.labelAt.y, t: 0 };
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
    s.transient = new Map([[it.item.id, { ...it.item, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: len, rotation: rot }]]);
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
    this.cb.onContextMenu(e.clientX, e.clientY, !!id);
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
    if (e.key === 'Shift' && this.it.kind === 'tape') this.doTape(this.it.last, down);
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
    } else if (this.store.tool === 'measure') cursor = 'crosshair';
    else if (h) {
      cursor = h.kind === 'rotate' ? 'grab' : h.kind === 'resize' ? rotatedCursor(h.dir, this.store.frame?.angle ?? 0) : 'crosshair';
    } else {
      hover = this.hitItem(sx, sy);
      if (hover) cursor = this.store.itemById(hover)?.locked ? 'pointer' : 'move';
    }
    if (hover !== this.hoverId) { this.hoverId = hover; this.schedule(); }
    this.canvas.style.cursor = cursor;
  }

  private updateCursor() {
    const it = this.it;
    this.canvas.style.cursor = it.kind === 'pan' ? 'grabbing' : this.spaceDown || this.store.tool === 'pan' ? 'grab' : this.store.tool === 'measure' ? 'crosshair' : 'default';
  }

  // ------------------------------------------------------------------ drawing
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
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

    const items = s.liveItems;
    const tl = this.toWorld(-50, -50), br = this.toWorld(this.vw + 50, this.vh + 50);
    const view = { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y };
    const mapEdit = s.mode === 'mapEdit';
    if (mapEdit) ctx.globalAlpha = 0.35;
    for (const it of items) {
      if (!aabbOverlap(polyAABB(this.polys(it)), view)) continue; // offscreen culling
      drawItem(ctx, it, s.lookup, s.ppf, { scale: this.scale, conflict: s.conflicts.has(it.id) });
    }
    ctx.globalAlpha = 1;

    if (mapEdit) this.drawMapEditOverlay(ctx);

    // ---- screen-space overlay
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.handles = mapEdit ? [...this.pendingHandles] : [];
    if (!mapEdit) this.drawSelection(ctx);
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
    this.drawRotLabel(ctx);
    this.drawTape(ctx);
    this.overlayListener?.(this.selectionBox());
  }

  /** Called after every redraw with the selection's box on screen (null = nothing to attach a toolbar to). */
  overlayListener: ((box: AABB | null) => void) | null = null;

  private selectionBox(): AABB | null {
    const s = this.store, f = s.frame;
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

  private drawSelection(ctx: CanvasRenderingContext2D) {
    const s = this.store;
    const blue = '#2f7cf6';
    // hover outline
    if (this.hoverId && !s.selection.includes(this.hoverId) && this.it.kind === 'none') {
      const item = s.liveItems.find((i) => i.id === this.hoverId);
      if (item) this.outlineItem(ctx, item, 'rgba(47,124,246,0.55)', []);
    }
    if (!s.selection.length || !s.frame) return;
    const live = s.liveItems.filter((i) => s.selection.includes(i.id));
    if (live.length > 1) for (const it of live) this.outlineItem(ctx, it, 'rgba(47,124,246,0.6)', []);
    const f = s.frame;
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
    }
    // rotation handle: small circle below the selection, no connecting line
    if (s.mode !== 'mapEdit') {
      const gap = 22 + (coarse ? 8 : 0);
      const halfScreenH = (f.h * this.scale) / 2;
      const o = rotatePt(0, (halfScreenH + gap) / this.scale, isLine ? 0 : f.angle);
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
