// Findings read the SDK name on each session (envelope `sdk`) and gives Godot sessions Godot findings:
// a leak finding from orphan_nodes instead of three.js geometries, and fixes that name Godot APIs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sketch } from '../../packages/sdk/src/sketch.js';
import { buildContext, performance } from '../src/analytics.js';
import { findings } from '../src/findings.js';
import { foldSessions, finalizeSession, mergeSession, sessionToJSON, sessionFromJSON } from '../src/session-state.js';

const T0 = 1_760_000_000_000;
const GODOT = 'glitchless-godot/0.1.0';
const BROWSER = 'glitchless-browser/0.1.0';
let seq = 0;

function session({ id = `s_${++seq}`, version = '1.0.0', sdk = GODOT, tier = 'mid', events = [] }) {
  const base = { service: 'gd', env: 'prod', version, session_id: id, player_id: id, sdk };
  const browser = sdk === GODOT ? 'Godot' : 'Chrome';
  return [{ type: 'session_start', ts: T0, device: { browser, gpu_tier: tier } }, ...events].map((e) => ({ level: null, ...e, ...base }));
}

// A Godot frame window: geometries are null, scene-tree counts sit at the top level and in ctx.
function frames(level, ts, values, { nodes = 300, orphans = 0, objects = 4000, ...extra } = {}) {
  const sk = new Sketch();
  values.forEach((v) => sk.add(v));
  const counts = { nodes, orphan_nodes: orphans, objects };
  return { type: 'frame_window', ts, level, duration_s: 5, frames: values.length, budget_ms: 16.67, ft: sk.toJSON(), hitches: values.filter((v) => v > 50).length, geometries: null, textures: null, programs: null, ...counts, ctx: counts, ...extra };
}

const ctxOf = (events) => buildContext(events, { service: 'gd', from: T0 - 1000, to: T0 + 3600e3, type: 'all' });
const smooth = Array(400).fill(16.7);
const THREE_JS = /InstancedMesh|THREE\.|dispose\(\)|compileAsync|devicePixelRatio|KTX2|WebGL/;

// Three level loads; orphan_nodes after each one.
function leakySession(version, orphansPerLevel, nodesPerLevel = [300, 420, 350]) {
  return session({
    version,
    events: orphansPerLevel.flatMap((orphans, i) => [
      { type: 'level_start', ts: T0 + 100 + i * 10_000, level: `level_${i + 1}` },
      frames(`level_${i + 1}`, T0 + 5000 + i * 10_000, smooth, { orphans, nodes: nodesPerLevel[i] }),
    ]),
  });
}

test('orphan nodes that grow with every level load make a node-leak finding for the latest leaky version', () => {
  const evs = [];
  for (let i = 0; i < 3; i++) evs.push(...leakySession('1.0.0', [0, 100, 200]));
  for (let i = 0; i < 4; i++) evs.push(...leakySession('1.0.1', [0, 2500, 5000]));
  const ctx = ctxOf(evs);
  assert.equal(performance(ctx).node_growth['1.0.1'].orphan_nodes_growth_per_level_load, 2500);

  const fs = findings(ctx);
  const leak = fs.find((f) => f.id === 'leak-orphan-nodes-1.0.1');
  assert.ok(leak, `findings: ${fs.map((f) => f.id)}`);
  assert.equal(leak.severity, 'high');
  assert.equal(leak.category, 'memory');
  assert.equal(leak.title, 'Node leak in 1.0.1: +2500 orphan nodes per level load');
  assert.match(leak.summary, /Across 4 sessions with 2\+ level loads, orphan nodes .* grow from a median of 0 to 5,000/);
  assert.match(leak.summary, /also in 1\.0\.0: \+100 per load/);
  assert.equal(leak.evidence.sessions, 4);
  assert.equal(leak.evidence.nodes_growth_per_level_load, 25);
  assert.match(leak.suggestion, /queue_free\(\)/);
  assert.match(leak.suggestion, /remove_child\(\) alone does not free it/);
  assert.match(leak.suggestion, /references to removed nodes/);
  assert.doesNotMatch(leak.suggestion, /get_tree\(\)\.root/, 'the live tree did not grow');
  assert.doesNotMatch(leak.suggestion, THREE_JS);
  assert.ok(!fs.some((f) => f.id.startsWith('leak-geometries')), 'Godot sends no geometries');
  assert.ok(!fs.some((f) => f.id === 'leak-orphan-nodes-1.0.0'), 'one leak finding, for the latest version');
});

