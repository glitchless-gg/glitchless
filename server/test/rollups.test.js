// Rollups written at ingest must give exactly the answers the raw events give, whatever order batches
// arrive in, wherever a range starts and ends, and whichever env/version filter is applied
// (helpers/rollup-check.js).
import { test } from 'node:test';
import fs from 'node:fs';
import { FileStore } from '../src/stores/file.js';
import { batches, fill, compare, assertCovered } from './helpers/rollup-check.js';
import { tempDir } from '../../scripts/temp-dir.mjs';

test('file store: rollups kept at ingest match the raw path, and again after a restart', async (t) => {
  const dir = tempDir('rollups');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new FileStore(dir);
  await fill([store], batches);
  assertCovered(await compare(store));
  assertCovered(await compare(new FileStore(dir)));
});
