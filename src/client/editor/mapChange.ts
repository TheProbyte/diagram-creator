// Compares the map a diagram was made on with the room's new one: how the new picture lines up with the
// old one (it may be another size, or have more around it), and which spots look different.
import type { MapConfig, MapRef } from '../../shared/types';
import { aabbOverlap, type AABB } from '../../shared/geometry';
import type { MapMove } from '../../shared/mapVersion';

export interface MapChange {
  move: MapMove;
  /** False when the two pictures are too different to line up with confidence. */
  sure: boolean;
  /** Changed spots, in new map px. */
  spots: AABB[];
  /** Is this place on something that changed? */
  touches: (b: AABB) => boolean;
}

const canvas = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  return { c, ctx };
};

interface Edges { w: number; h: number; at: Uint8Array; pts: Int32Array }
/** Outlines of the walls and everything else drawn on the map. */
function edges(img: HTMLImageElement, w: number, h: number): Edges {
  const { c, ctx } = canvas(w, h);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height;
  const g = new Float32Array(W * H);
  for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  const at = new Uint8Array(W * H), pts: number[] = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + W] - g[i - W]) > 50) { at[i] = 1; pts.push(x, y); }
  }
  return { w: W, h: H, at, pts: Int32Array.from(pts) };
}
/** One pixel fatter, so a line that is a hair off still counts. */
function fat(e: Edges): Uint8Array {
  const out = new Uint8Array(e.at.length);
  for (let i = 0; i < e.pts.length; i += 2) {
    const p = e.pts[i + 1] * e.w + e.pts[i];
    for (const o of [-e.w - 1, -e.w, -e.w + 1, -1, 0, 1, e.w - 1, e.w, e.w + 1]) out[p + o] = 1;
  }
  return out;
}
/** How well they match with the old one shifted by this much: 0 to 1. */
function match(old: Edges, now: Edges, fatNow: Uint8Array, tx: number, ty: number, step = 1): number {
  let hit = 0, n = 0;
  for (let i = 0; i < old.pts.length; i += 2 * step) {
    const x = old.pts[i] + tx, y = old.pts[i + 1] + ty;
    n++;
    if (x >= 0 && y >= 0 && x < now.w && y < now.h && fatNow[y * now.w + x]) hit++;
  }
  if (!n) return 0;
  // busy pictures match a little wherever you put them, so take that luck off
  const luck = now.pts.length ? Math.min(0.9, (now.pts.length * 1.5) / now.at.length) : 0;
  const total = old.pts.length / 2, real = Math.max(0, (hit / n - luck) / (1 - luck));
  return (2 * real * total) / (total + Math.min(now.pts.length / 2, total * 1.6));
}

type Fit = MapMove & { score: number };
const rest = () => new Promise((r) => setTimeout(r));

