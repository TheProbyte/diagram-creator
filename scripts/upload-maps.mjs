// Uploads the optimized map images (public/maps, made by build-maps.mjs) to the
// R2 bucket. Only new versions are sent, and older ones are kept for diagrams made on them.
//   node scripts/upload-maps.mjs            (production bucket)
//   node scripts/upload-maps.mjs --local    (local dev bucket)
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const dir = path.join(root, 'public', 'maps');
const local = process.argv.includes('--local');
const stateFile = path.join(root, '.wrangler', `maps-uploaded${local ? '-local' : ''}.json`);
const BUCKET = 'northpointe-room-setups';
fs.mkdirSync(path.dirname(stateFile), { recursive: true });
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src', 'shared', 'generated', 'maps.json'), 'utf8'));
// "wc.1a2b3c4d5e.webp" is stored from "wc.webp"
const files = Object.values(manifest).flatMap((m) => [m.display, m.thumb]).map((url) => url.replace('/maps/', ''));
const run = promisify(execFile);
let sent = 0;
const queue = files.filter((f) => !state[f]).map((f) => ({ f, hash: f.split('.').at(-2), p: path.join(dir, f.replace(/\.[0-9a-f]{10}\.webp$/, '.webp')) }));
const total = queue.length;
async function worker() {
  for (let x = queue.shift(); x; x = queue.shift()) {
    const put = () => run('npx', ['wrangler', 'r2', 'object', 'put', `${BUCKET}/static-maps/${x.f}`, '--file', x.p, '--content-type', 'image/webp', local ? '--local' : '--remote'], { cwd: root });
    for (let tries = 1; ; tries++) {
      try { await put(); break; } catch (e) {
        if (tries === 6 || !/429|Too Many/.test(String(e.stderr))) throw e;
        await new Promise((r) => setTimeout(r, tries * 5000)); // asked to slow down
      }
    }
    state[x.f] = x.hash;
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
    sent++;
    console.log(`uploaded ${x.f} (${sent}/${total})`);
  }
}
// The local store is a single SQLite file, so write to it one at a time.
await Promise.all(Array.from({ length: local ? 1 : 2 }, worker));
console.log(`${sent} map file(s) uploaded, ${files.length - sent} unchanged.`);
