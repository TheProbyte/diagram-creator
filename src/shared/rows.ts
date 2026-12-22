// Layout math for "Make rows" (rows of chairs, tables or ready-made sets). All in feet.
// The front (stage) is up. Side sections can be turned to face it.
import { rectPoly, rotatePt } from './geometry';

/** 1 = one down the center. 2 or more = a side section on each end, and one straight section fewer than there are aisles in between. */
export type Aisles = 0 | 1 | 2 | 3 | 4 | 5;
/** Pieces per row in the left section, in all the middle sections together, and in the right section. */
export interface RowSplit { left: number; middle: number; right: number }

export interface RowOptions {
  rows: number;
  /** Rows in the side sections, when that differs from the middle. All sections start level at the front. */
  sideRows?: number;
  split: RowSplit; // aisles go between the non-empty sections
  /** How many sections the middle is divided into, with an aisle between each. */
  middles?: number;
  /** Pieces left out at the back, for totals that don't divide evenly. */
  short?: number;
  aisleWidth: number;
  /** Degrees the side sections turn toward the front. 0 = straight rows. */
  angle?: number;
  /** Angled rows only. true: row ends line up straight toward the front. false: whole section turns, so the aisle slants. */
  straightAisle?: boolean;
  itemW: number;
  itemH: number;
  gapX: number; // between neighbors in a row
  gapY: number; // between rows
}

export interface RowLayout {
  w: number;
  h: number;
  /** Piece centers relative to the middle of the block, and how far each piece is turned. */
  spots: { x: number; y: number; rotation: number; key: string }[]; // key: the same seat keeps it when the layout changes
}

/** Split a row evenly around its aisles, the same on both sides when it can be. */
export function splitRow(perRow: number, aisles: Aisles): RowSplit {
  if (aisles === 1 && perRow > 1) return { left: Math.ceil(perRow / 2), middle: 0, right: Math.floor(perRow / 2) };
  if (aisles >= 2 && perRow > aisles) {
    const side = Math.max(1, Math.round(perRow / (aisles + 1)));
    const wide = Math.min(side, Math.floor((perRow - aisles + 1) / 2));
    return { left: wide, middle: perRow - wide * 2, right: wide };
  }
  return { left: 0, middle: perRow, right: 0 };
}

export const middlesFor = (aisles: Aisles) => Math.max(1, aisles - 1);
/** Divide the middle as evenly as possible; the outer sections get any extra. */
function middleSizes(total: number, sections: number): number[] {
  const n = Math.max(1, Math.min(sections, total || 1)), out = Array<number>(n).fill(Math.floor(total / n));
  for (let i = 0, extra = total % n; extra > 0; i++, extra--) out[i % 2 ? n - 1 - (i >> 1) : i >> 1]++;
  return out;
}

export const rowSize = (s: RowSplit) => s.left + s.middle + s.right;

export const pieceCount = (s: RowSplit, rows: number, sideRows = rows) => s.middle * rows + (s.left + s.right) * sideRows;

interface Spot { x: number; y: number; rotation: number; key: string; fromBack: number; fromCenter: number }

export function rowLayout(o: RowOptions): RowLayout {
  const pitchX = o.itemW + o.gapX, pitchY = o.itemH + o.gapY;
  const { left, middle, right } = o.split;
  const sideRows = o.sideRows ?? o.rows;
  const out: Spot[] = [];
  // seat number across the whole row, counted from its middle
  const half = Math.floor((left + middle + right) / 2);
  const key = (r: number, seat: number) => `${r}:${seat - half}`;

  const xs: number[] = [];
  let at = 0;
  middleSizes(middle, o.middles ?? 1).forEach((n, s) => {
    if (s) at += o.aisleWidth - o.gapX;
    for (let i = 0; i < n; i++, at += pitchX) xs.push(at + o.itemW / 2);
  });
  const midW = at - o.gapX;
  for (let r = 0; r < o.rows; r++) for (let i = 0; i < middle; i++) {
    const x = xs[i] - midW / 2;
    out.push({ x, y: r * pitchY, rotation: 0, key: key(r, left + i), fromBack: o.rows - 1 - r, fromCenter: Math.abs(x) });
  }
  const edge = middle ? midW / 2 + o.aisleWidth : o.aisleWidth / 2;

  const side = (count: number, dir: -1 | 1) => {
    if (!count) return;
    const deg = -dir * (o.angle ?? 0);
    const cos = Math.cos((deg * Math.PI) / 180);
    const spots: Spot[] = [];
    for (let r = 0; r < sideRows; r++) {
      // Straight aisle: each angled row drops straight back, just far enough to keep the same gap between rows.
      const back = o.straightAisle ? { x: 0, y: (r * pitchY) / cos } : rotatePt(0, r * pitchY, deg);
      for (let i = 0; i < count; i++) {
        const along = rotatePt(dir * i * pitchX, 0, deg); // i = 0 sits on the aisle
        spots.push({ x: along.x + back.x, y: along.y + back.y, rotation: deg, key: key(r, dir === -1 ? left - 1 - i : left + middle + i), fromBack: sideRows - 1 - r, fromCenter: edge + i * pitchX });
      }
    }
    // slide the section out so its closest corner is exactly one aisle away
    const b = bounds(spots, o);
    const dx = dir === 1 ? edge - b.minX : -edge - b.maxX;
    // and forward or back so its front corner on the aisle is level with the front of the middle section
    const dy = -o.itemH / 2 - rotatePt((-dir * o.itemW) / 2, -o.itemH / 2, deg).y;
    for (const s of spots) out.push({ ...s, x: s.x + dx, y: s.y + dy });
  };
  side(left, -1);
  side(right, 1);

  // each section's back row empties first, starting with the pieces farthest from the center
  let spots = out;
  if (o.short) {
    const drop = new Set([...out].sort((a, b) => a.fromBack - b.fromBack || b.fromCenter - a.fromCenter).slice(0, o.short));
    spots = out.filter((s) => !drop.has(s));
  }
  if (!spots.length) return { w: 0, h: 0, spots: [] };
  const b = bounds(spots, o);
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  return { w: b.maxX - b.minX, h: b.maxY - b.minY, spots: spots.map((s) => ({ x: s.x - cx, y: s.y - cy, rotation: s.rotation, key: s.key })) };
}

function bounds(spots: Spot[], o: RowOptions) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of spots) for (const p of rectPoly(s.x, s.y, o.itemW, o.itemH, s.rotation)) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}
