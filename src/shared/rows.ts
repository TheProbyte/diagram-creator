// Layout math for "Make rows" (rows of chairs, tables or ready-made sets). All in feet.

export type Aisles = 0 | 1 | 2;

export interface RowOptions {
  rows: number;
  perRow: number;
  aisles: Aisles; // 0 none, 1 down the center, 2 splits each row in three
  aisleWidth: number;
  itemW: number;
  itemH: number;
  gapX: number; // between neighbors in a row
  gapY: number; // between rows
}

export interface RowLayout {
  w: number;
  h: number;
  /** Piece centers, relative to the middle of the block. */
  spots: { x: number; y: number }[];
}

/** How many pieces sit in each section of a row, left to right. Always symmetric when it can be. */
export function rowSections(perRow: number, aisles: Aisles): number[] {
  if (aisles === 1) return [Math.ceil(perRow / 2), Math.floor(perRow / 2)].filter((n) => n > 0);
  if (aisles === 2) {
    const side = Math.max(1, Math.round(perRow / 3));
    return [side, perRow - side * 2, side].filter((n) => n > 0);
  }
  return [perRow];
}

export function rowLayout(o: RowOptions): RowLayout {
  const sections = perRowSections(o);
  const w = o.perRow * o.itemW + sections.reduce((n, s) => n + (s - 1) * o.gapX, 0) + (sections.length - 1) * o.aisleWidth;
  const h = o.rows * o.itemH + (o.rows - 1) * o.gapY;
  const xs: number[] = [];
  let x = -w / 2;
  sections.forEach((count, i) => {
    if (i) x += o.aisleWidth;
    for (let k = 0; k < count; k++) {
      if (k) x += o.gapX;
      xs.push(x + o.itemW / 2);
      x += o.itemW;
    }
  });
  const spots: RowLayout['spots'] = [];
  for (let r = 0; r < o.rows; r++) {
    const y = -h / 2 + o.itemH / 2 + r * (o.itemH + o.gapY);
    for (const px of xs) spots.push({ x: px, y });
  }
  return { w, h, spots };
}

function perRowSections(o: RowOptions): number[] {
  const s = rowSections(o.perRow, o.aisles);
  // too few pieces to split (e.g. 1 per row): no aisle
  return s.reduce((a, b) => a + b, 0) === o.perRow ? s : [o.perRow];
}
