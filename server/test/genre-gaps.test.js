// Rules that held for the platformer the server was built around and broke on other genres: a frozen
// frame or a played-through error counted as a crash, endless games full of "rage quits", walls without
// deaths, texture leaks, top-down hotspots read as side views, rage quits matched to the wrong event, and
// gauges that only ever climb.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sketch } from '../../packages/sdk/src/sketch.js';
import { buildContext, overview, funnel, deathHotspots, performance, gaugeClimbs, heatmap, customEvents } from '../src/analytics.js';
import { findings } from '../src/findings.js';
import { foldSessions, mergeSession, finalizeSession, sessionToJSON, sessionFromJSON } from '../src/session-state.js';

const T0 = 1_760_000_000_000;
let seq = 0;

function session({ id = `g_${++seq}`, version = '1.0.0', engine, events = [] }) {
  const base = { service: 'test', env: 'prod', version, session_id: id, player_id: `p_${id}`, sdk: 'glitchless-browser/0.2.2' };
  return [{ type: 'session_start', ts: T0, ...(engine ? { engine } : {}), device: { gpu_tier: 'mid', browser: 'Chrome' } }, ...events].map((e) => ({ level: null, ...e, ...base }));
}

function frames(level, ts, extra = {}) {
  const sk = new Sketch();
  for (let i = 0; i < 300; i++) sk.add(16.6);
  return { type: 'frame_window', ts, level, duration_s: 5, frames: 300, budget_ms: 16.67, ft: sk.toJSON(), hitches: 0, ...extra };
}

const ctxOf = (events) => buildContext(events, { service: 'test', from: T0 - 1000, to: T0 + 3600e3, type: 'all' });
const end = (ts) => ({ type: 'session_end', ts, reason: 'pagehide' });
const err = (ts) => ({ type: 'error', ts, kind: 'js', message: 'TypeError: boom', fingerprint: 'f1', fn: 'spawn' });

test('a frozen frame the game recovers from is not a crash; one the session ends inside is', () => {
  const recovered = session({ events: [{ type: 'level_start', ts: T0 + 1000, level: 'l1' }, frames('l1', T0 + 6000, { frozen: 1 }), frames('l1', T0 + 11_000), end(T0 + 60_000)] });
  const froze = session({ events: [{ type: 'level_start', ts: T0 + 1000, level: 'l1' }, frames('l1', T0 + 6000), frames('l1', T0 + 11_000, { frozen: 1 }), end(T0 + 12_000)] });
  assert.equal(overview(ctxOf(recovered)).kpis.crash_free_pct, 100);
  assert.equal(overview(ctxOf(froze)).kpis.crash_free_pct, 0);
});

// No frames are timed in a background tab or without focus, so the last window a session sent can be from long before
// its end (glitchless-gg/glitchless#1). Every trace here is a minute in, past the startup excuse.
const FREEZE = T0 + 60_000; // its window begins; it closes 5 s later
const frozeThen = (...events) => [{ type: 'level_start', ts: T0 + 1000, level: 'l1' }, frames('l1', T0 + 55_000), frames('l1', FREEZE, { frozen: 1, hitches: 1 }), ...events];
const tag = (ts, name = 'tag') => ({ type: 'custom', ts, name });
const crashedOf = (events) => [...ctxOf(session({ events })).sessions.values()][0].crashed;

test('a freeze in the last window is not a crash when the session went on after it', () => {
  // As reported: something the game sent 15 s after the window closed, and the page closed cleanly 5 s later.
  assert.equal(crashedOf(frozeThen(tag(FREEZE + 20_000), end(FREEZE + 25_000))), false);
  // The page closed 20 s after the window, with nothing in between: a tab left in the background.
  assert.equal(crashedOf(frozeThen(end(FREEZE + 25_000))), false);
  // Played on without focus, then closed within 10 s of the window.
  assert.equal(crashedOf(frozeThen(tag(FREEZE + 8000), end(FREEZE + 9000))), false);
  assert.equal(crashedOf(frozeThen({ type: 'level_complete', ts: FREEZE + 8000, level: 'l1' }, end(FREEZE + 9000))), false);

  // It stays in the performance numbers.
  const ctx = ctxOf(session({ events: frozeThen(end(FREEZE + 25_000)) }));
  const [s] = ctx.sessions.values();
  assert.deepEqual([s.frozen, s.hitches], [1, 1]);
  assert.equal(overview(ctx).kpis.crash_free_pct, 100);
});

