// Actions that need the server, dialogs or the canvas engine (manager tools,
// event details, text editing). Keeps Sidebar/Toolbar components simple.
import { compareMaps } from './mapChange';
import { mapRef, type MapMove } from '../../shared/mapVersion';
import type { Rect, ResourceDef, ShapeItem } from '../../shared/types';
import { itemPieces, polyAABB } from '../../shared/geometry';
import type { RowLayout } from '../../shared/rows';
import { api } from '../api';
import { alertDialog, confirmDialog, promptDialog, toast } from '../ui/dialogs';
import type { CanvasEngine } from './engine';
import { loadImage } from './sheet';
import { uid, type EditorStore } from './store';

export interface ControllerHooks {
  editEvent: () => void;
  editText: (id: string) => void;
  makeRows: (resourceId?: string) => void;
  /** Draw a box on the floor and fill it. */
  fillArea: (resourceId?: string) => void;
  /** Something was just added from the panel. `again` adds another one. */
  added: (name: string, again?: () => void) => void;
  setImage: (img: HTMLImageElement | null) => void;
}

const DRAFT_ID = 'draft:new-resource';

export class EditorController {
  engine: CanvasEngine | null = null;
  constructor(private store: EditorStore, private hooks: ControllerHooks) {}

  editEvent() { this.hooks.editEvent(); }
  editText(id: string) { this.hooks.editText(id); }
  /** Add from the furniture panel or a menu. */
  addResource(id: string) {
    const n = this.store.items.length;
    this.store.addResource(id);
    if (this.store.items.length > n) this.hooks.added(this.store.lookup(id)?.name ?? 'Item', () => this.addResource(id));
  }
  addShape(shape: ShapeItem['shape']) {
    this.store.addShape(shape);
    this.hooks.added({ rect: 'Rectangle', ellipse: 'Circle', triangle: 'Triangle', line: 'Line' }[shape]);
  }
  addArrow(kind: 'arrow' | 'curved' | 'both') {
    this.store.addShape('line', undefined, kind);
    this.hooks.added('Arrow');
  }
  makeRows(resourceId?: string) { this.hooks.makeRows(resourceId); }
  fillArea(resourceId?: string) { this.hooks.fillArea(resourceId); }

  /** Returns false (after explaining why) if the rows couldn't be placed. */
  placeRows(resourceId: string, layout: RowLayout): boolean {
    const s = this.store;
    const v = s.viewport;
    // zoomed in too far to see the whole block: show the whole room first
    if (layout.w * s.ppf > v.maxX - v.minX || layout.h * s.ppf > v.maxY - v.minY) this.engine?.fit();
    if (!s.addRows(resourceId, layout)) return false;
    toast('Added as one group. Drag it into place, or Ungroup to move single pieces.', 'success', 5000);
    return true;
  }

  private async reloadRoom(move?: MapMove) {
    const room = await api.room(this.store.room.locationId);
    const old = this.store.map, oldUrl = old.imageUrl;
    if (!move && oldUrl && room.map.imageUrl && old.rev !== room.map.rev) {
      const [a, b] = await Promise.all([loadImage(oldUrl), loadImage(room.map.imageUrl)]).catch(() => [null, null]);
      const fit = a && b && await compareMaps(mapRef(old), a, room.map, b).catch(() => null);
      if (fit && fit.sure) move = fit.move;
    }
    this.store.setRoom(room, move);
    if (room.map.imageUrl !== oldUrl) {
      const img = room.map.imageUrl ? await loadImage(room.map.imageUrl).catch(() => null) : null;
      this.hooks.setImage(img);
    }
    this.engine?.invalidate();
    return { room, move };
  }

  private fail(e: unknown) {
    toast(e instanceof Error ? e.message : 'Something went wrong.', 'error', 5000);
  }

  // ---------------------------------------------------------------- resources
  startResourceEdit(resourceId: string) {
    const s = this.store;
    const def = s.resourceById.get(resourceId);
    if (!def) { toast('This item is no longer part of the room furniture list.', 'error'); return; }
    s.resourceDraft = structuredClone(def);
    s.resourceOriginal = structuredClone(def);
    s.resourceIsNew = false;
    // lock selection to a single instance of the resource being edited
    const keep = s.selection.find((id) => { const i = s.itemById(id); return i?.type === 'resource' && i.resourceId === resourceId; });
    s.selection = keep ? [keep] : [];
    s.frame = s.computeFrame();
    s.mode = 'resourceEdit';
    s.emit();
  }