test('a node leak that also grows the live tree says to look at autoloads and the root', () => {
  const evs = [];
  for (let i = 0; i < 3; i++) evs.push(...leakySession('2.0.0', [0, 80, 160], [300, 600, 900]));
  const leak = findings(ctxOf(evs)).find((f) => f.id === 'leak-orphan-nodes-2.0.0');
  assert.equal(leak.severity, 'medium');
  assert.match(leak.summary, /The live tree grows too, from 300 to 900 nodes\./);
  assert.match(leak.suggestion, /autoload or get_tree\(\)\.root/);
});

test('a steady pool of orphan nodes is not a leak', () => {
  const evs = [];
  for (let i = 0; i < 4; i++) evs.push(...leakySession('1.0.0', [200, 200, 210]));
  const fs = findings(ctxOf(evs));
  assert.ok(!fs.some((f) => f.category === 'memory'), `findings: ${fs.map((f) => f.id)}`);
});

// A Godot game on SDK 0.7.0 that quits with get_tree().quit(): a title screen, 8 level loads with no orphan nodes,
// then the window the session's end closed, counted after Godot had taken the scene out of the tree (an outside
// developer's report, 28 Nov 2026: nodes 2, orphan_nodes 2560, "+330 orphan nodes per level load"). `last` is that
// window's counts, or null for an addon that sends play's counts in it: then it is level_8's again.
function quitSession(version, orphansPerLevel = Array(8).fill(0), { sdk = 'glitchless-godot/0.7.0', reason = 'quit', last = { nodes: 2, orphans: 2560 }, id } = {}) {
  const T = T0 + 200_000;
  return session({
    id,
    version,
    sdk,
    events: [
      frames(null, T0 + 500, smooth, { nodes: 300 }),
      ...orphansPerLevel.flatMap((orphans, i) => [
        { type: 'level_start', ts: T0 + 10_000 + i * 20_000, level: `level_${i + 1}` },
        frames(`level_${i + 1}`, T0 + 15_000 + i * 20_000, smooth, { nodes: 2500, orphans }),
      ]),
      { type: 'level_abandon', ts: T, level: 'level_8', reason },
      { type: 'session_end', ts: T, reason, duration_s: 200 },
      frames('level_8', T - 4000, smooth, last ?? { nodes: 2500, orphans: orphansPerLevel[orphansPerLevel.length - 1] }),
    ],
  });
}
const LEAK = [0, 100, 200, 300, 400, 500, 600, 700];
const countsOf = (events, id) => finalizeSession(foldSessions(events).get(id)).node_counts;

test("the window a 0.7.0 get_tree().quit() closed is no node leak: Godot had taken the scene down by then", () => {
  const evs = [];
  for (let i = 0; i < 4; i++) evs.push(...quitSession('0.0.1'));
  const ctx = ctxOf(evs);
  const growth = performance(ctx).node_growth['0.0.1'];
  assert.equal(growth.orphan_nodes_growth_per_level_load, 0);
  assert.equal(growth.orphan_nodes_median_last, 0);
  assert.equal(growth.nodes_median_last, 2500, 'the window before the end stands in');
  const fs = findings(ctx);
  assert.ok(!fs.some((f) => f.id.startsWith('leak-orphan-nodes')), `findings: ${fs.map((f) => f.id)}`);
});

test('a real node leak still shows in 0.7.0 sessions that quit, from the window before the end', () => {
  const evs = [];
  for (let i = 0; i < 4; i++) evs.push(...quitSession('0.0.2', LEAK));
  const leak = findings(ctxOf(evs)).find((f) => f.id === 'leak-orphan-nodes-0.0.2');
  assert.ok(leak, 'no leak finding');
  assert.equal(leak.title, 'Node leak in 0.0.2: +100 orphan nodes per level load');
  assert.equal(leak.evidence.orphan_nodes_median_last, 700);
});

