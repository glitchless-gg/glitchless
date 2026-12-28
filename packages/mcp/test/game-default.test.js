// Which game a call reads when it names none, and what it answers when there's nothing to read yet. Every workspace
// has the demo game, so a developer with a game of their own has two: a call without game used to fail asking which,
// and over HTTP the game an earlier call named was kept only on one server instance for ten minutes, shared by every
// conversation on the sign-in. Now a call reads the workspace's only game of its own, over HTTP nothing is kept between
// calls, an empty workspace or a game with no data answers a read normally with what to do next, and each tool error
// tells the host which tool and why in a fixed word. Against a fake Glitchless Cloud that answers as the real one does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDir } from '../../../scripts/temp-dir.mjs';

process.env.XDG_CONFIG_HOME = tempDir('mcp-default');
delete process.env.GLITCHLESS_API_KEY;
delete process.env.GLITCHLESS_URL;
delete process.env.GLITCHLESS_SERVICE;
delete process.env.GLITCHLESS_GAME;

const DEMO = { id: 'p_demo', name: 'Zoomies (demo)', demo: true, services: ['zoomies'] };
const game = (id, name, services = []) => ({ id, name, client_token: `gl_pub_${id}`, services });
let games = [];
let services = {}; // project → its services
let findings = () => [200, { findings: [], meta: { from: Date.now() - 86400e3 }, kpis: { sessions: 3 }, deployments: [] }];
const read = []; // the project each query read
const writes = []; // each write to a game: "POST p_sky/known"
let storeAnswer = null; // what the store queries answer a game with no services: null as with no store connected
let connected = null; // the stores the game's services come with while it has sent none: null with no store connected
let onServices = null; // runs as a call reads the game's services: another instance making a game meanwhile, say
let makeGame = () => [403, { error: 'The Free plan has room for one game.', code: 'PLAN_LIMIT' }];
const ALERTS = { alerts: { on: false, rules: {}, weekly: true, known: [], resolved: [] }, log: [] };
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const project = req.headers['x-glitchless-project'];
  if (url.pathname === '/v1/agent/games' && req.method === 'POST') return send(...makeGame());
  if (url.pathname === '/v1/agent/games') return send(200, { games, intake: 'https://api.example.test' });
  if (url.pathname === '/v1/agent/whoami') return send(200, { scopes: ['read', 'manage'], dashboard: 'https://app.example.test', workspace: { name: 'Mika' } });
  if (url.pathname === '/v1/agent/games/p_gone/alerts') return send(404, { error: 'No such game in this workspace.', code: 'PROJECT_NOT_FOUND' });
  const one = /^\/v1\/agent\/games\/(\w+)\/(known|testers|resolved|alerts|shares)(\/.*)?$/.exec(url.pathname);
  if (one) {
    if (req.method !== 'GET') writes.push(`${req.method} ${one[1]}/${one[2]}${one[3] ?? ''}`);
    if (one[3] === '/test') return send(200, { sent: [] });
    return send(200, { known: { known: [] }, testers: { testers: [] }, resolved: { resolved: [] }, alerts: ALERTS, shares: { shares: [] } }[one[2]]);
  }
  if (url.pathname.startsWith('/v1/query/')) {
    read.push(project);
    if (url.pathname === '/v1/query/services') {
      onServices?.();
      return send(200, { services: (services[project] ?? []).map((s) => ({ service: s, last_seen: Date.now() })), ...(connected ? { stores: connected } : {}) });
    }
    // A game that has sent nothing is read with no service: the server has only its connected stores to answer from.
    if (!url.searchParams.get('service')) return send(200, storeAnswer ?? { meta: null, empty: true, ...(url.pathname === '/v1/query/dashboard' ? { dashboard: null } : {}) });
    if (url.pathname === '/v1/query/findings' || url.pathname === '/v1/query/dashboard') return send(...findings());
  }
  send(404, { error: 'Not found.' });
});
await new Promise((r) => api.listen(0, '127.0.0.1', r));
test.after(() => api.close());

