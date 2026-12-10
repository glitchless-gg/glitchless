// What the server needs to get right for the Godot SDK (godot/addons/glitchless).
//
// The SDK ships its own port of the frame-time sketch (sketch.gd).
// The server merges sketches bucket by bucket, so the GDScript port must put every value in the
// same bucket as packages/sdk/src/sketch.js. The fixture holds frame times and the sketch Godot
// made of them; regenerate it with:
//   godot --headless --path godot --script res://test/sketch_fixture.gd
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Sketch } from '../../packages/sdk/src/sketch.js';
import { buildContext, performance, overview, errorIssues, heatmap } from '../src/analytics.js';
import { findings } from '../src/findings.js';
import { foldSessions, mergeSession, finalizeSession, sessionToJSON, sessionFromJSON } from '../src/session-state.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../godot/test/fixtures/sketch.json', import.meta.url), 'utf8'));
const gd = fixture.sketch;

test('the GDScript sketch buckets every frame time like the JavaScript sketch', () => {
  const js = new Sketch();
  fixture.values.forEach((v) => js.add(v));
  const mine = js.toJSON();
  assert.deepEqual(gd.b, mine.b);
  assert.equal(gd.n, mine.n);
  assert.equal(gd.z, mine.z);
  assert.equal(gd.mn, mine.mn);
  assert.equal(gd.mx, mine.mx);
  assert.ok(Math.abs(gd.s - mine.s) < 0.2, `sum ${gd.s} vs ${mine.s}`);
});

test('quantiles read from the GDScript sketch match what Godot computed', () => {
  const s = Sketch.from(gd);
  for (const [q, v] of Object.entries(fixture.quantiles)) assert.equal(s.quantile(Number(q)), v, `q${q}`);
  assert.equal(s.fractionAbove(19.17), fixture.fraction_above_19_17);
});

test('the server merges Godot frame windows with browser ones', () => {
  const browser = new Sketch();
  for (let i = 0; i < 500; i++) browser.add(16.7 + (i % 7) * 0.1);
  const T0 = 1_760_000_000_000;
  const base = (sdk, session_id) => ({ service: 'mixed', env: 'prod', version: '1.0.0', session_id, player_id: session_id, sdk });
  const events = [
    { type: 'session_start', ts: T0, level: null, device: { browser: 'Godot', gpu_tier: 'mid' }, ...base('glitchless-godot/0.1.0', 's_gd') },
    { type: 'frame_window', ts: T0 + 1000, level: 'l1', frames: gd.n, duration_s: 30, budget_ms: 16.67, ft: gd, hitches: 0, ...base('glitchless-godot/0.1.0', 's_gd') },
    { type: 'session_start', ts: T0, level: null, device: { browser: 'Chrome', gpu_tier: 'mid' }, ...base('glitchless-browser/0.1.0', 's_js') },
    { type: 'frame_window', ts: T0 + 1000, level: 'l1', frames: 500, duration_s: 8, budget_ms: 16.67, ft: browser.toJSON(), hitches: 0, ...base('glitchless-browser/0.1.0', 's_js') },
  ];
  const ctx = buildContext(events, { service: 'mixed', from: T0 - 1000, to: T0 + 3600e3, type: 'all' });
  const perf = performance(ctx);
  const union = Sketch.from(gd).merge(browser.toJSON());
  assert.equal(perf.kpis.frame_p95, Math.round(union.quantile(0.95) * 100) / 100);
  assert.equal(perf.by_level[0].frames, gd.n + 500);
  assert.deepEqual(perf.by_browser.map((b) => b.key).sort(), ['Chrome', 'Godot']);
});

const T1 = 1_760_000_000_000;
const ctxOf = (events) => buildContext(events, { service: 'gd', from: T1 - 1000, to: T1 + 3600e3, type: 'all' });
const godotSession = (id, events) =>
  [{ type: 'session_start', ts: T1, device: { browser: 'Godot', gpu_tier: 'mid' } }, ...events].map((e) => ({ level: null, ...e, service: 'gd', env: 'prod', version: '1.0.0', session_id: id, player_id: id }));

test('a GDScript runtime error counts as unhandled, like an uncaught JS exception', () => {
  const err = { type: 'error', ts: T1 + 1000, kind: 'script', message: "Cannot call method 'queue_free' on a null value.", fingerprint: 'g1', fn: '_play_event' };
  const crashed = godotSession('s_a', [err, { type: 'session_end', ts: T1 + 3000, reason: 'background' }]);
  const survived = godotSession('s_b', [{ ...err, kind: 'push_error', fingerprint: 'g2' }, { type: 'session_end', ts: T1 + 3000, reason: 'background' }]);
  const ctx = ctxOf([...crashed, ...survived]);
  assert.equal(overview(ctx).kpis.crash_free_pct, 50);
  const issues = errorIssues(ctx);
  assert.equal(issues.find((i) => i.kind === 'script').fatal, true);
  assert.equal(issues.find((i) => i.kind === 'push_error').fatal, false);
});

test('deaths sent without coordinates (anonymous mode) count but are never placed on the map', () => {
  const events = [];
  for (let i = 0; i < 12; i++) events.push({ type: 'level_start', ts: T1 + i * 100, level: 'l1' }, { type: 'death', ts: T1 + i * 100 + 50, level: 'l1', cause: 'fell' });
  const ctx = ctxOf(godotSession('s_c', events));
  assert.equal(overview(ctx).kpis.deaths, 12);
  assert.equal(heatmap(ctx, 'l1', []).deaths.length, 0);
  assert.ok(!findings(ctx).some((f) => f.category === 'design'), 'no hotspot at x=0 from unplaced deaths');
});

