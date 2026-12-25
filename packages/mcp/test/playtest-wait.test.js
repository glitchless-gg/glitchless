// A playtest called by a client that takes no tasks: such clients give up on a call after one to three minutes, and
// Glitchless Cloud has a run's sessions 3 to 5 minutes after it played, so the call answers early and `wait` gets the
// result (tools/playtest.js, CALL_LIMITS). A Roblox run plays in the stand-in Studio (glitchless-playtest's
// fake-studio-mcp.mjs) and sends to a real Glitchless server whose reads run behind, as the Cloud's do.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../../server/src/app.js';
import { FileStore } from '../../../server/src/stores/file.js';
import { CLOUD_WAIT_MS } from '../../playtest/src/api.js';
import { tempDir } from '../../../scripts/temp-dir.mjs';
import { askOften } from '../../playtest/test/fixtures/waiting.mjs';

askOften();

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../playtest/test/fixtures/fake-studio-mcp.mjs');
const home = process.cwd();
const store = new FileStore(tempDir('mcp-playtest-wait'));
const app = createApp({ store, auth: { resolveIngest: () => ({ projectId: 'default' }), resolveReader: () => ({ projectId: 'default', scopes: ['read'] }) }, logger: { warn() {}, error() {} } });
let readable = true; // while false a session list comes back empty, though the server has the sessions
let empty = 0; // how many came back so
const api = http.createServer((req, res) => {
  if (!req.url.startsWith('/v1/query/sessions') || readable) return app(req, res);
  empty++;
  res.setHeader('content-type', 'application/json');
  res.end('{"sessions":[]}');
});
await new Promise((r) => api.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${api.address().port}`;
after(() => {
  process.chdir(home);
  api.close();
});

process.env.GLITCHLESS_URL = base;
process.env.XDG_CONFIG_HOME = tempDir('mcp-playtest-wait-config');
delete process.env.GLITCHLESS_API_KEY;
const { Client } = await import('@modelcontextprotocol/client');
const { InMemoryTransport } = await import('@modelcontextprotocol/server');
const { serveStdio } = await import('@modelcontextprotocol/server/stdio');
const { createServer } = await import('../src/context.js');
const { CALL_LIMITS } = await import('../src/tools/playtest.js');
const HOLD_MS = CALL_LIMITS.holdMs;

async function connect() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  serveStdio(() => createServer(), { transport: a });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  after(() => client.close());
  return async (args) => {
    const t0 = Date.now();
    const r = await client.callTool({ name: 'glitchless_playtest', arguments: args });
    return { text: r.content[0].text, isError: !!r.isError, ms: Date.now() - t0 };
  };
}

function project() {
  const dir = tempDir('mcp-playtest-wait-game');
  Object.assign(process.env, { FAKE_STUDIO_INTAKE: base, FAKE_STUDIO_LOG: path.join(dir, 'studio.log') });
  fs.writeFileSync(path.join(dir, 'glitchless.playtest.json'), JSON.stringify({ engine: 'roblox', studio: 'FakeRace', studio_mcp: [process.execPath, FAKE], sessions_wait_s: 20, studio_wait_s: 2, scenarios: [{ name: 'seed 7', params: { autoplay: true, seed: 7 }, max_s: 10 }] }));
  process.chdir(dir);
  return dir;
}
const plays = (dir) => fs.readFileSync(path.join(dir, 'studio.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.name === 'start_stop_play' && c.is_start).length;

test('a call holds less than the minute most clients allow, and a run waits longer than the Cloud runs behind', () => {
  assert.ok(HOLD_MS < 60_000, `${HOLD_MS} ms`);
  assert.ok(CLOUD_WAIT_MS >= 6 * 60_000, `${CLOUD_WAIT_MS} ms`);
});

test('a Roblox playtest whose sessions are readable late answers early, and wait gets its result without playing again', async () => {
  const dir = project();
  const call = await connect();
  assert.match((await call({ wait: true })).text, /No playtest has run in this project/);

  CALL_LIMITS.holdMs = 300;
  readable = false; // so the run can't end before the calls below, however slow or fast the computer
  const first = await call({ engine: 'roblox', save_as: 'baseline', quick: true, max_seconds: 10 });
  assert.ok(first.ms < 15_000, `it answered in ${first.ms} ms, not once the run had its sessions or gave up on them (20 s)`);
  assert.equal(first.isError, false, 'still running is no error');
  assert.match(first.text, /The playtest is still running \(started \d+ s ago\); nothing has gone wrong\. Latest step: .+/);
  assert.match(first.text, /again with only wait: true/);

  const again = await call({ engine: 'roblox' });
  assert.ok(again.isError);
  assert.match(again.text, /already running in this project[\s\S]*wait: true/, 'a second run is refused, and says how to get the first');

  let last;
  do {
    last = await call({ wait: true });
    assert.match(last.text, /still running/, 'a wait answers in time too, and can be made again');
    assert.ok(last.ms < 15_000, `${last.ms} ms`);
  } while (empty < 2); // the run has looked for its sessions, found none, and looked again
  readable = true;
  for (const end = Date.now() + 60_000; /still running/.test(last.text) && Date.now() < end; ) last = await call({ wait: true });
  assert.match(last.text, /Verdict: NONE/);
  assert.match(last.text, /baseline: .+baseline\.json/);
  assert.equal(plays(dir), 1, 'Studio played once');
  assert.equal((await call({ wait: true })).text, last.text, 'the result stays, for a client that missed it');
});

test("a run that fails after its call answered gives its error to wait", async () => {
  project();
  const call = await connect();
  CALL_LIMITS.holdMs = 300;
  process.env.FAKE_STUDIO_SERVICE = '';
  const first = await call({ engine: 'roblox' });
  delete process.env.FAKE_STUDIO_SERVICE;
  CALL_LIMITS.holdMs = 15_000;
  const r = /still running/.test(first.text) ? await call({ wait: true }) : first;
  assert.ok(r.isError);
  assert.match(r.text, /set "service" in glitchless\.playtest\.json/);
});
