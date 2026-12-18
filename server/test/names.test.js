// A game's own words as keys (names.js). On 18 December 2026 a counter named "__proto__" was found to write its counts
// onto Object.prototype in whatever process folded it: the lake's compactor folds every game in one, so one game's
// event could change another's numbers. A level of that name, or a level's attribute, did the same.
//
// So this puts a built-in's name in every text position of every kind of event, keys and values, as it arrives and as
// it may already be stored, folds and reads it every way, and checks that no built-in object changed, nothing threw,
// and a word like "constructor" gives the answer any other word gives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { parsePayload, normalize } from '../src/ingest.js';
import { rollup, mergeCell, cellToJSON, cellFromJSON } from '../src/rollups.js';
import { foldFacts, mergeFacts } from '../src/facts.js';
import { foldSessions, mergeSession, finalizeSession, sessionToJSON, sessionFromJSON } from '../src/session-state.js';
import { foldDay, dayParts, dayFromParts, mergeDays, dayOf } from '../src/daily.js';
import { buildContext, indexSessions, overview, performance, funnel, players, playtestSummary, customEvents, versions, deathHotspots, deathsOf } from '../src/analytics.js';
import { findings } from '../src/findings.js';
import { evaluateBoard, validateBoard, autoBoard } from '../src/board.js';
import { matchList } from '../src/matches.js';
import { networkView } from '../src/network.js';
import { own, bump, slot } from '../src/names.js';
import { STORES } from './helpers/stores.js';

const t0 = Date.UTC(2026, 11, 18, 12, 0, 0);
const NOW = t0 + 3_600_000;
const json = (x) => JSON.parse(JSON.stringify(x));

// One session that sends every kind of event a fold keys by the game's own words.
const payload = () => {
  const ft = () => ({ a: 0.02, b: { 140: 280, 150: 20 }, n: 300, s: 5000, lo: 15, hi: 40 });
  const level = 'L1';
  const at = (s, type, e = {}) => ({ type, ts: t0 + s * 1000, ...e });
  return {
    service: 'svc', env: 'prod', version: 'V1', session_id: 'sess1', player_id: 'pl1', sdk: 'threejs@1',
    events: [
      at(0, 'session_start', { session_type: 'user', device: { os: 'Plan9', gpu: 'GPU', browser: 'Chrome' }, props: { team: 'red' } }),
      at(1, 'props', { props: { clan: 'blue' } }),
      at(1, 'group', { kind: 'match', id: 'm1', attrs: { mode: 'duel' } }),
      at(2, 'level_start', { level, match: 'm1', attrs: { hero: 'mage' } }),
      at(5, 'frame_window', { level, zone: 'Z1', duration_s: 5, frames: 300, hitches: 0, budget_ms: 16.7, ft: ft(), net: { samples: 5, rtt: { a: 0.02, b: { 180: 5 }, n: 5, s: 170, lo: 30, hi: 36 }, link: 'wifi' }, draw_calls: 100, process_ms: 3, render_ms: 4, ctx: { enemies: 4 }, geometries: 10, textures: 10, nodes: 10, orphan_nodes: 2 }),
      at(5, 'counts', { level, duration_s: 5, counts: [{ name: 'shot', n: 7, attrs: { gun: 'bow' }, sums: { dmg: 3 } }] }),
      at(9, 'hitch', { level, duration_ms: 120, causes: ['gc'], recent: ['jump'], ctx: { enemies: 9 } }),
      at(10, 'frame_window', { level, zone: 'Z1', duration_s: 5, frames: 290, hitches: 1, budget_ms: 16.7, ft: ft(), ctx: { enemies: 9 } }),
      at(10, 'counts', { level, duration_s: 5, counts: [{ name: 'shot', n: 9, attrs: { gun: 'bow' }, sums: { dmg: 4 } }] }),
      at(11, 'custom', { level, match: 'm1', name: 'pick', attrs: { item: 'sword', n: 3, tags: ['a1'] } }),
      at(12, 'error', { level, kind: 'exception', message: 'boom', stack: 'at x', fn: 'f', source: 'a.js', line: 3, fingerprint: 'fp1' }),
      at(13, 'server_window', { level, match: 'm1', duration_s: 5, ticks: 100, late: 2, players: 4, tick_p95: 12, net_objects: 5, mem_mb: 100, ctx: { bots: 2 } }),
      at(14, 'disconnect', { level, match: 'm1', reason: 'timeout', connected_s: 5 }),
      at(16, 'death', { level, zone: 'Z1', cause: 'lava', x: 1, y: 2, z: 3 }),
      at(17, 'level_fail', { level, match: 'm1', duration_s: 17, cause: 'lava' }),
      at(18, 'level_start', { level, attrs: { hero: 'mage' } }),
      at(30, 'level_complete', { level, duration_s: 12 }),
      at(31, 'level_start', { level, attrs: { hero: 'mage' } }),
      at(35, 'frame_window', { level, zone: 'Z1', duration_s: 5, frames: 290, hitches: 0, budget_ms: 16.7, ft: ft(), ctx: { enemies: 12 }, geometries: 90, textures: 80, nodes: 60, orphan_nodes: 30 }),
      at(36, 'level_abandon', { level, reason: 'disconnect' }),
      at(40, 'session_end', { level, reason: 'quit' }),
    ],
  };
};

