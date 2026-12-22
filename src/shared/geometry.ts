// Geometry helpers: rotated polygons, accurate (SAT) overlap tests, bounds,
// and inventory counting. Positions are map pixels; resource sizes are feet
// and are converted with the room's pxPerFoot (`ppf`).

import type { DiagramItem, ResourceDef, RestrictedZone } from './types';

export interface Pt { x: number; y: number }
export type Poly = Pt[];
export interface AABB { minX: number; minY: number; maxX: number; maxY: number }

const DEG = Math.PI / 180;

export function rotatePt(x: number, y: number, deg: number): Pt {
  const r = deg * DEG;
  const c = Math.cos(r), s = Math.sin(r);
  return { x: x * c - y * s, y: x * s + y * c };
}

export function rectPoly(cx: number, cy: number, w: number, h: number, deg: number): Poly {
  const hw = w / 2, hh = h / 2;
  return [
    [-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh],
  ].map(([x, y]) => {
    const p = rotatePt(x, y, deg);
    return { x: cx + p.x, y: cy + p.y };
  });
}

export function ellipsePoly(cx: number, cy: number, w: number, h: number, deg: number, n = 24): Poly {
  const out: Poly = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const p = rotatePt((Math.cos(t) * w) / 2, (Math.sin(t) * h) / 2, deg);
    out.push({ x: cx + p.x, y: cy + p.y });
  }
  return out;
}

export function trianglePoly(cx: number, cy: number, w: number, h: number, deg: number): Poly {
  return [
    [0, -h / 2], [w / 2, h / 2], [-w / 2, h / 2],
  ].map(([x, y]) => {
    const p = rotatePt(x, y, deg);
    return { x: cx + p.x, y: cy + p.y };
  });
}

/** Half-round table outline (flat side right). The notch is ignored: nothing fits in it. */
export function halfPoly(cx: number, cy: number, w: number, h: number, deg: number, n = 16): Poly {
  const rx = Math.min(w, h / 2);
  const pts: [number, number][] = [[w / 2, -h / 2], [w / 2, h / 2]];
  for (let i = 0; i <= n; i++) {
    const t = Math.PI / 2 + (i / n) * Math.PI;
    pts.push([-w / 2 + rx + Math.cos(t) * rx, (Math.sin(t) * h) / 2]);
  }
  return pts.map(([x, y]) => {
    const p = rotatePt(x, y, deg);
    return { x: cx + p.x, y: cy + p.y };
  });
}

export function shapePoly(shape: 'rect' | 'circle' | 'ellipse' | 'triangle' | 'half', cx: number, cy: number, w: number, h: number, deg: number): Poly {
  if (shape === 'circle' || shape === 'ellipse') return ellipsePoly(cx, cy, w, h, deg);
  if (shape === 'triangle') return trianglePoly(cx, cy, w, h, deg);
  if (shape === 'half') return halfPoly(cx, cy, w, h, deg);
  return rectPoly(cx, cy, w, h, deg);
}

export function polyAABB(polys: Poly[]): AABB {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polys) for (const v of p) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
  }
  return { minX, minY, maxX, maxY };
}

export function aabbOverlap(a: AABB, b: AABB, eps = 0): boolean {
  return a.minX < b.maxX - eps && a.maxX > b.minX + eps && a.minY < b.maxY - eps && a.maxY > b.minY + eps;
}

export function unionAABB(boxes: AABB[]): AABB {
  return {
    minX: Math.min(...boxes.map((b) => b.minX)),
    minY: Math.min(...boxes.map((b) => b.minY)),
    maxX: Math.max(...boxes.map((b) => b.maxX)),
    maxY: Math.max(...boxes.map((b) => b.maxY)),
  };
}

function project(poly: Poly, ax: number, ay: number): [number, number] {
  let min = Infinity, max = -Infinity;
  for (const v of poly) {
    const d = v.x * ax + v.y * ay;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return [min, max];
}

/** Separating Axis Theorem for convex polygons. Touching edges (within eps) do not count as overlapping. */
export function polysOverlap(a: Poly, b: Poly, eps = 0.25): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p1 = poly[i], p2 = poly[(i + 1) % poly.length];
      let ax = -(p2.y - p1.y), ay = p2.x - p1.x;
      const len = Math.hypot(ax, ay);
      if (len < 1e-9) continue;
      ax /= len; ay /= len;
      const [aMin, aMax] = project(a, ax, ay);
      const [bMin, bMax] = project(b, ax, ay);
      if (aMax <= bMin + eps || bMax <= aMin + eps) return false;
    }
  }
  return true;
}

