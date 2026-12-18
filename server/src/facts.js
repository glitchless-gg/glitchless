// Per-minute event facts: what the performance, findings and error queries need from hitches,
// frame-window gauges, breadcrumb-named events and errors, folded per (env, version, level) and minute
// like rollup cells (rollups.js). Folding raw events and merging stored minutes give the same facts, so
// a store that keeps them answers exactly as the raw events would.
//
// Medians need every value, so gauges are kept as value → count maps. Where the raw queries list things
// in the order they first appeared (gauge keys, event names, error versions), the facts keep when each
// first appeared ([ts, position]) and the queries sort by that.

import { minuteOf, foldOne } from './rollups.js';
import { Distinct } from './sketches.js';
import { bump, slot } from './names.js';

// Level transitions always cost a frame or two (shader compile, uploads) — that's attributed via
// hitch causes, so leave them out of "what triggered this" analysis.
export const LOADING_EVENTS = new Set(['level_start', 'level_complete']);

export function newFacts(env = null, version = null, level = null) {
  return {
    env,
    version,
    level,
    hc: {}, // hitch causes → count
    hg: {}, // hitch gauges: key → { value: count }
    hk: {}, // hitch gauge keys: key → [ts, position] first seen
    wc: {}, // calm frame-window gauges (no hitch in the window): key → { value: count }
    wh: {}, // frame-window gauges of windows with hitches
    wk: {}, // frame-window gauge keys first seen
    cr: {}, // breadcrumb-named events → count
    hr: {}, // names in hitches' recent-event lists → number of hitches naming them
    hn: {}, // those names, first seen
    er: {}, // errors by fingerprint (see addError)
    // kh, kc (only cells with counters have them): counter totals per window, with and without hitches (pairWindow)
  };
}

// Fold events into minutes: Map<minute ts, Map<cell key, facts>>. `tagOf(e)`: as rollup()'s, each facts cell carries
// its tag as `t`.
export function foldFacts(events, minutes = new Map(), tagOf = null) {
  const windows = new Map(); // a session's window start → its frame window's facts cell and hitches, or its counters
  for (const e of events) {
    if (e.type === 'map') continue;
    const m = minuteOf(e.ts);
    let cells = minutes.get(m);
    if (!cells) minutes.set(m, (cells = new Map()));
    const level = e.level ?? null;
    const t = tagOf ? tagOf(e) : undefined;
    const key = tagOf ? JSON.stringify([t, factsKey(e.env, e.version, level)]) : factsKey(e.env, e.version, level);
    let f = cells.get(key);
    if (!f) {
      cells.set(key, (f = newFacts(e.env ?? null, e.version ?? null, level)));
      if (tagOf) f.t = t;
    }
    if (!foldOne(addFact, f, e)) continue;
    if (e.type === 'frame_window' || e.type === 'counts') foldOne((w) => pairWindow(w, f, e), windows, e);
  }
  return minutes;
}

// A window's counter totals next to whether its frames hitched (finding 13: "hitches come in windows with 300 or more
// kills"), as gauges are read: kh per name in windows with hitches, kc in calm ones, value → windows. A frame window and
// its counts go in one batch with the same ts (the window's start), so they pair up within a fold.
function pairWindow(windows, f, e) {
  const key = `${e.session_id}\n${e.ts}`;
  const other = windows.get(key);
  if (!other) return void windows.set(key, e.type === 'frame_window' ? { f, hitched: (e.hitches || 0) > 0 } : { counts: e });
  windows.delete(key);
  const [fw, counts] = e.type === 'frame_window' ? [{ f, hitched: (e.hitches || 0) > 0 }, other.counts] : [other, e];
  if (!fw.f || !counts) return;
  const totals = new Map();
  for (const c of counts.counts || []) if (c.n >= 1) totals.set(c.name, (totals.get(c.name) || 0) + c.n);
  const into = fw.hitched ? (fw.f.kh ??= {}) : (fw.f.kc ??= {});
  for (const [name, n] of totals) {
    bump(slot(into, name, () => ({})), n);
  }
}

// A window's or hitch's context keys, never "__proto__" (intake drops keys that start with "__"; this is for anything
// stored before, which would otherwise set Object.prototype in the process that folds it).
const ctxKeys = (ctx) => Object.keys(ctx || {}).filter((k) => k !== '__proto__');

