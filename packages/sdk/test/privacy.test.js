// Anonymous mode: what leaves the browser. See PRIVACY.md.
import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageUrl, scrubUrls } from '../src/core.js';
import { anonymizeDevice } from '../src/device.js';

test('pageUrl keeps origin and path for web pages and drops the local path for file:// pages', () => {
  assert.equal(pageUrl({ protocol: 'https:', origin: 'https://cdn.example.com', pathname: '/play/index.html' }), 'https://cdn.example.com/play/index.html');
  assert.equal(pageUrl({ protocol: 'http:', origin: 'http://localhost:5173', pathname: '/' }), 'http://localhost:5173/');
  assert.equal(pageUrl({ protocol: 'file:', origin: 'null', pathname: '/Users/alice/Downloads/game.html' }), 'file:');
  assert.equal(pageUrl({ protocol: 'file:', origin: 'file://', pathname: '/C:/Users/alice/Downloads/game.html' }), 'file:');
  assert.equal(pageUrl({ protocol: '', origin: 'null', pathname: '/home/alice/game.html' }), 'file:');
  assert.equal(pageUrl(null), null);
});

test('scrubUrls drops query strings and fragments, keeps the path', () => {
  assert.equal(scrubUrls('failed to load https://cdn.example.com/a/level2.glb?token=abc123&u=sam#top'), 'failed to load https://cdn.example.com/a/level2.glb');
  assert.equal(scrubUrls("fetch 'http://localhost:5173/api?email=a@b.c' failed"), "fetch 'http://localhost:5173/api' failed");
  assert.equal(scrubUrls('no urls here'), 'no urls here');
});

test('scrubUrls drops local directory paths from file:// URLs while keeping filename and line:col', () => {
  assert.equal(scrubUrls('failed to load file:///Users/alice/Downloads/game.html'), 'failed to load file:///game.html');
  assert.equal(scrubUrls('at draw (file:///C:/Users/alice/Downloads/game.html:45:12)'), 'at draw (file:///game.html:45:12)');
  assert.equal(scrubUrls('at draw (file:///home/alice/dev/game.html?t=1:45:12)'), 'at draw (file:///game.html:45:12)');
  assert.equal(scrubUrls('draw@file:///home/alice/game.html#top:10:3'), 'draw@file:///game.html:10:3');
});

test('scrubUrls takes the whole user name out of a file:// URL written with spaces', () => {
  assert.equal(scrubUrls('failed to load file:///C:/Users/Sam Smith/Downloads/game.html'), 'failed to load file:///game.html');
  assert.equal(scrubUrls('failed to load file:///C:/Users/Sam%20Smith/Downloads/game.html'), 'failed to load file:///game.html');
  assert.equal(scrubUrls('at draw (file:///Users/Sam J. Smith/dev/game.html?t=1:45:12)'), 'at draw (file:///game.html:45:12)');
  assert.equal(scrubUrls("'file:///home/Pat O'Brien/game.html' and https://example.com/a/b"), "'file:///game.html' and https://example.com/a/b");
  assert.equal(scrubUrls("open 'file:///Users/Sam Smith' failed"), "open 'file:///~' failed");
  assert.equal(scrubUrls('cannot list file:///Users/Sam Smith because the folder is locked'), 'cannot list file:///~ folder is locked');
  assert.equal(scrubUrls('file:///Users/alice/game.html is missing, so the and/or menu can\'t open'), 'file:///game.html is missing, so the and/or menu can\'t open');
});

test('scrubUrls takes the user name out of plain paths, by the rule the engine SDKs share', () => {
  const { cases } = JSON.parse(fs.readFileSync(new URL('../../../godot/test/fixtures/scrub.json', import.meta.url), 'utf8'));
  for (const [text, sent] of cases) assert.equal(scrubUrls(text), sent);
  assert.equal(scrubUrls('at load (C:\\Users\\Sam Smith\\game\\resources\\app.asar\\main.js:45:12)'), 'at load (C:\\Users\\~\\game\\resources\\app.asar\\main.js:45:12)');
  assert.equal(scrubUrls('load@/home/sam/game/main.js:45:12'), 'load@/home/~/game/main.js:45:12');
  assert.equal(scrubUrls('C:\\Users\\Sam C:\\Users\\Ana Cruz\\a.json'), 'C:\\Users\\~ C:\\Users\\~\\a.json');
});

test("scrubUrls leaves a web address's own /home/ and /users/ folders", () => {
  for (const text of ['at draw (https://example.com/home/game/main.js:45:12)', 'https://example.com/Users/list/all.json', 'http://localhost:5173/home/game/a.js', 'http://[::1]/home/game/a.js', 'GET /api/home/game/a.js', 'GET /users/42/save failed'])
    assert.equal(scrubUrls(text), text);
});

test('scrubUrls keeps the line and column of stack frames', () => {
  const chrome = 'TypeError: x is undefined\n    at spawnScorePopup (http://localhost:5173/src/fx.js?t=1712:45:12)\n    at http://localhost:5173/src/main.js?v=9:10:3';
  assert.equal(scrubUrls(chrome), 'TypeError: x is undefined\n    at spawnScorePopup (http://localhost:5173/src/fx.js:45:12)\n    at http://localhost:5173/src/main.js:10:3');
  const firefox = 'spawnScorePopup@http://localhost:5173/src/fx.js?t=1712:45:12\n@http://localhost:5173/src/main.js#x:10:3';
  assert.equal(scrubUrls(firefox), 'spawnScorePopup@http://localhost:5173/src/fx.js:45:12\n@http://localhost:5173/src/main.js:10:3');
});

test('anonymizeDevice keeps tiers and drops identifying detail', () => {
  const full = {
    browser: 'Chrome',
    browser_version: '141.0.7390.54',
    os: 'macOS',
    mobile: false,
    gpu: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version)',
    gpu_vendor: 'Apple',
    gpu_tier: 'high',
    webgl: 2,
    cores: 16,
    memory_gb: 64,
    screen: [1728, 1117],
    dpr: 2,
  };
  assert.deepEqual(anonymizeDevice(full), { browser: 'Chrome', browser_version: '141', os: 'macOS', mobile: false, gpu_tier: 'high', webgl: 2, screen: [1728, 1117], dpr: 2 });
  assert.equal(anonymizeDevice(null), null);
});
