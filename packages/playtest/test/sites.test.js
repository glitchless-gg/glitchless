// The game check names the site a game was posted on from its own table (check-site.js siteOf), since this package
// ships without the server. A board names the same sites from the server's table (server/src/sites.js SITES), so
// every site a board names must read the same in a game check's report: a site added to one table and not the other
// fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SITES } from '../../../server/src/sites.js';
import { siteOf } from '../src/check-site.js';

test("a game check names every site a board's $site names, as the board does", () => {
  for (const { site, hosts, referrers } of SITES) {
    for (const h of [...hosts, ...referrers]) {
      assert.equal(siteOf(h), site, `${h}: a board says ${site}; add it to siteOf in packages/playtest/src/check-site.js`);
      assert.equal(siteOf(`game.${h}`), site, `game.${h}: a board says ${site}; add it to siteOf in packages/playtest/src/check-site.js`);
    }
  }
});
