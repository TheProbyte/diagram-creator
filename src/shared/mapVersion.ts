// Which version of a room's map a diagram was arranged on, so people hear about it when the map changes.
import type { DiagramDoc, DiagramItem, MapConfig, MapRef, Tape } from './types';

export const mapRef = (m: MapConfig): MapRef => ({ rev: m.rev, url: m.imageUrl, w: m.imgW, h: m.imgH, ppf: m.pxPerFoot, crop: m.crop });

/** Same picture and same scale. The working area and restricted areas may differ. */
export function sameMap(ref: Pick<MapRef, 'rev' | 'w' | 'ppf'> | null | undefined, m: Pick<MapConfig, 'rev' | 'imgW' | 'pxPerFoot'>): boolean {
  if (!ref?.rev || !ref.w || !m.imgW) return true; // nothing to compare with
  return ref.rev === m.rev && Math.abs((ref.ppf / ref.w) / (m.pxPerFoot / m.imgW) - 1) < 0.005;
}

/** The diagram has something on it and was arranged on a map that has changed since. */
export const isOnOldMap = (doc: DiagramDoc, m: MapConfig) => (doc.items.length > 0 || !!doc.tapes?.length) && !sameMap(doc.map, m);

/** How places on the old picture become places on the new one. */
export interface MapMove { k: number; dx: number; dy: number }

export function moveItems(items: DiagramItem[], { k, dx, dy }: MapMove): DiagramItem[] {
  if (k === 1 && !dx && !dy) return items;
  return items.map((it) => {
    const s = { ...it, x: it.x * k + dx, y: it.y * k + dy };
    if (s.type === 'shape') return { ...s, width: s.width * k, height: s.height * k, cornerRadius: s.cornerRadius * k, ...(s.bendX != null ? { bendX: s.bendX * k, bendY: (s.bendY ?? 0) * k } : {}) };
    if (s.type === 'text') return { ...s, fontSize: s.fontSize * k };
    return s;
  });
}
export const moveTapes = (tapes: Tape[], { k, dx, dy }: MapMove): Tape[] =>
  k === 1 && !dx && !dy ? tapes : tapes.map((t) => ({ ...t, a: { x: t.a.x * k + dx, y: t.a.y * k + dy }, b: { x: t.b.x * k + dx, y: t.b.y * k + dy } }));

/** The same diagram, placed on the room's current map. */
export const moveDoc = (doc: DiagramDoc, m: MapConfig, move: MapMove): DiagramDoc =>
  ({ ...doc, items: moveItems(doc.items, move), tapes: doc.tapes && moveTapes(doc.tapes, move), mapW: m.imgW || undefined, map: mapRef(m) });