// A second session, of ordinary words: each split then has two values, and one of the two sessions lacks the name.
const second = () => ({
  service: 'svc', env: 'prod', version: 'V2', session_id: 'sess2', player_id: 'pl2', sdk: 'threejs@1',
  events: [
    { type: 'session_start', ts: t0 + 500, session_type: 'user', device: { os: 'Windows' }, props: { team: 'green' } },
    { type: 'level_start', ts: t0 + 2500, level: 'L2', attrs: { hero: 'rogue' } },
    { type: 'frame_window', ts: t0 + 7000, level: 'L2', duration_s: 5, frames: 300, hitches: 0, budget_ms: 16.7, ft: { a: 0.02, b: { 140: 300 }, n: 300, s: 4800, lo: 15, hi: 17 }, net: { samples: 5, rtt: { a: 0.02, b: { 170: 5 }, n: 5, s: 150, lo: 29, hi: 31 }, link: 'wired' } },
    { type: 'custom', ts: t0 + 8000, level: 'L2', name: 'other', attrs: { item: 'bow', n: 2 } },
    { type: 'session_end', ts: t0 + 9000, level: 'L2', reason: 'quit' },
  ],
});

// Every text position: [path, whether it is a key]. Keys only where the game names them.
const NAMED = new Set(['attrs', 'props', 'sums', 'ctx']);
function positions(o, path = []) {
  if (typeof o === 'string') return path.at(-1) === 'type' ? [] : [[path, false]];
  if (!o || typeof o !== 'object') return [];
  return Object.entries(o).flatMap(([k, v]) => [...(NAMED.has(path.at(-1)) ? [[[...path, k], true]] : []), ...positions(v, [...path, k])]);
}

// The payload with `name` there. A level, or a level's attribute, is renamed wherever it is sent, as a game would.
function withName([path, isKey], name) {
  const body = payload();
  const k = path.at(-1);
  const same = k === 'level' || k === 'hero';
  const holders = same ? body.events.map((e) => (k === 'hero' ? e.attrs : e)).filter((x) => x && Object.hasOwn(x, k)) : [path.slice(0, -1).reduce((o, p) => o[p], body)];
  for (const h of holders) {
    if (!isKey) h[k] = name;
    else {
      Object.defineProperty(h, name, { value: h[k], enumerable: true, configurable: true, writable: true });
      delete h[k];
    }
  }
  return body;
}

