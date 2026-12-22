// Layout math for "Fill area". All in feet, with the stage at the top (y grows away from it).
// `fitFill` finds how many rows and seats fit in a box; `buildFill` places any number of them.
import { rotatePt } from './geometry';

/** Which seating sections there are. Left and right are angled toward the middle. */
export type Sections = 'middle' | 'left' | 'right' | 'both' | 'all';
export type Aisles = 0 | 1 | 2 | 3 | 4 | 5;

/** Straight seating that is already there: its two sides and its front row, measured from the box's front left corner. */
export interface Neighbor { x0: number; x1: number; front: number }

export interface FillShape {
  itemW: number; itemH: number;
  gapX: number; gapY: number; // between neighbors, and between rows
  sections: Sections;
  /** Aisles inside a straight section, or inside one angled section. With all three sections, two of them are the ones beside the middle. */
  aisles: Aisles;
  aisleWidth: number;
  /** Degrees the left and right sections turn toward the middle. */
  angle: number;
  /** Angled sections. false: the aisle runs straight to the stage. true: the whole section is turned, aisle too. */
  slanted: boolean;
  /** Straight rows only: every second one sits half a place over, so nobody is right behind someone. */
  offset: boolean;
}

export interface SectionSize { rows: number; n: number } // n = in each row
/** The numbers people can change. Only the sections that are used are there. */
export interface FillSize { middle?: SectionSize; left?: SectionSize; right?: SectionSize; /** left out at the back, for totals that don't divide evenly */ short?: number }

/** Measured from the front of the aisle: beside a single angled section, or in the middle of everything else. */
export interface Spot { x: number; y: number; rotation: number }

export interface FillFit {
  size: FillSize;
  /** Fewer than asked for when the box is too narrow. */
  aisles: Aisles;
  /** Between the left and right sections, when there is no middle one. */
  gap: number;
  /** Where the spots are measured from, in the box. */
  at: { x: number; y: number };
  /** An angled section would be wider if the box was deeper. */
  needsDepth: boolean;
  /** How much farther forward the box has to reach for the front rows to be level with the seating next to it. */
  needsFront: number;
  /** Level with the seating next to it. */
  level: boolean;
}

const EPS = 1e-6, MOST = 200;
export const hasOffset = (s: Sections) => s === 'middle' || s === 'all';

/** Aisle choices that make sense for each kind of layout. */
export const aisleChoices = (s: Sections): Aisles[] => (s === 'middle' ? [0, 1, 2, 3, 4, 5] : s === 'all' ? [2, 3, 4, 5] : s === 'both' ? [] : [0, 1, 2]);
/** Aisles that run through the middle section, and through an angled one. */
const inMiddle = (o: FillShape) => (o.sections === 'all' ? Math.max(0, o.aisles - 2) : o.aisles);
const inSide = (o: FillShape) => (o.sections === 'left' || o.sections === 'right' ? o.aisles : 0);

/** Share a row out over its sections as evenly as possible; the outer ones get any extra. */
function share(total: number, sections: number): number[] {
  const out = Array<number>(sections).fill(Math.floor(total / sections));
  for (let i = 0, extra = total % sections; extra > 0; i++, extra--) out[i % 2 ? sections - 1 - (i >> 1) : i >> 1]++;
  return out;
}

/** Where each piece starts along a row. `step` is the extra an aisle adds. */
function along(n: number, aisles: number, pitch: number, step: number): number[] {
  const out: number[] = [];
  let at = 0;
  share(n, Math.min(aisles + 1, n)).forEach((k, s) => { if (s) at += step; for (let i = 0; i < k; i++, at += pitch) out.push(at); });
  return out;
}

const aisle = (o: FillShape) => Math.max(o.aisleWidth, o.gapX);

/** Rows that face straight ahead. */
function straight(o: FillShape) {
  const pitch = o.itemW + o.gapX, pitchY = o.itemH + o.gapY, half = o.offset ? pitch / 2 : 0;
  const step = aisle(o) - o.gapX + half; // offset rows reach into the aisle, so it is made that much wider
  const width = (n: number, aisles: number) => { const x = along(n, aisles, pitch, step); return x[x.length - 1] + o.itemW + half; };
  return {
    width,
    fit(w: number, h: number, aisles: number): SectionSize | null {
      const rows = Math.min(MOST, Math.floor((h + o.gapY) / pitchY + EPS)), n = Math.min(MOST, Math.floor((w - half - aisles * step + o.gapX) / pitch + EPS));
      return rows > 0 && n > aisles ? { rows, n } : null;
    },
    /** Centered on x = 0, front at y = 0. */
    row(n: number, aisles: number, r: number): Spot[] {
      const x0 = -width(n, aisles) / 2 + o.itemW / 2 + (r % 2 ? half : 0);
      return along(n, aisles, pitch, step).map((x) => ({ x: x0 + x, y: r * pitchY + o.itemH / 2, rotation: 0 }));
    },
  };
}

