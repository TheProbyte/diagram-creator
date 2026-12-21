// Starter resource lists, used the first time a room is opened.
//
// IMPORTANT: these are reasonable real-world furniture sizes (in feet) and
// placeholder quantities. They are NOT verified against Northpointe's actual
// inventory. Managers should confirm sizes and quantities for each room using
// "Edit resource" in the editor. After a room has been opened once, its
// resources live in the database and this file no longer affects it.

import type { CompositePart, ResourceDef } from './types';
import type { RoomKind } from './locations';

type Template = Omit<ResourceDef, 'id' | 'locationId' | 'sort' | 'quantity'> & { key: string };

const C = {
  chair: '#5b6b7f',
  table: '#b08a5a',
  round: '#a7825a',
  kids: '#6fa38a',
  podium: '#7a5c8e',
  cart: '#c07b4f',
  couch: '#8c6f5f',
  canopy: '#9bb3c9',
  game: '#4f8a68',
  patio: '#7f8f5f',
};

const base = {
  opacity: 1,
  cornerRadius: 0,
  showName: true,
  affectedByBoundaries: true,
  respectsRestrictedAreas: true,
};

const T: Record<string, Template> = {
  chair: { ...base, key: 'chair', name: 'Chair', shape: 'rect', width: 1.6, height: 1.7, color: C.chair, cornerRadius: 0.15, showName: false, marker: 'chair' },
  kidsChair: { ...base, key: 'kids-chair', name: "Children's Chair", shape: 'rect', width: 1.2, height: 1.2, color: C.kids, cornerRadius: 0.12, showName: false, marker: 'chair' },
  table8: { ...base, key: 'table-8ft', name: '8-Foot Table', shape: 'rect', width: 8, height: 2.5, color: C.table },
  table6: { ...base, key: 'table-6ft', name: '6-Foot Table', shape: 'rect', width: 6, height: 2.5, color: C.table },
  table4: { ...base, key: 'table-4ft', name: '4-Foot Table', shape: 'rect', width: 4, height: 2.5, color: C.table },
  round: { ...base, key: 'round-table', name: 'Round Table', shape: 'circle', width: 5, height: 5, color: C.round },
  kidsTable: { ...base, key: 'kids-table', name: "Children's Table", shape: 'rect', width: 4, height: 2, color: C.kids, cornerRadius: 0.2 },
  bistro: { ...base, key: 'bistro-table', name: 'Wooden Bistro Table', shape: 'circle', width: 2.5, height: 2.5, color: C.table, showName: false },
  podium: { ...base, key: 'podium', name: 'Podium', shape: 'rect', width: 2, height: 1.7, color: C.podium },
  cart: { ...base, key: 'coffee-cart', name: 'Coffee Cart', shape: 'rect', width: 4, height: 2, color: C.cart, cornerRadius: 0.2 },
  couch: { ...base, key: 'couch', name: 'Couch', shape: 'rect', width: 7, height: 3, color: C.couch, cornerRadius: 0.4 },
  canopy: { ...base, key: 'canopy', name: 'Canopy', shape: 'rect', width: 10, height: 10, color: C.canopy, opacity: 0.75 },
  cornhole: { ...base, key: 'cornhole', name: 'Cornhole Board', shape: 'rect', width: 2, height: 4, color: C.game },
  pingPong: { ...base, key: 'ping-pong', name: 'Ping Pong Table', shape: 'rect', width: 9, height: 5, color: C.game },
  patio: { ...base, key: 'patio-set', name: 'Patio Table', shape: 'circle', width: 3.5, height: 3.5, color: C.patio },
};

/** Chairs evenly spaced around a round table, facing the center. */
export function roundTableParts(tableId: string, chairId: string, tableDiameter: number, chairDepth: number, count: number): CompositePart[] {
  const r = tableDiameter / 2 + chairDepth / 2 - 0.2; // chair front tucks 0.2 ft under the edge
  const parts: CompositePart[] = [{ resourceId: tableId, dx: 0, dy: 0, rotation: 0 }];
  for (let i = 0; i < count; i++) {
    const theta = (i / count) * Math.PI * 2 - Math.PI / 2;
    parts.push({
      resourceId: chairId,
      dx: round3(Math.cos(theta) * r),
      dy: round3(Math.sin(theta) * r),
      rotation: round3(((theta * 180) / Math.PI + 90 + 360) % 360),
    });
  }
  return parts;
}

