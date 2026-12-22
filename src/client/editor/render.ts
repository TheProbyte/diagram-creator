// One drawing routine shared by the editor canvas, PNG export, thumbnails and
// sidebar previews — so what you see is exactly what gets exported.
import type { DiagramItem, ResourceDef, ShapeItem, TextItem } from '../../shared/types';
import { lineDrawing, lineEndpoints, type ResourceLookup } from '../../shared/geometry';

export const FONT = "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const DEG = Math.PI / 180;

let measureCtx: CanvasRenderingContext2D | null = null;
function mctx() {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!;
  return measureCtx;
}

/** Size of a text item's box in map px (includes padding when a background is shown). */
const textCache = new Map<string, { w: number; h: number }>();
export function measureText(t: TextItem): { w: number; h: number } {
  const key = `${t.text}|${t.fontSize}|${t.showBackground}`;
  const hit = textCache.get(key);
  if (hit) return hit;
  const ctx = mctx();
  ctx.font = `600 100px ${FONT}`;
  const lines = (t.text || ' ').split('\n');
  const w = Math.max(...lines.map((l) => ctx.measureText(l || ' ').width)) / 100 * t.fontSize;
  const pad = t.showBackground ? t.fontSize * 0.45 : t.fontSize * 0.1;
  const res = { w: w + pad * 2, h: lines.length * t.fontSize * 1.25 + pad * 2 - t.fontSize * 0.25 };
  if (textCache.size > 500) textCache.clear();
  textCache.set(key, res);
  return res;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function trianglePath(ctx: CanvasRenderingContext2D, w: number, h: number, r: number) {
  const pts = [[0, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 3));
  ctx.beginPath();
  if (rr <= 0) {
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.closePath();
    return;
  }
  const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const start = mid(pts[2], pts[0]);
  ctx.moveTo(start[0], start[1]);
  for (let i = 0; i < 3; i++) {
    const p = pts[i], n = pts[(i + 1) % 3];
    ctx.arcTo(p[0], p[1], n[0], n[1], rr);
  }
  ctx.closePath();
}

function shapePath(ctx: CanvasRenderingContext2D, shape: string, w: number, h: number, r: number) {
  if (shape === 'circle' || shape === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else if (shape === 'triangle') trianglePath(ctx, w, h, r);
  else if (shape === 'half') {
    // half-round table: curve on the left, flat side on the right with a small notch
    const rx = Math.min(w, h / 2), notch = Math.min(w, h) * 0.2;
    ctx.beginPath();
    ctx.moveTo(w / 2, h / 2);
    ctx.lineTo(-w / 2 + rx, h / 2);
    ctx.ellipse(-w / 2 + rx, 0, rx, h / 2, 0, Math.PI / 2, Math.PI * 1.5);
    ctx.lineTo(w / 2, -h / 2);
    ctx.lineTo(w / 2, -notch);
    ctx.arc(w / 2, 0, notch, -Math.PI / 2, Math.PI / 2, true);
    ctx.closePath();
  }
  else roundRectPath(ctx, -w / 2, -h / 2, w, h, r);
}

function isDark(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return true;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b < 150;
}

function shade(hex: string, amt: number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c * (1 + amt))));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/** Draw one simple resource centered at the current origin (already rotated). Sizes in px. */
function drawSimpleResource(ctx: CanvasRenderingContext2D, def: ResourceDef, ppf: number, opts: DrawOpts) {
  const w = def.width * ppf, h = def.height * ppf;
  ctx.globalAlpha = def.opacity;
  ctx.fillStyle = def.color;
  shapePath(ctx, def.shape, w, h, def.cornerRadius * ppf);
  ctx.fill();
  if (def.marker === 'chair') {
    // darker backrest strip so you can see which way the chair faces
    ctx.save();
    ctx.clip();
    ctx.fillStyle = shade(def.color, -0.35);
    ctx.fillRect(-w / 2, -h / 2, w, h * 0.28);
    ctx.restore();
  } else if (def.marker === 'hole') {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, -h * 0.24, w * 0.11, 0, Math.PI * 2);
    ctx.fill();
  } else if (def.marker === 'net') {
    ctx.fillStyle = '#dbdbdb';
    ctx.fillRect(-w * 0.01, -h / 2, w * 0.02, h);
  }
  ctx.globalAlpha = 1;
  if (opts.conflict) {
    ctx.fillStyle = 'rgba(220, 38, 38, 0.45)';
    shapePath(ctx, def.shape, w, h, def.cornerRadius * ppf);
    ctx.fill();
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 2 / opts.scale;
    ctx.stroke();
  }
  if (!def.showName || opts.noNames || def.id.endsWith(':south-lobby-table')) return; // the map already says South Lobby there
  const color = isDark(def.color) ? '#ffffff' : '#1d1d1b';
  const tri = def.shape === 'triangle', half = def.shape === 'half';
  // keep names readable: never upside down
  const deg = (((opts.rotation ?? 0) % 360) + 360) % 360;
  const flip = deg > 90.5 && deg <= 270.5 ? -1 : 1;
  ctx.save();
  if (flip < 0) ctx.rotate(Math.PI);
  drawFittedLabel(ctx, def.name, tri ? w * 0.5 : half ? w * 0.82 : w, tri ? h * 0.45 : h, flip * (half ? -w * 0.07 : 0), flip * (tri ? h * 0.18 : 0), color);
  ctx.restore();
}

