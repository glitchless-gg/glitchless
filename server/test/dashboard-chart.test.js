// What the dashboard's time charts work out before they draw (apps/dashboard/src/chart.js, which has no imports, so it
// runs here as it does in the browser): the time axis, and the points a line can't show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timeRange, lonePoint } from '../../apps/dashboard/src/chart.js';

const HOUR = 3600;
const at = Date.UTC(2026, 11, 14, 19, 7) / 1000;

test('a chart of one reading has the day around it, as a line and as a bar', () => {
  // (uPlot's own range for a single time runs on for 1,000 days.)
  assert.deepEqual(timeRange([at]), [at - 12 * HOUR, at + 12 * HOUR]);
  assert.deepEqual(timeRange([at], true), [at - 12 * HOUR, at + 12 * HOUR]);
});

test('with more readings a line runs from the first to the last, and bars get half a step more on each side', () => {
  const hours = [at, at + HOUR, at + 2 * HOUR];
  assert.equal(timeRange(hours), null, "uPlot's own");
  assert.deepEqual(timeRange(hours, true), [at - HOUR / 2, at + 2.5 * HOUR]);
});

test("a line's only value is drawn as a point, whatever the others have", () => {
  assert.equal(lonePoint([312]), true);
  assert.equal(lonePoint([null, 0, undefined, null]), true, 'zero is a value');
  assert.equal(lonePoint([1, null, 2]), false, 'a line joins them');
  assert.equal(lonePoint([null, null]), false);
  assert.equal(lonePoint(undefined), false);
});
