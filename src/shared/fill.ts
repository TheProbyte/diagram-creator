// Layout math for "Fill area": as many rows as fit in a box. All in feet.
// Worked out with the stage at the top (y grows away from it), then turned.
import { rotatePt } from './geometry';

/** Which seating sections go in the box. Left and right are angled toward the middle. */
export type Sections = 'middle' | 'left' | 'right' | 'both' | 'all';
export type Aisles = 0 | 1 | 2 | 3 | 4 | 5;

/** Straight seating that is already there: its two sides and its front row, measured from the box's front left corner. */
export interface Neighbor { x0: number; x1: number; front: number }

export interface FillOptions {
  w: number; h: number; // the box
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
  /** Every second row sits half a place over, so nobody is right behind someone. */
  offset: boolean;
  /** Only left and right: the space between them. */
  middleGap: number;
  turn: number; // which way they face: 0 up, 90 right, 180 down, 270 left
  near?: Neighbor | null;
}

export interface Spot { x: number; y: number; rotation: number }
export interface FillResult {
  /** Centers relative to the middle of the box. */
  spots: Spot[];
  /** For one section on its own. */
  rows: number;
  perRow: number;
  /** An angled section would be wider if the box was deeper. */
  needsDepth: boolean;
  /** How much farther forward the box has to reach for the front rows to be level with the seating next to it. */
  needsFront: number;
  /** Level with the seating next to it. */
  level: boolean;
}

const EPS = 1e-6, MOST = 200;
const NOTHING: FillResult = { spots: [], rows: 0, perRow: 0, needsDepth: false, needsFront: 0, level: false };

/** Aisle choices that make sense for each kind of layout. */
export const aisleChoices = (s: Sections): Aisles[] => (s === 'middle' ? [0, 1, 2, 3, 4, 5] : s === 'all' ? [2, 3, 4, 5] : s === 'both' ? [] : [0, 1, 2]);

/** Share a row out over its sections as evenly as possible; the outer ones get any extra. */
function share(total: number, sections: number): number[] {
  const out = Array<number>(sections).fill(Math.floor(total / sections));
  for (let i = 0, extra = total % sections; extra > 0; i++, extra--) out[i % 2 ? sections - 1 - (i >> 1) : i >> 1]++;
  return out;
}

/** Where each piece starts along a row, with aisles between the sections. `step` is the extra an aisle adds. */
function along(n: number, sections: number, pitch: number, step: number): number[] {
  const out: number[] = [];
  let at = 0;
  share(n, sections).forEach((k, s) => { if (s) at += step; for (let i = 0; i < k; i++, at += pitch) out.push(at); });
  return out;
}

type Base = Omit<FillOptions, 'turn' | 'sections' | 'near' | 'w' | 'h' | 'middleGap'>;

/** Rows that face straight ahead, in a space `w` wide. */
function straight(o: Base, w: number, h: number, aisles: number): { w: number; n: number; rows: number; spots: Spot[] } | null {
  const pitch = o.itemW + o.gapX, half = o.offset ? pitch / 2 : 0;
  const rows = Math.min(MOST, Math.floor((h + o.gapY) / (o.itemH + o.gapY) + EPS));
  if (rows < 1) return null;
  for (let a = aisles; a >= 0; a--) {
    const step = o.aisleWidth - o.gapX + half; // offset rows reach into the aisle, so it is made that much wider
    const n = Math.min(MOST, Math.floor((w - half - a * step + o.gapX) / pitch + EPS));
    if (n < a + 1) continue; // too narrow for this many aisles
    const xs = along(n, a + 1, pitch, step), spots: Spot[] = [];
    for (let r = 0; r < rows; r++) for (const x of xs) spots.push({ x: x + o.itemW / 2 + (r % 2 ? half : 0), y: r * (o.itemH + o.gapY) + o.itemH / 2, rotation: 0 });
    return { w: xs[n - 1] + o.itemW + half, n, rows, spots };
  }
  return null;
}

/** One angled section, measured outward from its aisle (u) and back from its front corner on the aisle (v). */
function angled(o: Base, aisles: number) {
  const s = Math.sin((o.angle * Math.PI) / 180), c = Math.cos((o.angle * Math.PI) / 180);
  const pitch = o.itemW + o.gapX, pitchY = o.itemH + o.gapY, W = o.itemW, H = o.itemH;
  // straight aisle: each row drops straight back, just far enough to keep the same space between rows
  const backU = o.slanted ? s * pitchY : 0, backV = o.slanted ? c * pitchY : pitchY / c;
  // A row that drops straight back also slips sideways past the one in front. Undo that, so it is half a place over every time.
  const slip = o.slanted ? 0 : pitchY * (s / c);
  const push = (r: number) => (o.offset ? (((r % 2) * pitch) / 2 + r * slip + EPS) % pitch - EPS : 0);
  const most = !o.offset ? 0 : o.slanted ? pitch / 2 : pitch;
  let step = (o.slanted ? o.aisleWidth : (o.aisleWidth + H * s) / c) - o.gapX + most;
  if (o.offset && !o.slanted) step = Math.ceil(step / pitch - EPS) * pitch; // keeps rows half a place over across the aisle too
  const reach = (n: number) => { const x = along(n, aisles + 1, pitch, step); return x[n - 1]; };
  return {
    fewest: aisles + 1,
    /** How far the outer end reaches ahead of the aisle corner (the front row, or a longer offset row behind it). */
    ahead: (n: number) => Math.max(...[0, 1, 2, 3].map((r) => (reach(n) + push(r) + W) * s - r * backV)),
    width: (n: number, rows: number) => (reach(n) + (rows > 1 ? most : 0) + W) * c + H * s + (rows - 1) * backU,
    /** Rows that fit in `deep` feet behind the aisle corner. */
    rows: (deep: number) => Math.min(MOST, Math.floor((deep - H * c) / backV + EPS) + 1),
    /** Rows that fit side to side: offset rows need a little more, and a turned section gets wider with every row. */
    rowsAcross: (n: number, w: number) => ((reach(n) + most + W) * c + H * s > w + EPS ? 1 : !o.slanted || !s ? MOST : Math.floor((w - (reach(n) + most + W) * c - H * s) / backU + EPS) + 1),
    spots(n: number, rows: number, dir: -1 | 1, edge: number, front: number): Spot[] {
      const xs = along(n, aisles + 1, pitch, step), out: Spot[] = [];
      const u0 = (W * c + H * s) / 2, v0 = (H * c - W * s) / 2;
      for (let r = 0; r < rows; r++) for (const x of xs) {
        const a = x + push(r);
        out.push({ x: edge + dir * (u0 + a * c + r * backU), y: front + v0 - a * s + r * backV, rotation: -dir * o.angle });
      }
      return out;
    },
  };
}