test('a player who leaves a frozen game still counts as a crash', () => {
  assert.equal(crashedOf(frozeThen(end(FREEZE + 5000))), true, 'as the window closes');
  assert.equal(crashedOf(frozeThen(end(FREEZE + 15_000))), true, '10 s after it closed');
  assert.equal(crashedOf(frozeThen(end(FREEZE + 15_001))), false, 'and no longer');
  assert.equal(crashedOf(frozeThen(tag(FREEZE + 6000), end(FREEZE + 7000))), true, 'play 1 s after it closed');
  assert.equal(crashedOf(frozeThen(tag(FREEZE + 6001), end(FREEZE + 7000))), false, 'and later');
  assert.equal(crashedOf(frozeThen(end(FREEZE + 7000), tag(FREEZE + 9000))), true, 'play logged after the end');
  assert.equal(crashedOf(frozeThen(tag(FREEZE + 1000), end(FREEZE + 5100))), true, 'play inside the window can be from before the freeze');
  assert.equal(crashedOf(frozeThen(tag(FREEZE + 5020, 'session_summary'), end(FREEZE + 5040))), true, "the game's goodbye, just after the SDK closed the window");
  assert.equal(crashedOf(frozeThen(tag(FREEZE + 8000, 'rage_input'), { type: 'level_abandon', ts: FREEZE + 9000, level: 'l1', reason: 'pagehide' }, end(FREEZE + 9000))), true, "the SDK's own events are not play");
  // The window is as long as its freeze: 30 s of hang count from when it closed, not from when it began.
  const hang = [frames('l1', T0 + 55_000), frames('l1', FREEZE, { frozen: 1, duration_s: 31 })];
  assert.equal(crashedOf([...hang, end(FREEZE + 32_000)]), true, 'a 30 s hang');
  for (const duration_s of [undefined, null, 0, -5, '5']) {
    assert.equal(crashedOf([frames('l1', FREEZE, { frozen: 1, duration_s }), tag(FREEZE + 8000), end(FREEZE + 25_000)]), true, `a window that doesn't say how long it was (${duration_s})`);
  }
});

test("a Roblox player's game that died after a freeze still counts: the server ends the session later, and plays on", () => {
  const roblox = (...tail) => session({ events: frozeThen(...tail) }).map((e) => ({ ...e, sdk: 'glitchless-roblox/0.4.0' }));
  for (const tail of [[end(FREEZE + 20_000)], [{ type: 'death', ts: FREEZE + 8000, level: 'l1', cause: 'fell' }, end(FREEZE + 13_000)], [tag(FREEZE + 8000, 'round_over'), end(FREEZE + 13_000)]]) {
    assert.equal([...ctxOf(roblox(...tail)).sessions.values()][0].crashed, true);
  }
});

test('a freeze the game came back from hides no other crash', () => {
  const stop = (kind, ts) => ({ type: 'error', ts, kind, message: 'boom', fingerprint: 'f2' });
  assert.equal(crashedOf(frozeThen(stop('webgl_context_lost', FREEZE + 7000), end(FREEZE + 25_000))), true, 'the context was lost');
  assert.equal(crashedOf(frozeThen(stop('game_loop_stopped', FREEZE + 7000), tag(FREEZE + 8000), end(FREEZE + 25_000))), true, 'the game stopped');
  assert.equal(crashedOf(frozeThen(stop('crash', FREEZE + 25_000), end(FREEZE + 25_000))), true, 'written down as it died');
  assert.equal(crashedOf(frozeThen(tag(FREEZE + 20_000), err(FREEZE + 22_000), end(FREEZE + 25_000))), true, 'an unhandled error right before the end');
});

test('a freeze reads the same from a store that kept the session in parts, and as it did from one stored before', () => {
  const stored = (events, strip) => {
    const o = JSON.parse(JSON.stringify(sessionToJSON([...foldSessions(events).values()][0])));
    if (strip) delete o.fwEnd;
    return sessionFromJSON(o);
  };
  const crashedIn = (...parts) => finalizeSession(parts.reduce((a, b) => mergeSession(a, b))).crashed;
  for (const [tail, crashed] of [[[end(FREEZE + 25_000)], false], [[tag(FREEZE + 8000), end(FREEZE + 9000)], false], [[end(FREEZE + 6000)], true]]) {
    const events = session({ events: frozeThen(...tail) });
    const cut = events.length - tail.length; // the window in one part, what came after it in the other
    const [first, rest] = [events.slice(0, cut), events.slice(cut)];
    assert.equal(crashedIn(stored(events)), crashed);
    assert.equal(crashedIn(stored(first), stored(rest)), crashed);
    assert.equal(crashedIn(stored(rest), stored(first)), crashed, 'in either order');
    assert.equal(crashedIn(stored(events, true)), true, 'a state without the time its window closed');
  }
  // A window from a part stored before takes no closing time from an earlier window's part.
  const events = session({ events: frozeThen(end(FREEZE + 25_000)) });
  const at = events.findIndex((e) => e.ts === FREEZE);
  assert.equal(crashedIn(stored(events.slice(0, at)), stored(events.slice(at), true)), true);
  // Nor from a merge by code that moved the window and left the closing time (a lake rolled back, then forward).
  const left = stored(session({ events: frozeThen(end(FREEZE + 5000)) }));
  left.fwEnd = [T0 + 1000, T0 + 6000];
  assert.equal(finalizeSession(left).crashed, true);
});