// On macOS (Metal), Godot 4.7 stalls once as a game starts, with or without the addon: one frame of about a second,
// 1 to 4 s after the scene is ready, never again in the run (OpenGL has none). The addon's first batch goes 2 s after
// init, so the stall lands in the first or second frame window, and a developer's first few seconds of checking
// ended inside it. A frozen frame while the game starts up is a slow start, not a crash (§4).
const frozenWindow = (ts, { frames = 66, ms = 6.9, frozenMs = 1006.6, duration_s = 1.45 } = {}) => {
  const sk = new Sketch();
  for (let i = 1; i < frames; i++) sk.add(ms);
  sk.add(frozenMs);
  return { type: 'frame_window', ts, frames, duration_s, budget_ms: 8.33, ft: sk.toJSON(), ft_max: frozenMs, hitches: 1, frozen: 1 };
};
const calmWindow = (ts, { frames = 267, duration_s = 2.26 } = {}) => {
  const sk = new Sketch();
  for (let i = 0; i < frames; i++) sk.add(8.4);
  return { type: 'frame_window', ts, frames, duration_s, budget_ms: 8.33, ft: sk.toJSON(), ft_max: 22.6, hitches: 0, frozen: 0 };
};
const quit = (ts) => ({ type: 'session_end', ts, reason: 'quit', duration_s: Math.round((ts - T1) / 100) / 10 });

test('a short session that quits after a freeze in its first seconds did not crash', () => {
  // The case as reported: the session's only window holds the freeze.
  const only = godotSession('s_only', [frozenWindow(T1 + 13, { frames: 300, duration_s: 2.9 }), quit(T1 + 3000)]);
  // As captured from a blank scene on an M3 Max (Metal, Forward+): the stall is in the second window, the last.
  const captured = godotSession('s_captured', [
    calmWindow(T1 + 13),
    frozenWindow(T1 + 2274),
    { type: 'hitch', ts: T1 + 3285, duration_ms: 1006.6, frozen: true, causes: ['gpu_or_os', 'frozen'] },
    quit(T1 + 3728),
  ]);
  // The developer closing the window instead of a timed quit.
  const closed = godotSession('s_closed', [calmWindow(T1 + 13), frozenWindow(T1 + 2274), { type: 'session_end', ts: T1 + 3800, reason: 'close' }]);
  const ctx = ctxOf([...only, ...captured, ...closed]);
  for (const id of ['s_only', 's_captured', 's_closed']) assert.equal(ctx.sessions.get(id).crashed, false, id);
  assert.equal(overview(ctx).kpis.crash_free_pct, 100);
});

test('a session that ends inside a frozen frame after its first seconds still crashed', () => {
  const late = godotSession('s_late', [calmWindow(T1 + 13), calmWindow(T1 + 2274, { frames: 600, duration_s: 5 }), ...Array.from({ length: 6 }, (_, i) => calmWindow(T1 + 7274 + i * 5000, { frames: 600, duration_s: 5 })), frozenWindow(T1 + 37_274), { type: 'session_end', ts: T1 + 38_800, reason: 'close' }]);
  // The startup stall is no excuse for an unhandled error right before the end, either.
  const broke = godotSession('s_broke', [calmWindow(T1 + 13), frozenWindow(T1 + 2274), { type: 'error', ts: T1 + 3300, kind: 'script', message: 'Invalid call.', fingerprint: 'g9', fn: '_ready' }, quit(T1 + 3728)]);
  const ctx = ctxOf([...late, ...broke]);
  assert.equal(ctx.sessions.get('s_late').crashed, true, 'a frozen frame 37 s in, then the window closed');
  assert.equal(ctx.sessions.get('s_broke').crashed, true);
});

test('a long hang while the game starts up, or a session read without its start, still crashed', () => {
  // A 30 s hang 8 s in: the game failing to start, which the player waited out and closed.
  const hung = godotSession('s_hung', [calmWindow(T1 + 13), frozenWindow(T1 + 5000, { frozenMs: 30_000, duration_s: 31 }), quit(T1 + 37_000)]);
  // A session that began before the range read: no session_start, so nothing says the freeze came at startup.
  const partial = godotSession('s_partial', [calmWindow(T1 + 7_200_000), frozenWindow(T1 + 7_205_000), quit(T1 + 7_207_000)]).slice(1);
  const ctx = buildContext([...hung, ...partial], { service: 'gd', from: T1 - 1000, to: T1 + 7_300_000, type: 'all' });
  assert.equal(ctx.sessions.get('s_hung').crashed, true, 'a 30 s startup hang');
  assert.equal(ctx.sessions.get('s_partial').crashed, true, 'no session_start');
});

test('the startup freeze reads the same from a store that kept the session in two parts', () => {
  const events = godotSession('s_parts', [calmWindow(T1 + 13), frozenWindow(T1 + 2274), quit(T1 + 3728)]);
  const [a] = foldSessions(events.slice(0, 2)).values();
  const [b] = foldSessions(events.slice(2)).values();
  const merged = finalizeSession(mergeSession(sessionFromJSON(sessionToJSON(b)), sessionFromJSON(sessionToJSON(a))));
  assert.equal(merged.crashed, false);
});
