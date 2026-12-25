// Store reviews (reviews.js, SPEC §3f): store-neutral storage, the join by build (from a store's release history, the
// builds the game's sessions name, patch notes or versions), the board panels, the finding and the reviews query.
// Steam feeds them here through its adapter (steam.js) from a scenario; a store whose reviews name their version (as the
// App Store's and Google Play's will) feeds the same pipeline. Nothing calls a store.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { FileStore } from '../src/stores/file.js';
import { createStoreData, reviewText, withStorePage, storePagesThatFit, storePanel } from '../src/reviews.js';
import { steamClient, syncKeyless, steamMarks } from '../src/steam.js';
import { validateDashboard, MAX_PAGES } from '../src/board.js';
import { buildContext } from '../src/analytics.js';
import { steamScenario, steamFetch, scenarioSessions, memoryKv, APP_ID } from './helpers/steam-data.js';
import { tempDir } from '../../scripts/temp-dir.mjs';

const HOUR = 3_600_000;
const DAY = 86_400_000;

// One keyless Steam sync written as the cloud's sync writes it: reviews, players online, patch notes as marks, the score.
async function syncSteam(data, projectId, sc, now, { notes = true } = {}) {
  const run = await syncKeyless({ client: steamClient({ fetch: steamFetch(sc) }), appId: APP_ID, now });
  await data.write(projectId, 'steam', { reviews: run.reviews, players: run.players, summary: run.summary, ...(notes ? { notes: steamMarks({ news: run.news }).notes } : {}), syncedAt: now });
  return run;
}

