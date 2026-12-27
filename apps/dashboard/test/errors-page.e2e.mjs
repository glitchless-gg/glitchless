// npm run build -w glitchless-dashboard && node apps/dashboard/test/errors-page.e2e.mjs
// The Errors page when its two reads answer differently: the errors read by day, the overview read (its sessions
// numbers) refused as too large. All traffic is answered in the browser with local fixtures.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';

const dist = path.resolve(process.argv[2] ?? 'apps/dashboard/dist');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
const DAY = 86_400_000;
const service = 'local-game';
const day0 = Math.floor(Date.now() / DAY) * DAY - 3 * DAY;
const refusal = 'This range holds more than Glitchless can read at once, so it was not read. Ask for a shorter range.';
const issue = {
  fingerprint: 'f00dfeed',
  fingerprints: ['95f44453', '42543a9d'], // as an error in a Unity coroutine has: one from each build
  message: 'Cannot read properties of undefined (reading "hp")',
  kind: 'error',
  location: 'player.js:42',
  count: 9,
  sessions: 4,
  sessions_pct: 10,
  players: 3,
  first_seen: day0 + 3_600_000,
  last_seen: day0 + 2 * DAY,
  first_version: '1.0',
  versions: ['1.0'],
  levels: ['caves'],
  stack: 'TypeError: Cannot read properties of undefined\n    at hit (player.js:42:7)',
  sample_session: 's_1',
  sample_ts: day0 + 3_600_000,
  breadcrumbs: [],
  series: [4, 0, 5],
};
try {
  for (const width of [1024, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'localhost') return route.abort();
      const p = url.pathname;
      if (['/', '/glitchless-icon-64.png', '/favicon.svg', '/favicon.ico'].includes(p) || p.startsWith('/assets/')) {
        return route.fulfill({ path: path.join(dist, p === '/' ? 'index.html' : p) });
      }
      if (p === '/v1/query/services') return route.fulfill({ json: { services: [{ service, envs: ['prod'], versions: ['1.0'], last_seen: Date.now() }] } });
      if (p === '/v1/query/dashboard') return route.fulfill({ json: { dashboard: { pages: [{ id: 'errors', view: 'errors', title: 'Errors', icon: 'errors' }] } } });
      if (p === '/v1/query/overview') return route.fulfill({ status: 422, json: { error: refusal, reason: 'deadline' } });
      if (p === '/v1/query/errors') {
        return route.fulfill({
          json: {
            meta: { service, from: day0, to: day0 + 3 * DAY, bucket_ms: DAY, resolution: 'day', approximate: [], note: 'This range holds more than Glitchless can read minute by minute at once, so it is answered by day.' },
            issues: [issue],
            ts: [day0, day0 + DAY, day0 + 2 * DAY],
            engine: 'web',
          },
        });
      }
      return route.fulfill({ json: {} });
    });
    page.setDefaultTimeout(3000);
    const failed = [];
    const check = async (what, fn) => {
      try {
        await fn();
      } catch (err) {
        failed.push(`${what}: ${err.message.split('\n')[0]}`);
      }
    };
    await page.goto('http://localhost/#/errors');
    await page.getByText(issue.message).first().waitFor();
    await check('#2 the overview\'s refusal is said where its numbers would be', () => page.getByText(refusal).first().waitFor());
    // #4: the errors read went by day, and the header says so, before and after an issue is opened (the page's
    // queries are the same: only the route's argument changed).
    const byDay = page.locator('.daily-note', { hasText: 'By day' });
    await check('#4 the by-day badge shows', () => byDay.waitFor());
    await page.getByText(issue.message).first().click();
    await page.locator('.drawer').waitFor();
    await page.waitForTimeout(300);
    await check('#4 the by-day badge stays when an issue is opened', async () => assert.equal(await byDay.count(), 1));
    // #5: the issue's chart is drawn on the errors read's own days, though the overview's read was refused.
    await check('#5 the issue\'s chart is drawn', () => page.locator('.drawer').getByText('Occurrences over time').waitFor());
    await check('no sideways scroll with the drawer open', async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width));
    await page.locator('.drawer .btn.close').click();
    await page.waitForTimeout(300);
    await check('#4 the by-day badge stays when the issue is closed', async () => assert.equal(await byDay.count(), 1));
    // A link from before the issue had one ID (an alert's) opens it, with its row marked.
    await page.evaluate(() => (location.hash = '#/errors/95f44453'));
    await check('an ID from one build opens its issue', () => page.locator('.drawer').getByText('f00dfeed').first().waitFor());
    await check('and marks its row', async () => assert.equal(await page.locator('tr.sel').count(), 1));
    await check('no page errors', async () => assert.deepEqual(errors, []));
    await page.close();
    assert.deepEqual(failed, [], `${width} px`);
    console.log(width, 'px passed: the overview refusal shown, the by-day badge kept through the drawer, the chart on its own days.');
  }
} finally {
  await browser.close();
}