// A hitch event says when its frozen frame ended, so play is measured from the freeze when every frozen frame of the
// last window has one. The window runs from FREEZE to FREEZE + 5000, and its freeze ended at FREEZE + 900.
const froze = (ts, extra = {}) => ({ type: 'hitch', ts, level: 'l1', duration_ms: 900, frozen: true, causes: ['frozen'], ...extra });
const frozeInside = (...events) => frozeThen(froze(FREEZE + 900), ...events);
const complete = (ts) => ({ type: 'level_complete', ts, level: 'l1' });

test('a freeze the game was played on from in the same window is not a crash', () => {
  const closes = end(FREEZE + 5000);
  assert.equal(crashedOf(frozeInside(complete(FREEZE + 3900), closes)), false, 'a load freeze, 3 s of play, the level completed, the page closed');
  assert.equal(crashedOf(frozeInside(complete(FREEZE + 4990), closes)), false, 'completed right before the page closed');
  assert.equal(crashedOf(frozeInside({ type: 'level_start', ts: FREEZE + 4990, level: 'l2' }, closes)), false, 'the next level started');
  assert.equal(crashedOf(frozeInside(complete(FREEZE + 5500), end(FREEZE + 5600))), false, 'completed as the window had just closed');
  assert.equal(crashedOf(frozeThen(froze(FREEZE + 900, { frozen: 1 }), complete(FREEZE + 3900), closes)), false, 'a client that sends 1 for true');
  assert.equal(crashedOf(frozeInside({ type: 'death', ts: FREEZE + 3000, level: 'l1', cause: 'fell' }, closes)), false, 'a death');
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 3000), closes)), false, "the game's own event");
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 3000), tag(FREEZE + 4990, 'session_summary'), tag(FREEZE + 5020, 'goodbye'), end(FREEZE + 5040))), false, 'play, then the goodbye');
  assert.equal(crashedOf(frozeInside(...Array.from({ length: 20 }, (_, i) => tag(FREEZE + 1000 + i * 200, 'shot')), closes)), false, 'play up to the end');
  const counts = (first_ts) => ({ type: 'counts', ts: FREEZE, level: 'l1', duration_s: 5, dropped: 0, counts: [{ name: 'shot', attrs: {}, n: 12, first_ts }] });
  assert.equal(crashedOf(frozeInside(counts(FREEZE + 2500), closes)), false, 'a counter first counted after the freeze');
  assert.equal(crashedOf(frozeInside(counts(FREEZE + 100), closes)), true, 'one first counted before it');
  const many = [frames('l1', FREEZE, { frozen: 3, hitches: 3 }), froze(FREEZE + 2600, { duration_ms: 950 }), froze(FREEZE + 900), froze(FREEZE + 1750, { duration_ms: 800 })];
  assert.equal(crashedOf([...many, tag(FREEZE + 3700), closes]), false, 'three freezes, and play after the last');
});

