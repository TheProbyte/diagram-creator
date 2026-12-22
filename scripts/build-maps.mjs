// Reads every PNG/JPG in /maps, records the ORIGINAL pixel size, and writes
// optimized display copies + thumbnails to /public/maps. The original
// dimensions are what diagram coordinates are based on, so optimized display
// images never change where furniture sits.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const srcDir = path.join(root, 'maps');
const outDir = path.join(root, 'public', 'maps');
const manifestPath = path.join(root, 'src', 'shared', 'generated', 'maps.json');

const settingsPath = path.join(root, 'src', 'shared', 'mapSettings.json');
const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));

const DISPLAY_MAX = 6000; // px on the long side
const THUMB_MAX = 640;

// Room code, so thumbnails can show the tables that are always there (see builtins.ts)
const bundle = await build({
  stdin: { contents: "export * from './src/shared/builtins'; export * from './src/shared/geometry'; export { ROOMS_BY_ID } from './src/shared/locations';", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'neutral', write: false, logLevel: 'error',
});
const { builtInsFor, builtInDef, itemPieces, ROOMS_BY_ID } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

/** The room's own tables as an SVG the size of the cropped map, or null. */
function builtInsSvg(file, w, h, [left, top, width, height], ppf) {
  const room = [...ROOMS_BY_ID.values()].find((r) => r.map === file);
  const own = room && builtInsFor(room.id, { imgW: w, imgH: h, pxPerFoot: ppf, crop: { x: left, y: top, w: width, h: height }, source: 'static', zones: [] });
  if (!own) return null;
  const lookup = (id) => builtInDef(id, lookup);
  // chairs first, tables on top
  const pieces = own.items.flatMap((i) => itemPieces(i, lookup, ppf)).sort((a, b) => a.resource.width * a.resource.height - b.resource.width * b.resource.height);
  const shapes = pieces.map((p) => {
    const W = p.resource.width * ppf, H = p.resource.height * ppf, rx = Math.min(W, H / 2), n = Math.min(W, H) * 0.2;
    // half-round: same outline as drawShape in render.ts
    const d = p.resource.shape === 'half'
      ? `M${W / 2} ${H / 2}H${-W / 2 + rx}A${rx} ${H / 2} 0 0 1 ${-W / 2 + rx} ${-H / 2}H${W / 2}V${-n}A${n} ${n} 0 0 0 ${W / 2} ${n}Z`
      : `M${-W / 2} ${-H / 2}H${W / 2}V${H / 2}H${-W / 2}Z`;
    return `<path d="${d}" fill="${p.resource.color}" stroke="#000" stroke-opacity=".3" stroke-width="2" transform="translate(${p.x - left} ${p.y - top}) rotate(${p.rotation})"/>`;
  });
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join('')}</svg>`);
}

sharp.cache(false);
sharp.concurrency(1);
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.dirname(manifestPath), { recursive: true });

const files = fs.existsSync(srcDir)
  ? fs.readdirSync(srcDir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort()
  : [];

const manifest = {};
for (const file of files) {
  const slug = file.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  const input = path.join(srcDir, file);
  const meta = await sharp(input, { limitInputPixels: false }).metadata();
  const display = `${slug}.webp`;
  const thumb = `${slug}.thumb.webp`;
  const displayOut = path.join(outDir, display);
  const thumbOut = path.join(outDir, thumb);
  const srcTime = fs.statSync(input).mtimeMs;
  const fresh = (p) => fs.existsSync(p) && fs.statSync(p).mtimeMs >= srcTime;
  if (!fresh(displayOut))
    await sharp(input, { limitInputPixels: false })
      .resize({ width: DISPLAY_MAX, height: DISPLAY_MAX, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 92, effort: 4 })
      .toFile(displayOut);
  // Thumbnails show just the room, without the reference sidebar.
  const [left, top, width, height] = settings[file]?.crop ?? [0, 0, meta.width, meta.height];
  const tables = builtInsSvg(file, meta.width, meta.height, [left, top, width, height], settings[file]?.pxPerFoot ?? 29.4);
  if (tables || !fresh(thumbOut) || fs.statSync(thumbOut).mtimeMs < fs.statSync(settingsPath).mtimeMs) {
    let room = sharp(input, { limitInputPixels: false }).extract({ left, top, width, height });
    // in two steps, because sharp always resizes before it draws on top
    if (tables) room = sharp(await room.composite([{ input: tables }]).png().toBuffer(), { limitInputPixels: false });
    await room
      .resize({ width: THUMB_MAX, height: THUMB_MAX, fit: 'inside' })
      .webp({ quality: 80 })
      .toFile(thumbOut);
  }
  const v = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex').slice(0, 10);
  // `rev` tells diagrams which map they were made on. The addresses hold a fingerprint, so an
  // old picture is never overwritten and older diagrams can still show it.
  manifest[file] = { w: meta.width, h: meta.height, rev: v(input), display: `/maps/${slug}.${v(displayOut)}.webp`, thumb: `/maps/${slug}.thumb.${v(thumbOut)}.webp` };
  console.log(`map ${file}: ${meta.width}x${meta.height}`);
}

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`${files.length} map(s) processed.`);
