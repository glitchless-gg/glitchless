// Exercise the actual TypeScript with deterministic frame intervals and mocked
// Clay services. e2e.mjs checks the same file with Clay's compiler and runtime.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import { normalize, parsePayload } from '../../server/src/ingest.js';
import { Sketch } from '../../packages/sdk/src/sketch.js';
import { fingerprint } from '../../packages/sdk/src/fingerprint.js';

const { code } = transformSync(fs.readFileSync(new URL('../glitchless.ts', import.meta.url), 'utf8'), {
  loader: 'ts', format: 'cjs', define: { 'import.meta.env.DEV': 'true' },
});
const load = new Function('module', 'require', 'performance', 'fetch', code);
const options = { service: 'test', intake: 'http://127.0.0.1:7777/', clientToken: 'gl_pub_dev', version: '1', env: 'dev' };
const response = (status = 202, after = null) => ({ status, headers: { get: () => after } });

function game({ save = new Map(), args = [], reply = () => response(), config = {} } = {}) {
  const storage = {
    get: (key, fallback) => save.get(key) ?? fallback,
    set: (key, value) => save.set(key, value),
    remove: (key) => save.delete(key),
  };
  const render = { calls: 20, cpuTime: 1, triangles: 101 };
  const clay = { process: { argv: ['clay', 'main.ts', ...args] }, renderer: { info: { render } }, storage };
  const module = {};
  const posts = [];
  let now = 1;
  load(module, (id) => id === 'clay' ? clay : { MathUtils: { generateUUID: randomUUID } }, { now: () => now }, (url, init) => {
    posts.push({ url, ...init });
    return reply(posts.length);
  });
  const sdk = module.exports;
  sdk.init({ ...options, ...config });
  const frame = async (ms) => {
    now += ms;
    sdk.update();
    await Promise.resolve();
  };
  const events = () => posts.flatMap(({ body }) => normalize(parsePayload(body)));
  return { sdk, frame, events, posts, render };
}

test('Clay windows merge with the server sketch, ignore startup and pauses and never span levels', async () => {
  const { sdk, frame, events, render } = game({ config: { targetFps: 120 } });
  sdk.levelStart('a');
  await frame(100);
  await frame(3000);
  const samples = [0.0005, 3, 6, 9, 12, 16, 20, 32, 34, 78];
  const expected = new Sketch();
  for (const ms of samples) {
    expected.add(ms);
    await frame(ms);
  }
  sdk.levelStart('b');
  render.calls = 44;
  await frame(17);
  sdk.pauseTiming();
  await frame(4000);
  sdk.pauseTiming(false);
  await frame(100);
  await frame(21);
  sdk.levelComplete(10);
  sdk.endSession();
  await frame(1);
  const windows = events().filter((e) => e.type === 'frame_window');
  assert.deepEqual(windows.map((w) => [w.level, w.frames, w.draw_calls]), [['a', 10, 20], ['b', 1, 44], ['b', 1, 44]]);
  const w = windows[0];
  assert.deepEqual(Sketch.from(w.ft).toJSON(), expected.toJSON());
  for (const q of [50, 95, 99]) assert.equal(w['ft_p' + q], expected.quantile(q / 100));
  assert.equal(w.budget_ms, 1000 / 120);
  assert.equal(w.hitches, 1);
  assert.equal(w.jank, 2);
  assert.equal(w.render_ms, 1);
  assert.equal(events().find((e) => e.type === 'hitch').duration_ms, 78);
  assert.equal(events().filter((e) => e.type === 'level_abandon').length, 1);
});

