// Daily rollups: how queries over more than 31 days are answered without loading every session of the
// range (SPEC §7). A store that keeps them has one summary per (project, service, UTC day), built once the
// day has closed, and merges the days of a range; the days still open come from its hourly summaries,
// folded the same way at query time. The file store has none: it answers every range from its events.
//
// A day's summary holds:
//   cells, facts   the day's minute cells and facts (rollups.js, facts.js) merged into one per (env,
//                  version, level): every frame-time, count and custom-event number is exact, at day
//                  resolution. Error fingerprints keep their sessions and players as Distinct sketches.
//   groups         per (env, version), the sessions that started that day, folded into what the
//                  session-level answers need: counts (sessions, crashes, rage quits…), sums (duration,
//                  errors, deaths…), quantile maps (session length, time to first frame, memory growth),
//                  device breakdowns, the level funnel, custom events per session, players, the players
//                  first seen that day (new players, for retention), the latest sessions and rage quits,
//                  deaths with coordinates
//   sample         sessions that sent custom events, with their occurrences, for ordered funnels: all of
//                  them, or a uniform sample of CAPS.sample once a day has more
//
// A session belongs to the day it started (session_start, else its first event), with all its events,
// so a session that runs past midnight counts once. Cells and facts stay in event time.
//
// What is exact and what is not, at day resolution:
//   exact          everything from cells and facts; session counts, rates, sums and averages; the level
//                  funnel's counts; custom events' sessions, values and averages; the latest sessions and
//                  rage quits
//   exact while small, then estimated (meta.approximate names them)
//                  distinct players (overall, per level, per event, per error) and error sessions:
//                  Distinct and Sample sketches (sketches.js); returning players: the same sample of players
//                  across days; retention: each day's sample of new players against the samples of players
//                  active on the days after it; medians of per-session values: quantile maps; ordered funnels: the day's
//                  sample, weighted by its sampling rate; GPUs past the top CAPS.gpus a day; difficulty
//                  hotspots past CAPS.deaths deaths a level a day; attribute values past their caps
//   not at day resolution (the store answers them over the last 31 days and says so in meta)
//                  heatmaps (position samples), session-type filters, recent hitches

import { newCell, mergeCell, cellToJSON, cellFromJSON, cellKey, addCell, meanOf, seconds, FIXED, OTHER } from './rollups.js';
import { newFacts, addFactsCell, mergeFacts, factsKey } from './facts.js';
import { MARK, sessionMs, rageInputsOf } from './session-state.js';
import { sessionAttempts, attemptValues } from './levels.js';
import { Distinct, Sample, QMap, hashId, repeatedIds } from './sketches.js';
import { addZoneDay, zoneDayToJSON, zoneDayFromJSON, mergeZoneDays, withZoneTime } from './zones.js';
import { sessionSummary, overview, performance, eventIndex, errorIssues, funnel, cellsOf, round, pct, noWin, rageDeathTs, retentionAnswer, hasPlayerId, platformOf, graphicsOf, graphicsRows, displayOf, displayRows, budgetShares, matchAttrs, stepLabel, rageInputRow, RETENTION_DAYS, SLOW_START_MS } from './analytics.js';

export const DAY = 86_400_000;

// What one day keeps at most; a cap reached makes the answers that read it approximate.
export const CAPS = {
  players: 512, // Sample of players per (env, version) and day
  quantiles: 512, // distinct values in a quantile map
  recent: 300, // latest sessions per (env, version) and day: the sessions list shows 300
  rageQuits: 50, // latest rage quits: the players page lists 50
  rageInputs: 50, // latest rage inputs, with their level, time and place: the players query lists 50
  gpus: 30, // GPUs per (env, version) and day; the performance page lists the top 10
  graphics: 40, // graphics settings per (env, version) and day: a game's own `graphics` property could have many
  deaths: 100, // deaths with coordinates per level, (env, version) and day
  sample: 256, // sessions with custom events per day, for ordered funnels
  values: 200, // values per custom event attribute (sessions that sent each)
  gauges: 512, // distinct values of a hitch-context gauge per cell and day
  levelPlayers: [128, 8], // Distinct (k, HyperLogLog p) of players per level
  levelAttrs: 3, // attributes of a level's starts its funnel is folded by (A7), the first seen each day
  levelValues: 20, // values of each of them per level and day
  eventPlayers: [128, 8], // …per custom event
  errorSessions: [256, 10], // …sessions per error fingerprint
  errorPlayers: [128, 8], // …players per error fingerprint
  zones: 64, // zones per (env, version) and day with their sessions' time (zones.js), the rest under (other)
  zonePlayers: [128, 8], // …players per zone
};
// At query time nothing is capped: merged exact inputs stay exact. The two lists are display limits.
export const UNCAPPED = Object.fromEntries(Object.entries(CAPS).map(([k, v]) => [k, Array.isArray(v) ? [Infinity, v[1]] : k === 'recent' || k === 'rageQuits' || k === 'rageInputs' ? v : Infinity]));

// The players page's session length buckets (analytics.js players()).
const LENGTH_EDGES = [0, 30, 60, 120, 300, 600, 1200, Infinity];

export function dayOf(ts) {
  return Math.floor(ts / DAY) * DAY;
}

// The day a session counts on.
export function sessionDay(s) {
  return dayOf(s.start ?? s.first_ts);
}

// ───────────────────────────── folding a day ─────────────────────────────

// One day's summary from what the hourly summaries hold: `cells` and `facts` (Map<minute, Map<key, …>>,
// any minutes: only the day's are kept) and finalized session states (any: only those that started that
// day are kept). `newPlayers`: the ids first seen that day, from the store's first-seen index.
export function foldDay(day, { cells = new Map(), facts = new Map(), sessions = [], newPlayers = null }, caps = CAPS) {
  const out = { day, cells: new Map(), facts: new Map(), groups: new Map(), sample: { theta: null, list: [] } };
  const inDay = (m) => m >= day && m < day + DAY;
  // The first cell (and facts) of each key is copied all the way down and takes the others' counts; the others merge
  // into it as they are, since mergeCell and mergeFacts only read what they merge. So the inputs stay as they were (a
  // store folds one day's summaries more than once: every session type together, then each on its own), and only a
  // day's first cell of each key is copied: copying every minute's was a quarter of building a busy game's day.
  for (const m of [...cells.keys()].filter(inDay).sort((a, b) => a - b)) {
    for (const c of cells.get(m).values()) {
      const key = cellKey(c.env, c.version, c.level, c.zone);
      const have = out.cells.get(key);
      if (have) mergeCell(have, c);
      else out.cells.set(key, cellFromJSON(structuredClone(cellToJSON(c))));
    }
  }
  const dayFacts = new Map();
  for (const m of [...facts.keys()].filter(inDay).sort((a, b) => a - b)) {
    for (const f of facts.get(m).values()) {
      const key = factsKey(f.env, f.version, f.level);
      const have = dayFacts.get(key);
      if (have) mergeFacts(have, f);
      else dayFacts.set(key, structuredClone(f));
    }
  }
  out.facts = compactFacts(dayFacts, caps);
  const sample = [];
  for (const s of sessions) {
    if (sessionDay(s) !== day) continue;
    const key = groupKey(s.env, s.version);
    let g = out.groups.get(key);
    if (!g) out.groups.set(key, (g = newGroup(s.env, s.version, caps)));
    addSession(g, s, day, caps, newPlayers);
    // c: how many of each event the session sent, so its kept occurrences can stand for all of them (occurrences.js).
    if (Object.keys(s.ev || {}).length) sample.push({ h: hashId(s.session_id), env: s.env ?? null, version: s.version ?? null, o: Object.fromEntries(Object.entries(s.ev).map(([n, v]) => [n, v.o])), c: Object.fromEntries(Object.entries(s.ev).map(([n, v]) => [n, v.n])) });
  }
  for (const g of out.groups.values()) seal(g, caps);
  sample.sort((a, b) => a.h - b.h);
  out.sample = sample.length > caps.sample ? { theta: sample[caps.sample].h, list: sample.slice(0, caps.sample) } : { theta: null, list: sample };
  return out;
}

