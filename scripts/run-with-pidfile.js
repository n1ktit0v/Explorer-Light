// Starts server.js and records its PID so `npm stop` can terminate it.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pidFile = path.join(root, '.server.pid');

const child = spawn(process.execPath, [path.join(root, 'server.js')], {
  stdio: 'inherit',
  env: process.env
});

writeFileSync(pidFile, String(child.pid));
console.log('Server PID ' + child.pid + ' recorded in .server.pid');

const forward = (signal) => {
  try { child.kill(signal); } catch { /* already gone */ }
};
process.on('SIGINT', () => forward('SIGINT'));
process.on('SIGTERM', () => forward('SIGTERM'));

child.on('exit', (code, signal) => {
  try { writeFileSync(pidFile, ''); } catch { /* ignore */ }
  process.exit(signal ? 0 : (code ?? 0));
});
