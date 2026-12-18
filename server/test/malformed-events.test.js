// An event of the wrong shape never stops a fold (18 December 2026, Codex's audit): a hitch whose `recent` was an
// object threw in facts.js, and the lake's compactor folds every game's hour in one run, so one such event left every
// game's dashboards behind. Intake now keeps a hitch's lists only as lists of words, and the folds leave out an event
// they can't fold, keeping the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../src/ingest.js';
import { rollup } from '../src/rollups.js';
import { foldFacts, mergeFacts } from '../src/facts.js';
import { foldSessions } from '../src/session-state.js';

const t0 = Date.UTC(2026, 11, 18, 12, 0, 0);
const envelope = { project: 'p', service: 'svc', session_id: 's1', player_id: 's1', env: 'prod', version: '1.0', sdk: 'test' };
const batch = (events) => ({ envelope, events, batch: null });

test("intake keeps a hitch's causes and recent events only as lists of words", () => {
  const out = normalize(
    batch([
      { type: 'hitch', ts: t0, duration_ms: 120, recent: 5, causes: { length: 1 } },
      { type: 'hitch', ts: t0 + 1, duration_ms: 120, recent: { a: 1 }, causes: 'gc' },
      { type: 'hitch', ts: t0 + 2, duration_ms: 120, recent: ['jump', 7, null, '', 'coin'], causes: ['gc', { x: 1 }] },
    ]),
    t0,
  );
  assert.equal(out.length, 3, 'the hitches themselves are kept');
  assert.equal('recent' in out[0] || 'causes' in out[0], false);
  assert.equal('recent' in out[1] || 'causes' in out[1], false);
  assert.deepEqual(out[2].recent, ['jump', 'coin']);
  assert.deepEqual(out[2].causes, ['gc']);
});

test('a fold leaves out an event it cannot fold and keeps every other', () => {
  // Stored before intake checked them: these never passed normalize.
  const events = [
    { ...envelope, type: 'session_start', ts: t0, level: null },
    { ...envelope, type: 'hitch', ts: t0 + 1000, level: null, duration_ms: 150, recent: 5 },
    { ...envelope, type: 'hitch', ts: t0 + 2000, level: null, duration_ms: 150, causes: { length: 1 } },
    { ...envelope, type: 'hitch', ts: t0 + 3000, level: null, duration_ms: 150, recent: ['jump'], causes: ['gc'] },
    { ...envelope, type: 'error', ts: t0 + 4000, level: null, message: 'boom', stack: 'at x', source: 'js' },
  ];
  const warned = [];
  const warn = console.warn;
  console.warn = (line) => warned.push(line);
  try {
    const cells = rollup(events, new Map());
    const facts = foldFacts(events, new Map());
    const sessions = foldSessions(events);
    const f = [...facts.values()].flatMap((m) => [...m.values()]);
    assert.equal(f.reduce((n, x) => n + (x.hr?.jump ?? 0), 0), 1, "the good hitch's recent event is counted");
    assert.equal(f.reduce((n, x) => n + (x.hc?.gc ?? 0), 0), 1, "the good hitch's cause is counted");
    assert.ok(cells.size > 0);
    assert.ok(sessions.get('s1'), 'the session is folded');
  } finally {
    console.warn = warn;
  }
  const skipped = warned.map((l) => JSON.parse(l)).filter((l) => l.type === 'fold_skipped');
  assert.ok(skipped.length >= 2, 'each event left out is logged');
  for (const l of skipped) assert.equal(l.event, 'hitch');
  assert.doesNotMatch(warned.join('\n'), /svc|jump|boom/, 'the log says the type and the error, never the data');
});

// A game's own names that are also built-in object properties (18 December 2026, review of the fold guard): a lap
// grouped by `constructor: 'Ferrari'` threw in session-state.js, so every compactor run that folded one failed, and a
// custom event named "__proto__" set Object.prototype.n in the process that folded it.
test('event and attribute names like "constructor" or "__proto__" fold as plain names and change no prototype', () => {
  const names = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'];
  const raw = [{ type: 'session_start', ts: t0 }];
  for (const [i, n] of names.entries()) {
    raw.push({ type: 'custom', ts: t0 + 10 + i, name: n, attrs: { [n]: n, team: n } });
    raw.push({ type: 'counts', ts: t0 + 100 + i, duration_s: 5, counts: [{ name: n, n: 2, attrs: { [n]: 'x' }, sums: { [n]: 3 } }] });
  }
  const events = normalize(batch(raw), t0 + 1000);
  const warned = [];
  const warn = console.warn;
  console.warn = (line) => warned.push(String(line));
  try {
    rollup(events, new Map());
    foldFacts(events, new Map());
    const s = foldSessions(events).get('s1');
    assert.ok(s, 'the session is folded');
    for (const n of names.filter((x) => x !== '__proto__')) assert.ok(Object.hasOwn(s.ev, n), `${n} is counted as a name`);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warned.filter((l) => l.includes('fold_skipped')), [], 'nothing is skipped');
  assert.equal({}.n, undefined, 'Object.prototype is untouched');
  assert.equal({}.k, undefined);
});

