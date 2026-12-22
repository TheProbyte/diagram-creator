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

export interface SceneInput {
  items: DiagramItem[];
  lookup: ResourceLookup;
  ppf: number;
  map: MapConfig;
  image: HTMLImageElement | null;
}

/** Draw the cropped map and items so that the crop fills (w × h) at (x, y). */
export function drawScene(ctx: CanvasRenderingContext2D, s: SceneInput, x: number, y: number, w: number, h: number, zoom = 1) {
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
  for (const it of s.items) drawItem(ctx, it, s.lookup, s.ppf, { scale: k * zoom });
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
/** Which day to set up, when it isn't the day of the event. */
function setupDay(e: EventInfo) {
  const n = e.setupDaysBefore ?? 0;
  if (!n) return '';
  if (e.weekday != null) return `on ${WEEKDAYS[(((e.weekday - n) % 7) + 7) % 7]}`;
  if (!e.eventDate) return n === 1 ? 'the day before' : `${n} days before`;
  const d = dayOf(e.eventDate);
  d.setDate(d.getDate() - n);
  return `on ${formatDate(isoDay(d), true)}`;
}
/** Follows "Set up by": just the time when it's the same day, otherwise the day too. */
export const setupWhen = (e: EventInfo) => `${formatTime(e.setupBy)} ${setupDay(e)}`.trim();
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

const INK = '#1d1d1b', SOFT = '#6b685f', GREEN = '#2f6b55', PANEL = '#f4f2ec', LINE = '#dedbd2';
const PAGE = 1000; // the sheet is laid out this wide, then drawn as big as it can be
const MAX_PIXELS = 16_000_000; // phones can't make bigger pictures

export function renderSheet(s: SheetInput): HTMLCanvasElement {
  const c = s.map.crop, e = s.event, aspect = c.h / c.w;
  const room = ROOMS_BY_ID.get(s.locationId);
  const summary = resourceSummary(s.items, s.lookup);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const M = 40, inner = PAGE - M * 2, GAP = 28;
  const font = (weight: number, size: number) => { ctx.font = `${weight} ${size}px ${FONT}`; };
  /** Make the words a little smaller, or use two lines, so they are never cut off. */
  const fit = (text: string, weight: number, size: number, min: number, maxW: number) => {
    for (let z = size; ; z -= 1) {
      font(weight, z);
      if (ctx.measureText(text).width <= maxW) return { lines: [text], size: z };
      if (z <= min) break;
    }
    font(weight, min);
    return { lines: wrap(ctx, text, maxW), size: min };
  };

  // ---- measure
  const title = fit(e.eventName || s.diagramName, 800, 58, 44, inner);
  const titleLine = title.size * 1.12;
  const facts = [
    { label: 'Room', value: room?.name ?? '—', sub: room?.path.join(' · ') ?? '', w: 0.3 },
    e.weekday != null
      ? { label: 'When', value: eventWhen(e), sub: 'Weekly event', w: 0.27 }
      : { label: 'When', value: e.eventDate ? dayOf(e.eventDate).toLocaleDateString(undefined, { weekday: 'long' }) : '—', sub: e.eventDate ? dayOf(e.eventDate).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : '', w: 0.27 },
    { label: 'Event starts', value: formatTime(e.startTime), sub: '', w: 0.2 },
    { label: 'Set up by', value: formatTime(e.setupBy), sub: setupDay(e), w: 0.23 },
  ].map((f) => {
    const w = (inner - 12 * 3) * f.w, room = w - 32;
    return { ...f, w, value: fit(f.value, 800, 30, 21, room), sub: f.sub ? fit(f.sub, 500, 18, 14, room) : null };
  });
  // every box's big words sit on the same line, whatever their size
  const factsH = 60 + 34 + Math.max(...facts.map((f) => (f.value.lines.length - 1) * f.value.size * 1.15 + (f.sub ? 6 + f.sub.lines.length * f.sub.size * 1.3 : 0)));
  const headerH = 34 + title.lines.length * titleLine + (e.ministry ? 36 : 0) + 20 + factsH;

  // A tall map gets the lists beside it; otherwise they go underneath.
  const beside = aspect > 1.15;
  const mapW = beside ? inner * 0.62 : inner, mapH = mapW * aspect;
  const LIST = 25, LIST_LINE = 37;
  font(700, LIST);
  const rows = summary.lines.map((l) => /^(\d+) (.*)$/.exec(l)?.slice(1) ?? ['', l]);
  const numW = Math.max(0, ...rows.map(([n]) => ctx.measureText(n).width)) + 14;
  const listW = beside ? inner - mapW - GAP : (inner - GAP) * 0.6;
  const noteW = beside ? listW : inner - listW - GAP;
  const twoCols = !beside && rows.length > 5;
  const rowW = twoCols ? (listW - GAP) / 2 : listW;
  font(500, LIST);
  const furniture = rows.map(([n, name]) => ({ n, lines: wrap(ctx, name, rowW - (n ? numW : 0)) }));
  font(500, 18);
  const asides = summary.notes.flatMap((n) => wrap(ctx, n, listW));
  if (!rows.length) furniture.push({ n: '', lines: [summary.notes.length ? 'No extra furniture' : 'No furniture. Clear the room.'] });
  const half = twoCols ? Math.ceil(furniture.length / 2) : furniture.length;
  const columns = [furniture.slice(0, half), furniture.slice(half)];
  const tall = (col: typeof furniture) => col.reduce((h, r) => h + 8 + (r.lines.length - 1) * 30 + LIST_LINE - 8, 0);
  const listH = Math.max(...columns.map(tall));
  const furnitureH = 48 + listH + (asides.length ? 8 + asides.length * 25 : 0);
  font(500, 23);
  const noteLines = e.notes.trim() ? e.notes.trim().split('\n').filter((l) => l.trim()).map((l) => wrap(ctx, l.trim().replace(/^[-•*]\s*/, ''), noteW - 22)) : [];
  const notesH = 48 + (noteLines.length ? noteLines.reduce((h, l) => h + l.length * 31 + 7, 0) : 31);
  const listsH = beside ? furnitureH + GAP + notesH : Math.max(furnitureH, notesH);
  const bodyH = beside ? Math.max(mapH, listsH) : mapH + GAP + listsH;
  const H = M + headerH + 24 + bodyH + 24 + 30 + M * 0.6;

  // ---- as sharp as the map allows, without getting too big
  const k = Math.min(4.2, Math.max(2.4, c.w / mapW), Math.sqrt(MAX_PIXELS / (PAGE * H)));
  canvas.width = Math.round(PAGE * k);
  canvas.height = Math.round(H * k);
  ctx.scale(k, k);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAGE, H);
  ctx.textBaseline = 'alphabetic';
  const text = (t: string, x: number, y: number, weight: number, size: number, color: string) => { font(weight, size); ctx.fillStyle = color; ctx.fillText(t, x, y); };
  const box = (x: number, y: number, w: number, h: number, r: number) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); };

  // ---- heading
  let y = M;
  text('Room Setup', M, y + 17, 700, 20, GREEN);
  ctx.textAlign = 'right';
  text('Northpointe Community Church', PAGE - M, y + 17, 500, 18, SOFT);
  ctx.textAlign = 'left';
  y += 34;
  for (const l of title.lines) { text(l, M - 2, y + title.size * 0.92, 800, title.size, INK); y += titleLine; }
  if (e.ministry) { const m = fit(e.ministry, 500, 25, 16, inner); text(m.lines[0], M, y + 25, 500, m.size, SOFT); y += 36; }
  y += 20;
  let x = M;
  facts.forEach((f, i) => {
    const main = i === 3;
    ctx.fillStyle = main ? GREEN : PANEL;
    box(x, y, f.w, factsH, 14); ctx.fill();
    text(f.label, x + 16, y + 30, 600, 17, main ? '#d5e8df' : SOFT);
    let ty = y + 38 + 34;
    f.value.lines.forEach((l, j) => { if (j) ty += f.value.size * 1.15; text(l, x + 16, ty - 4, 800, f.value.size, main ? '#ffffff' : INK); });
    ty += 6;
    if (f.sub) for (const l of f.sub.lines) { ty += f.sub.size * 1.3; text(l, x + 16, ty - 4, 500, f.sub.size, main ? '#ffffff' : SOFT); }
    x += f.w + 12;
  });
  y += factsH + 24;

  // ---- the room
  ctx.save();
  box(M, y, mapW, mapH, 10); ctx.clip();
  drawScene(ctx, s, M, y, mapW, mapH, k);
  ctx.restore();
  ctx.strokeStyle = LINE; ctx.lineWidth = 1.5;
  box(M, y, mapW, mapH, 10); ctx.stroke();

  // ---- furniture and notes
  const heading = (t: string, hx: number, hy: number, w: number, right = '') => {
    text(t, hx, hy + 24, 800, 27, INK);
    if (right) { ctx.textAlign = 'right'; text(right, hx + w, hy + 24, 800, 27, GREEN); ctx.textAlign = 'left'; }
    ctx.strokeStyle = LINE; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(hx, hy + 38); ctx.lineTo(hx + w, hy + 38); ctx.stroke();
  };
  const lx = beside ? M + mapW + GAP : M, ly = beside ? y : y + mapH + GAP;
  heading('Furniture', lx, ly, listW, summary.seats ? `${summary.seats.toLocaleString()} seat${summary.seats === 1 ? '' : 's'}` : '');
  columns.forEach((col, i) => {
    const cx = lx + i * (rowW + GAP);
    let cy = ly + 48;
    for (const r of col) {
      if (r.n) { ctx.textAlign = 'right'; text(r.n, cx + numW - 14, cy + 27, 800, LIST, INK); ctx.textAlign = 'left'; }
      r.lines.forEach((l, j) => text(l, cx + (r.n ? numW : 0), cy + 27 + j * 30, 500, LIST, INK));
      cy += LIST_LINE + (r.lines.length - 1) * 30;
    }
  });
  asides.forEach((l, i) => text(l, lx, ly + 48 + listH + 8 + 18 + i * 25, 500, 18, SOFT));

  const nx = beside ? lx : M + listW + GAP;
  let ny = beside ? ly + furnitureH + GAP : ly;
  heading('Notes', nx, ny, noteW);
  ny += 48;
  if (!noteLines.length) text('None', nx, ny + 26, 500, 23, SOFT);
  for (const l of noteLines) {
    ctx.fillStyle = GREEN;
    ctx.beginPath(); ctx.arc(nx + 6, ny + 18, 4, 0, Math.PI * 2); ctx.fill();
    for (const t of l) { text(t, nx + 22, ny + 26, 500, 23, INK); ny += 31; }
    ny += 7;
  }

  // ---- footer
  text(`Made ${new Date().toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })}`, M, H - M * 0.6 - 4, 500, 15, SOFT);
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
