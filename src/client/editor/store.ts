// Editor state. Plain TypeScript (no framework) so the canvas can read and
// update it during drags without re-rendering React. React panels subscribe
// to `rev`, which only changes on committed edits — never per mouse move.
import { mapRef, moveItems, moveTapes, sameMap, type MapMove } from '../../shared/mapVersion';
import { builtInDef, builtInsFor, chairsPerTable, hasChairs, isBuiltIn, isFixed, pushInside, tableId, takesChairs, withBuiltIns, withChairs, type BuiltIns } from '../../shared/builtins';
import { blankName, isBlankName } from '../../shared/locations';
import { emptyEvent } from '../../shared/types';
import type { DiagramDoc, DiagramItem, EventInfo, FillRecipe, MapConfig, ResourceDef, RoomData, ShapeItem, Tape, TextItem } from '../../shared/types';
import {
  aabbOverlap, checkInventory, countUsage, findConflicts, isChair, itemLocalSize, itemPolys, polyAABB, polysOverlap, rectPoly, rotatePt, unionAABB,
  type AABB, type ResourceLookup,
} from '../../shared/geometry';
import { buildFill, fitFill, type Aisles, type FillFit, type FillShape, type FillSize, type Neighbor, type Sections } from '../../shared/fill';
import { ARM_SPAN, hasTable, tableNear, tablePieces, tightSpots, WHEELCHAIR, type TightSpot } from '../../shared/spacing';
import { measureText } from './render';

export type Tool = 'select' | 'pan' | 'measure' | 'fill';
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

/** The most pieces that can be added in one go, with Rows or Fill area. */
export const MAX_AT_ONCE = 1200;
export interface FillChoices {
  sections: Sections; angle: number; slanted: boolean; offset: boolean;
  aisles: Aisles; aislesSide: Aisles; aislesAll: Aisles; aisleWidth: number; middleGap: number;
  rowGap: number; chairGap: number; gap: number; // feet; `gap` is for things that are neither chairs nor tables
  turn: number; // quarter turns
}
/** Where a block's layout is measured from (map px), which way it faces, and its exact numbers. */
export interface FillFixed { size: FillSize; gap: number; origin: { x: number; y: number }; turn: number }
export type FillPlan = Pick<FillFit, 'needsDepth' | 'needsFront' | 'level'> & {
  items: DiagramItem[]; skipped: number; line: EditorStore['fillLine'];
  made: FillFixed | null; recipe: FillRecipe | null;
};
export const NEW_TEXT = 'Double-click to edit';
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

export class EditorStore {
  // ---- persisted data
  diagramId: string;
  name: string;
  event: EventInfo;
  items: DiagramItem[];
  tapes: Tape[] = [];
  snapshots: Record<string, ResourceDef>;
  version: number;
  room: RoomData;
  /** Furniture that is always in this room, if it has any. */
  builtIns: BuiltIns | null;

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
  /** Copies being dragged out with Alt. They join `items` when dropped. */
  ghosts: DiagramItem[] = [];

  // manager resource editing
  resourceDraft: ResourceDef | null = null;
  resourceOriginal: ResourceDef | null = null;
  resourceIsNew = false;
  mapDraft: MapDraft | null = null;

  // "Fill an area": the box drawn on the floor, and what would go in it
  fillBox: AABB | null = null;
  fillPreview: DiagramItem[] = [];
  fillText = '';
  fillDragging = false;
  /** Where the front rows meet the seating next to them. */
  fillLine: { a: { x: number; y: number }; b: { x: number; y: number } } | null = null;
  /** Kept for the next box, so sections added one at a time match. */
  fillChoices: FillChoices = { sections: 'middle', angle: 30, slanted: false, offset: false, aisles: 0, aislesSide: 0, aislesAll: 2, aisleWidth: 4, middleGap: 4, rowGap: 1.5, chairGap: 0.25, gap: 2, turn: 0 };
  fillLast = '';
  /** Exact numbers of rows and seats, once someone changed them. Otherwise it is whatever fits in the box. */
  fillFixed: FillFixed | null = null;
  /** The block being changed. It is hidden while its new version shows. */
  fillEdit: { groupId: string; ids: Set<string>; recipe: FillRecipe } | null = null;
  private fills: Record<string, FillRecipe> = {}; // by group; only the ones in use are saved

  /** Point out tables that are too close together. */
  checkSpace = remembered('np-check-space') === '1';
  /** Feet to keep between tables. */
  tableSpace = remembered('np-table-space') === 'wide' ? WHEELCHAIR : ARM_SPAN;

