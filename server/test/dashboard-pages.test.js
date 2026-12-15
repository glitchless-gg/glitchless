// Which pages the dashboard's sidebar lists and which of them ask the server for numbers (apps/dashboard/src/views.js,
// which has no imports, so it runs here as it does in the browser): a game that has sent nothing yet, with and without
// a store connected, and one that has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_PAGES, pagesOf, hasNumbers } from '../../apps/dashboard/src/views.js';

const roblox = { id: 'roblox', title: 'Roblox', icon: 'flag', panels: 7 };
const revenue = { id: 'revenue', title: 'Revenue', icon: 'money', panels: 6 };
const ids = (pages) => pages.map((p) => p.id);

test('before a game sends anything, a connected store has its pages after the Overview, and only they have numbers', () => {
  const pages = pagesOf('', { meta: { service: null }, dashboard: { pages: [roblox, revenue] } });
  assert.deepEqual(ids(pages), ['overview', 'roblox', 'revenue', 'errors', 'sessions', 'live']);
  assert.deepEqual(ids(pages.filter((p) => hasNumbers('', p))), ['roblox', 'revenue'], 'the others say no game is reporting');
  // No store, no answer yet, or an answer about a game (one whose data was just deleted).
  for (const answer of [null, { meta: null, empty: true, dashboard: null }, { meta: { service: 'caverun' }, dashboard: { pages: [roblox] } }]) {
    assert.deepEqual(pagesOf('', answer), EMPTY_PAGES);
  }
  assert.ok(!EMPTY_PAGES.some((p) => hasNumbers('', p)));
});

test('a game that sends has its own pages, and all of them have numbers', () => {
  const pages = [{ id: 'overview', panels: 8 }, roblox, { id: 'errors', view: 'errors' }];
  assert.deepEqual(pagesOf('caverun', { meta: { service: 'caverun' }, dashboard: { pages } }), pages);
  assert.deepEqual(pagesOf('caverun', null), [], 'none until the server answers');
  assert.ok(pages.every((p) => hasNumbers('caverun', p)));
  assert.ok(hasNumbers('caverun', undefined), 'a share link asks for its board without naming a page');
});
