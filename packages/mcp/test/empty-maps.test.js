// A dashboard with maps on a game whose deaths come without places: glitchless_set_dashboard's answer says so, and
// that turning positions on is the developer's choice, rather than leaving "the game sends them without x and y" to
// read as a fix to make in the game. Not for a game with no data yet, nor for a map of a level nobody died on. Against
// a real Glitchless server on a file store.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../../server/src/app.js';
import { FileStore } from '../../../server/src/stores/file.js';

process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-mcp-maps-'));
delete process.env.GLITCHLESS_API_KEY;

const store = new FileStore(fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-mcp-maps-store-')));
const api = http.createServer(createApp({ store, auth: { resolveIngest: () => ({ projectId: 'default' }), resolveReader: () => ({ projectId: 'default', scopes: ['read', 'dashboard'] }) }, logger: { warn() {}, error() {} } }));
await new Promise((r) => api.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${api.address().port}`;
process.env.GLITCHLESS_URL = base;
process.env.GLITCHLESS_SERVICE = 'pup-dash';

const { createServer } = await import('../src/context.js');
await import('../src/hosted-tools.js');
const { Client } = await import('@modelcontextprotocol/client');
const { InMemoryTransport } = await import('@modelcontextprotocol/server');
const [a, b] = InMemoryTransport.createLinkedPair();
await createServer().connect(a);
const client = new Client({ name: 'test', version: '0' });
await client.connect(b);
const save = async (pages, service = 'pup-dash') => {
  const r = await client.callTool({ name: 'glitchless_set_dashboard', arguments: { service, pages } });
  assert.ok(!r.isError, r.content?.[0]?.text);
  return r.content.map((c) => c.text).join('\n');
};
// One session that dies once on a level, with or without the place.
const send = async (service, id, level, death) => {
  const ts = Date.now() - 3_600_000;
  const events = [{ type: 'session_start', ts }, { type: 'level_start', ts: ts + 1000, level }, { type: 'death', ts: ts + 5000, level, cause: 'fell', ...death }];
  const res = await fetch(`${base}/v1/intake?token=t`, { method: 'POST', body: JSON.stringify({ service, env: 'prod', version: '1.4.2', session_id: id, events }) });
  assert.equal(res.status, 202);
};

const levels = { id: 'levels', title: 'Levels', panels: [{ type: 'deaths', title: 'What kills pups' }] };
const maps = { id: 'maps', title: 'Where pups die', panels: [{ type: 'positions', level: 'level-1', title: 'Backyard' }, { type: 'positions', level: 'level-2', show: 'both', title: 'Park' }] };
const WARNING = /No map has anything to draw/;
after(() => api.close());

test("maps on a game whose deaths have no places: the answer says it's the developer's choice, not a fix", async () => {
  // Anonymous mode: deaths without a place, on both mapped levels.
  for (let n = 0; n < 3; n++) await send('pup-dash', `s_${n}`, 'level-1', {});
  await send('pup-dash', 's_park', 'level-2', {});

  const saved = await save([levels, maps]);
  assert.match(saved, /No map has anything to draw \(Backyard, Park\): the 4 deaths they cover from the last 7 days came without a position\. A game in anonymous or install mode sends none unless it sets positions: true, and that is the developer's choice/);
  assert.match(saved, /Don't change the game for a map they didn't ask for: take the maps off the board and save again, or ask them first/);
  assert.match(saved, /Park \(no data yet: Deaths on level-2 have no positions: the game sends them without x and y\.\)/, 'deaths there, so not "no deaths or positions"');

  // No maps, no warning.
  assert.doesNotMatch(await save([levels]), WARNING);

  // Once one death comes with a place, a map has something to draw: an empty one is only that level's.
  await send('pup-dash', 's_placed', 'level-1', { x: 4, y: 1, z: 0 });
  const placed = await save([levels, maps]);
  assert.doesNotMatch(placed, WARNING);
  assert.match(placed, /Park \(no data yet:/);
});

test('no warning for a game with no data yet, or for maps of levels nobody died on', async () => {
  // Saved before any data arrives: every map is empty, and nothing says the game leaves places out.
  const early = await save([levels, maps], 'new-game');
  assert.match(early, /Backyard \(no data yet:/);
  assert.doesNotMatch(early, WARNING);

  // A game that sends places, mapped on levels with no deaths this week.
  await send('placed-game', 's_1', 'level-3', { x: 1, y: 2, z: 0 });
  const quiet = await save([levels, maps], 'placed-game');
  assert.match(quiet, /Backyard \(no data yet: No deaths on level-1 in this window\.\)/);
  assert.doesNotMatch(quiet, WARNING);
});