export function pointInPoly(pt: Pt, poly: Poly): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// ---------------------------------------------------------------------------

export type ResourceLookup = (id: string) => ResourceDef | undefined;
export type TextMeasure = (item: Extract<DiagramItem, { type: 'text' }>) => { w: number; h: number };

/** A physical piece (simple resource) inside a placed item, in world space. */
export interface Piece {
  resource: ResourceDef;
  x: number;
  y: number;
  rotation: number;
  poly: Poly;
}

export function itemPieces(item: DiagramItem, lookup: ResourceLookup, ppf: number): Piece[] {
  if (item.type !== 'resource') return [];
  const def = lookup(item.resourceId);
  if (!def) return [];
  if (def.parts && def.parts.length) {
    const out: Piece[] = [];
    for (const part of def.parts) {
      const r = lookup(part.resourceId);
      if (!r) continue;
      const off = rotatePt(part.dx * ppf, part.dy * ppf, item.rotation);
      const x = item.x + off.x, y = item.y + off.y, rot = item.rotation + part.rotation;
      out.push({ resource: r, x, y, rotation: rot, poly: shapePoly(r.shape, x, y, r.width * ppf, r.height * ppf, rot) });
    }
    return out;
  }
  return [{ resource: def, x: item.x, y: item.y, rotation: item.rotation, poly: shapePoly(def.shape, item.x, item.y, def.width * ppf, def.height * ppf, item.rotation) }];
}

/** Local (unrotated) size of an item, used for selection frames and resize handles. */
export function itemLocalSize(item: DiagramItem, lookup: ResourceLookup, measure: TextMeasure, ppf: number): { w: number; h: number } {
  if (item.type === 'resource') {
    const def = lookup(item.resourceId);
    if (!def) return { w: ppf, h: ppf };
    if (def.parts?.length) {
      // local bounds of all parts (rotation 0)
      const pieces = itemPieces({ ...item, x: 0, y: 0, rotation: 0 }, lookup, ppf);
      const b = polyAABB(pieces.map((p) => p.poly));
      return { w: Math.max(Math.abs(b.minX), Math.abs(b.maxX)) * 2, h: Math.max(Math.abs(b.minY), Math.abs(b.maxY)) * 2 };
    }
    return { w: def.width * ppf, h: def.height * ppf };
  }
  if (item.type === 'text') return measure(item);
  return { w: item.width, h: item.shape === 'line' ? Math.max(item.height, 0.01) : item.height };
}

/** Polygons that describe what the item visually covers. */
export function itemPolys(item: DiagramItem, lookup: ResourceLookup, measure: TextMeasure, ppf: number): Poly[] {
  if (item.type === 'resource') {
    const p = itemPieces(item, lookup, ppf);
    return p.length ? p.map((x) => x.poly) : [rectPoly(item.x, item.y, ppf, ppf, item.rotation)];
  }
  if (item.type === 'text') {
    const s = measure(item);
    return [rectPoly(item.x, item.y, s.w, s.h, item.rotation)];
  }
  if (item.shape === 'line') return [rectPoly(item.x, item.y, item.width, Math.max(item.height, 0.01), item.rotation)];
  return [shapePoly(item.shape, item.x, item.y, item.width, item.height, item.rotation)];
}

export function lineEndpoints(item: { x: number; y: number; width: number; rotation: number }): [Pt, Pt] {
  const d = rotatePt(item.width / 2, 0, item.rotation);
  return [{ x: item.x - d.x, y: item.y - d.y }, { x: item.x + d.x, y: item.y + d.y }];
}

// ---------------------------------------------------------------------------
// Inventory

/** Count of each simple resource used (composites count their parts). */
export function countUsage(items: DiagramItem[], lookup: ResourceLookup): Map<string, number> {
  const used = new Map<string, number>();
  for (const it of items) {
    if (it.type !== 'resource') continue;
    for (const [id, n] of resourceCost(it.resourceId, lookup)) used.set(id, (used.get(id) ?? 0) + n);
  }
  return used;
}

export const isChair = (r: ResourceDef) => !r.parts?.length && /chair|stool/i.test(r.name);

/** Every chair on the diagram, of any kind, including the ones in ready-made sets. */
export function countSeats(items: DiagramItem[], lookup: ResourceLookup): number {
  let n = 0;
  for (const [id, used] of countUsage(items, lookup)) {
    const d = lookup(id);
    if (d && isChair(d)) n += used;
  }
  return n;
}