function groupKey(env, version) {
  return JSON.stringify([env ?? null, version ?? null]);
}

function newGroup(env, version, caps) {
  const q = () => new QMap(caps.quantiles);
  return {
    env: env ?? null,
    version: version ?? null,
    n: 0, // sessions
    fw: 0, // sessions that sent frame windows
    crashed: 0,
    errored: 0, // sessions with at least one error
    rage: 0,
    syn: 0,
    sim: 0,
    tst: 0, // testers' sessions (TestFlight)
    ms: 0, // summed session duration, ms
    len: new Array(LENGTH_EDGES.length - 1).fill(0),
    dur: q(), // session duration, s
    start: null, // the earliest session start
    last: null, // the latest event
    pl: new Sample(caps.players),
    px: new Map(), // day → Sample: players active on days other than the one their session started
    id: 0, // sessions with a player ID (install or full mode)
    nw: new Sample(caps.players), // players first seen this day (the store's first-seen index): new players
    ri: 0, // rage inputs
    er: 0, // errors
    de: 0, // deaths
    at: 0, // level starts
    co: 0, // level completes
    fa: 0, // level fails
    hi: 0, // hitches
    ttff: q(),
    ttp: q(),
    mem: { n: 0, g: q(), f: q(), l: q() }, // geometry growth per level load, first, last
    tex: { n: 0, g: q(), f: q(), l: q() }, // texture growth per level load, first, last
    ga: new Map(), // context gauge → { n: sessions that followed it, c: sessions it only climbed in, f, l: their first and last }
    nodes: { n: 0, og: q(), of: q(), ol: q(), ng: q(), nf: q(), nl: q() }, // orphan and live node growth, first, last
    dev: { t: new Map(), b: new Map(), g: new Map(), p: new Map(), q: new Map(), sb: new Map(), sv: new Map(), hz: new Map() }, // GPU tier, browser, GPU, platform, graphics setting, Steam branch and build, screen → { n, cell }
    fwl: new Map(), // level (or '(menu)') → sessions that sent frame windows there
    lv: new Map(), // level → funnel row
    dc: {}, // death causes
    rq: [], // [last_ts, rage quit]
    rin: [], // [ts, rage input] (analytics.js rageInputRow)
    recent: [], // [start, session summary]
    sdk: {}, // SDK → sessions
    dx: new Map(), // level (null: none) → deaths with coordinates, with their zones
    ev: new Map(), // custom event → { s: sessions, pl: Distinct, a: Map<key, { v: value → sessions, s, c }> }
    cut: new Set(), // what a cap cut short
    caps,
  };
}

function addSession(g, s, day, caps, newPlayers = null) {
  g.n++;
  if (hasPlayerId(s)) {
    g.id++;
    if (newPlayers?.has(s.player_id)) g.nw.add(s.player_id);
  }
  if (s.cell.fw) g.fw++;
  if (s.crashed) g.crashed++;
  if (s.errors > 0) g.errored++;
  if (s.rage_quit) g.rage++;
  if (s.session_type === 'synthetic') g.syn++;
  else if (s.session_type === 'simulated') g.sim++;
  else if (s.session_type === 'tester') g.tst++;
  const start = s.start ?? s.first_ts;
  g.ms += sessionMs(s);
  const li = LENGTH_EDGES.findIndex((edge, k) => s.duration_s >= edge && s.duration_s < LENGTH_EDGES[k + 1]);
  if (li >= 0) g.len[li]++;
  g.dur.add(s.duration_s);
  if (g.start == null || start < g.start) g.start = start;
  if (g.last == null || s.last_ts > g.last) g.last = s.last_ts;
  g.pl.add(s.player_id);
  for (const m of s.minutes) {
    const d = dayOf(m);
    if (d === day) continue;
    if (!g.px.has(d)) g.px.set(d, new Sample(caps.players));
    g.px.get(d).add(s.player_id);
  }
  g.ri += s.rage_inputs;
  g.er += s.errors;
  g.de += s.deaths;
  g.at += Object.values(s.attempts).reduce((a, b) => a + b, 0);
  g.co += s.completes;
  g.fa += s.fails;
  g.hi += s.hitches;
  g.ttff.add(s.ttff);
  g.ttp.add(s.ttp);
  if (s.geo_first != null && s.level_loads >= 2) {
    g.mem.n++;
    g.mem.g.add((s.geo_last - s.geo_first) / Math.max(1, s.level_loads - 1));
    g.mem.f.add(s.geo_first);
    g.mem.l.add(s.geo_last);
  }
  if (s.tex_first != null && s.level_loads >= 2) {
    g.tex.n++;
    g.tex.g.add((s.tex_last - s.tex_first) / Math.max(1, s.level_loads - 1));
    g.tex.f.add(s.tex_first);
    g.tex.l.add(s.tex_last);
  }
  for (const k of s.gauge_seen || []) gaugeRow(g, k, caps).n++;
  for (const [k, c] of Object.entries(s.gauge_climbs || {})) {
    const x = gaugeRow(g, k, caps);
    x.c++;
    x.f.add(c.first);
    x.l.add(c.last);
  }
  const orphans = s.node_counts?.orphan_nodes;
  if (orphans && s.level_loads >= 2) {
    const loads = s.level_loads - 1;
    const nodes = s.node_counts.nodes;
    const x = g.nodes;
    x.n++;
    x.og.add((orphans.last - orphans.first) / loads);
    x.of.add(orphans.first);
    x.ol.add(orphans.last);
    x.ng.add(nodes ? (nodes.last - nodes.first) / loads : null);
    x.nf.add(nodes?.first);
    x.nl.add(nodes?.last);
  }
  if (s.cell.fw) {
    const dev = s.device || {};
    for (const [map, key] of [
      [g.dev.t, dev.gpu_tier || 'unknown'],
      [g.dev.b, dev.browser || 'unknown'],
      [g.dev.g, dev.gpu || 'unknown'],
      [g.dev.p, platformOf(dev)],
      [g.dev.q, graphicsOf(s)],
      [g.dev.sb, dev.steam_branch == null ? null : String(dev.steam_branch)],
      [g.dev.sv, dev.steam_build == null ? null : String(dev.steam_build)],
      [g.dev.hz, displayOf(s)],
    ]) {
      if (key == null) continue;
      let x = map.get(key);
      if (!x) map.set(key, (x = { n: 0, cell: newCell() }));
      x.n++;
      mergeCell(x.cell, s.cell);
    }
    for (const level of s.fwLevels) g.fwl.set(level ?? '(menu)', (g.fwl.get(level ?? '(menu)') || 0) + 1);
    // Sessions per zone and their time in it (zones.js `zt`).
    addZoneDay(g, s, caps);
  }
  // The level funnel (analytics.js funnel()).
  const started = new Set();
  const completed = new Set();
  const ended = new Set();
  for (const { ts, k: kind, level, zone, cause, x, y, z, d } of s.marks) {
    if (kind === MARK.death) {
      g.dc[cause] = (g.dc[cause] || 0) + 1;
      // Deaths with no level (a hub's) are kept under null, for the zone's and the whole game's positions (places.js).
      if (isNum(x)) {
        const key = level || null;
        if (!g.dx.has(key)) g.dx.set(key, []);
        g.dx.get(key).push([hashId([s.session_id, ts]), { ts, level: key, zone: zone ?? null, cause, x, y, z, rage_quit: !!(s.rage_quit && (s.rage?.level ?? null) === key && rageDeathTs(s.rage) === ts) }]);
      }
    }
    if (!level) continue;
    const l = levelRow(g, level, caps);
    if (kind === MARK.start) {
      if (!started.has(level)) l.ss++;
      started.add(level);
      l.pl.add(s.player_id);
      l.at++;
    } else if (kind === MARK.complete) {
      if (!completed.has(level)) l.sc++;
      completed.add(level);
      ended.add(level);
      l.co++;
      if (isNum(d)) {
        l.ds += Math.round(d * FIXED.sec);
        l.dn++;
        l.dq.add(d);
      }
    } else if (kind === MARK.fail) {
      l.fa++;
      ended.add(level);
    } else if (kind === MARK.death) {
      l.de++;
      l.ca[cause] = (l.ca[cause] || 0) + 1;
      ended.add(level);
    }
  }
  for (const [level, n] of Object.entries(s.abandoned || {})) {
    const l = levelRow(g, level, caps);
    l.ab += n;
    if (!ended.has(level)) l.lo++;
  }
  for (const [level, n] of Object.entries(s.dropped || {})) levelRow(g, level, caps).dr += n;
  foldLevelAttrs(g, s, caps);
  if (s.rage_quit && s.rage?.level) levelRow(g, s.rage.level, caps).rq++;
  if (s.rage_quit) g.rq.push([s.last_ts, { session_id: s.session_id, version: s.version, ts: s.end ?? s.last_ts, ...s.rage }]);
  for (const r of rageInputsOf(s)) g.rin.push([r.ts, rageInputRow(s, r)]);
  const summary = sessionSummary(s);
  // What the session sent, for a sessions list filtered by an event (board.js `sent`); not shown.
  const sent = Object.fromEntries(Object.entries(s.ev || {}).map(([n, v]) => [n, Object.fromEntries(Object.entries(v.a).map(([k, t]) => [k, Object.keys(t.v)]))]));
  g.recent.push([start, { ...summary, _sent: sent }]);
  const sdk = s.sdk || '';
  g.sdk[sdk] = (g.sdk[sdk] || 0) + 1;
  for (const [name, v] of Object.entries(s.ev || {})) {
    let e = g.ev.get(name);
    if (!e) g.ev.set(name, (e = { s: 0, pl: new Distinct(...caps.eventPlayers), a: new Map() }));
    e.s++;
    e.pl.add(s.player_id);
    for (const [key, t] of Object.entries(v.a)) {
      let a = e.a.get(key);
      if (!a) e.a.set(key, (a = { v: {}, s: 0, c: 0 }));
      for (const value of Object.keys(t.v)) countValue(g, a.v, value, 1, caps);
      if (t.c) {
        a.s += t.s;
        a.c += t.c;
      }
    }
  }
}