const { createServer, connection, errorKind } = await import('../src/context.js');
await import('../src/hosted-tools.js');
const { Client } = await import('@modelcontextprotocol/client');
const { InMemoryTransport } = await import('@modelcontextprotocol/server');

// A workspace: its games, which of them have sent data, and a connection to it as the hosted server keeps one (a
// server per request, one connection per sign-in on an instance) or as stdio does (remote: false).
function workspace(list) {
  games = list;
  services = Object.fromEntries(list.map((g) => [g.id, g.services]));
  read.length = 0;
  return connection({ base: `http://127.0.0.1:${api.address().port}`, apiKey: `gl_ws_${'k'.repeat(43)}` });
}
const errors = [];
async function agent(conn, { remote = true } = {}) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ remote, connection: conn, onToolError: (tool, kind) => errors.push([tool, kind]) }).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: Boolean(r.isError), text: r.content.map((c) => c.text).join('\n') };
  };
}
// Each request gets a server of its own, as the hosted server answers them.
const call = async (conn, name, args, opts) => (await agent(conn, opts))(name, args);
const lastRead = () => read.at(-1);

test('with no game named, a call reads the only game of its own, else the demo; with two it asks, naming them', async () => {
  // One game of the person's own beside the demo: it's the one.
  let conn = workspace([DEMO, game('p_sky', 'Skyward', ['skyward'])]);
  let r = await call(conn, 'glitchless_triage');
  assert.ok(!r.error, r.text);
  assert.equal(lastRead(), 'p_sky');
  assert.match(r.text, /^Findings for skyward/);
  assert.match((await call(conn, 'glitchless_list_games')).text, /^2 game\(s\) in this workspace\. Tools read Skyward when a call names no game; name another with game\./);

  // Only the demo: the demo.
  conn = workspace([DEMO]);
  r = await call(conn, 'glitchless_triage');
  assert.ok(!r.error, r.text);
  assert.equal(lastRead(), 'p_demo');

  // Two of their own: which one, every game named, and that it's to be named in every call.
  conn = workspace([DEMO, game('p_sky', 'Skyward', ['skyward']), game('p_moon', 'Moonhop', ['moonhop'])]);
  errors.length = 0;
  r = await call(conn, 'glitchless_triage');
  assert.ok(r.error);
  assert.equal(r.text, `Glitchless error: Name the game this is about with game: "Skyward", "Moonhop", or "Zoomies (demo)" for the demo game's sample play. Name it in every call: one call's game isn't kept for the next.`);
  assert.deepEqual(errors, [['glitchless_triage', 'game_not_named']]);
  assert.match((await call(conn, 'glitchless_list_games')).text, /^3 game\(s\) in this workspace\. Name one with game in every call: one call's game isn't kept for the next\./);
  r = await call(conn, 'glitchless_triage', { game: 'moonhop' });
  assert.ok(!r.error, r.text);
  assert.equal(lastRead(), 'p_moon');
});