/** What placing one of `resourceId` consumes from inventory. */
export function resourceCost(resourceId: string, lookup: ResourceLookup): Map<string, number> {
  const def = lookup(resourceId);
  const out = new Map<string, number>();
  if (!def) return out;
  if (def.parts?.length) {
    for (const p of def.parts) out.set(p.resourceId, (out.get(p.resourceId) ?? 0) + 1);
  } else out.set(def.id, 1);
  return out;
}

/** Returns a human message if adding these resources would exceed inventory, else null. */
export function checkInventory(adding: string[], existing: DiagramItem[], lookup: ResourceLookup): string | null {
  const used = countUsage(existing, lookup);
  const need = new Map<string, number>();
  for (const rid of adding) for (const [id, n] of resourceCost(rid, lookup)) need.set(id, (need.get(id) ?? 0) + n);
  const short: string[] = [];
  for (const [id, n] of need) {
    const def = lookup(id);
    if (!def || def.quantity == null) continue;
    const left = def.quantity - (used.get(id) ?? 0);
    if (n > left) short.push(`${def.name} (need ${n}, ${Math.max(0, left)} left)`);
  }
  return short.length ? `Not enough available: ${short.join(', ')}.` : null;
}

// ---------------------------------------------------------------------------
// Collisions

export interface CollisionInput {
  items: DiagramItem[];
  lookup: ResourceLookup;
  ppf: number;
  zones: RestrictedZone[];
  /** Usable area (map px). Resources that respect restricted areas must stay inside. */
  bounds: AABB | null;
  /** Only report conflicts involving these ids (fast path while dragging). */
  only?: Set<string>;
}

/** Returns the ids of items that overlap other furniture or sit in a restricted area. */
export function findConflicts({ items, lookup, ppf, zones, bounds }: CollisionInput): Set<string> {
  const bad = new Set<string>();
  type Entry = { id: string; groupKey: string; pieces: Piece[]; box: AABB };
  const entries: Entry[] = [];
  for (const it of items) {
    if (it.type !== 'resource') continue;
    const pieces = itemPieces(it, lookup, ppf);
    if (!pieces.length) continue;
    entries.push({ id: it.id, groupKey: it.id, pieces, box: polyAABB(pieces.map((p) => p.poly)) });
  }

  // Uniform grid spatial index keeps this fast with hundreds of chairs.
  const CELL = 6 * ppf; // ~6 ft cells
  const grid = new Map<string, number[]>();
  entries.forEach((e, i) => {
    for (let gx = Math.floor(e.box.minX / CELL); gx <= Math.floor(e.box.maxX / CELL); gx++)
      for (let gy = Math.floor(e.box.minY / CELL); gy <= Math.floor(e.box.maxY / CELL); gy++) {
        const k = gx + ',' + gy;
        const list = grid.get(k);
        if (list) list.push(i); else grid.set(k, [i]);
      }
  });
  const checked = new Set<string>();
  for (const list of grid.values()) {
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const i = list[a], j = list[b];
      const key = i < j ? i + ':' + j : j + ':' + i;
      if (checked.has(key)) continue;
      checked.add(key);
      const A = entries[i], B = entries[j];
      if (!aabbOverlap(A.box, B.box, 0)) continue;
      let hit = false;
      for (const pa of A.pieces) {
        if (!pa.resource.affectedByBoundaries) continue;
        for (const pb of B.pieces) {
          if (!pb.resource.affectedByBoundaries) continue;
          if (polysOverlap(pa.poly, pb.poly)) { hit = true; break; }
        }
        if (hit) break;
      }
      if (hit) { bad.add(A.id); bad.add(B.id); }
    }
  }

  // Restricted zones and outside-the-map checks.
  const zonePolys = zones.map((z) => rectPoly(z.x, z.y, z.w, z.h, z.rotation));
  for (const e of entries) {
    if (bad.has(e.id)) continue;
    for (const p of e.pieces) {
      if (!p.resource.respectsRestrictedAreas) continue;
      if (bounds) {
        const b = polyAABB([p.poly]);
        if (b.minX < bounds.minX - 0.5 || b.minY < bounds.minY - 0.5 || b.maxX > bounds.maxX + 0.5 || b.maxY > bounds.maxY + 0.5) { bad.add(e.id); break; }
      }
      if (zonePolys.some((zp) => polysOverlap(p.poly, zp))) { bad.add(e.id); break; }
    }
  }
  return bad;
}