// A context gauge's row; the gauges are the game's own words, so a group keeps at most 16 of them.
function gaugeRow(g, key, caps) {
  let x = g.ga.get(key);
  if (!x) {
    if (g.ga.size >= 16) {
      g.cut.add('gauges');
      return { n: 0, c: 0, f: new QMap(caps.quantiles), l: new QMap(caps.quantiles) };
    }
    g.ga.set(key, (x = { n: 0, c: 0, f: new QMap(caps.quantiles), l: new QMap(caps.quantiles) }));
  }
  return x;
}

// The level funnel by its starts' attributes (A7, levels.js): per level, the first caps.levelAttrs attributes seen
// (`bk`), and per attribute and value (caps.levelValues of them, the rest under OTHER) the funnel row of the attempts
// with it (`by`).
function foldLevelAttrs(g, s, caps) {
  const keys = new Map();
  for (const m of s.marks) {
    if (m.k !== MARK.start || !m.level || !m.a) continue;
    const l = levelRow(g, m.level, caps);
    l.bk ||= [];
    for (const k of Object.keys(m.a)) {
      if (!l.bk.includes(k)) {
        if (l.bk.length >= caps.levelAttrs) {
          g.cut.add('level_attrs');
          continue;
        }
        l.bk.push(k);
      }
      if (!keys.has(m.level)) keys.set(m.level, new Set());
      keys.get(m.level).add(k);
    }
  }
  for (const [level, ks] of keys) {
    const l = levelRow(g, level, caps);
    for (const k of ks) {
      if (!l.bk.includes(k)) continue;
      const values = ((l.by ||= {})[k] ||= {});
      for (const r of sessionAttempts(s, attemptValues(k)).values()) {
        if (r.level !== level) continue;
        let v = r.value;
        if (!(v in values) && Object.keys(values).length >= caps.levelValues) {
          v = OTHER;
          g.cut.add('level_attrs');
        }
        const x = (values[v] ||= levelAttrRow(caps));
        if (r.started) x.ss++;
        if (r.completed) x.sc++;
        for (const f of ['at', 'co', 'fa', 'de', 'ab', 'dr']) x[f] += r[f];
        if (r.ab && !r.ended) x.lo++;
        if (r.rq) x.rq++;
        for (const [, d] of r.durations) {
          x.ds += Math.round(d * FIXED.sec);
          x.dn++;
          x.dq.add(d);
        }
        for (const [c, n] of Object.entries(r.causes)) x.ca[c] = (x.ca[c] || 0) + n;
      }
    }
  }
}

function levelAttrRow(caps) {
  return { ss: 0, sc: 0, at: 0, co: 0, fa: 0, de: 0, ab: 0, lo: 0, dr: 0, rq: 0, ds: 0, dn: 0, dq: new QMap(caps.quantiles), ca: {} };
}

const byToJSON = (by) => by && Object.fromEntries(Object.entries(by).map(([k, vs]) => [k, Object.fromEntries(Object.entries(vs).map(([v, r]) => [v, { ...r, dq: r.dq.toJSON() }]))]));
const byFromJSON = (by, q) => by && Object.fromEntries(Object.entries(by).map(([k, vs]) => [k, Object.fromEntries(Object.entries(vs).map(([v, r]) => [v, { ...r, dq: q(r.dq) }]))]));

function levelRow(g, level, caps) {
  let l = g.lv.get(level);
  // ab: abandons, lo: sessions that only left it (analytics.js funnel(): abandons, abandoned)
  // dq: completed attempts' durations, for the clear times' p50 and p90
  // dr: attempts a disconnect ended (A8)
  if (!l) g.lv.set(level, (l = { ss: 0, pl: new Distinct(...caps.levelPlayers), sc: 0, at: 0, co: 0, fa: 0, de: 0, ab: 0, lo: 0, dr: 0, ds: 0, dn: 0, dq: new QMap(caps.quantiles), ca: {}, rq: 0 }));
  return l;
}

function countValue(g, counts, value, n, caps) {
  let key = value;
  if (!(value in counts) && Object.keys(counts).length >= caps.values) {
    key = OTHER;
    g.cut.add('event_values');
  }
  counts[key] = (counts[key] || 0) + n;
}

