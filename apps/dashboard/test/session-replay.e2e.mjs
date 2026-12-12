// npm run build -w glitchless-dashboard && node apps/dashboard/test/session-replay.e2e.mjs
// All traffic is answered in the browser with local fixtures.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';

const dist = path.resolve(process.argv[2] ?? 'apps/dashboard/dist');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  for (const width of [1440, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const reads = [];
    const errors = [];
    const service = 'local-game';
    const start = Date.now() - 60_000;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'localhost') return route.abort();
      const p = url.pathname;
      if (['/', '/glitchless-icon-64.png', '/favicon.svg', '/favicon.ico'].includes(p) || p.startsWith('/assets/')) {
        return route.fulfill({ path: path.join(dist, p === '/' ? 'index.html' : p) });
      }
      if (p === '/v1/query/services') return route.fulfill({ json: { services: [{ service, envs: ['prod'], versions: ['1.0'], last_seen: start }] } });
      if (p === '/v1/query/dashboard') return route.fulfill({ json: { dashboard: { pages: [{ id: 'sessions', view: 'sessions', title: 'Sessions', icon: 'clock' }] } } });
      if (p !== '/v1/query/session') return route.fulfill({ json: {} });
      const params = Object.fromEntries(url.searchParams);
      reads.push(params);
      await wait(50);
      if (params.id === 'error' && reads.length === 3) return route.fulfill({ status: 503, json: { error: 'Try again', reason: 'busy' } });
      return route.fulfill({
        json: {
          meta: { service: params.service },
          session: { session_id: params.id, start, version: '1.0', duration_s: 42, errors: 0, deaths: 0 },
          timeline: [{ type: 'session_start', ts: start }, { type: 'session_end', ts: start + 42_000 }],
          positions: [[start, 'room', 0, 0], [start + 42_000, 'room', 42, 12]],
          frames: [],
        },
      });
    });
    page.setDefaultTimeout(5000);
    await page.goto('http://localhost/#/sessions/example_a');
    await page.getByText('example_a', { exact: true }).waitFor();
    await wait(600);
    assert.equal(reads.length, 1, 'settling on an open replay');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await wait(600);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: '16×' }).click();
    await wait(300);
    assert.deepEqual(reads, [{ service, id: 'example_a' }]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.evaluate(() => { location.hash = '#/sessions/example_b?service=local-game.server'; });
    await page.getByText('example_b', { exact: true }).waitFor();
    await wait(250);
    assert.equal(reads.length, 2);
    assert.deepEqual(reads[1], { service: 'local-game.server', id: 'example_b' });
    await page.evaluate(() => { location.hash = '#/sessions/error'; });
    await wait(600);
    assert.equal(reads.length, 3, 'a failed read does not start a retry loop');
    assert.equal(reads[2].id, 'error');
    await page.getByRole('alert').filter({ hasText: 'This replay couldn’t load' }).waitFor();
    assert.equal(await page.getByText('example_b', { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
    await wait(300);
    assert.equal(reads.length, 4, 'one deliberate retry');
    assert.deepEqual(reads[3], reads[2]);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, 'px passed. One request per selection or manual retry, no repeats on playback or a 503, no horizontal scroll.');
  }
} finally {
  await browser.close();
}
