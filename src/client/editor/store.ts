// Editor state. Plain TypeScript (no framework) so the canvas can read and
// update it during drags without re-rendering React. React panels subscribe
// to `rev`, which only changes on committed edits — never per mouse move.
import type { DiagramDoc, DiagramItem, EventInfo, MapConfig, ResourceDef, RoomData, ShapeItem, TextItem } from '../../shared/types';
import {
  aabbOverlap, checkInventory, countUsage, findConflicts, itemLocalSize, itemPolys, polyAABB, rotatePt, unionAABB,
  type AABB, type ResourceLookup,
} from '../../shared/geometry';
import { measureText } from './render';

export type Tool = 'select' | 'pan';
export type Mode = 'normal' | 'resourceEdit' | 'mapEdit';
export type SaveState = 'saved' | 'saving' | 'dirty' | 'error' | 'offline' | 'conflict';

/** Selection frame in map px. Persists through move/rotate so the box rotates with the items. */
export interface Frame { cx: number; cy: number; w: number; h: number; angle: number }

export interface MapDraft {
  pxPerFoot: number;
  calibrated: boolean;
  crop: MapConfig['crop'];
  zones: MapConfig['zones'];
  selectedZone: string | null;
  measuring: null | { a?: { x: number; y: number }; b?: { x: number; y: number } };
}

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

export class EditorStore {
  // ---- persisted data
  diagramId: string;
  name: string;
  event: EventInfo;
  items: DiagramItem[];
  snapshots: Record<string, ResourceDef>;
  version: number;
  room: RoomData;

  // ---- editor state
  selection: string[] = [];
  frame: Frame | null = null;
  tool: Tool = 'select';
  snapEnabled = true;
  mode: Mode = 'normal';
  conflicts = new Set<string>();
  saveState: SaveState = 'saved';
  zoomPct = 100;

  /** Live preview positions during a drag/rotate/resize. Never saved directly. */
  transient: Map<string, DiagramItem> | null = null;

  // manager resource editing
  resourceDraft: ResourceDef | null = null;
  resourceOriginal: ResourceDef | null = null;
  resourceIsNew = false;
  mapDraft: MapDraft | null = null;

  private past: DiagramItem[][] = [];
  private future: DiagramItem[][] = [];
  private lastCoalesce = { key: '', t: 0 };
  private clipboard: DiagramItem[] | null = null;
  private pasteCount = 0;
  private listeners = new Set<() => void>();
  private drawListeners = new Set<() => void>();
  rev = 0;

  /** Visible area in map px, set by the canvas. Used to place new items on screen. */
  viewport: AABB = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
  onDirty: () => void = () => {};
  onMessage: (msg: string) => void = () => {};

  constructor(init: { id: string; name: string; event: EventInfo; doc: DiagramDoc; version: number; room: RoomData }) {
    this.diagramId = init.id;
    this.name = init.name;
    this.event = init.event;
    this.version = init.version;
    this.room = init.room;
    this.snapshots = init.doc.resourceSnapshots ?? {};
    let items = init.doc.items ?? [];
    // A manager replaced this room's map with a different resolution: keep items on the same spots.
    const mapW = init.doc.mapW;
    if (mapW && init.room.map.imgW && mapW !== init.room.map.imgW) {
      const k = init.room.map.imgW / mapW;
      items = items.map((it) => {
        const s = { ...it, x: it.x * k, y: it.y * k };
        if (s.type === 'shape') return { ...s, width: s.width * k, height: s.height * k, cornerRadius: s.cornerRadius * k };
        if (s.type === 'text') return { ...s, fontSize: s.fontSize * k };
        return s;
      });
    }
    this.items = items;
    this.recomputeConflicts();
  }

  // ---------------------------------------------------------------- pub/sub
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  getRev = () => this.rev;
  onDraw(fn: () => void) { this.drawListeners.add(fn); return () => this.drawListeners.delete(fn); }
  emit() { this.rev++; this.listeners.forEach((l) => l()); this.requestDraw(); }
  requestDraw() { this.drawListeners.forEach((l) => l()); }