/** Bold label auto-sized to fit inside w×h with padding. Scales naturally with zoom. */
function drawFittedLabel(ctx: CanvasRenderingContext2D, text: string, w: number, h: number, dx: number, dy: number, color: string) {
  const pad = Math.min(w, h) * 0.12;
  const availW = w - pad * 2, availH = h - pad * 2;
  if (availW <= 0 || availH <= 0) return;
  const m = mctx();
  m.font = `700 100px ${FONT}`;
  // try one line, then two lines
  const words = text.split(/\s+/);
  let best = { size: 0, lines: [text] };
  const oneW = m.measureText(text).width / 100;
  best = { size: Math.min(availH / 1.15, availW / oneW), lines: [text] };
  if (words.length > 1) {
    let bestSplit: string[] = [text];
    let bestWidth = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
      const wd = Math.max(m.measureText(a).width, m.measureText(b).width) / 100;
      if (wd < bestWidth) { bestWidth = wd; bestSplit = [a, b]; }
    }
    const size2 = Math.min(availH / 2.3, availW / bestWidth);
    if (size2 > best.size * 1.15) best = { size: size2, lines: bestSplit };
  }
  const size = Math.min(best.size, Math.min(w, h) * 0.45);
  if (size <= 0) return;
  ctx.fillStyle = color;
  ctx.font = `700 ${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lh = size * 1.15;
  best.lines.forEach((ln, i) => ctx.fillText(ln, dx, dy + (i - (best.lines.length - 1) / 2) * lh));
}

export interface DrawOpts {
  conflict?: boolean;
  /** current screen px per map px, used for hairline widths */
  scale: number;
  /** how far the item is turned (degrees), so its name can be kept upright */
  rotation?: number;
  noNames?: boolean;
}

export function drawResourceDef(ctx: CanvasRenderingContext2D, def: ResourceDef, lookup: ResourceLookup, ppf: number, opts: DrawOpts) {
  if (def.parts?.length) {
    // chairs first, then tables on top, so tucked-in chair edges sit under the table
    const parts = [...def.parts].reverse();
    for (const p of parts) {
      const r = lookup(p.resourceId);
      if (!r) continue;
      ctx.save();
      ctx.translate(p.dx * ppf, p.dy * ppf);
      ctx.rotate(p.rotation * DEG);
      drawSimpleResource(ctx, p.color ? { ...r, color: p.color } : r, ppf, { ...opts, rotation: (opts.rotation ?? 0) + p.rotation });
      ctx.restore();
    }
    return;
  }
  drawSimpleResource(ctx, def, ppf, opts);
}

export function drawText(ctx: CanvasRenderingContext2D, t: TextItem) {
  const size = measureText(t);
  ctx.globalAlpha = t.opacity;
  if (t.showBackground) {
    ctx.fillStyle = t.background;
    roundRectPath(ctx, -size.w / 2, -size.h / 2, size.w, size.h, t.fontSize * 0.25);
    ctx.fill();
  }
  ctx.fillStyle = t.color;
  ctx.font = `600 ${t.fontSize}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = (t.text || ' ').split('\n');
  const lh = t.fontSize * 1.25;
  lines.forEach((ln, i) => ctx.fillText(ln, 0, (i - (lines.length - 1) / 2) * lh));
  ctx.globalAlpha = 1;
}