export function addFact(f, e) {
  const name = crumbName(e);
  if (name) addNamed(f.cr, name, 1);
  if (e.type === 'frame_window') {
    const gauges = (e.hitches || 0) > 0 ? f.wh : f.wc;
    ctxKeys(e.ctx).forEach((k, i) => {
      firstSeen(f.wk, k, e.ts, i);
      countValue(gauges, k, e.ctx[k]);
    });
  } else if (e.type === 'hitch') {
    // Names are cut as intake cuts them (from 18 December 2026), so events stored before fold the same way: a long
    // name matches its breadcrumb, and 200 of them can't outgrow a summary row.
    const causes = (e.causes || []).filter((c) => typeof c === 'string' && c).map(crumbCut);
    for (const c of causes.length ? causes : ['unattributed']) addNamed(f.hc, c, 1);
    ctxKeys(e.ctx).forEach((k, i) => {
      firstSeen(f.hk, k, e.ts, i);
      countValue(f.hg, k, e.ctx[k]);
    });
    let i = 0;
    for (const n of new Set((e.recent || []).filter((r) => typeof r === 'string' && r).map(crumbCut))) {
      if (LOADING_EVENTS.has(n) || !addNamed(f.hr, n, 1)) continue;
      firstSeen(f.hn, n, e.ts, i++);
    }
  } else if (e.type === 'error') {
    addError(f.er, e);
  }
}

// One fingerprint: count, the first occurrence (which names the issue), when it was last seen, and the
// sessions, players, versions and levels it touched.
function addError(er, e) {
  const key = fingerprintKey(e.fingerprint);
  let x = er[key];
  if (!x) {
    x = er[key] = {
      fp: e.fingerprint,
      n: 0,
      first: { ts: e.ts, kind: e.kind, message: e.message, fn: e.fn, source: e.source, line: e.line, stack: e.stack, version: e.version, session_id: e.session_id },
      last: e.ts,
      sessions: {},
      players: {},
      versions: {},
      levels: {},
    };
  }
  x.n++;
  if (e.ts < x.first.ts) x.first = { ts: e.ts, kind: e.kind, message: e.message, fn: e.fn, source: e.source, line: e.line, stack: e.stack, version: e.version, session_id: e.session_id };
  if (e.ts > x.last) x.last = e.ts;
  x.sessions[e.session_id] = 1;
  x.players[e.player_id] = 1;
  if (!Object.hasOwn(x.versions, e.version) || e.ts < x.versions[e.version]) x.versions[e.version] = e.ts;
  if (e.level) x.levels[e.level] = 1;
}

export function mergeFacts(into, f) {
  for (const [k, n] of Object.entries(f.hc)) addNamed(into.hc, k, n);
  addValueMaps(into.hg, f.hg);
  addFirstSeen(into.hk, f.hk);
  addValueMaps(into.wc, f.wc);
  addValueMaps(into.wh, f.wh);
  addFirstSeen(into.wk, f.wk);
  for (const [k, n] of Object.entries(f.cr)) addNamed(into.cr, k, n);
  for (const [k, n] of Object.entries(f.hr)) if (addNamed(into.hr, k, n) && Object.hasOwn(f.hn, k)) firstSeen(into.hn, k, ...f.hn[k]);
  mergeErrors(into.er, f.er);
  if (f.kh) addValueMaps((into.kh ??= {}), f.kh);
  if (f.kc) addValueMaps((into.kc ??= {}), f.kc);
  return into;
}

export function mergeErrors(into, er) {
  for (const [key, x] of Object.entries(er)) {
    const y = into[key];
    if (!y) {
      into[key] = { ...structuredClone({ ...x, sessions: {}, players: {} }), sessions: mergeIds({}, x.sessions), players: mergeIds({}, x.players) };
      continue;
    }
    y.n += x.n;
    // A copy all the way down: what merges in stays its own (a client's message or stack can be an object).
    if (x.first.ts < y.first.ts) y.first = structuredClone(x.first);
    if (x.last > y.last) y.last = x.last;
    y.sessions = mergeIds(y.sessions, x.sessions);
    y.players = mergeIds(y.players, x.players);
    Object.assign(y.levels, x.levels);
    for (const [v, ts] of Object.entries(x.versions)) if (!Object.hasOwn(y.versions, v) || ts < y.versions[v]) y.versions[v] = ts;
  }
  return into;
}

// An error's sessions or players: ids as an object's keys, or, in daily rollups (daily.js), a Distinct
// sketch. Merging into `a` returns the result (a sketch once either side is one).
export function mergeIds(a, b) {
  if (!(a instanceof Distinct) && !(b instanceof Distinct)) return Object.assign(a, b);
  const d = a instanceof Distinct ? a : Object.keys(a).reduce((s, id) => s.add(id), new Distinct(Infinity, b.p));
  if (b instanceof Distinct) d.merge(b);
  else for (const id of Object.keys(b)) d.add(id);
  return d;
}