test('only a 0.7.0-or-older session that ended with quit loses its last window: every other keeps it', () => {
  const last = { nodes: 2500, orphans: 800 };
  const keep = (opts, id) => countsOf(quitSession('0.0.4', LEAK, { ...opts, last, id }), id).orphan_nodes;
  assert.deepEqual(keep({}, 's_old_quit'), { first: 0, last: 700 }, '0.7.0, quit: left out');
  assert.deepEqual(keep({ sdk: 'glitchless-godot/0.6.6' }, 's_older'), { first: 0, last: 700 }, '0.6.6, quit: left out');
  assert.deepEqual(keep({ sdk: 'glitchless-godot/0.7.1' }, 's_new'), { first: 0, last: 800 }, 'a later addon keeps it');
  assert.deepEqual(keep({ sdk: 'glitchless-godot/1.0.0' }, 's_one'), { first: 0, last: 800 });
  for (const reason of ['background', 'pagehide', 'close', 'measure']) assert.deepEqual(keep({ reason }, `s_${reason}`), { first: 0, last: 800 }, `0.7.0, ${reason}: the tree was whole`);
  assert.deepEqual(keep({ sdk: 'glitchless-browser/0.7.0' }, 's_browser'), { first: 0, last: 800 });
});

// The reviewer's repro: a later addon, a leak that shows only on the last level, and a quit 3 s into it, before a
// second window: that one window is the leak.
test('a leak seen only in the one window of a level the player quit in still makes a finding', () => {
  const evs = [];
  for (let i = 0; i < 4; i++) {
    evs.push(
      ...session({
        sdk: 'glitchless-godot/0.7.1',
        events: [
          { type: 'level_start', ts: T0 + 100, level: 'l1' },
          frames('l1', T0 + 200, smooth, { nodes: 2500 }),
          frames('l1', T0 + 5200, smooth, { nodes: 2500 }),
          { type: 'level_start', ts: T0 + 10_000, level: 'l2' },
          frames('l2', T0 + 10_000, smooth, { nodes: 2500, orphans: 300 }),
          { type: 'level_abandon', ts: T0 + 13_000, level: 'l2', reason: 'quit' },
          { type: 'session_end', ts: T0 + 13_000, reason: 'quit', duration_s: 13 },
        ],
      }),
    );
  }
  const leak = findings(ctxOf(evs)).find((f) => f.id === 'leak-orphan-nodes-1.0.0');
  assert.ok(leak, 'no leak finding');
  assert.equal(leak.title, 'Node leak in 1.0.0: +300 orphan nodes per level load');
});

test("stored and merged in parts, the counts match the whole session's, and a part kept before prev was never drops it", () => {
  const events = quitSession('0.0.3', LEAK, { id: 's_split' }).sort((a, b) => a.ts - b.ts);
  const whole = countsOf(events, 's_split');
  assert.deepEqual(whole, { nodes: { first: 300, last: 2500 }, orphan_nodes: { first: 0, last: 700 } });
  const stored = (part, old) => {
    const json = JSON.parse(JSON.stringify(sessionToJSON(foldSessions(part).get('s_split'))));
    if (old) for (const n of Object.values(json.nodes)) [delete n.prev, delete n.prevAt];
    return sessionFromJSON(json);
  };
  for (let cut = 1; cut < events.length; cut++) {
    for (const old of [false, true]) {
      const [a, b] = [events.slice(0, cut), events.slice(cut)];
      const counts = finalizeSession(mergeSession(stored(a, old), stored(b, old))).node_counts;
      const what = `cut at ${cut}${old ? ', stored the old way' : ''}`;
      // Parts kept before prev was know only their first and latest windows. When the end's window and the one
      // before it are in one part, the merge gives an earlier window as the one before (the growth can come out
      // lower); when that part holds every window, there is none, and its latest counts, as it always did. The
      // session is never left out.
      const windows = (p) => p.filter((e) => e.type === 'frame_window').length;
      const endsPart = [a, b].find((p) => p.some((e) => e.type === 'frame_window' && e.nodes === 2));
      if (!old || windows(endsPart) === 1) assert.deepEqual(counts, whole, what);
      else if (windows(endsPart) === windows(events)) assert.deepEqual(counts, { nodes: { first: 300, last: 2 }, orphan_nodes: { first: 0, last: 2560 } }, what);
      else assert.ok(counts.orphan_nodes.last <= 700 && counts.nodes.last !== 2, `${what}: ${JSON.stringify(counts)}`);
    }
  }
});