  // ---------------------------------------------------------------- lookups
  get ppf() { return this.mapDraft?.pxPerFoot ?? this.room.map.pxPerFoot; }
  get map() { return this.room.map; }

  lookup: ResourceLookup = (id) => {
    if (this.resourceDraft && this.resourceDraft.id === id) return this.resourceDraft;
    return this.resourceById.get(id) ?? this.snapshots[id];
  };
  private _resById: Map<string, ResourceDef> | null = null;
  get resourceById() {
    if (!this._resById) this._resById = new Map(this.room.resources.map((r) => [r.id, r]));
    return this._resById;
  }
  setRoom(room: RoomData) {
    this.room = room;
    this._resById = null;
    this.recomputeConflicts();
    this.emit();
  }

  /** Items with live preview applied. */
  get liveItems(): DiagramItem[] {
    const t = this.transient;
    if (!t) return this.items;
    return this.items.map((it) => t.get(it.id) ?? it);
  }

  itemById(id: string) { return this.items.find((i) => i.id === id); }
  polys(item: DiagramItem) { return itemPolys(item, this.lookup, measureText, this.ppf); }
  aabb(item: DiagramItem) { return polyAABB(this.polys(item)); }
  localSize(item: DiagramItem) { return itemLocalSize(item, this.lookup, measureText, this.ppf); }

  get usage() { return countUsage(this.items, this.lookup); }

  /** Working area (crop) in map px. */
  get bounds(): AABB {
    const c = this.mapDraft?.crop ?? this.map.crop;
    return { minX: c.x, minY: c.y, maxX: c.x + c.w, maxY: c.y + c.h };
  }

  recomputeConflicts(items = this.liveItems) {
    this.conflicts = findConflicts({ items, lookup: this.lookup, ppf: this.ppf, zones: this.mapDraft?.zones ?? this.map.zones, bounds: this.map.imgW ? this.bounds : null });
  }

  // ---------------------------------------------------------------- history
  /** Commit a new item list as one undoable step. */
  commit(next: DiagramItem[], opts: { coalesce?: string } = {}) {
    const t = performance.now();
    const merge = !!opts.coalesce && opts.coalesce === this.lastCoalesce.key && t - this.lastCoalesce.t < 900;
    if (!merge) {
      this.past.push(this.items);
      if (this.past.length > 150) this.past.shift();
    }
    this.lastCoalesce = { key: opts.coalesce ?? '', t };
    this.future = [];
    this.items = next;
    this.transient = null;
    this.afterChange();
  }