const BUILTINS = { Object, 'Object.prototype': Object.prototype, 'Function.prototype': Function.prototype, 'Array.prototype': Array.prototype, hasOwnProperty: Object.prototype.hasOwnProperty, isPrototypeOf: Object.prototype.isPrototypeOf };
const BEFORE = Object.fromEntries(Object.entries(BUILTINS).map(([n, o]) => [n, new Set(Reflect.ownKeys(o))]));
// What was added to a built-in since the start, taken off again so one case can't fail the next.
function added() {
  const out = [];
  for (const [n, o] of Object.entries(BUILTINS)) {
    for (const k of Reflect.ownKeys(o)) {
      if (BEFORE[n].has(k)) continue;
      out.push(`${n}.${String(k)}`);
      delete o[k];
    }
  }
  return out;
}

// Everything the folds and reads make of one payload, each as text. `stored`: events kept before intake checked them.
function everything(body, stored) {
  const p = parsePayload(stored ? { ...body, version: 'V1', session_id: 'sess1', player_id: 'pl1' } : body);
  const envelope = stored ? { ...p.envelope, version: body.version, session_id: body.session_id, player_id: body.player_id } : p.envelope;
  const events = json(stored ? json(body).events.map((e) => ({ ...e, ...envelope, level: e.level ?? null, received: NOW })) : normalize(p, NOW));
  const out = {};
  const cells = [...rollup(events, new Map()).values()].flatMap((m) => [...m.values()]);
  const cell = cellFromJSON(json(cellToJSON(cells[0])));
  for (const c of cells) mergeCell(cell, cellFromJSON(json(cellToJSON(c))));
  out.cell = cellToJSON(cell);
  const facts = [...foldFacts(events, new Map()).values()].flatMap((m) => [...m.values()]);
  const fact = json(facts[0]);
  for (const f of facts) mergeFacts(fact, json(f));
  out.facts = fact;
  // A session in two parts, as two runs of the compactor store it.
  const [a, b] = [0, 1].map((half) => sessionFromJSON(json(sessionToJSON([...foldSessions(events.filter((_, i) => i % 2 === half)).values()][0]))));
  mergeSession(a, b);
  finalizeSession(a);
  out.session = sessionToJSON(a);
  const day = () => foldDay(dayOf(t0), { cells: rollup(events, new Map()), facts: foldFacts(events, new Map()), sessions: [...indexSessions(events).values()] });
  const parts = json(dayParts(day()));
  out.day = parts;
  const merged = mergeDays([dayFromParts(dayOf(t0), json(parts).main), dayFromParts(dayOf(t0), json(parts).main)], () => true);
  out.days = [...merged.daily.all.lv].map(([l, r]) => [l, r.ca, Object.entries(r.by || {}).map(([k, vs]) => [k, Object.entries(vs).map(([v, x]) => [v, x.ss, x.at])])]);
  const ctx = buildContext([...events, ...json(normalize(parsePayload(second()), NOW))], { service: 'svc', from: t0 - 60_000, to: NOW, env: null, version: null, type: 'all' }, null);
  const panels = [
    { type: 'breakdown', event: 'pick', by: 'item' }, { type: 'breakdown', event: 'shot', by: 'gun' }, { type: 'breakdown', event: 'pick', sum: 'n', by: 'item' },
    { type: 'levels', by: 'hero' }, { type: 'breakdown', by: '$zone' }, { type: 'breakdown', event: 'pick', by: '$team' },
    { type: 'net', by: '$team' }, { type: 'stat', event: 'pick', avg: 'n' }, { type: 'funnel', steps: 'pick,other' },
  ];
  Object.assign(out, { overview: overview(ctx), network: networkView(ctx), performance: performance(ctx), funnel: funnel(ctx), players: players(ctx), playtest: playtestSummary(ctx), versions: versions(ctx), matches: matchList(ctx), hotspots: deathHotspots(deathsOf(ctx)), findings: findings(ctx, []), board: evaluateBoard(ctx, validateBoard({ panels })) });
  customEvents(ctx);
  evaluateBoard(ctx, autoBoard(ctx));
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, JSON.stringify(v)]));
}

// Equal but for the name and the order of keys and lists, which sort by it.
const sorted = (x) => (Array.isArray(x) ? x.map(sorted).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : x && typeof x === 'object' ? Object.entries(x).map(([k, v]) => [k, sorted(v)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)) : x);
const unnamed = (text, name) => JSON.stringify(sorted(JSON.parse(text.replaceAll(name, '\u2603'))));
const where = ([path, isKey]) => `${path[0] === 'events' ? `${payload().events[path[1]].type}.${path.slice(2).join('.')}` : path.join('.')}${isKey ? ' (key)' : ''}`;