// Apply the list caps once a day's sessions are in.
function seal(g, caps) {
  g.recent = newestFirst(g.recent).slice(0, caps.recent);
  g.rq = newestFirst(g.rq).slice(0, caps.rageQuits);
  g.rin = newestFirst(g.rin).slice(0, caps.rageInputs);
  if (g.dev.g.size > caps.gpus) {
    g.dev.g = new Map(byDevice([...g.dev.g]).sort((a, b) => b[1].n - a[1].n).slice(0, caps.gpus));
    g.cut.add('gpus');
  }
  if (g.dev.q.size > caps.graphics) {
    g.dev.q = new Map(byDevice([...g.dev.q]).sort((a, b) => b[1].n - a[1].n).slice(0, caps.graphics));
    g.cut.add('graphics');
  }
  for (const [level, list] of g.dx) {
    if (list.length <= caps.deaths) continue;
    g.dx.set(level, list.sort((a, b) => a[0] - b[0]).slice(0, caps.deaths));
    g.cut.add('death_hotspots');
  }
}

function newestFirst(list) {
  return list.sort((a, b) => b[0] - a[0]);
}

// Device groups in the order their first frame window arrived (the order performance() makes them in).
function byDevice(entries) {
  return entries.sort((a, b) => (a[1].cell.t0 ?? Infinity) - (b[1].cell.t0 ?? Infinity) || String(a[0]).localeCompare(String(b[0])));
}

// Day facts: error fingerprints move into one facts cell per (env, version) (the error list doesn't
// break them down by level) with their sessions and players as Distinct sketches, and a gauge with more
// distinct values than the cap keeps them to fewer significant digits.
function compactFacts(facts, caps) {
  const out = new Map();
  const errorCell = (f) => {
    const key = JSON.stringify([f.env ?? null, f.version ?? null, null]);
    let e = out.get(key);
    if (!e) out.set(key, (e = newFacts(f.env ?? null, f.version ?? null, null)));
    return e;
  };
  for (const [key, f] of facts) {
    const er = f.er;
    f.er = {};
    for (const gauges of [f.hg, f.wc, f.wh, ...Object.values({ kh: f.kh, kc: f.kc }).filter(Boolean)]) {
      for (const [k, counts] of Object.entries(gauges)) {
        if (Object.keys(counts).length <= caps.gauges) continue;
        const m = new QMap(caps.gauges);
        for (const [v, n] of Object.entries(counts)) m.add(Number(v), n);
        gauges[k] = m.c;
        f.qz = true;
      }
    }
    out.set(key, out.has(key) ? Object.assign(out.get(key), { ...f, er: out.get(key).er }) : f);
    const into = errorCell(f).er;
    for (const [fp, x] of Object.entries(er)) {
      const y = into[fp];
      const sessions = Object.keys(x.sessions).reduce((d, id) => d.add(id), new Distinct(...caps.errorSessions));
      const players = Object.keys(x.players).reduce((d, id) => d.add(id), new Distinct(...caps.errorPlayers));
      if (!y) {
        into[fp] = { ...x, sessions, players };
        continue;
      }
      y.n += x.n;
      if (x.first.ts < y.first.ts) y.first = { ...x.first };
      if (x.last > y.last) y.last = x.last;
      y.sessions.merge(sessions);
      y.players.merge(players);
      Object.assign(y.levels, x.levels);
      for (const [v, ts] of Object.entries(x.versions)) if (!(v in y.versions) || ts < y.versions[v]) y.versions[v] = ts;
    }
  }
  return out;
}

// ───────────────────────────── storage ─────────────────────────────

// A day as parts (summaries.js chunk() splits them into items): `main`, one per cell, per group and per
// slice of the funnel sample; `recent`, each group's latest sessions, stored apart (family R) because only
// session lists read them, from the newest day back.
export function dayParts(d) {
  const recent = [];
  for (const g of d.groups.values()) if (g.recent.length) recent.push(['r', g.env, g.version, g.recent]);
  return { main: mainParts(d), recent };
}

function mainParts(d) {
  const parts = [];
  const facts = new Map(d.facts);
  for (const [key, c] of d.cells) {
    parts.push(['c', cellToJSON(c), factsToJSON(facts.get(key))]);
    facts.delete(key);
  }
  for (const f of facts.values()) parts.push(['c', null, factsToJSON(f)]);
  for (const g of d.groups.values()) parts.push(['g', groupToJSON(g)]);
  for (let i = 0; i < d.sample.list.length; i += 32) parts.push(['s', d.sample.theta, d.sample.list.slice(i, i + 32)]);
  if (!d.sample.list.length && d.sample.theta) parts.push(['s', d.sample.theta, []]);
  return parts;
}

// The latest sessions in R parts, of the groups that pass `keep(env, version)`: [start, summary] pairs.
export function recentFromParts(parts, keep) {
  return parts.flatMap((p) => (p[0] === 'r' && keep(p[1], p[2]) ? p[3] : []));
}

// Parts (in any order, from any number of items) back to a day, for merging at query time.
export function dayFromParts(day, parts) {
  const d = { day, cells: new Map(), facts: new Map(), groups: new Map(), sample: { theta: null, list: [] } };
  for (const p of parts) {
    if (p[0] === 'c') {
      if (p[1]) addCell(new Map([[day, d.cells]]), day, cellFromJSON(p[1]));
      if (p[2]) addFactsCell(new Map([[day, d.facts]]), day, factsFromJSON(p[2]));
    } else if (p[0] === 'g') {
      const g = groupFromJSON(p[1]);
      d.groups.set(groupKey(g.env, g.version), g);
    } else if (p[0] === 's') {
      d.sample.theta = p[1];
      d.sample.list.push(...p[2]);
    }
  }
  return d;
}

function factsToJSON(f) {
  if (!f) return null;
  const er = Object.fromEntries(Object.entries(f.er).map(([fp, x]) => [fp, { ...x, sessions: x.sessions.toJSON(), players: x.players.toJSON() }]));
  return { ...f, er };
}

function factsFromJSON(o) {
  const er = Object.fromEntries(Object.entries(o.er || {}).map(([fp, x]) => [fp, { ...x, sessions: Distinct.from(x.sessions), players: Distinct.from(x.players) }]));
  return { ...o, er };
}

const QMAPS = (g) => [
  ['dur', g.dur],
  ['ttff', g.ttff],
  ['ttp', g.ttp],
];

function groupToJSON(g) {
  const qs = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? v : v.toJSON()]));
  return {
    env: g.env,
    version: g.version,
    n: g.n,
    fw: g.fw,
    crashed: g.crashed,
    errored: g.errored,
    rage: g.rage,
    syn: g.syn,
    sim: g.sim,
    tst: g.tst,
    ms: g.ms,
    len: g.len,
    ...Object.fromEntries(QMAPS(g).map(([k, m]) => [k, m.toJSON()])),
    start: g.start,
    last: g.last,
    pl: g.pl.toJSON(),
    px: [...g.px].map(([d, s]) => [d, s.toJSON()]),
    id: g.id,
    nw: g.nw.toJSON(),
    ri: g.ri,
    er: g.er,
    de: g.de,
    at: g.at,
    co: g.co,
    fa: g.fa,
    hi: g.hi,
    mem: qs(g.mem),
    tex: qs(g.tex),
    ga: [...g.ga].map(([k, x]) => [k, x.n, x.c, x.f.toJSON(), x.l.toJSON()]),
    nodes: qs(g.nodes),
    dev: Object.fromEntries(Object.entries(g.dev).map(([k, map]) => [k, [...map].map(([key, x]) => [key, x.n, cellToJSON(x.cell)])])),
    fwl: [...g.fwl],
    zt: zoneDayToJSON(g),
    lv: [...g.lv].map(([level, l]) => [level, { ...l, pl: l.pl.toJSON(), dq: l.dq.toJSON(), ...(l.by ? { by: byToJSON(l.by) } : {}) }]),
    dc: g.dc,
    rq: g.rq,
    rin: g.rin,
    sdk: g.sdk,
    dx: [...g.dx].map(([level, list]) => [level, list.map(([, d]) => [d.ts, d.x, d.y, d.z, d.cause, d.rage_quit ? 1 : 0, ...(d.zone ? [d.zone] : [])])]),
    ev: [...g.ev].map(([name, e]) => [name, e.s, e.pl.toJSON(), [...e.a]]),
    cut: [...g.cut],
  };
}

