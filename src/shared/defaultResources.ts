// The furniture for every room, copied from the "Resources" sidebar drawn on
// that room's own map sheet: same names, sizes (measured at the sheet's scale)
// and colors.
//
// The sheets do not say how many of each item a room has, so quantities start
// as `null` (no limit), except where the church gave a count (heaters).
// Managers set real counts with "Edit resource".
//
// Rooms are filled from this file once per FURNITURE_VERSION. Raising the
// version replaces every room's furniture (a snapshot of an edited room is
// kept first, see ensureSeeded in the Worker).

import type { CompositePart, ResourceDef } from './types';

export const FURNITURE_VERSION = 2;

type Simple = Omit<ResourceDef, 'id' | 'locationId' | 'sort' | 'quantity'> & { quantity?: number };

const base = {
  shape: 'rect' as ResourceDef['shape'],
  opacity: 1,
  cornerRadius: 0,
  showName: true,
  affectedByBoundaries: true,
  respectsRestrictedAreas: true,
};
const item = (name: string, width: number, height: number, color: string, extra: Partial<Simple> = {}): Simple => ({ ...base, name, width, height, color, ...extra });

const TABLE = '#ceccc6';
const TAN = '#c4ad9b';
const GRAY = '#747c82';
const PATIO_GREY = '#545454';
const CART = '#af8d72';
const BENCH = '#8e7255';
const CANOPY = '#26282b';
// Chairs tuck under tables (that is how the sheets draw them), so overlapping one is not a conflict.
const seat = { showName: false, affectedByBoundaries: false };
const round = { shape: 'circle' as const };
// Things go underneath a canopy, so it is see-through and never "in the way".
const canopy = { opacity: 0.75, affectedByBoundaries: false };

const chair = (name: string, color: string, w = 1.5, h = 1.5) => ({ chair: item(name, w, h, color, seat) });

const tables = {
  'table-8ft': item('8ft Table', 8, 2, TABLE),
  'table-6ft': item('6ft Table', 6, 2, TABLE),
  'table-4ft': item('4ft Table', 4, 2, TABLE),
  'round-table': item('Round Table', 5, 5, TABLE, round),
};
const kidsChair = { 'kids-chair': item("Kid's Chair", 1.2, 1.2, '#e8b169', seat) };
const kidsTable = { 'kids-table': item("Kid's Table", 3, 5, '#d3c8b8', { shape: 'half' }) };
const bistro = { 'bistro-table': item('Wooden Bistro', 2, 2, '#7a5b4d', round) };
const podium = { podium: item('Podium', 1.2, 1.2, '#000000', { ...round, showName: false }) };
const coffeeCarts = {
  'coffee-cart-short': item('Short Coffee Cart', 4, 2.5, CART, { cornerRadius: 0.4 }),
  'coffee-cart-tall': item('Tall Coffee Cart', 4.5, 2.5, CART, { cornerRadius: 0.4 }),
  'coffee-cart-big': item('Big Coffee Cart', 4.5, 5.5, '#bc9d88', { cornerRadius: 0.4 }),
};
const metalSet = {
  'metal-round-table': item('Metal Round Table', 7, 7, '#161515', round),
  'metal-table-small': item('Small Metal Table', 2.5, 2.5, '#000000'),
  'metal-chair': item('Metal Chair', 1.5, 1.5, '#000000', seat),
};
const patioCouch = (color: string) => ({
  'patio-couch': item('Patio Couch Section', 2.2, 2.65, color, { cornerRadius: 0.25 }),
  'patio-couch-corner': item('Patio Couch Corner Section', 2.7, 2.7, color, { cornerRadius: 0.25 }),
});
const benches = {
  'bench-long': item('Longer Wooden Bench', 8, 2.9, BENCH),
  'bench-short': item('Shorter Wooden Bench', 6, 2.9, BENCH),
};
const canopies = {
  'canopy-10x10': item('10x10 Canopy', 10, 10, CANOPY, canopy),
  'canopy-10x20': item('10x20 Canopy', 20, 10, CANOPY, canopy),
};
const heater = { heater: item('Heater', 2, 2, '#4a5159', { ...round, quantity: 4 }) }; // the church owns four
const cornhole = { cornhole: item('Cornhole', 2, 3, '#b5a796', { marker: 'hole', showName: false }) };

// ---------------------------------------------------------------- arrangements

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Two chairs per side, tucked under a 5 ft round table. Six chairs leaves the top side open.
 *  `reach` is how far the chairs' outer edge sits from the table's center. */
