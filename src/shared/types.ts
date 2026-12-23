// Shared data types used by both the browser app and the Worker API.
//
// Units:
//  - Positions on a diagram (items, zones, crop) are in ORIGINAL MAP PIXELS,
//    measured from the top-left of the room's original floor plan image. They
//    do not depend on screen size, zoom, or the optimized display image.
//  - Resource dimensions are in FEET. The room's `pxPerFoot` converts feet to
//    map pixels, so recalibrating a room fixes furniture size without moving
//    anything off its spot on the floor plan.

import type { FillShape, FillSize } from './fill';

export type Role = 'user' | 'manager';

/** Someone who has signed in, as managers see them. `fixed`: always a manager, set in the site settings. */
export interface Person extends User { lastSeenAt: number | null; diagrams: number; fixed: boolean }

export type ReportKind = 'bug' | 'idea' | 'measurement';
export interface Report {
  id: string;
  kind: ReportKind;
  locationId: string | null;
  message: string;
  createdAt: number;
  doneAt: number | null;
  from: string; // name of whoever sent it
  email: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** When they finished or skipped the tutorial. */
  tourAt?: number | null;
}

/** 'half' = half-round kid's table: flat side (with a notch) on the right, curve on the left. */
export type ResourceShape = 'rect' | 'circle' | 'triangle' | 'half';

/** One piece of a composite resource, positioned relative to the composite's center. */
export interface CompositePart {
  resourceId: string; // a simple resource in the same room
  dx: number; // feet
  dy: number; // feet
  rotation: number; // degrees
  color?: string; // drawn in this color instead of the resource's own
}

