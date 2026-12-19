// Session properties (docs/design/genre-coverage.md A6; SPEC §2 props, §3, §3b): checked at intake, kept per session
// (the latest value of each key), and read wherever $platform is: splits, filters, a page's `where`, performance by
// property, retention and versions by property, and findings that name a property. Every store answers as the raw
// events do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { buildContext, indexSessions, performance, retention, versions } from '../src/analytics.js';
import { foldSessions, mergeSession, finalizeSession, sessionToJSON, sessionFromJSON } from '../src/session-state.js';
import { parsePayload, normalize } from '../src/ingest.js';
import { validateBoard, validateDashboard, evaluateBoard } from '../src/board.js';
import { findings } from '../src/findings.js';
import { propertyList } from '../src/properties.js';
import { Sketch } from '../../packages/sdk/src/sketch.js';
import { STORES } from './helpers/stores.js';

const DAY = 86_400_000;
const NOW = Date.now();
const START = Math.floor((NOW - 4 * DAY) / DAY) * DAY + 3_600_000;
const q = (extra = {}) => ({ service: 'rift', from: START - 60_000, to: NOW, type: 'all', ...extra });
const RANKS = ['bronze', 'silver', 'gold', 'diamond'];
const CLASSES = ['druid', 'necromancer', 'rogue'];

// A seeded MOBA: 120 sessions over four days from 40 players, each with a rank and class (and some a preset), one in
// five changing rank part way, matches with a hero and a win, frame windows (the ultra preset slow), and a crash that
// hits necromancers.
function rift({ sessions = 120 } = {}) {
  let x = 11;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out = [];
  for (let n = 0; n < sessions; n++) {
    const player = `p_${n % 40}`;
    const base = { service: 'rift', env: 'prod', version: n < 60 ? '1.3' : '1.4', session_id: `s_${n}`, player_id: player };
    let ts = START + Math.floor((n / sessions) * 3.5 * DAY) + Math.floor(rnd() * 3_600_000);
    const events = [];
    const push = (e) => events.push({ level: null, ...e, ...base, ts: (ts += 1000 + Math.floor(rnd() * 2000)) });
    const cls = CLASSES[n % 3];
    const props = { rank: RANKS[Math.floor(rnd() * 4)], class: cls, ...(n % 4 === 0 ? {} : { preset: n % 4 === 1 ? 'ultra' : n % 4 === 2 ? 'high' : 'low' }) };
    push({ type: 'session_start', session_type: 'user', device: { os: n % 2 ? 'Windows' : 'macOS', gpu_tier: 'high' }, props });
    for (let m = 0; m < 3; m++) {
      if (m === 1 && n % 5 === 0) push({ type: 'props', props: { rank: 'master' } });
      push({ type: 'level_start', level: 'rift', attrs: { mode: 'ranked' } });
      for (let w = 0; w < 4; w++) {
        const sk = new Sketch();
        for (let f = 0; f < 300; f++) sk.add(props.preset === 'ultra' && f % 4 === 0 ? 45 : 14 + rnd() * 3);
        push({ type: 'frame_window', level: 'rift', duration_s: 5, frames: 300, budget_ms: 16.67, ft: sk.toJSON(), hitches: 0 });
      }
      push({ type: 'custom', level: 'rift', name: 'queue', attrs: { mode: 'ranked', wait_s: props.rank === 'diamond' ? 300 + Math.floor(rnd() * 200) : 20 + Math.floor(rnd() * 40) } });
      push({ type: 'custom', level: 'rift', name: 'match_end', attrs: { hero: ['ember', 'frost'][Math.floor(rnd() * 2)], won: rnd() < (props.rank === 'gold' ? 0.7 : 0.45), duration_s: 900 + Math.floor(rnd() * 900) } });
      push({ type: 'level_complete', level: 'rift', duration_s: 1200 });
    }
    if (cls === 'necromancer' && n % 2 === 0) {
      push({ type: 'error', kind: 'js', message: 'TypeError: minion is undefined', fn: 'raise', fingerprint: 'fp-minion' });
      events.push({ ...base, level: null, type: 'session_end', ts: ts + 100 });
    } else push({ type: 'session_end' });
    out.push(events);
  }
  return out;
}

const play = rift();
const events = play.flat().sort((a, b) => a.ts - b.ts);
const ctxOf = (extra = {}, list = events) => buildContext(list, q(extra));
const board = (panels, ctx = ctxOf()) => evaluateBoard(ctx, validateBoard({ panels }));
const finalRank = (list) => [...list].reverse().find((e) => e.props?.rank)?.props.rank;
const sessionsWith = (fn) => play.filter(fn).length;

