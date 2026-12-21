// Runs the API (wrangler dev, port 8787) and the frontend (vite, port 5173) together.
import { spawn } from 'node:child_process';
const run = (cmd, args) => spawn(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
const maps = run('node', ['-e', "require('child_process').execSync('node scripts/build-maps.mjs && node scripts/embed-assets.mjs --stub', { stdio: 'inherit' })"]);
maps.on('exit', () => {
  const api = run('npx', ['wrangler', 'dev', '--port', '8787']);
  const web = run('npx', ['vite']);
  const stop = () => { api.kill(); web.kill(); process.exit(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
});
