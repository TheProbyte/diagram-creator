// "Fill an area": as many rows as fit in a box, in feet, centered in it.
import { rotatePt } from './geometry';
import { middlesFor, rowLayout, splitRow, type Aisles } from './rows';

export interface FillOptions {
  w: number; h: number; // the box
  itemW: number; itemH: number;
  gapX: number; gapY: number; // between neighbors, and between rows
  aisles: Aisles;
  aisleWidth: number;
  turn: number; // which way they face: 0 up, 90 right, 180 down, 270 left
}

/** Centers relative to the middle of the box. */
export function fillArea(o: FillOptions): { x: number; y: number; rotation: number }[] {
  // work it out facing up, then turn the result
  const [w, h] = o.turn % 180 ? [o.h, o.w] : [o.w, o.h];
  const tiny = 1e-6;
  const rows = Math.floor((h + o.gapY) / (o.itemH + o.gapY) + tiny);
  if (rows < 1) return [];
  for (let aisles = o.aisles; aisles >= 0; aisles--) {
    const n = Math.floor((w - aisles * (o.aisleWidth - o.gapX) + o.gapX) / (o.itemW + o.gapX) + tiny);
    if (n < aisles + 1) continue; // too narrow for this many aisles
    const l = rowLayout({ rows: Math.min(rows, 200), split: splitRow(Math.min(n, 200), aisles as Aisles), middles: middlesFor(aisles as Aisles), aisleWidth: o.aisleWidth, itemW: o.itemW, itemH: o.itemH, gapX: o.gapX, gapY: o.gapY });
    return l.spots.map((s) => ({ ...rotatePt(s.x, s.y, o.turn), rotation: o.turn }));
  }
  return [];
}
