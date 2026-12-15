// What a time chart (components.jsx, TimeSeries) works out before uPlot draws it. No imports, so a test can read it
// without the dashboard's build (server/test/dashboard-chart.test.js).

const HALF_DAY = 43_200;

// The time axis, in uPlot's seconds: [from, to], or null for uPlot's own, from the first time to the last. One time
// alone gets the day around it (uPlot would run on for 1,000 days from it). Bars are centred on their times, so the
// first and last would hang half outside a range that ends at them: half a step more on each side keeps every bar, and
// the last one's label, on the chart.
export function timeRange(secs, bars = false) {
  const [first, last] = [secs[0], secs.at(-1)];
  if (secs.length > 1 && !bars) return null;
  const half = secs.length > 1 ? (last - first) / (secs.length - 1) / 2 : HALF_DAY;
  return [first - half, last + half];
}

// Whether a series has one value only: there is no line to draw then, so it gets a point.
export const lonePoint = (values) => (values ?? []).filter((v) => v != null).length === 1;