function groupFromJSON(o) {
  const caps = UNCAPPED;
  const q = (x) => QMap.from(x, caps.quantiles);
  const qs = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'number' ? v : q(v)]));
  return {
    ...o,
    dur: q(o.dur),
    ttff: q(o.ttff),
    ttp: q(o.ttp),
    pl: Sample.from(o.pl),
    px: new Map(o.px.map(([d, s]) => [d, Sample.from(s)])),
    // Days stored before retention have no new players or ID counts, before testers were told apart no testers, and
    // before rage inputs were kept with their place none of those.
    rin: o.rin ?? [],
    id: o.id ?? 0,
    tst: o.tst ?? 0,
    nw: Sample.from(o.nw),
    mem: qs(o.mem),
    // Days stored before textures and gauges were kept have none.
    tex: o.tex ? qs(o.tex) : { n: 0, g: q(), f: q(), l: q() },
    ga: new Map((o.ga || []).map(([k, n, c, f, l]) => [k, { n, c, f: q(f), l: q(l) }])),
    nodes: qs(o.nodes),
    // Days stored before screens (or graphics settings) were kept have none.
    dev: { p: new Map(), q: new Map(), sb: new Map(), sv: new Map(), hz: new Map(), ...Object.fromEntries(Object.entries(o.dev).map(([k, list]) => [k, new Map(list.map(([key, n, c]) => [key, { n, cell: cellFromJSON(c) }]))])) },
    fwl: new Map(o.fwl),
    // Days stored before time in zone was kept have none.
    zt: zoneDayFromJSON(o.zt),
    // Days stored before clear times were kept have none.
    lv: new Map(o.lv.map(([level, l]) => [level, { ...l, pl: Distinct.from(l.pl), dq: l.dq ? q(l.dq) : q(), ...(l.by ? { by: byFromJSON(l.by, q) } : {}) }])),
    recent: [],
    // Days stored before zones were kept have none, nor deaths with no level.
    dx: new Map(o.dx.map(([level, list]) => [level, list.map(([ts, x, y, z, cause, rage, zone]) => [0, { ts, level, zone: zone ?? null, cause, x, y, z, rage_quit: !!rage }])])),
    ev: new Map(o.ev.map(([name, s, pl, a]) => [name, { s, pl: Distinct.from(pl), a: new Map(a) }])),
    cut: new Set(o.cut),
    caps,
  };
}

// ───────────────────────────── merging days ─────────────────────────────

// Days (foldDay() or dayFromParts(), any order) → what a daily context holds: day cells and facts as
// { m, c } lists, and `daily`, the sessions of the range merged (`all`, and per version), with the
// players of each day for the players-per-day series and returning players. `keep(env, version)` is
// the query's env and version filter.
export function mergeDays(days, keep) {
  const daily = { all: null, byVersion: new Map(), players: new Map(), active: new Map(), new: new Map(), samples: [], cut: new Set(), no_win: false };
  const cells = [];
  const facts = [];
  for (const d of [...days].sort((a, b) => a.day - b.day)) {
    for (const c of d.cells.values()) cells.push({ m: d.day, c });
    for (const f of d.facts.values()) facts.push({ m: d.day, c: f });
    const players = new Sample(Infinity);
    for (const g of d.groups.values()) {
      if (!keep(g.env, g.version)) continue;
      daily.all = mergeGroup(daily.all, g);
      daily.byVersion.set(g.version, mergeGroup(daily.byVersion.get(g.version) || null, g));
      players.merge(g.pl);
      addActive(daily.active, d.day, g.pl);
      for (const [day, s] of g.px) addActive(daily.active, day, s);
      addActive(daily.new, d.day, g.nw);
    }
    daily.players.set(d.day, players);
    const list = d.sample.list.filter((x) => keep(x.env, x.version));
    if (list.length || d.sample.theta) daily.samples.push({ rate: d.sample.theta == null ? 1 : d.sample.theta / 2 ** 53, list });
  }
  daily.all ||= newGroup(null, null, UNCAPPED);
  daily.all.recent = newestFirst(daily.all.recent);
  daily.all.rq = newestFirst(daily.all.rq);
  daily.all.rin = newestFirst(daily.all.rin);
  // A game that never completes a level has no rage quits (analytics.js noWin(), as sessionContext does).
  const all = daily.all;
  daily.no_win = noWin({ sessions: all.n, starts: all.at, completes: all.co, fails: all.fa + all.de });
  if (daily.no_win) for (const g of [all, ...daily.byVersion.values()]) dropRageQuits(g);
  return { cells, facts, daily };
}

function dropRageQuits(g) {
  g.rage = 0;
  g.rq = [];
  for (const l of g.lv.values()) l.rq = 0;
  // Fresh lists: the sessions and deaths are shared with the day groups they came from.
  g.recent = withoutRageQuits(g.recent);
  g.dx = new Map([...g.dx].map(([level, list]) => [level, list.map(([k, d]) => [k, { ...d, rage_quit: false }])]));
}

// Session rows ([start, summary]) with their rage quits cleared, as fresh rows.
export function withoutRageQuits(rows) {
  return rows.map(([start, row]) => [start, row.rage_quit ? { ...row, rage_quit: false, rage: null } : row]);
}

// The no-win rule over session rows, for a sessions list that reads no days. A row has no level or fail
// counts: a session that played a level stands for its starts, one that died or rage-quit for its fails
// (the rule only clears rage quits, and a rage quit always follows a death or a fail).
export function noWinRows(rows) {
  const count = (f) => rows.filter(([, r]) => f(r)).length;
  return noWin({ sessions: rows.length, starts: count((r) => r.levels.length), completes: count((r) => r.completed.length), fails: count((r) => r.deaths || r.rage_quit) });
}

function addActive(active, day, sample) {
  if (!active.has(day)) active.set(day, new Sample(Infinity));
  active.get(day).merge(sample);
}

