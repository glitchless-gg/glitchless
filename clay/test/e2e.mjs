// Run with node clay/test/e2e.mjs. A real Clay game posts to a fresh local
// Glitchless server. Both its save and the server's data live in temporary folders.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { tempDir } from '../../scripts/temp-dir.mjs';
import { takeTurn } from '../../scripts/turn.mjs';
import { createApp } from '../../server/src/app.js';
import { DEFAULT_PROJECT } from '../../server/src/auth.js';
import { FileStore } from '../../server/src/stores/file.js';
import { Sketch } from '../../packages/sdk/src/sketch.js';

await takeTurn('tests');
const cwd = tempDir('clay-game');
const fallback = path.join(os.homedir(), '.clay', 'bin', process.platform === 'win32' ? 'clay.exe' : 'clay');
const exe = process.env.CLAY || (fs.existsSync(fallback) ? fallback : 'clay');
const run = (...args) => promisify(execFile)(exe, args, {
  cwd, env: { ...process.env, CLAY_DATA_DIR: tempDir('clay-data') }, timeout: 120_000,
});
await run('new', '--empty', '.');
fs.copyFileSync(new URL('../glitchless.ts', import.meta.url), path.join(cwd, 'glitchless.ts'));

const store = new FileStore(tempDir('clay-server'));
const server = http.createServer(createApp({ store }));
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
try {
  const { port } = server.address();
  const intake = `http://127.0.0.1:${port}`;
  const service = 'clay-smoke';
  const from = Date.now() - 60000;
  const game = path.join(cwd, 'clay.json');
  const manifest = JSON.parse(fs.readFileSync(game, 'utf8'));
  manifest.network = { httpHosts: [{ host: '127.0.0.1', ports: [port] }] };
  fs.writeFileSync(game, JSON.stringify(manifest));
  fs.writeFileSync(path.join(cwd, 'smoke.ts'), `
import "./main";
import * as sdk from "./glitchless";
import type { Page } from "clay/test";

sdk.init({ intake: "${intake}", clientToken: "gl_pub_dev", service: "${service}", version: "1", env: "dev", sessionType: "synthetic", optIn: true });

export default async function run(page: Page): Promise<void> {
    if (sdk.isEnabled()) throw new Error("Must start opted out");
    sdk.track("before");
    sdk.setEnabled(true);
    sdk.levelStart("relay");
    await page.step(35);
    sdk.track("gate", 5);
    sdk.captureError("handled");
    sdk.levelComplete(5);
    sdk.endSession();
    for (let i = 0; i < 300 && sdk.pending(); i++) await page.step(2);
    if (sdk.pending()) throw new Error("Intake did not answer in time");
    sdk.setEnabled(false);
    sdk.track("after");
    await page.step(2);
}
`);
  await run('check', 'smoke.ts', '--json');
  await run('test', 'smoke.ts', '--size', '320x180', '--fixed-fps', '60');
  // Clay seeds both tests identically. Intake must not treat a second lap as a retry.
  await run('test', 'smoke.ts', '--size', '320x180', '--fixed-fps', '60');
  const to = Date.now() + 60000;
  const events = await store.query(DEFAULT_PROJECT, { service, from, to });
  assert.equal(new Set(events.filter(e => e.type === 'session_start').map(e => e.session_id)).size, 2);
  const byType = (type) => events.find((e) => e.type === type);
  assert.equal(byType('session_start')?.session_type, 'synthetic');
  assert.equal(byType('session_start').player_id, byType('session_start').session_id);
  assert.equal(byType('level_start')?.level, 'relay');
  assert.equal(byType('level_complete')?.score, 5);
  assert.equal(byType('error')?.message, 'handled');
  assert.deepEqual(events.filter((e) => e.type === 'custom').map((e) => [e.name, e.attrs.value]), [['gate', 5], ['gate', 5]]);
  assert.ok(byType('session_end'));
  const w = byType('frame_window');
  assert.equal(w?.level, 'relay');
  assert.ok(w.frames > 0 && w.draw_calls > 0 && w.ft_max > 0);
  assert.equal(Sketch.from(w.ft).n, w.frames);
  const { kpis } = await (await fetch(`${intake}/v1/query/overview?service=${service}&from=${from}&to=${to}&type=synthetic`)).json();
  assert.equal(kpis.sessions, 2);
  console.log(`Clay sent ${w.frames} frames to Glitchless. Verified distinct synthetic sessions, gate, error and level result.`);
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
