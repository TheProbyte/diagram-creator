// Furniture that is always in a room. It is drawn on every diagram of that room and can't be deleted.
//  - The small G and E rooms: two half-round kids tables. They can go anywhere on the floor, never past the walls.
//  - Student Ministries: the two South Lobby tables. They can't be moved, but their chairs can be taken away.
// Either kind of table can have its chairs switched on or off, and the chairs stick to the table.
import { defaultResourcesFor, KIDS_CHAIR_SPOTS } from './defaultResources';
import { polyAABB, unionAABB, type AABB, type Poly, type ResourceLookup } from './geometry';
import type { CompositePart, DiagramItem, MapConfig, ResourceDef, ResourceItem } from './types';

/** Inside of the walls (and in front of the counters), measured on the maps: map width, then left, top, right, bottom. */
const FLOORS: Record<string, [number, number, number, number, number]> = {
  'g1': [1307, 42, 40, 579, 557],
  'g2': [1307, 41, 40, 600, 558],
  'g3': [1327, 40, 43, 599, 597],
  'g4': [1308, 42, 41, 580, 597],
  'g5': [1309, 43, 40, 580, 595],
  'g6': [1308, 41, 41, 600, 596],
  'g7': [1308, 41, 43, 601, 615],
  'g8': [1284, 40, 41, 576, 613],
  'e1': [1355, 43, 102, 653, 670],
  'e2': [1355, 41, 101, 652, 668],
  'e3': [1219, 43, 41, 510, 549],
  'e4': [1314, 42, 40, 606, 547],
  'e5': [1317, 43, 42, 597, 550],
  'e6': [1317, 41, 40, 598, 548],
  'e7': [1344, 42, 41, 653, 451],
  'e8': [1345, 41, 41, 653, 454],
  'e9': [1303, 41, 41, 598, 454],
  'e10': [1305, 41, 41, 597, 451],
  'e11': [1305, 40, 41, 604, 548],
  'e12': [1211, 40, 40, 507, 547],
  'e13': [1355, 40, 40, 651, 608],
  'e14': [1355, 40, 40, 650, 608],
  'e15': [1295, 41, 40, 585, 579],
  'e16': [1310, 42, 40, 618, 579],
  'e17': [1291, 40, 40, 581, 578],
  'e18': [1294, 40, 40, 597, 578],
  'e19': [1294, 40, 42, 594, 550],
  'e20': [1294, 42, 41, 599, 549],
};
const STUMIN = 'milburn-student';
/** Where the South Lobby tables are drawn on the original map. */
const LOBBY = { mapW: 4567, spots: [{ x: 543, y: 1755.5 }, { x: 777, y: 1755.5 }] };

const WITH_CHAIRS = '+chairs';
const keyOf = (resourceId: string) => resourceId.split(':')[1] ?? '';
/** The table itself, whether or not its chairs are on. */
export const tableId = (resourceId: string) => (resourceId.endsWith(WITH_CHAIRS) ? resourceId.slice(0, -WITH_CHAIRS.length) : resourceId);
export const hasChairs = (i: DiagramItem) => i.type === 'resource' && i.resourceId.endsWith(WITH_CHAIRS);
export const withChairs = (i: ResourceItem, on: boolean): ResourceItem => ({ ...i, resourceId: tableId(i.resourceId) + (on ? WITH_CHAIRS : '') });

export const isBuiltIn = (i: DiagramItem): i is ResourceItem & { builtIn: string } => i.type === 'resource' && !!i.builtIn;
/** Built in and bolted down: the South Lobby tables. */
export const isFixed = (i: DiagramItem) => isBuiltIn(i) && i.builtIn.startsWith('lobby');
/** Tables whose chairs can be switched on and off. */
export const takesChairs = (i: DiagramItem): i is ResourceItem => i.type === 'resource' && (isFixed(i) || keyOf(tableId(i.resourceId)) === 'kids-table');
export const chairsPerTable = (i: ResourceItem) => (isFixed(i) ? 8 : 6);

// ---------------------------------------------------------------------------
// What a table with its chairs looks like

