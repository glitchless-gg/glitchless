// npm run build -w glitchless-dashboard && node apps/dashboard/test/switch-game.e2e.mjs
// Another game picked with a dashboard editor open. The page wasn't told apart by game, so the first game's unsaved
// pages or panels stayed on screen under the second one, and Save wrote them over its dashboard, with no undo. Two
// made-up games on a server of this test's own, in Chrome, at a desktop's width and a phone's.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { tempDir } from '../../../scripts/temp-dir.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
const [port, playPort] = [await freePort(), await freePort()];
const base = `http://localhost:${port}`;
const server = spawn(process.execPath, [path.join(ROOT, 'server/src/local.js')], {
  env: { ...process.env, PORT: String(port), GLITCHLESS_PLAY_PORT: String(playPort), GLITCHLESS_DATA_DIR: path.join(tempDir('switch-game'), 'data'), GLITCHLESS_DATADOG: 'off', GLITCHLESS_OTLP: 'off', GLITCHLESS_API_KEY: '', GLITCHLESS_ALERT_WEBHOOK: '' },
  stdio: ['ignore', 'pipe', 'inherit'],
});

const send = async (service, level) => {
  const ts = Date.now() - 60_000;
  const events = [
    { type: 'session_start', ts },
    { type: 'level_start', ts: ts + 1, level },
    { type: 'pos', ts: ts + 2, level, pts: Array.from({ length: 10 }, (_, i) => [ts + 2 + i, i + 0.5, 1, 0.5]) },
    { type: 'custom', ts: ts + 20, name: `${service}-event`, attrs: {} },
  ];
  const res = await fetch(`${base}/v1/intake?token=gl_pub_dev`, { method: 'POST', body: JSON.stringify({ service, env: 'prod', version: '1.0', session_id: `${service}-${level}-${ts}`, player_id: service, events }) });
  assert.ok(res.ok, `intake answered ${res.status}`);
};
// The same page ids in both games, as automatic dashboards have.
const dashboardOf = (game) => ({
  pages: [
    { id: 'overview', title: `${game} board`, panels: [{ type: 'stat', title: `${game} stat`, metric: 'sessions' }] },
    { id: 'heatmaps', title: 'Heatmaps', view: 'heatmaps' },
    { id: 'live', title: 'Live Tail', view: 'live' },
  ],
});
const at = (game) => `${base}/v1/dashboard?service=${game}`;
const put = (game) => fetch(at(game), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(dashboardOf(game)) });
const stored = async (game) => {
  const { dashboard } = await (await fetch(at(game))).json();
  return dashboard.pages.map((p) => [p.id, p.title, p.panels?.[0].title ?? null]);
};
const untouched = (game) => [['overview', `${game} board`, `${game} stat`], ['heatmaps', 'Heatmaps', null], ['live', 'Live Tail', null]];