test('a freeze with nothing played since is still a crash, its time known or not', () => {
  const closes = end(FREEZE + 5000);
  assert.equal(crashedOf(frozeInside(closes)), true, 'nothing played');
  assert.equal(crashedOf(frozeInside(end(FREEZE + 15_000))), true, '10 s after the window closed');
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 500), closes)), true, 'play before the freeze');
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 1900), closes)), true, 'play 1 s after it');
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 1901), closes)), false, 'and later');
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 3999), closes)), false, 'play over 1 s before the end');
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 4000), closes)), true, 'and sooner: a goodbye');
  // Whatever second of the clock they fall in, a play right after doesn't hide the one that counts.
  for (let by = 0; by < 1000; by += 50) assert.equal(crashedOf(frozeThen(froze(FREEZE + 900), tag(FREEZE + 3000 + by), tag(FREEZE + 3900 + by), closes)), false, `play at ${3000 + by} and ${3900 + by} ms`);
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 4990, 'session_summary'), closes)), true, 'a goodbye just before the window closed');
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 5020, 'session_summary'), end(FREEZE + 5040))), true, 'and just after');
  assert.equal(crashedOf(frozeInside(tag(FREEZE + 4990, 'paused'), end(FREEZE + 9000))), true, 'the page hidden, then closed');
  assert.equal(crashedOf(frozeInside({ type: 'level_fail', ts: FREEZE + 4990, level: 'l1', cause: 'quit' }, closes)), true, 'a level torn down as the game closes');
  assert.equal(crashedOf(frozeInside(end(FREEZE + 4000), complete(FREEZE + 4010))), true, 'a level completed after the end');
  for (const name of ['rage_input', 'webgpu_device_restored']) assert.equal(crashedOf(frozeInside(tag(FREEZE + 3000, name), closes)), true, `the SDK's own ${name}`);

  // Two freezes in the window, play only between them.
  const twice = (...hitches) => [frames('l1', FREEZE, { frozen: 2, hitches: 2 }), ...hitches, tag(FREEZE + 2500), closes];
  assert.equal(crashedOf(twice(froze(FREEZE + 900), froze(FREEZE + 4500))), true, 'frozen again after the play');
  // A frozen frame without a hitch event could be the last one: the window's close is all there is to go by.
  assert.equal(crashedOf(twice(froze(FREEZE + 900))), true, 'one of two freezes has no hitch');
  assert.equal(crashedOf(twice(froze(FREEZE + 900), froze(FREEZE + 1000, { frozen: false, duration_ms: 80 }))), true, 'a short hitch is no freeze');
  assert.equal(crashedOf([froze(T0 + 59_000), ...twice(froze(FREEZE + 900))]), true, 'nor one from the window before');
  // A freeze that runs past the 5 s closes its window, and the next one begins the same millisecond.
  const before = [frames('l1', T0 + 55_000, { frozen: 1, hitches: 1 }), froze(FREEZE), frames('l1', FREEZE, { frozen: 1, hitches: 1 })];
  assert.equal(crashedOf([...before, tag(FREEZE + 3000), closes]), true, 'nor one that ended as this window began');
  assert.equal(crashedOf([...before, froze(FREEZE + 900), tag(FREEZE + 3000), closes]), false, 'which hides nothing when this one has its own');
  const four = [frames('l1', FREEZE, { frozen: 4, hitches: 4 }), froze(FREEZE + 800), froze(FREEZE + 1600), froze(FREEZE + 2400)];
  assert.equal(crashedOf([...four, tag(FREEZE + 3500), closes]), true, 'four freezes, the three longest sent');
  assert.equal(crashedOf([frames('l1', FREEZE, { frozen: 1, duration_s: undefined }), froze(FREEZE + 900), tag(FREEZE + 3000), closes]), true, "a window that doesn't say how long it was");
  const roblox = session({ events: frozeInside(complete(FREEZE + 3900), closes) }).map((e) => ({ ...e, sdk: 'glitchless-roblox/0.4.0' }));
  assert.equal([...ctxOf(roblox).sessions.values()][0].crashed, true, 'Roblox keeps its rule');
});