function roundWithChairs(count: 6 | 8, chairDef: Simple, reach: number): Part[] {
  const out = reach - chairDef.height / 2;
  const side = chairDef.width / 2 + 0.08;
  const sides = count === 8 ? [0, 90, 180, 270] : [90, 180, 270]; // 0 = top
  const parts: Part[] = [{ key: 'round-table', dx: 0, dy: 0, rotation: 0 }];
  for (const deg of sides) {
    const a = (deg * Math.PI) / 180;
    for (const s of [-side, side])
      parts.push({ key: 'chair', dx: r3(s * Math.cos(a) + out * Math.sin(a)), dy: r3(s * Math.sin(a) - out * Math.cos(a)), rotation: deg });
  }
  return parts;
}

/** Six kids chairs around the curved side (curve on the right): feet across, feet down, degrees. Measured from the sheets, which draw them gray. */
export const KIDS_CHAIR_SPOTS: [number, number, number][] = [[-0.9, -3.33, 0], [0.87, -2.84, 27], [2.23, -1.54, 60], [2.23, 1.54, 120], [0.87, 2.84, 153], [-0.9, 3.33, 180]];
const kidsSixParts: Part[] = [
  { key: 'kids-table', dx: 0, dy: 0, rotation: 180 },
  ...KIDS_CHAIR_SPOTS.map(([dx, dy, rotation]) => ({ key: 'kids-chair', dx, dy, rotation, color: '#777777' })),
];

type Part = Omit<CompositePart, 'resourceId'> & { key: string };
interface Arrangement { name: string; parts: Part[] }
type Furniture = Record<string, Simple | Arrangement>;

const roundSets = (chairDef: Simple, reach = 2.67): Furniture => ({
  'round-table-8-chairs': { name: 'Round Table (8 Chairs)', parts: roundWithChairs(8, chairDef, reach) },
  'round-table-6-chairs': { name: 'Round Table (6 Chairs)', parts: roundWithChairs(6, chairDef, reach) },
});
const kidsSix: Furniture = { 'kids-table-6-chairs': { name: "Kid's Table (6 Kids Chairs)", parts: kidsSixParts } };

// ---------------------------------------------------------------- one list per sheet

const tanChair = chair('Chair', TAN);
const adultChair = chair('Adult Chair', TAN);
const outdoorChair = chair('Outdoor Chair', TAN);
const grayChair = chair('Chair', GRAY);
const bullardChair = chair('Chair', '#776457', 1.7, 2);

const CLASSROOM: Furniture = { ...adultChair, ...kidsChair, ...tables, ...kidsTable, ...kidsSix };
const STANDARD: Furniture = { ...tanChair, ...tables, ...roundSets(tanChair.chair) };
const WITH_KIDS_CHAIR: Furniture = { ...tanChair, ...kidsChair, ...tables, ...roundSets(tanChair.chair) };
const BUILDING_LOBBY: Furniture = { ...tanChair, ...kidsChair, ...tables };
const PEACE_CENTER: Furniture = { ...STANDARD, ...canopies };
const OUTDOOR_ONLY: Furniture = { ...bistro, ...podium, ...patioCouch('#d6cdc9'), ...coffeeCarts, ...metalSet, ...benches };
const LOBBY_PATIO_LAWN: Furniture = {
  ...outdoorChair, ...tables, ...OUTDOOR_ONLY, ...canopies, ...heater,
};