// Merge group `g` into `into` (null: a fresh copy of g's shape).
function mergeGroup(into, g) {
  if (!into) into = newGroup(g.env, g.version, UNCAPPED);
  for (const k of ['n', 'fw', 'crashed', 'errored', 'rage', 'syn', 'sim', 'tst', 'ms', 'ri', 'er', 'de', 'at', 'co', 'fa', 'hi', 'id']) into[k] += g[k];
  g.len.forEach((n, i) => (into.len[i] += n));
  for (const k of ['dur', 'ttff', 'ttp']) into[k].merge(g[k]);
  if (g.start != null && (into.start == null || g.start < into.start)) into.start = g.start;
  if (g.last != null && (into.last == null || g.last > into.last)) into.last = g.last;
  into.pl.merge(g.pl);
  into.nw.merge(g.nw);
  for (const [d, s] of g.px) {
    if (!into.px.has(d)) into.px.set(d, new Sample(Infinity));
    into.px.get(d).merge(s);
  }
  for (const part of ['mem', 'tex', 'nodes']) for (const [k, v] of Object.entries(g[part])) typeof v === 'number' ? (into[part][k] += v) : into[part][k].merge(v);
  for (const [k, x] of g.ga) {
    const y = gaugeRow(into, k, into.caps);
    y.n += x.n;
    y.c += x.c;
    y.f.merge(x.f);
    y.l.merge(x.l);
  }
  for (const k of ['t', 'b', 'g', 'p', 'q', 'sb', 'sv', 'hz']) {
    for (const [key, x] of g.dev[k]) {
      const y = into.dev[k].get(key);
      if (!y) into.dev[k].set(key, { n: x.n, cell: mergeCell(newCell(), x.cell) });
      else {
        y.n += x.n;
        mergeCell(y.cell, x.cell);
      }
    }
  }
  for (const [level, n] of g.fwl) into.fwl.set(level, (into.fwl.get(level) || 0) + n);
  mergeZoneDays(into, g);
  for (const [level, l] of g.lv) {
    const m = levelRow(into, level, UNCAPPED);
    for (const k of ['ss', 'sc', 'at', 'co', 'fa', 'de', 'ab', 'lo', 'dr', 'ds', 'dn', 'rq']) m[k] += l[k] ?? 0;
    m.pl.merge(l.pl);
    m.dq.merge(l.dq);
    for (const [c, n] of Object.entries(l.ca)) m.ca[c] = (m.ca[c] || 0) + n;
    for (const k of l.bk || []) if (!(m.bk ||= []).includes(k)) m.bk.push(k);
    for (const [k, vs] of Object.entries(l.by || {})) {
      const into = ((m.by ||= {})[k] ||= {});
      for (const [v, r] of Object.entries(vs)) {
        const x = (into[v] ||= levelAttrRow(UNCAPPED));
        for (const f of ['ss', 'sc', 'at', 'co', 'fa', 'de', 'ab', 'lo', 'dr', 'rq', 'ds', 'dn']) x[f] += r[f] ?? 0;
        x.dq.merge(r.dq);
        for (const [c, n] of Object.entries(r.ca)) x.ca[c] = (x.ca[c] || 0) + n;
      }
    }
  }
  for (const [c, n] of Object.entries(g.dc)) into.dc[c] = (into.dc[c] || 0) + n;
  into.rq.push(...g.rq);
  into.rin.push(...g.rin);
  into.recent.push(...g.recent);
  for (const [k, n] of Object.entries(g.sdk)) into.sdk[k] = (into.sdk[k] || 0) + n;
  for (const [level, list] of g.dx) {
    if (!into.dx.has(level)) into.dx.set(level, []);
    into.dx.get(level).push(...list);
  }
  for (const [name, e] of g.ev) {
    let x = into.ev.get(name);
    if (!x) into.ev.set(name, (x = { s: 0, pl: new Distinct(...UNCAPPED.eventPlayers), a: new Map() }));
    x.s += e.s;
    x.pl.merge(e.pl);
    for (const [key, a] of e.a) {
      let b = x.a.get(key);
      if (!b) x.a.set(key, (b = { v: {}, s: 0, c: 0 }));
      for (const [value, n] of Object.entries(a.v)) b.v[value] = (b.v[value] || 0) + n;
      b.s += a.s;
      b.c += a.c;
    }
  }
  for (const c of g.cut) into.cut.add(c);
  return into;
}

// ───────────────────────────── answers at day resolution ─────────────────────────────
//
// analytics.js hands a daily context (ctx.daily set, ctx.sessions empty) to these. Where an answer also
// has parts from cells and facts, the function computes it as analytics.js does with no sessions, then
// fills in the session parts from ctx.daily.

// The context without its daily part: analytics.js answers from cells and facts only.
function plain(ctx) {
  return { ...ctx, daily: null };
}

// Name an approximate part of the answer in meta.approximate.
export function approximate(ctx, what, yes = true) {
  const list = ctx.meta?.approximate;
  if (yes && list && !list.includes(what)) list.push(what);
}

export function sessionTotal(ctx) {
  return ctx.daily.all.n;
}

function playerCount(ctx, g) {
  approximate(ctx, 'players', g.pl.approx);
  return g.pl.count();
}

function avgDuration(g) {
  return g.n ? round(g.ms / 1000 / g.n, 1) : null;
}

export function dailyOverview(ctx) {
  const o = overview(plain(ctx));
  const g = ctx.daily.all;
  const n = g.n || 1;
  approximate(ctx, 'median_session_s', g.dur.approx);
  Object.assign(o.kpis, {
    sessions: g.n,
    players: playerCount(ctx, g),
    crash_free_pct: pct(g.n - g.crashed, n),
    error_free_pct: pct(g.n - g.errored, n),
    avg_session_s: avgDuration(g),
    median_session_s: g.dur.quantile(0.5),
    rage_quits: g.rage,
    rage_quit_pct: pct(g.rage, n),
    synthetic_sessions: g.syn,
    simulated_sessions: g.sim,
    tester_sessions: g.tst,
  });
  o.series.players = ctx.buckets.map((b) => {
    const s = ctx.daily.active.get(b);
    approximate(ctx, 'players', !!s?.approx);
    return s ? s.count() : 0;
  });
  o.deployments = [...ctx.daily.byVersion]
    .filter(([, v]) => v.n)
    .map(([version, v]) => ({ version, ts: v.start }))
    .sort((a, b) => a.ts - b.ts);
  o.top_errors = errorIssues(ctx).filter((i) => !i.resolved).slice(0, 5);
  o.funnel = funnel(ctx);
  return o;
}

// Why an answer by day has no split or count read from each session (`what`): over 31 days, a range of 31 days or less
// would have it; a shorter range answered by day (ctx.byDay: it held more than a store can read minute by minute at once,
// Glitchless Cloud) needs a shorter one still.
export function withoutSessions(ctx, what = 'each session') {
  if (ctx.byDay) return `from ${what}, ${BY_DAY_REST}`;
  return `over 31 days or less: longer ranges are answered by day, without ${what}.`;
}

// The same for a reason that names what it reads itself: "Tables list each event, which this range…".
export function byDayRest() {
  return BY_DAY_REST;
}

// A reason of its own, for a shorter range answered by day: `what` is what by day does instead.
export function byDayInstead(what) {
  return `This range is answered by day (it holds more than Glitchless can read minute by minute at once), and by day ${what}, so ask for a shorter range.`;
}

const BY_DAY_REST = "which this range, answered by day, doesn't keep: it holds more than Glitchless can read minute by minute at once, so ask for a shorter range.";