function tipPath(ctx: CanvasRenderingContext2D, t: { x: number; y: number }[]) {
  ctx.beginPath();
  t.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.fill();
}

/** Line, then points, with the overlap cut out of the line first. */
function drawSolid(ctx: CanvasRenderingContext2D, s: ShapeItem, path: { x: number; y: number }[], tips: { x: number; y: number }[][]) {
  ctx.save();
  // everything except the points: a huge box with the triangles left out
  const far = (s.width + Math.abs(s.bendX ?? 0) + Math.abs(s.bendY ?? 0) + s.height * 10) * 2;
  const clip = new Path2D();
  clip.rect(-far, -far, far * 2, far * 2);
  for (const t of tips) { t.forEach((p, i) => (i ? clip.lineTo(p.x, p.y) : clip.moveTo(p.x, p.y))); clip.closePath(); }
  ctx.clip(clip, 'evenodd');
  ctx.beginPath();
  path.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.stroke();
  ctx.restore();
  for (const t of tips) tipPath(ctx, t);
}

export function drawShape(ctx: CanvasRenderingContext2D, s: ShapeItem) {
  ctx.globalAlpha = s.opacity;
  if (s.shape === 'line') {
    const { path, tips } = lineDrawing(s);
    ctx.strokeStyle = ctx.fillStyle = s.fill;
    ctx.lineWidth = Math.max(0.5, s.height);
    ctx.lineCap = tips.length ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    path.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (s.opacity < 1 && tips.length) {
      // see-through: the points and the line must not show through each other
      drawSolid(ctx, s, path, tips);
    } else {
      ctx.stroke();
      for (const t of tips) tipPath(ctx, t);
    }
  } else {
    ctx.fillStyle = s.fill;
    shapePath(ctx, s.shape, s.width, s.height, s.cornerRadius);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Draw a placed item in map-pixel space. */
export function drawItem(ctx: CanvasRenderingContext2D, item: DiagramItem, lookup: ResourceLookup, ppf: number, opts: DrawOpts) {
  ctx.save();
  ctx.translate(item.x, item.y);
  ctx.rotate(item.rotation * DEG);
  if (item.type === 'resource') {
    const def = lookup(item.resourceId);
    if (def) drawResourceDef(ctx, def, lookup, ppf, { ...opts, rotation: item.rotation });
    else {
      ctx.fillStyle = '#999';
      ctx.fillRect(-ppf / 2, -ppf / 2, ppf, ppf);
    }
  } else if (item.type === 'text') drawText(ctx, item);
  else drawShape(ctx, item);
  ctx.restore();
}

export { lineEndpoints };

/** Small preview image for the sidebar resource grid. */
const previewCache = new Map<string, string>();
export function resourcePreview(def: ResourceDef, lookup: ResourceLookup, size = 56): string {
  const parts = def.parts?.map((p) => ({ p, r: lookup(p.resourceId) })).map(({ p, r }) => r && `${r.width}x${r.height}${p.color ?? r.color}${r.shape}`).join(',');
  const key = `${def.id}|${def.width}|${def.height}|${def.color}|${def.shape}|${def.opacity}|${def.cornerRadius}|${def.marker}|${parts}|${size}`;
  const hit = previewCache.get(key);
  if (hit) return hit;
  const dpr = 2;
  const c = document.createElement('canvas');
  c.width = c.height = size * dpr;
  const ctx = c.getContext('2d')!;
  const w = def.width, h = def.height;
  const ppf = (size * 0.86) / Math.max(w, h, 0.1);
  ctx.scale(dpr, dpr);
  ctx.translate(size / 2, size / 2);
  drawResourceDef(ctx, def, lookup, ppf, { scale: 1, noNames: true });
  const url = c.toDataURL();
  previewCache.set(key, url);
  return url;
}