/** Three along each side and one at each end, tucked in a little. */
const LOBBY_CHAIRS: [number, number, number][] = [-2.8, 0, 2.8].flatMap((x): [number, number, number][] => [[x, -2.45, 0], [x, 2.45, 180]]).concat([[4.95, 0, 90], [-4.95, 0, 270]]);

const originals = new Map<string, ResourceDef | undefined>();
/** As it came with the room, in case a manager removed it from the furniture list. */
function original(id: string): ResourceDef | undefined {
  if (!originals.has(id)) {
    const loc = id.split(':')[0];
    const chair = keyOf(id) === 'south-lobby-chair';
    const d = defaultResourcesFor(loc).find((r) => r.id === (chair ? `${loc}:chair` : id));
    originals.set(id, d && chair ? { ...d, id, name: 'South Lobby Chair', stays: true } : d);
  }
  return originals.get(id);
}

const sets = new Map<string, { table: ResourceDef; chair: ResourceDef; def: ResourceDef }>();
/** Furniture the room's own list doesn't have: a table with its chairs, or a built-in piece. */
export function builtInDef(id: string, lookup: ResourceLookup): ResourceDef | undefined {
  if (!id.endsWith(WITH_CHAIRS)) return /:(kids-table|kids-chair|south-lobby-table|south-lobby-chair)$/.test(id) ? original(id) : undefined;
  const tid = tableId(id), loc = tid.split(':')[0], lobby = keyOf(tid) === 'south-lobby-table';
  const cid = `${loc}:${lobby ? 'south-lobby-chair' : 'kids-chair'}`;
  const table = lookup(tid) ?? original(tid), chair = lookup(cid) ?? original(cid);
  if (!table || !chair) return undefined;
  const hit = sets.get(id);
  if (hit && hit.table === table && hit.chair === chair) return hit.def;
  const spots: [number, number, number][] = lobby ? LOBBY_CHAIRS : KIDS_CHAIR_SPOTS.map(([x, y, r]) => [-x, -y, r + 180]); // the table's curve is on its left
  const parts: CompositePart[] = [{ resourceId: tid, dx: 0, dy: 0, rotation: 0 },
    ...spots.map(([dx, dy, rotation]) => ({ resourceId: cid, dx, dy, rotation, ...(lobby ? {} : { color: '#777777' }) }))];
  const def: ResourceDef = { ...table, id, name: lobby ? 'South Lobby Table with Chairs' : "Kid's Table with 6 Kid's Chairs", width: lobby ? 11.4 : 6, height: lobby ? 6.4 : 7.9, parts, quantity: null, showName: false, marker: undefined };
  sets.set(id, { table, chair, def });
  return def;
}

// ---------------------------------------------------------------------------
// Which room has what, and where

export interface BuiltIns {
  /** How they stand in a new diagram. */
  items: ResourceItem[];
  /** Movable ones must stay inside this. */
  floor: AABB | null;
  /** Not offered in the furniture list, because they are already there. */
  hidden: Set<string>;
}

export function builtInsFor(locationId: string, map: MapConfig): BuiltIns | null {
  if (!map.imgW) return null;
  const at = (key: string, resource: string, x: number, y: number, rotation: number, locked?: true): ResourceItem =>
    ({ id: `built-in-${key}`, type: 'resource', resourceId: `${locationId}:${resource}`, x, y, rotation, builtIn: key, ...(locked ? { locked } : {}) });
  if (locationId === STUMIN) {
    const k = map.imgW / LOBBY.mapW; // a manager may have put up a bigger or smaller picture of the same map
    return {
      items: LOBBY.spots.map((s, i) => at(`lobby-${i + 1}`, `south-lobby-table${WITH_CHAIRS}`, s.x * k, s.y * k, 90, true)),
      floor: null, hidden: new Set([`${locationId}:south-lobby-table`]),
    };
  }
  const floor = FLOORS[/^milburn-[ge]-([ge]\d+)$/.exec(locationId)?.[1] ?? ''];
  if (!floor) return null;
  const [mapW, x0, y0, x1, y1] = floor, k = map.imgW / mapW, c = map.crop, wall = 1.4 * map.pxPerFoot;
  const f: AABB = map.source === 'upload' && map.imgW !== mapW
    ? { minX: c.x + wall, minY: c.y + wall, maxX: c.x + c.w - wall, maxY: c.y + c.h - wall } // a different picture: assume the usual walls
    : { minX: x0 * k, minY: y0 * k, maxX: x1 * k, maxY: y1 * k };
  const cx = (f.minX + f.maxX) / 2, cy = (f.minY + f.maxY) / 2, half = 1.51 * map.pxPerFoot; // flat sides together
  return {
    items: [at('kids-1', 'kids-table', cx - half, cy, 0), at('kids-2', 'kids-table', cx + half, cy, 180)],
    floor: f, hidden: new Set([`${locationId}:kids-table`, `${locationId}:kids-table-6-chairs`]),
  };
}