test('play since a freeze reads the same from any parts, and an older merge can only leave the rule as it was', () => {
  const part = (events, strip = []) => {
    const o = JSON.parse(JSON.stringify(sessionToJSON([...foldSessions(events).values()][0])));
    for (const k of strip) delete o[k];
    return sessionFromJSON(o);
  };
  const crashedIn = (parts, merge = mergeSession) => finalizeSession(parts.reduce((a, b) => merge(a, b))).crashed;
  const window = (frozen) => frames('l1', FREEZE, { frozen, hitches: frozen });
  const [goodbye, closes] = [tag(FREEZE + 4990, 'session_summary'), end(FREEZE + 5000)];
  const shots = Array.from({ length: 12 }, (_, i) => tag(FREEZE + 1000 + i * 330, 'shot'));
  for (const [events, crashed] of [
    [[window(1), froze(FREEZE + 900), tag(FREEZE + 3000), goodbye, closes], false],
    [[window(1), froze(FREEZE + 900), ...shots, goodbye, closes], false],
    [[window(1), froze(FREEZE + 900), goodbye, closes], true],
    [[window(2), froze(FREEZE + 900), froze(FREEZE + 4500), tag(FREEZE + 3000), closes], true],
    [[frames('l1', T0 + 55_000, { frozen: 1 }), froze(T0 + 57_000), window(1), froze(FREEZE + 900), tag(FREEZE + 3000), closes], false],
    [[frames('l1', T0 + 55_000, { frozen: 1 }), froze(T0 + 57_000), window(1), tag(FREEZE + 3000), closes], true],
  ]) {
    const all = session({ events });
    assert.equal(crashedIn([part(all)]), crashed);
    for (let cut = 1; cut < all.length; cut++) {
      assert.equal(crashedIn([part(all.slice(0, cut)), part(all.slice(cut))]), crashed, `cut at ${cut}`);
      assert.equal(crashedIn([part(all.slice(cut)), part(all.slice(0, cut))]), crashed, `cut at ${cut}, the later part first`);
    }
    const each = all.map((e) => part([e]));
    const whole = part(all);
    for (const order of [each, [...each].reverse(), [...each.filter((_, i) => i % 2), ...each.filter((_, i) => !(i % 2))]]) {
      const merged = order.map((s) => sessionFromJSON(JSON.parse(JSON.stringify(sessionToJSON(s))))).reduce((a, b) => mergeSession(a, b));
      assert.deepEqual([merged.freezes, merged.plays, merged.fwEnd], [whole.freezes, whole.plays, whole.fwEnd], 'the same state from every order');
      assert.equal(finalizeSession(merged).crashed, crashed);
    }
  }

  // A state stored before any of it was kept reads as it did, and so does one with a part stored then.
  const all = session({ events: [window(1), froze(FREEZE + 900), tag(FREEZE + 3000), closes] });
  assert.equal(crashedIn([part(all, ['freezes'])]), true);
  assert.equal(crashedIn([part(all, ['plays'])]), true);
  const before = part(all);
  before.fwEnd = before.fwEnd.slice(0, 2);
  assert.equal(finalizeSession(before).crashed, true, 'a window that kept no count of its frozen frames');

  // Code that doesn't know the new fields (a lake rolled back) keeps the first part's and drops the second's.
  const older = (a, b) => {
    const { freezes, plays } = a;
    return Object.assign(mergeSession(a, b), { freezes, plays });
  };
  const again = session({ events: [window(2), froze(FREEZE + 900), tag(FREEZE + 3000), froze(FREEZE + 4500), closes] });
  const next = session({ events: [frames('l1', T0 + 55_000, { frozen: 1 }), froze(T0 + 57_000), tag(T0 + 59_000), window(1), froze(FREEZE + 4500), closes] });
  for (const events of [again, next]) {
    for (let cut = 1; cut < events.length; cut++) {
      for (const parts of [[events.slice(0, cut), events.slice(cut)], [events.slice(cut), events.slice(0, cut)]]) {
        assert.equal(crashedIn(parts.map((p) => part(p)), older), true, `an older merge, cut at ${cut}`);
      }
    }
  }
});

// A session ends in a hang the SDK never reports: a long frame counts once a normal one follows it. Frames drawn for
// `drawn` seconds of a window of `s`, its one freeze at FREEZE + 900.
const hung = (s, drawn, ...events) => {
  const sk = new Sketch();
  for (let i = 0; i < Math.round((drawn * 1000 - 900) / 16.6); i++) sk.add(16.6);
  sk.add(900);
  return [frames('l1', FREEZE, { duration_s: s, ft: sk.toJSON(), frozen: 1, hitches: 1 }), froze(FREEZE + 900), ...events];
};

test('a game that froze, was played on and then hung until the player left is still a crash', () => {
  const played = (name) => tag(FREEZE + 2490, name);
  assert.equal(crashedOf(hung(4.41, 4.39, complete(FREEZE + 2490), end(FREEZE + 4410))), false, 'played to the end: every moment of the window drawn');
  assert.equal(crashedOf(hung(7.69, 3.2, played('shot'), end(FREEZE + 7690))), true, 'a shot, then 4.5 s of nothing');
  assert.equal(crashedOf(hung(11.19, 3.2, played('shot'), end(FREEZE + 11_190))), true, 'or 8 s');
  assert.equal(crashedOf(hung(6.7, 3.2, complete(FREEZE + 2490), end(FREEZE + 6700))), true, 'a level completed, then 3.5 s');
  assert.equal(crashedOf(hung(2.9, 2.89, { type: 'level_start', ts: FREEZE + 2890, level: 'l2' }, end(FREEZE + 10_890))), true, 'the next level started, which closed the window, and never drew a frame in 8 s');
  assert.equal(crashedOf(hung(2.9, 2.89, { type: 'level_start', ts: FREEZE + 2890, level: 'l2' }, end(FREEZE + 3200))), false, 'left right as it started');
  const untimed = hung(4.41, 4.39, complete(FREEZE + 2490), end(FREEZE + 4410));
  delete untimed[0].ft.s;
  assert.equal(crashedOf(untimed), true, "a window that doesn't say how long its frames took keeps the rule as it was");
});