// The reviewer's other repro: a leaky 0.7.0 session that went to the background, stored in one part before prev was
// kept. Its last window counts, as before; a quit one stored that way does too (its teardown with it), until the
// hour is folded again with the new code or ages out.
test('a session stored in one part before prev was kept keeps its latest window', () => {
  const old = (events, id) => {
    const json = JSON.parse(JSON.stringify(sessionToJSON(foldSessions(events).get(id))));
    for (const n of Object.values(json.nodes)) [delete n.prev, delete n.prevAt];
    return finalizeSession(sessionFromJSON(json));
  };
  const away = old(quitSession('0.0.5', LEAK, { reason: 'background', last: null, id: 's_away' }), 's_away');
  assert.equal(away.level_loads, 8);
  assert.deepEqual(away.node_counts.orphan_nodes, { first: 0, last: 700 });
  assert.deepEqual(old(quitSession('0.0.5', LEAK, { id: 's_quit' }), 's_quit').node_counts.orphan_nodes, { first: 0, last: 2560 });
});

test('hitch fixes on a Godot level name Godot APIs, ordered by the commonest cause', () => {
  const evs = [];
  for (let i = 0; i < 6; i++) {
    const t = T0 + 10_000;
    const extra = [{ type: 'level_start', ts: T0 + 100, level: 'level_1' }, frames('level_1', T0 + 500, smooth), { type: 'level_start', ts: t, level: 'level_2' }];
    extra.push({ type: 'hitch', ts: t + 30, level: 'level_2', duration_ms: 90, causes: ['scene_change'], ctx: { nodes: 300, orphan_nodes: 0, objects: 4000 }, recent: ['level_start'] });
    for (let k = 0; k < 5; k++) {
      const ts = t + 1000 + k * 6000;
      for (let b = 0; b < 4; b++) extra.push({ type: 'custom', ts: ts - 3000 + b * 700, level: 'level_2', name: 'pickup' });
      extra.push({ type: 'custom', ts, level: 'level_2', name: 'powerup' });
      const burst = { nodes: 2800, orphan_nodes: 0, objects: 9000 };
      extra.push({ type: 'hitch', ts: ts + 20, level: 'level_2', duration_ms: 180, ctx: burst, recent: ['powerup', 'pickup'], causes: ['node_spawn', 'script'], nodes_added: 2500 });
      extra.push(frames('level_2', ts, [...Array(250).fill(30), 180], { nodes: 2800, objects: 9000 }));
      extra.push(frames('level_2', ts + 3000, Array(250).fill(16.8), { hitches: 0 }));
    }
    evs.push(...session({ events: extra }));
  }
  const fs = findings(ctxOf(evs));
  const perf = fs.find((f) => f.id === 'perf-level-level_2');
  assert.ok(perf, `findings: ${fs.map((f) => f.id)}`);
  assert.equal(perf.evidence.preceding_events[0].event, 'powerup');
  assert.equal(perf.evidence.correlated_gauges[0].key, 'nodes');
  assert.deepEqual(perf.evidence.hitch_causes, { scene_change: 6, node_spawn: 30, script: 30 });
  const s = perf.suggestion;
  assert.match(s, /^Find the code that runs on `powerup` and drives `nodes`\. If it spawns many nodes, draw them with one MultiMeshInstance2D\/3D/);
  assert.match(s, /instantiate\(\)/);
  assert.match(s, /queue_free\(\)/);
  assert.ok(s.indexOf('add many nodes in one frame') < s.indexOf('long _process()'), 'node_spawn before script');
  assert.ok(s.indexOf('long _process()') < s.indexOf('ResourceLoader.load_threaded_request()'), 'scene_change last: fewest hitches');
  assert.doesNotMatch(s, THREE_JS);
});

