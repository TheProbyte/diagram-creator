// Walking space between tables: how much there should be, and where there isn't enough.
import { aabbOverlap, distToSegment, itemPieces, pointInPoly, polyAABB, polysOverlap, type AABB, type Poly, type Pt, type ResourceLookup } from './geometry';
import { isFixed } from './builtins';
import type { DiagramItem, ResourceDef } from './types';

/** Tables go at least a full arm span apart: 5 ft 7 in. */
export const ARM_SPAN = 67 / 12;
/** Room for a wheelchair: a 3 ft path between two people sitting back to back, about 1 ft 9 in each. */
export const WHEELCHAIR = 6.5;
/** Tables closer than this were pushed together on purpose. */
export const JOINED = 0.5;

/** Tables people walk around. Not low coffee tables in a lounge. */
export const isTable = (r: ResourceDef) => !r.parts?.length && /table|bistro/i.test(r.name) && !/coffee/i.test(r.name);

/** Does this contain a table (a table by itself, or a ready-made set)? */
export const hasTable = (r: ResourceDef, lookup: ResourceLookup) => isTable(r) || !!r.parts?.some((p) => { const d = lookup(p.resourceId); return !!d && isTable(d); });

/** The table inside a ready-made set, as its box in feet. Chairs stick out past it. */
function tableBox(r: ResourceDef, lookup: ResourceLookup): { w: number; h: number } {
  if (!r.parts?.length) return { w: r.width, h: r.height };
  const polys = itemPieces({ id: '', type: 'resource', resourceId: r.id, x: 0, y: 0, rotation: 0 }, lookup, 1).filter((p) => isTable(p.resource)).map((p) => p.poly);
  if (!polys.length) return { w: r.width, h: r.height };
  const b = polyAABB(polys);
  return { w: Math.max(-b.minX, b.maxX) * 2, h: Math.max(-b.minY, b.maxY) * 2 };
}

/** Gap to leave between two of these (outside edge to outside edge) so their tables end up `space` feet apart. */
export function gapFor(r: ResourceDef, space: number, lookup: ResourceLookup): { x: number; y: number } {
  const t = tableBox(r, lookup);
  const gap = (size: number, table: number) => Math.max(0.25, Math.ceil((space - (size - table)) * 100) / 100);
  return { x: gap(r.width, t.w), y: gap(r.height, t.h) };
}

/** Shortest line between two convex outlines that don't overlap. */
export function closest(a: Poly, b: Poly): { a: Pt; b: Pt; d: number } {
  let best = { a: a[0], b: b[0], d: Infinity };
  const scan = (from: Poly, to: Poly, flip: boolean) => {
    for (const p of from) for (let i = 0; i < to.length; i++) {
      const q1 = to[i], q2 = to[(i + 1) % to.length];
      const d = distToSegment(p, q1, q2);
      if (d >= best.d) continue;
      const dx = q2.x - q1.x, dy = q2.y - q1.y, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((p.x - q1.x) * dx + (p.y - q1.y) * dy) / l2)) : 0;
      const q = { x: q1.x + dx * t, y: q1.y + dy * t };
      best = flip ? { a: q, b: p, d } : { a: p, b: q, d };
    }
  };
  scan(a, b, false);
  scan(b, a, true);
  return best;
}

const grown = (b: AABB, by: number): AABB => ({ minX: b.minX - by, minY: b.minY - by, maxX: b.maxX + by, maxY: b.maxY + by });

export interface TablePiece { poly: Poly; box: AABB; /** bolted down */ fixed: boolean }
export function tablePieces(items: DiagramItem[], lookup: ResourceLookup, ppf: number): TablePiece[] {
  return items.flatMap((i) => itemPieces(i, lookup, ppf).filter((p) => isTable(p.resource)).map((p) => ({ poly: p.poly, box: polyAABB([p.poly]), fixed: isFixed(i) })));
}

/** Is there a table within `space` feet of this one? */
export const tableNear = (t: TablePiece, others: TablePiece[], space: number, ppf: number) =>
  others.some((o) => aabbOverlap(grown(t.box, (space - 0.05) * ppf), o.box) && (polysOverlap(t.poly, o.poly) || closest(t.poly, o.poly).d < (space - 0.05) * ppf));

export interface TightSpot { a: Pt; b: Pt; feet: number }

/** Every gap between tables that is smaller than `space` feet. One per pair of tables;
 *  tables pushed together count as one big table. */
export function tightSpots(items: DiagramItem[], lookup: ResourceLookup, ppf: number, space: number): TightSpot[] {
  const tables = tablePieces(items, lookup, ppf);
  const lead = tables.map((_, i) => i); // which group of pushed-together tables each one is in
  const group = (i: number): number => (lead[i] === i ? i : (lead[i] = group(lead[i])));
  const near: { i: number; j: number; line: ReturnType<typeof closest> }[] = [];
  for (let i = 0; i < tables.length; i++) {
    const reach = grown(tables[i].box, space * ppf);
    for (let j = i + 1; j < tables.length; j++) {
      if (!aabbOverlap(reach, tables[j].box) || (tables[i].fixed && tables[j].fixed)) continue;
      const line = closest(tables[i].poly, tables[j].poly);
      if (line.d < JOINED * ppf || polysOverlap(tables[i].poly, tables[j].poly)) lead[group(i)] = group(j);
      else if (line.d < (space - 0.05) * ppf) near.push({ i, j, line });
    }
  }
  const out = new Map<string, TightSpot>();
  for (const { i, j, line } of near) {
    const a = group(i), b = group(j);
    if (a === b) continue;
    // another table stands in between, so nobody walks straight through here
    const blocked = tables.some((t, k) => k !== i && k !== j && [0.2, 0.35, 0.5, 0.65, 0.8].some((f) => pointInPoly({ x: line.a.x + (line.b.x - line.a.x) * f, y: line.a.y + (line.b.y - line.a.y) * f }, t.poly)));
    if (blocked) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`, feet = line.d / ppf, was = out.get(key);
    if (!was || feet < was.feet) out.set(key, { a: line.a, b: line.b, feet });
  }
  return [...out.values()];
}
