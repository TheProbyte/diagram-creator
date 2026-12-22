// Builds the standardized facilities setup sheet (PNG) and dashboard thumbnails.
import type { DiagramItem, EventInfo, MapConfig } from '../../shared/types';
import { chairsPerTable, hasChairs, isBuiltIn, isFixed, tableId } from '../../shared/builtins';
import { countSeats, countUsage, type ResourceLookup } from '../../shared/geometry';
import { ROOMS_BY_ID } from '../../shared/locations';
import { dayOf, isoDay, WEEKDAYS } from '../ui/dates';
import { drawItem, FONT } from './render';

const imageCache = new Map<string, Promise<HTMLImageElement>>();
export function loadImage(url: string): Promise<HTMLImageElement> {
  let p = imageCache.get(url);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => { imageCache.delete(url); reject(new Error('Could not load the room map.')); };
      img.src = url;
    });
    imageCache.set(url, p);
  }
  return p;
}

interface SceneInput {
  items: DiagramItem[];
  lookup: ResourceLookup;
  ppf: number;
  map: MapConfig;
  image: HTMLImageElement | null;
}

/** Draw the cropped map and items so that the crop fills (w × h) at (x, y). */
function drawScene(ctx: CanvasRenderingContext2D, s: SceneInput, x: number, y: number, w: number, h: number) {
  const c = s.map.crop;
  const k = w / c.w;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#fff';
  ctx.fillRect(x, y, w, h);
  ctx.translate(x - c.x * k, y - c.y * k);
  ctx.scale(k, k);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (s.image) ctx.drawImage(s.image, 0, 0, s.map.imgW, s.map.imgH);
  for (const it of s.items) drawItem(ctx, it, s.lookup, s.ppf, { scale: k });
  ctx.restore();
}

const plural = (name: string, n: number) => {
  if (n === 1) return name;
  if (/(ch|sh|s|x|z)$/i.test(name)) return name + 'es';
  if (/[^aeiou]y$/i.test(name)) return name.slice(0, -1) + 'ies';
  return name + 's';
};

/** Human-readable list of what facilities needs to set up. */
export function resourceSummary(items: DiagramItem[], lookup: ResourceLookup) {
  // tables that belong to the room are already there; only their chairs may need doing
  const room = items.filter(isBuiltIn), kids = room.filter((i) => !isFixed(i));
  const used = countUsage(items, lookup);
  for (const i of room) {
    const id = tableId(i.resourceId), left = (used.get(id) ?? 0) - 1;
    if (left > 0) used.set(id, left); else used.delete(id);
  }
  for (const id of [...used.keys()]) if (lookup(id)?.stays) used.delete(id);
  const away = room.filter((i) => isFixed(i) && !hasChairs(i)).reduce((n, i) => n + chairsPerTable(i), 0);
  const lines = [...used.entries()]
    .map(([id, n]) => ({ n, name: lookup(id)?.name ?? 'Item' }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
    .map(({ n, name }) => `${n} ${plural(name, n)}`);
  if (away) lines.push(`Take away ${away} South Lobby chairs`);
  // explain prebuilt arrangements so the counts make sense
  const combos = new Map<string, number>();
  for (const it of items) if (it.type === 'resource' && !isBuiltIn(it)) {
    const d = lookup(it.resourceId);
    if (d?.parts?.length) combos.set(d.name, (combos.get(d.name) ?? 0) + 1);
  }
  const notes = [...combos.entries()].map(([name, n]) => `Includes ${n} × ${name}`);
  if (kids.length) notes.push(`The ${kids.length} kids tables are always in this room`);
  return { lines, notes, seats: countSeats(items, lookup), total: [...used.values()].reduce((a, b) => a + b, 0) + away };
}

export function formatDate(d: string, short = false) {
  if (!d) return '—';
  return dayOf(d).toLocaleDateString(undefined, short ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}
/** "Every Sunday", the date, or nothing yet. */
export const eventWhen = (e: EventInfo) => (e.weekday != null ? `Every ${WEEKDAYS[e.weekday]}` : e.eventDate ? formatDate(e.eventDate) : '');
/** Follows "Set up by": just the time when it's the same day, otherwise the day too. */
export function setupWhen(e: EventInfo) {
  const n = e.setupDaysBefore ?? 0, time = formatTime(e.setupBy);
  if (!n) return time;
  if (e.weekday != null) return `${time} on ${WEEKDAYS[(((e.weekday - n) % 7) + 7) % 7]}`;
  if (!e.eventDate) return `${time} ${n === 1 ? 'the day before' : `${n} days before`}`;
  const d = dayOf(e.eventDate);
  d.setDate(d.getDate() - n);
  return `${time} on ${formatDate(isoDay(d), true)}`;
}
export const sheetFileName = (e: EventInfo, name: string) =>
  `${`${e.eventName || name}`.replace(/[^\w\- ]+/g, '').trim() || 'setup'}${e.weekday != null ? ` ${WEEKDAYS[e.weekday]}s` : e.eventDate ? ` ${e.eventDate}` : ''}.png`;

export function formatTime(t: string) {
  if (!t) return '—';
  const [h, m] = t.split(':').map(Number);
  const d = new Date(2000, 0, 1, h, m);
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = w; }
      else line = t;
    }
    out.push(line);
  }
  return out;
}