test('a WebGPU device that came back is not a crash on PlayCanvas, which waits for it, and its return is not play', () => {
  const lost = (ts) => ({ type: 'error', ts, kind: 'webgl_context_lost', message: 'WebGPU device lost', fingerprint: 'f3' });
  const back = (ts) => tag(ts, 'webgpu_device_restored');
  const playing = [{ type: 'level_start', ts: T0 + 1000, level: 'l1' }, frames('l1', T0 + 55_000)];
  const later = [tag(T0 + 300_000), end(T0 + 360_000)];
  const on = (name, events) => finalizeSession([...foldSessions(session({ engine: { name, version: '2.0.0', renderer: 'webgpu' }, events })).values()][0]).crashed;
  const playcanvas = (events) => on('playcanvas', events);
  assert.equal(playcanvas([...playing, lost(T0 + 60_000), back(T0 + 61_000), ...later]), false, 'lost, back, and played for five minutes');
  assert.equal(playcanvas([...playing, lost(T0 + 60_000), ...later]), true, 'never came back');
  assert.equal(playcanvas([...playing, lost(T0 + 60_000), back(T0 + 61_000), lost(T0 + 70_000), ...later]), true, 'lost again');
  // Babylon.js says it's back within 2 ms of losing it, before there is a new device, and the canvas stays blank.
  assert.equal(on('babylon', [...playing, lost(T0 + 60_000), back(T0 + 60_001), end(T0 + 64_000)]), true, "Babylon.js's word for it is no return");
  assert.equal(crashedOf([...playing, lost(T0 + 60_000), back(T0 + 61_000), ...later]), true, "a session read without its start doesn't say its engine: as it was");
  // From a store that kept the session in parts, in any order.
  const events = session({ engine: { name: 'playcanvas' }, events: [...playing, lost(T0 + 60_000), back(T0 + 61_000), ...later] });
  const part = (evs) => sessionFromJSON(JSON.parse(JSON.stringify(sessionToJSON([...foldSessions(evs).values()][0]))));
  for (let cut = 1; cut < events.length; cut++) {
    assert.equal(finalizeSession(mergeSession(part(events.slice(0, cut)), part(events.slice(cut)))).crashed, false, `cut at ${cut}`);
    assert.equal(finalizeSession(mergeSession(part(events.slice(cut)), part(events.slice(0, cut)))).crashed, false, `cut at ${cut}, the later part first`);
  }
  // The SDK sends it by itself: no play after an error or a freeze, and not among the game's own events.
  assert.equal(crashedOf([...playing, err(T0 + 60_000), back(T0 + 61_000), end(T0 + 62_000)]), true, 'an unhandled error right before the end');
  assert.equal(crashedOf(frozeThen(back(FREEZE + 8000), end(FREEZE + 9000))), true, 'a freeze right before the end');
  assert.deepEqual(customEvents(ctxOf(events)).events.map((e) => e.name), ['tag']);
});

test('an unhandled error the player plays through is not a crash, even if they leave soon after', () => {
  const playedOn = session({ events: [{ type: 'level_start', ts: T0 + 500, level: 'l1' }, err(T0 + 1000), { type: 'death', ts: T0 + 3000, level: 'l1', x: 4, y: 0, z: 0, cause: 'fell' }, { type: 'custom', ts: T0 + 3500, name: 'retry' }, end(T0 + 6000)] });
  // The SDK's own events after the error (a rage-input detector, a screen change) are not the game playing.
  const broke = session({ events: [{ type: 'level_start', ts: T0 + 500, level: 'l1' }, err(T0 + 1000), { type: 'custom', ts: T0 + 2000, name: 'rage_input' }, end(T0 + 6000)] });
  assert.equal(overview(ctxOf(playedOn)).kpis.crash_free_pct, 100);
  assert.equal(overview(ctxOf(broke)).kpis.crash_free_pct, 0);
});

// Runs of a flappy game: one level, never completed, every run ends in a death and the session soon after.
function runs(n, { completeOne = false } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const done = completeOne && i === 0;
    const events = [{ type: 'level_start', ts: T0 + 1000, level: 'endless' }];
    if (done) events.push({ type: 'level_complete', ts: T0 + 4000, level: 'endless' });
    else events.push({ type: 'death', ts: T0 + 4000, level: 'endless', x: 30 + (i % 3) * 0.4, y: 2, z: 0, cause: 'pipe' }, { type: 'death', ts: T0 + 5000, level: 'endless', x: 30.5, y: 2, z: 0, cause: 'pipe' }, { type: 'level_fail', ts: T0 + 5200, level: 'endless', cause: 'pipe' });
    events.push(end(T0 + 9000));
    out.push(...session({ events }));
  }
  return out;
}

