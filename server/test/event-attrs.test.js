// Overview and findings read how many of each custom event was sent, but the attributes of few: those their board
// findings read (board-findings.js boardAttrs). A store may leave the rest out of the cells it answers with
// (rollups.js keepEventAttrs). Here: what that keeps, that the game's currency and the findings come out the same, and
// that the version comparison counts each of the game's top events by its own name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, versions, cellsOf } from '../src/analytics.js';
import { keepEventAttrs, keepsCross, crossKey, newCell, attrKey, sumKey, distKey, OTHER } from '../src/rollups.js';
import { gameCurrency } from '../src/sums.js';
import { boardAttrs } from '../src/board-findings.js';
import { findings } from '../src/findings.js';
import { validateBoard, pageAttrs, READS_NAMED, READS_VALUES, PANEL_TYPES } from '../src/board.js';
import { STORE_PANELS } from '../src/reviews.js';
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

test("every kind of board panel is listed as reading its own events or every event's values, never both", () => {
  for (const type of [...PANEL_TYPES, ...Object.keys(STORE_PANELS)]) assert.ok(READS_NAMED.has(type) !== READS_VALUES.has(type), `${type}: list it in board.js READS_NAMED or READS_VALUES`);
  for (const type of [...READS_NAMED, ...READS_VALUES]) assert.ok(PANEL_TYPES.includes(type) || STORE_PANELS[type], `${type} is no panel`);
});

test("a board page keeps the attributes its panels name of their events, whole events where it can't tell, and every event's currency", () => {
  const dashboard = {
    pages: [
      { id: 'a', panels: validateBoard({ panels: [{ type: 'funnel', steps: 'open,buy:item=gems' }, { type: 'stat', first: 'hello' }, { type: 'stat', never: 'bye' }, { type: 'stat', event: 'tap', per: 'look:where=shop' }, { type: 'stat', event: 'tap', per: '$players' }, { type: 'sessions', sent: 'crash_seen' }] }).panels },
      { id: 'b', panels: validateBoard({ panels: [{ type: 'breakdown', event: 'match_end', by: 'hero', rate: 'result=win' }, { type: 'stat', event: 'gold', sum: 'amount', per: '$hours' }, { type: 'breakdown', event: 'gold', by: '$version' }, { type: 'distribution', event: 'match_end', of: 'duration_s' }] }).panels },
      { id: 'c', panels: validateBoard({ panels: [{ type: 'findings' }, { type: 'store_revenue', measure: 'by_day' }, { type: 'errors' }, { type: 'series', event: 'buy=done' }, { type: 'table', event: 'chat' }, { type: 'stat', event: 'chat:len=3' }] }).panels },
      { id: 'd', panels: validateBoard({ panels: [{ type: 'events' }, { type: 'stat', event: 'tap' }] }).panels },
    ],
  };
  const of = (id) => {
    const r = pageAttrs(dashboard, dashboard.pages.find((p) => p.id === id));
    return r && { names: [...r.names].sort(), attrs: [...r.attrs].sort(), only: Object.fromEntries([...r.only].sort().map(([n, a]) => [n, [...a].sort()])), ...(r.maps ? { maps: [...r.maps].sort() } : {}) };
  };
  assert.deepEqual(of('a'), { names: [], attrs: ['currency', 'sandbox'], only: { buy: ['item'], bye: [], crash_seen: [], hello: [], look: ['where'], open: [], tap: [] } });
  assert.deepEqual(of('b').only, { gold: ['amount'], match_end: ['duration_s', 'hero', 'result'] }, 'by, rate, sum and of; never a $ split');
  // Findings read page b's rate, sum and distribution; a store's revenue, the game's purchases; a value with no key, any attribute; a table,
  // its event's occurrences. A whole event takes the place of some of its attributes.
  assert.deepEqual(of('c'), { names: ['buy', 'chat', 'gold', 'match_end', 'purchase'], attrs: ['currency', 'sandbox'], only: {} });
  assert.deepEqual(of('d'), { names: [], attrs: ['currency', 'sandbox'], only: { tap: [] }, maps: ['evl', 'evv'] }, "an events panel lists every event's attributes, from their values");
  assert.equal(pageAttrs(dashboard, { id: 'e', panels: [{ type: 'from_the_future', event: 'tap' }] }), null, 'a kind not listed keeps every event');
  assert.deepEqual([...pageAttrs(dashboard, { id: 'f', panels: [{ type: 'stat', event: 'tap', avg: 'x', glow: 'y' }] }).names], ['tap'], 'a field not listed keeps its events whole');
  assert.equal(pageAttrs(dashboard, { id: 'v', view: 'errors' }), null, 'a built-in view is no board');
});