/** Make sure a diagram has the room's built-in furniture. Tables that were added by hand before become the built-in ones. */
export function withBuiltIns(items: DiagramItem[], b: BuiltIns, ppf: number): DiagramItem[] {
  const next = [...items];
  const near = (a: { x: number; y: number }, z: { x: number; y: number }) => Math.hypot(a.x - z.x, a.y - z.y) / ppf;
  const missing: ResourceItem[] = [];
  for (const spot of b.items) {
    const fixed = isFixed(spot);
    let at = next.findIndex((i) => isBuiltIn(i) && i.builtIn === spot.builtIn);
    if (fixed) {
      const was = at >= 0 ? (next.splice(at, 1)[0] as ResourceItem) : null;
      // drawn over the ones on the old map
      while ((at = next.findIndex((i) => i.type === 'resource' && !i.builtIn && keyOf(i.resourceId) === 'south-lobby-table' && near(i, spot) < 4)) >= 0) next.splice(at, 1);
      missing.push(was ? { ...spot, id: was.id, resourceId: was.resourceId } : spot);
      continue;
    }
    if (at >= 0) continue;
    at = next.findIndex((i) => i.type === 'resource' && !i.builtIn && /^kids-table(-6-chairs|\+chairs)?$/.test(keyOf(i.resourceId)));
    if (at < 0) { missing.push(spot); continue; }
    const i = next[at] as ResourceItem;
    next[at] = { ...i, builtIn: spot.builtIn, ...(keyOf(i.resourceId) === 'kids-table-6-chairs' ? { resourceId: `${i.resourceId.split(':')[0]}:kids-table${WITH_CHAIRS}`, rotation: (i.rotation + 180) % 360 } : {}) };
  }
  // only one was there: don't put the other on top of it
  if (b.floor && missing.length === 1) {
    const f = b.floor, there = next.find(isBuiltIn)!, in3 = 3.2 * ppf;
    const spots = [missing[0], ...b.items, ...[f.minX + in3, f.maxX - in3].flatMap((x) => [f.minY + in3, f.maxY - in3].map((y) => ({ x, y, rotation: 0 })))];
    const s = spots.find((p) => near(p, there) > 5.5) ?? spots[0];
    missing[0] = { ...missing[0], x: s.x, y: s.y, rotation: s.rotation };
  }
  return [...missing, ...next];
}

/** How far to push these back so every movable built-in table is on the floor again. */
export function pushInside(items: Iterable<DiagramItem>, floor: AABB, polys: (i: DiagramItem) => Poly[]): { dx: number; dy: number } {
  const boxes = [...items].filter((i) => isBuiltIn(i) && !isFixed(i)).map((i) => polyAABB(polys(i)));
  if (!boxes.length) return { dx: 0, dy: 0 };
  const b = unionAABB(boxes);
  const push = (lo: number, hi: number, min: number, max: number) => (hi - lo > max - min ? (min + max - lo - hi) / 2 : lo < min ? min - lo : hi > max ? max - hi : 0);
  return { dx: push(b.minX, b.maxX, floor.minX, floor.maxX), dy: push(b.minY, b.maxY, floor.minY, floor.maxY) };
}
