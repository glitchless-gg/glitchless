// Daily rollups (daily.js) and the sketches they keep. A store that builds per-day rollups answers ranges of more
// than 31 days from them (SPEC §7); these check the parts that need no store: what a day keeps, and that sketches
// are exact while small and close past their caps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexSessions, sessionContext, overview, players } from '../src/analytics.js';
import { sessionDay, foldDay, dayParts, dayFromParts, mergeDays, CAPS } from '../src/daily.js';
import { rollup, cellToJSON, cellFromJSON } from '../src/rollups.js';
import { foldFacts } from '../src/facts.js';
import { Distinct, Sample, QMap, repeatedIds } from '../src/sketches.js';
import { gameSessions, genreSessions, shopSessions } from './helpers/game-data.js';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const D0 = Math.floor(Date.now() / DAY) * DAY - 12 * DAY;
const SERVICE = 'zoomies';
const json = (x) => JSON.parse(JSON.stringify(x));

// Sessions that retry a level and keep dying at one spot on it; every other one quits right after a
// death (a rage quit): a difficulty spike.
function spikeSessions(start, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    let ts = start + i * 97 * MINUTE;
    const base = { service: SERVICE, env: 'prod', version: '1.0.1', session_id: `k_${i}`, player_id: `p_${i % 5}`, sdk: 'glitchless-browser/0.1.0', level: null };
    const events = [];
    const push = (e) => events.push({ ...base, ...e, ts: (ts += 1500) });
    push({ type: 'session_start', session_type: 'user', device: { gpu_tier: 'low', browser: 'Chrome', gpu: 'UHD 620' } });
    for (let a = 0; a < 3; a++) {
      push({ type: 'level_start', level: 'level-2' });
      push({ type: 'death', level: 'level-2', x: 10 + ((a + i) % 3) * 0.5, y: 0, z: 5, cause: 'fell' });
      if (a < 2 || i % 2 === 0) push({ type: 'level_fail', level: 'level-2', cause: 'fell' });
    }
    if (i % 2) push({ type: 'session_end', reason: 'pagehide' });
    out.push(events);
  }
  return out;
}

// Two days of play, and the spike's rage quits.
const sessions = [...gameSessions({ start: D0 + 20 * MINUTE, spanMs: 2 * DAY - HOUR, sessions: 100, seed: 21 }), ...spikeSessions(D0 + HOUR, 30)];

test('a day keeps the newest sessions and rage quits of each env and version', () => {
  const day = D0 + DAY;
  const events = sessions.flat().filter((e) => e.ts < D0 + 2 * DAY).sort((x, y) => x.ts - y.ts);
  const states = [...indexSessions(events).values()];
  const d = foldDay(day, { sessions: states }, { ...CAPS, recent: 2, rageQuits: 1 });
  for (const g of d.groups.values()) {
    const mine = states.filter((s) => sessionDay(s) === day && s.env === g.env && s.version === g.version);
    const newest = mine.map((s) => s.start ?? s.first_ts).sort((a, b) => b - a);
    assert.deepStrictEqual(
      g.recent.map(([start]) => start),
      newest.slice(0, 2),
    );
    const rage = mine.filter((s) => s.rage_quit).map((s) => s.last_ts).sort((a, b) => b - a);
    assert.deepStrictEqual(
      g.rq.map(([ts]) => ts),
      rage.slice(0, 1),
    );
  }
  assert.ok([...d.groups.values()].some((g) => g.n > 2), 'some group has more sessions than it keeps');
});

// The context a store answers by day with, from days as they are stored.
function byDay(days, from, to) {
  const { cells, facts, daily } = mergeDays(days.map((d) => dayFromParts(d.day, json(dayParts(d).main))), () => true);
  return { ...sessionContext({ service: SERVICE, from, to: to - 1, type: 'all' }, new Map()), daily, cells, facts, meta: { resolution: 'day', approximate: [] } };
}

test('the players page by day counts every rage quit, and lists the latest 50', () => {
  const states = [...indexSessions([...sessions, ...spikeSessions(D0 + 2 * HOUR, 130).map((l) => l.map((e) => ({ ...e, session_id: `m${e.session_id}` })))].flat().sort((x, y) => x.ts - y.ts)).values()];
  const days = [...new Set(states.map(sessionDay))].map((day) => foldDay(day, { sessions: states }));
  const ctx = byDay(days, D0, D0 + 12 * DAY);
  const raged = states.filter((s) => s.rage_quit).length;
  assert.ok(raged > 50, `${raged} rage quits`);
  const { kpis, rage_quits: list } = players(ctx);
  assert.equal(kpis.rage_quits, raged);
  assert.equal(kpis.rage_quits, overview(ctx).kpis.rage_quits);
  assert.equal(list.length, 50);
});

