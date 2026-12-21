// Shared data types used by both the browser app and the Worker API.
// All diagram coordinates and resource dimensions are stored in FEET,
// measured from the top-left corner of the room's original map image.
// A room's `pxPerFoot` converts between feet and original-image pixels.

export type Role = 'user' | 'manager';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export type ResourceShape = 'rect' | 'circle' | 'triangle';

/** One piece of a composite resource, positioned relative to the composite's center. */
export interface CompositePart {
  resourceId: string; // a simple resource in the same room
  dx: number; // feet
  dy: number; // feet
  rotation: number; // degrees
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
  quantity: number; // physical inventory available in this room
  showName: boolean;
  /** Can collide with other furniture (off = may tuck under tables, etc.) */
  affectedByBoundaries: boolean;
  /** Must stay out of restricted areas and inside the map. Kept separate on purpose. */
  respectsRestrictedAreas: boolean;
  /** Draw a darker "back" strip so the facing direction is visible (chairs). */
  marker?: 'chair';
  /** When set, this resource is a predefined arrangement of other resources. */
  parts?: CompositePart[];
  sort: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RestrictedZone {
  id: string;
  x: number; // center, feet
  y: number;
  w: number;
  h: number;
  rotation: number;
}

export interface MapConfig {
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
  eventDate: string; // YYYY-MM-DD
  startTime: string; // HH:MM (24h)
  setupBy: string; // HH:MM
  setupByManual: boolean;
  notes: string;
}

interface BaseItem {
  id: string;
  x: number; // center, feet
  y: number;
  rotation: number; // degrees
  groupId?: string;
}

export interface ResourceItem extends BaseItem {
  type: 'resource';
  resourceId: string;
}

export interface TextItem extends BaseItem {
  type: 'text';
  text: string;
  fontSize: number; // feet
  color: string;
  background: string;
  showBackground: boolean;
  opacity: number;
}

export type ShapeKind = 'rect' | 'ellipse' | 'triangle' | 'line';

export interface ShapeItem extends BaseItem {
  type: 'shape';
  shape: ShapeKind;
  width: number; // feet (for a line: its length)
  height: number; // feet (for a line: its thickness)
  fill: string;
  opacity: number;
  cornerRadius: number; // feet
}

export type DiagramItem = ResourceItem | TextItem | ShapeItem;

export interface DiagramDoc {
  items: DiagramItem[]; // array order = layer order (first = bottom)
  /** Appearance of every resource used, so old diagrams survive resource deletion. */
  resourceSnapshots: Record<string, ResourceDef>;
  roomConfigVersion?: number;
}

export interface DiagramSummary {
  id: string;
  name: string;
  locationId: string;
  eventDate: string | null;
  createdAt: number;
  updatedAt: number;
  version: number;
  thumbVersion: number;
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