test('stored reviews: overlapping syncs count each review once, a read gives the range, and long texts stay under the item limit', async () => {
  const now = Date.parse('2026-10-24T12:00:00Z');
  const sc = steamScenario({ now });
  const kv = memoryKv();
  const data = createStoreData(kv);
  const run = await syncSteam(data, 'p1', sc, now);
  assert.equal(await data.write('p1', 'steam', { reviews: run.reviews.slice(0, 40), syncedAt: now }), 0, 'the overlap of the next run adds nothing');
  const read = await data.read('p1', 'steam', { from: now - 7 * DAY, to: now });
  assert.equal(read.store, 'steam');
  assert.equal(read.hours.reduce((n, h) => n + h[1] + h[2], 0), sc.reviews.filter((r) => r.timestamp_created * 1000 >= now - 30 * DAY - HOUR).length);
  assert.ok(read.reviews.every((r, i) => !i || read.reviews[i - 1].ts >= r.ts), 'newest first');
  assert.equal(read.reviews.length, sc.reviews.length, 'all within the last 62 days');
  assert.deepEqual(read.players.at(-1), [now, sc.players.at(-1)[1]]);
  assert.ok(read.notes.length === 2 && read.notes.every((n) => n.source === 'patch_notes'));
  assert.equal(read.summary.total, sc.reviews.length);
  assert.ok([...kv.items.values()].every((i) => !/^(R|RH|PL)#/.test(i.sk) || i.expiresAt > now / 1000 + 300 * 86400));
  assert.equal(JSON.stringify([...kv.items.values()]).includes('76561190'), false, 'no author IDs stored');
  assert.deepEqual(await data.stats('p1', 'steam'), { reviews: sc.reviews.length, syncedAt: now, summary: read.summary });

  // A day of 400 long reviews in Chinese: counted, but their texts kept only up to 300 KB of UTF-8 (DynamoDB's limit
  // is 400 KB an item, and a CJK character is three bytes).
  const day = Date.parse('2026-10-23T00:00:00Z');
  const long = Array.from({ length: 400 }, (_, i) => ({ store: 'steam', id: `cjk${i}`, ts: day + i * 1000, up: false, rating: null, lang: 'schinese', ...reviewText('游戏卡顿'.repeat(200)), version: null, device: null, steam: { deck: false } }));
  await data.write('p1', 'steam', { reviews: long, syncedAt: now });
  const item = await kv.get('STORE#p1#steam', 'R#2026-10-23');
  assert.ok(Buffer.byteLength(JSON.stringify(item.reviews)) <= 300_000);
  assert.ok(item.extra.length > 0);
  const day23 = await data.read('p1', 'steam', { from: day, to: day + DAY - 1 });
  assert.equal(day23.capped, true);
  assert.equal(day23.hours.filter(([h]) => h >= day && h < day + DAY).reduce((n, h) => n + h[2], 0), 400 + sc.reviews.filter((r) => r.timestamp_created * 1000 >= day && r.timestamp_created * 1000 < day + DAY && !r.voted_up).length, 'every one counted');
  // Cleared but for what a host keeps, named by the start of its items: R# is the reviews' days, never RH# or REV#.
  await data.write('p1', 'steam', { sales: [{ day: '2026-10-23', units: 4, returns: 1 }], syncedAt: now });
  await kv.put({ pk: 'STORE#p1#steam', sk: 'REV#2026-10', days: {} });
  const kinds = async () => [...new Set((await kv.query('STORE#p1#steam', '')).map((i) => i.sk.split('#')[0]))].sort();
  assert.deepEqual(await kinds(), ['META', 'NOTES', 'PL', 'R', 'REV', 'RH', 'SALES']);
  await data.clear('p1', 'steam', { keep: ['R#', 'META'] });
  assert.deepEqual(await kinds(), ['META', 'R']);
  assert.ok((await data.clear('p1', 'steam')) > 5);
  assert.equal(kv.items.size, 0);
});

// The same two times of day every run (11:40 or 23:40 UTC, whichever came last): reviews come day by day and sessions
// and builds hour by hour, so a clock at another hour or minute moves a build's first session against the reviews, and
// a borderline rise in or out. Under 12½ hours back, so the oldest session stays inside intake's 7 days.
const NOW = Math.floor(Date.now() / (12 * HOUR)) * 12 * HOUR - 20 * 60_000;

// The game's sessions as the requests that send them, made once for every game below (their frames take seconds). A
// build named or not is the only difference between two games' sessions.
let sessions = null;
function sessionBodies(steamBuild) {
  sessions ??= scenarioSessions(steamScenario({ now: NOW }), { days: 6, perHour: 2, steamBuild: true });
  const unnamed = (key, value) => (key === 'steam_build' || key === 'steam_branch' ? undefined : value);
  return sessions.map((batch) => JSON.stringify(batch, steamBuild ? null : unnamed));
}

async function sendSession(base, body) {
  const res = await fetch(`${base}/v1/intake?token=gl_pub_dev`, { method: 'POST', body });
  assert.equal(res.status, 202);
}

// A game with telemetry and a Steam page, served by the core with a stores reader, as a host gives it. `steamBuild`:
// its sessions name their Steam build (the SDKs do, SPEC §4c); `notes: false` keeps patch notes out; `plays: false`: the
// game has sent Glitchless nothing yet.
async function storeGame({ connect = true, steamBuild = false, notes = true, extra = null, plays = true, connected = null } = {}) {
  const now = NOW;
  const sc = steamScenario({ now });
  const dir = tempDir('store-reviews');
  const store = new FileStore(dir);
  const kv = memoryKv();
  const data = createStoreData(kv);
  await syncSteam(data, 'default', sc, now, { notes });
  // The hourly syncs of the last four weeks, each with Steam's count of players online.
  await data.write('default', 'steam', { players: sc.players, syncedAt: now });
  if (extra) await extra(data, sc);
  const read = async (projectId, service, range) => {
    const out = { steam: { app_id: APP_ID, keys: { publisher: false, financial: false }, ...(await data.read(projectId, 'steam', range)) } };
    const ids = { app_store: '6450000000', google_play: 'gg.glitchless.caverun', microsoft_store: '9NBLGGH4CAVE', revenuecat: 'proj1ab2c3d4' };
    for (const name of Object.keys(ids)) if (await data.stats(projectId, name)) out[name] = { app_id: ids[name], keys: {}, ...(await data.read(projectId, name, range)) };
    return out;
  };
  const server = http.createServer(createApp({ store, stores: connect ? { read, ...(connected ? { connected } : {}) } : null, logger: { warn() {}, error() {} } }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const body of plays ? sessionBodies(steamBuild) : []) await sendSession(base, body);
  // 6 MB of sessions each time: gone as soon as the server is, not when the file ends.
  const close = async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const get = async (name, params = {}) => (await fetch(`${base}/v1/query/${name}?${new URLSearchParams({ service: 'caverun', from: now - 7 * DAY, to: now, ...params })}`)).json();
  return { sc, now, base, get, store, close };
}

test("a connected store's page has its numbers before the game has sent any play; every other page still says no game is reporting", async () => {
  // As the dashboard asks before there is a service to name.
  const ask = async (g, name, params = {}) => (await fetch(`${g.base}/v1/query/${name}?${new URLSearchParams({ from: g.now - 7 * DAY, to: g.now, ...params })}`)).json();
  const g = await storeGame({ plays: false });
  try {
    assert.deepEqual((await ask(g, 'services')).services, []);
    const dash = await ask(g, 'dashboard');
    assert.deepEqual(dash.dashboard.pages.map((p) => [p.id, p.title]), [['steam', 'Steam']], 'the pages of its stores, and nothing made from play');
    assert.equal(dash.meta.service, null);
    const { board } = await ask(g, 'board', { page: 'steam' });
    const [reviews, players] = board.panels;
    assert.deepEqual([reviews.type, players.type, board.source], ['store_reviews', 'store_players', 'auto']);
    const within = g.sc.reviews.filter((r) => r.timestamp_created * 1000 >= g.now - 7 * DAY && r.timestamp_created * 1000 <= g.now).length;
    assert.ok(within > 0 && Math.abs(reviews.total - within) <= within * 0.05, `${reviews.total} of ${within} reviews`);
    assert.ok(players.series[0].values.some((n) => n > 0), 'players on Steam');
    assert.ok(!players.series[1]?.values.some((n) => n > 0), 'and none measured');
    // Pages that need play, and a page that isn't there: as before.
    for (const page of ['overview', 'errors', 'nope']) assert.deepEqual(await ask(g, 'board', { page }), { meta: null, empty: true }, page);
    assert.deepEqual(await ask(g, 'errors'), { meta: null, empty: true, issues: [] });
    assert.deepEqual(await ask(g, 'sessions'), { meta: null, empty: true, sessions: [] });
  } finally {
    await g.close();
  }
  // No store connected: nothing to show.
  const alone = await storeGame({ plays: false, connect: false });
  try {
    assert.deepEqual(await ask(alone, 'dashboard'), { meta: null, empty: true, dashboard: null });
    for (const name of ['board', 'store_reviews', 'store_vitals', 'store_sales', 'store_revenue']) assert.deepEqual(await ask(alone, name, { page: 'steam' }), { meta: null, empty: true }, name);
  } finally {
    await alone.close();
  }
});

test("the services query names a game's connected stores only while it has sent no play, and answers without them when they can't be read", async () => {
  const asked = [];
  const steam = [{ store: 'steam', name: 'Steam' }];
  let connected = async (projectId) => (asked.push(projectId), steam);
  let n = 0; // (an answer is kept a few seconds for its address)
  const services = async (g) => (await fetch(`${g.base}/v1/query/services?n=${n++}`)).json();
  const g = await storeGame({ plays: false, connected: (projectId) => connected(projectId) });
  try {
    assert.deepEqual(await services(g), { services: [], max_range_days: null, stores: steam });
    assert.deepEqual(asked, ['default']);
    for (const none of [async () => [], async () => { throw new Error('the table is busy'); }]) {
      connected = none;
      assert.deepEqual(await services(g), { services: [], max_range_days: null });
    }
  } finally {
    await g.close();
  }
  asked.length = 0;
  connected = async (projectId) => (asked.push(projectId), steam);
  const played = await storeGame({ plays: false, connected });
  try {
    await sendSession(played.base, sessionBodies(false).at(-1));
    const body = await services(played);
    assert.deepEqual([body.services.map((s) => s.service), 'stores' in body], [['caverun'], false]);
    assert.deepEqual(asked, [], 'a game that plays costs no read of its connections');
  } finally {
    await played.close();
  }
  // A host whose stores don't say (or that has none) answers as before.
  const older = await storeGame({ plays: false });
  try {
    assert.deepEqual(await services(older), { services: [], max_range_days: null });
  } finally {
    await older.close();
  }
});

test("the store queries answer a connected store's numbers before the game has sent any play, and say no service sent them", async () => {
  // A store of each kind of number: Steam's reviews, Google Play's vitals, RevenueCat's revenue.
  const g = await storeGame({
    plays: false,
    extra: async (data, sc) => {
      const days = Array.from({ length: 5 }, (_, i) => new Date(sc.now - (5 - i) * DAY).toISOString().slice(0, 10));
      await data.write('default', 'google_play', { reviews: [], vitals: days.map((day) => ({ metric: 'crash_rate', value: 0.8, day, build: '142', version: '1.4.2', users: 900, period: 'day' })), syncedAt: sc.now });
      await data.write('default', 'revenuecat', { revenue: days.map((day) => ({ day, currency: 'USD', revenue: 20, transactions: 4, new_customers: 30, active_customers: 200 })), syncedAt: sc.now });
    },
  });
  const ask = async (name, params = {}) => (await fetch(`${g.base}/v1/query/${name}?${new URLSearchParams({ from: g.now - 7 * DAY, to: g.now, ...params })}`)).json();
  try {
    const reviews = await ask('store_reviews');
    assert.equal(reviews.meta.service, null);
    assert.deepEqual([reviews.connected, reviews.store], [true, 'steam']);
    const within = g.sc.reviews.filter((r) => r.timestamp_created * 1000 >= g.now - 7 * DAY && r.timestamp_created * 1000 <= g.now);
    assert.equal(reviews.matched, within.length, 'the texts of the whole window, filtered as any');
    assert.ok(reviews.reviews[0].text && reviews.builds.length, JSON.stringify(reviews.builds));
    assert.ok(reviews.builds.every((b) => b.sessions == null && b.frame_p95 == null), 'nothing measured next to them');
    const bad = await ask('store_reviews', { sentiment: 'negative', limit: 3 });
    assert.ok(bad.matched > 0 && bad.matched === bad.negative && bad.reviews.length === 3);

    const vitals = await ask('store_vitals');
    assert.deepEqual([vitals.meta.service, vitals.store, vitals.rows[0].version, vitals.rows[0].glitchless], [null, 'google_play', '1.4.2', null], JSON.stringify(vitals));
    // A store the game isn't connected to, and one that counts no sales: the answer says so, and which it has.
    const none = await ask('store_vitals', { store: 'app_store' });
    assert.deepEqual([none.connected, none.stores], [false, ['steam', 'google_play', 'revenuecat']]);
    const sales = await ask('store_sales', { store: 'google_play' });
    assert.ok(sales.empty && /reports no sales/.test(sales.why), JSON.stringify(sales));

    const revenue = await ask('store_revenue');
    assert.deepEqual([revenue.meta.service, revenue.store, revenue.currency], [null, 'revenuecat', 'USD'], JSON.stringify(revenue));
    assert.deepEqual([revenue.totals.revenue, revenue.totals.installs, revenue.players, revenue.sessions], [100, 150, 0, 0]);
    // A version asked for is never answered with every version's: these days aren't split by version.
    const one = await ask('store_revenue', { version: '1.4.2' });
    assert.ok(one.empty && one.version === '1.4.2' && one.why, JSON.stringify(one));
  } finally {
    await g.close();
  }
});

describe('one game, which these tests only read', () => {
  let g;
  before(async () => (g = await storeGame()));
  after(() => g?.close());

  test('the automatic dashboard gets a page per store: reviews by build, players next to measured sessions', async () => {
    const dash = await g.get('dashboard');
    assert.deepEqual(dash.dashboard.pages.slice(0, 2).map((p) => p.id), ['overview', 'steam']);
    const { board } = await g.get('board', { page: 'steam' });
    assert.deepEqual(board.panels.map((p) => [p.type, p.store]), [['store_reviews', 'steam'], ['store_players', 'steam'], ['frame_time', undefined]]);
    const [reviews, players] = board.panels;
    assert.equal(reviews.title, 'Steam reviews by build');
    assert.equal(reviews.store_name, 'Steam');
    assert.equal(reviews.segment, 'Steam Deck');
    assert.equal(reviews.source, 'patch_notes');
    // Patch notes name the versions Glitchless saw: "Patch 1.4.2: the caves update", "Hotfix 1.4.1".
    assert.deepEqual(reviews.builds.map((b) => b.label), ['1.4.2', '1.4.1']);
    const [cur, old] = reviews.builds;
    assert.ok(cur.perf_pct > old.perf_pct + 15, `${cur.perf_pct} vs ${old.perf_pct}`);
    assert.ok(cur.frame_p95 > old.frame_p95, 'the build that players say stutters measured slower');
    assert.ok(cur.crash_free_pct < old.crash_free_pct);
    assert.equal(reviews.markers.length, 1);
    assert.equal(reviews.bucket_ms, DAY);
    assert.equal(reviews.total, reviews.series[0].values.reduce((a, b) => a + b, 0) + reviews.series[1].values.reduce((a, b) => a + b, 0));
    assert.equal(JSON.stringify(reviews).includes('stutters'), false, 'the panel shows counts, not what players wrote');
    assert.equal(players.title, 'On Steam now vs measured');
    assert.equal(players.series[0].label, 'On Steam');
    assert.ok(players.series[1].values.some((n) => n > 0), 'sessions measured at the sampled minutes');
    assert.ok(players.coverage_pct > 0 && players.coverage_pct < 100, String(players.coverage_pct));
    assert.ok(players.latest.store > 0);
    assert.deepEqual(validateDashboard({ pages: [{ title: 'Steam', panels: [{ type: 'store_sales', store: 'steam' }, { type: 'store_reviews' }] }] }).pages[0].panels, [{ type: 'store_sales', store: 'steam' }, { type: 'store_reviews' }]);
    assert.throws(() => validateDashboard({ pages: [{ title: 'x', panels: [{ type: 'store_reviews', store: 'epic' }] }] }), /store must be one of steam, google_play, app_store/);
  });

  test('the finding: negative reviews about stutter rose after 1.4.2, with what Glitchless measured on it', async () => {
    const { findings } = await g.get('findings');
    const f = findings.find((x) => x.category === 'reviews');
    assert.ok(f, findings.map((x) => x.id).join(', '));
    assert.equal(f.id, 'store-reviews-steam-1.4.2');
    assert.equal(f.severity, 'high');
    assert.match(f.title, /^Steam reviews about stutter( and (crashes|fps))? rose after 1\.4\.2: \d+ of \d+ since it went live \(\d+(\.\d)?% before\)$/);
    const e = f.evidence;
    assert.equal(e.store, 'steam');
    assert.ok(e.perf_pct_after >= e.perf_pct_before + 10);
    assert.equal(e.release.version, '1.4.2');
    assert.equal(e.previous.version, '1.4.1');
    assert.ok(e.version.frame_p95 > e.previous_version.frame_p95);
    assert.ok(e.version.crash_free_pct < e.previous_version.crash_free_pct);
    assert.equal(e.segment.name, 'Steam Deck');
    assert.ok(e.segment.perf_negative > 0 && e.segment.pct > 0);
    assert.ok(e.devices.some((x) => x.value === 'NVIDIA GeForce GTX 1060 6GB'));
    assert.ok(e.examples.length && e.examples.every((x) => x.topics.length));
    assert.match(f.summary, /played mostly on Steam Deck/);
    assert.match(f.summary, /frame-time p95 [\d.]+ms \(1\.4\.1: [\d.]+ms\), crash-free sessions [\d.]+% \(1\.4\.1: [\d.]+%\)/);
    assert.match(f.suggestion, /glitchless_compare_versions/);
    assert.match(f.suggestion, /glitchless_store with store "steam", build "1\.4\.2"/);
    assert.deepEqual(f.link, { page: 'steam' });
    const triage = await g.get('overview');
    assert.ok(triage.findings.some((x) => x.id === f.id), 'in the overview, which glitchless_triage reads');
  });

  test('the reviews query filters by store, build, sentiment, keyword, Steam Deck and device', async () => {
    const all = await g.get('store_reviews', { limit: 100 });
    assert.deepEqual([all.connected, all.store, all.store_name, all.app_id, all.stores], [true, 'steam', 'Steam', APP_ID, ['steam']]);
    assert.ok(all.matched > 30 && all.reviews.length <= 100);
    const stutter = await g.get('store_reviews', { store: 'steam', build: '1.4.2', sentiment: 'negative', keyword: 'stutter', limit: 100 });
    assert.ok(stutter.matched > 3);
    assert.ok(stutter.reviews.every((r) => !r.up && r.topics.includes('stutter') && r.ts >= g.sc.release && r.version === '1.4.2' && r.build === '1.4.2'));
    const deck = await g.get('store_reviews', { deck: '1', limit: 100 });
    assert.ok(deck.reviews.length && deck.reviews.every((r) => r.steam.deck));
    assert.equal(deck.segment.reviews, deck.matched);
    const gtx = await g.get('store_reviews', { device: '1060', limit: 100 });
    assert.ok(gtx.reviews.every((r) => r.device.gpu.includes('1060')));
    assert.equal(gtx.devices[0].value, 'NVIDIA GeForce GTX 1060 6GB');
    assert.equal((await g.get('store_reviews', { gpu: '1060', limit: 100 })).matched, gtx.matched, 'gpu= is device=');
    const text = await g.get('store_reviews', { keyword: 'caves-2' });
    assert.ok(text.reviews.every((r) => r.text.toLowerCase().includes('caves-2')));
    const none = await g.get('store_reviews', { build: '9.9.9' });
    assert.match(none.error, /no build or version "9\.9\.9" among this game's releases on Steam/);
    assert.deepEqual(none.releases, ['1.4.1', '1.4.2']);
    assert.match((await g.get('store_reviews', { store: 'google_play' })).why, /no Google Play connection/);
    assert.match((await g.get('store_reviews', { store: 'epic' })).why, /store is one of/);
  });
});

test('builds the sessions name: with no build history or patch notes, releases are the Steam builds the SDK sent', async () => {
  const g = await storeGame({ steamBuild: true, notes: false });
  try {
    const { board } = await g.get('board', { page: 'steam' });
    const reviews = board.panels[0];
    assert.equal(reviews.source, 'sessions');
    assert.deepEqual(reviews.builds.map((b) => [b.label, b.version]).slice(0, 2), [['build 15873459 (1.4.2)', '1.4.2'], ['build 15790011 (1.4.1)', '1.4.1']]);
    const f = (await g.get('findings')).findings.find((x) => x.category === 'reviews');
    assert.equal(f.id, 'store-reviews-steam-15873459');
    assert.equal(f.evidence.release.build_id, '15873459');
    const q = await g.get('store_reviews', { build: '15873459', sentiment: 'negative' });
    assert.ok(q.matched > 0 && q.reviews.every((r) => r.build === 'build 15873459 (1.4.2)'));
  } finally {
    await g.close();
  }
});

test('a store whose reviews name their version feeds the same pipeline: its own page, and the query by version', async () => {
  // As the App Store and Google Play will: a star rating, the version reviewed, the device.
  const extra = async (data, sc) => {
    const reviews = Array.from({ length: 12 }, (_, i) => {
      const late = i % 2 === 0;
      const rating = late ? 2 : 5;
      return { store: 'app_store', id: `as${i}`, ts: sc.now - (i + 1) * 5 * HOUR, up: rating >= 4, rating, lang: 'en', ...reviewText(late ? 'Crashes since the update on my iPhone' : 'Great little game'), version: late ? '1.4.2' : '1.4.1', device: { model: 'iPhone15,2', os: 'iOS 26.1' } };
    });
    await data.write('default', 'app_store', { reviews, syncedAt: sc.now });
  };
  const g = await storeGame({ extra });
  try {
    const pages = (await g.get('dashboard')).dashboard.pages.map((p) => p.id);
    assert.deepEqual(pages.slice(0, 3), ['overview', 'steam', 'app-store']);
    const { board } = await g.get('board', { page: 'app-store' });
    assert.deepEqual(board.panels.map((p) => [p.type, p.store]), [['store_reviews', 'app_store'], ['store_vitals', 'app_store'], ['frame_time', undefined]], 'no players online on the App Store');
    assert.equal(board.panels[0].title, 'App Store reviews by build');
    assert.equal(board.panels[0].segment, null);
    const q = await g.get('store_reviews', { store: 'app_store', build: '1.4.2' });
    assert.deepEqual([q.store, q.matched], ['app_store', 6]);
    assert.ok(q.reviews.every((r) => r.version === '1.4.2' && r.rating === 2 && r.device.model === 'iPhone15,2'));
    assert.equal(q.segment, undefined);
    assert.deepEqual(q.devices, [{ value: 'iPhone15,2', count: 6 }]);
  } finally {
    await g.close();
  }
});

test('a game without stores: panels say so, and there is no store page or finding', async () => {
  const g = await storeGame({ connect: false });
  try {
    assert.equal((await g.get('dashboard')).dashboard.pages.some((p) => p.id === 'steam'), false);
    assert.equal((await g.get('findings')).findings.some((f) => f.category === 'reviews'), false);
    assert.equal((await g.get('store_reviews')).connected, false);
    const res = await fetch(`${g.base}/v1/dashboard?service=caverun`, { method: 'PUT', body: JSON.stringify({ pages: [{ title: 'Steam', panels: [{ type: 'store_reviews', store: 'steam' }, { type: 'store_sales' }] }] }) });
    assert.equal(res.status, 200);
    const { board } = await g.get('board', { page: 'steam' });
    assert.ok(board.panels.every((p) => p.empty && /no store connected/.test(p.why)));
  } finally {
    await g.close();
  }
});

test("store vitals next to what Glitchless measured, by version, with a line where they disagree", async () => {
  // Google Play's daily vitals by version code (a day read before the code's name was known has none), and the App Store's
  // by version, written as the cloud's syncs write them.
  const extra = async (data, sc) => {
    const days = [3, 2].map((d) => new Date(sc.now - d * DAY).toISOString().slice(0, 10));
    const vitals = days.flatMap((day, i) => [
      { metric: 'crash_rate', value: 0.6, day, build: '141', version: i ? '1.4.1' : null, users: 400, period: 'day' },
      { metric: 'crash_rate', value: 2.4, day, build: '142', version: '1.4.2', users: 300, period: 'day' },
      { metric: 'slow_rendering_20fps', value: 14, day, build: '142', version: '1.4.2', users: 300, period: 'day' },
      { metric: 'slow_rendering_20fps', value: 4, day, build: '141', version: '1.4.1', users: 400, period: 'day' },
    ]);
    await data.write('default', 'app_store', {
      reviews: [],
      vitals: [
        { metric: 'launch_time', value: 4200, version: '1.4.2', build: null, day: days[1], period: 'version', percentile: 'p50' },
        { metric: 'hang_rate', value: 4.1, version: '1.4.2', build: null, day: days[1], period: 'version', percentile: 'p50' },
      ],
      snapshots: { hangs: { day: days[1], build: '57', version: '1.4.2', signatures: [{ signature: 'ShaderCache::Compile', weight: 62 }] } },
      syncedAt: sc.now,
    });
    await data.write('default', 'google_play', { reviews: [], vitals, snapshots: { devices: { day: days[1], slow_rendering_by_gpu: [{ name: 'Mali-G52', rate: 21, users: 120 }] } }, syncedAt: sc.now });
  };
  const g = await storeGame({ extra: async (data, sc) => extra(data, sc) });
  try {
    const q = await g.get('store_vitals', { store: 'app_store' });
    assert.deepEqual([q.store, q.rows.length, q.rows[0].version], ['app_store', 1, '1.4.2']);
    assert.deepEqual(q.columns.map((c) => c.key), ['hang_rate:p50', 'launch_time:p50']);
    assert.equal(q.hangs.signatures[0].weight, 62);
    const m = q.rows[0].glitchless;
    assert.ok(m.sessions > 0 && m.frame_p95 > 0 && m.ttff_p50 == null, 'the scenario sends no time to first frame: no launch comparison');
    assert.deepEqual(q.rows[0].notes, []);
    const play = await g.get('store_vitals', { store: 'google_play' });
    assert.deepEqual(play.rows.map((r) => [r.version, r.build, r.store.crash_rate]), [['1.4.2', '142', 2.4], ['1.4.1', '141', 0.6]], 'by version code; 141 named by its later day');
    const notes = play.rows[0].notes;
    assert.deepEqual(notes.map((n) => n.metric).sort(), ['crash_rate', 'slow_rendering_20fps']);
    assert.match(notes.find((n) => n.metric === 'crash_rate').says, /^Glitchless recorded [\d.]+% of sessions crashing on 1\.4\.2, Google Play counts 2\.4% of users: Glitchless also counts a stopped game loop/);
    assert.match(notes.find((n) => n.metric === 'slow_rendering_20fps').says, /^Google Play counts 14% of users with slow rendering \(under 20 fps\) on 1\.4\.2, Glitchless measured [\d.]+% of sessions/);
    assert.deepEqual(play.devices.slow_rendering_by_gpu[0], { name: 'Mali-G52', rate: 21, users: 120 });
    assert.deepEqual((await g.get('store_vitals', { store: 'google_play', version: '1.4.1' })).rows.map((r) => r.version), ['1.4.1']);
    assert.match((await g.get('store_vitals', { store: 'steam' })).why, /Steam reports no vitals/);
  } finally {
    await g.close();
  }
});

test("the Microsoft Store: its page, reviews by package version, its crash rate in devices next to Glitchless's, the heaviest failures, its ratings and its acquisitions", async () => {
  const extra = async (data, sc) => {
    const day = (n) => new Date(sc.now - n * DAY).toISOString().slice(0, 10);
    const review = (i, ts, version, rating, text, xbox = false) => ({ store: 'microsoft_store', id: `ms-${i}`, ts, up: rating >= 4, rating, lang: null, ...reviewText(text), version, device: { model: xbox ? 'Xbox Series X|S' : 'Surface Laptop 5', os: xbox ? null : 'Windows 11', cpu: null, gpu: null, ram_mb: null }, microsoft_store: { package_version: `${version}.0`, market: 'US', device_type: xbox ? 'Console-Xbox Series X' : 'PC', xbox, revised: false } });
    const vitals = [1, 2].flatMap((n) => [
      { metric: 'crash_rate', value: 2.4, day: day(n), build: '1.4.2.0', version: '1.4.2', users: 350, period: 'day' },
      { metric: 'unresponsive_rate', value: 1.2, day: day(n), build: '1.4.2.0', version: '1.4.2', users: 350, period: 'day' },
      { metric: 'crash_reports', value: 10.5, day: day(n), build: '1.4.2.0', version: '1.4.2', users: 350, period: 'day' },
      { metric: 'crash_rate', value: 0.5, day: day(n), build: '1.4.1.0', version: '1.4.1', users: 60, period: 'day' },
    ]);
    const sales = [1, 2].map((n) => ({ day: day(n), units: 9, returns: null, kinds: { Paid: 6, 'Xbox Game Pass': 3, Iap: 2 }, xbox: n === 1 ? 1 : 0, addons: 2, addons_by: { 'Cave Pack': 2 }, paid_usd: null, addons_usd: null }));
    await data.write('default', 'microsoft_store', {
      reviews: [review(1, sc.now - DAY, '1.4.2', 1, 'Since the update the caves stutter on my PC.'), review(2, sc.now - 2 * DAY, '1.4.2', 5, 'Great on my Series X', true), review(3, sc.now - 5 * DAY, '1.4.1', 4, 'Fun and fair.')],
      vitals,
      sales,
      snapshots: { rating: { day: day(0), at: sc.now, from: day(13), days: { [day(1)]: [2, 0, 0, 1, 3], [day(2)]: [0, 0, 1, 1, 2], [day(40)]: [9, 0, 0, 0, 0] } }, failures: { day: day(0), from: day(13), to: day(0), version: '1.4.2', build: '1.4.2.0', failures: [{ name: 'APPLICATION_FAULT_c0000005_CaveRun.exe!ShaderCache::Compile', symbol: 'CaveRun.exe!ShaderCache::Compile', type: 'crash', devices: 34, events: 43 }] } },
      syncedAt: sc.now,
    });
  };
  const g = await storeGame({ extra });
  try {
    const { board } = await g.get('board', { page: 'microsoft-store' });
    assert.deepEqual(board.panels.map((p) => p.type), ['store_score', 'store_sales', 'stat', 'store_reviews', 'store_vitals', 'frame_time']);
    const [score, sales, , reviews, vitals] = board.panels;
    assert.deepEqual([score.title, score.overall.count, score.overall.average, score.overall.stars, score.synced.reviews], ['Microsoft Store rating', 10, 3.8, [2, 0, 1, 2, 5], 3], "the window's ratings only, not the day 40 days back");
    assert.match(score.notes[0], /every rating players gave in this window, with or without a review/);
    assert.deepEqual([sales.title, sales.totals.units, sales.totals.xbox, sales.totals.addons, sales.totals.kinds, sales.totals.top_addons], ['Acquisitions and add-ons', 18, 1, 4, { Paid: 12, 'Xbox Game Pass': 6, Iap: 4 }, [{ name: 'Cave Pack', count: 4 }]]);
    assert.deepEqual(sales.sales_series.map((x) => x.label), ['Acquisitions', 'Add-on acquisitions']);
    assert.ok(sales.notes.some((n) => /1 of the 18 acquisitions were on an Xbox console/.test(n)));
    assert.deepEqual(reviews.builds.map((b) => [b.version, b.reviews]), [['1.4.2', 2], ['1.4.1', 1]], 'by the version each review names');
    assert.ok(reviews.builds[0].sessions > 0, 'next to the sessions measured on 1.4.2');
    assert.deepEqual(vitals.columns.map((c) => c.label), ['Crash rate', 'Stopped responding', 'Crash reports']);
    assert.deepEqual(vitals.rows.map((r) => [r.version, r.build, r.store.crash_rate, r.store.crash_reports]), [['1.4.2', '1.4.2.0', 2.4, 21], ['1.4.1', '1.4.1.0', 0.5, undefined]], 'rates weighted by devices, reports added up');
    assert.match(vitals.rows[0].notes.find((n) => n.metric === 'crash_rate').says, /^Glitchless recorded [\d.]+% of sessions crashing on 1\.4\.2, Microsoft Store counts 2\.4% of devices/);
    assert.equal(vitals.failures.failures[0].symbol, 'CaveRun.exe!ShaderCache::Compile');
    assert.match(vitals.about, /Xbox consoles aren't in them/);
    const q = await g.get('store_reviews', { store: 'microsoft_store', device: 'xbox' });
    assert.deepEqual(q.reviews.map((r) => [r.version, r.microsoft_store.xbox]), [['1.4.2', true]]);
    const v = await g.get('store_vitals', { store: 'microsoft_store', version: '1.4.2.0' });
    assert.deepEqual([v.rows.map((r) => r.version), v.failures.version], [['1.4.2'], '1.4.2']);
    assert.equal((await g.get('store_sales', { store: 'microsoft_store' })).totals.units, 18);
  } finally {
    await g.close();
  }
  const saved = { pages: [{ id: 'overview', title: 'Overview', panels: [{ type: 'stat', metric: 'players' }] }] };
  assert.deepEqual(withStorePage(saved, 'microsoft_store').pages.map((p) => [p.id, (p.panels ?? []).map((x) => x.type).join(',')]), [['overview', 'stat'], ['microsoft-store', 'store_score,store_sales,stat,store_reviews,store_vitals']]);
});

test("withStorePage: a saved dashboard gets a store's page after its first, unless a page already shows that store", () => {
  const saved = { pages: [{ id: 'overview', title: 'Overview', panels: [{ type: 'stat', title: 'Players', metric: 'players' }] }, { id: 'app-store', title: 'Notes', view: 'events' }], currency: 'USD' };
  const next = withStorePage(saved, 'app_store');
  assert.deepEqual(next.pages.map((p) => p.id), ['overview', 'app-store-2', 'app-store'], 'a free id');
  assert.equal(next.currency, 'USD');
  assert.deepEqual(next.pages[1].panels.map((p) => p.type), ['store_reviews', 'store_vitals']);
  assert.deepEqual(validateDashboard(next).pages.map((p) => p.id), ['overview', 'app-store-2', 'app-store']);
  assert.deepEqual(withStorePage(saved, 'steam', { sales: true }).pages[1].panels.map((p) => p.type), ['store_reviews', 'store_players', 'store_sales']);
  assert.equal(withStorePage(next, 'app_store'), null, 'already there');
  assert.equal(withStorePage({ pages: [{ id: 'o', title: 'O', panels: [{ type: 'store_reviews' }] }] }, 'google_play'), null, 'a store panel naming no store shows it');
  assert.equal(withStorePage(null, 'steam'), null, 'the automatic dashboard has it already');
});

test("a full dashboard gets the store's pages that fit, Roblox's own before its Revenue page, and says which didn't", () => {
  assert.equal(MAX_PAGES, 20);
  const boards = (n) => ({ currency: 'ROBUX', pages: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, title: `Page ${i}`, panels: [{ type: 'stat', metric: 'players' }] })) });
  const ids = (d) => d.pages.map((p) => p.id);
  const fit = (d, store, opts) => storePagesThatFit(d, store, opts, MAX_PAGES);

  const full = boards(20);
  assert.deepEqual(fit(full, 'app_store'), { dashboard: null, left: ['App Store'] }, 'no room: nothing changes');
  assert.deepEqual(fit(full, 'roblox', { revenue: true }), { dashboard: null, left: ['Roblox', 'Revenue'] });
  assert.deepEqual(fit(full, 'roblox', { revenue: false }), { dashboard: null, left: ['Roblox'] }, 'by its address alone, there is no Revenue page to miss');
  assert.deepEqual(fit(full, 'revenuecat'), { dashboard: null, left: ['Revenue'] });

  const one = fit(boards(19), 'roblox', { revenue: true });
  assert.deepEqual(one.left, ['Revenue']);
  assert.deepEqual(ids(one.dashboard), ['p0', 'roblox', ...ids(boards(19)).slice(1)], "Roblox's own page, after the first");
  assert.ok(one.dashboard.pages[1].panels.some((x) => x.type === 'store_revenue' && x.measure === 'retention'), 'with the retention it reads');
  assert.equal(one.dashboard.currency, 'ROBUX');
  assert.equal(validateDashboard(one.dashboard).pages.length, 20);

  const two = fit(boards(18), 'roblox', { revenue: true });
  assert.deepEqual([two.left, ids(two.dashboard).slice(0, 3)], [[], ['p0', 'roblox', 'revenue']]);
  assert.deepEqual(fit(boards(18), 'roblox', { revenue: true }).dashboard, withStorePage(boards(18), 'roblox', { revenue: true }), 'with room, as withStorePage');

  // Already showing Roblox: only its Revenue page is missing.
  const shown = { pages: [...boards(19).pages, { id: 'rb', title: 'Players on Roblox', panels: [{ type: 'store_score', store: 'roblox' }] }] };
  assert.deepEqual(fit(shown, 'roblox', { revenue: true }), { dashboard: null, left: ['Revenue'] });
  assert.deepEqual(fit(shown, 'app_store'), { dashboard: null, left: ['App Store'] });
  assert.deepEqual(fit(withStorePage(boards(1), 'app_store'), 'app_store'), { dashboard: null, left: [] }, 'nothing to add');
  assert.deepEqual(fit(null, 'app_store'), { dashboard: null, left: [] }, 'the automatic dashboard has them already');

  // A Revenue page of another source keeps its name when Roblox's Revenue page is the one left out.
  const rc = withStorePage(boards(18), 'revenuecat');
  assert.equal(rc.pages.length, 19);
  const kept = fit(rc, 'roblox', { revenue: true });
  assert.deepEqual(kept.left, ['Roblox revenue'], 'named, next to the other');
  assert.equal(kept.dashboard.pages.find((p) => p.panels?.some((x) => x.store === 'revenuecat')).title, 'Revenue');
});

test('an empty vitals panel says why: no App Store key, Apple not reporting yet, or Google Play running late', () => {
  const why = (store, keys) =>
    storePanel(Object.assign(buildContext([], { service: 'g', from: 0, to: 1, type: 'all' }), { stores: { [store]: { store, synced_at: 1, keys, reviews: [], hours: [], vitals: [], versions: [] } } }), { type: 'store_vitals', store }).why;
  assert.match(why('app_store', { api: false }), /need an App Store Connect API key/);
  assert.match(why('app_store', { api: true }), /Apple publishes them for a version once enough people have used it/);
  assert.match(why('google_play', {}), /a day or two late/);
});
