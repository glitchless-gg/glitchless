// A service is matched as intake stores it, in lower case (SPEC §2): a game whose init sends "Zoomies" is read, and
// its dashboard, branding and backgrounds saved, with "Zoomies", "zoomies" or "ZOOMIES" alike. Before, intake stored
// "zoomies" but every other route took the name as given, so a dashboard an agent saved as "Zoomies" before the game
// sent anything was never the one the game showed, and reads under "Zoomies" found nothing. The game's servers (its
// companion service) and a share link stored with a capital letter go the same way. Every store answers alike.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { parsePayload, serviceKey } from '../src/ingest.js';
import { AuthError } from '../src/auth.js';
import { validateDashboard } from '../src/board.js';
import { checkImage } from '../src/brand.js';
import { mapUpload } from '../src/maps.js';
import { moveLegacy, legacyMover } from '../src/legacy-services.js';
import { STORES, fileStore } from './helpers/stores.js';
import { png } from './helpers/images.js';

const NOW = Date.now();
const FROM = NOW - 3_600_000;
const TO = NOW + 60_000;

test('intake and every route share one rule: lower case, nothing else changed', () => {
  assert.equal(serviceKey('Zoomies'), 'zoomies');
  assert.equal(serviceKey('Pup Dash 2'), 'pup dash 2', 'spaces and digits stay as sent');
  assert.equal(serviceKey(' Zoomies '), ' zoomies ', 'intake trims nothing, so neither does a read');
  assert.equal(serviceKey(null), null);
  const player = parsePayload({ service: 'Zoomies', session_id: 's_1', events: [] });
  assert.equal(player.envelope.service, 'zoomies');
  const server = parsePayload({ service: 'Zoomies', session_id: 's_2', role: 'server', events: [] });
  assert.equal(server.envelope.service, 'zoomies.server', "a game's servers go under its companion, lowercased first");
});

const SHARE = { id: 'share-1', service: 'Zoomies', page: 'runs' };
const readers = {
  writer: { projectId: 'p1', scopes: ['read', 'dashboard', 'delete'] },
  // A share link made before links were stored in lower case: its service as the agent typed it.
  share: { projectId: 'p1', scopes: ['read'], share: SHARE, keyId: 'share', rps: 1000 },
};
const auth = {
  resolveIngest: () => ({ projectId: 'p1' }),
  resolveReader(req) {
    const r = readers[req.headers['x-test-reader'] ?? 'writer'];
    if (!r) throw new AuthError(401, 'no key');
    return r;
  },
};

const DASHBOARD = {
  pages: [
    { id: 'runs', title: 'Runs', icon: 'play', panels: [{ type: 'stat', title: 'Fetches', event: 'fetch' }] },
    { id: 'errors', title: 'Errors', view: 'errors' },
  ],
};

