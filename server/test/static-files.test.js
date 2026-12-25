// What the server sends with its length, which CloudFront needs before it compresses an answer: the files it sends as they
// are (app.js serveStatic), and queries' answers. And how long a browser may keep each file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { FileStore } from '../src/stores/file.js';
import { tempDir } from '../../scripts/temp-dir.mjs';

test('a file goes out whole with its length, HEAD gets the length alone, and one that is gone is a 404', async (t) => {
  const dir = tempDir('static');
  fs.mkdirSync(path.join(dir, 'assets'));
  const files = { 'assets/main-Ab12Cd34.js': 'x'.repeat(300_000), 'names.css': '/* Zoë’s 猫 */', 'empty.js': '', 'index.html': '<head></head>' };
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  const server = http.createServer(createApp({ store: new FileStore(tempDir('static-store')), staticRoutes: [{ prefix: '/', dir }] }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const at = (name, init) => fetch(`http://127.0.0.1:${server.address().port}/${name}`, init);
  for (const [name, body] of Object.entries(files)) {
    const length = String(Buffer.byteLength(body));
    const got = await at(name);
    assert.deepEqual([got.status, got.headers.get('content-length'), await got.text()], [200, length, body], name);
    const head = await at(name, { method: 'HEAD' });
    assert.deepEqual([head.status, head.headers.get('content-length'), await head.text()], [200, length, ''], name);
  }

  // Deleted between the look and the read.
  const { readFile } = fs.promises;
  t.after(() => (fs.promises.readFile = readFile));
  fs.promises.readFile = (file, ...rest) => {
    fs.rmSync(file, { force: true });
    return readFile(file, ...rest);
  };
  assert.equal((await at('names.css')).status, 404);
});

test("a build's own files are kept for good; any other is asked about again, and sent only when it changed", async (t) => {
  const dir = tempDir('static');
  const put = (name, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  };
  // The logo's name is as long as a hash, but its address stays when the picture changes.
  put('assets/main-Ab12Cd34.js', 'main');
  put('assets/plain.js', 'plain');
  put('brand/glitchless-lockup-light.png', 'one');
  put('glitchless.js', 'sdk 1');
  put('index.html', '<head></head>');
  const server = http.createServer(createApp({ store: new FileStore(tempDir('static-store')), staticRoutes: [{ prefix: '/play/', dir }, { prefix: '/', dir, spa: true }] }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const at = async (name, tag, method = 'GET') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/${name}`, { method, headers: tag ? { 'if-none-match': tag } : {} });
    return { status: res.status, cache: res.headers.get('cache-control'), tag: res.headers.get('etag'), length: res.headers.get('content-length'), body: await res.text() };
  };
  for (const name of ['assets/main-Ab12Cd34.js', 'play/assets/main-Ab12Cd34.js']) assert.equal((await at(name)).cache, 'public, max-age=31536000, immutable', name);
  // The last is a missing picture: the app's page answers for it.
  for (const name of ['assets/plain.js', 'brand/glitchless-lockup-light.png', 'glitchless.js', '', 'play/', 'brand/glitchless-lockup-gone.png']) assert.equal((await at(name)).cache, 'no-cache', name);

  const { tag } = await at('glitchless.js');
  for (const sent of [tag, `W/${tag}`, `"other", W/${tag}`, '*']) {
    for (const method of ['GET', 'HEAD']) assert.deepEqual(await at('glitchless.js', sent, method), { status: 304, cache: 'no-cache', tag, length: null, body: '' }, `${method} ${sent}`);
  }
  assert.equal((await at('glitchless.js', '"other"')).status, 200);
  put('glitchless.js', 'sdk 2');
  const next = await at('glitchless.js', tag);
  assert.deepEqual([next.status, next.body], [200, 'sdk 2'], 'the same size, another file');
  assert.notEqual(next.tag, tag);
});

test("a query's answer says its length in bytes, made now or kept, and a member's is never stored", async (t) => {
  const server = http.createServer(createApp({ store: new FileStore(tempDir('static-store')), staticRoutes: [] }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const session = { service: 'zoomies', env: 'prod', version: '1.0.0', session_id: 's1', player_id: 'p1' };
  const events = [{ type: 'session_start' }, { type: 'level_start', level: 'Zoë’s 猫' }, { type: 'death', level: 'Zoë’s 猫', cause: 'spikes' }];
  const now = Date.now();
  const sent = await fetch(`${base}/v1/intake?token=gl_pub_dev`, { method: 'POST', body: JSON.stringify({ ...session, sdk: 'test', events: events.map((e, i) => ({ ts: now - 5000 + i, ...e })) }) });
  assert.equal(sent.status, 202, await sent.text());
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${base}/v1/query/session?service=zoomies&id=s1`);
    const body = await res.text();
    assert.match(body, /Zoë’s 猫/);
    assert.equal(JSON.parse(body).error, undefined);
    assert.deepEqual([res.status, res.headers.get('content-length'), res.headers.get('cache-control')], [200, String(Buffer.byteLength(body)), 'no-store']);
  }
});