test('intake checks properties as the SDKs do: keys, reserved and identifying names, value shapes', () => {
  const { events: raw } = parsePayload({
    service: 'rift',
    session_id: 's_check',
    events: [
      { type: 'session_start', ts: NOW, props: { rank: 'gold', region: 'eu-west', level_band: '30-39', email: 'a@b.co', platform: 'pc', Rank: 'x', mode: 'see https://x.io', code: 'aGVsbG8Xd29ybGQ1', season: 'summer_2026', ok: true, n: 12, frac: 1.5, big: 2_000_000, gone: null } },
      { type: 'props', ts: NOW + 1, props: { rank: null, user_id: 'u1', phone: '+44 20 7946 0958', tier: '555-123-4567', band: '3000-3499' } },
      { type: 'props', ts: NOW + 2, props: { email: 'x' } },
    ],
  });
  const stored = normalize({ envelope: { service: 'rift', session_id: 's_check', player_id: 's_check', env: 'dev', version: '1' }, events: raw }, NOW);
  assert.deepEqual(stored[0].props, { rank: 'gold', region: 'eu-west', level_band: '30-39', season: 'summer_2026', ok: true, n: 12 });
  assert.deepEqual(stored[1].props, { rank: null, band: '3000-3499' });
  assert.equal(stored.length, 2, 'a props event with nothing left is dropped');
});

test('a session keeps the latest value of each key by time, however its events are folded and merged', () => {
  const list = play[0];
  const whole = finalizeSession(foldSessions(list).get('s_0'));
  const half = Math.floor(list.length / 2);
  const [a, b] = [foldSessions(list.slice(half)).get('s_0'), foldSessions(list.slice(0, half)).get('s_0')];
  const merged = finalizeSession(mergeSession(sessionFromJSON(JSON.parse(JSON.stringify(sessionToJSON(a)))), b));
  assert.deepEqual(merged.prop, whole.prop);
  assert.equal(whole.prop.rank, 'master', 'the session changed rank part way');
  assert.equal(whole.prop.class, 'druid');
});

test('$<property> splits breakdowns, series, rates, distributions and hours played; sessions without it are (none)', () => {
  const [byRank, byPreset, wins, waits, hours, overTime] = board([
    { type: 'breakdown', by: '$rank' },
    { type: 'breakdown', event: 'match_end', by: '$preset' },
    { type: 'breakdown', event: 'match_end', by: '$rank', rate: 'won', min: 1 },
    { type: 'distribution', event: 'queue', of: 'wait_s', by: '$rank' },
    { type: 'breakdown', event: 'match_end', by: '$class', per: '$hours' },
    { type: 'series', event: 'match_end', by: '$class' },
  ]);
  for (const rank of [...RANKS, 'master']) assert.equal(byRank.rows.find((r) => r.value === rank)?.sessions ?? 0, sessionsWith((l) => finalRank(l) === rank), rank);
  assert.equal(byRank.split, 'rank');
  assert.equal(byPreset.rows.find((r) => r.value === '(none)').count, sessionsWith((l) => !l[0].props.preset) * 3);
  const gold = events.filter((e) => e.name === 'match_end' && finalRank(play[Number(e.session_id.slice(2))]) === 'gold');
  assert.deepEqual([wins.rows.find((r) => r.value === 'gold').events, wins.from], [gold.length, 'sessions']);
  assert.equal(wins.rows.find((r) => r.value === 'gold').rate, Math.round((gold.filter((e) => e.attrs.won).length / gold.length) * 1000) / 10);
  assert.ok(waits.rows.find((r) => r.value === 'diamond').p50 >= 300, 'diamond players wait longest');
  assert.ok(hours.rows.every((r) => r.hours > 0 && r.per_hour > 0));
  assert.deepEqual(overTime.series.map((s) => s.label).sort(), CLASSES);
});