  private afterChange(keepFrame = false) {
    const ids = new Set(this.items.map((i) => i.id));
    this.selection = this.selection.filter((id) => ids.has(id));
    if (!keepFrame) this.frame = this.computeFrame();
    this.recomputeConflicts();
    this.markDirty();
    this.emit();
  }

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  undo() {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(this.items);
    this.items = prev;
    this.transient = null;
    this.afterChange();
  }
  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.items);
    this.items = next;
    this.transient = null;
    this.afterChange();
  }

  markDirty() {
    this.saveState = this.saveState === 'conflict' ? 'conflict' : 'dirty';
    this.onDirty();
  }

  setName(name: string) { this.name = name; this.markDirty(); this.emit(); }
  setEvent(e: EventInfo) { this.event = e; this.markDirty(); this.emit(); }

  // ---------------------------------------------------------------- selection
  /** Expand ids to include every member of their groups. */
  expandGroups(ids: string[]): string[] {
    const groups = new Set(ids.map((id) => this.itemById(id)?.groupId).filter(Boolean) as string[]);
    if (!groups.size) return ids;
    const out = new Set(ids);
    for (const it of this.items) if (it.groupId && groups.has(it.groupId)) out.add(it.id);
    return [...out];
  }

  select(ids: string[]) {
    const next = this.expandGroups(ids);
    if (next.length === this.selection.length && next.every((id, i) => id === this.selection[i])) return;
    if (this.mode === 'resourceEdit') return; // locked while editing a resource
    this.selection = next;
    this.frame = this.computeFrame();
    this.emit();
  }

  get selectedItems(): DiagramItem[] {
    const s = new Set(this.selection);
    return this.items.filter((i) => s.has(i.id));
  }

  computeFrame(): Frame | null {
    const items = this.liveItems.filter((i) => this.selection.includes(i.id));
    if (!items.length) return null;
    if (items.length === 1) {
      const it = items[0];
      const s = this.localSize(it);
      return { cx: it.x, cy: it.y, w: s.w, h: s.h, angle: it.rotation };
    }
    const b = unionAABB(items.map((i) => this.aabb(i)));
    return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, w: b.maxX - b.minX, h: b.maxY - b.minY, angle: 0 };
  }

  get selectionIsGroup(): boolean {
    const items = this.selectedItems;
    if (items.length < 2) return false;
    const g = items[0].groupId;
    return !!g && items.every((i) => i.groupId === g);
  }

  // ---------------------------------------------------------------- placement
  viewCenter() {
    const v = this.viewport;
    return { x: (v.minX + v.maxX) / 2, y: (v.minY + v.maxY) / 2 };
  }

  /** Find a nearby spot where `item` doesn't overlap furniture (spiral search). */
  findFreeSpot(item: DiagramItem, others: DiagramItem[]): DiagramItem {
    if (item.type !== 'resource') return item;
    const step = Math.max(this.localSize(item).w, this.localSize(item).h) * 0.6 + this.ppf * 0.5;
    const ok = (cand: DiagramItem) =>
      !findConflicts({ items: [...others, cand], lookup: this.lookup, ppf: this.ppf, zones: this.map.zones, bounds: this.map.imgW ? this.bounds : null }).has(cand.id);
    if (ok(item)) return item;
    for (let ring = 1; ring < 12; ring++) {
      const n = ring * 8;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        const cand = { ...item, x: item.x + Math.cos(a) * step * ring, y: item.y + Math.sin(a) * step * ring };
        const v = this.viewport;
        if (cand.x < v.minX || cand.x > v.maxX || cand.y < v.minY || cand.y > v.maxY) continue;
        if (ok(cand)) return cand;
      }
    }
    return item;
  }

  addResource(resourceId: string, at?: { x: number; y: number }) {
    const msg = checkInventory([resourceId], this.items, this.lookup);
    if (msg) { this.onMessage(msg); return; }
    const p = at ?? this.viewCenter();
    let item: DiagramItem = { id: uid(), type: 'resource', resourceId, x: p.x, y: p.y, rotation: 0 };
    if (!at) item = this.findFreeSpot(item, this.items);
    this.commit([...this.items, item]);
    this.select([item.id]);
  }

  addText() {
    const c = this.viewCenter();
    const v = this.viewport;
    const fontSize = Math.max(this.ppf * 1.2, (v.maxX - v.minX) / 40);
    const item: TextItem = { id: uid(), type: 'text', x: c.x, y: c.y, rotation: 0, text: 'Double-click to edit', fontSize, color: '#1f1f1f', background: '#ffffff', showBackground: true, opacity: 1 };
    this.commit([...this.items, item]);
    this.select([item.id]);
    return item.id;
  }

  addShape(shape: ShapeItem['shape']) {
    const c = this.viewCenter();
    const v = this.viewport;
    const size = Math.min(v.maxX - v.minX, v.maxY - v.minY) / 6;
    const item: ShapeItem = {
      id: uid(), type: 'shape', shape, x: c.x, y: c.y, rotation: 0,
      width: shape === 'line' ? size * 1.5 : shape === 'rect' ? size * 1.4 : size,
      height: shape === 'line' ? Math.max(2, size / 30) : size,
      fill: shape === 'line' ? '#1f1f1f' : '#f2c94c', opacity: shape === 'line' ? 1 : 0.6, cornerRadius: 0,
    };
    this.commit([...this.items, item]);
    this.select([item.id]);
  }

  /** Apply a property change to selected items. `coalesce` merges rapid edits (typing) into one undo step. */
  updateItems(patch: (it: DiagramItem) => DiagramItem | null, opts: { ids?: string[]; coalesce?: string } = {}) {
    const s = new Set(opts.ids ?? this.selection);
    let changed = false;
    const next = this.items.map((it) => {
      if (!s.has(it.id)) return it;
      const n = patch(it);
      if (n && n !== it) { changed = true; return n; }
      return it;
    });
    if (changed) this.commit(next, { coalesce: opts.coalesce });
  }

  /** Live preview (e.g. while dragging a slider). Call commitPreview() when done. */
  previewItems(patch: (it: DiagramItem) => DiagramItem) {
    const s = new Set(this.selection);
    this.transient = new Map(this.items.filter((i) => s.has(i.id)).map((i) => [i.id, patch(i)]));
    this.frame = this.computeFrame();
    this.recomputeConflicts();
    this.requestDraw();
  }
  commitPreview() {
    const t = this.transient;
    if (!t) return;
    this.commit(this.items.map((i) => t.get(i.id) ?? i));
  }

  // ---------------------------------------------------------------- edit ops
  deleteSelection() {
    if (!this.selection.length) return;
    const s = new Set(this.selection);
    this.selection = [];
    this.commit(this.items.filter((i) => !s.has(i.id)));
  }

  copy() {
    if (!this.selection.length) return false;
    this.clipboard = this.selectedItems.map((i) => ({ ...i }));
    this.pasteCount = 0;
    return true;
  }

  /** Paste clipboard (or duplicate selection) as brand-new, independent items. */
  paste(source = this.clipboard, offsetMode: 'paste' | 'duplicate' = 'paste') {
    if (!source?.length) return;
    const msg = checkInventory(source.filter((i) => i.type === 'resource').map((i) => (i as any).resourceId), this.items, this.lookup);
    if (msg) { this.onMessage(msg); return; }
    // new ids, new group ids (never joins the original group)
    const groupMap = new Map<string, string>();
    const fresh = source.map((i) => {
      const n = { ...i, id: uid() } as DiagramItem;
      if (i.groupId) {
        if (!groupMap.has(i.groupId)) groupMap.set(i.groupId, uid());
        n.groupId = groupMap.get(i.groupId);
      }
      return n;
    });
    const b = unionAABB(fresh.map((i) => this.aabb(i)));
    const v = this.viewport;
    this.pasteCount++;
    const off = this.ppf * 1.5 * (offsetMode === 'duplicate' ? 1 : this.pasteCount);
    let dx = off, dy = off;
    const fits = b.minX + dx >= v.minX && b.maxX + dx <= v.maxX && b.minY + dy >= v.minY && b.maxY + dy <= v.maxY;
    if (!fits) {
      // put it in the middle of what the user is looking at
      const c = this.viewCenter();
      dx = c.x - (b.minX + b.maxX) / 2;
      dy = c.y - (b.minY + b.maxY) / 2;
    }
    const moved = fresh.map((i) => ({ ...i, x: i.x + dx, y: i.y + dy }));
    this.commit([...this.items, ...moved]);
    this.selection = moved.map((i) => i.id);
    this.frame = this.computeFrame();
    this.emit();
  }

  duplicate() {
    if (!this.selection.length) return;
    this.paste(this.selectedItems, 'duplicate');
  }

  toggleGroup() {
    const items = this.selectedItems;
    if (this.selectionIsGroup) {
      const s = new Set(this.selection);
      this.commit(this.items.map((i) => (s.has(i.id) ? { ...i, groupId: undefined } : i)));
      return;
    }
    if (items.length < 2) return;
    const g = uid();
    const s = new Set(this.selection);
    this.commit(this.items.map((i) => (s.has(i.id) ? { ...i, groupId: g } : i)));
  }

  /** Move selection one visible step forward/back relative to the next overlapping object. */
  layerStep(dir: 1 | -1) {
    const sel = new Set(this.selection);
    if (!sel.size) return;
    const items = [...this.items];
    const selIdx = items.map((it, i) => (sel.has(it.id) ? i : -1)).filter((i) => i >= 0);
    const box = unionAABB(this.selectedItems.map((i) => this.aabb(i)));
    let target = -1;
    if (dir === 1) {
      const top = Math.max(...selIdx);
      for (let i = top + 1; i < items.length; i++) if (!sel.has(items[i].id) && aabbOverlap(this.aabb(items[i]), box)) { target = i; break; }
      if (target < 0) target = items.length - 1;
    } else {
      const bottom = Math.min(...selIdx);
      for (let i = bottom - 1; i >= 0; i--) if (!sel.has(items[i].id) && aabbOverlap(this.aabb(items[i]), box)) { target = i; break; }
      if (target < 0) target = 0;
    }
    const moving = items.filter((i) => sel.has(i.id));
    const rest = items.filter((i) => !sel.has(i.id));
    const anchor = items[target];
    if (!anchor || sel.has(anchor.id)) return;
    const pos = rest.indexOf(anchor);
    const insertAt = dir === 1 ? pos + 1 : pos;
    const next = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)];
    if (next.every((it, i) => it === this.items[i])) return;
    this.commit(next);
  }

  layerExtreme(dir: 1 | -1) {
    const sel = new Set(this.selection);
    if (!sel.size) return;
    const moving = this.items.filter((i) => sel.has(i.id));
    const rest = this.items.filter((i) => !sel.has(i.id));
    const next = dir === 1 ? [...rest, ...moving] : [...moving, ...rest];
    if (next.every((it, i) => it === this.items[i])) return;
    this.commit(next);
  }

  nudge(dx: number, dy: number) {
    if (!this.selection.length) return;
    const s = new Set(this.selection);
    const f = this.frame;
    this.commit(this.items.map((i) => (s.has(i.id) ? { ...i, x: i.x + dx, y: i.y + dy } : i)), { coalesce: 'nudge' });
    if (f) { this.frame = { ...f, cx: f.cx + dx, cy: f.cy + dy }; this.emit(); }
  }

  /** Rotate selection by delta degrees around the frame center (used by sidebar input). */
  rotateSelectionTo(deg: number) {
    const f = this.frame;
    if (!f) return;
    const delta = deg - f.angle;
    const s = new Set(this.selection);
    this.commit(this.items.map((i) => {
      if (!s.has(i.id)) return i;
      const p = rotatePt(i.x - f.cx, i.y - f.cy, delta);
      return { ...i, x: f.cx + p.x, y: f.cy + p.y, rotation: norm(i.rotation + delta) };
    }));
    this.frame = { ...f, angle: norm(f.angle + delta) };
    this.emit();
  }

  // ---------------------------------------------------------------- snapshots for saving
  buildDoc(): DiagramDoc {
    const used = new Set<string>();
    for (const i of this.items) if (i.type === 'resource') {
      used.add(i.resourceId);
      this.lookup(i.resourceId)?.parts?.forEach((p) => used.add(p.resourceId));
    }
    const snaps: Record<string, ResourceDef> = {};
    for (const id of used) {
      const d = this.resourceById.get(id) ?? this.snapshots[id];
      if (d) snaps[id] = d;
    }
    return { items: this.items, resourceSnapshots: snaps, roomConfigVersion: this.room.configVersion, mapW: this.map.imgW || undefined };
  }
}

export const norm = (d: number) => ((Math.round(d * 100) / 100) % 360 + 360) % 360;
