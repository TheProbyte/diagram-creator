// Uploads the optimized map images (public/maps, made by build-maps.mjs) to the
// R2 bucket. Only files that changed since the last upload are sent.
//   node scripts/upload-maps.mjs            (production bucket)
//   node scripts/upload-maps.mjs --local    (local dev bucket)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const dir = path.join(root, 'public', 'maps');
const local = process.argv.includes('--local');
const stateFile = path.join(root, '.wrangler', `maps-uploaded${local ? '-local' : ''}.json`);
const BUCKET = 'northpointe-room-setups';
fs.mkdirSync(path.dirname(stateFile), { recursive: true });
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.webp')) : [];
let sent = 0;
for (const f of files) {
  const p = path.join(dir, f);
  const hash = crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
  if (state[f] === hash) continue;
  execFileSync('npx', ['wrangler', 'r2', 'object', 'put', `${BUCKET}/static-maps/${f}`, '--file', p, '--content-type', 'image/webp', local ? '--local' : '--remote'], { stdio: ['ignore', 'ignore', 'inherit'], cwd: root });
  state[f] = hash;
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  sent++;
  console.log(`uploaded ${f}`);
}
console.log(`${sent} map file(s) uploaded, ${files.length - sent} unchanged.`);