let browser;
try {
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('listening') && resolve());
    server.on('exit', (code) => reject(new Error(`server exited (${code})`)));
    setTimeout(() => reject(new Error('server did not start')), 15_000).unref();
  });
  await send('alpha', 'meadow');
  await send('alpha', 'cave');
  await send('beta', 'dock');

  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
  for (const width of [1280, 375]) {
    const failed = [];
    // Each on a page of its own, opened on alpha, with both games' dashboards as they were made.
    const check = async (what, hash, fn) => {
      await put('alpha');
      await put('beta');
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(4000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const asked = [];
      let answer = true; // to "lose your changes?"
      page.on('dialog', (d) => (asked.push(d.message()), answer ? d.accept() : d.dismiss()));
      // beta's dashboard is answered only once `open` is called: what the switch shows until then is on trial too.
      let open;
      const gate = new Promise((r) => (open = r));
      await page.route(/\/v1\/query\/dashboard\?.*service=beta/, async (route) => (await gate, route.continue()));
      const picker = page.locator('.svc-pick select');
      const pick = async (game) => {
        if (width < 760) await page.locator('.menu-btn').click();
        await picker.selectOption(game);
        if (width < 760) await page.locator('.nav-close').click();
      };
      const narrow = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, 'sideways scroll');
      // Whoever is at the keyboard presses Save if the page lets them.
      const save = async (name) => {
        const button = page.getByRole('button', { name });
        if ((await button.count()) && (await button.isEnabled())) {
          const sent = page.waitForResponse((r) => r.request().method() === 'PUT');
          await button.click();
          await sent;
        }
      };
      try {
        await page.addInitScript(() => localStorage.getItem('glitchless.service') ?? localStorage.setItem('glitchless.service', 'alpha'));
        await page.goto(`${base}/#/${hash}`);
        await fn({ page, pick, picker, open, save, narrow, asked, answer: (v) => (answer = v) });
        assert.deepEqual(errors, [], 'page errors');
      } catch (err) {
        failed.push(`${what}: ${err.message.split('\n').slice(0, 12).join('\n    ')}`);
      }
      open();
      await page.close();
    };
    const titles = (page) => page.getByLabel('Page title');

    await check('Edit pages', 'pages', async ({ page, pick, open, save, narrow }) => {
      await titles(page).first().fill('Renamed in alpha');
      await narrow();
      await pick('beta');
      await page.waitForTimeout(200);
      await save('Save pages');
      assert.deepEqual(await stored('beta'), untouched('beta'), "saved before beta's pages were read");
      assert.equal(await titles(page).count(), 0, "alpha's pages listed under beta");
      open();
      await page.waitForFunction(() => document.querySelector('[aria-label="Page title"]')?.value === 'beta board');
      assert.ok(await page.getByRole('button', { name: 'Save pages' }).isDisabled(), 'nothing of beta changed yet');
      // beta's own edits still save, to beta.
      await titles(page).first().fill('Renamed in beta');
      await save('Save pages');
      assert.equal((await stored('beta'))[0][1], 'Renamed in beta');
      assert.deepEqual(await stored('alpha'), untouched('alpha'));
    });

    await check('Edit as JSON', 'pages', async ({ page, pick, open, save, narrow }) => {
      await page.getByRole('button', { name: 'Edit as JSON' }).click();
      await narrow();
      await pick('beta');
      open();
      await page.waitForTimeout(500);
      await save('Save pages');
      assert.deepEqual(await stored('beta'), untouched('beta'));
      assert.equal(await page.locator('textarea').count(), 0, "alpha's JSON open under beta");
    });

    await check('Edit panels', 'overview', async ({ page, pick, open, save, narrow }) => {
      await page.getByRole('button', { name: 'Edit panels' }).click();
      const editor = page.locator('textarea.board-editor');
      assert.match(await editor.inputValue(), /alpha stat/);
      await narrow();
      await pick('beta');
      await page.waitForTimeout(200);
      await save('Save panels');
      assert.deepEqual(await stored('beta'), untouched('beta'), "saved before beta's pages were read");
      open();
      await page.getByText('beta stat').first().waitFor();
      await save('Save panels');
      assert.deepEqual(await stored('beta'), untouched('beta'));
      await page.getByRole('button', { name: 'Edit panels' }).click();
      await editor.fill((await editor.inputValue()).replace('beta stat', 'beta edited'));
      await save('Save panels');
      assert.equal((await stored('beta'))[0][2], 'beta edited');
      assert.deepEqual(await stored('alpha'), untouched('alpha'));
    });

    await check('Switching asks before unsaved edits go', 'pages', async ({ page, pick, picker, open, asked, answer }) => {
      await titles(page).first().waitFor();
      open();
      await pick('beta');
      await page.waitForFunction(() => document.querySelector('[aria-label="Page title"]')?.value === 'beta board');
      await pick('alpha');
      await page.waitForFunction(() => document.querySelector('[aria-label="Page title"]')?.value === 'alpha board');
      assert.equal(asked.length, 0, 'nothing to lose, nothing asked');
      await titles(page).first().fill('Renamed in alpha');
      answer(false);
      await pick('beta');
      assert.equal(asked.length, 1);
      assert.equal(await picker.inputValue(), 'alpha');
      assert.equal(await titles(page).first().inputValue(), 'Renamed in alpha');
      answer(true);
      await pick('beta');
      await page.waitForFunction(() => document.querySelector('[aria-label="Page title"]')?.value === 'beta board');
      assert.equal(asked.length, 2);
    });

    // A save still on its way when the game changes: it is alpha's, and what it reads again mustn't land under beta.
    await check('A save on its way', 'pages', async ({ page, pick, open }) => {
      open();
      let finish;
      const slow = new Promise((r) => (finish = r));
      await page.route(/\/v1\/dashboard\?/, async (route) => (await slow, route.continue()));
      await titles(page).first().fill('Renamed in alpha');
      await page.getByRole('button', { name: 'Save pages' }).click();
      await pick('beta');
      await page.waitForFunction(() => document.querySelector('[aria-label="Page title"]')?.value === 'beta board');
      const again = page.waitForResponse((r) => r.url().includes('/v1/query/dashboard'));
      finish();
      await again;
      await page.waitForTimeout(300);
      assert.equal(await titles(page).first().inputValue(), 'beta board');
      assert.equal((await stored('alpha'))[0][1], 'Renamed in alpha');
      assert.deepEqual(await stored('beta'), untouched('beta'));
    });

    await check('Live Tail', 'live', async ({ page, pick, open }) => {
      open();
      await page.getByText('Waiting for events').waitFor();
      await page.waitForTimeout(500);
      await send('alpha', 'cave');
      await page.locator('.livefeed').getByText('alpha-event').first().waitFor();
      await pick('beta');
      await page.getByText('every event from beta').waitFor();
      assert.equal(await page.locator('.livefeed').getByText('alpha-event').count(), 0, "alpha's events under beta");
    });

    await check('Heatmaps', 'heatmaps', async ({ page, pick, open }) => {
      open();
      await page.getByRole('button', { name: 'cave' }).click();
      await page.getByText('cave: where players go').waitFor();
      await pick('beta');
      await page.getByText('dock: where players go').waitFor();
    });

    assert.ok(!failed.length, `${width} px\n  ${failed.join('\n  ')}`);
    console.log(width, 'px passed: no edit, event or level of one game shows or saves under another.');
  }
} finally {
  await browser?.close();
  server.kill();
}