const ROOM_FURNITURE: Record<string, Furniture> = {
  'bullard-lobby': STANDARD,
  'bullard-worship': { ...bullardChair, ...tables, ...roundSets(bullardChair.chair, 3.1) },
  'bullard-room-1': STANDARD,
  'bullard-room-2': STANDARD,
  'bullard-room-3': STANDARD,
  'milburn-worship': {
    ...grayChair, ...tables, ...roundSets(grayChair.chair, 3.26), ...bistro, ...podium, ...coffeeCarts,
    'patio-couch': item('Patio Couch', 2.7, 2.2, '#cecece', { cornerRadius: 0.25 }),
    'patio-couch-corner': item('Patio Couch Corner', 2.7, 2.7, '#cecece', { cornerRadius: 0.25 }),
  },
  // The sheet still shows the old brown chairs; they were replaced with the Worship Center's gray ones.
  'milburn-student': {
    ...grayChair, ...tables, ...roundSets(grayChair.chair), ...bistro, ...podium, ...cornhole,
    'coffee-table': item('Coffee Table', 2.1, 2.1, '#aa5d43'),
    couch: item('Black Couch', 2.9, 2.3, '#303030', { cornerRadius: 0.4 }),
    'cart-small': item('Small Cart', 4, 2.5, CART, { cornerRadius: 0.4 }),
    'cart-corrugated': item('Corrugated Cart', 4.2, 2, '#0c0c0c'),
    'ping-pong': item('Ping Pong Table', 9, 5, '#3e543d', { marker: 'net' }),
    'south-lobby-table': item('South Lobby Table', 9, 4, '#594235'),
    'grey-patio-coffee-table': item('Grey Patio Coffee Table', 4, 2, PATIO_GREY),
    'grey-patio-foot-rest': item('Grey Patio Foot Rest', 2, 1.45, PATIO_GREY),
    'grey-patio-chair': item('Grey Patio Chair', 3, 2.5, PATIO_GREY),
    'grey-patio-couch': item('Grey Patio Couch', 5, 2.5, PATIO_GREY),
  },
  'milburn-g-whole': { ...adultChair, ...kidsChair, ...tables, ...roundSets(adultChair.chair), ...kidsTable, ...kidsSix, ...canopies, ...OUTDOOR_ONLY, ...cornhole, ...heater }, // also used for events that spill outside
  'milburn-g-outlet': WITH_KIDS_CHAIR,
  'milburn-g-cinema': WITH_KIDS_CHAIR,
  'milburn-g-kingdom-kids': WITH_KIDS_CHAIR,
  'milburn-g-lobby': BUILDING_LOBBY,
  'milburn-e-whole': { ...tanChair, ...kidsChair, ...tables, ...kidsTable, ...kidsSix },
  'milburn-e-lobby': BUILDING_LOBBY,
  'milburn-peace-1a': STANDARD,
  'milburn-peace-2ab': STANDARD,
  'milburn-peace-3ab': STANDARD, // the sheet labels a chair but the drawing of it is missing
  'milburn-peace-5': STANDARD,
  'milburn-peace-all': PEACE_CENTER,
  'milburn-peace-parking': { ...PEACE_CENTER, ...heater },
  'milburn-out-sm-lawn': { ...STANDARD, ...canopies, ...cornhole, ...heater },
  'milburn-out-wc-lawn': { ...tanChair, ...tables, ...roundSets(tanChair.chair), ...bistro, ...podium, ...patioCouch('#d13d3d'), ...metalSet, ...canopies, ...heater },
  'milburn-out-lobby-lawn': LOBBY_PATIO_LAWN,
  'milburn-out-origin-lawn': { ...outdoorChair, ...tables, ...canopies, ...heater },
  // The campus map has no furniture list of its own; use the fullest outdoor one.
  'milburn-out-campus': LOBBY_PATIO_LAWN,
};
for (let n = 1; n <= 8; n++) ROOM_FURNITURE[`milburn-g-g${n}`] = CLASSROOM;
for (let n = 1; n <= 20; n++) ROOM_FURNITURE[`milburn-e-e${n}`] = CLASSROOM;

/** Rooms without a list of their own (e.g. added later) start with the standard one. */
export function defaultResourcesFor(locationId: string): ResourceDef[] {
  const list = ROOM_FURNITURE[locationId] ?? STANDARD;
  const rid = (key: string) => `${locationId}:${key}`;
  return Object.entries(list).map(([key, f], sort): ResourceDef => {
    if (!('parts' in f) || !f.parts) return { quantity: null, ...(f as Simple), id: rid(key), locationId, sort };
    // bounding size of the arrangement, for previews
    let maxX = 0, maxY = 0;
    const parts = (f as Arrangement).parts.map(({ key: k, ...p }) => {
      const s = list[k] as Simple;
      const a = (p.rotation * Math.PI) / 180, c = Math.abs(Math.cos(a)), n = Math.abs(Math.sin(a));
      maxX = Math.max(maxX, Math.abs(p.dx) + (s.width * c + s.height * n) / 2);
      maxY = Math.max(maxY, Math.abs(p.dy) + (s.width * n + s.height * c) / 2);
      return { ...p, resourceId: rid(k) };
    });
    return { ...base, id: rid(key), locationId, name: f.name, width: r3(maxX * 2), height: r3(maxY * 2), color: '#888888', quantity: null, showName: false, parts, sort };
  });
}