/** Chairs along both long sides of a rectangular table, facing it. */
export function rectTableParts(tableId: string, chairId: string, tableW: number, tableH: number, chairW: number, chairD: number, perSide: number): CompositePart[] {
  const parts: CompositePart[] = [{ resourceId: tableId, dx: 0, dy: 0, rotation: 0 }];
  const step = tableW / perSide;
  const y = tableH / 2 + chairD / 2 - 0.15;
  for (let i = 0; i < perSide; i++) {
    const dx = round3(-tableW / 2 + step * (i + 0.5));
    parts.push({ resourceId: chairId, dx, dy: -y, rotation: 0 }); // above, facing down
    parts.push({ resourceId: chairId, dx, dy: y, rotation: 180 }); // below, facing up
  }
  void chairW;
  return parts;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

type Entry = [Template, number];
type CompositeEntry = { key: string; name: string; build: (id: (t: Template) => string) => CompositePart[]; needs: Template[] };

const roundWith = (n: number): CompositeEntry => ({
  key: `round-table-${n}-chairs`,
  name: `Round Table with ${n} Chairs`,
  needs: [T.round, T.chair],
  build: (id) => roundTableParts(id(T.round), id(T.chair), T.round.width, T.chair.height, n),
});

const kidsWith6: CompositeEntry = {
  key: 'kids-table-6-chairs',
  name: "Children's Table with 6 Chairs",
  needs: [T.kidsTable, T.kidsChair],
  build: (id) => rectTableParts(id(T.kidsTable), id(T.kidsChair), T.kidsTable.width, T.kidsTable.height, T.kidsChair.width, T.kidsChair.height, 3),
};

const KIND_RESOURCES: Record<RoomKind, { simple: Entry[]; composite: CompositeEntry[] }> = {
  worship: {
    simple: [[T.chair, 500], [T.table8, 24], [T.table6, 20], [T.round, 30], [T.podium, 2], [T.cart, 2], [T.bistro, 10]],
    composite: [roundWith(8), roundWith(6)],
  },
  lobby: {
    simple: [[T.chair, 100], [T.table6, 10], [T.table8, 10], [T.round, 10], [T.bistro, 12], [T.cart, 2], [T.couch, 4]],
    composite: [roundWith(6)],
  },
  classroom: {
    simple: [[T.chair, 40], [T.table6, 8], [T.table8, 4], [T.table4, 4], [T.round, 6], [T.podium, 1]],
    composite: [roundWith(6)],
  },
  kids: {
    simple: [[T.kidsChair, 60], [T.kidsTable, 10], [T.chair, 20], [T.table6, 4]],
    composite: [kidsWith6],
  },
  student: {
    simple: [[T.chair, 150], [T.table6, 10], [T.table8, 10], [T.round, 12], [T.couch, 6], [T.bistro, 8], [T.pingPong, 2], [T.cornhole, 4]],
    composite: [roundWith(8)],
  },
  hall: {
    simple: [[T.chair, 120], [T.table6, 6], [T.table8, 6], [T.podium, 1], [T.cart, 1]],
    composite: [],
  },
  outdoor: {
    simple: [[T.chair, 300], [T.table8, 20], [T.table6, 20], [T.round, 20], [T.canopy, 10], [T.patio, 6], [T.bistro, 12], [T.cornhole, 6]],
    composite: [roundWith(8)],
  },
  building: {
    simple: [[T.chair, 300], [T.table6, 20], [T.table8, 20], [T.round, 20], [T.podium, 2], [T.cart, 2]],
    composite: [roundWith(8), roundWith(6)],
  },
};

export function defaultResourcesFor(locationId: string, kind: RoomKind): ResourceDef[] {
  const def = KIND_RESOURCES[kind] ?? KIND_RESOURCES.classroom;
  const id = (t: Template | { key: string }) => `${locationId}:${t.key}`;
  const out: ResourceDef[] = [];
  let sort = 0;
  for (const [t, qty] of def.simple) {
    const { key: _key, ...rest } = t;
    out.push({ ...rest, id: id(t), locationId, quantity: qty, sort: sort++ });
  }
  for (const c of def.composite) {
    const parts = c.build(id);
    // bounding size of the arrangement, for previews
    const have = new Map(out.map((r) => [r.id, r]));
    let maxX = 0, maxY = 0;
    for (const p of parts) {
      const r = have.get(p.resourceId);
      if (!r) continue;
      const ext = Math.hypot(r.width, r.height) / 2;
      maxX = Math.max(maxX, Math.abs(p.dx) + ext);
      maxY = Math.max(maxY, Math.abs(p.dy) + ext);
    }
    out.push({
      ...base,
      id: id(c),
      locationId,
      name: c.name,
      shape: 'rect',
      width: round3(maxX * 2),
      height: round3(maxY * 2),
      color: '#888888',
      quantity: 0, // composites draw from their parts' inventory
      showName: false,
      parts,
      sort: sort++,
    });
  }
  return out;
}
