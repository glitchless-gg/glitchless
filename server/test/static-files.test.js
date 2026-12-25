// The files the server sends as they are (app.js serveStatic): whole, with their length, which CloudFront needs before it
// compresses one.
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
  const files = { 'main-Ab12Cd34.js': 'x'.repeat(300_000), 'names.css': '/* Zoë’s 猫 */', 'empty.js': '', 'index.html': '<head></head>' };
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
  assert.match((await at('main-Ab12Cd34.js')).headers.get('cache-control'), /immutable/);
  assert.equal((await at('names.css')).headers.get('cache-control'), 'no-cache');

  // Deleted between the look and the read.
  const { readFile } = fs.promises;
  t.after(() => (fs.promises.readFile = readFile));
  fs.promises.readFile = (file, ...rest) => {
    fs.rmSync(file, { force: true });
    return readFile(file, ...rest);
  };
  assert.equal((await at('names.css')).status, 404);
});
