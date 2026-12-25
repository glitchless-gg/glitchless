// A request line that isn't a URL is answered with a 400, on the main port (app.js) and the jam games' (play.js). `new
// URL` refuses "//", and a handler that threw on it would reject with nobody to handle it, which ends the Node process
// and every request it was serving. The games port promises more: whatever its files throw, the request gets a 500.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createApp } from '../src/app.js';
import { defaultAuth } from '../src/auth.js';
import { createPlay } from '../src/play.js';
import { DirFiles } from '../src/stores/rooms-file.js';
import { FileStore } from '../src/stores/file.js';
import { tempDir } from '../../scripts/temp-dir.mjs';

// One request with its path sent as given, down a plain socket (an HTTP client could tidy or refuse it first).
const get = (port, target, method = 'GET') =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(`${method} ${target} HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n`));
    let text = '';
    socket.on('data', (chunk) => (text += chunk));
    socket.on('end', () => {
      const [head, ...rest] = text.split('\r\n\r\n');
      resolve({ status: Number(head.split(' ')[1]), head, body: rest.join('\r\n\r\n') });
    });
    socket.on('error', reject);
    // Unanswered, the request would hang: that's the failure this test is for.
    socket.setTimeout(3000, () => socket.destroy(new Error(`no answer to ${method} ${target}`)));
  });

// The handler on a free port, and the rejections nobody handled, any of which would have ended the process.
async function serving(t, handler) {
  const unhandled = [];
  const note = (err) => unhandled.push(err);
  process.on('unhandledRejection', note);
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => {
    process.off('unhandledRejection', note);
    server.close();
  });
  return { port: server.address().port, unhandled };
}

test('a request for "//" gets a 400 and the server carries on', async (t) => {
  const store = new FileStore(tempDir('line'));
  const { port, unhandled } = await serving(t, createApp({ store, auth: defaultAuth(), logger: { warn() {}, error() {} } }));

  for (const target of ['//', '//?token=gl_pub_dev']) {
    const bad = await get(port, target);
    assert.equal(bad.status, 400, target);
    assert.match(bad.body, /\{"error":"bad request"\}/);
  }
  const health = await get(port, '/v1/health');
  assert.equal(health.status, 200);
  assert.match(health.body, /"ok":true/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, [], 'nothing was left to reject unhandled');
});

test('the games port answers a bad address with a 400 or 404 and carries on', async (t) => {
  const files = new DirFiles(tempDir('play-line'));
  await files.put('ABCDE/neon-dash/1/index.html', Buffer.from('<title>Neon Dash</title>'));
  const logged = [];
  const { port, unhandled } = await serving(t, createPlay({ files, logger: { error: (...args) => logged.push(args) } }));

  const long = 'a'.repeat(300);
  for (const [target, status] of [
    ['//', 400],
    ['//?x=1', 400],
    ['/%', 400],
    ['/r/ABCDE/neon-dash/1/%00', 404],
    ['/r/ABCDE/neon-dash/1/index.html/more', 404],
    [`/r/ABCDE/neon-dash/1/${long}`, 404],
    [`/r/ABCDE/neon-dash/1/${'folder/'.repeat(1000)}`, 404],
    ['/r/ABCDE/neon-dash/1', 404],
  ]) {
    const name = target.slice(0, 60);
    assert.equal((await get(port, target)).status, status, name);
    assert.equal((await get(port, target, 'HEAD')).status, status, `HEAD ${name}`);
    const game = await get(port, '/r/ABCDE/neon-dash/1/index.html');
    assert.equal(game.status, 200, `after ${name}`);
    assert.equal(game.body, '<title>Neon Dash</title>');
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, [], 'nothing was left to reject unhandled');
  assert.deepEqual(logged, [], "a bad address isn't an error to look into");
});

test('the games port answers an error it did not expect with a 500, logs it, and carries on', async (t) => {
  const broken = new Error("EIO: i/o error, read '/srv/glitchless/data'");
  const files = { get: async (key) => (key.endsWith('broken.js') ? Promise.reject(broken) : Buffer.from('fine')) };
  const logged = [];
  const { port, unhandled } = await serving(t, createPlay({ files, logger: { error: (...args) => logged.push(args) } }));

  const res = await get(port, '/r/ABCDE/neon-dash/1/broken.js');
  assert.equal(res.status, 500);
  assert.match(res.head, /X-Content-Type-Options: nosniff/i);
  assert.doesNotMatch(res.body, /EIO|srv/, "players aren't shown the server's folders");
  assert.equal(logged.length, 1);
  assert.ok(logged[0].includes(broken), 'the log line has the error');
  assert.equal((await get(port, '/r/ABCDE/neon-dash/1/main.js')).status, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, [], 'nothing was left to reject unhandled');
});