for (const [kind, make] of Object.entries(STORES)) {
  test(`${kind} store: a dashboard saved as "Zoomies" before any data is the one the game that sends "Zoomies" shows, and every read finds it in any case`, async () => {
    const made = await make({ legacyProject: null });
    const server = http.createServer(createApp({ store: made.store, auth, logger: { warn() {}, error() {} } }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, p, { who = 'writer', body, type = 'application/json' } = {}) => {
      const res = await fetch(base + p, { method, headers: { 'x-test-reader': who, 'x-glitchless-client': 'test', 'content-type': type }, ...(body ? { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}) });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {}
      return { status: res.status, json };
    };
    const get = (name, service, params = {}, who = 'writer') => call('GET', `/v1/query/${name}?${new URLSearchParams({ ...(service ? { service } : {}), from: FROM, to: TO, ...params })}`, { who });
    const send = (payload) => call('POST', '/v1/intake?token=gl_pub_dev', { body: { env: 'prod', version: '1.0.0', ...payload } });
    try {
      // The agent saves the dashboard first, under the name the game's init sends.
      const saved = await call('PUT', `/v1/dashboard?service=${encodeURIComponent('Zoomies')}`, { body: DASHBOARD });
      assert.equal(saved.status, 200);
      assert.equal(saved.json.service, 'zoomies', 'saved under the service as intake stores it');
      assert.equal((await call('GET', '/v1/dashboard?service=ZOOMIES')).json.dashboard.pages[0].id, 'runs');

      // Then the game sends, as "Zoomies".
      const ts = NOW - 600_000;
      const events = [{ type: 'session_start', ts, session_type: 'user' }, ...[1, 2, 3].map((i) => ({ type: 'custom', ts: ts + i * 1000, name: 'fetch', attrs: { toy: i % 2 ? 'ball' : 'stick' } })), { type: 'session_end', ts: ts + 9000, reason: 'quit' }];
      assert.equal((await send({ service: 'Zoomies', session_id: 's_zoom_1', player_id: 'p_1', events })).status, 202);
      // And its dedicated server, also as "Zoomies".
      const window = { type: 'server_window', ts: ts + 5000, duration_s: 5, ticks: 150, tick_hz: 30, tick_p50: 14, tick_p95: 20, tick_max: 22, late: 0, players: 1, players_max: 1, mem_mb: 120, cpu_pct: 30 };
      assert.equal((await send({ service: 'Zoomies', role: 'server', session_id: 'srv_1', events: [{ type: 'session_start', ts, session_type: 'user', server: { tick_hz: 30, max_players: 8, build: 'dedicated' } }, window] })).status, 202);
      await made.settle?.();

      // One game, its servers under it; nothing stored as "Zoomies".
      const { services } = (await get('services')).json;
      assert.deepEqual(services.map((s) => [s.service, s.server?.service ?? null]), [['zoomies', 'zoomies.server']]);

      // The game's own dashboard, with no service named (the game that sent last) and in any case.
      for (const service of [null, 'Zoomies', 'zoomies', 'ZOOMIES']) {
        const { dashboard } = (await get('dashboard', service)).json;
        assert.equal(dashboard.source, 'saved', `the saved dashboard for service ${service}`);
        assert.deepEqual(dashboard.pages.map((p) => p.id), ['runs', 'errors']);
        const { board, meta } = (await get('board', service)).json;
        assert.equal(meta.service, 'zoomies');
        assert.equal(board.source, 'saved');
        assert.equal(board.page, 'runs');
      }

      // Reads in either case find the data: the game's own events, its players, its servers.
      for (const service of ['Zoomies', 'zoomies']) {
        const ev = (await get('events', service)).json;
        assert.equal(ev.events.find((e) => e.name === 'fetch')?.count, 3, `glitchless_events with ${service}`);
        assert.equal((await get('overview', service)).json.kpis.sessions, 1, `overview with ${service}`);
        const srv = (await get('servers', service)).json;
        assert.equal(srv.meta.companion, 'zoomies.server', `servers with ${service}`);
      }
      assert.equal((await get('servers', 'Zoomies.Server')).json.meta.service, 'zoomies.server', "the companion named outright, in any case, is the game's servers");

      // Branding and a heatmap background saved as "Zoomies" are the game's.
      assert.equal((await call('PUT', '/v1/brand?service=Zoomies', { body: { accent: '#E4572E' } })).json.brand.accent, '#e4572e');
      assert.equal((await call('GET', '/v1/brand?service=zoomies')).json.brand.accent, '#e4572e');
      const bg = await call('PUT', '/v1/maps?service=Zoomies&min=0,0&max=100,100', { body: png(64, 64), type: 'image/png' });
      if (bg.status !== 501) {
        assert.equal(bg.status, 201, JSON.stringify(bg.json));
        assert.equal(bg.json.service, 'zoomies');
        assert.equal((await call('GET', '/v1/maps?service=zoomies')).json.maps.filter((m) => m.uploaded).length, 1);
        // Its length is checked as sent, as intake checks it: 128 of "İ" is a name intake takes (256 once lowercased).
        const long = encodeURIComponent('İ'.repeat(128));
        assert.equal((await call('PUT', `/v1/maps?service=${long}&min=0,0&max=100,100`, { body: png(64, 64), type: 'image/png' })).status, 201);
        assert.equal((await call('GET', `/v1/maps?service=${long}`)).json.maps.filter((m) => m.uploaded).length, 1);
        assert.equal((await call('PUT', `/v1/maps?service=${'x'.repeat(129)}&min=0,0&max=100,100`, { body: png(64, 64), type: 'image/png' })).status, 400);
      }

      // A share link stored as "Zoomies" shows the game's board; a link never reaches another game's.
      const shared = await get('board', 'zoomies', {}, 'share');
      assert.equal(shared.status, 200, JSON.stringify(shared.json));
      assert.equal(shared.json.board.page, 'runs');
      assert.equal((await get('board', 'Zoomies', {}, 'share')).status, 200);
      assert.deepEqual((await get('services', null, {}, 'share')).json.services.map((s) => s.service), ['zoomies']);
      assert.equal((await get('board', 'starlift', {}, 'share')).status, 403);

      // The live tail named "Zoomies" streams the game's events, here a player's bug report.
      const tail = await fetch(`${base}/v1/live?service=Zoomies`, { headers: { 'x-test-reader': 'writer' } });
      const stream = tail.body.getReader();
      assert.equal((await send({ service: 'Zoomies', session_id: 's_zoom_2', player_id: 'p_2', events: [{ type: 'bug_report', ts: NOW - 1000, note: 'the ball went through the fence' }] })).status, 202);
      let streamed = '';
      while (!streamed.includes('through the fence')) streamed += new TextDecoder().decode((await stream.read()).value);
      await stream.cancel();

      // The report, listed and deleted as "Zoomies" (a player asked), where before the delete found nothing.
      const { reports } = (await get('reports', 'Zoomies')).json;
      assert.deepEqual(reports.map((r) => r.note), ['the ball went through the fence']);
      assert.equal((await call('DELETE', `/v1/report?service=Zoomies&id=${reports[0].id}`)).status, 200);
      assert.deepEqual((await get('reports', 'zoomies')).json.reports, []);

      // An upload link made for "Zoomies" saves the game's logo.
      const link = await call('POST', '/v1/uploads?service=Zoomies&slot=logo');
      assert.equal(link.status, 201, JSON.stringify(link.json));
      assert.equal(link.json.upload.service, 'zoomies');
      assert.equal((await call('PUT', link.json.upload.path, { who: 'nobody', body: png(32, 32), type: 'image/png' })).status, 200);
      assert.equal((await call('GET', '/v1/brand?service=zoomies')).json.brand.logo.type, 'image/png');

      // Resetting "Zoomies" (glitchless_set_dashboard's reset) goes back to the automatic dashboard.
      assert.equal((await call('DELETE', '/v1/dashboard?service=Zoomies')).json.dashboard, null);
      assert.equal((await get('dashboard', 'zoomies')).json.dashboard.source, 'auto');

      // Clearing "Zoomies" clears the game, where before it cleared nothing.
      if (made.clears !== false) {
        assert.equal((await call('DELETE', '/v1/data?service=Zoomies')).json.cleared, 'zoomies');
        await made.settle?.();
        assert.equal((await get('events', 'zoomies')).json.events.length, 0);
      }
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      made.close?.();
    }
  });
}

// Saved on a server from before routes lowercased a service: under the name as the agent gave it.
async function savedBefore(store) {
  const old = (pages) => ({ ...validateDashboard({ pages }), updated_at: 1, updated_by: 'older server' });
  await store.putDashboard('p1', 'Zoomies', old(DASHBOARD.pages));
  const logo = png(16, 16);
  await store.putBrandImage('p1', 'Zoomies', 'logo', logo);
  await store.putBrand('p1', 'Zoomies', { accent: '#123456', logo: checkImage('logo', logo), updated_at: 1, updated_by: 'older server' });
  if (store.putMap) await store.putMap('p1', mapUpload('Zoomies', new URLSearchParams('min=0,0&max=100,100'), png(64, 64)));
  // A game whose agent saved again in lower case: a clash, left as it is, so the lowercase one shows.
  await store.putDashboard('p1', 'Starlift', old([{ id: 'old', title: 'Old', panels: [{ type: 'stat', metric: 'sessions' }] }]));
  await store.putDashboard('p1', 'starlift', old([{ id: 'new', title: 'New', panels: [{ type: 'stat', metric: 'sessions' }] }]));
  // A background with nothing else under its name.
  if (store.putMap) await store.putMap('p1', mapUpload('Pup Dash', new URLSearchParams('min=0,0&max=10,10'), png(32, 32)));
  return logo;
}

async function serve(store, { logger = { warn() {}, error() {} } } = {}) {
  const server = http.createServer(createApp({ store, auth, logger }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { who = 'writer', body } = {}) => {
    const res = await fetch(base + p, { method, headers: { 'x-test-reader': who, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const buf = Buffer.from(await res.arrayBuffer());
    let json = null;
    try {
      json = JSON.parse(buf.toString());
    } catch {}
    return { status: res.status, json, buf };
  };
  return { call, close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))) };
}

for (const [kind, make] of Object.entries(STORES)) {
  test(`${kind} store: a dashboard, branding and background saved as "Zoomies" before routes lowercased it are the game's, read, replaced and reset by either name, and a reset stays reset`, async () => {
    const made = await make({ legacyProject: null });
    const { store } = made;
    const logo = await savedBefore(store);
    assert.deepEqual((await store.legacyServices('p1')).sort(), kind === 'file' ? ['Pup Dash', 'Starlift', 'Zoomies'] : ['Starlift', 'Zoomies']);
    let app = await serve(store);
    try {
      // Found under either name, before any data arrives, and an old share link to a page only it has still shows it.
      for (const service of ['Zoomies', 'zoomies']) {
        assert.deepEqual((await app.call('GET', `/v1/dashboard?service=${service}`)).json.dashboard.pages.map((p) => p.id), ['runs', 'errors'], service);
        assert.equal((await app.call('GET', `/v1/query/dashboard?service=${service}&from=${FROM}&to=${TO}`)).json.dashboard.source, 'saved');
      }
      assert.equal((await app.call('GET', `/v1/query/board?from=${FROM}&to=${TO}`, { who: 'share' })).json.board.page, 'runs');
      const { brand } = (await app.call('GET', '/v1/brand?service=Zoomies')).json;
      assert.equal(brand.accent, '#123456');
      assert.deepEqual((await app.call('GET', brand.logo.url)).buf, logo);
      if (store.putMap) assert.equal((await app.call('GET', '/v1/maps?service=zoomies')).json.maps.filter((m) => m.uploaded).length, 1);
      // Where both were saved, the lowercase one.
      assert.deepEqual((await app.call('GET', '/v1/dashboard?service=Starlift')).json.dashboard.pages.map((p) => p.id), ['new']);

      // Moved: nothing is left under the names with capitals, but a clash (left for someone to settle), and a background
      // with nothing else under its name on a store that can't list backgrounds (Glitchless Cloud's script finds those).
      assert.equal(await store.getDashboard('p1', 'Zoomies'), null);
      assert.equal((await store.getDashboard('p1', 'Starlift')).pages[0].id, 'old', 'a clash: nothing deleted');
      assert.equal(await store.getBrand('p1', 'Zoomies'), null);
      // (The file store keeps an image as a file named for the service, so on a filesystem that ignores case the two names
      // are one file, which the game's logo is.)
      if (kind !== 'file') assert.equal(await store.getBrandImage('p1', 'Zoomies', 'logo'), null);
      assert.deepEqual(await store.getBrandImage('p1', 'zoomies', 'logo'), logo);
      if (store.putMap) {
        assert.deepEqual(await store.getMaps('p1', 'Zoomies'), []);
        assert.equal((await store.getMaps('p1', 'pup dash')).length, kind === 'file' ? 1 : 0);
      }
      assert.deepEqual(await store.legacyServices('p1'), ['Starlift']);

      // A save replaces it, a reset deletes it, and a server started later finds nothing to bring back.
      const next = { pages: [{ id: 'fetch', title: 'Fetch', panels: [{ type: 'stat', title: 'Fetches', event: 'fetch' }] }] };
      assert.equal((await app.call('PUT', '/v1/dashboard?service=Zoomies', { body: next })).status, 200);
      assert.deepEqual((await app.call('GET', '/v1/dashboard?service=zoomies')).json.dashboard.pages.map((p) => p.id), ['fetch']);
      assert.equal((await app.call('DELETE', '/v1/dashboard?service=Zoomies')).status, 200);
      await app.close();
      app = await serve(store);
      assert.equal((await app.call('GET', '/v1/dashboard?service=Zoomies')).json.dashboard, null);
      assert.equal((await app.call('GET', `/v1/query/dashboard?service=zoomies&from=${FROM}&to=${TO}`)).json.dashboard.source, 'auto');
    } finally {
      await app.close();
      made.close?.();
    }
  });
}

test('a move stopped half way is finished by the next, and a dry run writes nothing', async () => {
  const { store } = fileStore({ legacyProject: null });
  await savedBefore(store);
  assert.deepEqual(await moveLegacy(store, 'p1', 'Zoomies', { dryRun: true }), [
    { what: 'dashboard', did: 'moved' },
    { what: 'brand', did: 'moved' },
    { what: 'background', did: 'moved' },
  ]);
  assert.equal(await store.getDashboard('p1', 'zoomies'), null, 'a dry run writes nothing');
  // Copied, then stopped before the old one went: the next move sees its own copy (the same) and deletes the old one.
  await store.putDashboard('p1', 'zoomies', await store.getDashboard('p1', 'Zoomies'));
  assert.deepEqual((await moveLegacy(store, 'p1', 'Zoomies')).map((d) => `${d.what} ${d.did}`), ['dashboard moved', 'brand moved', 'background moved']);
  assert.equal((await store.getDashboard('p1', 'zoomies')).pages[0].id, 'runs');
  assert.equal(await store.getDashboard('p1', 'Zoomies'), null);
  assert.deepEqual(await moveLegacy(store, 'p1', 'Zoomies'), []);
  assert.deepEqual(await moveLegacy(store, 'p1', 'zoomies'), [], 'a lowercase name is where things go, never moved');
});

// Clashes: the lowercase name has its own, or two spellings have one each. The server never deletes or overwrites one:
// the lowercase one keeps showing (none where only spellings with capitals have one) and it says so once, by project
// and kind. Only a settle (Glitchless Cloud's script with --yes) resolves them, keeping the newer.
const saved = (id, at) => ({ ...validateDashboard({ pages: [{ id, title: id, panels: [{ type: 'stat', metric: 'sessions' }] }] }), updated_at: at, updated_by: 'older server' });
const CLASHES = {
  'the lowercase one newer': { saved: [['batting lab', 'lower', 5000], ['Batting Lab', 'title', 1000]], shows: 'lower', kept: 'lower' },
  'the one with capitals newer': { saved: [['batting lab', 'lower', 1000], ['Batting Lab', 'title', 5000]], shows: 'lower', kept: 'title' },
  'two spellings, "Batting Lab" newer': { saved: [['BATTING LAB', 'upper', 1000], ['Batting Lab', 'title', 2000]], shows: null, kept: 'title' },
  'two spellings, "BATTING LAB" newer': { saved: [['BATTING LAB', 'upper', 2000], ['Batting Lab', 'title', 1000]], shows: null, kept: 'upper' },
};
const ACCENT = { lower: '#111111', title: '#222222', upper: '#333333' };
const LOGO = { lower: png(8, 8), title: png(12, 12), upper: png(16, 16) };

for (const [kind, make] of Object.entries(STORES)) {
  for (const [label, c] of Object.entries(CLASHES)) {
    test(`${kind} store, a clash, ${label}: the server deletes nothing and the lowercase one shows; settling keeps the newer`, async () => {
      const made = await make({ legacyProject: null });
      const { store } = made;
      // The file store keeps an image as a file named for the service: on a filesystem that ignores case, two spellings'
      // logos are one file from the start, so images are checked on the other stores only.
      const images = kind !== 'file';
      for (const [name, id, at] of c.saved) {
        await store.putDashboard('p1', name, saved(id, at));
        if (images) await store.putBrandImage('p1', name, 'logo', LOGO[id]);
        await store.putBrand('p1', name, { accent: ACCENT[id], ...(images ? { logo: checkImage('logo', LOGO[id]) } : {}), updated_at: at });
        if (store.putMap) await store.putMap('p1', mapUpload(name, new URLSearchParams('min=0,0&max=100,100'), png(32, 32), at));
      }
      const all = async () => {
        const out = [];
        for (const [name] of c.saved) {
          out.push((await store.getDashboard('p1', name))?.pages[0].id ?? null, (await store.getBrand('p1', name))?.accent ?? null);
          if (images) out.push((await store.getBrandImage('p1', name, 'logo'))?.length ?? null);
          if (store.putMap) out.push((await store.getMaps('p1', name)).filter((m) => m.uploaded).map((m) => m.ts).join());
        }
        return out;
      };
      const before = await all();
      const warned = [];
      const app = await serve(store, { logger: { warn: (...a) => warned.push(a.join(' ')), error() {} } });
      try {
        for (let i = 0; i < 2; i++) {
          const shown = (await app.call('GET', '/v1/dashboard?service=Batting%20Lab')).json.dashboard;
          assert.equal(shown?.pages[0].id ?? null, c.shows);
          assert.equal((await app.call('GET', '/v1/brand?service=batting%20lab')).json.brand?.accent ?? null, c.shows && ACCENT[c.shows]);
        }
      } finally {
        await app.close();
      }
      assert.deepEqual(await all(), before, 'nothing deleted or overwritten');
      const kinds = ['dashboard', 'brand', ...(store.putMap ? ['background'] : [])];
      assert.deepEqual(warned, kinds.map((w) => `[legacy services] project p1: a ${w} saved under more than one spelling of a game's name is left as it is (the lowercase one shows)`), 'once a kind, no names');

      // Settled (the script with --yes): the newer stays under the lowercase name, the rest go.
      const names = c.saved.map(([n]) => n).filter((n) => n !== 'batting lab');
      const plan = await moveLegacy(store, 'p1', names, { settle: true, dryRun: true });
      assert.deepEqual(await all(), before, 'a dry run writes nothing');
      const done = await moveLegacy(store, 'p1', names, { settle: true });
      assert.deepEqual(done, plan);
      const keptBy = c.kept === 'lower' ? 'lowercase' : 'capitals';
      assert.deepEqual(done, kinds.map((what) => ({ what, did: 'clash', kept: keptBy, deleted: 1 })));
      const at = c.saved.find(([, id]) => id === c.kept)[2];
      assert.equal((await store.getDashboard('p1', 'batting lab')).pages[0].id, c.kept);
      assert.equal((await store.getBrand('p1', 'batting lab')).accent, ACCENT[c.kept]);
      if (images) assert.deepEqual(await store.getBrandImage('p1', 'batting lab', 'logo'), LOGO[c.kept]);
      if (store.putMap) assert.deepEqual((await store.getMaps('p1', 'batting lab')).filter((m) => m.uploaded).map((m) => [m.ts, m.service]), [[at, 'batting lab']]);
      for (const n of names) {
        assert.equal(await store.getDashboard('p1', n), null);
        assert.equal(await store.getBrand('p1', n), null);
        if (images) assert.equal(await store.getBrandImage('p1', n, 'logo'), null);
        if (store.putMap) assert.deepEqual(await store.getMaps('p1', n), []);
      }
      assert.deepEqual(await store.legacyServices('p1'), []);
      made.close?.();
    });
  }

  test(`${kind} store: a save that lands between the move's look and its copy is kept, and the old one stays`, async () => {
    const made = await make({ legacyProject: null });
    const { store } = made;
    await store.putDashboard('p1', 'Batting Lab', saved('old', 1000));
    await store.putBrand('p1', 'Batting Lab', { accent: '#222222', updated_at: 1000 });
    if (store.putMap) await store.putMap('p1', mapUpload('Batting Lab', new URLSearchParams('min=0,0&max=100,100'), png(32, 32), 1000));
    // Another server saves under the lowercase name just after this one looked and found nothing there.
    const racing = new Proxy(store, {
      get(target, prop) {
        const real = target[prop];
        if (prop === 'getDashboard' || prop === 'getBrand' || prop === 'getMaps') {
          return async (p, service) => {
            const found = await real.call(target, p, service);
            if (service !== 'batting lab') return found;
            if (prop === 'getDashboard') await target.putDashboard(p, service, saved('theirs', 9000));
            if (prop === 'getBrand') await target.putBrand(p, service, { accent: '#999999', updated_at: 9000 });
            if (prop === 'getMaps') await target.putMap(p, mapUpload(service, new URLSearchParams('min=0,0&max=100,100'), png(16, 16), 9000));
            return found;
          };
        }
        return typeof real === 'function' ? real.bind(target) : real;
      },
    });
    const done = await moveLegacy(racing, 'p1', 'Batting Lab');
    assert.deepEqual(done.map((d) => `${d.what} ${d.did}`), ['dashboard clash', 'brand clash', ...(store.putMap ? ['background clash'] : [])]);
    assert.equal((await store.getDashboard('p1', 'batting lab')).pages[0].id, 'theirs');
    assert.equal((await store.getBrand('p1', 'batting lab')).accent, '#999999');
    assert.equal((await store.getDashboard('p1', 'Batting Lab')).pages[0].id, 'old', 'the old one stays for a settle');
    assert.equal((await store.getBrand('p1', 'Batting Lab')).accent, '#222222');
    if (store.putMap) {
      assert.deepEqual((await store.getMaps('p1', 'batting lab')).map((m) => m.ts), [9000]);
      assert.equal((await store.getMaps('p1', 'Batting Lab')).length, 1);
    }
    made.close?.();
  });

  test(`${kind} store: a reset of a clashed name's lowercase dashboard lets a later server move the old one in`, async () => {
    // Pinned on purpose: with the lowercase one reset, nothing clashes, so a server started later moves the one with
    // capitals in. Settling the clash first (the script) is what makes a reset final.
    const made = await make({ legacyProject: null });
    const { store } = made;
    await store.putDashboard('p1', 'batting lab', saved('lower', 5000));
    await store.putDashboard('p1', 'Batting Lab', saved('title', 1000));
    let app = await serve(store);
    try {
      assert.equal((await app.call('DELETE', '/v1/dashboard?service=Batting%20Lab')).status, 200);
      assert.equal((await app.call('GET', '/v1/dashboard?service=batting%20lab')).json.dashboard, null, 'reset, in this server');
      await app.close();
      app = await serve(store);
      assert.equal((await app.call('GET', '/v1/dashboard?service=batting%20lab')).json.dashboard.pages[0].id, 'title', 'moved in by the next server');
    } finally {
      await app.close();
      made.close?.();
    }
  });
}

test('the stores refuse a copy where the item is there already (onlyNew), and write it where it is not', async () => {
  for (const [kind, make] of Object.entries(STORES)) {
    const made = await make({ legacyProject: null });
    const { store } = made;
    assert.notEqual(await store.putDashboard('p1', 'zoomies', saved('first', 1), { onlyNew: true }), false, kind);
    assert.equal(await store.putDashboard('p1', 'zoomies', saved('second', 2), { onlyNew: true }), false, kind);
    assert.equal((await store.getDashboard('p1', 'zoomies')).pages[0].id, 'first', kind);
    assert.notEqual(await store.putBrand('p1', 'zoomies', { accent: '#111111' }, { onlyNew: true }), false, kind);
    assert.equal(await store.putBrand('p1', 'zoomies', { accent: '#222222' }, { onlyNew: true }), false, kind);
    assert.equal((await store.getBrand('p1', 'zoomies')).accent, '#111111', kind);
    if (store.putMap) {
      const bg = (ts) => mapUpload('zoomies', new URLSearchParams('min=0,0&max=100,100'), png(32, 32), ts);
      assert.notEqual(await store.putMap('p1', bg(1), { onlyNew: true }), false, kind);
      assert.equal(await store.putMap('p1', bg(2), { onlyNew: true }), false, kind);
      assert.deepEqual((await store.getMaps('p1', 'zoomies')).map((m) => m.ts), [1], kind);
    }
    if (kind !== 'file') {
      assert.notEqual(await store.putBrandImage('p1', 'zoomies', 'logo', LOGO.lower, { onlyNew: true }), false, kind);
      assert.equal(await store.putBrandImage('p1', 'zoomies', 'logo', LOGO.upper, { onlyNew: true }), false, kind);
      assert.deepEqual(await store.getBrandImage('p1', 'zoomies', 'logo'), LOGO.lower, kind);
    }
    made.close?.();
  }
});

test('a look that fails is logged once and tried again only after a few minutes; one that worked is never repeated', async () => {
  const { store } = fileStore({ legacyProject: null });
  await store.putDashboard('p1', 'Batting Lab', saved('only', 1000));
  let scans = 0;
  const list = store.legacyServices.bind(store);
  store.legacyServices = async (p) => (scans++, list(p));
  const put = store.putDashboard.bind(store);
  store.putDashboard = async () => {
    throw new Error('AccessDenied');
  };
  // Through requests: five reads, all answered, one scan, one warning.
  const warned = [];
  const app = await serve(store, { logger: { warn: (...a) => warned.push(a.join(' ')), error() {} } });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await app.call('GET', '/v1/query/services')).status, 200);
  } finally {
    await app.close();
  }
  assert.deepEqual([scans, warned], [1, ['[legacy services] project p1: AccessDenied']]);

  // After retryMs, tried again; once it works, never again.
  let t = 0;
  const logs = [];
  const mover = legacyMover(store, { now: () => t, retryMs: 300_000, logger: { warn: (m) => logs.push(m) } });
  scans = 0;
  await mover('p1');
  await mover('p1');
  t = 299_999;
  await mover('p1');
  assert.equal(scans, 1);
  store.putDashboard = put;
  t = 300_000;
  await mover('p1');
  assert.equal(scans, 2);
  assert.equal((await store.getDashboard('p1', 'batting lab')).pages[0].id, 'only');
  t = 10_000_000;
  await Promise.all([mover('p1'), mover('p1'), mover('p1')]);
  assert.deepEqual([scans, logs.length], [2, 1]);
});

for (const [kind, make] of Object.entries(STORES)) {
  test(`${kind} store: two servers making the same copy at once finish the move, with no clash`, async () => {
    const made = await make({ legacyProject: null });
    const { store } = made;
    const bgOld = mapUpload('Batting Lab', new URLSearchParams('min=0,0&max=100,100'), png(32, 32), 1000);
    await store.putDashboard('p1', 'Batting Lab', saved('old', 1000));
    await store.putBrand('p1', 'Batting Lab', { accent: '#222222', updated_at: 1000 });
    if (store.putMap) await store.putMap('p1', bgOld);
    // The other server copies the same items just after this one looked under the lowercase name.
    const twin = new Proxy(store, {
      get(target, prop) {
        const real = target[prop];
        if (prop === 'getDashboard' || prop === 'getBrand' || prop === 'getMaps') {
          let first = true;
          return async (p, service) => {
            const found = await real.call(target, p, service);
            if (service !== 'batting lab' || !first) return found;
            first = false;
            if (prop === 'getDashboard') await target.putDashboard(p, service, await target.getDashboard(p, 'Batting Lab'));
            if (prop === 'getBrand') await target.putBrand(p, service, await target.getBrand(p, 'Batting Lab'));
            if (prop === 'getMaps') for (const m of await target.getMaps(p, 'Batting Lab')) await target.putMap(p, { ...m, service });
            return found;
          };
        }
        return typeof real === 'function' ? real.bind(target) : real;
      },
    });
    const done = await moveLegacy(twin, 'p1', 'Batting Lab');
    assert.deepEqual(done.map((d) => `${d.what} ${d.did}`), ['dashboard moved', 'brand moved', ...(store.putMap ? ['background moved'] : [])]);
    assert.equal((await store.getDashboard('p1', 'batting lab')).pages[0].id, 'old');
    assert.equal(await store.getDashboard('p1', 'Batting Lab'), null);
    assert.equal(await store.getBrand('p1', 'Batting Lab'), null);
    if (store.putMap) assert.deepEqual(await store.getMaps('p1', 'Batting Lab'), []);
    made.close?.();
  });
}