const ALL = positions(payload());
for (const stored of [false, true]) {
  for (const name of ['__proto__', 'constructor', 'isPrototypeOf']) {
    test(`"${name}" in any text position changes no built-in object and reads as a plain word (${stored ? 'already stored' : 'as it arrives'})`, () => {
      const skipped = [];
      const warn = console.warn;
      console.warn = (line) => skipped.push(String(line));
      const wrong = [];
      try {
        assert.ok(ALL.length > 60, 'the positions are walked');
        for (const pos of ALL) {
          const at = where(pos);
          // Intake refuses a batch whose game or session has this name.
          if (name === '__proto__' && !stored && (at === 'service' || at === 'session_id')) {
            assert.throws(() => everything(withName(pos, name), stored), { name: 'Error', message: /required/ }, at);
            continue;
          }
          if (stored && at === 'service') continue;
          let got = null;
          try {
            got = everything(withName(pos, name), stored);
          } catch (err) {
            wrong.push(`${at}: ${err.message}`);
          }
          const built = added();
          if (built.length) wrong.push(`${at}: wrote ${built.slice(0, 3).join(', ')}`);
          if (!got) continue;
          for (const [what, text] of Object.entries(got)) if (/\[native code\]|\[object /.test(text)) wrong.push(`${at}: ${what} holds a built-in's text`);
          // A property's key follows the SDKs' rules and an ID is hashed, so those don't compare.
          if (name === '__proto__' || /_id$|^service$|props\.\w+ \(key\)$/.test(at)) continue;
          const plain = everything(withName(pos, 'qzwordqz'), stored);
          for (const what of Object.keys(got)) if (unnamed(got[what], name) !== unnamed(plain[what], 'qzwordqz')) wrong.push(`${at}: ${what} isn't what another word gives`);
        }
      } finally {
        console.warn = warn;
        added();
      }
      assert.deepEqual(wrong, []);
      assert.deepEqual(skipped.filter((l) => l.includes('fold_skipped')), [], 'no event is left out');
    });
  }
}

// The name in what a game sends and in what a request asks for: a filter, a split, a sort, a store, a board's panel.
// Each is answered, or refused in words; none fails the server or shows a built-in's source text.
const askedFor = (W) => [
  `overview?prop.${W}=a`, `sessions?prop.team=${W}`, `performance?by_prop=${W}`, `players?by=${W}`, `players?by=$${W}`, `versions?by=${W}`, `events?name=${W}`, `events?funnel=${W},pick`,
  `events?count=${W}&by=${W}`, `events?count=pick&by=$${W}`, `events?event=pick&rate=${W}`, `heatmap?level=${W}`, `matches?sort=${W}`, `matches?id=${W}`, `session?id=${W}`, `board?page=${W}`,
  `store_reviews?store=${W}`, `store_revenue?store=${W}`, `store_vitals?store=${W}`, `${W}?x=1`,
];
const panelsOf = (W) => [
  { type: 'breakdown', event: 'pick', by: W }, { type: 'breakdown', event: 'pick', by: `$${W}` }, { type: 'breakdown', by: `$${W}` }, { type: 'levels', by: W }, { type: 'net', by: `$${W}` }, { type: 'stat', event: W },
  { type: 'stat', metric: W }, { type: 'stat', first: W }, { type: 'stat', event: 'pick', per: W }, { type: 'stat', event: 'pick', avg: W }, { type: 'stat', event: 'pick', size: W }, { type: 'distribution', event: W, of: 'n' }, { type: 'distribution', event: 'other', of: 'n', by: W },
  { type: 'breakdown', event: 'other', by: W }, { type: 'breakdown', event: 'other', rate: W, by: 'item' }, { type: 'stat', event: 'other', rate: `${W}=a` }, { type: 'stat', event: `other:${W}=a` }, { type: 'stat', event: `other=${W}` }, { type: 'table', event: 'other', group_by: W, of: 'n' }, { type: 'table', event: 'other', columns: [W, 'n'] },
  { type: 'funnel', steps: `${W},pick` }, { type: 'table', event: 'pick', group_by: W, of: 'n' }, { type: 'sessions', sent: W }, { type: W }, { type: 'store_revenue', store: W, measure: W }, { type: 'store_reviews', store: W },
];
for (const [kind, make] of Object.entries(STORES)) {
  test(`${kind} store: sending and asking for a word every object inherits is answered, or refused in words`, async () => {
    const { store, close: closeStore, settle } = await make({ legacyProject: null });
    const auth = { resolveIngest: () => ({ projectId: 'p1' }), resolveReader: () => ({ projectId: 'p1', scopes: ['read', 'dashboard'] }) };
    const server = http.createServer(createApp({ store, auth, logger: { warn() {}, error() {} } }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const failed = [];
    const ask = async (method, p, body = null, said = p) => {
      const res = await fetch(base + p, { method, headers: { 'x-glitchless-api-key': 'k' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await res.text();
      if (res.status >= 500 || text.includes('[native code]')) failed.push(`${said}: ${res.status} ${text.slice(0, 120)}`);
      return res.status;
    };
    // Sent ten minutes ago: intake keeps a client's clock to the last week.
    const shift = Math.floor(Date.now() / 60_000) * 60_000 - 600_000 - t0;
    const send = (body) => ask('POST', '/v1/intake?token=t', { ...body, events: body.events.map((e) => ({ ...e, ts: e.ts + shift })) }, `intake ${body.session_id}`);
    const range = `service=svc&from=${t0 + shift - 60_000}&to=${t0 + shift + 600_000}`;
    try {
      assert.equal(await send(second()), 202);
      for (const W of ['constructor', '__proto__']) {
        // The name everywhere at once, with an error that has no message and one whose message and stack aren't text.
        const body = { ...payload(), session_id: `s_${W}`, player_id: `p_${W}` };
        for (const e of body.events) {
          if (e.level) e.level = W;
          if (e.type === 'session_start') Object.assign(e, { device: { os: W, gpu_tier: W }, props: { constructor: W === 'constructor' ? 'a' : 'b' } });
          if (e.type === 'counts') e.counts[0].name = W;
          if (e.type === 'custom') Object.assign(e, { name: W, attrs: { item: W } });
          if (e.type === 'hitch') e.causes = [W];
          if (e.type === 'death') e.cause = W;
          if (e.type === 'error') e.message = W;
        }
        body.events.splice(-1, 0, { type: 'error', ts: t0 + 37_000, kind: 'exception', fingerprint: 'fp2' }, { type: 'error', ts: t0 + 38_000, kind: 'exception', message: { code: 7 }, stack: [{ fn: 'tick' }], fingerprint: 'fp3' });
        // Twice, so an error is in more than one session; and once under a session type of that name.
        for (const s of ['a', 'b']) assert.equal(await send({ ...body, session_id: `s_${W}_${s}` }), 202);
        // Hitches enough for a finding with its tips, for the engines whose tips are looked up by a cause and a gauge.
        for (const sdk of ['babylon', 'playcanvas', 'phaser', 'godot', 'unity', 'unreal', 'gamemaker', 'roblox']) {
          const hitches = Array.from({ length: 12 }, (_, i) => ({ type: 'hitch', ts: t0 + 3000 + i * 500, level: 'L9', duration_ms: 90, causes: [W], recent: [W], ctx: { constructor: 40 + i } }));
          const played = { ...body.events.find((e) => e.type === 'frame_window'), ts: t0 + 9000, level: 'L9', ctx: { enemies: 1 } };
          assert.equal(await send({ ...body, service: sdk, sdk: `glitchless-${sdk}/1`, session_id: `s_${W}_${sdk}`, events: [{ ...body.events[0], session_type: 'user' }, ...hitches, played] }), 202);
        }
        assert.equal(await send({ ...body, session_id: `s_${W}_type`, events: body.events.map((e) => (e.type === 'session_start' ? { ...e, session_type: W } : e)) }), 202);
      }
      await settle?.();
      const plain = ['overview?x=1', 'performance?x=1', 'errors?x=1', 'players?x=1', 'events?x=1', 'board?x=1', 'findings?kpis=1', 'sessions?x=1', 'versions?x=1', 'matches?x=1', 'servers?x=1', 'heatmap?x=1'];
      for (const q of plain) if ((await ask('GET', `/v1/query/${q}&${range}`, null, q)) >= 400) failed.push(`${q} isn't answered`);
      for (const sdk of ['babylon', 'playcanvas', 'phaser', 'godot', 'unity', 'unreal', 'gamemaker', 'roblox']) for (const q of ['findings?kpis=1', 'performance?x=1']) await ask('GET', `/v1/query/${q}&${range.replace('svc', sdk)}`, null, `${sdk}: ${q}`);
      for (const W of ['constructor', '__proto__', 'toString']) {
        for (const q of askedFor(W)) await ask('GET', `/v1/query/${q}&${range}`, null, q);
        for (const panel of panelsOf(W)) {
          const said = JSON.stringify(panel);
          if ((await ask('PUT', '/v1/dashboard?service=svc', { pages: [{ id: 'p', title: 'P', panels: [panel] }] }, said)) === 200) await ask('GET', `/v1/query/board?page=p&${range}`, null, said);
        }
      }
      assert.deepEqual(failed, []);
      assert.deepEqual(added(), []);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await closeStore?.();
    }
  });
}

test('intake drops "__proto__" where it would be a name, and keeps the rest of the event', () => {
  const send = (events, rest = {}) => normalize(parsePayload({ ...payload(), ...rest, events }), NOW);
  const [counts] = send([{ type: 'counts', ts: t0, duration_s: 5, counts: [{ name: '__proto__', n: 7 }, { name: 'shot', n: 2 }] }]);
  assert.deepEqual(counts.counts.map((c) => c.name), ['shot']);
  assert.equal(send([{ type: 'counts', ts: t0, duration_s: 5, counts: [{ name: '__proto__', n: 7 }] }]).length, 0);
  const [start] = send([{ type: 'level_start', ts: t0, level: '__proto__', zone: ' __proto__ ', attrs: { hero: '__proto__', mode: 'duel' } }]);
  assert.equal(start.level, null);
  assert.equal('zone' in start, false);
  assert.deepEqual(start.attrs, { hero: '__proto__', mode: 'duel' }, "an attribute's value is kept: the folds leave it out where it would be a key");
  const [error] = send([{ type: 'error', ts: t0, kind: 'exception', message: '__proto__', fingerprint: 'f' }]);
  assert.equal(error.message, '__proto__', "an error's message is text, never a key");
  const [e] = send([{ type: 'custom', ts: t0, name: 'pick', attrs: { item: 'constructor' } }], { version: '__proto__', player_id: '__proto__' });
  assert.equal(e.version, '0.0.0');
  assert.equal(e.player_id, 'sess1');
  assert.deepEqual(e.attrs, { item: 'constructor' }, 'other words are kept as they are');
});

test('own, bump and slot read and write only what is there', () => {
  assert.equal(own({}, 'constructor'), undefined);
  assert.equal(own(null, 'a'), undefined);
  assert.equal(own({ a: 1 }, 'a'), 1);
  const counts = {};
  for (const k of ['constructor', '__proto__', 'a', 'a']) bump(counts, k);
  bump(counts, 'a', 3);
  assert.deepEqual(Object.entries(counts), [['constructor', 1], ['a', 5]]);
  assert.equal(Object.getPrototypeOf(counts), Object.prototype);
  const lists = {};
  for (const k of ['toString', '__proto__', 'b', 'b']) slot(lists, k, () => []).push(1);
  assert.deepEqual(Object.entries(lists), [['toString', [1]], ['b', [1, 1]]]);
  assert.deepEqual(added(), []);
});
