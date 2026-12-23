/// <reference types="@cloudflare/workers-types" />
// Cloudflare Worker: JSON API under /api/*. Everything else is served from
// the built frontend (Workers Static Assets, single-page-app fallback).

import { ROOMS_BY_ID } from '../shared/locations';
import { FURNITURE_VERSION, defaultResourcesFor } from '../shared/defaultResources';
import { countSeats } from '../shared/geometry';
import { isOnOldMap, mapRef, sameMap } from '../shared/mapVersion';
import { emptyEvent, type DiagramDoc, type EventInfo, type MapConfig, type Person, type Report, type ResourceDef, type User } from '../shared/types';
import mapManifest from '../shared/generated/maps.json';
import mapSettings from '../shared/mapSettings.json';
import { ASSETS } from './generated/assets';

export interface Env {
  DB: D1Database;
  FILES?: R2Bucket;
  /** "email" = sign in by typing a work email (not verified). Anything else = nobody can sign in. */
  AUTH_MODE?: string;
  ALLOWED_EMAIL_DOMAIN?: string;
  /** Comma-separated emails that are always managers. */
  MANAGER_EMAILS?: string;
}

type Manifest = Record<string, { w: number; h: number; rev: string; display: string; thumb: string }>;
const MAPS = mapManifest as Manifest;
/** Starting scale and crop for each official map, measured from its own reference sidebar. */
const MAP_SETTINGS = mapSettings as unknown as Record<string, { pxPerFoot: number; crop: [number, number, number, number] } | undefined>;

const SESSION_COOKIE = 'np_session';
const REMEMBER_DAYS = 180;
/** Without "Keep me signed in" the cookie ends with the browser; this is the server's own limit. */
const SESSION_DAYS = 7;
/** The one profile everyone shared before accounts existed. */
const SHARED_USER = 'owner';
const DEFAULT_PX_PER_FOOT = 10;

class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

const now = () => Date.now();
const newId = () => crypto.randomUUID();

function randomToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]!);
}

async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, 'Invalid request body.');
  }
}

// ---------------------------------------------------------------------------
// Auth

function getCookie(req: Request, name: string): string | null {
  const raw = req.headers.get('cookie') ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** maxAge in seconds; null = until the browser is closed. */
function sessionCookie(token: string, req: Request, maxAge: number | null): string {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${maxAge === null ? '' : `; Max-Age=${maxAge}`}${secure}`;
}

async function currentUser(req: Request, env: Env): Promise<User | null> {
  const token = getCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.tour_at AS tourAt FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?`,
  )
    .bind(token, now())
    .first<User>();
  return row ?? null;
}

async function requireUser(req: Request, env: Env): Promise<User> {
  const u = await currentUser(req, env);
  if (!u) throw new HttpError(401, 'Please sign in.');
  return u;
}

function requireManager(u: User) {
  // the old shared profile isn't a person, so it no longer manages anything
  if (u.role !== 'manager' || u.id === SHARED_USER) throw new HttpError(403, 'Only managers can do that.');
}