test('Clay flushes on the wall clock, escapes labels and ends an attempt exactly once', async () => {
  const { sdk, posts, events, frame } = game();
  await frame(1);
  await frame(1);
  sdk.levelStart('a "quoted" level');
  sdk.track('ring\n1', 0);
  for (let i = 0; i < 3; i++) await frame(2000);
  await frame(9000);
  assert.equal(posts.length, 2);
  sdk.captureError('Spawn failed');
  sdk.endSession();
  sdk.endSession();
  sdk.levelFail('late');
  await frame(1);
  await frame(1);
  assert.equal(sdk.pending(), false);
  assert.equal(posts[0].url, 'http://127.0.0.1:7777/v1/intake?token=gl_pub_dev');
  const custom = events().find((e) => e.type === 'custom');
  assert.equal(custom.name, 'ring\n1');
  assert.equal(custom.attrs.value, 0);
  assert.equal(custom.level, 'a "quoted" level');
  assert.equal(events().find((e) => e.type === 'error').fingerprint, fingerprint('manual', 'Spawn failed'));
  assert.deepEqual(events().slice(-2).map((e) => e.type), ['level_abandon', 'session_end']);
  assert.equal(events().find((e) => e.type === 'frame_window').frames, 3);
});

test('Clay retries network errors and 429 with the same batch, honors Retry-After and discards 4xx', async () => {
  const { sdk, posts, frame } = game({ reply(n) {
    if (n === 1) throw new Error('offline');
    if (n === 2) return response(429, '5');
    return response(403);
  } });
  await frame(1000);
  await frame(4999);
  assert.equal(posts.length, 2);
  await frame(1);
  assert.equal(posts.length, 3);
  assert.equal(new Set(posts.map((p) => p.body)).size, 1);
  assert.match(parsePayload(posts[0].body).batch, /^b_[a-z0-9]{16}_s_[a-z0-9]{16}_[0-9]{13}$/);
  assert.equal(sdk.pending(), false);
});

test('Clay install identity persists only by choice, and only full mode includes coordinates', async () => {
  const save = new Map();
  async function launch(privacy) {
    const { sdk, posts, events, frame } = game({ save, config: { privacy } });
    await frame(1);
    sdk.death(1, 2, 3, 'fire');
    sdk.endSession();
    return [JSON.parse(posts[0].body).player_id, events().find((e) => e.type === 'death').x];
  }
  const [id, x] = await launch('install');
  assert.match(id, /^p_[a-z0-9]{12}$/);
  assert.equal(x, undefined);
  assert.deepEqual(await launch('full'), [id, 1]);
  assert.deepEqual(await launch(undefined), [null, undefined]);
  assert.ok(!save.has('glitchless.player_id'));
});

test('Clay opt-out discards waiting events, survives relaunch and ignores in-flight replies from before opt-out', async () => {
  const save = new Map();
  let answer;
  const { sdk, posts, frame } = game({ save, config: { optIn: true, privacy: 'install' }, reply: (n) =>
    n === 1 ? new Promise((resolve) => { answer = resolve; }) : response(),
  });
  assert.equal(posts.length, 0);
  sdk.setEnabled(true);
  sdk.track('discard');
  sdk.flush();
  sdk.setEnabled(false);
  assert.equal(sdk.pending(), false);
  assert.equal(save.has('glitchless.player_id'), false);
  assert.equal(game({ save }).posts.length, 0);
  sdk.setEnabled(true);
  sdk.endSession();
  answer(response(500));
  await frame(1);
  await frame(1);
  assert.equal(sdk.pending(), false);
  assert.deepEqual(posts.map(({ body }) => JSON.parse(body).events[0].type), ['session_start', 'session_start', 'session_end']);
  assert.notEqual(JSON.parse(posts[0].body).session_id, JSON.parse(posts[1].body).session_id);
  const off = game({ args: ['--glitchless-off'] });
  off.sdk.setEnabled(true);
  assert.equal(off.posts.length, 0);
});

test('Clay build switch and invalid tokens prevent collection even after opt-in', () => {
  for (const config of [
    { enabled: false, optIn: true }, { clientToken: 'gl_ws_example' },
    { clientToken: 'gl_sk_example' }, { clientToken: 'value&extra=bad' },
  ]) {
    const save = new Map();
    const { sdk, posts } = game({ config, save });
    sdk.setEnabled(true);
    sdk.track('hidden');
    sdk.endSession();
    assert.equal(sdk.isEnabled(), false);
    assert.equal(save.size, 0);
    assert.equal(posts.length, 0);
  }
});