test('by day, shares of sessions are no data when nobody played, and 0% when every session crashed', () => {
  const shares = (ctx) => [overview(ctx).kpis.crash_free_pct, overview(ctx).kpis.error_free_pct, overview(ctx).kpis.rage_quit_pct, players(ctx).kpis.rage_quit_pct];
  assert.deepEqual(shares(byDay([], D0, D0 + 40 * DAY)), [null, null, null, null]);
  const base = { service: SERVICE, env: 'prod', version: '1.0.1', session_id: 'c_1', player_id: 'p_1', level: null };
  const crash = [{ type: 'session_start', ts: D0 }, { type: 'error', ts: D0 + 1000, kind: 'js', message: 'boom', fingerprint: 'f1' }, { type: 'session_end', ts: D0 + 4000, reason: 'pagehide' }].map((e) => ({ ...base, ...e }));
  assert.deepEqual(shares(byDay([foldDay(D0, { sessions: [...indexSessions(crash).values()] })], D0, D0 + 40 * DAY)), [0, 0, 0, 0]);
});

test('sketches are exact while small and close past their caps', () => {
  const d = new Distinct(256, 10);
  for (let i = 0; i < 200; i++) d.add(`p${i}`);
  assert.equal(Distinct.from(json(d)).count(), 200);
  assert.equal(Distinct.from(json(d)).approx, false);
  for (const n of [5000, 50_000]) {
    const h = new Distinct(256, 10);
    for (let i = 0; i < n; i++) h.add(`x${i}`);
    const est = Distinct.from(json(h)).count();
    assert.ok(Math.abs(est / n - 1) < 0.1, `HyperLogLog ${n}: ${est}`);
  }
  // Exact sets merged at query time stay exact, however many.
  const u = new Distinct(Infinity);
  for (let day = 0; day < 30; day++) {
    const one = new Distinct(256, 10);
    for (let i = 0; i < 200; i++) one.add(`d${day}-${i}`);
    u.merge(Distinct.from(json(one)));
  }
  assert.equal(u.count(), 6000);
  assert.equal(u.approx, false);
  // Returning ids from day samples: exact while small, estimated past the cap.
  const days = (k) =>
    [0, 1, 2].map((d) => {
      const s = new Sample(k);
      for (let i = 0; i < 2000; i++) s.add(`q${d * 1600 + i}`);
      return s;
    });
  assert.deepStrictEqual(repeatedIds(days(Infinity)), { ids: 5200, repeat: 800, approx: false });
  const est = repeatedIds(days(512).map((s) => Sample.from(json(s))));
  assert.ok(est.approx && Math.abs(est.repeat / est.ids - 800 / 5200) < 0.05, JSON.stringify(est));
  // Quantile maps: exact (as quantile() rounds) while small, then a few significant digits.
  const m = new QMap(512);
  const values = [...Array(20_000).keys()].map((i) => ((i * 7919) % 360_000) / 100);
  for (const v of values) m.add(v);
  const sorted = [...values].sort((a, b) => a - b);
  const exact = sorted[Math.floor(0.5 * sorted.length)];
  assert.ok(m.approx && Math.abs(m.quantile(0.5) / exact - 1) < 0.02, `${m.quantile(0.5)} vs ${exact}`);
  const small = new QMap(512);
  for (const v of [3, 1, 2, 2.345, -1.234]) small.add(v);
  assert.equal(small.quantile(0.5), 2);
  assert.equal(QMap.from(json(small)).quantile(0.95), 3);
});

