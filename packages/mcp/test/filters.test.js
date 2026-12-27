// The read tools take env and session_type and pass them on (env=, type=), so an agent can read players only,
// as the Starlift audit needed: its overview, triage and boards mixed in dev builds, bots and Google's test phones,
// and the tools had no way to leave them out. Calls each tool over an in-memory MCP connection against a fake API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDir } from '../../../scripts/temp-dir.mjs';

// No saved sign-in (a workspace key would route every read through /v1/agent): the fake API is one game's.
process.env.XDG_CONFIG_HOME = tempDir('mcp-filters');
delete process.env.GLITCHLESS_API_KEY;

const seen = [];
let issues = [];
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  seen.push({ name: url.pathname.replace('/v1/query/', ''), params: Object.fromEntries(url.searchParams) });
  const empty = { findings: [], meta: { from: 0 }, kpis: {}, top_errors: [], funnel: [], by_level: [], by_gpu_tier: [], by_browser: [], by_version: [], hitches: [], issues, rage_quits: [], events: [], versions: [], dashboard: null, sessions: 0 };
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(empty));
});
await new Promise((r) => api.listen(0, '127.0.0.1', r));
process.env.GLITCHLESS_URL = `http://127.0.0.1:${api.address().port}`;
process.env.GLITCHLESS_SERVICE = 'starlift';

const { createServer } = await import('../src/context.js');
await import('../src/tools/core.js');
await import('../src/tools/analytics.js');
await import('../src/tools/dashboard.js');
const { Client } = await import('@modelcontextprotocol/client');
const { InMemoryTransport } = await import('@modelcontextprotocol/server');

const [a, b] = InMemoryTransport.createLinkedPair();
await createServer().connect(a);
const client = new Client({ name: 'test', version: '0' });
await client.connect(b);

test('comparing versions that sent nothing in the window says so instead of failing', async () => {
  const r = await client.callTool({ name: 'glitchless_compare_versions', arguments: { a: '1.0.0', b: '1.1.0', hours: 168 } });
  assert.ok(!r.isError, r.content?.[0]?.text);
  assert.match(r.content[0].text, /^No sessions of starlift from version 1\.0\.0 and 1\.1\.0 in this window \(168h\); the versions that reported in it: none\./);
});

test('glitchless_get_error says when no player hit an issue, so an agent checks before fixing it', async () => {
  // Starlift 1.2 (3 November 2026): Google Play's pre-launch phones fired a shader error no player had.
  const issue = (fingerprint, o = {}) => ({ fingerprint, kind: 'engine', message: 'boom', location: null, count: 3, sessions: 3, sessions_pct: 1, levels: [], versions: ['1.2'], first_version: '1.2', last_seen: 0, series: [], ...o });
  issues = [issue('9803ec1a', { no_players: { synthetic: 3 } }), issue('ab12cd34')];
  try {
    const list = await client.callTool({ name: 'glitchless_get_error', arguments: {} });
    assert.match(list.content[0].text, /^2 open error issue\(s\) in starlift, 1 hit by no player/);
    const one = await client.callTool({ name: 'glitchless_get_error', arguments: { fingerprint: '9803' } });
    assert.match(one.content[0].text, /^Error issue 9803ec1a in starlift\. No player hit it: its sessions were 3 synthetic \(bots, playtests, store test phones\)\. Check that it can happen on players' devices/);
    assert.doesNotMatch((await client.callTool({ name: 'glitchless_get_error', arguments: { fingerprint: 'ab12' } })).content[0].text, /No player/);
    // An error in a Unity coroutine comes with another ID from each build: any of them finds its issue.
    issues.push(issue('60ab77ef', { fingerprints: ['42543a9d', '95f44453'] }));
    assert.match((await client.callTool({ name: 'glitchless_get_error', arguments: { fingerprint: '95f44453' } })).content[0].text, /^Error issue 60ab77ef in starlift/);
  } finally {
    issues = [];
  }
});

test('every read tool passes env and session_type on to the API', async (t) => {
  t.after(() => api.close());
  const reads = { glitchless_triage: 'findings', glitchless_performance: 'performance', glitchless_get_error: 'errors', glitchless_player_funnel: 'players', glitchless_events: 'events', glitchless_compare_versions: 'versions', glitchless_dashboard: 'dashboard' };
  for (const [tool, name] of Object.entries(reads)) {
    seen.length = 0;
    const r = await client.callTool({ name: tool, arguments: { env: 'prod', session_type: 'user' } });
    assert.ok(!r.isError, `${tool}: ${r.content?.[0]?.text}`);
    const call = seen.find((c) => c.name === name);
    assert.ok(call, `${tool} read ${name}`);
    assert.equal(call.params.env, 'prod', tool);
    assert.equal(call.params.type, 'user', tool);
  }
  seen.length = 0;
  await client.callTool({ name: 'glitchless_triage', arguments: {} });
  assert.deepEqual(['env', 'type'].filter((k) => k in seen[0].params), [], 'unset: left out, so findings read prod players by default');
  const listed = (await client.listTools()).tools.find((x) => x.name === 'glitchless_triage');
  assert.deepEqual(listed.inputSchema.properties.session_type.enum, ['user', 'tester', 'synthetic', 'all']);
});