test('fold_skipped says the kind of error and where it was thrown, never its message (which quotes the game)', () => {
  const warned = [];
  const warn = console.warn;
  console.warn = (line) => warned.push(String(line));
  try {
    foldFacts([{ ...envelope, type: 'hitch', ts: t0, level: null, duration_ms: 150, recent: 'player-written-text' }], new Map());
    foldFacts([{ ...envelope, type: 'hitch', ts: t0, level: null, duration_ms: 150, recent: 7 }], new Map());
  } finally {
    console.warn = warn;
  }
  const lines = warned.map((l) => JSON.parse(l)).filter((l) => l.type === 'fold_skipped');
  assert.ok(lines.length >= 1);
  for (const l of lines) {
    assert.equal(l.error, 'TypeError');
    assert.match(l.at, /^facts\.js:\d+$/);
  }
  assert.doesNotMatch(warned.join('\n'), /player-written-text|not iterable|number 7/);
});

// Shapes intake took that stopped the compactor outside foldOne, or broke a session (18 December 2026, Codex's review).
test('intake keeps the fields folds read as words or numbers, and every string well-formed', () => {
  const long = 'a'.repeat(3999) + '\u{1F600}'; // cut at 4,000 characters, the emoji would lose its second half
  const out = normalize(
    batch([
      { type: 'session_start', ts: t0, session_type: { toString: 'tester' } },
      { type: 'session_start', ts: t0 + 1, session_type: 'tester' },
      { type: 'session_start', ts: t0 + 2, session_type: 'x'.repeat(33) },
      { type: 'custom', ts: t0 + 3, name: long, attrs: { note: 'x\uD800y' } },
      { type: 'death', ts: t0 + 4, level: { toString: null }, cause: { toString: null } },
      { type: 'frame_window', ts: t0 + 5, duration_s: 5, frames: '100' },
      { type: 'frame_window', ts: t0 + 6, duration_s: 5, frames: 30, ctx: { g: { toString: null }, enemies: 4 } },
      { type: 'pos', ts: t0 + 7, pts: 5 },
      { type: 'pos', ts: t0 + 8, pts: [null, [t0, 1, 2, 3]] },
      { type: 'hitch', ts: t0 + 9, duration_ms: 120, recent: Array.from({ length: 80 }, (_, i) => `${i}${'n'.repeat(500)}`) },
    ]),
    t0,
  );
  const [weird, tester, long_, custom, death, frames, pos, hitch] = out;
  assert.equal(out.length, 8, 'the window with text frames and the pos without a list are dropped');
  assert.equal('session_type' in weird, false);
  assert.equal(tester.session_type, 'tester');
  assert.equal('session_type' in long_, false);
  assert.ok(custom.name.isWellFormed() && custom.attrs.note.isWellFormed());
  assert.equal(death.level, null);
  assert.equal('cause' in death, false);
  assert.deepEqual(frames.ctx.g, {});
  assert.deepEqual(pos.pts, [[t0, 1, 2, 3]]);
  assert.equal(hitch.recent.length, 64);
  assert.ok(hitch.recent.every((n) => n.length <= 64));
  // And they fold, with nothing skipped.
  const warned = [];
  const warn = console.warn;
  console.warn = (line) => warned.push(String(line));
  try {
    rollup(out, new Map());
    foldFacts(out, new Map());
    foldSessions(out);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warned.filter((l) => l.includes('fold_skipped')), []);
});

test('a facts cell keeps at most 200 hitch names and causes, merges included', () => {
  const hitches = Array.from({ length: 300 }, (_, i) => ({ ...envelope, type: 'hitch', ts: t0 + i, level: null, duration_ms: 120, recent: [`name${i}`], causes: [`cause${i}`] }));
  const cells = [...foldFacts(hitches, new Map()).values()].flatMap((m) => [...m.values()]);
  for (const f of cells) {
    assert.ok(Object.keys(f.hr).length <= 200);
    assert.ok(Object.keys(f.hc).length <= 200);
    assert.ok(Object.keys(f.hn).every((k) => Object.hasOwn(f.hr, k)), 'a first-seen name is a counted one');
  }
  // Two cells of 150 different names each, merged.
  const [a, b] = [0, 1].map((m) => [...foldFacts(hitches.slice(m * 150, m * 150 + 150), new Map()).values()].flatMap((x) => [...x.values()])[0]);
  const merged = mergeFacts(a, b);
  assert.equal(Object.keys(merged.hr).length, 200);
  assert.equal(Object.keys(merged.hc).length, 200);
  assert.ok(Object.keys(merged.hn).every((k) => Object.hasOwn(merged.hr, k)));
});