async function lineUp(ref: MapRef, oldImg: HTMLImageElement, m: MapConfig, newImg: HTMLImageElement): Promise<Fit> {
  const long = Math.max(m.imgW, m.imgH);
  /** Best shift at one scale, searching `reach` px (of a picture `size` px long) around a guess. */
  const cache = new Map<number, { e: Edges; f: Uint8Array }>();
  const best = (k: number, size: number, around: { dx: number; dy: number }, reach: number, most = 4000): Fit => {
    const s = size / long;
    let now = cache.get(size);
    if (!now) { const e = edges(newImg, m.imgW * s, m.imgH * s); cache.set(size, now = { e, f: fat(e) }); }
    const old = edges(oldImg, ref.w * k * s, ref.h * k * s);
    const step = Math.max(1, Math.floor(old.pts.length / 2 / most));
    const cx = Math.round(around.dx * s), cy = Math.round(around.dy * s);
    let top = { score: -1, x: 0, y: 0 };
    for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) {
      const score = match(old, now.e, now.f, cx + x, cy + y, step) - (Math.abs(x) + Math.abs(y)) * 1e-6; // on a tie, move less
      if (score > top.score) top = { score, x: cx + x, y: cy + y };
    }
    return { k, dx: top.x / s, dy: top.y / s, score: top.score };
  };
  const zero = { dx: 0, dy: 0 };
  const usual = m.imgW / ref.w;
  // Nearly always it is the same drawing with something added or taken away.
  const asIs = best(usual, 900, zero, 1);
  if (asIs.score > 0.8 && Math.abs((m.imgH / ref.h) / usual - 1) < 0.01) return { k: usual, dx: 0, dy: 0, score: asIs.score };
  await rest();
  // Otherwise look for it: the likely sizes first, then any size.
  const likely = [usual, m.imgH / ref.h, m.pxPerFoot / ref.ppf, 1].filter((k, i, a) => k > 0.05 && k < 20 && a.findIndex((o) => Math.abs(o / k - 1) < 0.004) === i);
  const closer = (f: Fit) => best(f.k, 420, f, 6);
  let found = likely.map((k) => closer(best(k, 180, zero, 80, 700))).sort((a, b) => b.score - a.score)[0];
  if (found.score < 0.6) {
    const tries: Fit[] = [];
    for (let f = 0.4; f < 2.6; f *= 1.02) {
      tries.push(best(usual * f, 180, zero, 80, 260));
      await rest();
    }
    for (const t of tries.sort((a, b) => b.score - a.score).slice(0, 6)) {
      for (const f of [0.99, 1, 1.01]) {
        const c = closer({ ...t, k: t.k * f, dx: t.dx + (t.k * (1 - f) * ref.w) / 2, dy: t.dy + (t.k * (1 - f) * ref.h) / 2 });
        if (c.score > found.score) found = c;
      }
      await rest();
    }
  }
  // then closer and closer
  for (const [size, spread, reach] of [[400, 0.016, 5], [900, 0.005, 4], [2000, 0.0015, 4]] as const) {
    const near = likely.some((k) => k === found.k) ? [0] : [-2, -1, 0, 1, 2];
    const tries: Fit[] = [];
    for (const n of near) {
      const k = found.k * (1 + (n * spread) / 2);
      // keep the middle of the picture in place while trying another size
      const shift = found.k - k;
      tries.push(best(k, size, { dx: found.dx + (shift * ref.w) / 2, dy: found.dy + (shift * ref.h) / 2 }, reach));
      await rest();
    }
    found = tries.sort((a, b) => b.score - a.score)[0];
  }
  const plain = best(usual, 2000, zero, 0);
  return plain.score >= found.score - 0.03 ? { k: usual, dx: 0, dy: 0, score: plain.score } : found;
}

/** Slightly blurred, so the same line at another size or half a pixel over still looks the same. */
function soft(d: Uint8ClampedArray, W: number, H: number): Uint8ClampedArray {
  const mid = new Uint8ClampedArray(d.length), out = new Uint8ClampedArray(d.length);
  const pass = (from: Uint8ClampedArray, to: Uint8ClampedArray, o: number) => {
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      const i = (y * W + x) * 4;
      for (let c = i; c < i + 3; c++) to[c] = (from[c - 2 * o] + from[c - o] + from[c] + from[c + o] + from[c + 2 * o]) / 5;
    }
  };
  pass(d, mid, 4);
  pass(mid, out, W * 4);
  return out;
}

const CELL = 10; // px of the comparison picture