test("a game named by the service it sends as, which is what answers call it, is that game read at that service; never to delete or rename one, nor when two games send it", async () => {
  // One game with two services, the other the most recently active: agents asked for "build.site" and were refused.
  const conn = workspace([DEMO, game('p_site', 'Site', ['app.site', 'build.site']), game('p_moon', 'Moonhop', ['moonhop'])]);
  errors.length = 0;
  for (const name of ['build.site', 'Build.Site']) {
    const r = await call(conn, 'glitchless_triage', { game: name });
    assert.ok(!r.error, r.text);
    assert.equal(lastRead(), 'p_site');
    assert.match(r.text, /^Findings for build\.site/, 'the service it named, not the latest one');
  }
  // A service the call names wins, and a game's own name reads its latest, as before.
  assert.match((await call(conn, 'glitchless_triage', { game: 'build.site', service: 'app.site' })).text, /^Findings for app\.site/);
  assert.match((await call(conn, 'glitchless_triage', { game: 'Site' })).text, /^Findings for app\.site/);
  assert.deepEqual(errors, []);
  // Deleting and renaming take the game's own name (or id).
  writes.length = 0;
  assert.match((await call(conn, 'glitchless_create_game', { game: 'build.site', rename: 'Other' })).text, /No game called "build\.site"/);
  assert.match((await call(conn, 'glitchless_create_game', { game: 'build.site', delete: 'build.site' }, { remote: false })).text, /No game called "build\.site"/);
  assert.deepEqual(writes, []);
  // A game called that comes first, and a service two games send names neither.
  const two = workspace([game('p_a', 'Alpha', ['shared', 'moonhop']), game('p_b', 'Bravo', ['shared']), game('p_moon', 'Moonhop', ['m2'])]);
  assert.match((await call(two, 'glitchless_triage', { game: 'moonhop' })).text, /^Findings for m2/);
  assert.equal(lastRead(), 'p_moon');
  assert.match((await call(two, 'glitchless_triage', { game: 'shared' })).text, /No game called "shared" in this workspace\. Games: Alpha \(sends as shared, moonhop\), Bravo, Moonhop\./);
  // GLITCHLESS_GAME set to a service reads that service too, and the list says which game it is.
  const set = { ...workspace([game('p_site', 'Site', ['app.site', 'build.site']), game('p_moon', 'Moonhop', ['moonhop'])]), game: 'build.site' };
  assert.match((await call(set, 'glitchless_triage')).text, /^Findings for build\.site/);
  assert.match((await call(set, 'glitchless_list_games')).text, /Tools read Site when a call names no game/);
  // On stdio, where a named game is kept for later calls, one named so isn't: the next would read its latest service.
  const local = await agent(workspace([game('p_site', 'Site', ['app.site', 'build.site']), game('p_moon', 'Moonhop', ['moonhop'])]), { remote: false });
  assert.ok(!(await local('glitchless_triage', { game: 'build.site' })).error);
  assert.match((await local('glitchless_triage')).text, /Name the game this is about/);
});

test("over HTTP a call's game isn't kept for the next, so a call reads the same game on every instance and in every conversation", async () => {
  // The way it failed: one connection per sign-in on an instance, kept 10 minutes. A call named Moonhop; the next
  // call on that instance read Moonhop, and on any other it failed. Now it asks, wherever it lands.
  const conn = workspace([DEMO, game('p_sky', 'Skyward', ['skyward']), game('p_moon', 'Moonhop', ['moonhop'])]);
  assert.ok(!(await call(conn, 'glitchless_triage', { game: 'Moonhop' })).error);
  for (let i = 0; i < 3; i++) {
    const r = await call(conn, 'glitchless_triage');
    assert.ok(r.error && /^Glitchless error: Name the game/.test(r.text), r.text);
  }
  // One game of their own: another conversation's demo game doesn't carry over to a call that names none.
  const one = workspace([DEMO, game('p_sky', 'Skyward', ['skyward'])]);
  await call(one, 'glitchless_triage', { game: 'Zoomies (demo)' });
  assert.equal(lastRead(), 'p_demo');
  await call(one, 'glitchless_triage');
  assert.equal(lastRead(), 'p_sky');
});

test("a server's own GLITCHLESS_GAME is the default over HTTP too: it's set, not kept from a call", async () => {
  const conn = { ...workspace([DEMO, game('p_sky', 'Skyward', ['skyward']), game('p_moon', 'Moonhop', ['moonhop'])]), game: 'Moonhop' };
  await call(conn, 'glitchless_triage', { game: 'Skyward' });
  const r = await call(conn, 'glitchless_triage');
  assert.ok(!r.error, r.text);
  assert.equal(lastRead(), 'p_moon');
});

test('on stdio, one agent per connection, later calls keep the game a call named', async () => {
  const conn = workspace([DEMO, game('p_sky', 'Skyward', ['skyward']), game('p_moon', 'Moonhop', ['moonhop'])]);
  const local = await agent(conn, { remote: false });
  assert.ok((await local('glitchless_triage')).error, 'two games, none named yet');
  assert.ok(!(await local('glitchless_triage', { game: 'Moonhop' })).error);
  const r = await local('glitchless_triage');
  assert.ok(!r.error, r.text);
  assert.equal(lastRead(), 'p_moon');
});

