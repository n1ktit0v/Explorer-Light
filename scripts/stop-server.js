// Stops the server started via `npm start` (PID from .server.pid).
import { readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pidFile = path.join(root, '.server.pid');

let pid;
try {
  pid = Number(readFileSync(pidFile, 'utf8').trim());
} catch {
  console.log('No .server.pid — server is not running (or was started without npm start).');
  process.exit(0);
}
if (!Number.isInteger(pid) || pid <= 0) {
  console.log('Invalid PID in .server.pid');
  process.exit(1);
}

try {
  process.kill(pid, 'SIGTERM');
  console.log('Sent SIGTERM to PID ' + pid);
} catch (error) {
  console.log('Could not signal PID ' + pid + ': ' + error.message);
  process.exitCode = 1;
}
try { unlinkSync(pidFile); } catch { /* already removed */ }
