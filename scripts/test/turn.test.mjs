// scripts/turn.mjs with a stand-in for the computer's job queue, and without one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../temp-dir.mjs';

const TURN = fileURLToPath(new URL('../turn.mjs', import.meta.url));
const home = tempDir('turn');
const script = path.join(home, 'job.mjs');
fs.writeFileSync(script, `import { takeTurn } from ${JSON.stringify(TURN)};\nawait takeTurn('unreal');\nconsole.log('ran', process.argv[2]);\nprocess.exit(5);\n`);
const run = (args, extra = {}) => {
  const { HEAVY_JOBS_HELD, CI, ...env } = process.env;
  const r = spawnSync(process.execPath, args, { env: { ...env, HOME: home, ...extra }, encoding: 'utf8' });
  return [r.status, r.stdout.trim()];
};
const command = [TURN, 'tests', process.execPath, '-e', 'console.log("ran"); process.exit(5)'];

test('with no queue, a command and a script just run', () => {
  assert.deepEqual(run(command), [5, 'ran']);
  assert.deepEqual(run([script, 'x']), [5, 'ran x']);
});

test('with one, each runs once, through it; in CI or inside a turn it does not ask again', { skip: process.platform === 'win32' }, () => {
  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local/bin/heavy-jobs'), '#!/bin/sh\necho "lane $1"; shift; HEAVY_JOBS_HELD=1 exec "$@"\n', { mode: 0o755 });
  assert.deepEqual(run(command), [5, 'lane tests\nran']);
  assert.deepEqual(run([script, 'x']), [5, 'lane unreal\nran x']);
  assert.deepEqual(run(command, { CI: 'true' }), [5, 'ran']);
  assert.deepEqual(run([script, 'x'], { HEAVY_JOBS_HELD: '1' }), [5, 'ran x']);
});
