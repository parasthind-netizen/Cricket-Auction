#!/usr/bin/env node
// Runs Vitest with a normalised working directory. On Windows, a lower-case
// drive letter (e.g. "c:\\repo", as some editors spawn terminals) makes Vitest
// load two module instances and fail with "failed to find the current suite".
import { spawnSync } from 'node:child_process';
import path from 'node:path';

let cwd = process.cwd();
if (process.platform === 'win32') cwd = cwd.replace(/^[a-z]:/, (d) => d.toUpperCase());
const cli = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { cwd, stdio: 'inherit', env: process.env });
process.exit(result.status ?? 1);