test("the game parameter says what the server keeps: name it in every call over HTTP, later calls keep it on stdio", async () => {
  const conn = workspace([DEMO]);
  for (const remote of [true, false]) {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ remote, connection: conn }).connect(a);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(b);
    const { tools } = await client.listTools();
    for (const t of tools) {
      const said = t.inputSchema.properties.game.description;
      assert.match(said, /Left out.*the workspace's only game of its own, or its demo game when it has no other/, t.name);
      if (remote) assert.ok(/name it in every call: one call's game isn't kept for the next/.test(said) && !/later calls keep it|GLITCHLESS_GAME/.test(said), said);
      else assert.match(said, /later calls keep it\. Left out before any call named one: the game GLITCHLESS_GAME names where it's set, else/);
    }
  }
  // glitchless-mcp serve set to one game: a call that names none reads it.
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ remote: true, connection: { ...conn, game: 'Moonhop' } }).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  const said = (await client.listTools()).tools[0].inputSchema.properties.game.description;
  assert.match(said, /^The game, by name or id, or a service only it sends as \(glitchless_list_games lists them\)\. Left out: the game this server is set to \(GLITCHLESS_GAME\)\. With a key for one game/);
});

test("a read of a game with no data answers with what to do next and the demo to try meanwhile, not an error; a write that can't happen is one", async () => {
  const conn = workspace([DEMO, game('p_sky', 'Skyward')]);
  errors.length = 0;
  const r = await call(conn, 'glitchless_triage');
  assert.ok(!r.error, r.text);
  assert.ok(r.text.startsWith(`No data yet: Skyward hasn't sent a session. Adding Glitchless means changing the game's code. If you can edit Skyward's code, call glitchless_create_game with game: "Skyward" and engine`), r.text);
  assert.ok(r.text.includes('client_token gl_pub_p_sky and intake https://api.example.test'), r.text);
  assert.ok(r.text.includes(`"Add Glitchless to my game "Skyward" by following `), 'the sentence for an app that can\'t edit the game');
  assert.ok(r.text.endsWith(' Meanwhile, every tool works on the demo game, a week of sample play: game: "Zoomies (demo)".'), r.text);
  assert.ok(!/name it with service/.test(r.text), 'a read has no service to name');
  for (const [tool, args] of [['glitchless_performance'], ['glitchless_events'], ['glitchless_player_funnel'], ['glitchless_store'], ['glitchless_store', { show: 'vitals' }], ['glitchless_store', { show: 'sales' }], ['glitchless_revenue'], ['glitchless_dashboard']]) {
    const other = await call(conn, tool, args);
    assert.ok(!other.error && other.text === r.text, `${tool}: ${other.text.slice(0, 120)}`);
  }
  assert.deepEqual(errors, [], 'nothing to read is no error');

  // A share link to a board of the game: nothing was made, and the call says how to name the service it will send as.
  const link = await call(conn, 'glitchless_share_links', { page: 'overview' });
  assert.ok(link.error, link.text);
  assert.match(link.text, /^Glitchless error: No data yet: Skyward hasn't sent a session\..* To work on it before then \(to save its dashboard, say\), name it with service/s);
  assert.deepEqual(errors, [['glitchless_share_links', 'no_data']]);

  // The demo game on its way: ask again shortly.
  const fresh = workspace([{ ...DEMO, services: [] }]);
  const demo = await call(fresh, 'glitchless_triage');
  assert.ok(!demo.error);
  assert.equal(demo.text, "This is the demo game, and its sample play can't be read just now. Ask again in a few minutes: nothing is wrong with the demo, and it has no code to set up.");
});

test("a game with no play and a connected store: the store tools answer from it, unless its first session came in meanwhile", async () => {
  // (Glitchless Cloud's own tests read every store's numbers this way.)
  const conn = workspace([DEMO, game('p_sky', 'Skyward')]);
  const sales = { connected: true, store: 'steam', store_name: 'Steam', stores: ['steam'], totals: { units: 12, returns: 1 }, ts: [] };
  errors.length = 0;
  try {
    storeAnswer = { meta: { service: null }, ...sales };
    const r = await call(conn, 'glitchless_store', { show: 'sales' });
    assert.ok(r.text.startsWith("Skyward hasn't sent Glitchless any play yet, so everything here comes from the stores it's connected to: no session or player was measured. glitchless_triage says how to start measuring its play.\n\nSteam sales of Skyward: 12 units sold, 1 returned"), r.text);
    assert.equal(lastRead(), 'p_sky');
    // A first session that reached the server after it listed no services: the answer is about that service.
    storeAnswer = { meta: { service: 'skyward' }, ...sales };
    assert.ok((await call(conn, 'glitchless_store', { show: 'sales' })).text.startsWith('Steam sales of skyward: 12 units sold'));
    assert.deepEqual(errors, []);
  } finally {
    storeAnswer = null;
  }
});

test("a game with no play and a connected store: the list and the tools that read play name the store and the tools that answer from it, before the setup steps", async () => {
  const sky = game('p_sky', 'Skyward');
  const steam = { store: 'steam', name: 'Steam' };
  const others = [{ store: 'roblox', name: 'Roblox' }, { store: 'itch', name: 'itch.io' }];
  const tools = 'glitchless_store (reviews, vitals, sales), glitchless_revenue and glitchless_dashboard have what';
  try {
    for (const [stores, says] of [[[steam], `Steam. ${tools} that store has given so far.`], [[steam, ...others], `Steam, Roblox and itch.io. ${tools} those stores have given so far.`]]) {
      connected = stores;
      const conn = workspace([DEMO, { ...sky, stores }]);
      const starts = `No play yet: Skyward hasn't sent a session, but it's connected to ${says} Measuring its play means changing the game's code. If you can edit Skyward's code, call glitchless_create_game with game: "Skyward"`;
      const triage = await call(conn, 'glitchless_triage');
      assert.ok(!triage.error && triage.text.startsWith(starts), triage.text);
      assert.ok(triage.text.endsWith(' Meanwhile, every tool works on the demo game, a week of sample play: game: "Zoomies (demo)".'), triage.text);
      const list = (await call(conn, 'glitchless_list_games')).text;
      const row = JSON.parse(list.slice(list.indexOf('\n[') + 1)).find((g) => g.id === 'p_sky');
      assert.ok(triage.text.startsWith(row.next_step) && row.next_step.startsWith(starts), row.next_step);
      // A write stopped there still says how to go on without a service.
      const link = await call(conn, 'glitchless_share_links', { page: 'overview' });
      assert.ok(link.error && link.text.startsWith(`Glitchless error: ${starts}`) && /To work on it before then .* name it with service/.test(link.text), link.text);
    }
  } finally {
    connected = null;
  }
});

test("the demo game made a minute ago reads as any game does: its sample play is there from the start", async () => {
  // Glitchless Cloud answers a demo game from the one week every demo shares, held in memory, so a read of a demo
  // made a minute ago is answered as it comes, even one that says the store hasn't taken everything in (meta.pending),
  // and the list says where to start rather than when to ask.
  const made = Date.now() - 60_000;
  const conn = workspace([{ ...DEMO, created_at: new Date(made).toISOString() }]);
  errors.length = 0;
  const kept = findings;
  findings = () => [200, { findings: [], meta: { from: made - 14 * 86400e3, to: made - 4 * 60_000, pending: { from: made - 4 * 60_000 + 1, minutes: 5 } }, kpis: { sessions: 551 }, deployments: [] }];
  try {
    for (const [tool, args] of [['glitchless_triage', {}], ['glitchless_triage', { game: 'Zoomies (demo)', hours: 336 }], ['glitchless_dashboard', { hours: 336 }]]) {
      const r = await call(conn, tool, args);
      assert.ok(!r.error && !/Ask again|nothing is wrong with the demo/.test(r.text), `${tool} ${JSON.stringify(args)}: ${r.text}`);
    }
    assert.match((await call(conn, 'glitchless_triage')).text, /^Findings for zoomies \(24h\)/);
    assert.match((await call(conn, 'glitchless_list_games')).text, /^Only the demo game so far: Zoomies \(demo\) is a week of sample play to try every tool on \(start with glitchless_triage on it\)\. /);
    assert.deepEqual(errors, []);
  } finally {
    findings = kept;
  }
});

test('a read in a workspace with no games answers how to make one, not an error; a write there is one', async () => {
  const conn = workspace([]);
  errors.length = 0;
  const r = await call(conn, 'glitchless_triage');
  assert.ok(!r.error, r.text);
  assert.match(r.text, /^No games in this workspace yet\. Make one with glitchless_create_game .* glitchless_create_game with demo: true adds Zoomies with a week of sample play\. If you can't edit the game's code/s);
  assert.equal(r.text, (await call(conn, 'glitchless_list_games')).text.replace(/\n\n\[\]$/, ''), 'the same words as glitchless_list_games');
  const alerts = await call(conn, 'glitchless_set_alerts', { weekly: true });
  assert.ok(alerts.error && /^Glitchless error: No games in this workspace yet\./.test(alerts.text), alerts.text);
  assert.deepEqual(errors, [['glitchless_set_alerts', 'no_games']]);
});

test('the alerts tool distinguishes optional team alerts from automatic Owner warnings', async () => {
  const conn = workspace([game('p_sky', 'Skyward')]);
  const alerts = await call(conn, 'glitchless_alerts');
  assert.equal(alerts.error, false);
  assert.match(alerts.text, /off plan: .*80%, 95% or 100%.*promo.*Owners.*even with game alerts off/);
});

test('each tool error tells the host which tool and why, in a fixed word, and nothing the call carried', async () => {
  const conn = workspace([DEMO, game('p_sky', 'Skyward (secret build)', ['skyward'])]);
  errors.length = 0;
  // Arguments that don't fit the schema are answered by the MCP SDK before the tool runs.
  const bad = await call(conn, 'glitchless_triage', { hours: 'a week' });
  assert.ok(bad.error && /Input validation error/.test(bad.text), bad.text);
  // A game that isn't there, a read Glitchless stopped, an answer that isn't ok, a code the API gave, the tool's own
  // refusal of the call as made.
  await call(conn, 'glitchless_triage', { game: 'Nightfall (unannounced)' });
  findings = () => [503, { error: 'Stopped after 25 seconds.', reason: 'deadline' }];
  await call(conn, 'glitchless_triage');
  findings = () => [500, { error: 'boom' }];
  await call(conn, 'glitchless_triage');
  findings = () => [200, { findings: [], kpis: {}, deployments: [] }]; // no meta: the tool's own code throws
  await call(conn, 'glitchless_triage');
  games.push(game('p_gone', 'Gone'));
  await call(conn, 'glitchless_alerts', { game: 'Gone' });
  await call(conn, 'glitchless_set_alerts', { game: 'Skyward (secret build)' });
  findings = () => [200, { findings: [], meta: { from: Date.now() - 86400e3 }, kpis: { sessions: 3 }, deployments: [] }];
  assert.deepEqual(errors, [
    ['glitchless_triage', 'invalid_arguments'],
    ['glitchless_triage', 'game_not_found'],
    ['glitchless_triage', 'deadline'],
    ['glitchless_triage', 'http_500'],
    ['glitchless_triage', 'internal'],
    ['glitchless_alerts', 'api_project_not_found'],
    ['glitchless_set_alerts', 'refused'],
  ]);
  assert.ok(!JSON.stringify(errors).match(/secret|unannounced|week|Gone/i), JSON.stringify(errors));
});

test('a game made since the list was read makes the default a question: a call that names none never goes on with the old list', async () => {
  // Instance X read the list [demo, Alpha] (kept 30 seconds); then Bravo was made on instance Y, in the dashboard or in
  // another conversation. Within those 30 seconds X's calls that name no game wrote to Alpha and read it.
  const conn = workspace([DEMO, game('p_a', 'Alpha', ['alpha'])]);
  assert.match((await call(conn, 'glitchless_list_games')).text, /Tools read Alpha when a call names no game/);
  games.push(game('p_b', 'Bravo'));
  writes.length = 0;
  errors.length = 0;
  for (const [tool, args] of [
    ['glitchless_mark_known', { finding: 'f_1', note: 'known' }],
    ['glitchless_resolve_error', { fingerprint: '9803ec1a', note: 'fixed' }],
    ['glitchless_set_alerts', { weekly: false }],
    ['glitchless_share_links', { revoke: 'sh_1' }],
    ['glitchless_triage', {}],
  ]) {
    const r = await call(conn, tool, args);
    assert.ok(r.error && /^Glitchless error: Name the game this is about with game: "Alpha", "Bravo", or "Zoomies \(demo\)"/.test(r.text), `${tool}: ${r.text}`);
  }
  assert.deepEqual(writes, [], 'nothing written');
  assert.deepEqual(errors.map(([, kind]) => kind), ['game_not_named', 'game_not_named', 'game_not_named', 'game_not_named', 'game_not_named']);
  // A rename names its game, as a delete does: it never falls to the default.
  const rename = await call(conn, 'glitchless_create_game', { rename: 'Bravo Deluxe' });
  assert.ok(rename.error && /name the game to rename with game/.test(rename.text), rename.text);
  assert.deepEqual(errors.at(-1), ['glitchless_create_game', 'game_not_named']);

  // On stdio, which keeps a game a call named, a game the default gave isn't kept: once Bravo is made, a call that
  // names none asks.
  const local = await agent(workspace([DEMO, game('p_a', 'Alpha', ['alpha'])]), { remote: false });
  assert.ok(!(await local('glitchless_triage')).error);
  assert.equal(lastRead(), 'p_a');
  games.push(game('p_b', 'Bravo'));
  writes.length = 0;
  const mark = await local('glitchless_mark_known', { finding: 'f_1', note: 'known' });
  assert.ok(mark.error && /^Glitchless error: Name the game this is about/.test(mark.text), mark.text);
  assert.deepEqual(writes, []);
});

test('a call decides its game once: its queries read that game even when the list changes in the middle', async () => {
  const conn = workspace([DEMO, game('p_a', 'Alpha', ['alpha'])]);
  // Bravo is made while triage reads Alpha's services, before it reads the findings.
  onServices = () => {
    if (!games.some((g) => g.id === 'p_b')) games.push(game('p_b', 'Bravo'));
  };
  try {
    const r = await call(conn, 'glitchless_triage');
    assert.ok(!r.error, r.text);
    assert.deepEqual(read, ['p_a', 'p_a']);
  } finally {
    onServices = null;
  }
  assert.ok((await call(conn, 'glitchless_triage')).error, 'the next call asks');
});

test("glitchless_list_games names the game a call that names none reads: the one GLITCHLESS_GAME or the last call named, else the default", async () => {
  // On stdio, after a call named the demo game: the next one reads the demo, and the list says so.
  let conn = workspace([DEMO, game('p_a', 'Alpha', ['alpha'])]);
  const local = await agent(conn, { remote: false });
  await local('glitchless_triage', { game: 'Zoomies (demo)' });
  assert.match((await local('glitchless_list_games')).text, /^2 game\(s\) in this workspace\. Tools read Zoomies \(demo\) when a call names no game/);
  await local('glitchless_triage');
  assert.equal(lastRead(), 'p_demo');

  // glitchless-mcp serve with GLITCHLESS_GAME=Moonhop and three games: Moonhop.
  conn = { ...workspace([DEMO, game('p_a', 'Alpha', ['alpha']), game('p_m', 'Moonhop', ['moonhop'])]), game: 'Moonhop' };
  assert.match((await call(conn, 'glitchless_list_games')).text, /^3 game\(s\) in this workspace\. Tools read Moonhop when a call names no game/);

  // GLITCHLESS_GAME naming a game that's gone: a call that names none fails, and the list says so.
  conn = { ...workspace([DEMO, game('p_a', 'Alpha', ['alpha'])]), game: 'Moonhop' };
  assert.match((await call(conn, 'glitchless_list_games')).text, /^2 game\(s\) in this workspace\. A call that names no game looks for "Moonhop" \(GLITCHLESS_GAME\), which isn't in this workspace, so it fails: name one with game\./);
  assert.match((await call(conn, 'glitchless_triage')).text, /No game called "Moonhop"/);
});

test('a write says which game it changed', async () => {
  // Hosted, one game of their own: a read of the demo by name (as the no-data answer suggests), then a write that
  // names none goes to Alpha, and says so.
  const conn = workspace([DEMO, game('p_a', 'Alpha', ['alpha'])]);
  await call(conn, 'glitchless_triage', { game: 'Zoomies (demo)' });
  writes.length = 0;
  const said = [];
  for (const [tool, args] of [
    ['glitchless_mark_known', { finding: 'f_1', note: 'seen in the demo' }],
    ['glitchless_mark_known', { finding: 'f_1', clear: true }],
    ['glitchless_mark_known', { player: 'pl_me', note: 'Me' }],
    ['glitchless_resolve_error', { fingerprint: '9803ec1a', clear: true }],
    ['glitchless_set_alerts', { weekly: true }],
    ['glitchless_set_alerts', { test: true }],
    ['glitchless_share_links', { revoke: 'sh_1' }],
  ]) {
    const r = await call(conn, tool, args);
    assert.ok(!r.error, `${tool}: ${r.text}`);
    said.push(r.text.split('\n')[0]);
  }
  assert.deepEqual(writes, ['POST p_a/known', 'POST p_a/known', 'POST p_a/testers', 'POST p_a/resolved', 'POST p_a/alerts', 'POST p_a/alerts/test', 'DELETE p_a/shares/sh_1']);
  assert.deepEqual(said, [
    'Marked f_1 as known in Alpha. The weekly summary leaves it out; glitchless_triage shows it after the rest, with the note. Known findings:',
    'f_1 is no longer known in Alpha: the weekly summary lists it again when it is worth fixing.',
    "Marked player pl_me as the team's own play in Alpha: its session(s) over the last 30 days, and any later ones, read as tester; players' numbers leave them out. Testers:",
    '9803ec1a is open again in Alpha: the Errors page and glitchless_triage show it.',
    "Saved Alpha's alerts.",
    'Sent a test alert for Alpha: .',
    "Revoked sh_1, Alpha's link: it stopped working for everyone who has it.",
  ]);
});

test("the Free plan's one game is logged as api_plan_limit, with engine too, where the steps still come", async () => {
  const conn = workspace([game('p_a', 'Alpha', ['alpha'])]);
  errors.length = 0;
  const plain = await call(conn, 'glitchless_create_game', { name: 'Bravo' });
  assert.ok(plain.error && /The Free plan has room for one game\. Games already here: Alpha\./.test(plain.text), plain.text);
  const steps = await call(conn, 'glitchless_create_game', { name: 'Bravo', engine: 'godot' });
  assert.ok(!steps.error && /^Bravo wasn't made: The Free plan has room for one game\./.test(steps.text), steps.text.slice(0, 200));
  assert.deepEqual(errors, [['glitchless_create_game', 'api_plan_limit'], ['glitchless_create_game', 'api_plan_limit']]);
  // A Glitchless API out of reach, on a server that reaches it over the network.
  assert.equal(errorKind(new TypeError('fetch failed')), 'network');
  assert.equal(errorKind(new TypeError("Cannot read properties of undefined (reading 'from')")), 'internal');
});