  updateDraft(p: Partial<ResourceDef>) {
    const s = this.store;
    if (!s.resourceDraft) return;
    s.resourceDraft = { ...s.resourceDraft, ...p };
    s.frame = s.computeFrame();
    s.recomputeConflicts();
    s.emit();
  }

  resetResource() {
    const s = this.store;
    if (!s.resourceOriginal) return;
    s.resourceDraft = structuredClone(s.resourceOriginal);
    s.frame = s.computeFrame();
    s.recomputeConflicts();
    s.emit();
  }

  exitResourceEdit() {
    const s = this.store;
    if (s.resourceIsNew) {
      s.items = s.items.filter((i) => !(i.type === 'resource' && i.resourceId === DRAFT_ID));
      s.selection = [];
    }
    s.resourceDraft = null;
    s.resourceOriginal = null;
    s.resourceIsNew = false;
    s.mode = 'normal';
    s.frame = s.computeFrame();
    s.recomputeConflicts();
    s.emit();
  }

  async saveResource() {
    const s = this.store;
    const d = s.resourceDraft;
    if (!d) return;
    if (!d.name.trim()) { toast('Please give the resource a name.', 'error'); return; }
    const ok = await confirmDialog({
      title: 'Save to room resource library?',
      message: <>Save these changes to this room's resource library? The updated resource will be available to everyone creating diagrams for this location.</>,
      confirm: 'Save Changes',
    });
    if (!ok) return;
    try {
      if (s.resourceIsNew) {
        const { id: _id, ...rest } = d;
        const { resource } = await api.createResource(s.room.locationId, rest);
        s.items = s.items.map((i) => (i.type === 'resource' && i.resourceId === DRAFT_ID ? { ...i, resourceId: resource.id } : i));
        s.markDirty();
      } else {
        await api.updateResource(s.room.locationId, d);
      }
      s.resourceDraft = null;
      s.resourceOriginal = null;
      s.resourceIsNew = false;
      s.mode = 'normal';
      await this.reloadRoom();
      s.frame = s.computeFrame();
      s.emit();
      toast('Resource saved for this room.', 'success');
    } catch (e) { this.fail(e); }
  }

