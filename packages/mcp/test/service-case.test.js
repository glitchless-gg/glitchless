// A service named as a game's init sends it, capitals and all, is the service intake stores, in lower case (SPEC §2).
// An agent that saved a dashboard with service "Pup Dash" before the game sent anything kept getting the automatic
// dashboard, and glitchless_events with "Pup Dash" found nothing, until it tried "pup dash". Every tool now sends the
// service in lower case, GLITCHLESS_SERVICE too, so it works on a server too old to match it so itself. Against a real
// Glitchless server on a file store, which records the service each request names as it arrives.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../../server/src/app.js';
import { FileStore } from '../../../server/src/stores/file.js';

process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-mcp-case-'));
delete process.env.GLITCHLESS_API_KEY;
delete process.env.GLITCHLESS_GAME;

const store = new FileStore(fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-mcp-case-store-')));
const app = createApp({ store, auth: { resolveIngest: () => ({ projectId: 'default' }), resolveReader: () => ({ projectId: 'default', scopes: ['read', 'dashboard'] }) }, logger: { warn() {}, error() {} } });
const named = []; // the service each request named, as it arrived
const api = http.createServer((req, res) => {
  const service = new URL(req.url, 'http://local').searchParams.get('service');
  if (service != null) named.push(service);
  app(req, res);
});
await new Promise((r) => api.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${api.address().port}`;
process.env.GLITCHLESS_URL = base;
process.env.GLITCHLESS_SERVICE = 'Pup Dash';

const { createServer } = await import('../src/context.js');
await import('../src/hosted-tools.js');
const { Client } = await import('@modelcontextprotocol/client');
const { InMemoryTransport } = await import('@modelcontextprotocol/server');
const [a, b] = InMemoryTransport.createLinkedPair();
await createServer().connect(a);
const client = new Client({ name: 'test', version: '0' });
await client.connect(b);
after(() => api.close());

const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.map((c) => c.text).join('\n');
  assert.ok(!r.isError, `${name}: ${text}`);
  return text;
};

test('a dashboard saved as "Pup Dash" before any data is the one the game shows, and reads in any case find its events', async () => {
  const pages = [
    { id: 'fetch', title: 'Fetch', panels: [{ type: 'stat', title: 'Balls fetched', event: 'fetch' }] },
    { id: 'errors', title: 'Errors', view: 'errors' },
  ];
  await call('glitchless_set_dashboard', { service: 'Pup Dash', pages });

  // The game sends as its init names it.
  const ts = Date.now() - 3_600_000;
  const events = [{ type: 'session_start', ts, session_type: 'user' }, ...[1, 2, 3].map((i) => ({ type: 'custom', ts: ts + i * 1000, name: 'fetch' })), { type: 'session_end', ts: ts + 9000, reason: 'quit' }];
  const sent = await fetch(`${base}/v1/intake?token=t`, { method: 'POST', body: JSON.stringify({ service: 'Pup Dash', env: 'prod', version: '1.0.0', session_id: 's_pup_1', events }) });
  assert.equal(sent.status, 202);

  // The saved dashboard, named or not (GLITCHLESS_SERVICE is "Pup Dash" too).
  for (const service of ['Pup Dash', 'pup dash', undefined]) {
    const text = await call('glitchless_dashboard', service ? { service } : {});
    assert.match(text, /Fetch/, `glitchless_dashboard with ${service}`);
    assert.match(text, /Balls fetched/);
  }
  // The game's own events, in any case.
  for (const service of ['Pup Dash', 'PUP DASH', undefined]) assert.match(await call('glitchless_events', service ? { service } : {}), /fetch: 3 in 1 session/, `glitchless_events with ${service}`);
  assert.match(await call('glitchless_triage', { service: 'Pup Dash' }), /\b1 session|sessions?: 1\b|1 player/i);

  // Every request named the service as intake stores it.
  assert.ok(named.length > 0);
  assert.deepEqual([...new Set(named)], ['pup dash']);
});