test('a game nobody wins has no rage quits, and its hotspot reads by where runs end', () => {
  const ctx = ctxOf(runs(8));
  assert.equal(overview(ctx).kpis.rage_quits, 0);
  assert.equal(funnel(ctx)[0].rage_quits, 0);
  const spot = findings(ctx, []).find((f) => f.id.startsWith('design-hotspot-'));
  assert.ok(spot, 'a hotspot finding');
  assert.equal(spot.evidence.no_win, true);
  assert.doesNotMatch(spot.summary, /Completion rate|rage-quit/);
  assert.doesNotMatch(spot.suggestion, /rage-quit/);
  // The heatmap page shows its runs, not a completion rate of 0%.
  assert.equal(heatmap(ctx, 'endless', []).stats.no_win, true);
  assert.equal(heatmap(ctxOf(runs(8, { completeOne: true })), 'endless', []).stats.no_win, false);
  // One completed run makes it a game with a win: leaving right after a death is a rage quit again.
  assert.equal(overview(ctxOf(runs(8, { completeOne: true }))).kpis.rage_quits, 7);
});

// Sessions through three waves: everyone gets through waves 1 and 2, few through wave 3, and nobody dies.
function waves(n, through3) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const events = [];
    let ts = T0;
    for (const level of ['wave-1', 'wave-2', 'wave-3']) {
      events.push({ type: 'level_start', ts: (ts += 1000), level });
      events.push({ type: level === 'wave-3' && i >= through3 ? 'level_fail' : 'level_complete', ts: (ts += 20_000), level, cause: 'leaked' });
    }
    events.push(end((ts += 60_000)));
    out.push(...session({ events }));
  }
  return out;
}

test('a level far fewer sessions get through is a wall, deaths or not', () => {
  const [wall] = findings(ctxOf(waves(8, 2)), []).filter((f) => f.id.startsWith('design-wall-'));
  assert.equal(wall?.id, 'design-wall-wave-3');
  // 8 sessions: under 10, a wall is never high, and says why.
  assert.equal(wall.severity, 'medium');
  assert.match(wall.summary, /Only 8 sessions reached it, so this could be chance\.$/);
  assert.equal(wall.evidence.completion_pct, 25);
  assert.equal(wall.evidence.other_levels_median_pct, 100);
  assert.match(wall.title, /wave-3 is a wall: 25% of the sessions that reach it get through/);
  assert.match(wall.summary, /Nobody dies on it/);
  assert.deepEqual(wall.link, { page: 'players', level: 'wave-3' });
  // A small step down is not a wall.
  assert.equal(findings(ctxOf(waves(8, 7)), []).filter((f) => f.id.startsWith('design-wall-')).length, 0);
});

test('textures that pile up with every level load are a leak, like geometries', () => {
  const evs = [];
  for (let i = 0; i < 4; i++) {
    const events = [];
    for (let l = 0; l < 3; l++) {
      const ts = T0 + l * 30_000;
      events.push({ type: 'level_start', ts: ts + 100, level: `l${l + 1}` }, frames(`l${l + 1}`, ts + 5000, { geometries: 50, textures: 20 + l * 25 }));
    }
    evs.push(...session({ events: [...events, end(T0 + 120_000)] }));
  }
  const ctx = ctxOf(evs);
  assert.deepEqual(performance(ctx).texture_growth['1.0.0'], { sessions: 4, textures_growth_per_level_load: 25, median_first: 20, median_last: 70 });
  const leak = findings(ctx, []).find((f) => f.id === 'leak-textures-1.0.0');
  assert.ok(leak, 'a texture leak finding');
  assert.equal(leak.title, 'Texture leak in 1.0.0: +25 textures per level load');
  assert.match(leak.suggestion, /texture\.dispose\(\)/);
  assert.ok(!findings(ctx, []).some((f) => f.id.startsWith('leak-geometries-')), 'geometries stay flat');
});

test('a top-down map bins deaths square and names both axes', () => {
  // Two clusters 5 units apart in z: separate places on a top-down map.
  const deaths = [...Array(10)].map(() => ({ x: 10, y: 0, z: 0.5, cause: 'goblin' })).concat([...Array(8)].map(() => ({ x: 10, y: 0, z: 5.5, cause: 'trap' })));
  const spots = deathHotspots(deaths, 'xz');
  assert.deepEqual(
    spots.map((s) => [s.deaths, s.z, s.z_range]),
    [
      [10, 0.5, [0.5, 0.5]],
      [8, 5.5, [5.5, 5.5]],
    ],
  );
  // Without a captured map, deaths with depth make the level top-down.
  const evs = [];
  for (let i = 0; i < 6; i++) {
    const events = [{ type: 'level_start', ts: T0 + 1000, level: 'crypt' }];
    for (let d = 0; d < 2; d++) events.push({ type: 'death', ts: T0 + 2000 + d * 30_000, level: 'crypt', x: 12 + d * 0.3, y: 1, z: -8 - (i % 2) * 0.5, cause: 'goblin' });
    events.push({ type: 'level_complete', ts: T0 + 70_000, level: 'crypt' }, end(T0 + 200_000));
    evs.push(...session({ events }));
  }
  const spot = findings(ctxOf(evs), []).find((f) => f.id.startsWith('design-hotspot-'));
  assert.equal(spot.evidence.axis, 'xz');
  assert.match(spot.title, /at x≈12(\.\d)?, z≈-8(\.\d)?:/);
  assert.match(spot.summary, /in x=12–12\.3, z=-8\.5–-8/);
  assert.doesNotMatch(spot.suggestion, /landing platform/);
});