export interface ResourceDef {
  id: string;
  locationId: string;
  name: string;
  shape: ResourceShape;
  width: number; // feet
  height: number; // feet
  color: string;
  opacity: number; // 0..1
  cornerRadius: number; // feet
  quantity: number | null; // physical inventory available in this room; null = no limit set
  showName: boolean;
  /** Can collide with other furniture (off = may tuck under tables, etc.) */
  affectedByBoundaries: boolean;
  /** Must stay out of restricted areas and inside the map. Kept separate on purpose. */
  respectsRestrictedAreas: boolean;
  /** Extra detail: a darker chair back, a cornhole hole, or a ping pong net. */
  marker?: 'chair' | 'hole' | 'net';
  /** When set, this resource is a predefined arrangement of other resources. */
  parts?: CompositePart[];
  sort: number;
  /** Part of the building: never counted as furniture to bring or as extra seats. */
  stays?: boolean;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RestrictedZone {
  id: string;
  x: number; // center, map px
  y: number;
  w: number;
  h: number;
  rotation: number;
}

export interface MapConfig {
  /** Changes whenever the picture does. */
  rev: string;
  /** URL of the display image (may be downscaled from the original). */
  imageUrl: string | null;
  thumbUrl: string | null;
  /** Dimensions of the ORIGINAL image in pixels. Coordinates never depend on the display image size. */
  imgW: number;
  imgH: number;
  pxPerFoot: number;
  calibrated: boolean;
  /** Working area in original-image pixels. Non-destructive. */
  crop: Rect;
  zones: RestrictedZone[];
  /** 'static' = from the maps/ folder; 'upload' = replaced by a manager. */
  source: 'static' | 'upload' | 'none';
}

export interface RoomData {
  locationId: string;
  configVersion: number;
  map: MapConfig;
  resources: ResourceDef[];
}

export interface EventInfo {
  eventName: string;
  ministry: string;
  eventDate: string; // YYYY-MM-DD. Empty for a weekly event
  /** Happens every week on this day (0 = Sunday). */
  weekday?: number | null;
  startTime: string; // HH:MM (24h)
  setupBy: string; // HH:MM
  setupByManual: boolean;
  /** Set up this many days before the event. 0 or missing = the same day. */
  setupDaysBefore?: number;
  notes: string;
}

interface BaseItem {
  id: string;
  x: number; // center, map px
  y: number;
  rotation: number; // degrees
  groupId?: string;
  /** Locked items can be selected and unlocked, but not moved, turned, changed or deleted. */
  locked?: boolean;
}

export interface ResourceItem extends BaseItem {
  type: 'resource';
  resourceId: string;
  /** Always in this room (see builtins.ts): which one it is. */
  builtIn?: string;
}

export interface TextItem extends BaseItem {
  type: 'text';
  text: string;
  fontSize: number; // map px
  color: string;
  background: string;
  showBackground: boolean;
  opacity: number;
}

export type ShapeKind = 'rect' | 'ellipse' | 'triangle' | 'line';

export interface ShapeItem extends BaseItem {
  type: 'shape';
  shape: ShapeKind;
  width: number; // map px (for a line: its length)
  height: number; // map px (for a line: its thickness)
  fill: string;
  opacity: number;
  cornerRadius: number; // map px
  // lines only
  /** Arrow points at the start and end. */
  tipStart?: boolean;
  tipEnd?: boolean;
  /** A curved line passes through this point: map px from its center, before it is turned. */
  bendX?: number;
  bendY?: number;
}

export type DiagramItem = ResourceItem | TextItem | ShapeItem;

/** A measurement left on the diagram, in map px. Furniture snaps to it. Never printed on the setup sheet. */
export interface Tape { id: string; a: { x: number; y: number }; b: { x: number; y: number } }

/** A block of furniture made with Fill area. It can be moved and turned; `anchor` is one of its pieces, to find it back. */
export interface FillRecipe {
  resourceId: string;
  shape: Omit<FillShape, 'itemW' | 'itemH'>;
  size: FillSize;
  gap: number;
  /** That piece, and its spot in the layout (feet). */
  anchor: { id: string; x: number; y: number; rotation: number };
}

export interface DiagramDoc {
  items: DiagramItem[]; // array order = layer order (first = bottom)
  /** Appearance of every resource used, so old diagrams survive resource deletion. */
  resourceSnapshots: Record<string, ResourceDef>;
  tapes?: Tape[];
  roomConfigVersion?: number;
  /** Original map width when last saved; if a manager replaces the map with a
   *  different resolution, positions are rescaled on open. */
  mapW?: number;
  /** How each filled block was made, by group, so its rows and seats can still be changed. */
  fills?: Record<string, FillRecipe>;
  /** The map it was last arranged on. When the room's map is different, opening the diagram offers to move it over. */
  map?: MapRef;
}

/** One version of a room's map. Its picture is kept after the room gets a new one. */
export interface MapRef {
  rev: string;
  url: string | null;
  w: number;
  h: number;
  ppf: number;
  crop: Rect;
}

export interface DiagramSummary {
  id: string;
  name: string;
  locationId: string;
  eventDate: string | null;
  /** Weekly event: which day (0 = Sunday). */
  weekday: number | null;
  createdAt: number;
  updatedAt: number;
  version: number;
  thumbVersion: number;
  /** There is a link other people can open. */
  shared?: boolean;
  /** The room's map has changed since this was arranged. */
  oldMap?: boolean;
}

/** A starting point a manager saved for a room. */
export interface SetupSummary {
  id: string;
  name: string;
  locationId: string;
  seats: number;
  thumb: number; // version of its picture; 0 = none
}

export interface ShareInfo { token: string | null; copies: boolean }

/** What someone sees who opens a share link. */
export interface SharedDiagram {
  /** The room's map has changed since this was arranged. */
  oldMap?: boolean;
  name: string;
  event: EventInfo;
  doc: DiagramDoc;
  version: number;
  updatedAt: number;
  from: string;
  copies: boolean;
  /** Set when it's your own diagram. */
  ownId: string | null;
  /** The copy you already made from this link. */
  myCopy: string | null;
  room: RoomData;
}

export interface DeletedDiagram extends DiagramSummary {
  deletedAt: number;
  /** When it is removed for good. */
  expiresAt: number;
}

export interface Diagram extends DiagramSummary {
  ownerId: string;
  event: EventInfo;
  doc: DiagramDoc;
}

export const emptyEvent = (): EventInfo => ({
  eventName: '',
  ministry: '',
  eventDate: '',
  startTime: '',
  setupBy: '',
  setupByManual: false,
  notes: '',
});
