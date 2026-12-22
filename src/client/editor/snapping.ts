// Smart alignment + equal-spacing snapping (no grid).
//
// Stability rules:
//  - thresholds are in SCREEN pixels, so snapping feels the same at any zoom
//  - the current snap target is kept while still within 1.6× threshold (hysteresis)
//  - only objects near the moving selection are considered
//  - spacing snaps are a little weaker than edge/center alignment
//  - a snap is rejected if it would push the selection into an object it wasn't touching

import { aabbOverlap, type AABB } from '../../shared/geometry';
import type { Tape } from '../../shared/types';

export interface Guide { x1: number; y1: number; x2: number; y2: number }
export interface Measure { x1: number; y1: number; x2: number; y2: number; label: string; own?: boolean }
export interface SnapResult { dx: number; dy: number; guides: Guide[]; measures: Measure[]; memo: SnapMemo }
export interface SnapMemo { x?: string; y?: string }

interface Candidate { delta: number; dist: number; key: string; guide?: Guide; measures?: Measure[]; weight: number }

const ALIGN_PX = 7;
const SPACE_PX = 5.5;
const HYST = 1.6;
const NEAR_PX = 420; // how far (screen px) other objects can be and still count

export function snapMove(box: AABB, others: AABB[], scale: number, ppf: number, memo: SnapMemo, only?: 'x' | 'y', tapes: Tape[] = [], safeGapFt = 0.25): SnapResult {
  const T = ALIGN_PX / scale;
  const Ts = SPACE_PX / scale;
  const near = NEAR_PX / scale;
  const reach: AABB = { minX: box.minX - near, minY: box.minY - near, maxX: box.maxX + near, maxY: box.maxY + near };
  const nearby = others.filter((o) => aabbOverlap(o, reach));
  const fmt = (px: number) => fmtFeet(px / ppf);
  const safeGap = safeGapFt * ppf;

  const solve = (axis: 'x' | 'y'): Candidate | null => {
    const lo = axis === 'x' ? 'minX' : 'minY', hi = axis === 'x' ? 'maxX' : 'maxY';
    const plo = axis === 'x' ? 'minY' : 'minX', phi = axis === 'x' ? 'maxY' : 'maxX';
    const edges = [box[lo], (box[lo] + box[hi]) / 2, box[hi]];
    const size = box[hi] - box[lo];
    const cands: Candidate[] = [];

    // 1) edge / center alignment
    for (let oi = 0; oi < nearby.length; oi++) {
      const o = nearby[oi];
      const targets = [o[lo], (o[lo] + o[hi]) / 2, o[hi]];
      for (let ei = 0; ei < 3; ei++) for (let ti = 0; ti < 3; ti++) {
        // center-to-center or edge-to-edge only (no center-to-edge, it feels random)
        if ((ei === 1) !== (ti === 1)) continue;
        const delta = targets[ti] - edges[ei];
        const dist = Math.abs(delta);
        if (dist > T * HYST) continue;
        const pos = targets[ti];
        const a = Math.min(box[plo], o[plo]), b = Math.max(box[phi], o[phi]);
        const guide = axis === 'x' ? { x1: pos, y1: a, x2: pos, y2: b } : { x1: a, y1: pos, x2: b, y2: pos };
        cands.push({ delta, dist, key: `a${oi}:${ei}:${ti}:${Math.round(pos)}`, guide, weight: 1 });
      }
    }

    // 1b) measurements: a level or upright tape is a line to sit on, and any tape offers its middle and
    // ends. These work at any distance, so a tape across the stage centers chairs at the back of the room.
    const perp = axis === 'x' ? 'y' : 'x';
    for (const t of tapes) {
      const a = t.a[axis], b = t.b[axis], pa = t.a[perp], pb = t.b[perp];
      const add = (ei: number, pos: number, p1: number, p2: number, weight: number, name: string) => {
        const delta = pos - edges[ei], dist = Math.abs(delta);
        if (dist > T * HYST) return;
        const lo2 = Math.min(box[plo], p1, p2), hi2 = Math.max(box[phi], p1, p2);
        const guide = axis === 'x' ? { x1: pos, y1: lo2, x2: pos, y2: hi2 } : { x1: lo2, y1: pos, x2: hi2, y2: pos };
        cands.push({ delta, dist, key: `t${t.id}:${name}:${ei}`, guide, weight });
      };
      if (Math.abs(a - b) < 0.01) {
        add(1, a, pa, pb, 0.6, 'line');
        add(0, a, pa, pb, 0.9, 'line'); add(2, a, pa, pb, 0.9, 'line');
      } else {
        add(1, (a + b) / 2, (pa + pb) / 2, (pa + pb) / 2, 0.5, 'mid');
        for (const [pos, p, name] of [[a, pa, 'a'], [b, pb, 'b']] as const) for (const ei of [0, 1, 2]) add(ei, pos, p, p, 0.95, name);
      }
    }

    // 2) equal spacing within the same row/column
    const row = nearby.filter((o) => o[plo] < box[phi] && o[phi] > box[plo]).sort((a, b) => a[lo] - b[lo]);
    if (row.length) {
      const gaps: { g: number; a: AABB; b: AABB }[] = [];
      for (let i = 0; i + 1 < row.length; i++) {
        const g = row[i + 1][lo] - row[i][hi];
        if (g > 0.5) gaps.push({ g, a: row[i], b: row[i + 1] });
      }
      const before = row.filter((o) => o[hi] <= box[lo] + T * 2).sort((a, b) => b[hi] - a[hi])[0];
      const after = row.filter((o) => o[lo] >= box[hi] - T * 2).sort((a, b) => a[lo] - b[lo])[0];
      const mid = (p: AABB, q: AABB) => (Math.max(p[plo], q[plo]) + Math.min(p[phi], q[phi])) / 2;
      const seg = (from: number, to: number, at: number, label: string): Measure =>
        axis === 'x' ? { x1: from, y1: at, x2: to, y2: at, label } : { x1: at, y1: from, x2: at, y2: to, label };
      const refMeasures = (g: number) =>
        gaps.filter((x) => Math.abs(x.g - g) < 0.75).slice(0, 3).map((x) => seg(x.a[hi], x.b[lo], mid(x.a, x.b), fmt(x.g)));

      // existing gaps first; the small "safe gap" only if no existing gap is about the same size
      const options = gaps.map((x) => x.g);
      if (!options.some((g) => Math.abs(g - safeGap) < 0.75)) options.push(safeGap);
      if (before) for (const g of options) {
        const delta = before[hi] + g - box[lo];
        const dist = Math.abs(delta);
        if (dist > Ts * HYST) continue;
        const moved = { ...box, [lo]: box[lo] + delta, [hi]: box[hi] + delta } as AABB;
        const isSafe = g === safeGap && !gaps.some((x) => x.g === g);
        cands.push({
          delta, dist, key: `sb${Math.round(g * 10)}`, weight: isSafe ? 1.35 : 1.25,
          measures: [{ ...seg(before[hi], moved[lo], mid(before, moved), fmt(g)), own: true }, ...(isSafe ? [] : refMeasures(g))],
        });
      }
      if (after) for (const g of options) {
        const delta = after[lo] - g - box[hi];
        const dist = Math.abs(delta);
        if (dist > Ts * HYST) continue;
        const moved = { ...box, [lo]: box[lo] + delta, [hi]: box[hi] + delta } as AABB;
        const isSafe = g === safeGap && !gaps.some((x) => x.g === g);
        cands.push({
          delta, dist, key: `sa${Math.round(g * 10)}`, weight: isSafe ? 1.35 : 1.25,
          measures: [{ ...seg(moved[hi], after[lo], mid(after, moved), fmt(g)), own: true }, ...(isSafe ? [] : refMeasures(g))],
        });
      }
      if (before && after) {
        const g = (after[lo] - before[hi] - size) / 2;
        if (g > 0.5) {
          const delta = before[hi] + g - box[lo];
          const dist = Math.abs(delta);
          if (dist <= Ts * HYST) {
            const moved = { ...box, [lo]: box[lo] + delta, [hi]: box[hi] + delta } as AABB;
            cands.push({
              delta, dist, key: 'sm', weight: 1.2,
              measures: [{ ...seg(before[hi], moved[lo], mid(before, moved), fmt(g)), own: true }, { ...seg(moved[hi], after[lo], mid(after, moved), fmt(g)), own: true }],
            });
          }
        }
      }
    }

    if (!cands.length) return null;
    // reject snaps that create a new overlap
    const valid = cands.filter((c) => {
      const moved = { ...box, [lo]: box[lo] + c.delta, [hi]: box[hi] + c.delta } as AABB;
      return !nearby.some((o) => aabbOverlap(moved, o, 0.5) && !aabbOverlap(box, o, 0.5));
    });
    const prevKey = memo[axis];
    const prev = valid.find((c) => c.key === prevKey && c.dist <= (c.weight > 1 ? Ts : T) * HYST);
    if (prev) return prev;
    const fresh = valid.filter((c) => c.dist <= (c.weight > 1 ? Ts : T));
    if (!fresh.length) return null;
    fresh.sort((a, b) => a.dist * a.weight - b.dist * b.weight);
    return fresh[0];
  };

  // while a drag is locked to one direction, only snap along it
  const cx = only === 'y' ? null : solve('x');
  const cy = only === 'x' ? null : solve('y');
  const guides: Guide[] = [];
  const measures: Measure[] = [];
  const dx = cx?.delta ?? 0, dy = cy?.delta ?? 0;
  // collect visuals, shifted by the other axis snap so they line up with the final position
  if (cx) {
    if (cx.guide) guides.push({ ...cx.guide, y1: cx.guide.y1 + Math.min(0, dy), y2: cx.guide.y2 + Math.max(0, dy) });
    cx.measures?.forEach((m) => measures.push(m.own ? { ...m, y1: m.y1 + dy, y2: m.y2 + dy } : m));
  }
  if (cy) {
    if (cy.guide) guides.push({ ...cy.guide, x1: cy.guide.x1 + Math.min(0, dx), x2: cy.guide.x2 + Math.max(0, dx) });
    cy.measures?.forEach((m) => measures.push(m.own ? { ...m, x1: m.x1 + dx, x2: m.x2 + dx } : m));
  }
  return { dx, dy, guides, measures, memo: { x: cx?.key, y: cy?.key } };
}

export function fmtFeet(ft: number): string {
  const totalIn = Math.round(ft * 12);
  const f = Math.floor(totalIn / 12), i = totalIn % 12;
  if (f === 0) return `${i}″`;
  if (i === 0) return `${f}′`;
  return `${f}′ ${i}″`;
}