/** One angled section. Its aisle is at x = 0 and its front corner on the aisle at y = 0. */
function angled(o: FillShape) {
  const s = Math.sin((o.angle * Math.PI) / 180), c = Math.cos((o.angle * Math.PI) / 180);
  const pitch = o.itemW + o.gapX, pitchY = o.itemH + o.gapY, W = o.itemW, H = o.itemH, aisles = inSide(o);
  // straight aisle: each row drops straight back, just far enough to keep the same space between rows
  const backU = o.slanted ? s * pitchY : 0, backV = o.slanted ? c * pitchY : pitchY / c;
  const step = (o.slanted ? aisle(o) : (aisle(o) + H * s) / c) - o.gapX;
  const reach = (n: number) => { const x = along(n, aisles, pitch, step); return x[x.length - 1]; };
  return {
    fewest: aisles + 1,
    /** How far the front row's outer end reaches ahead of the aisle corner. */
    ahead: (n: number) => (reach(n) + W) * s,
    width: (n: number, rows: number) => (reach(n) + W) * c + H * s + (rows - 1) * backU,
    /** Rows that fit in `deep` feet behind the aisle corner. */
    rows: (deep: number) => Math.min(MOST, Math.floor((deep - H * c) / backV + EPS) + 1),
    /** Rows that fit side to side: a turned section gets wider with every row. */
    rowsAcross: (n: number, w: number) => (!backU ? MOST : Math.floor((w - (reach(n) + W) * c - H * s) / backU + EPS) + 1),
    row(n: number, r: number, dir: -1 | 1): Spot[] {
      const u0 = (W * c + H * s) / 2 + r * backU, v0 = (H * c - W * s) / 2 + r * backV;
      return along(n, aisles, pitch, step).map((a) => ({ x: dir * (u0 + a * c), y: v0 - a * s, rotation: -dir * o.angle }));
    },
  };
}

/** Every place, for these numbers of rows and seats. */
export function buildFill(o: FillShape, size: FillSize, gap: number): Spot[] {
  const m = straight(o), g = angled(o);
  const out: (Spot & { back: number; out: number })[] = [];
  const add = (part: SectionSize | undefined, row: (n: number, r: number) => Spot[], shift = 0) => {
    for (let r = 0; part && r < part.rows; r++) for (const s of row(part.n, r)) out.push({ ...s, x: s.x + shift, back: part.rows - r, out: Math.abs(s.x + shift) });
  };
  add(size.middle, (n, r) => m.row(n, inMiddle(o), r));
  const edge = o.sections === 'both' ? gap / 2 : o.sections === 'all' && size.middle ? m.width(size.middle.n, inMiddle(o)) / 2 + aisle(o) : 0;
  add(size.left, (n, r) => g.row(n, r, -1), -edge);
  add(size.right, (n, r) => g.row(n, r, 1), edge);
  if (!size.short) return out;
  // each section's back row empties first, starting with the places farthest from the center
  const drop = new Set([...out].sort((a, b) => a.back - b.back || b.out - a.out).slice(0, size.short));
  return out.filter((s) => !drop.has(s));
}

interface SideFit extends SectionSize { front: number; level: boolean; needsDepth: boolean; needsFront: number }
/** The angled section with the most places in a space `w` wide. Prefers one whose front is level with the seating next to it. */
function fitSide(o: FillShape, w: number, h: number, level: number | null): SideFit | null {
  const g = angled(o);
  let best: SideFit | null = null, bestLevel: SideFit | null = null, widest = 0;
  for (let n = g.fewest; n <= MOST && g.width(n, 1) <= w + EPS; n++) {
    widest = n;
    const first = g.ahead(n), lined = level !== null && level >= first - EPS;
    const front = lined ? level! : first;
    const rows = Math.min(g.rows(h - front), g.rowsAcross(n, w));
    if (rows < 1) continue;
    const f: SideFit = { n, rows, front, level: lined, needsDepth: false, needsFront: lined || level === null ? 0 : first - level };
    if (!best || n * rows >= best.n * best.rows) best = f;
    if (lined && (!bestLevel || n * rows >= bestLevel.n * bestLevel.rows)) bestLevel = f;
  }
  const f = bestLevel && best && bestLevel.n * bestLevel.rows >= best.n * best.rows * 0.6 ? bestLevel : best;
  return f && { ...f, needsDepth: !o.slanted && f.n < widest };
}