test("a board page's cross entries are those its panels read: a flag's rate, and a rate, average or sum per value of a split or a filter's key", () => {
  const crossedOf = (panels) => {
    const page = { id: 'p', panels: validateBoard({ panels }).panels };
    const r = pageAttrs({ pages: [page] }, page);
    return { cross: keepsCross(r), crossed: Object.fromEntries([...r.crossed].sort().map(([n, a]) => [n, [...a].map((k) => k.replace('\u0001', '|')).sort()])) };
  };
  // Counted by attributes, summed and averaged overall, rated by a word: no cross map, so the lake fetches none.
  const counted = [
    { type: 'breakdown', event: 'match_end', by: 'hero' },
    { type: 'series', event: 'match_end', by: 'deck' },
    { type: 'stat', event: 'match_end:mode=ranked' },
    { type: 'stat', event: 'match_end', avg: 'duration_s' },
    { type: 'stat', event: 'gold', sum: 'amount', per: '$hours' },
    { type: 'breakdown', event: 'gold', by: '$version', sum: 'amount' },
    { type: 'breakdown', event: 'match_end', by: 'hero', rate: 'result=win' },
    { type: 'breakdown', event: 'match_end', by: '$version', avg: 'duration_s' },
    { type: 'distribution', event: 'match_end', of: 'placement' },
    { type: 'stat', event: 'coins', per: 'paywall:where=shop' },
  ];
  assert.deepEqual(crossedOf(counted), { cross: false, crossed: {} });
  // A flag's rate reads evb's own entry, by version too; by an attribute or a filter's key, that pair's.
  assert.deepEqual(crossedOf([{ type: 'stat', event: 'match_end', rate: 'won' }]), { cross: true, crossed: { match_end: ['won'] } });
  assert.deepEqual(crossedOf([{ type: 'breakdown', event: 'match_end', by: '$version', rate: 'won' }]), { cross: true, crossed: { match_end: ['won'] } });
  assert.deepEqual(crossedOf([...counted, { type: 'breakdown', event: 'match_end', by: 'deck', rate: 'won' }]).crossed.match_end, ['deck|won', 'won']);
  assert.deepEqual(crossedOf([{ type: 'stat', event: 'match_end:mode=ranked', rate: 'won' }]).crossed.match_end, ['mode|won', 'won']);
  assert.deepEqual(crossedOf([{ type: 'breakdown', event: 'match_end', by: 'deck', avg: 'duration_s' }]).crossed.match_end, ['deck|duration_s']);
  assert.deepEqual(crossedOf([{ type: 'series', event: 'coins', by: 'source', sum: 'amount' }]).crossed.coins, ['source|amount']);
  assert.deepEqual(crossedOf([{ type: 'stat', event: 'gold:source=quest', sum: 'amount', per: '$players' }]).crossed.gold, ['source|amount']);
  // A filter's key and a split together: either may be what it reads per value.
  assert.deepEqual(crossedOf([{ type: 'breakdown', event: 'gold:source=quest', by: 'zone', avg: 'amount' }]).crossed.gold, ['source|amount', 'zone|amount']);
  // Findings read whole events, and an event read whole has no entries listed of its own.
  const withFindings = crossedOf([{ type: 'findings' }, { type: 'breakdown', event: 'match_end', by: 'deck', rate: 'won' }]);
  assert.equal(withFindings.cross, true);
  assert.deepEqual(withFindings.crossed, {});
});