test('a property with more than 200 values a day is an ID: its split says so, and the events query names it', () => {
  const many = Array.from({ length: 230 }, (_, i) => [
    { type: 'session_start', ts: NOW - 3_600_000 + i, service: 'rift', env: 'prod', version: '1.4', session_id: `id_${i}`, player_id: `id_${i}`, level: null, props: { lobby: `lobby_${i}` } },
  ]).flat();
  const ctx = ctxOf({}, [...events, ...many]);
  const [split] = board([{ type: 'breakdown', by: '$lobby' }], ctx);
  assert.deepEqual(split.rows.map((r) => [r.value, r.sessions]), [['(too many values)', 230], ['(none)', play.length]]);
  assert.equal(propertyList(ctx).find((p) => p.key === 'lobby').identifier_like, true);
  // A split shows 40 values, the rest as (other).
  const wide = Array.from({ length: 60 }, (_, i) => ({ type: 'session_start', ts: NOW - 3_600_000 + i, service: 'rift', env: 'prod', version: '1.4', session_id: `w_${i}`, player_id: `w_${i}`, level: null, props: { skin: `skin_${i % 50}` } }));
  const [skins] = board([{ type: 'breakdown', by: '$skin', limit: 20 }], ctxOf({}, wide));
  assert.equal(skins.rows.length + skins.more, 41, '40 values and (other)');
});

test('prop.<key>= filters every query, and a board page shows only its `where`', async () => {
  const filtered = ctxOf({ props: { rank: ['diamond', 'master'] } });
  assert.equal(filtered.sessions.size, sessionsWith((l) => ['diamond', 'master'].includes(finalRank(l))));
  const none = ctxOf({ props: { preset: ['(none)'] } });
  assert.equal(none.sessions.size, sessionsWith((l) => !l[0].props.preset));
  const spec = validateDashboard({ pages: [{ id: 'high', title: 'Diamond and up', where: { $rank: ['diamond', 'master'] }, panels: [{ type: 'stat', metric: 'sessions' }] }] });
  assert.deepEqual(spec.pages[0].where, { $rank: ['diamond', 'master'] });
  assert.throws(() => validateDashboard({ pages: [{ id: 'x', title: 'X', where: { $email: 'a' }, panels: [{ type: 'stat', metric: 'sessions' }] }] }), /a property/);
  assert.throws(() => validateDashboard({ pages: [{ id: 'x', title: 'X', where: { $rank: [] }, panels: [{ type: 'stat', metric: 'sessions' }] }] }), /1 to 20 values/);
});

test('performance by property; retention and versions by property', () => {
  const ctx = ctxOf();
  const perf = performance(ctx, { byProp: 'preset' });
  const ultra = perf.by_prop.rows.find((r) => r.key === 'ultra');
  const high = perf.by_prop.rows.find((r) => r.key === 'high');
  assert.ok(ultra.p95 > 40 && high.p95 < 20, `${ultra.p95} against ${high.p95}`);
  assert.equal(perf.by_prop.rows.find((r) => r.key === 'low').crash_free_pct, 100);
  const r = retention(ctx, { by: 'class' });
  assert.deepEqual(r.by.rows.map((x) => x.value).sort(), CLASSES);
  assert.equal(r.by.rows.reduce((n, x) => n + x.new_players, 0), r.new_players);
  const stats = [{ type: 'stat', event: 'match_end', rate: 'won' }, { type: 'stat', metric: 'crash_free_pct' }, { type: 'stat', event: 'queue', of: 'wait_s', quantile: 50 }, { type: 'stat', event: 'match_end', per: '$hours' }];
  const byClass = versions(ctx, { stats, by: 'class' });
  assert.deepEqual(byClass.map((v) => v.version).sort(), CLASSES);
  const necro = byClass.find((v) => v.version === 'necromancer');
  assert.ok(necro.board[1] < 100 && byClass.find((v) => v.version === 'druid').board[1] === 100, 'crashes are the necromancers');
  assert.ok(necro.board.every((x) => x != null), JSON.stringify(necro.board));
});

test('findings name a property when most of a problem falls on one value, and a setting that runs slow', () => {
  const list = findings(ctxOf());
  const crash = list.find((f) => f.id === 'error-fp-minion');
  assert.deepEqual([crash.evidence.property.key, crash.evidence.property.value, crash.evidence.property.share_pct], ['class', 'necromancer', 100]);
  assert.match(crash.summary, /Most of it falls on class necromancer: 100% of the sessions it hit, against 33\.\d% of all sessions\./);
  const slow = list.find((f) => f.id === 'perf-prop-preset');
  assert.ok(slow, list.map((f) => f.id).join(', '));
  assert.match(slow.title, /Frame time on preset ultra is 4\d(\.\d)? ms for the slowest 5% of frames, against 1\d(\.\d)? ms on the rest/);
  // Finding 12's group half, off the game's board: diamond players wait far longer.
  const dash = validateDashboard({ pages: [{ id: 'q', title: 'Queue', panels: [{ type: 'distribution', event: 'queue', of: 'wait_s', by: '$rank', unit: 's' }] }] });
  const waits = findings({ ...ctxOf(), dashboard: dash }).find((f) => f.id === 'shift-queue-wait_s-rank-diamond');
  assert.ok(waits, 'diamond players wait twice as long');
  assert.match(waits.title, /1 in 10 with rank diamond is over \d+ minutes, against \d+ seconds for the rest/);
});