test("a Godot level that carries the last level's orphan nodes points at queue_free()", () => {
  // The demo's planted leak: level_2's sparks are taken off screen but never freed, so level_3 carries them.
  const evs = [];
  for (let i = 0; i < 4; i++) {
    evs.push(
      ...session({
        events: [
          { type: 'level_start', ts: T0 + 100, level: 'level_1' },
          frames('level_1', T0 + 500, smooth),
          { type: 'level_start', ts: T0 + 20_000, level: 'level_3' },
          frames('level_3', T0 + 25_000, [...Array(300).fill(16.7), ...Array(60).fill(40)], { orphans: 2500, hitches: 0 }),
        ],
      }),
    );
  }
  const perf = findings(ctxOf(evs)).find((f) => f.id === 'perf-level-level_3');
  assert.ok(perf);
  assert.equal(perf.evidence.carried_over_gauges[0].key, 'orphan_nodes');
  assert.match(perf.summary, /`orphan_nodes` sits at 2,500 for this whole level vs 0 on level_1/);
  assert.match(perf.suggestion, /`orphan_nodes` counts nodes taken out of the tree but never freed: call queue_free\(\)/);
  assert.doesNotMatch(perf.suggestion, THREE_JS);
});

test('Godot device-gap, slow-start and error findings give Godot advice', () => {
  const evs = [];
  const err = (ts) => ({ type: 'error', ts, kind: 'script', message: "Invalid call. Nonexistent function 'collect' in base 'Nil'.", fingerprint: 'gd1', fn: '_on_bonus', source: 'res://demo/demo.gd', line: 88, level: 'level_1' });
  for (let i = 0; i < 3; i++) {
    evs.push(...session({ tier: 'low', events: [{ type: 'load', ts: T0 + 50, ttff_ms: 9000 }, { type: 'level_start', ts: T0 + 100, level: 'level_1' }, frames('level_1', T0 + 500, Array(400).fill(40)), err(T0 + 600)] }));
    evs.push(...session({ tier: 'high', events: [{ type: 'load', ts: T0 + 50, ttff_ms: 2000 }, { type: 'level_start', ts: T0 + 100, level: 'level_1' }, frames('level_1', T0 + 500, smooth)] }));
  }
  const fs = findings(ctxOf(evs));

  const gap = fs.find((f) => f.id === 'device-gap-low-tier');
  assert.ok(gap, `findings: ${fs.map((f) => f.id)}`);
  assert.match(gap.suggestion, /Viewport\.scaling_3d_scale/);
  assert.match(gap.suggestion, /WorldEnvironment/);
  assert.doesNotMatch(gap.suggestion, THREE_JS);

  const slow = fs.find((f) => f.id === 'load-ttff');
  assert.ok(slow);
  assert.doesNotMatch(slow.summary, /Web portals/);
  assert.match(slow.suggestion, /ResourceLoader\.load_threaded_request\(\)/);
  assert.match(slow.suggestion, /Shader Baker/);
  assert.match(slow.suggestion, /fresh install on a real device with user:\/\/shader_cache wiped/);
  assert.doesNotMatch(slow.suggestion, THREE_JS);
  assert.doesNotMatch(slow.suggestion, /Draco|Meshopt|Basis/);

  const error = fs.find((f) => f.id === 'error-gd1');
  assert.ok(error);
  assert.match(error.suggestion, /^Start at _on_bonus \(res:\/\/demo\/demo\.gd:88\)\./);
  assert.match(error.suggestion, /is_instance_valid\(\)/);
  assert.doesNotMatch(error.suggestion, /undefined/);
});