test('keepEventAttrs with `crossed` keeps the cross entries it names and no other, but OTHER; the rest by `only` as before', () => {
  const c = newCell();
  c.ev = { m: 5 };
  c.evv = { [attrKey('m', 'hero', 'ember')]: 2, [attrKey('m', 'deck', 'hog')]: 3 };
  c.evs = { [sumKey('m', 'dur', '')]: [100, 5] };
  c.evx = { [sumKey('m', 'dur', '', 'hero', 'ember')]: [40, 2], [sumKey('m', 'dur', '', 'deck', 'hog')]: [60, 3], [OTHER]: [1, 1] };
  // A counter's sum named as one of its attributes is counted per value of that attribute (rollups.js addCounts).
  c.evx[sumKey('m', 'gold', '', 'gold', 'big')] = [7, 1];
  c.evb = { [sumKey('m', 'won', '')]: [3, 5], [sumKey('m', 'won', '', 'hero', 'ember')]: [1, 2], [sumKey('m', 'won', '', 'deck', 'hog')]: [2, 3] };
  c.evlb = { [sumKey('m', 'won', '', 'perks', 'dash')]: [1, 2] };
  const only = new Map([['m', new Set(['hero', 'deck', 'dur', 'won', 'gold'])]]);
  const crossed = new Map([['m', new Set([crossKey('won'), crossKey('dur', 'deck'), crossKey('gold', 'gold')])]]);
  keepEventAttrs([c], { names: new Set(), only, crossed });
  assert.deepEqual(c.evx, { [sumKey('m', 'dur', '', 'deck', 'hog')]: [60, 3], [OTHER]: [1, 1], [sumKey('m', 'gold', '', 'gold', 'big')]: [7, 1] });
  assert.deepEqual(c.evb, { [sumKey('m', 'won', '')]: [3, 5] }, 'the rate overall, none per value of what a breakdown only counts by');
  assert.deepEqual(c.evlb, {});
  assert.deepEqual(c.evv, { [attrKey('m', 'hero', 'ember')]: 2, [attrKey('m', 'deck', 'hog')]: 3 }, 'the values: by `only`');
  assert.deepEqual(c.evs, { [sumKey('m', 'dur', '')]: [100, 5] });
  // None named: the cross maps go whole, OTHER too.
  const d = newCell();
  d.evb = { [sumKey('m', 'won', '')]: [3, 5], [OTHER]: [1, 1] };
  keepEventAttrs([d], { names: new Set(), only, crossed: new Map([['m', new Set()]]) });
  assert.equal(d.evb, undefined);
});

test('keepEventAttrs keeps only the named attributes of an event in `only`, an entry of two when it has both', () => {
  const c = newCell();
  c.ev = { m: 5 };
  c.evv = { [attrKey('m', 'hero', 'ember')]: 2, [attrKey('m', 'deck', 'hog')]: 3, [attrKey('m', 'x', `a\u0001b`)]: 1 };
  c.evs = { [sumKey('m', 'dur', '')]: [100, 5], [sumKey('m', 'dmg', '')]: [9, 5] };
  c.evx = { [sumKey('m', 'dur', '', 'hero', 'ember')]: [40, 2], [sumKey('m', 'dur', '', 'deck', 'hog')]: [60, 3], [sumKey('m', 'dmg', '', 'hero', 'ember')]: [4, 2] };
  c.evb = { [sumKey('m', 'won', '')]: [3, 5], [sumKey('m', 'won', '', 'hero', 'ember')]: [1, 2], [sumKey('m', 'won', '', 'deck', `a\u0001b`)]: [2, 3] };
  c.evq = { [distKey('m', 'dur')]: { n: 5 }, [distKey('m', 'dmg')]: { n: 5 } };
  c.evqc = { m: 1, z: 1 };
  keepEventAttrs([c], { names: new Set(), only: new Map([['m', new Set(['hero', 'dur', 'won'])]]) });
  assert.deepEqual(c.evv, { [attrKey('m', 'hero', 'ember')]: 2 });
  assert.deepEqual(c.evs, { [sumKey('m', 'dur', '')]: [100, 5] });
  assert.deepEqual(c.evx, { [sumKey('m', 'dur', '', 'hero', 'ember')]: [40, 2] }, 'a sum per value: both attributes');
  assert.deepEqual(c.evb, { [sumKey('m', 'won', '')]: [3, 5], [sumKey('m', 'won', '', 'hero', 'ember')]: [1, 2] }, 'a value holding SEP is read from the ends');
  assert.deepEqual(c.evq, { [distKey('m', 'dur')]: { n: 5 } });
  assert.deepEqual(c.evqc, { m: 1 });
  assert.deepEqual(c.ev, { m: 5 });
});

test('keepEventAttrs keeps the maps `maps` whole, drops the cross maps whole and the rest but OTHER, measuring what it dropped (the events list)', () => {
  const c = newCell();
  c.ev = { m: 5 };
  c.evv = { [attrKey('m', 'hero', 'ember')]: 2 };
  c.evl = { [attrKey('m', 'perks', 'dash')]: 4 };
  c.evs = { [sumKey('m', 'dur', '')]: [100, 5] };
  c.evq = { [distKey('m', 'dur')]: { n: 5 } };
  c.evqc = { m: 1 };
  c.evx = { [sumKey('m', 'dur', '', 'hero', 'ember')]: [40, 2], [OTHER]: [1, 1] };
  c.evb = { [sumKey('m', 'won', '')]: [3, 5], [sumKey('m', 'won', '', 'hero', 'ember')]: [1, 2] };
  c.evlb = { [sumKey('m', 'won', '', 'perks', 'dash')]: [1, 2] };
  c.evlx = { [sumKey('m', 'dur', '', 'perks', 'dash')]: [20, 2] };
  const whole = ['evv', 'evl', 'evs', 'evq', 'evqc'];
  const before = Object.fromEntries(whole.map((k) => [k, c[k]]));
  const keep = { names: new Set(), maps: new Set(whole) };
  assert.equal(keepsCross(keep), false);
  const bytes = keepEventAttrs([c], keep, { measure: true });
  for (const k of whole) assert.equal(c[k], before[k], `${k}: the same map, untouched`);
  // A keep-set that keeps no cross map's entry (keepsCross) drops them whole, OTHER too, as the lake never fetches them.
  assert.deepEqual([c.evx, c.evb, c.evlb, c.evlx], [undefined, undefined, undefined, undefined]);
  const dropped = [[sumKey('m', 'dur', '', 'hero', 'ember'), [40, 2]], [OTHER, [1, 1]], [sumKey('m', 'won', ''), [3, 5]], [sumKey('m', 'won', '', 'hero', 'ember'), [1, 2]], [sumKey('m', 'won', '', 'perks', 'dash'), [1, 2]], [sumKey('m', 'dur', '', 'perks', 'dash'), [20, 2]]];
  assert.equal(bytes, dropped.reduce((n, [k, v]) => n + k.length + JSON.stringify(v).length + 4, 0));
  assert.deepEqual(c.ev, { m: 5 });
  // A map that isn't one keeps OTHER, which says it was full.
  const d = newCell();
  d.evv = { [attrKey('m', 'hero', 'ember')]: 2, [OTHER]: 1 };
  const evv = d.evv;
  keepEventAttrs([d], { names: new Set() });
  assert.deepEqual(d.evv, { [OTHER]: 1 });
  assert.notEqual(d.evv, evv, 'a new map: the old one is free');
});