/** As much as fits in a box. */
export function fitFill(o: FillShape & { w: number; h: number; middleGap: number; near?: Neighbor | null }): FillFit | null {
  const { w, h, near } = o, A = aisle(o), m = straight(o), g = angled(o);
  const plain = { aisles: o.aisles, gap: 0, needsDepth: false, needsFront: 0, level: false };
  if (o.sections === 'middle') {
    for (let aisles = o.aisles; aisles >= 0; aisles--) { // too narrow for this many aisles: try fewer
      const middle = m.fit(w, h, aisles);
      if (middle) return { ...plain, aisles: aisles as Aisles, size: { middle }, at: { x: w / 2, y: 0 } };
    }
    return null;
  }
  if (o.sections === 'left' || o.sections === 'right') {
    // the edge on the aisle: beside the seating that is there, or the edge of the box
    const left = o.sections === 'left';
    const x = left ? Math.min(w, near ? near.x0 - A : w) : Math.max(0, near ? near.x1 + A : 0);
    const f = fitSide(o, left ? x : w - x, h, near ? near.front : null);
    return f && { ...plain, size: { [o.sections]: { rows: f.rows, n: f.n } }, at: { x, y: f.front }, needsDepth: f.needsDepth, needsFront: f.needsFront, level: f.level };
  }
  if (o.sections === 'both') {
    const x0 = near ? near.x0 - A : (w - o.middleGap) / 2, x1 = near ? near.x1 + A : (w + o.middleGap) / 2;
    const l = fitSide(o, x0, h, near ? near.front : null), r = fitSide(o, w - x1, h, near ? near.front : null);
    if (!l || !r) return null;
    const front = Math.max(l.front, r.front); // both start level
    const part = (f: SideFit) => ({ n: f.n, rows: Math.max(1, Math.min(f.rows, g.rows(h - front))) });
    return { ...plain, size: { left: part(l), right: part(r) }, gap: x1 - x0, at: { x: (x0 + x1) / 2, y: front }, needsDepth: l.needsDepth || r.needsDepth, needsFront: Math.max(l.needsFront, r.needsFront), level: l.level && r.level };
  }

  // a straight middle with an angled section on each side, all level at the front
  for (let aisles = inMiddle(o); aisles >= 0; aisles--) {
    let best: { off: number; fit: FillFit } | null = null;
    for (let n = 1; n <= MOST; n++) {
      const front = g.ahead(n);
      if (front > h * 0.5) break; // the middle keeps at least half the depth
      const rows = g.rows(h - front);
      if (rows < 1) break;
      const middle = m.fit(w - 2 * (g.width(n, rows) + A), h - front, aisles);
      if (!middle) break;
      const off = Math.abs(n - middle.n / (aisles + 1));
      if (best && off >= best.off) break; // sections as even as they get
      best = { off, fit: { ...plain, aisles: (aisles + 2) as Aisles, size: { middle, left: { rows, n }, right: { rows, n } }, at: { x: w / 2, y: front } } };
    }
    if (best) return best.fit;
  }
  return null;
}

const parts = (s: FillSize) => [s.middle, s.left, s.right].filter((p): p is SectionSize => !!p);
export const fillCount = (s: FillSize) => parts(s).reduce((n, p) => n + p.rows * p.n, 0) - (s.short ?? 0);

/** The same sections with this many places in total: rows come or go at the back, and the last one can be part full. */
export function withTotal(size: FillSize, total: number): FillSize {
  const all = parts(size), want = Math.max(1, total);
  const count = (d: number) => all.reduce((n, p) => n + Math.max(1, p.rows + d) * p.n, 0);
  let d = 0;
  while (d < MOST && count(d) < want) d++;
  while (d > -MOST && count(d - 1) >= want && count(d - 1) < count(d)) d--;
  const grow = (p?: SectionSize) => p && { ...p, rows: Math.max(1, p.rows + d) };
  const middle = grow(size.middle), left = grow(size.left), right = grow(size.right);
  let short = Math.max(0, count(d) - want);
  // the sides' back rows empty first: a whole one that is left out is a row less
  const sides = [left, right].filter((p): p is SectionSize => !!p), n = sides.reduce((t, p) => t + p.n, 0);
  while (middle && n && short >= n && sides.every((p) => p.rows > 1)) { sides.forEach((p) => p.rows--); short -= n; }
  return { middle, left, right, short };
}

