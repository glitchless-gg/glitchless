// Merging rollup cells (rollups.js): a capped map that is full keeps counting the keys it has and puts new ones under
// OTHER, however many cells come after; and mergeFrames, which analytics.js uses for totals and groups that only read
// frame time and counts, merges exactly what mergeCell does but the custom events' maps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rollup, cellList, newCell, mergeCell, mergeFrames, mergeEvents, mergeSketch, cellToJSON, cellFromJSON, attrKey, sumKey, FIXED, MAX_EVENT_VALUES, MAX_EVENT_SUMS, OTHER } from '../src/rollups.js';
import { Sketch } from '../../packages/sdk/src/sketch.js';
import { shopSessions, gameSessions } from './helpers/game-data.js';

const NOW = Date.now();
const START = NOW - 3 * 3_600_000;
const pickups = (values) => values.map((v) => ({ type: 'custom', ts: NOW, name: 'pickup', attrs: { item: `i${v}`, coins: 2 } }));
const cellOf = (events) => cellList(rollup(events))[0].c;
const items = (n) => Array.from({ length: n }, (_, i) => i);

test('a full map keeps counting the keys it has and puts new ones under OTHER, in every cell after it filled', () => {
  // The first cell fills the maps: values counted (evv) and coins summed by item (evx).
  const total = mergeCell(newCell(), cellOf(pickups(items(MAX_EVENT_VALUES))));
  // (coins: 2 is a value too, so one item is already under OTHER.)
  assert.equal(Object.keys(total.evv).filter((k) => k !== OTHER).length, MAX_EVENT_VALUES);
  assert.equal(Object.keys(total.evx).length, MAX_EVENT_SUMS);
  const valuesOther = total.evv[OTHER] ?? 0;
  // Then cell after cell with one item it has and one it hasn't.
  for (let k = 0; k < 3; k++) mergeCell(total, cellOf(pickups([k, 1000 + k])));
  for (let k = 0; k < 3; k++) assert.equal(total.evv[attrKey('pickup', 'item', `i${k}`)], 2);
  assert.equal(total.evv[attrKey('pickup', 'item', 'i1001')], undefined);
  assert.equal(total.evv[OTHER], valuesOther + 3);
  const coinsBy = (item) => total.evx[sumKey('pickup', 'coins', '', 'item', item)];
  assert.deepStrictEqual(coinsBy('i2'), [4 * FIXED.ev, 2]); // sums are kept in fixed point
  assert.equal(coinsBy('i1002'), undefined);
  assert.deepStrictEqual(total.evx[OTHER], [6 * FIXED.ev, 3]);
});

test('a full map read back from JSON, as the lake decodes it, counts as full too', () => {
  const full = mergeCell(newCell(), cellOf(pickups(items(MAX_EVENT_VALUES + 10))));
  const other = full.evv[OTHER];
  const total = mergeCell(newCell(), cellFromJSON(cellToJSON(full)));
  mergeCell(total, cellOf(pickups([5, 2000])));
  assert.equal(total.evv[attrKey('pickup', 'item', 'i5')], 2);
  assert.equal(total.evv[attrKey('pickup', 'item', 'i2000')], undefined);
  assert.equal(total.evv[OTHER], other + 1);
});

test('mergeFrames and mergeEvents together merge what mergeCell does; mergeFrames leaves custom events out', () => {
  const events = [...gameSessions({ start: START, sessions: 12 }).flat(), ...shopSessions({ start: START, sessions: 12 }).flat()];
  const cells = cellList(rollup(events)).map(({ c }) => c);
  assert.ok(cells.some((c) => c.fw) && cells.some((c) => Object.keys(c.ev).length), 'cells with frame windows and custom events');
  const whole = newCell();
  const halves = newCell();
  const frames = newCell();
  for (const c of cells) {
    mergeCell(whole, c);
    mergeEvents(halves, c);
    mergeFrames(halves, c);
    mergeFrames(frames, c);
  }
  assert.deepStrictEqual(cellToJSON(halves), cellToJSON(whole));
  const EVENT_MAPS = ['ev', 'evv', 'evk', 'evs', 'evx', 'evb', 'evl', 'evlb', 'evlx', 'evq', 'evqc'];
  const without = (cell) => Object.fromEntries(Object.entries(cellToJSON(cell)).filter(([k]) => !EVENT_MAPS.includes(k)));
  assert.deepStrictEqual(without(frames), without(whole));
  assert.ok(Object.keys(whole.ev).length && Object.keys(whole.evv).length);
  for (const k of EVENT_MAPS) assert.ok(!frames[k] || !Object.keys(frames[k]).length, `${k} is left out`);
});

test('a sketch merges its bins and totals as they are, exactly as its stored state merges', () => {
  // What mergeSketch() merged before: the sketch as a stored state, its bins an object keyed by text.
  const state = (x) => ({ a: x.a, b: Object.fromEntries(x.bins), n: x.n, z: x.zeros, s: x.sum, mn: x.n ? x.min : null, mx: x.n ? x.max : null });
  const fill = (values) => values.reduce((x, v) => (x.add(v), x), new Sketch());
  // Frame times: some counted as zero, some under a millisecond (bins below zero), long hitches.
  const frames = (seed) => Array.from({ length: 400 }, (_, i) => (i % 37 === 0 ? 0.0004 : i % 23 === 0 ? 0.4 : ((i * 7919 + seed * 104729) % 997) / 31 + (i % 50 === 0 ? 240 : 0)));
  for (const [a, b] of [[frames(1), frames(2)], [frames(3), []], [[], frames(4)], [[0.0002, 0.5, 0.9], [0.3, 12.5]]]) {
    const before = fill(a).merge(state(fill(b)));
    const now = mergeSketch(fill(a), fill(b));
    const look = (x) => ({ bins: [...x.bins].sort((p, q) => p[0] - q[0]), n: x.n, zeros: x.zeros, sum: x.sum, min: x.min, max: x.max });
    assert.deepEqual(look(now), look(before));
    for (const q of [0, 0.5, 0.95, 0.99, 1]) assert.equal(now.quantile(q), before.quantile(q));
  }
});