  private past: { items: DiagramItem[]; tapes: Tape[] }[] = [];
  private future: { items: DiagramItem[]; tapes: Tape[] }[] = [];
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
    // one name: what the event is called is what the diagram is called
    this.event = { ...emptyEvent(), ...init.event, eventName: isBlankName(init.name, init.room.locationId) ? '' : init.name };
    this.version = init.version;
    this.room = init.room;
    this.snapshots = init.doc.resourceSnapshots ?? {};
    let items = init.doc.items ?? [];
    let tapes = init.doc.tapes ?? [];
    // A manager replaced this room's map with a different resolution: keep items on the same spots.
    const mapW = init.doc.mapW;
    if (mapW && init.room.map.imgW && mapW !== init.room.map.imgW) {
      const move = { k: init.room.map.imgW / mapW, dx: 0, dy: 0 };
      items = moveItems(items, move);
      tapes = moveTapes(tapes, move);
    }
    this.builtIns = builtInsFor(init.room.locationId, init.room.map);
    this.items = this.builtIns ? this.onFloor(withBuiltIns(items, this.builtIns, init.room.map.pxPerFoot)) : items;
    this.tapes = tapes;
    this.fills = { ...init.doc.fills };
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
    return this.resourceById.get(id) ?? (id.endsWith('+chairs') ? builtInDef(id, this.lookup) : this.snapshots[id] ?? builtInDef(id, this.lookup));
  };
  private _resById: Map<string, ResourceDef> | null = null;
  get resourceById() {
    if (!this._resById) this._resById = new Map(this.room.resources.map((r) => [r.id, r]));
    return this._resById;
  }
  /** `move`: how the old map picture lines up with the new one, if the picture was replaced. */
  setRoom(room: RoomData, move?: MapMove) {
    const was = this.room.map;
    this.room = room;
    if (!move && was.imgW && room.map.imgW && was.imgW !== room.map.imgW) move = { k: room.map.imgW / was.imgW, dx: 0, dy: 0 };
    if (move) {
      // keep the furniture on the same spots
      this.items = moveItems(this.items, move);
      this.tapes = moveTapes(this.tapes, move);
      this.past = [];
      this.future = [];
    }
    // this diagram has now been seen on the new map
    if (this.diagramId && !sameMap(mapRef(was), room.map)) this.markDirty();
    this.builtIns = builtInsFor(room.locationId, room.map);
    this._resById = null;
    this.recomputeConflicts();
    this.emit();
  }

  /** What can be added: everything but the furniture that is already standing there. */
  get furniture(): ResourceDef[] {
    const hidden = this.builtIns?.hidden;
    return hidden ? this.room.resources.filter((r) => !hidden.has(r.id)) : this.room.resources;
  }

  /** Items with live preview applied. */
  get liveItems(): DiagramItem[] {
    const t = this.transient;
    if (this.fillEdit) return this.items.filter((i) => !this.fillEdit!.ids.has(i.id));
    if (!t) return this.items;
    const all = this.ghosts.length ? [...this.items, ...this.ghosts] : this.items;
    return all.map((it) => t.get(it.id) ?? it);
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

  // ---------------------------------------------------------------- built-in furniture
  /** Move these back together until the kids tables among them are off the walls. */
  inside(items: DiagramItem[]): { items: DiagramItem[]; dx: number; dy: number } {
    const floor = this.builtIns?.floor;
    if (!floor) return { items, dx: 0, dy: 0 };
    const { dx, dy } = pushInside(items, floor, (i) => this.polys(i));
    return dx || dy ? { items: items.map((i) => ({ ...i, x: i.x + dx, y: i.y + dy })), dx, dy } : { items, dx: 0, dy: 0 };
  }
  /** Same, for a whole diagram: each table on its own. */
  private onFloor(items: DiagramItem[]): DiagramItem[] {
    return this.builtIns?.floor ? items.map((i) => (isBuiltIn(i) ? this.inside([i]).items[0] : i)) : items;
  }

  /** Selected tables whose chairs can be switched on or off. */
  get chairTables(): DiagramItem[] { return this.selectedItems.filter(takesChairs); }
  /** The tables that came with the room. */
  get roomTables(): DiagramItem[] { return this.items.filter(isBuiltIn); }

  setChairs(tables: DiagramItem[], on: boolean) {
    const change = tables.filter((i) => takesChairs(i) && hasChairs(i) !== on);
    if (!change.length) return;
    if (on) {
      const need = change.filter((i) => !isFixed(i)).flatMap((i) => (i.type === 'resource' ? Array<string>(chairsPerTable(i)).fill(`${i.resourceId.split(':')[0]}:kids-chair`) : []));
      const msg = checkInventory(need, this.items, this.lookup);
      if (msg) { this.onMessage(msg); return; }
    }
    const ids = new Set(change.map((i) => i.id));
    this.commit(this.items.map((i) => (ids.has(i.id) && i.type === 'resource' ? withChairs(i, on) : i)));
  }

  private stays() { this.onMessage(this.builtIns?.floor ? 'These tables are always in this room. You can push them to the side.' : 'The South Lobby tables always stay there.'); }
  /** The selection without the furniture that belongs to the room. Says so when nothing else is selected. */
  private movableCopySource(items: DiagramItem[]): DiagramItem[] {
    const out = items.filter((i) => !isBuiltIn(i));
    if (items.length && !out.length) this.stays();
    return out;
  }

  // ---------------------------------------------------------------- history
  /** Commit a new item list as one undoable step. */
  commit(next: DiagramItem[], opts: { coalesce?: string; tapes?: Tape[] } = {}) {
    const t = performance.now();
    const merge = !!opts.coalesce && opts.coalesce === this.lastCoalesce.key && t - this.lastCoalesce.t < 900;
    if (!merge) {
      this.past.push({ items: this.items, tapes: this.tapes });
      if (this.past.length > 150) this.past.shift();
    }
    this.lastCoalesce = { key: opts.coalesce ?? '', t };
    this.future = [];
    if (next !== this.items && (this.tool === 'measure' || this.tool === 'fill')) this.tool = 'select'; // back to moving things
    if (this.tool !== 'fill') this.clearFill();
    this.items = this.onFloor(next);
    if (opts.tapes) this.tapes = opts.tapes;
    this.transient = null;
    this.ghosts = [];
    this.afterChange();
  }

  setTapes(tapes: Tape[]) { this.commit(this.items, { tapes }); }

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
    if (this.fillEdit) { this.setTool('select'); return; }
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push({ items: this.items, tapes: this.tapes });
    this.items = prev.items;
    this.tapes = prev.tapes;
    this.transient = null;
    this.ghosts = [];
    this.afterChange();
  }
  redo() {
    if (this.fillEdit) return;
    const next = this.future.pop();
    if (!next) return;
    this.past.push({ items: this.items, tapes: this.tapes });
    this.items = next.items;
    this.tapes = next.tapes;
    this.transient = null;
    this.ghosts = [];
    this.afterChange();
  }

  markDirty() {
    this.saveState = this.saveState === 'conflict' ? 'conflict' : 'dirty';
    this.onDirty();
  }

  setName(eventName: string) { this.setEvent({ ...this.event, eventName }); }
  setEvent(e: EventInfo) {
    this.event = e;
    this.name = e.eventName.trim() || blankName(this.room.locationId);
    this.markDirty();
    this.emit();
  }

  // ---------------------------------------------------------------- selection
  /** Expand ids to include every member of their groups. */
  expandGroups(ids: string[]): string[] {
    const want = new Set(ids);
    const groups = new Set(this.items.filter((i) => i.groupId && want.has(i.id)).map((i) => i.groupId!));
    if (!groups.size) return ids;
    const out = new Set(ids);
    for (const it of this.items) if (it.groupId && groups.has(it.groupId)) out.add(it.id);
    return [...out];
  }

  select(ids: string[]) {
    const next = this.expandGroups(ids);
    if (next.length === this.selection.length && next.every((id, i) => id === this.selection[i])) return;
    if (this.mode === 'resourceEdit') return; // locked while editing a resource
    if (next.length && (this.tool === 'measure' || this.tool === 'fill')) { this.tool = 'select'; this.clearFill(); } // picked something up: done measuring
    this.selection = next;
    this.frame = this.computeFrame();
    this.emit();
  }

  get selectedItems(): DiagramItem[] {
    const s = new Set(this.selection);
    return this.items.filter((i) => s.has(i.id));
  }

  computeFrame(): Frame | null {
    const sel = new Set(this.selection);
    const items = this.liveItems.filter((i) => sel.has(i.id));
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

  /** Every tap adds or takes away, and a drag on the floor draws a box, on phones too. */
  several = false;
  setSeveral(on: boolean) {
    if (on && this.tool !== 'select') this.setTool('select');
    this.several = on;
    this.emit();
  }

  setTool(tool: Tool) {
    this.several = false;
    const back = tool === 'select' && this.fillEdit ? [...this.fillEdit.ids] : null; // stopped changing a block: it is still selected
    if (tool === 'measure' || tool === 'fill') this.select([]);
    this.tool = tool;
    this.clearFill();
    if (back) { this.selection = back; this.frame = this.computeFrame(); }
    this.emit();
  }

  // ---------------------------------------------------------------- locking
  get selectionLocked(): boolean { return this.selectedItems.some((i) => i.locked); }

  toggleLock() {
    if (!this.selection.length) return;
    if (this.selectedItems.some(isFixed)) { this.stays(); return; }
    const lock = !this.selectionLocked;
    const s = new Set(this.selection);
    this.commit(this.items.map((i) => (s.has(i.id) ? { ...i, locked: lock || undefined } : i)));
  }

  /** True (and tells the user why) when the selection can't be changed. */
  private blocked(): boolean {
    if (!this.selectionLocked) return false;
    if (this.selectedItems.some(isFixed)) { this.stays(); return true; }
    this.onMessage(this.selection.length > 1 ? 'These items are locked. Unlock them first.' : 'This item is locked. Unlock it first.');
    return true;
  }

  // ---------------------------------------------------------------- lining up
  /** What moves as one when lining up: each group, and each loose item. */
  get selectionUnits(): DiagramItem[][] {
    const units = new Map<string, DiagramItem[]>();
    for (const i of this.selectedItems) {
      const k = i.groupId ?? i.id;
      const u = units.get(k);
      if (u) u.push(i); else units.set(k, [i]);
    }
    return [...units.values()];
  }

  private moveUnits(moves: { items: DiagramItem[]; dx: number; dy: number }[]) {
    const by = new Map<string, { dx: number; dy: number }>();
    for (const m of moves) if (Math.abs(m.dx) > 0.001 || Math.abs(m.dy) > 0.001) for (const i of m.items) by.set(i.id, m);
    if (!by.size) return;
    this.commit(this.items.map((i) => { const m = by.get(i.id); return m ? { ...i, x: i.x + m.dx, y: i.y + m.dy } : i; }));
  }

  /** Line up edges or centers. axis 'x' lines up left/center/right; 'y' lines up top/middle/bottom. */
  align(axis: 'x' | 'y', at: 'start' | 'center' | 'end') {
    if (this.blocked()) return;
    const units = this.selectionUnits.map((items) => ({ items, b: unionAABB(items.map((i) => this.aabb(i))) }));
    if (units.length < 2) return;
    const all = unionAABB(units.map((u) => u.b));
    const pos = (b: AABB) => {
      const [lo, hi] = axis === 'x' ? [b.minX, b.maxX] : [b.minY, b.maxY];
      return at === 'start' ? lo : at === 'end' ? hi : (lo + hi) / 2;
    };
    this.moveUnits(units.map((u) => { const d = pos(all) - pos(u.b); return { items: u.items, dx: axis === 'x' ? d : 0, dy: axis === 'y' ? d : 0 }; }));
  }

  /** Make the gaps between items equal. The two outermost items stay where they are. */
  distribute(axis: 'x' | 'y') {
    if (this.blocked()) return;
    const lo = axis === 'x' ? 'minX' : 'minY', hi = axis === 'x' ? 'maxX' : 'maxY';
    const units = this.selectionUnits.map((items) => ({ items, b: unionAABB(items.map((i) => this.aabb(i))) }));
    if (units.length < 3) return;
    units.sort((a, b) => a.b[lo] + a.b[hi] - (b.b[lo] + b.b[hi]));
    const first = units[0].b, last = units[units.length - 1].b;
    const inner = units.slice(1, -1);
    const gap = (last[lo] - first[hi] - inner.reduce((n, u) => n + u.b[hi] - u.b[lo], 0)) / (units.length - 1);
    let at = first[hi] + gap;
    this.moveUnits(inner.map((u) => {
      const d = at - u.b[lo];
      at += u.b[hi] - u.b[lo] + gap;
      return { items: u.items, dx: axis === 'x' ? d : 0, dy: axis === 'y' ? d : 0 };
    }));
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

  // ---------------------------------------------------------------- filling an area
  private clearFill() { this.fillBox = null; this.fillPreview = []; this.fillLine = null; this.fillFixed = null; if (this.fillEdit) { this.fillEdit = null; this.recomputeConflicts(); } }

  /** What goes in the box, or exactly the numbers that were asked for (then the box follows). */
  planFill(resourceId: string, o: Omit<FillShape, 'itemW' | 'itemH'>, middleGap: number, quarter: number): FillPlan {
    const def = this.lookup(resourceId)!, ppf = this.ppf;
    const shape: FillShape = { ...o, itemW: def.width, itemH: def.height };
    const none: FillPlan = { items: [], skipped: 0, line: null, needsDepth: false, needsFront: 0, level: false, made: null, recipe: null };
    if (this.fillFixed) {
      const laid = this.layFill(resourceId, shape, this.fillFixed);
      if (laid.all.length) this.fillBox = this.fillFixed.turn % 90 ? null : unionAABB(laid.all.map((i) => this.aabb(i)));
      return { ...none, ...laid, made: this.fillFixed };
    }
    const b = this.fillBox;
    if (!b) return none;
    const turn = quarter * 90, w = (b.maxX - b.minX) / ppf, h = (b.maxY - b.minY) / ppf, [lw, lh] = turn % 180 ? [h, w] : [w, h];
    const near = o.sections === 'middle' || o.sections === 'all' ? null : this.seatingBeside(o.sections, turn, o.aisleWidth);
    const fit = fitFill({ ...shape, w: lw, h: lh, middleGap, near });
    if (!fit) return none;
    const at = (x: number, y: number) => { const p = rotatePt(x - lw / 2, y - lh / 2, turn); return { x: (b.minX + b.maxX) / 2 + p.x * ppf, y: (b.minY + b.maxY) / 2 + p.y * ppf }; };
    const made: FillFixed = { size: fit.size, gap: fit.gap, origin: at(fit.at.x, fit.at.y), turn };
    const line = near && fit.level ? { a: at(Math.min(0, near.x0), near.front), b: at(Math.max(lw, near.x1), near.front) } : null;
    return { ...this.layFill(resourceId, { ...shape, aisles: fit.aisles }, made), made, line, needsDepth: fit.needsDepth, needsFront: fit.needsFront, level: fit.level };
  }

  /** Every piece of a block on the floor. Leaves out spots where something already is, areas that are off limits, and spots outside the room. */
  private layFill(resourceId: string, shape: FillShape, f: FillFixed, ignore = this.fillEdit?.ids): { all: DiagramItem[]; items: DiagramItem[]; skipped: number; recipe: FillRecipe | null } {
    const def = this.lookup(resourceId)!, ppf = this.ppf;
    const spots = buildFill(shape, f.size, f.gap);
    const all: DiagramItem[] = spots.map((s) => {
      const p = rotatePt(s.x, s.y, f.turn);
      return { id: uid(), type: 'resource', resourceId, x: f.origin.x + p.x * ppf, y: f.origin.y + p.y * ppf, rotation: norm(s.rotation + f.turn) };
    });
    if (!all.length || all.length > MAX_AT_ONCE) return { all, items: all, skipped: 0, recipe: null };
    const b = unionAABB(all.map((i) => this.aabb(i)));
    const others = ignore ? this.items.filter((i) => !ignore.has(i.id)) : this.items;

    // things in the way. A shape drawn around all of it is a background, not an obstacle.
    const inWay = others.filter((i) => {
      if (i.type === 'text' || (i.type === 'shape' && i.shape === 'line')) return false;
      const a = this.aabb(i);
      return aabbOverlap(a, b, 0) && !(i.type === 'shape' && a.minX <= b.minX && a.minY <= b.minY && a.maxX >= b.maxX && a.maxY >= b.maxY);
    }).map((i) => ({ box: this.aabb(i), polys: this.polys(i) }));
    const tables = hasTable(def, this.lookup) ? tablePieces(others, this.lookup, ppf) : [];
    const offLimits = findConflicts({ items: all, lookup: this.lookup, ppf, zones: this.map.zones, bounds: this.map.imgW ? this.bounds : null });
    let anchor: FillRecipe['anchor'] | null = null;
    const items = all.filter((i, n) => {
      if (offLimits.has(i.id)) return false;
      const polys = this.polys(i), box = polyAABB(polys);
      if (inWay.some((o) => aabbOverlap(o.box, box) && o.polys.some((p) => polys.some((q) => polysOverlap(p, q))))) return false;
      if (tables.length && tablePieces([i], this.lookup, ppf).some((t) => tableNear(t, tables, this.tableSpace, ppf))) return false;
      anchor ??= { id: i.id, x: spots[n].x, y: spots[n].y, rotation: spots[n].rotation };
      return true;
    });
    const { itemW: _w, itemH: _h, ...rest } = shape;
    return { all, items, skipped: all.length - items.length, recipe: anchor && { resourceId, shape: rest, size: f.size, gap: f.gap, anchor } };
  }

  /** The box was dragged somewhere else. Exact numbers move along. */
  moveFillBox(box: AABB) {
    const was = this.fillBox;
    if (was && this.fillFixed) this.fillFixed = { ...this.fillFixed, origin: { x: this.fillFixed.origin.x + box.minX - was.minX, y: this.fillFixed.origin.y + box.minY - was.minY } };
    this.fillBox = box;
  }

  /** The filled block that is selected, if its rows can still be changed. */
  get selectedFill(): { groupId: string; recipe: FillRecipe; fixed: FillFixed } | null {
    if (!this.selectionIsGroup || this.selectionLocked) return null;
    const groupId = this.selectedItems[0].groupId!, recipe = this.fills[groupId], piece = recipe && this.itemById(recipe.anchor.id);
    if (!piece || piece.groupId !== groupId || !this.lookup(recipe.resourceId)) return null;
    const turn = norm(piece.rotation - recipe.anchor.rotation), p = rotatePt(recipe.anchor.x, recipe.anchor.y, turn);
    const quarter = Math.round(turn / 90) * 90;
    return { groupId, recipe, fixed: { size: recipe.size, gap: recipe.gap, turn: Math.abs(turn - quarter) < 0.01 ? quarter % 360 : turn, origin: { x: piece.x - p.x * this.ppf, y: piece.y - p.y * this.ppf } } };
  }

  /** Other numbers of rows or seats for the selected block, right away. */
  resizeFill(size: FillSize) {
    const f = this.selectedFill;
    if (!f) return;
    const def = this.lookup(f.recipe.resourceId)!, ids = new Set(this.selection);
    const laid = this.layFill(f.recipe.resourceId, { ...f.recipe.shape, itemW: def.width, itemH: def.height }, { ...f.fixed, size }, ids);
    if (laid.all.length > MAX_AT_ONCE) { this.onMessage(`${MAX_AT_ONCE} at a time is the most.`); return; }
    if (laid.items.length && laid.recipe) this.putFill(laid.items, laid.recipe, ids, 'resize-fill');
  }

  /** Change the angle, aisles and everything else of the selected block. */
  startFillEdit(): boolean {
    const f = this.selectedFill;
    if (!f) return false;
    const { recipe: { shape, gap, resourceId }, fixed } = f, def = this.lookup(resourceId)!, ids = new Set(this.selection), was = this.fillChoices;
    this.setTool('fill');
    this.fillEdit = { groupId: f.groupId, ids, recipe: f.recipe };
    this.fillFixed = fixed;
    this.fillChoices = {
      ...was, sections: shape.sections, angle: shape.angle, slanted: shape.slanted, offset: shape.offset, aisleWidth: shape.aisleWidth,
      ...(shape.sections === 'middle' ? { aisles: shape.aisles } : shape.sections === 'all' ? { aislesAll: shape.aisles } : { aislesSide: shape.aisles }),
      middleGap: gap || was.middleGap, turn: Math.round(fixed.turn / 90) % 4,
      ...(isChair(def) ? { rowGap: shape.gapY, chairGap: shape.gapX } : hasTable(def, this.lookup) ? {} : { gap: shape.gapX }),
    };
    this.recomputeConflicts();
    this.emit();
    return true;
  }

  /** Another kind of sections. A block that is being changed keeps its numbers as far as they go. */
  setFillSections(to: Sections) {
    const f = this.fillFixed;
    if (!f || (!this.fillEdit && this.fillBox)) { this.fillFixed = null; return; } // fits the box again
    const { middle, left, right } = f.size;
    const side = left ?? right ?? { rows: middle!.rows, n: Math.max(1, Math.round(middle!.n / 2)) };
    this.fillFixed = { ...f, gap: to === 'both' ? this.fillChoices.middleGap : 0, size: {
      ...(to === 'middle' || to === 'all' ? { middle: middle ?? side } : {}),
      ...(to === 'left' || to === 'both' || to === 'all' ? { left: left ?? side } : {}),
      ...(to === 'right' || to === 'both' || to === 'all' ? { right: right ?? side } : {}),
    } };
  }
  /** A quarter turn, around the middle of the block. */
  turnFill() {
    const f = this.fillFixed;
    if (!f) return;
    const b = this.fillBox ?? unionAABB(this.fillPreview.map((i) => this.aabb(i))), cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    const p = rotatePt(f.origin.x - cx, f.origin.y - cy, 90);
    this.fillFixed = { ...f, turn: norm(f.turn + 90), origin: { x: cx + p.x, y: cy + p.y } };
  }

  /** Straight rows that angled sections belong next to: the box reaches up to them, over their edge, or around them. */
  private seatingBeside(side: 'left' | 'right' | 'both', turn: number, aisle: number): Neighbor | null {
    const b = this.fillBox!, ppf = this.ppf, cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    const [w, h] = turn % 180 ? [(b.maxY - b.minY) / ppf, (b.maxX - b.minX) / ppf] : [(b.maxX - b.minX) / ppf, (b.maxY - b.minY) / ppf];
    const reach = aisle + 3;
    const seats: { x0: number; x1: number; front: number }[] = [];
    for (const i of this.liveItems) {
      if (i.type !== 'resource' || Math.abs(norm(i.rotation - turn + 180) - 180) > 1) continue;
      const def = this.lookup(i.resourceId);
      if (!def || !isChair(def)) continue;
      const p = rotatePt((i.x - cx) / ppf, (i.y - cy) / ppf, -turn), x = p.x + w / 2, y = p.y + h / 2;
      if (y > 0 && y < h && x > -reach && x < w + reach) seats.push({ x0: x - def.width / 2, x1: x + def.width / 2, front: y - def.height / 2 });
    }
    if (seats.length < 4) return null; // a few loose chairs are not a section
    const x0 = Math.min(...seats.map((s) => s.x0)), x1 = Math.max(...seats.map((s) => s.x1));
    if (side === 'left' && x0 < w * 0.4) return null;
    if (side === 'right' && x1 > w * 0.6) return null;
    if (side === 'both' && (x0 < w * 0.1 || x1 > w * 0.9)) return null;
    // the front of the rows closest to the aisle
    const edge = seats.filter((s) => (side === 'left' ? s.x0 < x0 + 6 : side === 'right' ? s.x1 > x1 - 6 : true));
    return { x0, x1, front: Math.min(...edge.map((s) => s.front)) };
  }

  /** Put the planned furniture in the room, as one group. */
  placeFill(recipe: FillRecipe | null): boolean {
    return this.putFill(this.fillPreview, recipe, this.fillEdit?.ids);
  }

  private putFill(fresh: DiagramItem[], recipe: FillRecipe | null, instead?: Set<string>, coalesce?: string): boolean {
    const rest = instead ? this.items.filter((i) => !instead.has(i.id)) : this.items;
    const msg = checkInventory(fresh.flatMap((i) => (i.type === 'resource' ? [i.resourceId] : [])), rest, this.lookup);
    if (msg) { this.onMessage(msg); return false; }
    const groupId = fresh.length > 1 ? uid() : undefined; // always a new one, so undo finds the old numbers again
    if (groupId && recipe) this.fills[groupId] = recipe;
    const was = instead ? this.items.findIndex((i) => instead.has(i.id)) : -1, layer = was < 0 ? rest.length : was; // stays at the same height in the pile
    const placed = fresh.map((i) => ({ ...i, groupId }));
    this.commit([...rest.slice(0, layer), ...placed, ...rest.slice(layer)], { coalesce });
    this.selection = placed.map((i) => i.id);
    this.frame = this.computeFrame();
    this.emit();
    return true;
  }

  // ---------------------------------------------------------------- walking space
  setCheckSpace(on: boolean) { this.checkSpace = on; remember('np-check-space', on ? '1' : ''); this.emit(); }
  setTableSpace(feet: number) { this.tableSpace = feet; remember('np-table-space', feet === WHEELCHAIR ? 'wide' : ''); this.emit(); }

  private tight: { items: DiagramItem[]; ppf: number; space: number; rev: number; spots: TightSpot[] } | null = null;
  /** Places where tables are too close, for what is on screen right now (also mid-drag). */
  get tightSpots(): TightSpot[] {
    if (!this.checkSpace) return [];
    const items = this.liveItems, t = this.tight;
    if (t && t.items === items && t.ppf === this.ppf && t.space === this.tableSpace && t.rev === this.rev) return t.spots;
    const spots = tightSpots(items, this.lookup, this.ppf, this.tableSpace);
    this.tight = { items, ppf: this.ppf, space: this.tableSpace, rev: this.rev, spots };
    return spots;
  }

  addText(at?: { x: number; y: number }) {
    const c = at ?? this.viewCenter();
    const v = this.viewport;
    const fontSize = Math.max(this.ppf * 1.2, (v.maxX - v.minX) / 40);
    const item: TextItem = { id: uid(), type: 'text', x: c.x, y: c.y, rotation: 0, text: NEW_TEXT, fontSize, color: '#1f1f1f', background: '#ffffff', showBackground: true, opacity: 1 };
    this.commit([...this.items, item]);
    this.select([item.id]);
    return item.id;
  }

  addShape(shape: ShapeItem['shape'], at?: { x: number; y: number }, line: 'plain' | 'arrow' | 'curved' | 'both' = 'plain') {
    const c = at ?? this.viewCenter();
    const v = this.viewport;
    const size = Math.min(v.maxX - v.minX, v.maxY - v.minY) / 6;
    const item: ShapeItem = {
      id: uid(), type: 'shape', shape, x: c.x, y: c.y, rotation: 0,
      width: shape === 'line' ? size * 1.5 : shape === 'rect' ? size * 1.4 : size,
      height: shape === 'line' ? Math.max(2, size / (line === 'plain' ? 30 : 20)) : size,
      fill: line !== 'plain' ? '#d9363e' : shape === 'line' ? '#1f1f1f' : '#f2c94c', opacity: shape === 'line' ? 1 : 0.6, cornerRadius: 0,
      ...(line !== 'plain' ? { tipEnd: true } : {}), ...(line === 'both' ? { tipStart: true } : {}), ...(line === 'curved' ? { bendX: 0, bendY: -size * 0.45 } : {}),
    };
    this.commit([...this.items, item]);
    this.select([item.id]);
  }

  /** Apply a property change to selected items. `coalesce` merges rapid edits (typing) into one undo step. */
  updateItems(patch: (it: DiagramItem) => DiagramItem | null, opts: { ids?: string[]; coalesce?: string } = {}) {
    const s = new Set(opts.ids ?? this.selection);
    let changed = false;
    const next = this.items.map((it) => {
      if (!s.has(it.id) || it.locked) return it;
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
    if (!this.selection.length || this.blocked()) return;
    const s = new Set(this.selection);
    const left = this.items.filter((i) => !s.has(i.id) || isBuiltIn(i));
    if (this.selectedItems.some(isBuiltIn)) this.stays();
    if (left.length === this.items.length) return;
    this.selection = [];
    this.several = false;
    this.commit(left);
  }

  get canPaste() { return !!this.clipboard?.length; }
  selectAll() { this.select(this.items.filter((i) => !i.locked).map((i) => i.id)); }
  toggleSnap() { this.snapEnabled = !this.snapEnabled; this.emit(); }
  turnSelection() { this.rotateSelectionTo(((this.frame?.angle ?? 0) + 90) % 360); }

  copy() {
    if (!this.selection.length) return false;
    const source = this.movableCopySource(this.selectedItems);
    if (!source.length) return false;
    this.clipboard = source.map((i) => ({ ...i }));
    this.pasteCount = 0;
    return true;
  }

  /** Independent copies: new ids, new group ids (never joins the original group), never locked. */
  cloneItems(source: DiagramItem[]): DiagramItem[] {
    const groupMap = new Map<string, string>();
    return source.map((i) => {
      const n = { ...i, id: uid(), locked: undefined } as DiagramItem;
      if (i.groupId) {
        if (!groupMap.has(i.groupId)) groupMap.set(i.groupId, uid());
        n.groupId = groupMap.get(i.groupId)!;
        const recipe = this.fills[i.groupId];
        if (recipe?.anchor.id === i.id) this.fills[n.groupId] = { ...recipe, anchor: { ...recipe.anchor, id: n.id } };
      }
      return n;
    });
  }

  /** Alt+drag: start dragging copies of the selection. Null if there aren't enough of something. */
  startCopyDrag(): DiagramItem[] | null {
    const source = this.movableCopySource(this.selectedItems);
    if (!source.length) return null;
    const msg = checkInventory(source.flatMap((i) => (i.type === 'resource' ? [i.resourceId] : [])), this.items, this.lookup);
    if (msg) { this.onMessage(msg); return null; }
    this.ghosts = this.cloneItems(source);
    this.selection = this.ghosts.map((i) => i.id);
    return this.ghosts;
  }

  /** Paste clipboard (or duplicate selection) as brand-new, independent items. */
  paste(source = this.clipboard, offsetMode: 'paste' | 'duplicate' = 'paste', at?: { x: number; y: number }) {
    if (!source?.length) return;
    const msg = checkInventory(source.filter((i) => i.type === 'resource').map((i) => (i as any).resourceId), this.items, this.lookup);
    if (msg) { this.onMessage(msg); return; }
    const fresh = this.cloneItems(source);
    const b = unionAABB(fresh.map((i) => this.aabb(i)));
    const v = this.viewport;
    this.pasteCount++;
    const off = this.ppf * 1.5 * (offsetMode === 'duplicate' ? 1 : this.pasteCount);
    let dx = off, dy = off;
    const fits = b.minX + dx >= v.minX && b.maxX + dx <= v.maxX && b.minY + dy >= v.minY && b.maxY + dy <= v.maxY;
    if (at || !fits) {
      // put it where they asked, or in the middle of what they're looking at
      const c = at ?? this.viewCenter();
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
    this.paste(this.movableCopySource(this.selectedItems), 'duplicate');
  }

  toggleGroup() {
    if (this.blocked()) return;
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
      if (target < 0) target = top + 1; // nothing touching: one layer
    } else {
      const bottom = Math.min(...selIdx);
      for (let i = bottom - 1; i >= 0; i--) if (!sel.has(items[i].id) && aabbOverlap(this.aabb(items[i]), box)) { target = i; break; }
      if (target < 0) target = bottom - 1;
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
    if (!this.selection.length || this.selectionLocked) return;
    const s = new Set(this.selection);
    const f = this.frame;
    const back = this.inside(this.selectedItems.map((i) => ({ ...i, x: i.x + dx, y: i.y + dy })));
    dx += back.dx; dy += back.dy;
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
    this.commit(this.items.map((i) => (s.has(i.id) ? { ...i, x: i.x + dx, y: i.y + dy } : i)), { coalesce: 'nudge' });
    if (f) { this.frame = { ...f, cx: f.cx + dx, cy: f.cy + dy }; this.emit(); }
  }

  /** Rotate selection by delta degrees around the frame center (used by sidebar input). */
  rotateSelectionTo(deg: number) {
    const f = this.frame;
    if (!f || this.blocked()) return;
    const delta = deg - f.angle;
    const s = new Set(this.selection);
    const { items, dx, dy } = this.inside(this.items.filter((i) => s.has(i.id)).map((i) => {
      const p = rotatePt(i.x - f.cx, i.y - f.cy, delta);
      return { ...i, x: f.cx + p.x, y: f.cy + p.y, rotation: norm(i.rotation + delta) };
    }));
    const turned = new Map(items.map((i) => [i.id, i]));
    this.commit(this.items.map((i) => turned.get(i.id) ?? i));
    this.frame = { ...f, cx: f.cx + dx, cy: f.cy + dy, angle: norm(f.angle + delta) };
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
      const d = this.resourceById.get(id) ?? this.lookup(id);
      if (d) snaps[id] = d;
    }
    const groups = new Set(this.items.map((i) => i.groupId));
    const fills = Object.fromEntries(Object.entries(this.fills).filter(([g]) => groups.has(g)));
    return { items: this.items, resourceSnapshots: snaps, fills: Object.keys(fills).length ? fills : undefined, tapes: this.tapes.length ? this.tapes : undefined, roomConfigVersion: this.room.configVersion, mapW: this.map.imgW || undefined, map: mapRef(this.map) };
  }
}

export const norm = (d: number) => ((Math.round(d * 100) / 100) % 360 + 360) % 360;

/** Small choices kept in this browser. */
const remembered = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const remember = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };
