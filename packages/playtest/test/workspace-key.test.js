// Playtests with a workspace key (gl_ws_…), against a stand-in for Glitchless Cloud: a real Glitchless server in this
// process behind a front that answers GET /v1/agent/games and, as the cloud does, refuses a workspace key's read that
// doesn't name the game in x-glitchless-project. A web run's summary and a whole Roblox run (fixtures/fake-studio-mcp.mjs)
// read back from the game that has the run's service; an open server and a game's own key never ask for the game list;
// the errors when no game, or two, have the service, and GLITCHLESS_GAME choosing only between those two; the key
// `glitchless-mcp login` saved, for its own server only; a server without workspace routes; the 401 hint; and keys never
// following a redirect.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../../server/src/app.js';
import { FileStore } from '../../../server/src/stores/file.js';

// Nothing here reads this computer's own sign-in, key or game.
process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-ws-config-'));
delete process.env.GLITCHLESS_API_KEY;
delete process.env.GLITCHLESS_GAME;
const { playtest, loadConfig } = await import('../src/index.js');
const { fetchSummary } = await import('../src/run.js');

const KEY = 'gl_ws_test_key';
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/fake-studio-mcp.mjs');

const store = new FileStore(fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-ws-store-')));
const app = http.createServer(createApp({ store, auth: { resolveIngest: () => ({ projectId: 'default' }), resolveReader: () => ({ projectId: 'default', scopes: ['read'] }) }, logger: { warn() {}, error() {} } }));
await new Promise((r) => app.listen(0, '127.0.0.1', r));
const appBase = `http://127.0.0.1:${app.address().port}`;

// The workspace's games: each game's client token, and the services its intake has seen (a service shows up with the
// game's first event, as on Glitchless Cloud).
const games = [
  { id: 'p_other', name: 'Other', token: 'gl_pub_other', services: new Set(['other']) },
  { id: 'p_race', name: 'Fake Race', token: 't', services: new Set() },
  { id: 'p_moon', name: 'Moon Hop', token: 'gl_pub_moon', services: new Set() },
];
const seen = { lists: 0, reads: [] };
const body = (req) => new Promise((r) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c)).on('end', () => r(Buffer.concat(chunks)));
});
const answer = (res, status, json) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json));
const front = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://front');
  const key = req.headers['x-glitchless-api-key'];
  if (url.pathname === '/v1/agent/games') {
    if (key !== KEY) return answer(res, 401, { error: 'invalid, revoked or expired workspace key' });
    seen.lists++;
    return answer(res, 200, { games: games.map((g) => ({ id: g.id, name: g.name, client_token: g.token, services: [...g.services].map((s) => ({ service: s, ...(s.endsWith('.server') ? { server_of: s.slice(0, -7) } : {}) })) })), intake: frontBase });
  }
  const bytes = await body(req);
  if (url.pathname === '/v1/intake') {
    const game = games.find((g) => g.token === url.searchParams.get('token'));
    if (!game) return answer(res, 401, { error: 'invalid or revoked client token' });
    game.services.add(JSON.parse(bytes.toString()).service.toLowerCase()); // as intake stores it (SPEC §2)
  } else if (url.pathname.startsWith('/v1/query/')) {
    const project = req.headers['x-glitchless-project'] || url.searchParams.get('project') || null;
    seen.reads.push({ path: url.pathname, service: url.searchParams.get('service'), key: key ?? null, project });
    if (!key && url.searchParams.get('service') === 'locked') return answer(res, 401, { error: 'sign in to the dashboard, or send a secret key (gl_sk_…) in x-glitchless-api-key' });
    if (key?.startsWith('gl_ws_')) {
      if (key !== KEY) return answer(res, 401, { error: 'invalid, revoked or expired workspace key' });
      if (!project) return answer(res, 403, { error: 'a workspace key reads one game at a time: name it in x-glitchless-project (GET /v1/agent/games lists them)' });
      if (!games.some((g) => g.id === project)) return answer(res, 403, { error: 'no access to this game' });
    }
  }
  const out = await fetch(`${appBase}${req.url}`, { method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json' }, ...(bytes.length ? { body: bytes } : {}) });
  res.writeHead(out.status, { 'content-type': out.headers.get('content-type') || 'application/json' }).end(Buffer.from(await out.arrayBuffer()));
});
await new Promise((r) => front.listen(0, '127.0.0.1', r));
const frontBase = `http://127.0.0.1:${front.address().port}`;
after(() => {
  front.close();
  app.close();
});

// Two finished bot runs of Moon Hop, as the browser SDK sends them.
async function webRuns(service = 'moon-hop', token = 'gl_pub_moon') {
  const ids = [];
  const t = Date.now() - 5_000;
  for (const seed of [7, 21]) {
    const session = `s_${service}_${seed}_${Math.random().toString(36).slice(2, 8)}`;
    ids.push(session);
    const events = [
      { type: 'session_start', ts: t, session_type: 'synthetic', device: { browser: 'Chrome', gpu: 'Apple M3 Max' } },
      { type: 'level_start', ts: t + 10, level: 'level-1' },
      { type: 'session_end', ts: t + 2_000, reason: 'quit' },
    ];
    const res = await fetch(`${frontBase}/v1/intake?token=${token}`, { method: 'POST', body: JSON.stringify({ service, env: 'playtest', version: '1.0.0', session_id: session, sdk: 'test', events }) });
    assert.equal(res.status, 202, await res.text());
  }
  return { ids, started: t };
}

test('a web run with a workspace key reads its summary from the game that sends as its service', async () => {
  const { ids, started } = await webRuns();
  const refused = await fetch(`${frontBase}/v1/query/sessions?service=moon-hop`, { headers: { 'x-glitchless-api-key': KEY } });
  assert.equal(refused.status, 403, 'the stand-in refuses a read that names no game, as Glitchless Cloud does');

  const lists = seen.lists;
  seen.reads.length = 0;
  const logged = [];
  const summary = await fetchSummary({ server: frontBase, api_key: KEY }, 'moon-hop', ids, started, { log: (m) => logged.push(m) });
  assert.equal(summary.sessions, 2, JSON.stringify(summary));
  assert.deepEqual(summary.runs.map((r) => r.ended), [true, true]);
  assert.deepEqual(seen.reads.map((r) => [r.path, r.project]), [['/v1/query/playtest', 'p_moon']]);
  assert.equal(seen.lists, lists + 1, 'the game list once');
  assert.ok(logged.some((m) => m.includes('"Moon Hop"')), logged.join('\n'));

  // An open server, or a game's own key, reads as before: no game list, no x-glitchless-project.
  seen.reads.length = 0;
  for (const api_key of [null, 'gl_sk_game_key']) assert.equal((await fetchSummary({ server: frontBase, api_key }, 'moon-hop', ids, started)).sessions, 2);
  assert.deepEqual(seen.reads.map((r) => [r.key, r.project]), [[null, null], ['gl_sk_game_key', null]]);
  assert.equal(seen.lists, lists + 1);
});

test('a Roblox run with a workspace key reads its play tests back, the players\' and the server\'s, from the game that has the service', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-ws-roblox-'));
  Object.assign(process.env, { FAKE_STUDIO_INTAKE: frontBase, FAKE_STUDIO_LOG: path.join(dir, 'studio.log') });
  const scenarios = [
    { name: 'seed 7', params: { autoplay: true, seed: 7, mode: 'ok' }, max_s: 10 },
    { name: 'seed 21', params: { autoplay: true, seed: 21, mode: 'ok' }, max_s: 10 },
  ];
  fs.writeFileSync(path.join(dir, 'glitchless.playtest.json'), JSON.stringify({ engine: 'roblox', studio: 'FakeRace', studio_mcp: [process.execPath, FAKE], server: frontBase, api_key: KEY, sessions_wait_s: 5, studio_wait_s: 2, scenarios }));
  assert.equal(games[1].services.size, 0, 'Fake Race has sent nothing before its play tests');
  seen.reads.length = 0;
  const lists = seen.lists;

  const saved = await playtest({ cwd: dir, saveAs: 'baseline' });
  const run = saved.candidate;
  assert.deepEqual(run.scenarios.map((s) => [s.session_ids.length, s.server_session_ids.length]), [[1, 1], [1, 1]]);
  assert.equal(run.summary.sessions, 2);
  assert.deepEqual(run.summary.errors.map((e) => [e.message, !!e.server]), [["<player>'s trophy is missing", true]], 'the server\'s errors are read from the same game');
  assert.ok(seen.reads.length >= 4, JSON.stringify(seen.reads));
  assert.ok(seen.reads.every((r) => r.key === KEY && r.project === 'p_race'), JSON.stringify(seen.reads));
  assert.ok(seen.reads.some((r) => r.service === 'fake-race.server'), 'and the server\'s own sessions');
  assert.equal(seen.lists, lists + 1, 'the game list once a run');

  // A place whose sends never land (here, nothing is sent) makes no service: the error names the workspace's games
  // and keeps Studio's own clue.
  Object.assign(process.env, { FAKE_STUDIO_SERVICE: 'lost-race', FAKE_STUDIO_SEND: '0' });
  try {
    fs.writeFileSync(path.join(dir, 'glitchless.playtest.json'), JSON.stringify({ engine: 'roblox', studio: 'FakeRace', studio_mcp: [process.execPath, FAKE], server: frontBase, api_key: KEY, sessions_wait_s: 1, studio_wait_s: 2, scenarios: scenarios.slice(0, 1) }));
    await assert.rejects(playtest({ cwd: dir }), /No game in your Glitchless Cloud workspace has sent as "lost-race"[\s\S]*Games: "Other" \(other\), "Fake Race" \(fake-race[^)]*\)[\s\S]*Studio's Output said:\n\[glitchless\] the intake answered HTTP 401/);
  } finally {
    delete process.env.FAKE_STUDIO_SERVICE;
    delete process.env.FAKE_STUDIO_SEND;
  }
});

test('with a workspace key: no game with the service, two of them, GLITCHLESS_GAME, and a wrong key say what to do', async () => {
  const cfg = () => ({ server: frontBase, api_key: KEY });
  await assert.rejects(fetchSummary(cfg(), 'nobody', ['s_x'], Date.now(), { timeoutMs: 100 }), /No game in your Glitchless Cloud workspace has sent as "nobody" to http:\/\/127\.0\.0\.1:\d+\. Games: "Other" \(other\), "Fake Race" \(.*\), "Moon Hop" \(moon-hop\)\.[\s\S]*check the service name/);

  games.push({ id: 'p_copy', name: 'Moon Hop Copy', token: 'gl_pub_copy', services: new Set() });
  const { ids, started } = await webRuns('moon-hop', 'gl_pub_copy');
  await assert.rejects(fetchSummary(cfg(), 'moon-hop', ids, started), /2 games in your Glitchless Cloud workspace send as "moon-hop": "Moon Hop", "Moon Hop Copy"\. Name the one this is with GLITCHLESS_GAME/);
  process.env.GLITCHLESS_GAME = 'moon hop copy';
  try {
    seen.reads.length = 0;
    await fetchSummary(cfg(), 'moon-hop', ids, started);
    assert.deepEqual(seen.reads.map((r) => r.project), ['p_copy']);
    process.env.GLITCHLESS_GAME = 'p_moon';
    seen.reads.length = 0;
    await fetchSummary(cfg(), 'moon-hop', ids, started);
    assert.deepEqual(seen.reads.map((r) => r.project), ['p_moon'], 'by id too');
    process.env.GLITCHLESS_GAME = 'Other';
    await assert.rejects(fetchSummary(cfg(), 'moon-hop', ids, started), /GLITCHLESS_GAME is "Other", which isn't one of the 2 games in your Glitchless Cloud workspace that send as "moon-hop": "Moon Hop", "Moon Hop Copy"\./, 'never a game that sends as something else');
  } finally {
    delete process.env.GLITCHLESS_GAME;
    games.pop();
  }
  // With one game sending as the service, GLITCHLESS_GAME (glitchless-mcp's own default game, often set for the whole
  // user) is no reason to read another game: that read would find no sessions and could pass a playtest that measured
  // nothing.
  process.env.GLITCHLESS_GAME = 'Other';
  try {
    seen.reads.length = 0;
    await fetchSummary(cfg(), 'moon-hop', ids, started);
    assert.deepEqual(seen.reads.map((r) => r.project), ['p_moon']);
  } finally {
    delete process.env.GLITCHLESS_GAME;
  }
  await assert.rejects(fetchSummary({ server: frontBase, api_key: 'gl_ws_revoked' }, 'moon-hop', ids, started), /Glitchless GET \/v1\/agent\/games: invalid, revoked or expired workspace key/);
  // No key at all, where the server wants one: how to sign in.
  await assert.rejects(fetchSummary({ server: frontBase, api_key: null }, 'locked', ids, started), /answered HTTP 401: .*sign in to the dashboard.*This server needs a key: on Glitchless Cloud, sign this computer in once with `npx -y glitchless-mcp login`/);
});

test('without a key given, the one `glitchless-mcp login` saved is used, for the server it was saved for only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-ws-project-'));
  const file = path.join(process.env.XDG_CONFIG_HOME, 'glitchless', 'credentials.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  assert.equal(loadConfig(dir, { server: frontBase }).api_key, null, 'nobody signed in');
  fs.writeFileSync(file, JSON.stringify({ url: `${frontBase}/`, token: 'gl_ws_saved', workspace: { id: 'w_1', name: 'Mine' }, scopes: ['read'] }));
  assert.equal(loadConfig(dir, { server: frontBase }).api_key, 'gl_ws_saved');
  assert.equal(loadConfig(dir, { server: 'http://127.0.0.1:1' }).api_key, null, 'never sent to another server');
  assert.equal(loadConfig(dir).api_key, null, 'nor to the default one');
  assert.equal(loadConfig(dir, { server: frontBase, api_key: 'gl_ws_given' }).api_key, 'gl_ws_given', 'a key given wins');
  fs.writeFileSync(path.join(dir, 'glitchless.playtest.json'), JSON.stringify({ server: frontBase }));
  assert.equal(loadConfig(dir).api_key, 'gl_ws_saved', 'the server from glitchless.playtest.json');
  fs.writeFileSync(file, '{ not json');
  assert.equal(loadConfig(dir).api_key, null);
});

test('a workspace key on a server without workspace routes (the open-source one) reads by service, as before', async () => {
  const { ids, started } = await webRuns('moon-hop', 'gl_pub_moon');
  const summary = await fetchSummary({ server: appBase, api_key: KEY }, 'moon-hop', ids, started);
  assert.equal(summary.sessions, ids.length);
});

test('a 401 without a key says where this computer is signed in, when that is another server', async () => {
  const file = path.join(process.env.XDG_CONFIG_HOME, 'glitchless', 'credentials.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ url: 'http://127.0.0.1:1/', token: 'gl_ws_saved', workspace: { id: 'w_1', name: 'Mine' }, scopes: ['read'] }));
  try {
    await assert.rejects(fetchSummary({ server: frontBase, api_key: null }, 'locked', ['s_x'], Date.now(), { timeoutMs: 100 }), /This computer's saved sign-in is for http:\/\/127\.0\.0\.1:1: pass --server http:\/\/127\.0\.0\.1:1/);
  } finally {
    fs.rmSync(file);
  }
});

test('a keyed read never follows a redirect, so the key stays with the server it was given for', async () => {
  let carried = null;
  const elsewhere = http.createServer((req, res) => ((carried = req.headers['x-glitchless-api-key'] ?? 'none'), answer(res, 200, { games: [] })));
  await new Promise((r) => elsewhere.listen(0, '127.0.0.1', r));
  const moved = http.createServer((req, res) => res.writeHead(302, { location: `http://127.0.0.1:${elsewhere.address().port}${req.url}` }).end());
  await new Promise((r) => moved.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(fetchSummary({ server: `http://127.0.0.1:${moved.address().port}`, api_key: KEY }, 'moon-hop', ['s_x'], Date.now(), { timeoutMs: 100 }));
    assert.equal(carried, null, 'nothing reached the other address');
  } finally {
    elsewhere.close();
    moved.close();
  }
});

test('a run whose service has capitals, as the game\'s init names it, reads from the game, which intake stores in lower case', async () => {
  const { ids, started } = await webRuns('Moon Hop');
  assert.ok(games[2].services.has('moon hop'));
  seen.reads.length = 0;
  const summary = await fetchSummary({ server: frontBase, api_key: KEY }, 'Moon Hop', ids, started, { timeoutMs: 5000 });
  assert.equal(summary.sessions, 2, JSON.stringify(summary));
  assert.deepEqual(seen.reads.map((r) => r.project), ['p_moon']);
});