export function idCount(ids) {
  return ids instanceof Distinct ? ids.count() : Object.keys(ids).length;
}

// Merge one stored facts cell into minutes (taking ownership of `f` when the minute has no such cell yet).
export function addFactsCell(minutes, m, f) {
  let cells = minutes.get(m);
  if (!cells) minutes.set(m, (cells = new Map()));
  const key = factsKey(f.env, f.version, f.level);
  const have = cells.get(key);
  if (have) mergeFacts(have, f);
  else cells.set(key, f);
}

// ── reading merged facts ──

// Keys of first-seen maps, in the order they first appeared.
export function inFirstSeenOrder(seen) {
  return Object.entries(seen)
    .sort((a, b) => a[1][0] - b[1][0] || a[1][1] - b[1][1])
    .map(([k]) => k);
}

// The q-quantile of a value → count map, exactly as sorting every value and taking index
// min(n - 1, floor(q * n)) would give it; null when there are none.
export function valueQuantile(counts, q) {
  if (!counts) return null;
  const values = Object.keys(counts)
    .map(Number)
    .sort((a, b) => a - b);
  let n = 0;
  for (const k of Object.keys(counts)) n += counts[k];
  if (!n) return null;
  const idx = Math.min(n - 1, Math.floor(q * n));
  let acc = 0;
  for (const v of values) {
    acc += counts[v];
    if (acc > idx) return v;
  }
  return null;
}

export function valueCount(counts) {
  let n = 0;
  for (const k in counts || {}) n += counts[k];
  return n;
}

// Own keys only: a context key named "constructor" would otherwise count onto the global Object.
export function addValueMaps(into, maps) {
  for (const [k, counts] of Object.entries(maps)) {
    if (k !== '__proto__') addCounts(Object.hasOwn(into, k) ? into[k] : (into[k] = {}), counts);
  }
  return into;
}

// A breadcrumb or hitch name as intake keeps it: 64 characters, well-formed.
export function crumbCut(name) {
  return name.slice(0, 64).toWellFormed();
}

// Name an event the way the SDK's breadcrumb buffer does (see core.js remember()).
// Cut to 64 characters, as intake cuts the names in a hitch's recent list, so the two always match.
export function crumbName(e) {
  if (e.type === 'custom') return typeof e.name === 'string' ? crumbCut(e.name) : null;
  if (e.type === 'death') return crumbCut(`death:${e.cause}`);
  if (e.type === 'error') return crumbCut(`error:${String(e.message).slice(0, 40)}`);
  if (e.type === 'level_start' || e.type === 'level_complete' || e.type === 'level_fail' || e.type === 'level_abandon') return e.type;
  return null;
}

export function factsKey(env, version, level) {
  return JSON.stringify([env ?? null, version ?? null, level]);
}

// Fingerprints are usually strings, but a missing one must not collide with the string "undefined".
function fingerprintKey(fp) {
  return fp === undefined ? '\u0000' : JSON.stringify(fp);
}

// A hitch's causes and the names before it, counted under their own names (never one an object inherits, never
// __proto__), at most HITCH_NAMES of each in a cell: a game names fewer, and one sending thousands of distinct names
// made a summary row DynamoDB refused, on every run. → whether k was counted.
export const HITCH_NAMES = 200;
const named = new WeakMap(); // a map → how many names it holds, so a full one isn't counted again on every add
export function addNamed(map, k, n) {
  if (typeof k !== 'string' || k === '__proto__') return false;
  if (!Object.hasOwn(map, k)) {
    const size = named.get(map) ?? Object.keys(map).length;
    if (size >= HITCH_NAMES) return false;
    named.set(map, size + 1);
    map[k] = 0;
  }
  map[k] += n;
  return true;
}

// Own keys only, as addNamed: a context key named "constructor" would otherwise count onto the global Object.
function countValue(maps, k, v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || k === '__proto__') return;
  const counts = Object.hasOwn(maps, k) ? maps[k] : (maps[k] = {});
  counts[v] = (Object.hasOwn(counts, v) ? counts[v] : 0) + 1;
}

function firstSeen(seen, k, ts, i) {
  if (k === '__proto__') return;
  const have = Object.hasOwn(seen, k) ? seen[k] : undefined;
  if (!have || ts < have[0] || (ts === have[0] && i < have[1])) seen[k] = [ts, i];
}

function addFirstSeen(into, seen) {
  for (const [k, [ts, i]] of Object.entries(seen)) firstSeen(into, k, ts, i);
}

function addCounts(into, counts) {
  for (const [k, n] of Object.entries(counts)) if (k !== '__proto__') into[k] = (Object.hasOwn(into, k) ? into[k] : 0) + n;
  return into;
}