export function dailyPerformance(ctx) {
  const p = performance(plain(ctx));
  const g = ctx.daily.all;
  // As performance() summarizes a group of frame windows.
  const summarize = (key, x) => {
    const c = x.cell;
    const secs = seconds(c);
    return {
      key,
      sessions: x.n,
      frames: c.frames,
      p50: round(c.ft.quantile(0.5), 2),
      p75: round(c.ft.quantile(0.75), 2),
      p95: round(c.ft.quantile(0.95), 2),
      p99: round(c.ft.quantile(0.99), 2),
      pct_over_budget: c.ft.n ? round((c.over / c.ft.n) * 100, 1) : 0,
      hitches: c.hitches,
      hitches_per_min: secs ? round(c.hitches / (secs / 60), 2) : null,
      draw_calls: c.calls[1] ? Math.round(meanOf(c.calls, FIXED.calls)) : null,
      draw_calls_max: c.callsMax || null,
      triangles: c.tris[1] ? Math.round(meanOf(c.tris, FIXED.tris)) : null,
      geometries_max: c.geoMax || null,
      ctx_max: c.ctxMax,
    };
  };
  const list = (map) => byDevice([...map]).map(([key, x]) => summarize(key, x));
  p.by_gpu_tier = byDevice([...g.dev.t]).map(([key, x]) => ({ ...summarize(key, x), frame_budgets: budgetShares(x.cell.budgets) })).sort((a, b) => tierRank(a.key) - tierRank(b.key));
  p.by_browser = list(g.dev.b).sort((a, b) => b.frames - a.frames);
  p.by_gpu = list(g.dev.g)
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, 10);
  p.by_platform = list(g.dev.p).sort((a, b) => b.sessions - a.sessions);
  p.by_graphics = graphicsRows(list(g.dev.q));
  p.by_steam_branch = list(g.dev.sb).sort((a, b) => b.sessions - a.sessions);
  p.by_steam_build = list(g.dev.sv).sort((a, b) => Number(a.key) - Number(b.key));
  p.by_display = displayRows(byDevice([...g.dev.hz]).map(([key, x]) => [summarize(key, x), x.cell.fw]));
  approximate(ctx, 'gpus', g.cut.has('gpus'));
  approximate(ctx, 'graphics', g.cut.has('graphics'));
  for (const l of p.by_level) l.sessions = g.fwl.get(l.key) || 0;
  for (const v of p.by_version) v.sessions = ctx.daily.byVersion.get(v.key)?.fw || 0;
  if (p.by_zone) p.by_zone = withZoneTime(ctx, p.by_zone);
  approximate(ctx, 'load_times', g.ttff.approx || g.ttp.approx);
  p.kpis.ttff_p50 = g.ttff.quantile(0.5);
  p.kpis.ttff_p95 = g.ttff.quantile(0.95);
  const slow = Object.entries(g.ttff.c).reduce((a, [v, n]) => a + (Number(v) > SLOW_START_MS ? n : 0), 0);
  p.kpis.ttff_slow_pct = pct(slow, g.ttff.n);
  p.kpis.ttp_p50 = g.ttp.quantile(0.5);
  const versions = [...ctx.daily.byVersion];
  p.memory = Object.fromEntries(
    versions
      .filter(([, v]) => v.mem.n)
      .map(([version, v]) => {
        approximate(ctx, 'memory', v.mem.g.approx || v.mem.f.approx || v.mem.l.approx);
        return [version, { sessions: v.mem.n, geometries_growth_per_level_load: v.mem.g.quantile(0.5), median_first: v.mem.f.quantile(0.5), median_last: v.mem.l.quantile(0.5) }];
      }),
  );
  p.texture_growth = Object.fromEntries(
    versions
      .filter(([, v]) => v.tex.n)
      .map(([version, v]) => {
        approximate(ctx, 'memory', v.tex.g.approx || v.tex.f.approx || v.tex.l.approx);
        return [version, { sessions: v.tex.n, textures_growth_per_level_load: v.tex.g.quantile(0.5), median_first: v.tex.f.quantile(0.5), median_last: v.tex.l.quantile(0.5) }];
      }),
  );
  p.node_growth = Object.fromEntries(
    versions
      .filter(([, v]) => v.nodes.n)
      .map(([version, v]) => {
        const x = v.nodes;
        approximate(ctx, 'memory', [x.og, x.of, x.ol, x.ng, x.nf, x.nl].some((m) => m.approx));
        return [
          version,
          {
            sessions: x.n,
            orphan_nodes_growth_per_level_load: x.og.quantile(0.5),
            orphan_nodes_median_first: x.of.quantile(0.5),
            orphan_nodes_median_last: x.ol.quantile(0.5),
            nodes_growth_per_level_load: x.ng.quantile(0.5),
            nodes_median_first: x.nf.quantile(0.5),
            nodes_median_last: x.nl.quantile(0.5),
          },
        ];
      }),
  );
  p.load = Object.fromEntries(versions.filter(([, v]) => v.ttff.n).map(([version, v]) => [version, { p50: v.ttff.quantile(0.5), p95: v.ttff.quantile(0.95), n: v.ttff.n }]));
  return p;
}

export function dailyFunnel(ctx) {
  const rows = [...ctx.daily.all.lv].map(([level, l]) => {
    approximate(ctx, 'level_players', l.pl.approx);
    return {
      level,
      sessions: l.ss,
      players: l.pl.count(),
      completed: l.sc,
      completion_pct: pct(l.sc, l.ss || 1),
      attempts: l.at,
      deaths: l.de,
      deaths_per_session: l.ss ? round(l.de / l.ss, 2) : null,
      fails: l.fa,
      abandons: l.ab ?? 0,
      abandoned: l.lo ?? 0,
      disconnects: l.dr ?? 0,
      avg_complete_s: l.dn ? round(l.ds / FIXED.sec / l.dn, 1) : null,
      ...clearTimes(ctx, l.dq),
      death_causes: l.ca,
      rage_quits: l.rq,
      rage_quit_pct: pct(l.rq, l.ss || 1),
    };
  });
  return rows.sort((a, b) => String(a.level).localeCompare(String(b.level), undefined, { numeric: true }));
}

// The levels panel by an attribute of the starts (levels.js levelsBy), at day resolution: from the days' rows per
// attribute and value. An attribute a level's days didn't keep (past its first 3) says so.
export function dailyLevelsBy(ctx, { by, level = null }) {
  approximate(ctx, 'level_attrs', ctx.daily.all.cut.has('level_attrs'));
  const rows = [];
  let kept = false;
  for (const [lv, l] of ctx.daily.all.lv) {
    if (level != null && lv !== level) continue;
    const vs = l.by?.[by];
    if (!vs) continue;
    kept = true;
    for (const [value, r] of Object.entries(vs)) {
      rows.push({
        level: lv,
        value,
        sessions: r.ss,
        players: null,
        completed: r.sc,
        completion_pct: pct(r.sc, r.ss || 1),
        attempts: r.at,
        deaths: r.de,
        deaths_per_session: r.ss ? round(r.de / r.ss, 2) : null,
        fails: r.fa,
        abandons: r.ab,
        abandoned: r.lo,
        disconnects: r.dr,
        avg_complete_s: r.dn ? round(r.ds / FIXED.sec / r.dn, 1) : null,
        ...clearTimes(ctx, r.dq),
        death_causes: r.ca,
        rage_quits: r.rq,
        rage_quit_pct: pct(r.rq, r.ss || 1),
      });
    }
  }
  return { rows: rows.sort((a, b) => String(a.level).localeCompare(String(b.level), undefined, { numeric: true }) || b.sessions - a.sessions || String(a.value).localeCompare(String(b.value), undefined, { numeric: true })), kept };
}

function clearTimes(ctx, dq) {
  if (!dq?.size) return { p50_complete_s: null, p90_complete_s: null };
  approximate(ctx, 'clear_times', dq.approx);
  return { p50_complete_s: round(dq.quantile(0.5), 1), p90_complete_s: round(dq.quantile(0.9), 1) };
}

export function dailyPlayers(ctx) {
  const g = ctx.daily.all;
  const n = g.n || 1;
  const players = playerCount(ctx, g);
  const returning = repeatedIds([...ctx.daily.players.values()]);
  approximate(ctx, 'returning_players_pct', returning.approx);
  approximate(ctx, 'median_session_s', g.dur.approx);
  const rageQuits = g.rq.slice(0, CAPS.rageQuits).map(([, r]) => r);
  return {
    kpis: {
      players,
      sessions: g.n,
      sessions_per_player: players ? round(g.n / players, 2) : null,
      returning_players_pct: pct(returning.repeat, returning.ids || 1),
      avg_session_s: avgDuration(g),
      median_session_s: g.dur.quantile(0.5),
      rage_quits: rageQuits.length,
      rage_quit_pct: pct(g.rage, n),
      rage_inputs: g.ri,
      game_completion_pct: null,
    },
    funnel: funnel(ctx),
    session_length: { labels: ['<30s', '30s–1m', '1–2m', '2–5m', '5–10m', '10–20m', '20m+'], counts: g.len },
    death_causes: g.dc,
    rage_quits: rageQuits,
    rage_inputs: g.rin.slice(0, CAPS.rageInputs).map(([, r]) => r),
    retention: dailyRetention(ctx),
  };
}