interface Fit { n: number; rows: number; front: number; level: boolean; needsDepth: boolean; needsFront: number }
/** The angled section with the most places in a space `w` wide. Prefers one whose front is level with the seating next to it. */
function fitSide(o: Base, aisles: number, w: number, h: number, level: number | null): Fit | null {
  const g = angled(o, aisles);
  let best: Fit | null = null, bestLevel: Fit | null = null, widest = 0;
  for (let n = g.fewest; n <= MOST && g.width(n, 1) <= w + EPS; n++) {
    widest = n;
    const first = g.ahead(n), lined = level !== null && level >= first - EPS;
    const front = lined ? level! : first;
    const rows = Math.min(g.rows(h - front), g.rowsAcross(n, w));
    if (rows < 1) continue;
    const f: Fit = { n, rows, front, level: lined, needsDepth: false, needsFront: lined || level === null ? 0 : first - level };
    if (!best || n * rows >= best.n * best.rows) best = f;
    if (lined && (!bestLevel || n * rows >= bestLevel.n * bestLevel.rows)) bestLevel = f;
  }
  const f = bestLevel && best && bestLevel.n * bestLevel.rows >= best.n * best.rows * 0.6 ? bestLevel : best;
  return f && { ...f, needsDepth: !o.slanted && f.n < widest };
}

function layout(o: FillOptions, w: number, h: number): FillResult {
  const base: Base = { ...o, aisleWidth: Math.max(o.aisleWidth, o.gapX) };
  const A = base.aisleWidth, near = o.near;
  if (o.sections === 'middle' || !o.angle) {
    const m = straight(base, w, h, o.aisles);
    return m ? { ...NOTHING, spots: m.spots.map((s) => ({ ...s, x: s.x + (w - m.w) / 2 })), rows: m.rows, perRow: m.n } : NOTHING;
  }

  if (o.sections !== 'all') {
    const sides: (-1 | 1)[] = o.sections === 'left' ? [-1] : o.sections === 'right' ? [1] : [-1, 1];
    const inner = Math.max(o.aisles, 0), out = { ...NOTHING, spots: [] as Spot[], level: !!near };
    for (const dir of sides) {
      // the edge on the aisle: beside the seating that is there, or the edge of the box
      const open = o.sections !== 'both' ? (dir < 0 ? w : 0) : w / 2 + (dir * o.middleGap) / 2;
      const edge = !near ? open : dir < 0 ? Math.min(o.sections === 'both' ? w : open, near.x0 - A) : Math.max(o.sections === 'both' ? 0 : open, near.x1 + A);
      const f = fitSide(base, o.sections === 'both' ? 0 : inner, dir < 0 ? edge : w - edge, h, near ? near.front : null);
      if (!f) { out.level = false; continue; }
      out.spots.push(...angled(base, o.sections === 'both' ? 0 : inner).spots(f.n, f.rows, dir, edge, f.front));
      out.rows = f.rows; out.perRow = f.n;
      out.needsDepth ||= f.needsDepth;
      out.needsFront = Math.max(out.needsFront, f.needsFront);
      out.level &&= f.level;
    }
    return out;
  }

  // a straight middle with an angled section on each side, all level at the front
  const g = angled(base, 0);
  let best: { off: number; spots: Spot[] } | null = null;
  for (let middles = Math.max(1, o.aisles - 1); middles >= 1 && !best; middles--) {
    for (let n = 1; n <= MOST; n++) {
      const front = g.ahead(n);
      if (front > h * 0.5) break; // the middle keeps at least half the depth
      const rows = g.rows(h - front);
      if (rows < 1) break;
      const side = g.width(n, rows), m = straight(base, w - 2 * (side + A), h - front, middles - 1);
      if (!m || m.n < middles) break;
      const off = Math.abs(n - m.n / middles);
      if (best && off >= best.off) break; // sections as even as they get
      const x = (w - m.w) / 2;
      best = { off, spots: [
        ...m.spots.map((s) => ({ ...s, x: s.x + x, y: s.y + front })),
        ...g.spots(n, rows, -1, x - A, front), ...g.spots(n, rows, 1, x + m.w + A, front),
      ] };
    }
  }
  return best ? { ...NOTHING, spots: best.spots } : NOTHING;
}

export function fillArea(o: FillOptions): FillResult {
  const [w, h] = o.turn % 180 ? [o.h, o.w] : [o.w, o.h];
  const r = layout(o, w, h);
  return { ...r, spots: r.spots.map((s) => ({ ...rotatePt(s.x - w / 2, s.y - h / 2, o.turn), rotation: s.rotation + o.turn })) };
}
