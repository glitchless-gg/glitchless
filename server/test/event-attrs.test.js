// Overview and findings read how many of each custom event was sent, but the attributes of few: those their board
// findings read (board-findings.js boardAttrs). A store may leave the rest out of the cells it answers with
// (rollups.js keepEventAttrs). Here: what that keeps, that the game's currency and the findings come out the same, and
// that the version comparison counts each of the game's top events by its own name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, versions, cellsOf } from '../src/analytics.js';
import { keepEventAttrs, newCell, attrKey, sumKey, distKey, OTHER } from '../src/rollups.js';
import { gameCurrency } from '../src/sums.js';
import { boardAttrs } from '../src/board-findings.js';
import { findings } from '../src/findings.js';
import { validateBoard } from '../src/board.js';
import { genreSessions } from './helpers/game-data.js';

const HOUR = 3_600_000;
const NOW = Date.now();
const START = Math.floor((NOW - 5 * HOUR) / 60_000) * 60_000;
const q = { service: 'arena', from: START - 60_000, to: NOW, type: 'all' };

test('keepEventAttrs keeps the named events, OTHER and the named attributes of any event, and nothing else', () => {
  const c = newCell();
  Object.assign(c.ev, { buy: 3, tip: 2 });
  c.evk = { tip: 2 };
  c.evv = { [attrKey('buy', 'item', 'gems')]: 3, [attrKey('tip', 'to', 'ana')]: 2, [attrKey('tip', 'currency', 'EUR')]: 2, [OTHER]: 4 };
  c.evs = { [sumKey('buy', 'amount', 'USD')]: [1497, 3], [sumKey('tip', 'amount', 'EUR')]: [200, 2] };
  c.evq = { [distKey('tip', 'amount')]: { n: 2 } };
  c.evqc = { tip: 1, buy: 2 };
  const ev = c.ev;
  const evs = c.evs;
  keepEventAttrs([c], { names: new Set(['buy']), attrs: new Set(['currency']) });
  assert.equal(c.ev, ev, 'counts per name stay as they are');
  assert.deepEqual(c.evk, { tip: 2 });
  assert.deepEqual(c.evv, { [attrKey('buy', 'item', 'gems')]: 3, [attrKey('tip', 'currency', 'EUR')]: 2, [OTHER]: 4 });
  assert.deepEqual(c.evs, { [sumKey('buy', 'amount', 'USD')]: [1497, 3] });
  assert.notEqual(c.evs, evs, 'a map that loses entries is a new one');
  assert.deepEqual(c.evq, {}, 'a map the cell has stays, emptied');
  assert.deepEqual(c.evqc, { buy: 2 });
  assert.ok(!('evx' in c) && !('evl' in c), 'one it lacks stays out');
  // Kept as it is when nothing goes.
  const evv = c.evv;
  keepEventAttrs([c], { names: new Set(['buy']), attrs: new Set(['currency']) });
  assert.equal(c.evv, evv);
});

// A game whose board measures gold per hour played, with no currency of its own: sums are shown in the game's, which
// its tips decide (more of them, in EUR), though tips are on no panel.
const sessions = genreSessions({ start: START, spanMs: 4 * HOUR, sessions: 120, matches: [6, 10], prefix: 'e', seed: 11 });
const tips = sessions.flatMap((list) => list.filter((e) => e.name === 'gold').slice(0, 2).map((e) => ({ ...e, ts: e.ts + 1, name: 'tip', attrs: { amount: 2, currency: 'EUR', to: 'ana' } })));
const buys = sessions.flatMap((list) => list.filter((e) => e.name === 'gold').slice(0, 1).map((e) => ({ ...e, ts: e.ts + 2, name: 'gold', attrs: { amount: 5, currency: 'USD', source: 'shop' } })));
const events = [...sessions.flat(), ...tips, ...buys].sort((a, b) => a.ts - b.ts);
const BOARD = {
  pages: [
    {
      id: 'economy',
      title: 'Economy',
      panels: validateBoard({
        panels: [
          { type: 'stat', event: 'gold', sum: 'amount', per: '$hours', title: 'Gold per hour played' },
          { type: 'breakdown', event: 'match_end', by: 'hero', rate: 'won' },
          { type: 'distribution', event: 'match_end', of: 'duration_s', unit: 's' },
        ],
      }).panels,
    },
  ],
};
const kept = (keep) => {
  const ctx = buildContext(events, q);
  keepEventAttrs(cellsOf(ctx).map(({ c }) => c), keep);
  return ctx;
};

test("the game's currency and its findings are the same from the attributes a board's findings read", () => {
  const full = buildContext(events, q);
  assert.equal(gameCurrency(full), 'EUR', 'the test is of what it says: an event on no panel decides the currency');
  assert.equal(gameCurrency(kept(boardAttrs(BOARD))), 'EUR');
  // Without every event's currency, the board's own events would decide it.
  assert.equal(gameCurrency(kept({ names: boardAttrs(BOARD).names })), 'USD');
  const all = findings({ ...full, dashboard: BOARD }, []);
  const few = findings({ ...kept(boardAttrs(BOARD)), dashboard: BOARD }, []);
  assert.deepEqual(few, all);
  assert.ok(all.some((f) => /^(balance|economy|shift)-/.test(f.id)), all.map((f) => f.id).join(', '));
});

test("the version comparison counts each of the game's top events by its own name, never as a filter", () => {
  const base = { service: 'arena', env: 'prod', type: 'custom', level: 'l1' };
  const list = [];
  let ts = START;
  for (const [version, n] of [['1.0', 3], ['1.1', 3]]) {
    for (let i = 0; i < n; i++) {
      const session_id = `v${version}_${i}`;
      list.push({ ...base, type: 'session_start', version, session_id, ts: ts++ });
      // "level:start" and "mode=hard" are names: not level's start attribute, nor mode's value hard.
      for (let k = 0; k < 4; k++) list.push({ ...base, version, session_id, name: 'level:start', ts: ts++ });
      for (let k = 0; k < 2; k++) list.push({ ...base, version, session_id, name: 'mode=hard', ts: ts++ });
      for (let k = 0; k < 7; k++) list.push({ ...base, version, session_id, name: 'level', attrs: { start: 'yes' }, ts: ts++ });
      list.push({ ...base, version, session_id, name: 'mode', attrs: { m: 'hard' }, ts: ts++ });
    }
  }
  const v = versions(buildContext(list, { ...q, from: START - 1, to: ts + 1 })).find((x) => x.version === '1.1');
  assert.equal(v.events['level:start'], 4);
  assert.equal(v.events['mode=hard'], 2);
  assert.equal(v.events.level, 7);
});
