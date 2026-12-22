// Reads every PNG/JPG in /maps, records the ORIGINAL pixel size, and writes
// optimized display copies + thumbnails to /public/maps. The original
// dimensions are what diagram coordinates are based on, so optimized display
// images never change where furniture sits.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import crypto from 'node:crypto';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const srcDir = path.join(root, 'maps');
const outDir = path.join(root, 'public', 'maps');
const manifestPath = path.join(root, 'src', 'shared', 'generated', 'maps.json');

const settingsPath = path.join(root, 'src', 'shared', 'mapSettings.json');
const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));

const DISPLAY_MAX = 6000; // px on the long side
const THUMB_MAX = 640;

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
  if (!fresh(thumbOut) || fs.statSync(thumbOut).mtimeMs < fs.statSync(settingsPath).mtimeMs)
    await sharp(input, { limitInputPixels: false })
      .extract({ left, top, width, height })
      .resize({ width: THUMB_MAX, height: THUMB_MAX, fit: 'inside' })
      .webp({ quality: 80 })
      .toFile(thumbOut);
  const v = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex').slice(0, 10);
  manifest[file] = { w: meta.width, h: meta.height, display: `/maps/${display}?v=${v(displayOut)}`, thumb: `/maps/${thumb}?v=${v(thumbOut)}` };
  console.log(`map ${file}: ${meta.width}x${meta.height}`);
}

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`${files.length} map(s) processed.`);