  async deleteResource() {
    const s = this.store;
    const d = s.resourceOriginal;
    if (!d) return;
    const ok = await confirmDialog({
      title: `Delete "${d.name}" permanently?`,
      message: 'It will be removed from this room\'s furniture list for everyone. Diagrams that already use it will keep showing it as they were saved.',
      confirm: 'Delete permanently', danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteResource(s.room.locationId, d.id);
      s.snapshots[d.id] = d; // keep this diagram's copies drawing correctly
      d.parts?.forEach((p) => { const r = s.resourceById.get(p.resourceId); if (r) s.snapshots[r.id] = r; });
      s.resourceDraft = null;
      s.resourceOriginal = null;
      s.mode = 'normal';
      await this.reloadRoom();
      s.markDirty();
      toast('Resource deleted.', 'success');
    } catch (e) { this.fail(e); }
  }

  addNewResource() {
    const s = this.store;
    const draft: ResourceDef = {
      id: DRAFT_ID, locationId: s.room.locationId, name: 'New Resource', shape: 'rect', width: 4, height: 2.5,
      color: '#7f8c9a', opacity: 1, cornerRadius: 0, quantity: null, showName: true, affectedByBoundaries: true,
      respectsRestrictedAreas: true, sort: 9999,
    };
    s.resourceDraft = draft;
    s.resourceOriginal = structuredClone(draft);
    s.resourceIsNew = true;
    const c = s.viewCenter();
    const item = { id: uid(), type: 'resource' as const, resourceId: DRAFT_ID, x: c.x, y: c.y, rotation: 0 };
    s.items = [...s.items, item];
    s.selection = [item.id];
    s.frame = s.computeFrame();
    s.mode = 'resourceEdit';
    s.emit();
  }

  /** Manager: turn the selected furniture into one reusable arrangement. */
  async saveAsComposite() {
    const s = this.store;
    const items = s.selectedItems.filter((i) => i.type === 'resource');
    if (items.length < 2) return;
    const name = await promptDialog({ title: 'Save as room resource', label: 'Name for this arrangement', placeholder: 'e.g. Round Table with 8 Chairs', confirm: 'Save' });
    if (!name) return;
    const ppf = s.ppf;
    const pieces = items.flatMap((i) => itemPieces(i, s.lookup, ppf));
    const b = polyAABB(pieces.map((p) => p.poly));
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    const parts = pieces.map((p) => ({
      resourceId: p.resource.id,
      dx: Math.round(((p.x - cx) / ppf) * 1000) / 1000,
      dy: Math.round(((p.y - cy) / ppf) * 1000) / 1000,
      rotation: Math.round((((p.rotation % 360) + 360) % 360) * 100) / 100,
    }));
    if (parts.some((p) => !s.resourceById.has(p.resourceId))) { toast('Some of these items are no longer in the room list.', 'error'); return; }
    // the largest piece goes last in the list so it draws on top
    const area = (id: string) => { const r = s.resourceById.get(id)!; return r.width * r.height; };
    parts.sort((a, b2) => area(b2.resourceId) - area(a.resourceId));
    try {
      await api.createResource(s.room.locationId, {
        name, shape: 'rect', width: (b.maxX - b.minX) / ppf, height: (b.maxY - b.minY) / ppf, color: '#888888', opacity: 1,
        cornerRadius: 0, quantity: null, showName: false, affectedByBoundaries: true, respectsRestrictedAreas: true, parts,
      });
      await this.reloadRoom();
      toast(`"${name}" added to this room's furniture.`, 'success');
    } catch (e) { this.fail(e); }
  }

  // ---------------------------------------------------------------- map editing
  enterMapEdit() {
    const s = this.store;
    if (!s.map.imgW) toast('This room has no floor plan yet. Use "Replace image" to upload one.');
    s.mapDraft = { pxPerFoot: s.map.pxPerFoot, calibrated: s.map.calibrated, crop: { ...s.map.crop }, zones: s.map.zones.map((z) => ({ ...z })), selectedZone: null, measuring: null };
    s.selection = [];
    s.frame = null;
    s.mode = 'mapEdit';
    s.emit();
    this.engine?.refit();
  }

  exitMapEdit() {
    const s = this.store;
    s.mapDraft = null;
    s.mode = 'normal';
    s.recomputeConflicts();
    s.emit();
    this.engine?.refit();
  }

  updateMapDraft(p: Partial<NonNullable<EditorStore['mapDraft']>>) {
    const s = this.store;
    if (!s.mapDraft) return;
    Object.assign(s.mapDraft, p);
    this.engine?.invalidate();
    s.emit();
  }

  toggleMeasure() {
    const d = this.store.mapDraft;
    if (!d) return;
    this.updateMapDraft({ measuring: d.measuring ? null : {} });
  }

  async onMeasured(px: number) {
    const ft = await promptDialog({ title: 'How long is that?', label: 'Real distance in feet (for example 8 for an 8-foot table)', confirm: 'Set scale' });
    const d = this.store.mapDraft;
    if (!d) return;
    const n = Number(ft);
    if (ft && n > 0) {
      this.updateMapDraft({ pxPerFoot: px / n, calibrated: true, measuring: null });
      toast(`Scale set: ${Math.round((px / n) * 100) / 100} pixels per foot.`, 'success');
    } else this.updateMapDraft({ measuring: null });
  }

  addZone() {
    const s = this.store;
    const d = s.mapDraft;
    if (!d) return;
    const c = s.viewCenter();
    const z = { id: uid(), x: c.x, y: c.y, w: d.pxPerFoot * 10, h: d.pxPerFoot * 6, rotation: 0 };
    this.updateMapDraft({ zones: [...d.zones, z], selectedZone: z.id });
  }

  deleteZone() {
    const d = this.store.mapDraft;
    if (!d?.selectedZone) return;
    this.updateMapDraft({ zones: d.zones.filter((z) => z.id !== d.selectedZone), selectedZone: null });
  }

  async saveMap() {
    const s = this.store;
    const d = s.mapDraft;
    if (!d) return;
    const ok = await confirmDialog({ title: 'Save room map changes?', message: 'The scale, working area and restricted areas will update for everyone creating diagrams for this room.', confirm: 'Save Changes' });
    if (!ok) return;
    try {
      await api.saveMap(s.room.locationId, { pxPerFoot: d.pxPerFoot, calibrated: d.calibrated, crop: d.crop, zones: d.zones });
      s.mapDraft = null;
      s.mode = 'normal';
      await this.reloadRoom();
      this.engine?.refit();
      toast('Room map saved.', 'success');
    } catch (e) { this.fail(e); }
  }

  async replaceImage(file: File) {
    const s = this.store;
    try {
      toast('Preparing image…');
      const url = URL.createObjectURL(file);
      const img = await loadImage(url);
      const w = img.naturalWidth, h = img.naturalHeight;
      // Nearly always it is the same drawing with something changed. Find where the old one fits in it,
      // so the scale, the working area and everyone's furniture can come along.
      const m = s.map, was = m.imageUrl ? await loadImage(m.imageUrl).catch(() => null) : null;
      const full = { x: 0, y: 0, w, h };
      const fit = was && await compareMaps(mapRef(m), was, { ...m, imgW: w, imgH: h, pxPerFoot: (m.pxPerFoot * w) / m.imgW, crop: full }, img).catch(() => null);
      const move = fit?.sure ? fit.move : undefined;
      const area = (r: Rect): Rect => {
        const { k, dx, dy } = move!, x = Math.max(0, r.x * k + dx), y = Math.max(0, r.y * k + dy);
        return { x, y, w: Math.min(w, (r.x + r.w) * k + dx) - x, h: Math.min(h, (r.y + r.h) * k + dy) - y };
      };
      const crop = move ? area(m.crop) : full;
      const toBlob = (max: number, q: number, c0: Rect) => {
        const k = Math.min(1, max / Math.max(c0.w, c0.h));
        const c = document.createElement('canvas');
        c.width = Math.round(c0.w * k);
        c.height = Math.round(c0.h * k);
        const ctx = c.getContext('2d')!;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, -c0.x * k, -c0.y * k, w * k, h * k);
        return new Promise<Blob>((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error('Could not process the image.'))), 'image/webp', q));
      };
      const [display, thumb] = await Promise.all([toBlob(6000, 0.92, full), toBlob(640, 0.8, crop)]);
      URL.revokeObjectURL(url);
      const form = new FormData();
      form.append('display', display, 'map.webp');
      form.append('thumb', thumb, 'thumb.webp');
      form.append('imgW', String(w));
      form.append('imgH', String(h));
      await api.uploadMap(s.room.locationId, form);
      if (move) await api.saveMap(s.room.locationId, {
        pxPerFoot: m.pxPerFoot * move.k, calibrated: m.calibrated, crop,
        zones: m.zones.map((z) => ({ ...z, x: z.x * move.k + move.dx, y: z.y * move.k + move.dy, w: z.w * move.k, h: z.h * move.k })),
      });
      const { room } = await this.reloadRoom(move);
      if (s.mapDraft) s.mapDraft = { ...s.mapDraft, pxPerFoot: room.map.pxPerFoot, calibrated: room.map.calibrated, crop: { ...room.map.crop }, zones: room.map.zones.map((z) => ({ ...z })) };
      this.engine?.refit();
      s.emit();
      await alertDialog({ title: 'Image replaced', message: (move ? 'It lines up with the old map, so the scale, working area and restricted areas came along. Please take a quick look.' : 'This one looks quite different from the old map. Please check the scale (use "Measure a known distance") and the working area, then save.') + ' Anyone with a diagram in this room will be asked to move it to the new map the next time they open it.' });
    } catch (e) { this.fail(e); }
  }

  async revertImage() {
    const ok = await confirmDialog({ title: 'Use the original image?', message: 'The uploaded image will no longer be used for this room.', confirm: 'Use original' });
    if (!ok) return;
    try {
      const zones = this.store.map.zones;
      await api.revertMap(this.store.room.locationId);
      const { room, move } = await this.reloadRoom();
      if (zones.length && move) { // the restricted areas were drawn on the other picture
        await api.saveMap(room.locationId, { ...room.map, zones: zones.map((z) => ({ ...z, x: z.x * move.k + move.dx, y: z.y * move.k + move.dy, w: z.w * move.k, h: z.h * move.k })) });
        await this.reloadRoom();
      }
      this.exitMapEdit();
    } catch (e) { this.fail(e); }
  }

  async listSnapshots() {
    return (await api.snapshots(this.store.room.locationId)).snapshots;
  }

  async saveSnapshot() {
    const name = await promptDialog({ title: 'Save calibration snapshot', label: 'Snapshot name', value: `Calibration ${new Date().toLocaleDateString()}` });
    if (!name) return;
    try {
      await api.saveSnapshot(this.store.room.locationId, name);
      toast('Snapshot saved.', 'success');
    } catch (e) { this.fail(e); }
  }

  async restoreSnapshot(id: string, name: string) {
    const ok = await confirmDialog({ title: `Restore "${name}"?`, message: 'This room\'s scale, working area, restricted areas and furniture list will go back to how they were in this snapshot, for everyone. Unsaved map edits will be lost.', confirm: 'Restore', danger: true });
    if (!ok) return;
    try {
      await api.restoreSnapshot(this.store.room.locationId, id);
      this.store.mapDraft = null;
      this.store.mode = 'normal';
      await this.reloadRoom();
      this.engine?.refit();
      toast('Snapshot restored.', 'success');
    } catch (e) { this.fail(e); }
  }
}


