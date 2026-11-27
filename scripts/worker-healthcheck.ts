// Docker healthcheck for the worker: healthy when its heartbeat file was touched recently.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const file = process.env.WORKER_HEARTBEAT_FILE ?? path.join(os.tmpdir(), 'techsara-worker-heartbeat');
try {
  const ageMs = Date.now() - fs.statSync(file).mtimeMs;
  process.exit(ageMs < 15_000 ? 0 : 1);
} catch {
  process.exit(1);
}