export interface SheetInput extends SceneInput {
  locationId: string;
  event: EventInfo;
  diagramName: string;
}

export function renderSheet(s: SheetInput): HTMLCanvasElement {
  const c = s.map.crop;
  const aspect = c.h / c.w;
  // map area: high resolution but bounded so the PNG stays reasonable
  let mapW = Math.min(4200, Math.max(2400, c.w));
  let mapH = mapW * aspect;
  if (mapH > 4200) { mapH = 4200; mapW = mapH / aspect; }
  const W = Math.max(2400, Math.round(mapW + 0));
  const M = Math.round(W * 0.04); // outer margin
  const innerW = W - M * 2;
  mapW = Math.min(mapW, innerW);
  mapH = mapW * aspect;
  const u = W / 100; // typographic unit

  const room = ROOMS_BY_ID.get(s.locationId);
  const summary = resourceSummary(s.items, s.lookup);

  // measure bottom section height first
  const meas = document.createElement('canvas').getContext('2d')!;
  meas.font = `500 ${u * 1.45}px ${FONT}`;
  const colW = (innerW - M) / 2;
  const notes = s.event.notes.trim();
  const noteLines = notes ? notes.split('\n').filter(Boolean).flatMap((l) => wrap(meas, '•  ' + l.replace(/^[-•*]\s*/, ''), colW)) : ['None'];
  const resLines = summary.lines.length ? [...summary.lines.map((l) => '•  ' + l), ...summary.notes.map((n) => '   ' + n)] : [summary.notes.length ? 'No extra furniture' : 'No furniture — room should be cleared', ...summary.notes.map((n) => '   ' + n)];
  const lineH = u * 2.15;
  const bottomH = u * 4 + Math.max(resLines.length, noteLines.length) * lineH + u * 2;

  const headerH = u * 17;
  const H = Math.round(M + headerH + mapH + u * 3 + bottomH + u * 4 + M * 0.6);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // ---- header
  let y = M;
  ctx.fillStyle = '#2f6b55';
  ctx.font = `700 ${u * 1.2}px ${FONT}`;
  ctx.fillText('NORTHPOINTE COMMUNITY CHURCH  ·  ROOM SETUP', M, y + u * 1.2);
  ctx.fillStyle = '#1d1d1b';
  ctx.font = `800 ${u * 3.4}px ${FONT}`;
  ctx.fillText(s.event.eventName || s.diagramName, M, y + u * 5.2);
  y += u * 7.2;
  const fields: [string, string][] = [
    ['Ministry / Department', s.event.ministry || '—'],
    ['Campus', room?.campusName ?? '—'],
    ['Room', room ? [...room.path.slice(1), room.name].join(' · ') : '—'],
    [s.event.weekday != null ? 'Weekly event' : 'Event date', eventWhen(s.event) || '—'],
    ['Event starts', formatTime(s.event.startTime)],
    ['Set up by', setupWhen(s.event)],
  ];
  const cols = 3;
  const fw = innerW / cols;
  fields.forEach(([label, value], i) => {
    const fx = M + (i % cols) * fw;
    const fy = y + Math.floor(i / cols) * u * 4.6;
    ctx.fillStyle = '#7a776d';
    ctx.font = `600 ${u * 1.05}px ${FONT}`;
    ctx.fillText(label.toUpperCase(), fx, fy + u * 1.1);
    ctx.fillStyle = i === 5 ? '#b23a26' : '#1d1d1b';
    ctx.font = `${i === 5 ? 800 : 600} ${u * 1.7}px ${FONT}`;
    let v = value;
    while (ctx.measureText(v).width > fw - u * 2 && v.length > 4) v = v.slice(0, -2);
    if (v !== value) v = v.trimEnd() + '…';
    ctx.fillText(v, fx, fy + u * 3.2);
  });
  y = M + headerH;

  // ---- map
  const mx = M + (innerW - mapW) / 2;
  drawScene(ctx, s, mx, y, mapW, mapH);
  ctx.strokeStyle = '#d8d5cc';
  ctx.lineWidth = Math.max(2, u * 0.12);
  ctx.strokeRect(mx, y, mapW, mapH);
  y += mapH + u * 3;

  // ---- bottom: resources + notes
  const drawList = (title: string, lines: string[], x: number, extra = '') => {
    ctx.fillStyle = '#1d1d1b';
    ctx.font = `800 ${u * 1.9}px ${FONT}`;
    ctx.fillText(title, x, y + u * 2);
    if (extra) {
      const at = x + ctx.measureText(title + '  ').width;
      ctx.fillStyle = '#2f6b55';
      ctx.fillText(extra, at, y + u * 2);
    }
    ctx.font = `500 ${u * 1.45}px ${FONT}`;
    lines.forEach((ln, i) => {
      ctx.fillStyle = ln.startsWith('   ') ? '#7a776d' : '#2b2a26';
      ctx.fillText(ln, x, y + u * 4.6 + i * lineH);
    });
  };
  drawList('Resources Needed', resLines, M, summary.seats ? `·  Seats: ${summary.seats}` : '');
  drawList('Additional Notes', noteLines, M + colW + M);
  y += bottomH;

  // ---- footer
  ctx.strokeStyle = '#e6e3db';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(M, y + u); ctx.lineTo(W - M, y + u); ctx.stroke();
  ctx.fillStyle = '#9a978d';
  ctx.font = `500 ${u * 1.05}px ${FONT}`;
  ctx.fillText(`${room ? `${[...room.path.slice(1), room.name].join(' · ')}  ·  ` : ''}Generated ${new Date().toLocaleString()}`, M, y + u * 3);
  return canvas;
}

/** Small JPEG of the setup for dashboard cards. */
export async function renderThumb(s: SceneInput): Promise<Blob | null> {
  const c = s.map.crop;
  if (!c.w || !c.h) return null;
  const W = 520;
  const H = Math.round(Math.min(W * 1.2, Math.max(W * 0.45, (W * c.h) / c.w)));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  // fit crop into W×H
  const k = Math.min(W / c.w, H / c.h);
  const dw = c.w * k, dh = c.h * k;
  drawScene(ctx, s, (W - dw) / 2, (H - dh) / 2, dw, dh);
  return new Promise((r) => canvas.toBlob((b) => r(b), 'image/jpeg', 0.82));
}