// A day of minutes from the test games, a match game and a shop, with frame windows whose frames ran under a
// millisecond, network and server windows, disconnects and custom events with numbers, flags, lists and strings.
function dayMinutes(day) {
  const start = day + HOUR;
  const spanMs = 20 * HOUR;
  const flat = (list) => (Array.isArray(list[0]) ? list.flat() : list);
  const events = [...flat(gameSessions({ start, spanMs, sessions: 40, seed: 5 })), ...flat(genreSessions({ start, spanMs, service: SERVICE })), ...flat(shopSessions({ start, spanMs, service: SERVICE }))];
  for (let i = 0; i < 240; i++) {
    const base = { service: SERVICE, env: 'prod', version: `2.${i % 3}`, level: `l${i % 4}`, session_id: `x_${i % 9}`, player_id: `xp_${i % 5}`, ts: start + i * 5 * MINUTE };
    const rtt = { a: 0.02, b: { 180: 5, 200: i % 4 }, n: 5 + (i % 4), z: 0, s: 600, mn: 90, mx: 160 };
    events.push({ ...base, type: 'frame_window', duration_s: 10, frames: 600, budget_ms: 16.67, ft: { a: 0.02, b: { '-40': 3, '-12': 2, 5: 1, 140: 590 + (i % 7) }, n: 596 + (i % 7), z: 1, s: 9000, mn: 0.0015, mx: 40 + i }, net: { rtt, samples: 30, loss_pct: i % 3, jitter_ms: 4, in_kbps: 30, out_kbps: 12, link: ['wifi', 'wired'][i % 2] } });
    events.push({ ...base, ts: base.ts + 1, type: 'server_window', duration_s: 10, ticks: 600, late: i % 4, tick: { a: 0.02, b: { 100: 600 }, n: 600, z: 0, s: 9000, mn: 14, mx: 20 }, players: 8, players_max: 12, cpu_pct: 40, mem_mb: 300 + i, rtt_p95: 80, net_objects: 50, budget_ms: 16.67 });
    if (i % 10 === 0) events.push({ ...base, ts: base.ts + 2, type: 'disconnect', reason: ['timeout', 'kicked'][i % 2] });
    if (i % 10 === 5) events.push({ ...base, ts: base.ts + 2, type: 'reconnect' });
    events.push({ ...base, ts: base.ts + 3, type: 'custom', name: 'match_end', attrs: { score: i * 3.5, won: i % 2 === 0, perks: [`p${i % 5}`, `p${i % 7}`], mode: ['a', 'b'][i % 2], hero: `h${i % 11}` } });
    // The same error from a player's session and a tester's in one minute, the later one's first: its message and stack
    // objects, as a client may send them.
    if (i % 20 === 0) {
      for (const [s, dt] of [['x_2', 40], ['x_1', 20]]) events.push({ ...base, session_id: s, ts: base.ts + dt, type: 'error', kind: 'exception', message: { code: 7, text: 'boom' }, stack: [{ fn: 'tick', line: 3 + (i % 2) }], fingerprint: 'fp-obj' });
    }
  }
  events.sort((a, b) => a.ts - b.ts);
  const tag = (e) => (String(e.session_id).endsWith('1') ? 'tester' : 'user');
  return { cells: rollup(events, new Map(), tag), facts: foldFacts(events, new Map(), tag) };
}

test("a day merges its minutes' cells and facts as they are, copying only the first of each key, and leaves them as they were", () => {
  const day = D0 + 5 * DAY;
  const { cells, facts } = dayMinutes(day);
  const snapshot = () => JSON.stringify([[...cells].map(([m, l]) => [m, [...l.values()].map(cellToJSON)]), [...facts].map(([m, l]) => [m, [...l.values()]])]);
  const before = snapshot();
  const copies = (minutes, copy) => new Map([...minutes].map(([m, l]) => [m, new Map([...l].map(([k, c]) => [k, copy(c)]))]));
  // What a day was before: every minute's cell and facts copied all the way down, then merged.
  const asCopies = (c, f) => foldDay(day, { cells: copies(c, (x) => cellFromJSON(structuredClone(cellToJSON(x)))), facts: copies(f, (x) => structuredClone(x)) });
  const out = (d) => JSON.stringify(dayParts(d));
  const d = foldDay(day, { cells, facts });
  assert.equal(out(d), out(asCopies(cells, facts)));
  assert.equal(snapshot(), before, 'the minutes are as they were');
  // Folded again, as a store folds a day: every session type together, then each on its own.
  assert.equal(out(foldDay(day, { cells, facts })), out(d));
  const only = (minutes, t) => new Map([...minutes].map(([m, l]) => [m, new Map([...l].filter(([, c]) => (c.t ?? 'user') === t))]));
  for (const t of ['user', 'tester']) assert.equal(out(foldDay(day, { cells: only(cells, t), facts: only(facts, t) })), out(asCopies(only(cells, t), only(facts, t))), t);
  assert.equal(snapshot(), before, 'the minutes are as they were, folded by type too');
  // Nothing in the day is an object of the minutes', so nothing done to the day later reaches them.
  const objects = (x, seen = new Set()) => {
    if (x === null || typeof x !== 'object' || seen.has(x)) return seen;
    seen.add(x);
    for (const v of x instanceof Map ? [...x.keys(), ...x.values()] : x instanceof Set ? x : Object.values(x)) objects(v, seen);
    return seen;
  };
  const theirs = objects([cells, facts]);
  const shared = [...objects([d.cells, d.facts])].filter((o) => theirs.has(o));
  assert.equal(shared.length, 0, `${shared.length} objects shared, the first: ${JSON.stringify(shared[0])?.slice(0, 80)}`);
  // What the day is about: many minutes to each cell, and every kind of number a cell and facts merge.
  const inCells = [...cells.values()].reduce((n, l) => n + l.size, 0);
  assert.ok(inCells > 10 * d.cells.size, `${inCells} minute cells, ${d.cells.size} in the day`);
  const day1 = [...d.cells.values()];
  assert.ok(day1.some((c) => c.net && c.sv && c.evq && c.evl && c.evb && [...c.ft.bins.keys()].some((k) => k < 0)), 'network, server, distributions, lists, rates and frames under a millisecond');
  assert.ok([...d.facts.values()].some((f) => Object.keys(f.er).length) && [...d.facts.values()].some((f) => Object.keys(f.wc).length), 'errors and frame-window gauges');
});