test('a rage quit after a level_fail counts at the death behind it', () => {
  const evs = [];
  for (let i = 0; i < 10; i++) {
    const events = [{ type: 'level_start', ts: T0 + 1000, level: 'l1' }, { type: 'death', ts: T0 + 4000, level: 'l1', x: 10 + (i % 2) * 0.3, y: 0, z: 0, cause: 'fell' }, { type: 'level_fail', ts: T0 + 5500, level: 'l1', cause: 'fell' }];
    events.push(end(T0 + (i < 4 ? 12_000 : 300_000)));
    evs.push(...session({ events }));
  }
  // A completed run, so leaving after a death is a rage quit.
  evs.push(...session({ events: [{ type: 'level_start', ts: T0 + 1000, level: 'l1' }, { type: 'level_complete', ts: T0 + 9000, level: 'l1' }, end(T0 + 300_000)] }));
  const ctx = ctxOf(evs);
  assert.equal(overview(ctx).kpis.rage_quits, 4);
  const spot = findings(ctx, []).find((f) => f.id.startsWith('design-hotspot-'));
  assert.equal(spot.evidence.hotspot.rage_quits, 4);
});

// Sessions whose gauges come from setContext: `pipes` is never cleaned up, `enemies` comes in waves (each
// bigger, the last one still on screen when the session ends), and `score` and `friends_in_server` (friends who
// joined one by one, the Roblox SDK's friendsInServer) climb by design.
function gauged(n) {
  const evs = [];
  for (let i = 0; i < n; i++) {
    const events = [{ type: 'level_start', ts: T0 + 100, level: 'sky' }];
    for (let w = 0; w < 6; w++) events.push(frames('sky', T0 + 5000 * (w + 1), { ctx: { pipes: 10 + w * 30, enemies: [0, 20, 0, 45, 0, 70][w], score: w * 500, friends_in_server: Math.min(w, 3) } }));
    evs.push(...session({ events: [...events, end(T0 + 60_000)] }));
  }
  return evs;
}

test('a gauge that keeps climbing is a leak in the game\'s own words', () => {
  const ctx = ctxOf(gauged(4));
  const pipes = gaugeClimbs(ctx).find((g) => g.key === 'pipes');
  assert.deepEqual(pipes, { key: 'pipes', sessions: 4, climbing: 4, median_first: 10, median_last: 160 });
  assert.equal(gaugeClimbs(ctx).find((g) => g.key === 'enemies').climbing, 0);
  const found = findings(ctx, []).filter((f) => f.id.startsWith('leak-gauge-'));
  assert.deepEqual(
    found.map((f) => f.id),
    ['leak-gauge-pipes'],
    'score and friends climb by design',
  );
  assert.match(found[0].title, /`pipes` keeps climbing: median 10 → 160/);
  // With a geometry leak, the climbing gauges go into its summary instead.
  const loads = [];
  for (let i = 0; i < 4; i++) {
    const events = [];
    for (let l = 0; l < 3; l++) for (let w = 0; w < 2; w++) {
      const ts = T0 + l * 30_000 + w * 5000;
      if (!w) events.push({ type: 'level_start', ts: ts + 100, level: `l${l + 1}` });
      events.push(frames(`l${l + 1}`, ts + 5000, { geometries: 40 + l * 200, ctx: { pipes: 10 + (l * 2 + w) * 30 } }));
    }
    loads.push(...session({ events: [...events, end(T0 + 120_000)] }));
  }
  const all = findings(ctxOf(loads), []);
  const geo = all.find((f) => f.id === 'leak-geometries-1.0.0');
  assert.match(geo.summary, /Gauges that also keep climbing: `pipes` \(10 → 160 in 4 of 4 sessions\)/);
  assert.equal(geo.evidence.climbing_gauges[0].key, 'pipes');
  assert.ok(!all.some((f) => f.id.startsWith('leak-gauge-')));
});