// retention() at day resolution: each day's new players (a Sample, exact while small) against the players active on
// the 1st, 7th and 30th day after it (daily.active), counted over the hashes both samples keep. Sessions count on the
// day they started, as in retention().
export function dailyRetention(ctx) {
  const cohorts = new Map();
  for (const [day, fresh] of ctx.daily.new) {
    const players = fresh.count();
    if (!players) continue;
    approximate(ctx, 'retention', fresh.approx);
    const returned = RETENTION_DAYS.map((n) => {
      const active = ctx.daily.active.get(day + n * DAY);
      if (!active) return 0;
      approximate(ctx, 'retention', active.approx);
      const theta = Math.min(fresh.theta, active.theta);
      let kept = 0;
      let back = 0;
      for (const h of fresh.h) {
        if (h >= theta) continue;
        kept++;
        if (active.h.has(h)) back++;
      }
      return kept ? Math.round((players * back) / kept) : 0;
    });
    cohorts.set(day, { players, returned });
  }
  return retentionAnswer(ctx, { sessions: ctx.daily.all.n, withId: ctx.daily.all.id, cohorts, firstSeen: 'index' });
}

// eventIndex() with the session parts (sessions and players per event, sessions per attribute value,
// averages) from the day groups.
export function dailyEventIndex(ctx) {
  const names = eventIndex(plain(ctx));
  const nb = ctx.buckets.length;
  for (const [name, x] of ctx.daily.all.ev) {
    let e = names.get(name);
    if (!e) names.set(name, (e = { name, count: 0, sessions: 0, players: null, series: new Array(nb).fill(0), attrs: new Map() }));
    e.sessions += x.s;
    approximate(ctx, 'event_players', x.pl.approx);
    e.players = { size: x.pl.count() };
    for (const [key, t] of x.a) {
      let a = e.attrs.get(key);
      if (!a) e.attrs.set(key, (a = { key, values: new Map(), sum: 0, n: 0 }));
      for (const [value, k] of Object.entries(t.v)) {
        let v = a.values.get(value);
        if (!v) a.values.set(value, (v = { value, count: 0, sessions: 0, series: new Array(nb).fill(0) }));
        v.sessions += k;
      }
      a.sum += t.s;
      a.n += t.c;
    }
  }
  for (const e of names.values()) e.players ||= { size: 0 };
  approximate(ctx, 'event_values', ctx.daily.all.cut.has('event_values') || cellsOf(ctx).some(({ c }) => OTHER in (c.evv || {})));
  return names;
}

// Sessions per version that sent an event matching `f` (eventsBy()'s sessions), into `out`.
export function dailyEventSessions(ctx, f, out) {
  for (const [version, g] of ctx.daily.byVersion) {
    const x = out.get(String(version));
    const e = g.ev.get(f.name);
    if (!x || !e) continue;
    if (f.value == null) x.sessions += e.s;
    else for (const [key, a] of e.a) if (!f.key || key === f.key) x.sessions += a.v[f.value] || 0;
  }
}

// Ordered funnels over the days' samples: each sampled session counts for 1 / its day's sampling rate.
export function dailyEventFunnel(ctx, steps) {
  const reached = steps.map(() => 0);
  const gaps = steps.map(() => []);
  for (const { rate, list } of ctx.daily.samples) {
    approximate(ctx, 'event_funnel', rate < 1);
    for (const s of list) {
      let t = -Infinity;
      for (let i = 0; i < steps.length; i++) {
        const hit = s.o[steps[i].name]?.find(([ts, attrs]) => ts >= t && matchAttrs(attrs, steps[i]));
        if (!hit) break;
        if (i > 0) gaps[i].push((hit[0] - t) / 1000);
        t = hit[0];
        reached[i] += 1 / rate;
      }
    }
  }
  const n = reached.map((r) => Math.round(r));
  return steps.map((st, i) => ({
    step: stepLabel(st),
    sessions: n[i],
    pct_of_first: pct(n[i], n[0] || 1),
    pct_of_previous: i ? pct(n[i], n[i - 1] || 1) : 100,
    median_s_from_previous: i && gaps[i].length ? round(medianOf(gaps[i]), 1) : null,
  }));
}

export function dailySessionsList(ctx, { limit = 300, sent = null } = {}) {
  return ctx.daily.all.recent
    .map(([, s]) => s)
    .filter((s) => !sent || sentFilter(s._sent, sent))
    .slice(0, limit)
    .map(({ _sent, ...s }) => s);
}

function sentFilter(sent, f) {
  const v = sent?.[f.name];
  if (!v) return false;
  if (f.value == null) return true;
  // "Contains all of": each value was sent with that attribute (not always in the same event, at day resolution).
  return Object.entries(v).some(([k, values]) => (!f.key || k === f.key) && (f.all || [f.value]).every((x) => values.includes(x)));
}

// Deaths with coordinates (the ones difficulty hotspots use), in time order; one level's or all, each
// with whether it ended a rage quit.
export function dailyDeaths(ctx, level = undefined) {
  approximate(ctx, 'death_hotspots', ctx.daily.all.cut.has('death_hotspots'));
  const out = [];
  for (const [lvl, list] of ctx.daily.all.dx) if (level === undefined || lvl === level) for (const [, d] of list) out.push(d);
  return out.sort((a, b) => a.ts - b.ts);
}

// Context gauges that only climb (analytics.js gaugeClimbs()), from the range's merged day groups.
export function dailyGaugeClimbs(ctx) {
  const g = ctx.daily.all;
  approximate(ctx, 'gauges', g.cut.has('gauges'));
  return [...g.ga].map(([key, x]) => ({ key, sessions: x.n, climbing: x.c, median_first: x.f.quantile(0.5), median_last: x.l.quantile(0.5) }));
}

// Sessions per SDK, for findings' engine-specific advice.
export function dailySdks(ctx) {
  return ctx.daily.all.sdk;
}

// What versions() needs of each version's sessions, from its merged day groups.
export function dailyVersionStats(ctx) {
  return new Map(
    [...ctx.daily.byVersion]
      .filter(([, g]) => g.n)
      .map(([version, g]) => {
        approximate(ctx, 'players', g.pl.approx);
        approximate(ctx, 'memory', g.mem.g.approx);
        return [
          version,
          {
            sessions: g.n,
            players: g.pl.count(),
            first_seen: g.start,
            last_seen: g.last,
            avg_session_s: avgDuration(g),
            starts: g.at,
            completes: g.co,
            fails: g.fa,
            hitches: g.hi,
            crashed: g.crashed,
            errored: g.errored,
            errors: g.er,
            rage: g.rage,
            deaths: g.de,
            geometries_growth_per_level_load: g.mem.g.quantile(0.5),
          },
        ];
      }),
  );
}

function medianOf(arr) {
  const xs = arr.filter(isNum).sort((a, b) => a - b);
  return xs.length ? round(xs[Math.min(xs.length - 1, Math.floor(0.5 * xs.length))], 2) : null;
}

function tierRank(t) {
  return { high: 0, mid: 1, low: 2, software: 3, unknown: 4 }[t] ?? 5;
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

