// Runs tests/*.test.ts against real SQLite files, with no test framework:
// esbuild (already here, via Vite) bundles the test, Node's built-in
// node:sqlite runs it. `npm test`; `npm test -- --real <mac.db> <ipad.db>`
// also runs the migration and first sync on copies of two real databases.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'bass-hub-test-'));
const out = join(dir, 'sync.test.mjs');
try {
  await build({
    entryPoints: ['tests/sync.test.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: out,
    external: ['node:*'],
    logLevel: 'error',
  });
  process.env.BASSHUB_TEST_DIR = dir;
  await import(pathToFileURL(out).href);
} finally {
  // The test removes its own files; this only clears the bundle.
  if (!process.env.BASSHUB_KEEP) rmSync(dir, { recursive: true, force: true });
}