// From the reviews' confirmation pass (18 December 2026).
test("a developer's own session type is kept, a long name matches before and in a hitch, and group or context keys named like built-ins count", () => {
  const long = 'boss_phase_'.repeat(10); // 110 characters: cut to 64 in a hitch's recent list and in the breadcrumbs alike
  const out = normalize(
    batch([
      { type: 'session_start', ts: t0, session_type: 'qa' },
      { type: 'custom', ts: t0 + 10, name: long },
      { type: 'hitch', ts: t0 + 20, duration_ms: 120, recent: [long], ctx: { constructor: 7 } },
      { type: 'frame_window', ts: t0 + 30, duration_s: 5, frames: 100, match: 'constructor', net: { rtt_p50: 1 }, ctx: { constructor: 7 } },
    ]),
    t0 + 1000,
  );
  assert.equal(out[0].session_type, 'qa');
  const warned = [];
  const warn = console.warn;
  console.warn = (line) => warned.push(String(line));
  let f;
  try {
    rollup(out, new Map());
    f = [...foldFacts(out, new Map()).values()].flatMap((m) => [...m.values()])[0];
    foldSessions(out);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warned.filter((l) => l.includes('fold_skipped')), []);
  const name = long.slice(0, 64);
  assert.equal(f.cr[name], 1, 'the breadcrumb is counted under the name the hitch carries');
  assert.equal(f.hr[name], 1);
  assert.ok(Object.hasOwn(f.hn, name));
  assert.deepEqual(f.hg.constructor, { 7: 1 }, 'a context key named constructor is counted as one');
  assert.equal(Object[7], undefined, 'and nothing is written onto Object');
});

// From Astra's last confirmation pass (18 December 2026).
test('every cut is whole, breadcrumbs match stored and cut hitch names, and merges count own keys only', () => {
  const lone = (s) => !s.isWellFormed();
  const errorMsg = 'x'.repeat(39) + '\u{1F600}'; // the SDK's 40-character cut splits the emoji
  const out = normalize(
    batch([
      { type: 'session_start', ts: t0, device: { steam_branch: 'b'.repeat(63) + '\u{1F600}' }, props: { mode: 'm'.repeat(63) + '\u{1F600}' } },
      { type: 'error', ts: t0 + 10, message: errorMsg, stack: 'at x', source: 'js' },
      { type: 'hitch', ts: t0 + 20, duration_ms: 120, recent: [`error:${errorMsg.slice(0, 40)}`] },
    ]),
    t0 + 1000,
  );
  assert.equal(lone(out[0].device.steam_branch), false);
  assert.equal(lone(out[0].props.mode), false);
  const f = [...foldFacts(out, new Map()).values()].flatMap((m) => [...m.values()])[0];
  const name = `error:${errorMsg.slice(0, 40)}`.toWellFormed();
  assert.equal(f.cr[name], 1, 'the error breadcrumb is counted under the name its hitch carries');
  assert.equal(f.hr[name], 1);

  // Stored before intake cut hitch names: a long recent name folds cut, as its breadcrumb does.
  const long = 'boss_phase_'.repeat(10);
  const stored = [
    { ...envelope, type: 'session_start', ts: t0, level: null },
    { ...envelope, type: 'custom', ts: t0 + 10, level: null, name: long },
    { ...envelope, type: 'hitch', ts: t0 + 20, level: null, duration_ms: 120, recent: [long], causes: ['c'.repeat(500)], ctx: { constructor: 7 } },
  ];
  const g = [...foldFacts(stored, new Map()).values()].flatMap((m) => [...m.values()])[0];
  assert.equal(g.cr[long.slice(0, 64)], 1);
  assert.equal(g.hr[long.slice(0, 64)], 1);
  assert.deepEqual(Object.keys(g.hc), ['c'.repeat(64)]);
  const merged = mergeFacts(mergeFacts(structuredClone(g), g), g);
  assert.deepEqual(merged.hg.constructor, { 7: 3 });
  assert.equal(Object[7], undefined, 'nothing is counted onto Object');
});