export async function compareMaps(ref: MapRef, oldImg: HTMLImageElement, m: MapConfig, newImg: HTMLImageElement): Promise<MapChange> {
  const { score, ...found } = await lineUp(ref, oldImg, m, newImg);
  const sure = score > 0.45;
  const move = sure ? found : { k: m.imgW / ref.w, dx: 0, dy: 0 };
  const c = m.crop, s = 1500 / Math.max(c.w, c.h);
  const W = Math.round(c.w * s), H = Math.round(c.h * s);
  const pixels = (img: HTMLImageElement, k: number, dx: number, dy: number, w: number, h: number) => {
    const { ctx } = canvas(W, H);
    ctx.drawImage(img, (dx - c.x) * s, (dy - c.y) * s, w * k * s, h * k * s);
    return soft(ctx.getImageData(0, 0, W, H).data, W, H);
  };
  const a = pixels(oldImg, move.k, move.dx, move.dy, ref.w, ref.h), b = pixels(newImg, 1, 0, 0, m.imgW, m.imgH);
  /** Is there nothing like this pixel close by in the other picture? */
  const gone = (p: Uint8ClampedArray, q: Uint8ClampedArray, x: number, y: number) => {
    const i = (y * W + x) * 4;
    for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) {
      const j = ((y + oy) * W + x + ox) * 4;
      if (Math.abs(p[i] - q[j]) + Math.abs(p[i + 1] - q[j + 1]) + Math.abs(p[i + 2] - q[j + 2]) < 90) return false;
    }
    return true;
  };
  // only where both pictures have something to show
  const x0 = Math.max(7, (move.dx - c.x) * s + 7), y0 = Math.max(7, (move.dy - c.y) * s + 7);
  const x1 = Math.min(W - 8, (move.dx + ref.w * move.k - c.x) * s - 7), y1 = Math.min(H - 8, (move.dy + ref.h * move.k - c.y) * s - 7);
  const cw = Math.ceil(W / CELL), ch = Math.ceil(H / CELL), count = new Uint16Array(cw * ch);
  for (let y = Math.ceil(y0); y <= y1; y++) for (let x = Math.ceil(x0); x <= x1; x++) {
    if (gone(a, b, x, y) || gone(b, a, x, y)) count[Math.floor(y / CELL) * cw + Math.floor(x / CELL)]++;
  }
  const changed = Uint8Array.from(count, (n) => (n >= 6 ? 1 : 0));
  // spots that are close together count as one
  const seen = new Uint8Array(changed.length), spots: AABB[] = [];
  for (let i = 0; i < changed.length; i++) {
    if (!changed[i] || seen[i]) continue;
    const todo = [i], box = { minX: cw, minY: ch, maxX: 0, maxY: 0 };
    seen[i] = 1;
    while (todo.length) {
      const j = todo.pop()!, x = j % cw, y = (j - x) / cw;
      box.minX = Math.min(box.minX, x); box.maxX = Math.max(box.maxX, x + 1);
      box.minY = Math.min(box.minY, y); box.maxY = Math.max(box.maxY, y + 1);
      for (let oy = -3; oy <= 3; oy++) for (let ox = -3; ox <= 3; ox++) {
        const nx = x + ox, ny = y + oy, n = ny * cw + nx;
        if (nx >= 0 && ny >= 0 && nx < cw && ny < ch && changed[n] && !seen[n]) { seen[n] = 1; todo.push(n); }
      }
    }
    spots.push({ minX: c.x + ((box.minX - 1) * CELL) / s, minY: c.y + ((box.minY - 1) * CELL) / s, maxX: c.x + ((box.maxX + 1) * CELL) / s, maxY: c.y + ((box.maxY + 1) * CELL) / s });
  }
  for (let again = true; again;) { // join boxes that overlap
    again = false;
    for (let i = 0; i < spots.length && !again; i++) for (let j = i + 1; j < spots.length; j++) if (aabbOverlap(spots[i], spots[j])) {
      const [p, q] = [spots[i], spots[j]];
      spots.splice(j, 1);
      spots[i] = { minX: Math.min(p.minX, q.minX), minY: Math.min(p.minY, q.minY), maxX: Math.max(p.maxX, q.maxX), maxY: Math.max(p.maxY, q.maxY) };
      again = true;
      break;
    }
  }
  const cell = (v: number, o: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(((v - o) * s) / CELL)));
  const touches = (r: AABB) => {
    for (let y = cell(r.minY, c.y, ch); y <= cell(r.maxY, c.y, ch); y++) for (let x = cell(r.minX, c.x, cw); x <= cell(r.maxX, c.x, cw); x++) if (changed[y * cw + x]) return true;
    return false;
  };
  return { move, sure, spots, touches };
}