test("Godot's own crash, sent on the next launch, crashes its session and gets native-crash advice", () => {
  // As the SDK sends it in anonymous mode (SPEC §5): the session's start again, continued, then the crash and its end.
  const crash = (id, message, fn, fingerprint) =>
    session({
      id,
      events: [
        { type: 'level_start', ts: T0 + 100, level: 'level_2' },
        { type: 'error', ts: T0 + 4000, kind: 'crash', message, fn, source: fn ? 'waves.gd' : null, line: fn ? 88 : null, fingerprint, level: 'level_2', recent: ['level_start', 'powerup'] },
        { type: 'session_end', ts: T0 + 4000, reason: 'crash', level: 'level_2' },
      ],
    }).map((e) => (e.type === 'session_start' ? { ...e, continued: true, session_type: 'user' } : e));
  const evs = [
    ...crash('s_h1', 'Program crashed with signal 11', '_spawn_wave', 'gdc1'),
    ...crash('s_h2', 'Program crashed with signal 11', '_spawn_wave', 'gdc1'),
    ...crash('s_q1', 'The game stopped without closing', null, 'gdc2'),
    ...crash('s_q2', 'The game stopped without closing', null, 'gdc2'),
    ...session({ id: 's_ok', events: [{ type: 'session_end', ts: T0 + 60_000, reason: 'quit' }] }),
  ];
  const ctx = ctxOf(evs);
  for (const id of ['s_h1', 's_q1']) assert.equal(ctx.sessions.get(id).crashed, true, id);
  assert.equal(ctx.sessions.get('s_ok').crashed, false);
  const fs = findings(ctx);
  const handler = fs.find((f) => f.id === 'error-gdc1');
  const quiet = fs.find((f) => f.id === 'error-gdc2');
  assert.ok(handler && quiet, `findings: ${fs.map((f) => f.id)}`);
  assert.equal(handler.severity, 'high');
  assert.match(handler.summary, /Godot itself stopped — found on the next launch/);
  assert.match(handler.suggestion, /^Start at _spawn_wave \(waves\.gd:88\), the script function running when Godot's crash handler spoke\./);
  assert.match(handler.suggestion, /GDExtensions.*debug export/);
  assert.doesNotMatch(handler.suggestion, /get_node\(\) path|written down as it died/);
  assert.match(quiet.suggestion, /^The error fires during play, on the path triggered by level_start\./);
  assert.match(quiet.suggestion, /a release build's crash, or the game killed/);
});

test('browser sessions keep their three.js findings, also next to Godot sessions', () => {
  const evs = [];
  const browserFrames = (level, ts, values, geometries) => {
    const f = frames(level, ts, values);
    for (const k of ['nodes', 'orphan_nodes', 'objects', 'ctx']) delete f[k];
    return { ...f, geometries };
  };
  for (let i = 0; i < 3; i++) {
    evs.push(
      ...session({
        sdk: BROWSER,
        tier: 'low',
        events: [
          { type: 'load', ts: T0 + 50, ttff_ms: 9000 },
          ...[0, 1, 2].flatMap((n) => [{ type: 'level_start', ts: T0 + 100 + n * 10_000, level: `level-${n + 1}` }, browserFrames(`level-${n + 1}`, T0 + 5000 + n * 10_000, Array(400).fill(40), 100 + n * 200)]),
        ],
      }),
    );
  }
  // Smooth high-tier Godot sessions in the same service (three: the gap's reference needs as many) don't turn the
  // low-tier (browser) advice into Godot advice.
  for (let i = 0; i < 3; i++) evs.push(...session({ tier: 'high', events: [{ type: 'level_start', ts: T0 + 100, level: 'level-1' }, frames('level-1', T0 + 500, smooth)] }));
  const fs = findings(ctxOf(evs));
  const leak = fs.find((f) => f.id === 'leak-geometries-1.0.0');
  assert.ok(leak, `findings: ${fs.map((f) => f.id)}`);
  assert.equal(leak.suggestion, 'When unloading a level, call geometry.dispose(), material.dispose() and texture.dispose() for everything you remove (scene.remove() alone does not free GPU memory). Share one geometry/material across identical tiles instead of creating one per mesh.');
  assert.ok(!fs.some((f) => f.id.startsWith('leak-orphan-nodes')));
  assert.equal(fs.find((f) => f.id === 'device-gap-low-tier').suggestion, 'Add a quality tier: cap devicePixelRatio at 1.5, disable shadows/post-processing and halve particle counts when gpu_tier is low or p95 stays above budget for 5s.');
  const slow = fs.find((f) => f.id === 'load-ttff');
  assert.equal(slow.summary, '100% of sessions waited more than 4s for the first frame (median 9.0s). Web portals expect gameplay within ~20s and every extra second costs conversion-to-play.');
  assert.equal(slow.suggestion, 'Lazy-load non-first-level assets, compress textures (KTX2/Basis) and meshes (Draco/Meshopt), and warm shaders with renderer.compileAsync before the first frame.');
  assert.match(fs.find((f) => f.id === 'perf-level-level-2').suggestion, /^Profile level-2 with the overlay open/);
});