for (const [kind, make] of Object.entries(STORES)) {
  test(`${kind} store: property splits, filters and a page's where answer as the raw events do`, async () => {
    const { store, close: closeStore, settle } = await make({ legacyProject: null });
    const auth = { resolveIngest: () => ({ projectId: 'p1' }), resolveReader: () => ({ projectId: 'p1', scopes: ['read', 'dashboard'] }) };
    const server = http.createServer(createApp({ store, auth, logger: { warn() {}, error() {} } }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, p, body) => (await fetch(base + p, { method, headers: { 'x-glitchless-api-key': 'k' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
    // The last 30 hours of the data, wherever the clock is: a window ending now held fewer sessions the later in the
    // UTC day the test ran (the data ends at 13:00 the day before), and none of them ultra by the afternoon.
    const END = Math.max(...play.map((l) => l.at(-1).ts)) + 60_000;
    const recent = play.filter((l) => l[0].ts > END - 30 * 3_600_000);
    const PANELS = [
      { type: 'stat', metric: 'sessions' },
      { type: 'breakdown', by: '$rank' },
      { type: 'breakdown', event: 'match_end', by: '$class', rate: 'won', min: 1 },
      { type: 'distribution', event: 'queue', of: 'wait_s', by: '$rank' },
    ];
    try {
      for (const list of recent) {
        const { service, env, version, session_id, player_id } = list[0];
        const res = await fetch(`${base}/v1/intake?token=t`, { method: 'POST', body: JSON.stringify({ service, env, version, session_id, player_id, events: list.map(({ service: _, env: __, version: ___, session_id: ____, player_id: _____, ...e }) => e) }) });
        assert.equal(res.status, 202);
      }
      await settle?.();
      await call('PUT', '/v1/dashboard?service=rift', { pages: [{ id: 'all', title: 'All', panels: PANELS }, { id: 'high', title: 'Diamond and up', where: { $rank: ['diamond', 'master'] }, panels: PANELS }] });
      const range = `service=rift&from=${END - 30 * 3_600_000}&to=${END}`;
      const flat = recent.flat().sort((a, b) => a.ts - b.ts);
      for (const [page, props] of [['all', null], ['high', { rank: ['diamond', 'master'] }]]) {
        const { meta, board: got } = await call('GET', `/v1/query/board?${range}&page=${page}`);
        const raw = buildContext(flat.filter((e) => e.ts >= meta.from && e.ts <= meta.to), q({ from: meta.from, to: meta.to, ...(props ? { props } : {}) }));
        assert.deepStrictEqual(JSON.parse(JSON.stringify(got.panels)), JSON.parse(JSON.stringify(evaluateBoard(raw, validateBoard({ panels: PANELS })))), page);
        if (props) assert.deepEqual(meta.where, { 'prop.rank': ['diamond', 'master'] });
      }
      const ov = await call('GET', `/v1/query/overview?${range}&prop.class=druid`);
      assert.equal(ov.kpis.sessions, recent.filter((l) => l[0].props.class === 'druid').length);
      const perf = await call('GET', `/v1/query/performance?${range}&by_prop=preset`);
      assert.ok(perf.by_prop.rows.find((r) => r.key === 'ultra').p95 > 40);
      const ev = await call('GET', `/v1/query/events?${range}`);
      assert.deepEqual(ev.properties.map((p) => p.key).sort(), ['class', 'preset', 'rank']);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await closeStore?.();
    }
  });
}

// Versions by a property answer every saved stat as versions without `by` do, those with no event among them too: the
// time to a first event, the sessions that never sent it and time in one zone (asked of a dashboard holding them, it
// answered 500), and the network's (null for every group). A hub where every session waits in the hall: rogues wait
// longer there, leave it less often, stay longer in the garden behind it and play on a worse connection that drops
// more of them than druids.
const HALL_START = Math.floor((NOW - 6 * 3_600_000) / 60_000) * 60_000;
const HALL_STATS = [
  { type: 'stat', first: 'hall_left' },
  { type: 'stat', never: 'hall_left' },
  { type: 'stat', metric: 'zone_time_pct', zone: 'hall' },
  { type: 'stat', metric: 'zone_median_s', zone: 'garden' },
  { type: 'stat', metric: 'ping_p50' },
  { type: 'stat', metric: 'ping_p95' },
  { type: 'stat', metric: 'loss_pct' },
  { type: 'stat', metric: 'disconnects_per_hour' },
  { type: 'stat', metric: 'disconnect_pct' },
];
// Druids: 20 s to leave the hall, 2 of 6 never do, 360 of 780 s played in it, 60 s in the garden, a ping of 40 to
// 48 ms, 0.5% loss, 1 of 6 dropped. Rogues: 30 s, 3 of 6, 720 of 1170 s, 90 s, 120 to 128 ms, 2%, 3 of 6.
const HALL_BOARD = { druid: [20, 33.3, 46.2, 60, 42.6, 47.1, 0.5, 4.62, 16.7], rogue: [30, 50, 61.5, 90, 128, 128, 2, 9.23, 50] };

function hallSessions() {
  const ft = new Sketch();
  for (let f = 0; f < 300; f++) ft.add(15);
  const out = [];
  for (let n = 0; n < 12; n++) {
    const cls = n % 2 ? 'rogue' : 'druid';
    const base = { service: 'hall', env: 'prod', version: '1.0', session_id: `h_${n}`, player_id: `hp_${n}` };
    let ts = HALL_START + n * 600_000;
    const events = [];
    const push = (e) => events.push({ level: null, ...e, ...base, ts: (ts += 5000) });
    const rtt = new Sketch(0.05);
    for (let i = 0; i < 5; i++) rtt.add((cls === 'rogue' ? 120 : 40) + i * 2);
    const net = { rtt: rtt.toJSON(), rtt_p50: cls === 'rogue' ? 124 : 44, rtt_p95: cls === 'rogue' ? 128 : 48, rtt_max: cls === 'rogue' ? 128 : 48, jitter_ms: 2, loss_pct: cls === 'rogue' ? 2 : 0.5, in_kbps: 90, out_kbps: 30, samples: 5, transport: 'ws', link: 'wifi', host: false };
    const win = (zone) => push({ type: 'frame_window', ...(zone ? { zone } : {}), duration_s: 30, frames: 300, budget_ms: 16.67, ft: ft.toJSON(), hitches: 0, net });
    push({ type: 'session_start', session_type: 'user', device: { os: 'Windows' }, props: { class: cls } });
    win(null);
    for (let i = 0; i < (cls === 'rogue' ? 4 : 2); i++) win('hall');
    if (cls === 'rogue' ? n % 4 !== 3 : n % 3 !== 0) {
      push({ type: 'custom', name: 'hall_left', zone: 'hall' });
      for (let i = 0; i < (cls === 'rogue' ? 3 : 2); i++) win('garden');
    }
    if (cls === 'rogue' ? n % 4 === 1 : n === 4) push({ type: 'disconnect', reason: 'timeout', connected_s: 60 });
    push({ type: 'session_end' });
    out.push(events);
  }
  return out;
}

test('versions by a property answer time to a first event, sessions that never sent it, time in a zone and the network', () => {
  const list = hallSessions();
  const hallQ = { service: 'hall', from: HALL_START - 60_000, to: NOW, type: 'all' };
  const stats = validateBoard({ panels: HALL_STATS }).panels;
  const byClass = versions(buildContext(list.flat(), hallQ), { stats, events: 0, by: 'class' });
  assert.deepEqual(Object.fromEntries(byClass.map((v) => [v.version, v.board])), HALL_BOARD);
  // The same numbers as versions without `by` give over that class's sessions alone.
  for (const cls of ['druid', 'rogue']) {
    const [only] = versions(buildContext(list.filter((l) => l[0].props.class === cls).flat(), hallQ), { stats, events: 0 });
    assert.deepEqual(byClass.find((v) => v.version === cls).board, only.board, cls);
  }
  // Over more than 31 days a board is answered by day, without each session: its versions panel says which of the
  // sessions' facts a comparison by them needs.
  const daily = { ...buildContext(list.flat(), hallQ), daily: { all: { n: 12 } } };
  const panel = (by) => evaluateBoard(daily, validateBoard({ panels: [{ type: 'versions', by }, { type: 'stat', never: 'hall_left' }] }))[0].why;
  assert.equal(panel('$class'), "Split by $class over 31 days or less: longer ranges are answered by day, without each session's properties.");
  assert.equal(panel('$steam_branch'), "Split by $steam_branch over 31 days or less: longer ranges are answered by day, without each session's Steam facts.");
  // A range of 31 days or less answered by day (ctx.byDay) says so, and to ask for a shorter range.
  const short = (by) => evaluateBoard({ ...daily, byDay: true }, validateBoard({ panels: [{ type: 'versions', by }] }))[0].why;
  assert.equal(short('$class'), "Split by $class from each session's properties, which this range, answered by day, doesn't keep: it holds more than Glitchless can read minute by minute at once, so ask for a shorter range.");
  assert.equal(short('$steam_branch'), "Split by $steam_branch from each session's Steam facts, which this range, answered by day, doesn't keep: it holds more than Glitchless can read minute by minute at once, so ask for a shorter range.");
});

for (const [kind, make] of Object.entries(STORES)) {
  test(`${kind} store: versions by a property answer a saved dashboard's first, never, zone and network stats`, async () => {
    const { store, close: closeStore, settle } = await make({ legacyProject: null });
    const auth = { resolveIngest: () => ({ projectId: 'p1' }), resolveReader: () => ({ projectId: 'p1', scopes: ['read', 'dashboard'] }) };
    const server = http.createServer(createApp({ store, auth, logger: { warn() {}, error() {} } }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { 'x-glitchless-api-key': 'k' };
    const list = hallSessions();
    const END = Math.max(...list.map((l) => l.at(-1).ts)) + 60_000;
    try {
      for (const l of list) {
        const { service, env, version, session_id, player_id } = l[0];
        const res = await fetch(`${base}/v1/intake?token=t`, { method: 'POST', body: JSON.stringify({ service, env, version, session_id, player_id, events: l.map(({ service: _, env: __, version: ___, session_id: ____, player_id: _____, ...e }) => e) }) });
        assert.equal(res.status, 202);
      }
      await settle?.();
      const put = await fetch(`${base}/v1/dashboard?service=hall`, { method: 'PUT', headers, body: JSON.stringify({ pages: [{ id: 'hall', title: 'Hall', panels: HALL_STATS }] }) });
      assert.equal(put.status, 200, await put.text());
      const res = await fetch(`${base}/v1/query/versions?service=hall&from=${HALL_START - 60_000}&to=${END}&by=class`, { headers });
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.by, 'class');
      assert.deepEqual(Object.fromEntries(body.versions.map((v) => [v.version, v.board])), HALL_BOARD);
      // Asked over more than 31 days it still compares the classes: a store that answers long ranges by day reads the
      // sessions of the range's last 31 days for it, and says so.
      const long = await (await fetch(`${base}/v1/query/versions?service=hall&from=${END - 40 * 86_400_000}&to=${END}&by=class`, { headers })).json();
      assert.deepEqual(Object.fromEntries(long.versions.map((v) => [v.version, v.board])), HALL_BOARD);
      if (long.meta.from > END - 40 * 86_400_000) assert.equal(long.meta.note, 'Comparisons by a property read sessions, so this covers the last 31 days of the range.');
      // Performance and retention are split by a property only when the query names one, over a long range too: without
      // by_prop they were split by a property called "null".
      const ask = async (name, from, extra = '') => (await fetch(`${base}/v1/query/${name}?service=hall&from=${from}&to=${END}${extra}`, { headers })).json();
      for (const from of [HALL_START - 60_000, END - 40 * 86_400_000]) {
        for (const extra of ['', '&by_prop=']) {
          const perf = await ask('performance', from, extra);
          assert.ok(perf.kpis && perf.network, 'the game has frames and network numbers');
          assert.equal(perf.by_prop, undefined);
          assert.equal(perf.network.by_prop, undefined);
          const played = await ask('players', from, extra);
          assert.ok(played.retention);
          assert.equal(played.retention.by, undefined);
        }
      }
      const split = await ask('performance', HALL_START - 60_000, '&by_prop=class');
      for (const x of [split.by_prop, split.network.by_prop]) assert.deepEqual([x.key, x.rows.map((r) => r.key).sort()], ['class', ['druid', 'rogue']]);
      assert.equal((await ask('players', HALL_START - 60_000, '&by_prop=class')).retention.by.key, 'class');
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await closeStore?.();
    }
  });
}
