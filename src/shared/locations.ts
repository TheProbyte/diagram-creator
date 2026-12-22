// The campus / building / room catalog.
//
// To add a room: add a node with a unique `id`, a `name`, and (once the
// official floor plan exists) a `map` filename that matches a PNG in /maps.
// Rooms without a map file are shown as "Map coming soon" until a map is
// added to /maps or uploaded by a manager from the website.
//
// `kind` picks the starter resource list (see defaultResources.ts). Managers
// can change every room's resources from the editor afterwards.

export type RoomKind =
  | 'worship'
  | 'lobby'
  | 'classroom'
  | 'kids'
  | 'student'
  | 'hall'
  | 'outdoor'
  | 'building';

export interface LocationNode {
  id: string;
  name: string;
  kind?: RoomKind;
  map?: string; // filename in /maps
  children?: LocationNode[];
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

export const LOCATION_TREE: LocationNode[] = [
  {
    id: 'milburn',
    name: 'Milburn Campus',
    children: [
      { id: 'milburn-worship', name: 'Worship Center', kind: 'worship', map: 'WC.png' },
      {
        id: 'milburn-g',
        name: 'Building G',
        children: [
          { id: 'milburn-g-whole', name: 'Whole Building', kind: 'building', map: 'building g.png' },
          { id: 'milburn-g-outlet', name: 'Outlet', kind: 'student', map: 'outlet.png' },
          { id: 'milburn-g-cinema', name: 'Cinema', kind: 'hall', map: 'cinema.png' },
          { id: 'milburn-g-kingdom-kids', name: 'Kingdom Kids', kind: 'kids', map: 'kingdom.png' },
          { id: 'milburn-g-lobby', name: 'Lobby', kind: 'lobby', map: 'G lobby.png' },
          ...range(1, 8).map((n) => ({
            id: `milburn-g-g${n}`,
            name: `G${n}`,
            kind: 'classroom' as RoomKind,
            map: `g${n}.png`,
          })),
        ],
      },
      {
        id: 'milburn-e',
        name: 'Building E',
        children: [
          { id: 'milburn-e-whole', name: 'Whole Building', kind: 'building', map: 'building e.png' },
          { id: 'milburn-e-lobby', name: 'Lobby', kind: 'lobby', map: 'E Lobby.png' },
          ...range(1, 20).map((n) => ({
            id: `milburn-e-e${n}`,
            name: `E${n}`,
            kind: 'classroom' as RoomKind,
            map: `e${n}.png`,
          })),
        ],
      },
      { id: 'milburn-student', name: 'Student Ministries', kind: 'student', map: 'stumin.png' },
      {
        id: 'milburn-peace',
        name: 'Peace Center',
        children: [
          { id: 'milburn-peace-1a', name: 'Peace 1A', kind: 'classroom', map: 'p1a.png' },
          { id: 'milburn-peace-2ab', name: 'Peace 2A/B', kind: 'classroom', map: 'P2a-b.png' },
          { id: 'milburn-peace-3ab', name: 'Peace 3A/B', kind: 'classroom', map: 'p3b-a.png' },
          { id: 'milburn-peace-5', name: 'Peace 5', kind: 'classroom', map: 'P5.png' },
          { id: 'milburn-peace-all', name: 'All Peace Center', kind: 'building', map: 'allpeace.png' },
          { id: 'milburn-peace-parking', name: 'Peace Center + Parking', kind: 'outdoor', map: 'AllPeace-Parking.png' },
        ],
      },
      {
        id: 'milburn-outdoors',
        name: 'Outdoors',
        children: [
          { id: 'milburn-out-sm-lawn', name: 'Student Ministries Lawn', kind: 'outdoor', map: 'stumin lawn.png' },
          { id: 'milburn-out-wc-lawn', name: 'Worship Center Lawn / Patio', kind: 'outdoor', map: 'wc lawn.png' },
          { id: 'milburn-out-lobby-lawn', name: 'Lobby / Patio / Lawn', kind: 'outdoor', map: 'lobby-patio-lawn Oct 2025.png' },
          { id: 'milburn-out-patio-lobby', name: 'Patio + Lobby', kind: 'outdoor', map: 'patio-lobby.png' },
          { id: 'milburn-out-origin-lawn', name: 'Origin Lawn', kind: 'outdoor', map: 'ORIGIN lawn.png' },
          { id: 'milburn-out-campus', name: 'Whole Campus', kind: 'outdoor', map: 'full map.png' },
        ],
      },
    ],
  },
  {
    id: 'bullard',
    name: 'Bullard Campus',
    children: [
      { id: 'bullard-lobby', name: 'Lobby', kind: 'lobby', map: 'bullard lobby.png' },
      { id: 'bullard-worship', name: 'Worship Center', kind: 'worship', map: 'bullard wc.png' },
      { id: 'bullard-room-1', name: 'Room 1', kind: 'classroom', map: 'room 1.png' },
      { id: 'bullard-room-2', name: 'Room 2', kind: 'classroom', map: 'room 2.png' },
      { id: 'bullard-room-3', name: 'Room 3', kind: 'classroom', map: 'room 3.png' },
    ],
  },
];

export interface FlatRoom {
  id: string;
  name: string;
  kind: RoomKind;
  map?: string;
  /** Names of ancestors, e.g. ["Milburn Campus", "Building G"] */
  path: string[];
  pathIds: string[];
  campusId: string;
  campusName: string;
}

export function flattenRooms(tree = LOCATION_TREE): FlatRoom[] {
  const out: FlatRoom[] = [];
  const walk = (nodes: LocationNode[], path: string[], pathIds: string[]) => {
    for (const n of nodes) {
      if (n.children) walk(n.children, [...path, n.name], [...pathIds, n.id]);
      else
        out.push({
          id: n.id,
          name: n.name,
          kind: n.kind ?? 'classroom',
          map: n.map,
          path,
          pathIds,
          campusId: pathIds[0] ?? n.id,
          campusName: path[0] ?? n.name,
        });
    }
  };
  walk(tree, [], []);
  return out;
}

export const ROOMS = flattenRooms();
export const ROOMS_BY_ID = new Map(ROOMS.map((r) => [r.id, r]));

export function roomLabel(id: string): string {
  const r = ROOMS_BY_ID.get(id);
  if (!r) return 'Unknown room';
  const parents = r.path.slice(1); // drop campus
  return [...parents, r.name].join(' · ');
}

/** What a diagram is called until someone names the event. */
export const blankName = (locationId: string) => `${ROOMS_BY_ID.get(locationId)?.name ?? 'Room'} setup`;
export const isBlankName = (name: string, locationId: string) => name.replace(/( \(copy( \d+)?\))+$/, '') === blankName(locationId);

export function findNode(id: string, tree = LOCATION_TREE): LocationNode | undefined {
  for (const n of tree) {
    if (n.id === id) return n;
    if (n.children) {
      const f = findNode(id, n.children);
      if (f) return f;
    }
  }
  return undefined;
}
