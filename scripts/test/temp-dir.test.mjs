// scripts/temp-dir.mjs leaves nothing behind however a test file ends. Each case runs a small file in its own process,
// with its own empty temp folder, and looks at what's left there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { sweep, tempDir } from '../temp-dir.mjs';

const HELPER = new URL('../temp-dir.mjs', import.meta.url).href;
const HOUR = 3_600_000;

// Runs `body` as a file with tempDir to hand, having made a folder with a file in it. → { child, parent, ended }
function run(body, { args = [], env = {} } = {}) {
  const work = tempDir('case');
  const tmp = path.join(work, 'tmp');
  fs.mkdirSync(tmp);
  const file = path.join(work, 'case.test.mjs');
  fs.writeFileSync(file, `import { test } from 'node:test';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { tempDir } from ${JSON.stringify(HELPER)};
const dir = tempDir('made');
fs.writeFileSync(dir + '/data', 'x'.repeat(1000));
console.log('made ' + dir);
${body}`);
  // NODE_TEST_CONTEXT is how a test runner's child knows it is one: this file's own must not reach the case's.
  const { NODE_TEST_CONTEXT, GLITCHLESS_KEEP_TMP, ...clean } = process.env;
  const child = spawn(process.execPath, [...args, file], { env: { ...clean, TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  // Ready once its folder has the file (a test runner holds back what a file prints).
  const ready = () => found(tmp, 'data');
  const ended = once(child, 'close').then(([code, signal]) => ({ code, signal, out }));
  return { child, ready, ended, tmp };
}

// Waits for a file of this name under `dir`: 30 seconds at most, so a case that never writes it fails.
async function found(dir, name) {
  for (const end = Date.now() + 30_000; !fs.readdirSync(dir, { recursive: true }).some((f) => path.basename(f) === name); ) {
    assert.ok(Date.now() < end, `no ${name} in ${dir} after 30 s`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

// The process folders left in a case's temp folder, and where they sit.
function left(tmp) {
  const [parent] = fs.readdirSync(tmp).filter((n) => n.startsWith('glitchless-tests-'));
  return { parent: path.join(tmp, parent), names: fs.readdirSync(path.join(tmp, parent)) };
}

const ENDS = [
  ['its tests pass', "test('fine', () => {});", 0],
  ['a test fails', "test('wrong', () => { throw new Error('no'); });", 1],
  ['it throws outside a test', "throw new Error('no');", 1],
  ['it calls process.exit', 'process.exit(3);', 3],
];
for (const [how, body, code] of ENDS) {
  test(`nothing is left when ${how}`, async () => {
    const { ended, tmp } = run(body);
    const end = await ended;
    assert.equal(end.code, code, end.out);
    assert.match(end.out, /made .*glitchless-tests-/);
    assert.deepEqual(left(tmp).names, []);
  });
}

const posix = { skip: process.platform === 'win32' && 'Windows ends a process without a signal' };
for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) {
  test(`nothing is left when ${signal} stops it`, posix, async () => {
    const { child, ready, ended, tmp } = run('setInterval(() => {}, 1000);');
    await ready();
    child.kill(signal);
    assert.equal((await ended).code, code);
    assert.deepEqual(left(tmp).names, []);
  });
}

test('nothing is left when the test runner is stopped while a file hangs', posix, async () => {
  // Stopped once the test hangs, its start reported. (A file still writing that when its runner goes ends on the closed
  // pipe, without 'exit': its folder stays for the hour, as a killed one's does.)
  const { child, ended, tmp } = run("test('hangs', () => new Promise(() => { setInterval(() => {}, 1000); setTimeout(() => fs.writeFileSync(dir + '/hanging', ''), 100); }));", { args: ['--test'] });
  await found(tmp, 'hanging');
  child.kill('SIGTERM');
  await ended;
  for (const until = Date.now() + 20_000; left(tmp).names.length && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50)); // the file ends just after its runner
  assert.deepEqual(left(tmp).names, []);
});

test("a script's own signal handler still ends it, and nothing is left", posix, async () => {
  const { child, ready, ended, tmp } = run("process.on('SIGTERM', () => setTimeout(() => process.exit(7), 50)); setInterval(() => {}, 1000);");
  await ready();
  child.kill('SIGTERM');
  assert.equal((await ended).code, 7);
  assert.deepEqual(left(tmp).names, []);
});

test('GLITCHLESS_KEEP_TMP=1 keeps the folder to look at', async () => {
  const { ended, tmp } = run("test('fine', () => {});", { env: { GLITCHLESS_KEEP_TMP: '1' } });
  await ended;
  assert.equal(left(tmp).names.length, 1);
});

test('what a killed process left goes an hour later, and a running one keeps its folder', posix, async () => {
  const killed = run('setInterval(() => {}, 1000);');
  await killed.ready();
  const { parent, names } = left(killed.tmp);
  const later = Date.now() + 2 * HOUR;
  assert.deepEqual(sweep(parent, later), [], 'its process still runs, however old the folder is');
  killed.child.kill('SIGKILL');
  await killed.ended;
  fs.mkdirSync(path.join(parent, 'not-ours'));
  assert.deepEqual(left(killed.tmp).names.sort(), [...names, 'not-ours'].sort(), 'SIGKILL runs nothing, so it is still there');
  assert.deepEqual(sweep(parent), [], 'under an hour old: a child of it may still be writing there');
  assert.deepEqual(sweep(parent, later), names);
  assert.deepEqual(fs.readdirSync(parent), ['not-ours'], 'only folders named for a process go');
});

test('what a child wrote after its test file ended goes the same way', posix, async () => {
  // The child makes the folder again if it has to, as a server writing its data does. It writes till the test file's
  // process has gone, then once more.
  const writer = "const fs = require('fs'); const [, dir, pid] = process.argv; let n = 0; setInterval(() => { let gone = false; try { process.kill(pid, 0); } catch { gone = true; } fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(dir + '/' + (gone ? 'last' : n++), ''); if (gone) process.exit(); }, 25)";
  const { ended, tmp } = run(`spawn(process.execPath, ['-e', ${JSON.stringify(writer)}, dir, process.pid], { detached: true, stdio: 'ignore' }).unref();
test('wrong', async () => { while (!fs.existsSync(dir + '/3')) await new Promise((r) => setTimeout(r, 10)); throw new Error('no'); });`);
  assert.equal((await ended).code, 1);
  await found(tmp, 'last');
  const { parent, names } = left(tmp);
  assert.equal(names.length, 1, 'the child made it again');
  assert.deepEqual(sweep(parent, Date.now() + 2 * HOUR), names);
  assert.deepEqual(fs.readdirSync(parent), []);
});