/** Turn what was typed into a full work email. "jsmith" is enough; other domains are refused. */
function workEmail(typed: unknown, env: Env): string {
  const domain = (env.ALLOWED_EMAIL_DOMAIN || 'northpointe.org').toLowerCase();
  let email = String(typed ?? '').trim().toLowerCase();
  if (!email) throw new HttpError(400, 'Please enter your email.');
  if (!email.includes('@')) email += `@${domain}`;
  const [name, at] = [email.slice(0, email.lastIndexOf('@')), email.slice(email.lastIndexOf('@') + 1)];
  if (at !== domain) throw new HttpError(400, `Please use your @${domain} email.`);
  if (name.length > 64 || !/^[a-z0-9]+([._'+-][a-z0-9]+)*$/.test(name)) throw new HttpError(400, "That email doesn't look right. Please check it.");
  return email;
}

const isManagerEmail = (email: string, env: Env) =>
  (env.MANAGER_EMAILS ?? '').toLowerCase().split(',').map((e) => e.trim()).includes(email);

/** Is this browser still signed in to the shared profile everyone used before accounts existed? */
async function onSharedProfile(req: Request, env: Env): Promise<boolean> {
  const token = getCookie(req, SESSION_COOKIE);
  return !!token && !!(await env.DB.prepare(`SELECT 1 FROM sessions WHERE id = ? AND user_id = ? AND expires_at > ?`).bind(token, SHARED_USER, now()).first());
}

/**
 * Email sign-in WITHOUT proof that the person owns the address (chosen for now, see README).
 * An unknown email gets `needName` back first, which also catches typos before an account is made.
 */
async function login(req: Request, env: Env): Promise<Response> {
  if (env.AUTH_MODE !== 'email') throw new HttpError(403, 'Sign-in is not available right now.');
  const b = await body<{ email?: string; name?: string; remember?: boolean }>(req);
  const email = workEmail(b.email, env);
  const find = () => env.DB.prepare(`SELECT id, email, name, role, tour_at AS tourAt FROM users WHERE email = ?`).bind(email).first<User>();

  let user = await find();
  if (!user) {
    const name = String(b.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return json({ needName: true, email });
    await env.DB.prepare(`INSERT INTO users (id, email, name, role, created_at) VALUES (?, ?, ?, 'user', ?) ON CONFLICT(email) DO NOTHING`)
      .bind(newId(), email, name, now()).run();
    user = (await find())!;
  }

  const old = getCookie(req, SESSION_COOKIE);
  const work: D1PreparedStatement[] = [];
  const takesOver = await onSharedProfile(req, env);
  if (takesOver) {
    // Once only: the shared profile's diagrams and manager rights move to this account.
    work.push(
      env.DB.prepare(`UPDATE diagrams SET owner_id = ? WHERE owner_id = ?`).bind(user.id, SHARED_USER),
      env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(SHARED_USER),
    );
  }
  if (user.role !== 'manager' && (takesOver || isManagerEmail(email, env))) {
    work.push(env.DB.prepare(`UPDATE users SET role = 'manager' WHERE id = ?`).bind(user.id));
    user.role = 'manager';
  }
  if (old) work.push(env.DB.prepare(`DELETE FROM sessions WHERE id = ?`).bind(old));

  const token = randomToken();
  const days = b.remember ? REMEMBER_DAYS : SESSION_DAYS;
  work.push(env.DB.prepare(`INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`).bind(token, user.id, now(), now() + days * 86400_000));
  await env.DB.batch(work);
  return json({ user }, 200, { 'set-cookie': sessionCookie(token, req, b.remember ? days * 86400 : null) });
}

async function logout(req: Request, env: Env): Promise<Response> {
  const token = getCookie(req, SESSION_COOKIE);
  if (token) await env.DB.prepare(`DELETE FROM sessions WHERE id = ?`).bind(token).run();
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', req, 0) });
}

// ---------------------------------------------------------------------------
// Rooms

interface StoredConfig {
  imageKey: string | null; // R2 key of a manager-uploaded image
  imageRev?: string; // fingerprint of that image
  thumbKey: string | null;
  imgW: number;
  imgH: number;
  pxPerFoot: number;
  calibrated: boolean;
  crop: MapConfig['crop'];
  zones: MapConfig['zones'];
}

function staticMap(locationId: string) {
  const room = ROOMS_BY_ID.get(locationId);
  return room?.map ? MAPS[room.map] : undefined;
}

function defaultConfig(locationId: string): StoredConfig {
  const m = staticMap(locationId);
  const w = m?.w ?? 0, h = m?.h ?? 0;
  const preset = m && MAP_SETTINGS[ROOMS_BY_ID.get(locationId)!.map!];
  const [cx, cy, cw, ch] = preset?.crop ?? [0, 0, w, h];
  return {
    imageKey: null, thumbKey: null, imgW: w, imgH: h,
    pxPerFoot: preset?.pxPerFoot ?? DEFAULT_PX_PER_FOOT, calibrated: !!preset,
    crop: { x: cx, y: cy, w: cw, h: ch }, zones: [],
  };
}

/** Combine what a manager saved with the official map. If the official map was
 *  added or replaced since then, its own scale and crop win over the old numbers. */
function resolveConfig(locationId: string, stored: Partial<StoredConfig>): StoredConfig {
  const d = defaultConfig(locationId);
  const c = { ...d, ...stored };
  if (c.imageKey || !d.imgW || (c.imgW === d.imgW && c.imgH === d.imgH)) return c;
  const k = c.imgW > 0 ? d.imgW / c.imgW : 1;
  return { ...d, zones: c.zones.map((z) => ({ ...z, x: z.x * k, y: z.y * k, w: z.w * k, h: z.h * k })) };
}

function toMapConfig(locationId: string, c: StoredConfig): MapConfig {
  if (c.imageKey) {
    return { ...pickMap(c), rev: c.imageRev ?? c.imageKey, imageUrl: `/api/files/${c.imageKey}`, thumbUrl: c.thumbKey ? `/api/files/${c.thumbKey}` : `/api/files/${c.imageKey}`, source: 'upload' };
  }
  const m = staticMap(locationId);
  if (!m) return { ...pickMap(c), rev: '', imageUrl: null, thumbUrl: null, source: 'none' };
  return { ...pickMap(c), rev: m.rev, imageUrl: m.display, thumbUrl: m.thumb, source: 'static' };
}

function pickMap(c: StoredConfig) {
  return { imgW: c.imgW, imgH: c.imgH, pxPerFoot: c.pxPerFoot, calibrated: c.calibrated, crop: c.crop, zones: c.zones };
}

async function loadConfig(env: Env, locationId: string): Promise<{ config: StoredConfig; version: number; seeded: number }> {
  const row = await env.DB.prepare(`SELECT config_json, version, seeded FROM room_configs WHERE location_id = ?`)
    .bind(locationId)
    .first<{ config_json: string; version: number; seeded: number }>();
  if (!row) return { config: defaultConfig(locationId), version: 0, seeded: 0 };
  return { config: resolveConfig(locationId, JSON.parse(row.config_json)), version: row.version, seeded: row.seeded };
}

async function saveConfig(env: Env, locationId: string, config: StoredConfig, userId: string | null, seeded = true): Promise<number> {
  const row = await env.DB.prepare(
    `INSERT INTO room_configs (location_id, config_json, version, seeded, updated_at, updated_by) VALUES (?, ?, 1, ?, ?, ?)
     ON CONFLICT(location_id) DO UPDATE SET config_json = excluded.config_json, version = room_configs.version + 1,
       seeded = MAX(room_configs.seeded, excluded.seeded), updated_at = excluded.updated_at, updated_by = excluded.updated_by
     RETURNING version`,
  )
    .bind(locationId, JSON.stringify(config), seeded ? 1 : 0, now(), userId)
    .first<{ version: number }>();
  return row!.version;
}

async function loadResources(env: Env, locationId: string): Promise<ResourceDef[]> {
  const rows = await env.DB.prepare(`SELECT data_json FROM resources WHERE location_id = ? ORDER BY sort, id`).bind(locationId).all<{ data_json: string }>();
  return rows.results.map((r) => JSON.parse(r.data_json) as ResourceDef);
}

/** Fill a room with its furniture the first time it is opened, and again when
 *  FURNITURE_VERSION goes up. Furniture keeps its id, so saved diagrams simply
 *  pick up the new look; anything dropped still draws from the diagram's own copy. */
async function ensureSeeded(env: Env, locationId: string) {
  const { config, version, seeded } = await loadConfig(env, locationId);
  if (seeded >= FURNITURE_VERSION) return;
  const stmts: D1PreparedStatement[] = [];
  if (version > 1) {
    // Someone edited this room: keep a copy they can restore.
    const data = JSON.stringify({ config, resources: await loadResources(env, locationId) });
    stmts.push(
      env.DB.prepare(`INSERT OR IGNORE INTO room_snapshots (id, location_id, name, data_json, created_at, created_by) VALUES (?, ?, ?, ?, ?, NULL)`)
        .bind(`${locationId}:before-furniture-v${FURNITURE_VERSION}`, locationId, 'Before furniture update', data, now()),
    );
  }
  stmts.push(env.DB.prepare(`DELETE FROM resources WHERE location_id = ?`).bind(locationId));
  for (const d of defaultResourcesFor(locationId))
    stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO resources (id, location_id, data_json, sort, updated_at) VALUES (?, ?, ?, ?, ?)`).bind(d.id, locationId, JSON.stringify(d), d.sort, now()));
  stmts.push(
    env.DB.prepare(
      `INSERT INTO room_configs (location_id, config_json, version, seeded, updated_at) VALUES (?, '{}', 1, ?, ?)
       ON CONFLICT(location_id) DO UPDATE SET seeded = excluded.seeded, version = room_configs.version + 1`, // '{}' = keep following the official map's settings
    ).bind(locationId, FURNITURE_VERSION, now()),
  );
  await env.DB.batch(stmts);
}

function requireRoom(id: string) {
  const room = ROOMS_BY_ID.get(id);
  if (!room) throw new HttpError(404, 'Room not found.');
  return room;
}

async function getRoom(env: Env, locationId: string) {
  requireRoom(locationId);
  await ensureSeeded(env, locationId);
  const { config, version } = await loadConfig(env, locationId);
  const resources = await loadResources(env, locationId);
  return { locationId, configVersion: version, map: toMapConfig(locationId, config), resources };
}

function validateResource(locationId: string, r: ResourceDef, existingIds: Set<string>): ResourceDef {
  const num = (v: unknown, min: number, max: number, name: string) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${name} must be between ${min} and ${max}.`);
    return n;
  };
  const name = String(r.name ?? '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, 'Resource name is required.');
  if (!['rect', 'circle', 'triangle', 'half'].includes(r.shape)) throw new HttpError(400, 'Invalid shape.');
  const parts = Array.isArray(r.parts) && r.parts.length ? r.parts : undefined;
  if (parts) {
    for (const p of parts) {
      if (!existingIds.has(p.resourceId)) throw new HttpError(400, 'A grouped resource refers to furniture that does not exist in this room.');
      num(p.dx, -500, 500, 'Offset'); num(p.dy, -500, 500, 'Offset'); num(p.rotation, -3600, 3600, 'Rotation');
    }
  }
  return {
    id: r.id,
    locationId,
    name,
    shape: r.shape,
    width: num(r.width, 0.1, 500, 'Width'),
    height: num(r.height, 0.1, 500, 'Height'),
    color: /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : '#888888',
    opacity: num(r.opacity, 0.05, 1, 'Opacity'),
    cornerRadius: num(r.cornerRadius ?? 0, 0, 250, 'Corner radius'),
    quantity: r.quantity == null ? null : Math.round(num(r.quantity, 0, 100000, 'Quantity')),
    showName: !!r.showName,
    affectedByBoundaries: !!r.affectedByBoundaries,
    respectsRestrictedAreas: r.respectsRestrictedAreas !== false,
    marker: r.marker && ['chair', 'hole', 'net'].includes(r.marker) ? r.marker : undefined,
    parts,
    sort: Math.round(Number(r.sort) || 0),
  };
}

async function bumpConfigVersion(env: Env, locationId: string, userId: string) {
  await env.DB.prepare(`UPDATE room_configs SET version = version + 1, updated_at = ?, updated_by = ? WHERE location_id = ?`).bind(now(), userId, locationId).run();
}

// ---------------------------------------------------------------------------
// Diagrams

interface DiagramRow {
  id: string; owner_id: string; name: string; location_id: string; event_json: string; doc_json: string;
  event_date: string | null; weekday: number | null; version: number; created_at: number; updated_at: number; thumb_version: number;
  share_token: string | null; share_copies: number;
}

const summary = (r: DiagramRow) => ({
  id: r.id, name: r.name, locationId: r.location_id, eventDate: r.event_date, weekday: r.weekday ?? null, createdAt: r.created_at,
  updatedAt: r.updated_at, version: r.version, thumbVersion: r.thumb_version, shared: !!r.share_token,
});

/** The map a room has right now. */
const currentMap = async (env: Env, locationId: string) => toMapConfig(locationId, (await loadConfig(env, locationId)).config);
/** Every saved diagram knows its map, even one saved by a page that was open since before we kept track. */
async function withMap(env: Env, locationId: string, doc: DiagramDoc): Promise<DiagramDoc> {
  return doc.map ? doc : { ...doc, map: mapRef(await currentMap(env, locationId)) };
}

const full = (r: DiagramRow) => ({ ...summary(r), ownerId: r.owner_id, event: JSON.parse(r.event_json) as EventInfo, doc: JSON.parse(r.doc_json) as DiagramDoc });

async function ownDiagram(env: Env, user: User, id: string): Promise<DiagramRow> {
  const row = await env.DB.prepare(
    `SELECT id, owner_id, name, location_id, event_json, doc_json, event_date, json_extract(event_json, '$.weekday') AS weekday, version, created_at, updated_at, thumb_version, share_token, share_copies FROM diagrams WHERE id = ? AND deleted_at IS NULL`,
  ).bind(id).first<DiagramRow>();
  if (!row || row.owner_id !== user.id) throw new HttpError(404, 'Diagram not found.');
  return row;
}

const MAX_DOC_BYTES = 1_500_000;

function cleanName(n: unknown, fallback: string) {
  const s = String(n ?? '').trim().slice(0, 120);
  return s || fallback;
}

// ---------------------------------------------------------------------------
// Router

type Handler = (req: Request, env: Env, params: Record<string, string>, ctx: ExecutionContext) => Promise<Response>;
const routes: [string, RegExp, Handler][] = [];
function route(method: string, pattern: string, h: Handler) {
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$');
  routes.push([method, re, h]);
}

route('POST', '/api/auth/login', (req, env) => login(req, env));
route('POST', '/api/auth/logout', (req, env) => logout(req, env));
route('GET', '/api/me', async (req, env) => {
  // A tab left open on the old shared profile can keep saving. On the next page load it is asked to sign in.
  const user = await currentUser(req, env);
  const shared = user?.id === SHARED_USER;
  if (user) await env.DB.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ? AND coalesce(last_seen_at, 0) < ?`).bind(now(), user.id, now() - 3600_000).run();
  return json({ user: shared ? null : user, hasSharedWork: shared });
});

/** Finished or skipped the tutorial: it isn't offered again by itself. */
route('PUT', '/api/me/tour', async (req, env) => {
  const user = await requireUser(req, env);
  await env.DB.prepare(`UPDATE users SET tour_at = ? WHERE id = ?`).bind(now(), user.id).run();
  return json({ ok: true });
});

route('GET', '/api/locations', async (req, env) => {
  await requireUser(req, env);
  const rows = await env.DB.prepare(`SELECT location_id, config_json, version FROM room_configs`).all<{ location_id: string; config_json: string; version: number }>();
  const stored = new Map(rows.results.map((r) => [r.location_id, r]));
  const out: Record<string, { available: boolean; thumbUrl: string | null }> = {};
  for (const [id] of ROOMS_BY_ID) {
    const s = stored.get(id);
    const cfg: StoredConfig = s ? resolveConfig(id, JSON.parse(s.config_json)) : defaultConfig(id);
    const m = toMapConfig(id, cfg);
    out[id] = { available: m.source !== 'none', thumbUrl: m.thumbUrl };
  }
  return json({ locations: out });
});

route('GET', '/api/rooms/:id', async (req, env, p) => {
  await requireUser(req, env);
  return json(await getRoom(env, p.id));
});

route('PUT', '/api/rooms/:id/map', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  requireRoom(p.id);
  const b = await body<{ pxPerFoot: number; calibrated: boolean; crop: MapConfig['crop']; zones: MapConfig['zones'] }>(req);
  const { config } = await loadConfig(env, p.id);
  const ppf = Number(b.pxPerFoot);
  if (!(ppf > 0.05 && ppf < 2000)) throw new HttpError(400, 'Scale is out of range.');
  const c = b.crop;
  const crop = {
    x: Math.max(0, Number(c.x) || 0),
    y: Math.max(0, Number(c.y) || 0),
    w: Math.max(10, Number(c.w) || 0),
    h: Math.max(10, Number(c.h) || 0),
  };
  const zones = (Array.isArray(b.zones) ? b.zones : []).slice(0, 200).map((z) => ({
    id: String(z.id || newId()), x: Number(z.x) || 0, y: Number(z.y) || 0,
    w: Math.max(0.1, Number(z.w) || 1), h: Math.max(0.1, Number(z.h) || 1), rotation: Number(z.rotation) || 0,
  }));
  const version = await saveConfig(env, p.id, { ...config, pxPerFoot: ppf, calibrated: !!b.calibrated, crop, zones }, user.id);
  return json({ ok: true, configVersion: version });
});

route('POST', '/api/rooms/:id/map-image', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  requireRoom(p.id);
  if (!env.FILES) throw new HttpError(501, 'Image storage (R2) is not set up for this website yet.');
  const form = await req.formData();
  const display = form.get('display');
  const thumb = form.get('thumb');
  const imgW = Number(form.get('imgW')), imgH = Number(form.get('imgH'));
  if (!(display instanceof File) || !(thumb instanceof File)) throw new HttpError(400, 'Missing image.');
  if (!(imgW > 0 && imgH > 0)) throw new HttpError(400, 'Missing image size.');
  if (display.size > 30_000_000) throw new HttpError(413, 'That image is too large (30 MB max).');
  const stamp = now();
  const imageKey = `maps/${p.id}/${stamp}.webp`;
  const thumbKey = `maps/${p.id}/${stamp}.thumb.webp`;
  const print = new Uint8Array(await crypto.subtle.digest('SHA-256', await display.arrayBuffer()));
  const imageRev = [...print.slice(0, 5)].map((b) => b.toString(16).padStart(2, '0')).join('');
  // the old picture stays, for diagrams that were made on it
  await env.FILES.put(imageKey, display.stream(), { httpMetadata: { contentType: display.type || 'image/webp' } });
  await env.FILES.put(thumbKey, thumb.stream(), { httpMetadata: { contentType: thumb.type || 'image/webp' } });
  const { config } = await loadConfig(env, p.id);
  // Keep the same real-world scale if the new image is the same drawing at a different resolution.
  const ratio = config.imgW > 0 ? imgW / config.imgW : 1;
  const next: StoredConfig = {
    ...config,
    imageKey, thumbKey, imageRev, imgW, imgH,
    pxPerFoot: config.pxPerFoot * ratio,
    calibrated: false,
    crop: { x: 0, y: 0, w: imgW, h: imgH },
  };
  const version = await saveConfig(env, p.id, next, user.id);
  return json({ ok: true, configVersion: version });
});

route('DELETE', '/api/rooms/:id/map-image', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  requireRoom(p.id);
  const { config } = await loadConfig(env, p.id);
  const d = defaultConfig(p.id);
  const version = await saveConfig(env, p.id, { ...d, zones: config.zones }, user.id);
  return json({ ok: true, configVersion: version });
});

route('POST', '/api/rooms/:id/resources', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  requireRoom(p.id);
  await ensureSeeded(env, p.id);
  const b = await body<ResourceDef>(req);
  const existing = await loadResources(env, p.id);
  const id = `${p.id}:custom-${newId().slice(0, 8)}`;
  const def = validateResource(p.id, { ...b, id, sort: existing.length ? Math.max(...existing.map((e) => e.sort)) + 1 : 0 }, new Set(existing.map((e) => e.id)));
  await env.DB.prepare(`INSERT INTO resources (id, location_id, data_json, sort, updated_at) VALUES (?, ?, ?, ?, ?)`).bind(id, p.id, JSON.stringify(def), def.sort, now()).run();
  await bumpConfigVersion(env, p.id, user.id);
  return json({ resource: def });
});

route('PUT', '/api/rooms/:id/resources/:rid', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  requireRoom(p.id);
  const rid = decodeURIComponent(p.rid);
  const existing = await loadResources(env, p.id);
  const cur = existing.find((r) => r.id === rid);
  if (!cur) throw new HttpError(404, 'Resource not found in this room.');
  const b = await body<ResourceDef>(req);
  const def = validateResource(p.id, { ...cur, ...b, id: rid, sort: cur.sort }, new Set(existing.filter((e) => e.id !== rid).map((e) => e.id)));
  await env.DB.prepare(`UPDATE resources SET data_json = ?, updated_at = ? WHERE id = ? AND location_id = ?`).bind(JSON.stringify(def), now(), rid, p.id).run();
  await bumpConfigVersion(env, p.id, user.id);
  return json({ resource: def });
});

route('DELETE', '/api/rooms/:id/resources/:rid', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  requireRoom(p.id);
  const rid = decodeURIComponent(p.rid);
  const existing = await loadResources(env, p.id);
  const usedBy = existing.filter((r) => r.parts?.some((x) => x.resourceId === rid));
  if (usedBy.length) throw new HttpError(409, `This item is part of: ${usedBy.map((u) => u.name).join(', ')}. Delete those first.`);
  await env.DB.prepare(`DELETE FROM resources WHERE id = ? AND location_id = ?`).bind(rid, p.id).run();
  await bumpConfigVersion(env, p.id, user.id);
  return json({ ok: true });
});

route('GET', '/api/rooms/:id/snapshots', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  const rows = await env.DB.prepare(`SELECT id, name, created_at FROM room_snapshots WHERE location_id = ? ORDER BY created_at DESC LIMIT 100`).bind(p.id).all();
  return json({ snapshots: rows.results.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at })) });
});

route('POST', '/api/rooms/:id/snapshots', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  requireRoom(p.id);
  const b = await body<{ name?: string }>(req);
  await ensureSeeded(env, p.id);
  const { config } = await loadConfig(env, p.id);
  const resources = await loadResources(env, p.id);
  const id = newId();
  const name = cleanName(b.name, `Snapshot ${new Date().toISOString().slice(0, 10)}`);
  await env.DB.prepare(`INSERT INTO room_snapshots (id, location_id, name, data_json, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(id, p.id, name, JSON.stringify({ config, resources }), now(), user.id).run();
  return json({ snapshot: { id, name, createdAt: now() } });
});

route('POST', '/api/rooms/:id/snapshots/:sid/restore', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  requireRoom(p.id);
  const row = await env.DB.prepare(`SELECT data_json FROM room_snapshots WHERE id = ? AND location_id = ?`).bind(p.sid, p.id).first<{ data_json: string }>();
  if (!row) throw new HttpError(404, 'Snapshot not found.');
  const snap = JSON.parse(row.data_json) as { config: StoredConfig; resources: ResourceDef[] };
  const stmts = [env.DB.prepare(`DELETE FROM resources WHERE location_id = ?`).bind(p.id)];
  for (const r of snap.resources)
    stmts.push(env.DB.prepare(`INSERT INTO resources (id, location_id, data_json, sort, updated_at) VALUES (?, ?, ?, ?, ?)`).bind(r.id, p.id, JSON.stringify(r), r.sort, now()));
  await env.DB.batch(stmts);
  await saveConfig(env, p.id, snap.config, user.id);
  return json({ ok: true });
});

route('DELETE', '/api/rooms/:id/snapshots/:sid', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  await env.DB.prepare(`DELETE FROM room_snapshots WHERE id = ? AND location_id = ?`).bind(p.sid, p.id).run();
  return json({ ok: true });
});

// (an empty diagram has no picture of its own: it shows the room as it is now)
route('GET', '/api/diagrams', async (req, env) => {
  const user = await requireUser(req, env);
  const rows = await env.DB.prepare(
    `SELECT id, owner_id, name, location_id, '' AS event_json, '' AS doc_json, event_date, json_extract(event_json, '$.weekday') AS weekday, version, created_at, updated_at, CASE WHEN json_array_length(doc_json, '$.items') = 0 THEN 0 ELSE thumb_version END AS thumb_version, share_token,
            json_array_length(doc_json, '$.items') AS things, json_extract(doc_json, '$.map.rev') AS rev, json_extract(doc_json, '$.map.w') AS w, json_extract(doc_json, '$.map.ppf') AS ppf
     FROM diagrams WHERE owner_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC`,
  ).bind(user.id).all<DiagramRow & { things: number; rev: string | null; w: number; ppf: number }>();
  const { results: configs } = await env.DB.prepare(`SELECT location_id, config_json FROM room_configs`).all<{ location_id: string; config_json: string }>();
  const maps = new Map(configs.map((c) => [c.location_id, toMapConfig(c.location_id, resolveConfig(c.location_id, JSON.parse(c.config_json)))]));
  const old = (r: (typeof rows.results)[number]) => {
    const m = maps.get(r.location_id);
    return r.things > 0 && !!r.rev && !!m && !sameMap({ rev: r.rev, w: r.w, ppf: r.ppf }, m);
  };
  return json({ diagrams: rows.results.map((r) => ({ ...summary(r), oldMap: old(r) })) });
});

// ---- people (managers only)
route('GET', '/api/people', async (req, env) => {
  const user = await requireUser(req, env);
  requireManager(user);
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.last_seen_at AS lastSeenAt,
            (SELECT count(*) FROM diagrams d WHERE d.owner_id = u.id AND d.deleted_at IS NULL) AS diagrams
     FROM users u WHERE u.id <> ? ORDER BY u.name COLLATE NOCASE, u.email`,
  ).bind(SHARED_USER).all<Omit<Person, 'fixed'>>();
  return json({ people: results.map((p) => ({ ...p, fixed: isManagerEmail(p.email, env) })) });
});

route('PUT', '/api/people/:id/role', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  const { manager } = await body<{ manager?: boolean }>(req);
  if (typeof manager !== 'boolean') throw new HttpError(400, 'Invalid request.');
  // so there is always at least one manager left
  if (p.id === user.id) throw new HttpError(400, "You can't change your own manager access. Another manager can.");
  const who = await env.DB.prepare(`SELECT email FROM users WHERE id = ? AND id <> ?`).bind(p.id, SHARED_USER).first<{ email: string }>();
  if (!who) throw new HttpError(404, 'That person was not found.');
  if (!manager && isManagerEmail(who.email, env)) throw new HttpError(400, 'This person is always a manager (site settings).');
  await env.DB.prepare(`UPDATE users SET role = ? WHERE id = ?`).bind(manager ? 'manager' : 'user', p.id).run();
  return json({ ok: true });
});

route('DELETE', '/api/people/:id', async (req, env, p) => {
  const user = await requireUser(req, env);
  requireManager(user);
  if (p.id === user.id) throw new HttpError(400, "You can't delete yourself. Another manager can.");
  const who = await env.DB.prepare(`SELECT email FROM users WHERE id = ? AND id <> ?`).bind(p.id, SHARED_USER).first<{ email: string }>();
  if (!who) throw new HttpError(404, 'That person was not found.');
  if (isManagerEmail(who.email, env)) throw new HttpError(400, 'This person is always a manager (site settings).');
  // their sign-ins, diagrams and reports go with them (ON DELETE CASCADE); setups they saved for everyone stay
  await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(p.id).run();
  return json({ ok: true });
});

// ---- reports: anyone can send one, only managers can read them
route('POST', '/api/reports', async (req, env) => {
  const user = await requireUser(req, env);
  const b = await body<{ kind?: string; locationId?: string | null; message?: string }>(req);
  const message = String(b.message ?? '').trim().slice(0, 2000);
  if (!['bug', 'idea', 'measurement'].includes(b.kind ?? '')) throw new HttpError(400, 'Please choose what kind of report this is.');
  if (!message) throw new HttpError(400, 'Please write a few words about it.');
  if (b.locationId) requireRoom(b.locationId);
  else if (b.kind === 'measurement') throw new HttpError(400, 'Please choose which room it is about.');
  const recent = await env.DB.prepare(`SELECT count(*) AS n FROM reports WHERE user_id = ? AND created_at > ?`).bind(user.id, now() - 86400_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 50) throw new HttpError(429, "That's a lot of reports for one day. Please try again tomorrow.");
  await env.DB.prepare(`INSERT INTO reports (id, user_id, kind, location_id, message, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(newId(), user.id, b.kind, b.locationId || null, message, now()).run();
  return json({ ok: true });
});

route('GET', '/api/reports', async (req, env) => {
  requireManager(await requireUser(req, env));
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.kind, r.location_id AS locationId, r.message, r.created_at AS createdAt, r.done_at AS doneAt, u.name AS "from", u.email
     FROM reports r JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC LIMIT 500`,
  ).all<Report>();
  return json({ reports: results });
});

route('GET', '/api/reports/open', async (req, env) => {
  requireManager(await requireUser(req, env));
  return json(await env.DB.prepare(`SELECT count(*) AS open FROM reports WHERE done_at IS NULL`).first());
});

route('PUT', '/api/reports/:id/done', async (req, env, p) => {
  requireManager(await requireUser(req, env));
  const { done } = await body<{ done?: boolean }>(req);
  await env.DB.prepare(`UPDATE reports SET done_at = ? WHERE id = ?`).bind(done ? now() : null, p.id).run();
  return json({ ok: true });
});

route('DELETE', '/api/reports/:id', async (req, env, p) => {
  requireManager(await requireUser(req, env));
  await env.DB.prepare(`DELETE FROM reports WHERE id = ?`).bind(p.id).run();
  return json({ ok: true });
});

route('POST', '/api/diagrams', async (req, env) => {
  const user = await requireUser(req, env);
  const b = await body<{ name?: string; locationId: string; event: EventInfo; doc?: DiagramDoc }>(req);
  const room = requireRoom(b.locationId);
  const id = newId();
  const t = now();
  const doc = await withMap(env, b.locationId, b.doc ?? { items: [], resourceSnapshots: {} });
  const name = cleanName(b.name, `${room.name} setup`);
  await env.DB.prepare(
    `INSERT INTO diagrams (id, owner_id, name, location_id, event_json, doc_json, event_date, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).bind(id, user.id, name, b.locationId, JSON.stringify(b.event), JSON.stringify(doc), b.event?.eventDate || null, t, t).run();
  return json({ diagram: full(await ownDiagram(env, user, id)) });
});

route('GET', '/api/diagrams/:id', async (req, env, p) => {
  const user = await requireUser(req, env);
  return json({ diagram: full(await ownDiagram(env, user, p.id)) });
});

route('PUT', '/api/diagrams/:id', async (req, env, p) => {
  const user = await requireUser(req, env);
  const text = await req.text();
  if (text.length > MAX_DOC_BYTES) throw new HttpError(413, 'This diagram is too large to save.');
  let b: { name: string; event: EventInfo; doc: DiagramDoc; version: number; force?: boolean };
  try { b = JSON.parse(text); } catch { throw new HttpError(400, 'Invalid request body.'); }
  const cur = await ownDiagram(env, user, p.id);
  if (!b.force && Number(b.version) !== cur.version)
    throw new HttpError(409, 'This diagram was changed somewhere else (another tab or device).', { currentVersion: cur.version });
  if (!Array.isArray(b.doc?.items)) throw new HttpError(400, 'Invalid diagram.');
  const res = await env.DB.prepare(
    `UPDATE diagrams SET name = ?, event_json = ?, doc_json = ?, event_date = ?, version = version + 1, updated_at = ? WHERE id = ? AND owner_id = ? AND version = ? AND deleted_at IS NULL RETURNING version, updated_at`,
  ).bind(cleanName(b.name, cur.name), JSON.stringify(b.event), JSON.stringify(await withMap(env, cur.location_id, b.doc)), b.event?.eventDate || null, now(), p.id, user.id, cur.version).first<{ version: number; updated_at: number }>();
  if (!res) throw new HttpError(409, 'This diagram was changed somewhere else (another tab or device).');
  return json({ version: res.version, updatedAt: res.updated_at });
});

route('PATCH', '/api/diagrams/:id', async (req, env, p) => {
  const user = await requireUser(req, env);
  const b = await body<{ name?: string }>(req);
  const cur = await ownDiagram(env, user, p.id);
  const res = await env.DB.prepare(`UPDATE diagrams SET name = ?1, event_json = json_set(event_json, '$.eventName', ?1), version = version + 1, updated_at = ?2 WHERE id = ?3 RETURNING version`)
    .bind(cleanName(b.name, cur.name), now(), p.id).first<{ version: number }>();
  return json({ version: res!.version });
});

route('POST', '/api/diagrams/:id/duplicate', async (req, env, p) => {
  const user = await requireUser(req, env);
  const cur = await ownDiagram(env, user, p.id);
  const id = newId();
  const t = now();
  // "Brunch (copy)", then "Brunch (copy 2)", never "Brunch (copy) (copy)"
  const base = cur.name.replace(/( \(copy( \d+)?\))+$/, '').slice(0, 105);
  const { results } = await env.DB.prepare(`SELECT name FROM diagrams WHERE owner_id = ? AND deleted_at IS NULL`).bind(user.id).all<{ name: string }>();
  const taken = new Set(results.map((r) => r.name));
  let name = `${base} (copy)`;
  for (let n = 2; taken.has(name); n++) name = `${base} (copy ${n})`;
  await env.DB.prepare(
    `INSERT INTO diagrams (id, owner_id, name, location_id, event_json, doc_json, event_date, version, created_at, updated_at, thumb, thumb_version)
     SELECT ?, owner_id, ?, location_id, event_json, doc_json, event_date, 1, ?, ?, thumb, CASE WHEN thumb IS NULL THEN 0 ELSE 1 END FROM diagrams WHERE id = ?`,
  ).bind(id, name, t, t, p.id).run();
  return json({ diagram: summary(await ownDiagram(env, user, id)) });
});

route('DELETE', '/api/diagrams/:id', async (req, env, p) => {
  const user = await requireUser(req, env);
  await ownDiagram(env, user, p.id);
  await env.DB.prepare(`UPDATE diagrams SET deleted_at = ? WHERE id = ? AND owner_id = ?`).bind(now(), p.id, user.id).run();
  return json({ ok: true });
});

// ---- share links: anyone with the link can look, without signing in. The diagram itself only ever changes for its owner.
const shareInfo = (r: { share_token: string | null; share_copies: number }) => ({ token: r.share_token, copies: !!r.share_copies });

route('GET', '/api/diagrams/:id/share', async (req, env, p) => json(shareInfo(await ownDiagram(env, await requireUser(req, env), p.id))));

route('PUT', '/api/diagrams/:id/share', async (req, env, p) => {
  const user = await requireUser(req, env);
  const { copies } = await body<{ copies?: boolean }>(req);
  if (typeof copies !== 'boolean') throw new HttpError(400, 'Invalid request.');
  await ownDiagram(env, user, p.id);
  const row = await env.DB.prepare(`UPDATE diagrams SET share_token = coalesce(share_token, ?), share_copies = ? WHERE id = ? AND owner_id = ? RETURNING share_token, share_copies`)
    .bind(randomToken(), copies ? 1 : 0, p.id, user.id).first<{ share_token: string; share_copies: number }>();
  return json(shareInfo(row!));
});

route('DELETE', '/api/diagrams/:id/share', async (req, env, p) => {
  const user = await requireUser(req, env);
  await ownDiagram(env, user, p.id);
  await env.DB.prepare(`UPDATE diagrams SET share_token = NULL WHERE id = ? AND owner_id = ?`).bind(p.id, user.id).run();
  return json({ ok: true });
});

async function sharedDiagram(env: Env, token: string): Promise<DiagramRow & { owner_name: string }> {
  const row = await env.DB.prepare(
    `SELECT d.id, d.owner_id, d.name, d.location_id, d.event_json, d.doc_json, d.event_date, d.version, d.created_at, d.updated_at, d.thumb_version, d.share_token, d.share_copies, u.name AS owner_name
     FROM diagrams d JOIN users u ON u.id = d.owner_id WHERE d.share_token = ? AND d.deleted_at IS NULL`,
  ).bind(token).first<DiagramRow & { owner_name: string }>();
  if (!row) throw new HttpError(404, 'This link no longer works. The diagram may have been deleted, or sharing was turned off.');
  return row;
}

route('GET', '/api/shared/:token', async (req, env, p) => {
  const d = await sharedDiagram(env, p.token);
  const user = await currentUser(req, env);
  const room = await getRoom(env, d.location_id);
  const mine = user && await env.DB.prepare(`SELECT id FROM diagrams WHERE owner_id = ? AND copied_from = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`).bind(user.id, d.id).first<{ id: string }>();
  return json({
    name: d.name, event: { ...emptyEvent(), ...JSON.parse(d.event_json) }, doc: JSON.parse(d.doc_json), version: d.version, updatedAt: d.updated_at,
    from: d.owner_name, copies: !!d.share_copies, oldMap: isOnOldMap(JSON.parse(d.doc_json), room.map),
    // whoever made it can go straight to the real one; anyone else to the copy they already have
    ownId: user?.id === d.owner_id ? d.id : null, myCopy: mine?.id ?? null,
    // no manager-only areas, and a picture address that works without signing in
    room: { ...room, map: { ...room.map, zones: [], thumbUrl: null, imageUrl: room.map.imageUrl && `/api/shared/${p.token}/map?v=${room.configVersion}-${room.map.imageUrl.split('/').pop()}` } },
  });
});

route('GET', '/api/shared/:token/map', async (_req, env, p) => {
  const d = await sharedDiagram(env, p.token);
  const url = toMapConfig(d.location_id, (await loadConfig(env, d.location_id)).config).imageUrl;
  const key = url?.replace(/\?.*/, '').replace(/^\/api\/files\//, '').replace(/^\/maps\//, 'static-maps/');
  const obj = key && env.FILES ? await env.FILES.get(key) : null;
  if (!obj) return new Response('Not found', { status: 404 });
  return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType ?? 'image/webp', 'cache-control': 'private, max-age=86400' } });
});

route('POST', '/api/shared/:token/copy', async (req, env, p) => {
  const user = await requireUser(req, env);
  const d = await sharedDiagram(env, p.token);
  if (!d.share_copies && d.owner_id !== user.id) throw new HttpError(403, 'This diagram was shared to look at only.');
  const id = newId(), t = now();
  await env.DB.prepare(
    `INSERT INTO diagrams (id, owner_id, name, location_id, event_json, doc_json, event_date, version, created_at, updated_at, thumb, thumb_version, copied_from)
     SELECT ?, ?, name, location_id, event_json, doc_json, event_date, 1, ?, ?, thumb, CASE WHEN thumb IS NULL THEN 0 ELSE 1 END, id FROM diagrams WHERE id = ?`,
  ).bind(id, user.id, t, t, d.id).run();
  return json({ id });
});

// ---- ready-made setups: managers save them, everyone can start from one
interface SetupRow { id: string; name: string; location_id: string; updated_at: number; seats: number; has_thumb: number }
const setupSummary = (r: SetupRow) => ({ id: r.id, name: r.name, locationId: r.location_id, seats: r.seats, thumb: r.has_thumb ? r.updated_at : 0 });

route('GET', '/api/setups', async (req, env) => {
  await requireUser(req, env);
  const { results } = await env.DB.prepare(`SELECT id, name, location_id, updated_at, seats, thumb IS NOT NULL AS has_thumb FROM setups ORDER BY name COLLATE NOCASE`).all<SetupRow>();
  return json({ setups: results.map(setupSummary) });
});

route('GET', '/api/setups/:id', async (req, env, p) => {
  await requireUser(req, env);
  const r = await env.DB.prepare(`SELECT name, location_id, event_json, doc_json FROM setups WHERE id = ?`).bind(p.id).first<{ name: string; location_id: string; event_json: string; doc_json: string }>();
  if (!r) throw new HttpError(404, 'That ready-made setup was removed.');
  return json({ name: r.name, locationId: r.location_id, event: JSON.parse(r.event_json), doc: JSON.parse(r.doc_json) });
});

route('POST', '/api/setups', async (req, env) => {
  const user = await requireUser(req, env);
  requireManager(user);
  const b = await body<{ diagramId?: string; name?: string; replace?: boolean }>(req);
  const d = await ownDiagram(env, user, String(b.diagramId ?? ''));
  const name = cleanName(b.name, d.name);
  const doc = JSON.parse(d.doc_json) as DiagramDoc;
  if (!doc.items.length) throw new HttpError(400, 'Add some furniture first.');
  const old = await env.DB.prepare(`SELECT id FROM setups WHERE location_id = ? AND name = ? COLLATE NOCASE`).bind(d.location_id, name).first<{ id: string }>();
  if (old && !b.replace) throw new HttpError(409, `This room already has a setup called “${name}”.`, { exists: true });
  delete doc.tapes; // measuring lines belong to one diagram
  const defs = new Map((await loadResources(env, d.location_id)).map((r) => [r.id, r]));
  const seats = countSeats(doc.items, (id) => defs.get(id) ?? doc.resourceSnapshots[id]);
  // the date and times are different every time; the ministry and the notes for the crew are not
  const was = JSON.parse(d.event_json) as Partial<EventInfo>;
  const event = { ...emptyEvent(), ministry: was.ministry ?? '', notes: was.notes ?? '' };
  const t = now();
  const row = await env.DB.prepare(
    `INSERT INTO setups (id, name, location_id, event_json, doc_json, seats, thumb, created_by, created_at, updated_at)
     SELECT ?, ?, location_id, ?, ?, ?, thumb, ?, ?, ? FROM diagrams WHERE id = ?
     ON CONFLICT(location_id, name COLLATE NOCASE) DO UPDATE SET name = excluded.name, event_json = excluded.event_json, doc_json = excluded.doc_json, seats = excluded.seats, thumb = excluded.thumb, updated_at = excluded.updated_at
     RETURNING id, name, location_id, updated_at, seats, thumb IS NOT NULL AS has_thumb`,
  ).bind(newId(), name, JSON.stringify(event), JSON.stringify(doc), seats, user.id, t, t, d.id).first<SetupRow>();
  return json({ setup: setupSummary(row!) });
});

route('PATCH', '/api/setups/:id', async (req, env, p) => {
  requireManager(await requireUser(req, env));
  const name = cleanName((await body<{ name?: string }>(req)).name, '');
  if (!name) throw new HttpError(400, 'Please enter a name.');
  const cur = await env.DB.prepare(`SELECT location_id FROM setups WHERE id = ?`).bind(p.id).first<{ location_id: string }>();
  if (!cur) throw new HttpError(404, 'That ready-made setup was removed.');
  if (await env.DB.prepare(`SELECT 1 FROM setups WHERE location_id = ? AND name = ? COLLATE NOCASE AND id <> ?`).bind(cur.location_id, name, p.id).first())
    throw new HttpError(409, `This room already has a setup called “${name}”.`);
  await env.DB.prepare(`UPDATE setups SET name = ? WHERE id = ?`).bind(name, p.id).run();
  return json({ ok: true });
});

route('DELETE', '/api/setups/:id', async (req, env, p) => {
  requireManager(await requireUser(req, env));
  await env.DB.prepare(`DELETE FROM setups WHERE id = ?`).bind(p.id).run();
  return json({ ok: true });
});

const jpeg = (b: ArrayBuffer | number[]) => new Response(new Uint8Array(b as ArrayBuffer), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable' } });

/** A manager moved this setup to the room's new map. */
route('PUT', '/api/setups/:id/doc', async (req, env, p) => {
  requireManager(await requireUser(req, env));
  const text = await req.text();
  if (text.length > MAX_DOC_BYTES) throw new HttpError(413, 'This setup is too large to save.');
  const { doc } = JSON.parse(text) as { doc?: DiagramDoc };
  if (!Array.isArray(doc?.items) || !doc.items.length || !doc.map) throw new HttpError(400, 'Invalid setup.');
  delete doc.tapes;
  if (!(await env.DB.prepare(`UPDATE setups SET doc_json = ?, updated_at = ? WHERE id = ? RETURNING id`).bind(JSON.stringify(doc), now(), p.id).first())) throw new HttpError(404, 'That ready-made setup was removed.');
  return json({ ok: true });
});
route('PUT', '/api/setups/:id/thumb', async (req, env, p) => {
  requireManager(await requireUser(req, env));
  const buf = await req.arrayBuffer();
  if (buf.byteLength > 400_000) throw new HttpError(413, 'Thumbnail too large.');
  await env.DB.prepare(`UPDATE setups SET thumb = ?, updated_at = ? WHERE id = ?`).bind(buf, now(), p.id).run();
  return json({ ok: true });
});

route('GET', '/api/setups/:id/thumb', async (req, env, p) => {
  await requireUser(req, env);
  const row = await env.DB.prepare(`SELECT thumb FROM setups WHERE id = ?`).bind(p.id).first<{ thumb: ArrayBuffer | number[] | null }>();
  return row?.thumb ? jpeg(row.thumb) : new Response('Not found', { status: 404 });
});

// ---- Recently Deleted: kept for TRASH_DAYS, then removed for good
const TRASH_DAYS = 30;
const TRASH_MS = TRASH_DAYS * 86_400_000;

route('GET', '/api/trash', async (req, env) => {
  const user = await requireUser(req, env);
  await env.DB.prepare(`DELETE FROM diagrams WHERE deleted_at IS NOT NULL AND deleted_at < ?`).bind(now() - TRASH_MS).run();
  const rows = await env.DB.prepare(
    `SELECT id, owner_id, name, location_id, '' AS event_json, '' AS doc_json, event_date, json_extract(event_json, '$.weekday') AS weekday, version, created_at, updated_at, CASE WHEN json_array_length(doc_json, '$.items') = 0 THEN 0 ELSE thumb_version END AS thumb_version, share_token, deleted_at
     FROM diagrams WHERE owner_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC`,
  ).bind(user.id).all<DiagramRow & { deleted_at: number }>();
  return json({ diagrams: rows.results.map((r) => ({ ...summary(r), deletedAt: r.deleted_at, expiresAt: r.deleted_at + TRASH_MS })) });
});

route('POST', '/api/trash/:id/restore', async (req, env, p) => {
  const user = await requireUser(req, env);
  const res = await env.DB.prepare(`UPDATE diagrams SET deleted_at = NULL WHERE id = ? AND owner_id = ? AND deleted_at IS NOT NULL RETURNING id`).bind(p.id, user.id).first();
  if (!res) throw new HttpError(404, 'That diagram is no longer in Recently Deleted.');
  return json({ ok: true });
});

route('DELETE', '/api/trash/:id', async (req, env, p) => {
  const user = await requireUser(req, env);
  // only ever removes something that is already in Recently Deleted
  await env.DB.prepare(`DELETE FROM diagrams WHERE id = ? AND owner_id = ? AND deleted_at IS NOT NULL`).bind(p.id, user.id).run();
  return json({ ok: true });
});

route('PUT', '/api/diagrams/:id/thumb', async (req, env, p) => {
  const user = await requireUser(req, env);
  await ownDiagram(env, user, p.id);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > 400_000) throw new HttpError(413, 'Thumbnail too large.');
  const res = await env.DB.prepare(`UPDATE diagrams SET thumb = ?, thumb_version = thumb_version + 1 WHERE id = ? RETURNING thumb_version`).bind(buf, p.id).first<{ thumb_version: number }>();
  return json({ thumbVersion: res!.thumb_version });
});

route('GET', '/api/diagrams/:id/thumb', async (req, env, p) => {
  const user = await requireUser(req, env);
  const row = await env.DB.prepare(`SELECT thumb, owner_id FROM diagrams WHERE id = ?`).bind(p.id).first<{ thumb: ArrayBuffer | number[] | null; owner_id: string }>();
  if (!row || row.owner_id !== user.id || !row.thumb) return new Response('Not found', { status: 404 });
  return jpeg(row.thumb);
});

route('GET', '/api/files/:a/:b/:c', async (req, env, p) => {
  await requireUser(req, env);
  if (!env.FILES) return new Response('Not found', { status: 404 });
  const obj = await env.FILES.get(`${p.a}/${p.b}/${p.c}`);
  if (!obj) return new Response('Not found', { status: 404 });
  return new Response(obj.body, {
    headers: { 'content-type': obj.httpMetadata?.contentType ?? 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable', etag: obj.httpEtag },
  });
});

// ---------------------------------------------------------------------------
// Static files: the app itself is embedded in the Worker; floor plans come from R2.

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
};

function serveApp(url: URL): Response {
  let a = ASSETS[url.pathname];
  // single-page app: unknown paths without a file extension get index.html
  if (!a && !/\.[a-z0-9]+$/i.test(url.pathname)) a = ASSETS['/index.html'];
  if (!a) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  return new Response(a.body, {
    headers: {
      'content-type': a.type,
      'cache-control': a.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...SECURITY_HEADERS,
      ...(url.pathname.startsWith('/s/') ? { 'x-robots-tag': 'noindex' } : {}), // share links stay out of search engines
    },
  });
}

async function serveMap(req: Request, env: Env, url: URL): Promise<Response> {
  if (!(await currentUser(req, env))) return new Response('Please sign in.', { status: 401 });
  const file = url.pathname.slice('/maps/'.length);
  if (!/^[a-z0-9.-]+\.webp$/.test(file) || !env.FILES) return new Response('Not found', { status: 404 });
  const obj = await env.FILES.get(`static-maps/${file}`);
  if (!obj) return new Response('Not found', { status: 404 });
  return new Response(obj.body, { headers: { 'content-type': 'image/webp', 'cache-control': 'private, max-age=31536000, immutable', etag: obj.httpEtag } });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/maps/')) return serveMap(req, env, url);
    if (!url.pathname.startsWith('/api/')) return serveApp(url);
    try {
      // Simple CSRF guard: browsers cannot send this header cross-site without CORS approval.
      if (req.method !== 'GET' && req.headers.get('x-np-app') !== '1') throw new HttpError(403, 'Forbidden.');
      for (const [method, re, h] of routes) {
        if (method !== req.method) continue;
        const m = url.pathname.match(re);
        if (m) return await h(req, env, (m.groups ?? {}) as Record<string, string>, ctx);
      }
      throw new HttpError(404, 'Not found.');
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server.' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
