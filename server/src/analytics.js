// All dashboard / MCP queries, computed from per-session states (session-state.js), per-minute rollup
// cells (rollups.js) for the frame-time and count sections, and per-minute facts (facts.js) for hitches,
// gauges, breadcrumbs and errors. The raw path folds all three from the events of the range; a store that
// keeps them per minute merges the stored ones instead, and both give identical answers. Frame-time
// percentiles always come from merged sketches — never from averaging per-session percentiles.
//
// Over more than 31 days a store with daily rollups (SPEC §7) hands over a daily context instead (daily.js): ctx.sessions is
// empty, ctx.cells and ctx.facts hold one cell per day, and ctx.daily holds the range's sessions folded
// per day; the functions below that read sessions answer from it (daily.js says what stays exact).

import { Sketch } from '../../packages/sdk/src/sketch.js';
import { rollup, cellList, newCell, mergeFrames, mergeSketch, budgetMedian, meanOf, seconds, splitAttrKey, attrKey, FIXED, windowSeconds } from './rollups.js';
import { foldSessions, finalizeSession, sessionMs, rageInputsOf, MARK, FATAL_KINDS } from './session-state.js';
import { markTester } from './testers.js';
import { foldFacts, mergeFacts, mergeErrors, newFacts, inFirstSeenOrder as keysBySeen, valueQuantile, valueCount } from './facts.js';
import { idCount, HITCH_NAMES } from './facts.js';
import { dailyOverview, dailyPerformance, dailyFunnel, dailyPlayers, dailyEventIndex, dailyEventSessions, dailyEventFunnel, dailySessionsList, dailyDeaths, dailyVersionStats, dailyGaugeClimbs, dailyRetention, sessionTotal, approximate, withoutSessions } from './daily.js';
import { versionStat, versionContext } from './sums.js';
import { withZoneTime, zoneStat } from './zones.js';
import { firstStat, neverStat } from './firsts.js';
import { occurrenceCount, sessionOccurrenceCount } from './occurrences.js';
import { propertyKey, propertySplit, propOf, sessionPasses, NONE } from './properties.js';
import { siteOf } from './sites.js';
import { measureOf, measureBy, rateOf, avgOf } from './rates.js';
import { percentileFromOccurrences } from './distributions.js';
import { linkOf, networkView, netStats, NET_METRICS } from './network.js';
import { resolvedMarks, resolvedIndex, resolvedOrder } from './resolved.js';
import { byIssue, BUILDS } from './issue-ids.js';
import { own, bump, slot } from './names.js';
import { placeOf, placeFromParams, inPlace, placeKey, placeWords, placeFields, pickMap, mapRef } from './places.js';

const DIST_EDGES = [0, 4, 8, 12, 16.7, 20, 25, 33.3, 40, 50, 66.7, 100, 150, 250, 500, 1000, 5000];
// A first frame later than this is a slow start (the slow-start finding, and the share of sessions it hits).
export const SLOW_START_MS = 4000;

// ───────────────────────────── context ─────────────────────────────

// `rollups` ({ lo, hi, minutes } from store.rollups()) stands in for the raw events of every minute in
// [lo, hi); the rest of the range is folded from raw events. Rollups have no session type, ids, Steam
// facts or properties, so those filters always use the raw events.
export function buildContext(rawEvents, q, rollups = null) {
  const ctx = sessionContext(q, indexSessions(rawEvents));
  ctx.events = rawEvents.filter((e) => ctx.sessions.has(e.session_id));
  if (rollups && (!q.type || q.type === 'all') && !q.sessions && !q.where && !q.props) {
    const { lo, hi } = rollups;
    ctx.cells = [...cellList(rollups.minutes, wantedCell(q)), ...cellList(rollup(ctx.events.filter((e) => e.ts < lo || e.ts >= hi)))];
  }
  return ctx;
}

// The context every query takes, from finalized sessions (filtered here). Without raw events, the store
// sets ctx.cells, ctx.facts and the drill-downs (ctx.drill) itself. q.types (Map session ID → session type): what a store
// knows of sessions' types from their whole lives, for sessions whose session_start lies outside what was folded (a
// session already under way when the range began reads as a player's otherwise). q.testers (testers.js testerIndex):
// the players and sessions the game's team marked as its own play, which read as testers' before the type filter.
export function sessionContext(q, sessions) {
  if (q.types) {
    for (const s of sessions.values()) {
      const t = q.types.get(s.session_id);
      if (t) s.session_type = t;
    }
  }
  if (q.testers) for (const s of sessions.values()) markTester(s, q.testers);
  const keep = (s) => {
    if (q.env && s.env !== q.env) return false;
    if (q.version && s.version !== q.version) return false;
    if (q.type && q.type !== 'all' && s.session_type !== q.type) return false;
    if (q.sessions && !q.sessions.has(s.session_id)) return false;
    if (q.where) for (const [k, v] of Object.entries(q.where)) if (steamValue(s, k) !== v) return false;
    // Session properties (A6): prop.<key>= and a board page's where (properties.js).
    if (q.props && !sessionPasses(s, q.props)) return false;
    return true;
  };
  for (const [id, s] of sessions) if (!keep(s)) sessions.delete(id);
  let starts = 0;
  let completes = 0;
  let fails = 0;
  for (const s of sessions.values()) {
    starts += s.level_loads;
    completes += s.completes;
    fails += s.fails + s.deaths;
  }
  if (noWin({ sessions: sessions.size, starts, completes, fails })) {
    for (const s of sessions.values()) {
      s.rage_quit = false;
      s.rage = null;
    }
  }
  const bucketMs = pickBucket(q.to - q.from);
  return { q, sessions, from: q.from, to: q.to, bucketMs, buckets: makeBuckets(q.from, q.to, bucketMs) };
}

// Steam facts a session has from its session_start (SPEC §4c, when the game uses Steamworks). Each is a filter (a
// query parameter of that name, q.where: only sessions with that value) and a dimension a breakdown can be split
// by and versions compared on ($steam_branch: beta against public).
export const STEAM_DIMENSIONS = ['steam_branch', 'steam_build', 'steam_hardware', 'steam_controller', 'steam_language', 'proton', 'big_picture', 'family_shared', 'timed_trial'];

// A session's value of a Steam fact, as a filter or a group compares it (builds and flags as text), or null.
export function steamValue(s, dim) {
  const v = s.device?.[dim];
  return v == null ? null : String(v);
}

// Query parameters → q.where: { steam_branch: 'beta', … } for the Steam facts asked for, or null.
export function steamWhere(params) {
  const where = {};
  for (const k of STEAM_DIMENSIONS) {
    const v = params.get(k);
    if (v != null && v !== '') where[k] = v.slice(0, 64);
  }
  return Object.keys(where).length ? where : null;
}

// A game that never completes a level (an endless runner, a flappy game) ends every run in a death or a
// fail, so leaving after one is the end of a run, not a rage quit. Decided over the range once there are
// enough sessions to tell: one level nobody beats (a wall) doesn't make a game endless while others are
// completed. daily.js mergeDays() applies the same rule to day groups.
export const NO_WIN_SESSIONS = 5;
export function noWin({ sessions, starts, completes, fails }) {
  return sessions >= NO_WIN_SESSIONS && starts > 0 && completes === 0 && fails > 0;
}

// Cells and facts are per (env, version, level); the env and version filters apply to them directly.
export function wantedCell(q) {
  return (c) => (!q.env || c.env === q.env) && (!q.version || c.version === q.version);
}

// Rollup cells covering exactly ctx.events: [{ m: minute ts, c: cell }].
export function cellsOf(ctx) {
  return (ctx.cells ??= cellList(rollup(ctx.events)));
}

// Facts (facts.js) covering exactly ctx.events: [{ m: minute ts, c: facts }].
function factsOf(ctx) {
  return (ctx.facts ??= cellList(foldFacts(ctx.events)));
}

// One level's facts, merged.
export function levelFacts(ctx, level) {
  return mergedFacts(ctx, level);
}

// The sessions of the context an error issue hit (its facts keep their ids up to 31 days; by day they are a
// sketch, and this is empty).
export function errorSessions(ctx, fingerprint) {
  return sessionsOf(ctx, mergedFacts(ctx).er[fingerprint === undefined ? '\u0000' : JSON.stringify(fingerprint)]);
}

// …and of its facts, or of one build's (issue-ids.js BUILDS).
export function sessionsOf(ctx, x) {
  if (!x || !x.sessions || typeof x.sessions.count === 'function') return [];
  return Object.keys(x.sessions)
    .map((id) => ctx.sessions.get(id))
    .filter(Boolean);
}

// All facts of the context merged into one, or those of one level.
function mergedFacts(ctx, level = undefined) {
  const key = level === undefined ? 'all' : `level:${level}`;
  ctx.merged ??= new Map();
  let f = ctx.merged.get(key);
  if (!f) {
    f = newFacts();
    for (const { c } of factsOf(ctx)) if (level === undefined || c.level === level) mergeFacts(f, c);
    f.er = byIssue(f.er);
    ctx.merged.set(key, f);
  }
  return f;
}

function pickBucket(range) {
  const steps = [60e3, 5 * 60e3, 15 * 60e3, 30 * 60e3, 3600e3, 3 * 3600e3, 6 * 3600e3, 86400e3];
  return steps.find((s) => range / s <= 120) || 86400e3;
}

function makeBuckets(from, to, size) {
  const out = [];
  for (let t = Math.floor(from / size) * size; t <= to; t += size) out.push(t);
  return out;
}

function bucketIndex(ctx, ts) {
  return Math.min(ctx.buckets.length - 1, Math.max(0, Math.floor((ts - ctx.buckets[0]) / ctx.bucketMs)));
}

// How many sessions the context holds (a daily context counts them per day).
export function sessionCount(ctx) {
  return ctx.daily ? sessionTotal(ctx) : ctx.sessions.size;
}

// One finalized state per session (session-state.js), in the order sessions first appear.
export function indexSessions(events) {
  const sessions = foldSessions(events);
  for (const s of sessions.values()) finalizeSession(s);
  return sessions;
}

function ttffByLaunch(sessions) {
  const first = sessions.filter((s) => isNum(s.ttff) && s.first_launch === true).map((s) => s.ttff);
  const later = sessions.filter((s) => isNum(s.ttff) && s.first_launch === false).map((s) => s.ttff);
  if (!first.length && !later.length) return { ttff_first_launch: null };
  const part = (list) => ({ sessions: list.length, p50: quantile(list, 0.5), slow_pct: pct(list.filter((v) => v > SLOW_START_MS).length, list.length || 1) });
  return { ttff_first_launch: { first: part(first), later: part(later) } };
}

export function sessionSummary(s) {
  return {
    session_id: s.session_id,
    player_id: s.player_id,
    version: s.version,
    env: s.env,
    session_type: s.session_type,
    // A player's session the game's team marked as its own play (testers.js): sent as user, read as tester.
    ...(s.marked_tester ? { marked_tester: true } : {}),
    start: s.start ?? s.first_ts,
    duration_s: round(s.duration_s, 1),
    browser: s.device?.browser ? `${s.device.browser} ${s.device.browser_version || ''}`.trim() : null,
    os: s.device?.os ?? null,
    steam_deck: s.device?.steam_deck === true,
    steam_build: s.device?.steam_build ?? null,
    steam_branch: s.device?.steam_branch ?? null,
    steam_hardware: s.device?.steam_hardware ?? null,
    gpu: s.device?.gpu ?? null,
    gpu_tier: s.device?.gpu_tier ?? null,
    levels: naturalSort([...s.levels]),
    completed: naturalSort([...s.completed]),
    // Levels the player left before they ended (SPEC §2 level_abandon).
    abandoned: naturalSort(Object.keys(s.abandoned || {})),
    deaths: s.deaths,
    errors: s.errors,
    hitches: s.hitches,
    p50: round(s.p50, 1),
    p95: round(s.p95, 1),
    // Its screen's frame budget (the median of its windows') and its frames over 1.15× their own window's budget.
    budget_ms: s.cell ? budgetMedian(s.cell.budgets) : null,
    pct_over_budget: s.cell?.ft.n ? round((s.cell.over / s.cell.ft.n) * 100, 1) : null,
    crashed: s.crashed,
    rage_quit: s.rage_quit,
    rage: s.rage,
    ended: s.ended,
    geometries: s.geo_first != null ? { first: s.geo_first, last: s.geo_last, max: s.geo_max } : null,
    ttff_ms: s.ttff,
    // What held for the session, in the game's words (A6).
    ...(s.props && Object.values(s.props).some(([v]) => v != null) ? { props: Object.fromEntries(Object.entries(s.props).filter(([, [v]]) => v != null).map(([k, [v]]) => [k, v])) } : {}),
    // What the player did, in the game's own events (not the SDKs'): the most sent first.
    events: Object.fromEntries(
      Object.entries(s.ev || {})
        .filter(([name]) => !SDK_EVENTS.has(name))
        .sort((a, b) => b[1].n - a[1].n)
        .slice(0, 6)
        .map(([name, v]) => [name, v.n]),
    ),
  };
}

// ───────────────────────────── overview ─────────────────────────────

export function overview(ctx) {
  if (ctx.daily) return dailyOverview(ctx);
  const sessions = [...ctx.sessions.values()];
  const nb = ctx.buckets.length;
  const series = {
    ts: ctx.buckets,
    sessions: new Array(nb).fill(0),
    players: new Array(nb).fill(0),
    errors: new Array(nb).fill(0),
    hitches: new Array(nb).fill(0),
    deaths: new Array(nb).fill(0),
    p50: new Array(nb).fill(null),
    p95: new Array(nb).fill(null),
    p99: new Array(nb).fill(null),
  };
  const bucketSketch = Array.from({ length: nb }, () => new Sketch());
  const bucketPlayers = Array.from({ length: nb }, () => new Set());
  for (const s of ctx.sessions.values()) for (const m of s.minutes) bucketPlayers[bucketIndex(ctx, m)].add(s.player_id);
  // Buckets are whole minutes, so a rollup minute always lands in one bucket.
  const total = newCell();
  for (const { m, c } of cellsOf(ctx)) {
    const i = bucketIndex(ctx, m);
    series.sessions[i] += c.n.session_start || 0;
    series.errors[i] += c.n.error || 0;
    series.deaths[i] += c.n.death || 0;
    series.hitches[i] += c.hitches;
    mergeSketch(bucketSketch[i], c.ft);
    mergeFrames(total, c);
  }
  for (let i = 0; i < nb; i++) {
    series.players[i] = bucketPlayers[i].size;
    if (bucketSketch[i].n) {
      series.p50[i] = round(bucketSketch[i].quantile(0.5), 2);
      series.p95[i] = round(bucketSketch[i].quantile(0.95), 2);
      series.p99[i] = round(bucketSketch[i].quantile(0.99), 2);
    }
  }
  const all = total.ft;
  const frameSeconds = seconds(total);
  const budget = budgetMedian(total.budgets) ?? 1000 / 60;
  // With no sessions their shares are null (no data): 0% crash-free would say every one crashed.
  const n = sessions.length;
  const rageQuits = sessions.filter((s) => s.rage_quit).length;
  return {
    kpis: {
      sessions: sessions.length,
      players: new Set(sessions.map((s) => s.player_id)).size,
      crash_free_pct: pct(sessions.filter((s) => !s.crashed).length, n),
      error_free_pct: pct(sessions.filter((s) => s.errors === 0).length, n),
      frame_p50: round(all.quantile(0.5), 2),
      frame_p95: round(all.quantile(0.95), 2),
      frame_p99: round(all.quantile(0.99), 2),
      frame_budget_ms: round(budget, 2),
      // The screens players had: the share of frame windows at each budget (1000 / refresh rate, in ms).
      frame_budgets: budgetShares(total.budgets),
      pct_frames_over_budget: all.n ? round((total.over / all.n) * 100, 1) : 0,
      avg_fps: frameSeconds ? round(total.frames / frameSeconds, 1) : null,
      hitches_per_min: frameSeconds ? round(total.hitches / (frameSeconds / 60), 2) : null,
      // Hours played: the time the game was on screen drawing frames (SPEC §4), from every frame window's duration_s.
      hours_played: round(frameSeconds / 3600, 2),
      avg_session_s: meanSeconds(sessions),
      median_session_s: quantile(sessions.map((s) => s.duration_s), 0.5),
      rage_quits: rageQuits,
      rage_quit_pct: pct(rageQuits, n),
      errors: total.n.error || 0,
      deaths: total.n.death || 0,
      synthetic_sessions: sessions.filter((s) => s.session_type === 'synthetic').length,
      simulated_sessions: sessions.filter((s) => s.session_type === 'simulated').length,
      tester_sessions: sessions.filter((s) => s.session_type === 'tester').length,
    },
    series,
    deployments: deployments(ctx),
    top_errors: errorIssues(ctx).filter((i) => !i.resolved).slice(0, 5),
    funnel: funnel(ctx),
  };
}

function deployments(ctx) {
  const first = new Map();
  for (const s of ctx.sessions.values()) {
    const t = s.start ?? s.first_ts;
    if (!first.has(s.version) || t < first.get(s.version)) first.set(s.version, t);
  }
  return [...first.entries()].map(([version, ts]) => ({ version, ts })).sort((a, b) => a.ts - b.ts);
}

// ───────────────────────────── performance ─────────────────────────────

export function performance(ctx, { byProp = null } = {}) {
  if (ctx.daily) return { ...dailyPerformance(ctx), ...(byProp ? { by_prop: { key: byProp, rows: [], why: `Split by a property ${withoutSessions(ctx, "each session's properties")}` } } : {}) };
  const nb = ctx.buckets.length;
  const total = newCell();
  const byLevel = new Map();
  const byVersion = new Map();
  const byTier = new Map();
  const byBrowser = new Map();
  const byGpu = new Map();
  const byPlatform = new Map();
  const byGraphics = new Map();
  const byBranch = new Map();
  const byBuild = new Map();
  const byZone = new Map();
  const byDisplay = new Map();
  const bucketSketch = Array.from({ length: nb }, () => new Sketch());
  const bucketCalls = Array.from({ length: nb }, () => [0, 0]);
  const bucketGeo = Array.from({ length: nb }, () => [0, 0]);
  const bucketHeap = Array.from({ length: nb }, () => [0, 0]);
  const versionBuckets = new Map();

  // A group is a rollup cell plus the sessions that sent frame windows into it.
  const group = (map, key) => {
    let g = map.get(key);
    if (!g) map.set(key, (g = { ...newCell(), key, sessions: new Set() }));
    return g;
  };
  const addPair = (into, pair) => {
    into[0] += pair[0];
    into[1] += pair[1];
  };

  // Frame time, renderer cost and counts per level, version and time bucket come from rollup cells.
  for (const { m, c } of cellsOf(ctx)) {
    mergeFrames(total, c);
    if (!c.fw) continue;
    mergeFrames(group(byLevel, c.level ?? '(menu)'), c);
    mergeFrames(group(byVersion, c.version), c);
    // Zones (decision 6): where the player was in an open world, apart from the level; cells keep them.
    if (c.zone != null) mergeFrames(group(byZone, c.zone), c);
    const i = bucketIndex(ctx, m);
    mergeSketch(bucketSketch[i], c.ft);
    addPair(bucketCalls[i], c.calls);
    addPair(bucketGeo[i], c.geo);
    addPair(bucketHeap[i], c.heap);
    let vb = versionBuckets.get(c.version);
    if (!vb) versionBuckets.set(c.version, (vb = { key: c.version, t0: c.t0, sketches: Array.from({ length: nb }, () => new Sketch()) }));
    if (c.t0 < vb.t0) vb.t0 = c.t0;
    mergeSketch(vb.sketches[i], c.ft);
  }
  // Device breakdowns and session counts come from each session's own frame windows (its device is only
  // known from its session_start), in the order the sessions' first frame windows arrived.
  for (const s of sessionsByFirstWindow(ctx)) {
    const dev = s.device || {};
    // Steam branches and builds only for the sessions that read them from Steamworks; screens for the sessions whose
    // SDK sends a frame budget; graphics settings for the sessions that have one (graphicsOf).
    for (const [map, key] of [[byTier, dev.gpu_tier || 'unknown'], [byBrowser, dev.browser || 'unknown'], [byGpu, dev.gpu || 'unknown'], [byPlatform, platformOf(dev)], [byGraphics, graphicsOf(s)], [byBranch, steamValue(s, 'steam_branch')], [byBuild, steamValue(s, 'steam_build')], [byDisplay, displayOf(s)]]) {
      if (key == null) continue;
      const g = group(map, key);
      mergeFrames(g, s.cell);
      g.sessions.add(s.session_id);
    }
    for (const level of s.fwLevels) group(byLevel, level ?? '(menu)').sessions.add(s.session_id);
    group(byVersion, s.version).sessions.add(s.session_id);
  }

  const all = total.ft;
  const frameSeconds = seconds(total);
  const budget = budgetMedian(total.budgets) ?? 1000 / 60;
  const summarize = (g) => {
    const secs = seconds(g);
    return {
      key: g.key,
      sessions: g.sessions.size,
      frames: g.frames,
      p50: round(g.ft.quantile(0.5), 2),
      p75: round(g.ft.quantile(0.75), 2),
      p95: round(g.ft.quantile(0.95), 2),
      p99: round(g.ft.quantile(0.99), 2),
      pct_over_budget: g.ft.n ? round((g.over / g.ft.n) * 100, 1) : 0,
      hitches: g.hitches,
      hitches_per_min: secs ? round(g.hitches / (secs / 60), 2) : null,
      draw_calls: g.calls[1] ? Math.round(meanOf(g.calls, FIXED.calls)) : null,
      draw_calls_max: g.callsMax || null,
      triangles: g.tris[1] ? Math.round(meanOf(g.tris, FIXED.tris)) : null,
      geometries_max: g.geoMax || null,
      ctx_max: g.ctxMax,
    };
  };

  const sessions = [...ctx.sessions.values()];
  const loadByVersion = {};
  for (const s of sessions) {
    if (s.ttff == null) continue;
    slot(loadByVersion, s.version, () => []).push(s.ttff);
  }

  return {
    kpis: {
      frame_p50: round(all.quantile(0.5), 2),
      frame_p75: round(all.quantile(0.75), 2),
      frame_p95: round(all.quantile(0.95), 2),
      frame_p99: round(all.quantile(0.99), 2),
      frame_budget_ms: round(budget, 2),
      pct_frames_over_budget: all.n ? round((total.over / all.n) * 100, 1) : 0,
      hitches: total.hitches,
      hitches_per_min: frameSeconds ? round(total.hitches / (frameSeconds / 60), 2) : null,
      frozen_frames: total.frozen,
      draw_calls: total.calls[1] ? Math.round(meanOf(total.calls, FIXED.calls)) : null,
      render_cpu_ms: total.render[1] ? round(meanOf(total.render, FIXED.render), 2) : null,
      ttff_p50: quantile(sessions.map((s) => s.ttff).filter(isNum), 0.5),
      ttff_p95: quantile(sessions.map((s) => s.ttff).filter(isNum), 0.95),
      ttff_slow_pct: pct(sessions.filter((s) => isNum(s.ttff) && s.ttff > SLOW_START_MS).length, sessions.filter((s) => isNum(s.ttff)).length),
      // The first launch of a version on a device starts cold (empty shader and file caches); engine SDKs say which
      // launches were first. Null where no session said.
      ...ttffByLaunch(sessions),
      ttp_p50: quantile(sessions.map((s) => s.ttp).filter(isNum), 0.5),
    },
    distribution: {
      edges: DIST_EDGES,
      counts: all.histogram(DIST_EDGES),
    },
    series: {
      ts: ctx.buckets,
      p50: bucketSketch.map((s) => (s.n ? round(s.quantile(0.5), 2) : null)),
      p95: bucketSketch.map((s) => (s.n ? round(s.quantile(0.95), 2) : null)),
      p99: bucketSketch.map((s) => (s.n ? round(s.quantile(0.99), 2) : null)),
      draw_calls: bucketCalls.map((p) => (p[1] ? Math.round(meanOf(p, FIXED.calls)) : null)),
      geometries: bucketGeo.map((p) => (p[1] ? Math.round(meanOf(p, FIXED.geo)) : null)),
      heap_mb: bucketHeap.map((p) => (p[1] ? round(meanOf(p, FIXED.heap), 1) : null)),
      p95_by_version: Object.fromEntries(inFirstSeenOrder(versionBuckets).map((vb) => [vb.key, vb.sketches.map((s) => (s.n ? round(s.quantile(0.95), 2) : null))])),
    },
    by_level: naturalSortBy([...byLevel.values()].map(summarize), 'key'),
    by_version: inFirstSeenOrder(byVersion).map(summarize),
    // Each tier with its screens (frame_budgets: the share of its frame windows at each budget), which the low-tier gap
    // finding compares.
    by_gpu_tier: [...byTier.values()].map((g) => ({ ...summarize(g), frame_budgets: budgetShares(g.budgets) })).sort((a, b) => tierRank(a.key) - tierRank(b.key)),
    by_browser: [...byBrowser.values()].map(summarize).sort((a, b) => b.frames - a.frames),
    by_gpu: [...byGpu.values()].map(summarize).sort((a, b) => b.sessions - a.sessions).slice(0, 10),
    by_platform: [...byPlatform.values()].map(summarize).sort((a, b) => b.sessions - a.sessions),
    by_graphics: graphicsRows([...byGraphics.values()].map(summarize)),
    by_steam_branch: [...byBranch.values()].map(summarize).sort((a, b) => b.sessions - a.sessions),
    by_steam_build: [...byBuild.values()].map(summarize).sort((a, b) => Number(a.key) - Number(b.key)),
    by_display: displayRows([...byDisplay.values()].map((g) => [summarize(g), g.fw])),
    // Each zone with its time (zones.js): share of play time, the sessions that went there and their median time in it.
    ...(byZone.size ? { by_zone: withZoneTime(ctx, naturalSortBy([...byZone.values()].map(summarize), 'key')) } : {}),
    hitch_causes: { ...mergedFacts(ctx).hc },
    hitch_context: hitchContext(ctx),
    hitches: recentHitches(ctx).map((h) => ({
      ts: h.ts,
      session_id: h.session_id,
      version: h.version,
      level: h.level,
      ...(h.zone ? { zone: h.zone } : {}),
      duration_ms: h.duration_ms,
      causes: h.causes,
      loaf: h.loaf,
      draw_calls: h.draw_calls,
      ctx: h.ctx,
      recent: h.recent,
    })),
    memory: memoryGrowth(sessions),
    texture_growth: textureGrowth(sessions),
    node_growth: nodeGrowth(sessions),
    load: Object.fromEntries(Object.entries(loadByVersion).map(([v, arr]) => [v, { p50: quantile(arr, 0.5), p95: quantile(arr, 0.95), n: arr.length }])),
    ...(byProp ? { by_prop: { key: byProp, rows: propRows(ctx, byProp, summarize) } } : {}),
    // Network quality (A8): ping, loss and disconnects, by level, version, platform and kind of connection.
    ...(networkView(ctx) ? { network: networkView(ctx, byProp) } : {}),
  };
}

// Frame time, hitches and crash-free sessions per value of a property (performance `by_prop`, A6): frames from each
// session's own frame windows, crash-free from every session with the value. The most sessions first.
function propRows(ctx, key, summarize) {
  const { of } = propertySplit(ctx, key);
  const groups = new Map();
  const group = (v) => groups.get(v) ?? groups.set(v, { ...newCell(), key: v, sessions: new Set(), all: 0, crashed: 0 }).get(v);
  for (const s of ctx.sessions.values()) {
    const g = group(of(s));
    g.all++;
    if (s.crashed) g.crashed++;
    if (!s.cell.fw) continue;
    mergeFrames(g, s.cell);
    g.sessions.add(s.session_id);
  }
  return [...groups.values()].map((g) => ({ ...summarize(g), all_sessions: g.all, crash_free_pct: pct(g.all - g.crashed, g.all) })).sort((a, b) => b.all_sessions - a.all_sessions || (a.key < b.key ? -1 : 1));
}

// A session's screen ("120 Hz"): its refresh rate, from the median of its windows' frame budgets (the SDKs measure
// it and round it to a usual rate), or null for a session whose SDK sends no budget. by_display groups by it.
export function displayOf(s) {
  const budget = budgetMedian(s.cell.budgets);
  return budget ? `${Math.round(1000 / budget)} Hz` : null;
}

// by_display rows from [summarized group, its frame windows]: each refresh rate with its frame budget and its share of
// the frame windows, the fastest screen first. A game played on 120 Hz and 60 Hz phones reads each apart.
export function displayRows(list) {
  const windows = list.reduce((n, [, fw]) => n + fw, 0);
  return list
    .map(([row, fw]) => {
      const hz = parseInt(row.key, 10);
      return { ...row, hz, budget_ms: round(1000 / hz, 2), windows_pct: pct(fw, windows) };
    })
    .sort((a, b) => b.hz - a.hz);
}

// Groups in the order their first frame window arrived, as iterating the raw events would give them.
function inFirstSeenOrder(map) {
  return [...map.values()].sort((a, b) => (a.t0 ?? Infinity) - (b.t0 ?? Infinity) || String(a.key).localeCompare(String(b.key)));
}

// Sessions that sent frame windows, in the order their first window arrived.
function sessionsByFirstWindow(ctx) {
  return [...ctx.sessions.values()].filter((s) => s.cell.fw).sort((a, b) => a.cell.t0 - b.cell.t0);
}

// The last 100 hitches of the range, newest first. Without raw events the store fetches them (ctx.drill).
function recentHitches(ctx) {
  if (ctx.drill?.hitches) return ctx.drill.hitches;
  return ctx.events.filter((e) => e.type === 'hitch').slice(-100).reverse();
}

// For each numeric context gauge, compare its value in frames that hitched vs frames that didn't.
function hitchContext(ctx) {
  const f = mergedFacts(ctx);
  const out = [];
  for (const k of keysBySeen(f.wk)) {
    const during = own(f.hg, k);
    if (!valueCount(during)) continue;
    const calm = own(f.wc, k);
    out.push({ key: k, median_during_hitch: round(valueQuantile(during, 0.5), 2), median_otherwise: valueCount(calm) ? round(valueQuantile(calm, 0.5), 2) : null, samples: valueCount(during) });
  }
  return { gauges: out, preceding_events: eventLift(ctx) };
}

// Which events show up right before hitches more often than chance? Frequent events (a pickup
// every second) appear before almost every hitch, so rank by lift over their base rate instead of raw share.
// A hitch's recent events can come from before its level started (the menu choice that launched it), and such an
// event is barely counted on the level: below LIFT_MIN_EVENTS there, its base rate is the whole game's instead,
// or the floor would make its lift share × 1000. Fewer than LIFT_MIN_HITCHES hitches naming it is chance.
const LIFT_MIN_EVENTS = 5;
const LIFT_MIN_HITCHES = 5;
export function eventLift(ctx, level = undefined, windowS = 1.5) {
  const hitches = hitchCount(ctx, level);
  if (!hitches) return [];
  const f = mergedFacts(ctx, level);
  const all = mergedFacts(ctx);
  let fixedSeconds = 0;
  let allFixedSeconds = 0;
  for (const { c } of cellsOf(ctx)) {
    allFixedSeconds += c.sec;
    if (level === undefined || c.level === level) fixedSeconds += c.sec;
  }
  const inHitch = {};
  for (const name of keysBySeen(f.hn)) inHitch[name] = f.hr[name];
  return Object.entries(inHitch)
    .filter(([, n]) => n >= LIFT_MIN_HITCHES)
    .map(([event, n]) => {
      const share = n / hitches;
      const local = Object.hasOwn(f.cr, event) ? f.cr[event] : 0;
      const [count, fixed] = local >= LIFT_MIN_EVENTS ? [local, fixedSeconds] : [Object.hasOwn(all.cr, event) ? all.cr[event] : 0, allFixedSeconds];
      // A game with more than HITCH_NAMES breadcrumb names keeps only the first: one left out has no count, not a count
      // of 0, and a base rate of 0 would make its lift 1,000x.
      if (!count && Object.keys(all.cr).length >= HITCH_NAMES) return null;
      const rate = fixed ? count / (fixed / FIXED.sec) : 0;
      const base = Math.min(0.99, Math.max(1e-3, 1 - Math.exp(-rate * windowS)));
      return { event, share: round(share, 3), base_rate: round(base, 3), lift: round(share / base, 1) };
    })
    .filter((x) => x && x.share >= 0.15)
    .sort((a, b) => b.lift - a.lift)
    .slice(0, 6);
}

// Hitch events in the context, or on one level (from the rollup cells' event counts).
export function hitchCount(ctx, level = undefined) {
  let n = 0;
  for (const { c } of cellsOf(ctx)) if (level === undefined || c.level === level) n += c.n.hitch || 0;
  return n;
}

// Renderer textures (three.js) or texture keys (Phaser) per level load, per version: like geometries, a
// count that keeps rising with every level is something made and never disposed.
function textureGrowth(sessions) {
  const byVersion = {};
  for (const s of sessions) {
    if (s.tex_first == null || s.level_loads < 2) continue;
    slot(byVersion, s.version, () => []).push({ growth: (s.tex_last - s.tex_first) / Math.max(1, s.level_loads - 1), first: s.tex_first, last: s.tex_last });
  }
  return Object.fromEntries(
    Object.entries(byVersion).map(([v, arr]) => [
      v,
      {
        sessions: arr.length,
        textures_growth_per_level_load: quantile(arr.map((a) => a.growth), 0.5),
        median_first: quantile(arr.map((a) => a.first), 0.5),
        median_last: quantile(arr.map((a) => a.last), 0.5),
      },
    ]),
  );
}

// Context gauges (setContext) per key: how many sessions followed it long enough to judge, how many saw it
// keep climbing (session-state.js gauge_climbs), and where those started and ended. A gauge that keeps
// climbing in most sessions is a leak in the game's own words, whether or not it has slowed frames yet.
export function gaugeClimbs(ctx) {
  if (ctx.daily) return dailyGaugeClimbs(ctx);
  const by = new Map();
  const get = (k) => {
    if (!by.has(k)) by.set(k, { n: 0, f: [], l: [] });
    return by.get(k);
  };
  for (const s of ctx.sessions.values()) {
    for (const k of s.gauge_seen || []) get(k).n++;
    for (const [k, c] of Object.entries(s.gauge_climbs || {})) {
      get(k).f.push(c.first);
      get(k).l.push(c.last);
    }
  }
  return [...by].map(([key, g]) => ({ key, sessions: g.n, climbing: g.l.length, median_first: quantile(g.f, 0.5), median_last: quantile(g.l, 0.5) }));
}

function memoryGrowth(sessions) {
  const byVersion = {};
  for (const s of sessions) {
    if (s.geo_first == null || s.level_loads < 2) continue;
    const growthPerLoad = (s.geo_last - s.geo_first) / Math.max(1, s.level_loads - 1);
    slot(byVersion, s.version, () => []).push({ growthPerLoad, first: s.geo_first, last: s.geo_last, loads: s.level_loads });
  }
  return Object.fromEntries(
    Object.entries(byVersion).map(([v, arr]) => [
      v,
      {
        sessions: arr.length,
        geometries_growth_per_level_load: quantile(arr.map((a) => a.growthPerLoad), 0.5),
        median_first: quantile(arr.map((a) => a.first), 0.5),
        median_last: quantile(arr.map((a) => a.last), 0.5),
      },
    ]),
  );
}

// Godot's leak watch: scene-tree counts per level load. Orphan nodes (taken out of the tree and never
// freed) should stay flat, so steady growth is a leak; `nodes` shows whether the live tree grows too.
function nodeGrowth(sessions) {
  const byVersion = {};
  for (const s of sessions) {
    const orphans = s.node_counts.orphan_nodes;
    if (!orphans || s.level_loads < 2) continue;
    const loads = s.level_loads - 1;
    const nodes = s.node_counts.nodes;
    slot(byVersion, s.version, () => []).push({ orphans, nodes, orphanGrowth: (orphans.last - orphans.first) / loads, nodeGrowth: nodes ? (nodes.last - nodes.first) / loads : null });
  }
  return Object.fromEntries(
    Object.entries(byVersion).map(([v, arr]) => [
      v,
      {
        sessions: arr.length,
        orphan_nodes_growth_per_level_load: quantile(arr.map((a) => a.orphanGrowth), 0.5),
        orphan_nodes_median_first: quantile(arr.map((a) => a.orphans.first), 0.5),
        orphan_nodes_median_last: quantile(arr.map((a) => a.orphans.last), 0.5),
        nodes_growth_per_level_load: quantile(arr.map((a) => a.nodeGrowth), 0.5),
        nodes_median_first: quantile(arr.map((a) => a.nodes?.first), 0.5),
        nodes_median_last: quantile(arr.map((a) => a.nodes?.last), 0.5),
      },
    ]),
  );
}

// ───────────────────────────── errors ─────────────────────────────

// ctx.symbolicate (sourcemaps.js prepare): the original location and stack of a minified web build's issue.
export function errorIssues(ctx) {
  return errorList(ctx).map((i) => ({ ...(ctx.symbolicate ? ctx.symbolicate(i) : i), breadcrumbs: breadcrumbs(ctx, i.sample_session, i.sample_ts) }));
}

// Issues by fingerprint (one whose function a compiler numbers by issue-ids.js, with the IDs its errors came with as
// `fingerprints`), most sessions first, without breadcrumbs (a store fetches those for the
// samples listed here when it has no raw events). With ctx.resolved (resolved.js), each resolved issue is marked
// `resolved` or `came_back`, the ones back first and the resolved last. With ctx.playerErrors (errorFacts of the same
// range's players: session type user, on prod when the game has it), a resolved issue comes back only when players hit
// it again, and one no player hit says so: `no_players`, its sessions by kind when their IDs are kept (up to 31 days).
export function errorList(ctx) {
  const players = ctx.playerErrors;
  const errors = {};
  const series = new Map();
  const totalSessions = sessionCount(ctx) || 1;
  const nb = ctx.buckets.length;
  for (const { m, c } of factsOf(ctx)) {
    mergeErrors(errors, c.er);
    for (const [key, x] of Object.entries(c.er)) {
      if (!series.has(key)) series.set(key, new Array(nb).fill(0));
      series.get(key)[bucketIndex(ctx, m)] += x.n;
    }
  }
  if (ctx.daily) approximate(ctx, 'error_sessions', Object.values(errors).some((x) => x.sessions.approx || x.players.approx));
  // In the order each issue first occurred, as the raw events would list them.
  const issues = byIssue(errors);
  const resolved = ctx.resolved?.entries?.length ? resolvedIndex(ctx.resolved.entries, issues) : null;
  const list = Object.entries(issues)
    .map(([key, x]) => ({ x, series: x.ids ? sumSeries(Object.keys(x.ids).map((id) => series.get(JSON.stringify(id)))) : series.get(key), px: players ? (players[key] ?? null) : undefined }))
    .sort((a, b) => a.x.first.ts - b.x.first.ts)
    .map(({ x, series, px }) => {
      const e = x.first;
      const sessions = idCount(x.sessions);
      const issue = {
        fingerprint: x.fp,
        ...(x.ids ? { fingerprints: Object.keys(x.ids).sort(), [BUILDS]: x.ids } : {}),
        kind: e.kind,
        message: textOf(e.message) || '(no message)',
        location: e.fn || e.source ? `${e.fn || '<anonymous>'} (${e.source || '?'}:${e.line ?? '?'})` : null,
        source: e.source,
        line: e.line,
        fn: e.fn,
        stack: e.stack == null ? e.stack : textOf(e.stack),
        count: x.n,
        sessions,
        players: idCount(x.players),
        versions: Object.entries(x.versions)
          .sort((a, b) => a[1] - b[1])
          .map(([v]) => v),
        levels: naturalSort(Object.keys(x.levels)),
        first_seen: e.ts,
        last_seen: x.last,
        first_version: e.version,
        sample_session: e.session_id,
        sample_ts: e.ts,
        series,
        sessions_pct: pct(sessions, totalSessions),
        fatal: FATAL_KINDS.has(e.kind),
        ...(px === null ? { no_players: testKinds(ctx, x.sessions) } : {}),
      };
      return resolved ? Object.assign(issue, resolvedMarks(x, issue, resolved, { seen: ctx.versionsFirstSeen, share: ctx.resolved.share, players: px })) : issue;
    });
  list.sort((a, b) => b.sessions - a.sessions || b.count - a.count);
  return resolved ? resolvedOrder(list) : list;
}

// The error facts of a context, by fingerprint key: what errorList reads, for ctx.playerErrors.
export function errorFacts(ctx) {
  const errors = {};
  for (const { c } of factsOf(ctx)) mergeErrors(errors, c.er);
  return byIssue(errors);
}

const sumSeries = (list) => list[0].map((_, i) => list.reduce((n, s) => n + s[i], 0));

// The same context's errors as its players hit them (session type user, on `env` when given), from what it already
// read: each minute's error facts keep only players' sessions, and drop an error none of them hit in that minute. Its
// errorList and errorFacts answer as a players-only read would, to the minute, with no second read: the alerts check
// can't read raw events, which session-type filters otherwise need on Glitchless Cloud. A minute that mixed players and
// test sessions counts the players' share of its occurrences. null when the facts keep no session IDs (day rollups).
export function playersView(ctx, env = null) {
  const player = (id) => {
    const s = ctx.sessions.get(id);
    return s?.session_type === 'user' && (!env || s.env === env);
  };
  const facts = [];
  for (const { m, c } of factsOf(ctx)) {
    const er = {};
    for (const [key, x] of Object.entries(c.er)) {
      if (!x.sessions || typeof x.sessions.count === 'function') return null;
      const all = Object.keys(x.sessions);
      const ids = all.filter(player);
      if (!ids.length) continue;
      const players = Object.fromEntries(ids.map((id) => [ctx.sessions.get(id).player_id, 1]));
      er[key] = ids.length === all.length ? x : { ...x, n: Math.max(ids.length, Math.round((x.n * ids.length) / all.length)), sessions: Object.fromEntries(ids.map((id) => [id, 1])), players };
    }
    facts.push({ m, c: { er } });
  }
  const sessions = new Map([...ctx.sessions].filter(([id]) => player(id)));
  return { ...ctx, sessions, facts, merged: undefined, playerErrors: undefined };
}

// An error's message or stack as text: intake takes one that is missing or isn't text.
function textOf(v) {
  return typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v).slice(0, 4000);
}

// An issue no player hit: its sessions by kind (synthetic: bots, playtests and store test phones; tester; simulated;
// dev_builds: a player's session type on another env), or {} when the range keeps no IDs.
function testKinds(ctx, ids) {
  const out = {};
  if (!ids || typeof ids.count === 'function') return out;
  for (const id of Object.keys(ids)) {
    const type = ctx.sessions.get(id)?.session_type;
    if (!type) continue;
    const kind = type === 'user' ? 'dev_builds' : type;
    bump(out, kind);
  }
  return out;
}

// The six game events a session sent up to `ts` (not frames, positions, errors, maps or loads).
function breadcrumbs(ctx, sessionId, ts) {
  if (ctx.drill?.crumbs) return ctx.drill.crumbs.get(crumbKey(sessionId, ts)) ?? [];
  return crumbsOf(ctx.events, sessionId, ts);
}

export function crumbsOf(events, sessionId, ts) {
  const out = [];
  for (const e of events) {
    if (e.session_id !== sessionId || e.ts > ts) continue;
    if (['frame_window', 'pos', 'error', 'map', 'load', 'server_window', 'props'].includes(e.type)) continue;
    if (e.type === 'session_end' && e.ts === ts) continue; // the end a crash brought, sent with it at its time
    out.push({ ts: e.ts, type: e.type, name: e.type === 'counts' ? countsLine(e) : e.type === 'disconnect' ? e.reason : e.name || e.cause || null, level: e.level });
  }
  return out.slice(-6);
}

// A window's counters in one breadcrumb: "kill ×37, gold ×52", the most counted first.
export function countsLine(e) {
  const by = new Map();
  for (const c of e.counts || []) by.set(c.name, (by.get(c.name) || 0) + c.n);
  return (
    [...by]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, n]) => `${name} ×${n}`)
      .join(', ') || null
  );
}

export function crumbKey(sessionId, ts) {
  return `${sessionId}\n${ts}`;
}

// ───────────────────────────── players / design ─────────────────────────────

export function funnel(ctx) {
  if (ctx.daily) return dailyFunnel(ctx);
  const levels = new Map();
  const get = (l) => {
    let v = levels.get(l);
    if (!v) levels.set(l, (v = { level: l, sessions_started: new Set(), sessions_completed: new Set(), players: new Set(), attempts: 0, completes: 0, fails: 0, deaths: 0, abandons: 0, abandoned: 0, disconnects: 0, durations: [], causes: {}, rage_quits: 0 }));
    return v;
  };
  const durations = [];
  for (const s of ctx.sessions.values()) {
    const ended = new Set(); // levels this session completed, failed or died on
    for (const { ts, k: kind, level, cause, d: duration } of s.marks) {
      if (!level) continue;
      const l = get(level);
      if (kind === MARK.start) {
        l.sessions_started.add(s.session_id);
        l.players.add(s.player_id);
        l.attempts++;
      } else if (kind === MARK.complete) {
        l.sessions_completed.add(s.session_id);
        l.completes++;
        ended.add(level);
        if (isNum(duration)) durations.push([ts, l, duration]);
      } else if (kind === MARK.fail) {
        l.fails++;
        ended.add(level);
      } else if (kind === MARK.death) {
        l.deaths++;
        bump(l.causes, cause);
        ended.add(level);
      }
    }
    for (const [level, n] of Object.entries(s.abandoned || {})) {
      const l = get(level);
      l.abandons += n;
      if (!ended.has(level)) l.abandoned++;
    }
    // Attempts a disconnect ended (A8): abandons, never fails.
    for (const [level, n] of Object.entries(s.dropped || {})) get(level).disconnects += n;
  }
  // Averaged in time order across sessions, as the raw events come.
  for (const [, l, d] of durations.sort((a, b) => a[0] - b[0])) l.durations.push(d);
  for (const s of ctx.sessions.values()) if (s.rage_quit && s.rage?.level) get(s.rage.level).rage_quits++;
  return naturalSortBy(
    [...levels.values()].map((l) => ({
      level: l.level,
      sessions: l.sessions_started.size,
      players: l.players.size,
      completed: l.sessions_completed.size,
      completion_pct: pct(l.sessions_completed.size, l.sessions_started.size || 1),
      attempts: l.attempts,
      deaths: l.deaths,
      deaths_per_session: l.sessions_started.size ? round(l.deaths / l.sessions_started.size, 2) : null,
      fails: l.fails,
      abandons: l.abandons,
      abandoned: l.abandoned,
      disconnects: l.disconnects,
      avg_complete_s: l.durations.length ? round(l.durations.reduce((a, d) => a + Math.round(d * FIXED.sec), 0) / FIXED.sec / l.durations.length, 1) : null,
      // Clear times: half of the completed attempts took under p50, and 1 in 10 over p90 (as day rollups' quantile maps give them).
      p50_complete_s: l.durations.length ? round(quantile(l.durations.map((d) => Math.round(d * 100) / 100), 0.5), 1) : null,
      p90_complete_s: l.durations.length ? round(quantile(l.durations.map((d) => Math.round(d * 100) / 100), 0.9), 1) : null,
      death_causes: l.causes,
      rage_quits: l.rage_quits,
      rage_quit_pct: pct(l.rage_quits, l.sessions_started.size || 1),
    })),
    'level',
  );
}

// `byProp`: retention per value of a session property too (A6: D7 by spender band).
export function players(ctx, { byProp = null } = {}) {
  if (ctx.daily) return { ...dailyPlayers(ctx), ...(byProp ? { retention: retention(ctx, { by: byProp }) } : {}) };
  const sessions = [...ctx.sessions.values()];
  const byPlayer = new Map();
  for (const s of sessions) {
    let p = byPlayer.get(s.player_id);
    if (!p) byPlayer.set(s.player_id, (p = { sessions: 0, days: new Set() }));
    p.sessions++;
    p.days.add(new Date(s.start ?? s.first_ts).toISOString().slice(0, 10));
  }
  const lengthEdges = [0, 30, 60, 120, 300, 600, 1200, Infinity];
  const lengthLabels = ['<30s', '30s–1m', '1–2m', '2–5m', '5–10m', '10–20m', '20m+'];
  const lengths = new Array(lengthLabels.length).fill(0);
  for (const s of sessions) {
    const i = lengthEdges.findIndex((edge, k) => s.duration_s >= edge && s.duration_s < lengthEdges[k + 1]);
    if (i >= 0) lengths[i]++;
  }
  const causes = {};
  for (const d of deathsOf(ctx)) bump(causes, d.cause);
  const raged = sessions.filter((s) => s.rage_quit).sort((a, b) => b.last_ts - a.last_ts);
  // The page lists the latest 50; kpis.rage_quits counts them all.
  const rageQuits = raged.slice(0, 50).map((s) => ({ session_id: s.session_id, version: s.version, ts: s.end ?? s.last_ts, ...s.rage }));
  // Rage inputs (one key mashed), the latest first, each with its level, time and, when the game sends positions, place.
  const rageInputs = sessions
    .flatMap((s) => rageInputsOf(s).map((r) => rageInputRow(s, r)))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, RAGE_INPUT_ROWS);
  return {
    kpis: {
      players: byPlayer.size,
      sessions: sessions.length,
      sessions_per_player: byPlayer.size ? round(sessions.length / byPlayer.size, 2) : null,
      returning_players_pct: pct([...byPlayer.values()].filter((p) => p.days.size > 1).length, byPlayer.size || 1),
      avg_session_s: meanSeconds(sessions),
      median_session_s: quantile(sessions.map((s) => s.duration_s), 0.5),
      rage_quits: raged.length,
      rage_quit_pct: pct(raged.length, sessions.length),
      rage_inputs: sessions.reduce((a, s) => a + s.rage_inputs, 0),
      game_completion_pct: null,
    },
    funnel: funnel(ctx),
    session_length: { labels: lengthLabels, counts: lengths },
    death_causes: causes,
    rage_quits: rageQuits,
    rage_inputs: rageInputs,
    retention: retention(ctx, { by: byProp }),
  };
}

// The players page and query list the latest 50 rage inputs (daily.js keeps as many per day).
export const RAGE_INPUT_ROWS = 50;

// One rage input as the players query lists it: { session_id, version, ts, level, key, presses, x?, y?, z? }.
export function rageInputRow(s, r) {
  return { session_id: s.session_id, version: s.version, ts: r.ts, level: r.level ?? null, key: r.key ?? null, presses: r.n ?? null, ...(r.pt != null ? { x: r.x, y: r.y, z: r.z } : {}) };
}

// ───────────────────────────── retention ─────────────────────────────

// Returning players by first-seen day (SPEC §3, players.retention): of the players first seen on a day (a cohort),
// the share that played again on the 1st, 7th and 30th day after it, in UTC days (D1 is the next day). Only players
// with an ID count, from install or full mode: an anonymous session is filed under its own ID and never returns.
// Who is new comes from the store's first-seen index (ctx.cohorts: UTC day → ids first seen that day, over all the
// store keeps); without one, a player is new on the first day the range has them. A player belongs to a cohort when
// a session of theirs in this selection (env, version) started on that day, as daily.js counts sessions on the day
// they started. A cohort is a whole day of the range, and its Dn is null until day n has ended inside the range.
export const RETENTION_DAYS = [1, 7, 30];
const DAY_MS = 86_400_000;

// `by` (a property, A6): the same per value, each player in the value of the first session they started on their
// first-seen day (`by: { key, rows: [{ value, new_players, d1, d7, d30, returned }] }`), over 31 days or less.
export function retention(ctx, { by = null } = {}) {
  if (ctx.daily) return { ...dailyRetention(ctx), ...(by ? { by: { key: by, rows: [], why: `Retention by a property ${withoutSessions(ctx, "each session's properties")}` } } : {}) };
  const players = new Map(); // id → { started: days its sessions started on, active: days it played on, value: day → [start, property value] }
  let withId = 0;
  const of = by ? propertySplit(ctx, by).of : null;
  for (const s of ctx.sessions.values()) {
    if (!hasPlayerId(s)) continue;
    withId++;
    let p = players.get(s.player_id);
    if (!p) players.set(s.player_id, (p = { started: new Set(), active: new Set(), value: new Map() }));
    const start = s.start ?? s.first_ts;
    const day = utcDay(start);
    p.started.add(day);
    if (of && !(p.value.get(day)?.[0] <= start)) p.value.set(day, [start, of(s)]);
    for (const m of s.minutes) p.active.add(utcDay(m));
  }
  const firstDay = new Map();
  for (const [day, ids] of ctx.cohorts || []) for (const id of ids) firstDay.set(id, day);
  const cohorts = new Map();
  const byValue = new Map(); // value → day → cohort
  const cohortOf = (map, day) => map.get(day) ?? map.set(day, { players: 0, returned: RETENTION_DAYS.map(() => 0) }).get(day);
  for (const [id, p] of players) {
    const day = ctx.cohorts ? firstDay.get(id) : Math.min(...p.started);
    if (day == null || !p.started.has(day)) continue; // first seen before the range, or not in this selection that day
    const cs = [cohortOf(cohorts, day)];
    if (of) {
      const v = p.value.get(day)[1];
      cs.push(cohortOf(byValue.get(v) ?? byValue.set(v, new Map()).get(v), day));
    }
    for (const c of cs) {
      c.players++;
      RETENTION_DAYS.forEach((n, i) => p.active.has(day + n * DAY_MS) && c.returned[i]++);
    }
  }
  const answer = retentionAnswer(ctx, { sessions: ctx.sessions.size, withId, cohorts, firstSeen: ctx.cohorts ? 'index' : 'range' });
  if (!by) return answer;
  const rows = [...byValue].map(([value, days]) => {
    const r = retentionAnswer(ctx, { sessions: ctx.sessions.size, withId, cohorts: days, firstSeen: answer.first_seen });
    return { value, new_players: r.new_players, d1: r.d1, d7: r.d7, d30: r.d30 };
  });
  return { ...answer, by: { key: by, rows: rows.filter((r) => r.new_players).sort((a, b) => b.new_players - a.new_players || (a.value < b.value ? -1 : 1)) } };
}

// Whether a session's player has an ID of their own (install or full mode): ingest files an anonymous session under
// its session ID.
export function hasPlayerId(s) {
  return s.player_id != null && s.player_id !== s.session_id;
}

// Whether every players count of a context is a count of sessions: none of its sessions sent a player ID (a game in
// anonymous mode), so each one was filed under its own session ID.
export function playersAreSessions(ctx) {
  if (ctx.daily) return !!ctx.daily.all?.n && !ctx.daily.all.id;
  return ctx.sessions.size > 0 && ![...ctx.sessions.values()].some(hasPlayerId);
}

export function utcDay(ts) {
  return Math.floor(ts / DAY_MS) * DAY_MS;
}

// The answer, from cohorts (day → { players, returned: one count per RETENTION_DAYS }) of either path. status says
// why there is nothing to show: 'anonymous' when no session in the range has a player ID.
export function retentionAnswer(ctx, { sessions, withId, cohorts, firstSeen }) {
  const end = ctx.to + 1;
  const rows = [...cohorts]
    .filter(([day]) => day >= ctx.from && day < end)
    .sort((a, b) => a[0] - b[0])
    .map(([day, c]) => {
      const row = { day: new Date(day).toISOString().slice(0, 10), players: c.players };
      const returned = {};
      RETENTION_DAYS.forEach((n, i) => {
        const ended = day + (n + 1) * DAY_MS <= end;
        row[`d${n}`] = ended ? pct(c.returned[i], c.players) : null;
        returned[`d${n}`] = ended ? c.returned[i] : null;
      });
      return { ...row, returned };
    });
  const overall = {};
  for (const n of RETENTION_DAYS) {
    const done = rows.filter((r) => r.returned[`d${n}`] != null);
    overall[`d${n}`] = pct(
      done.reduce((a, r) => a + r.returned[`d${n}`], 0),
      done.reduce((a, r) => a + r.players, 0),
    );
  }
  return {
    status: !sessions ? 'empty' : !withId ? 'anonymous' : 'ok',
    id_sessions_pct: pct(withId, sessions),
    new_players: rows.reduce((a, r) => a + r.players, 0),
    ...overall,
    cohorts: rows,
    first_seen: firstSeen,
  };
}

// ───────────────────────────── custom events ─────────────────────────────

// Custom events the SDKs send by themselves, as opposed to the game's own (`track()`).
export const SDK_EVENTS = new Set(['rage_input', 'screen_change', 'app_resume', 'webgl_context_restored', 'webgpu_device_restored', 'annotation']);

// Every custom event of the context, indexed once per query: per name its count and series (rollup cells,
// exact), the sessions and players that sent it (session states), and per attribute value its count and
// series (cells) and sessions (session states). Numeric attributes also keep a sum for their average.
export function eventIndex(ctx) {
  if (ctx.evIndex) return ctx.evIndex;
  if (ctx.daily) return (ctx.evIndex = dailyEventIndex(ctx));
  const nb = ctx.buckets.length;
  const names = new Map();
  const get = (n) => {
    let e = names.get(n);
    if (!e) names.set(n, (e = { name: n, count: 0, counted: 0, sessions: 0, players: new Set(), series: new Array(nb).fill(0), attrs: new Map() }));
    return e;
  };
  const attrOf = (e, key) => {
    let a = e.attrs.get(key);
    if (!a) e.attrs.set(key, (a = { key, values: new Map(), sum: 0, n: 0 }));
    return a;
  };
  const valueOf = (a, value) => {
    let x = a.values.get(value);
    if (!x) a.values.set(value, (x = { value, count: 0, sessions: 0, series: new Array(nb).fill(0) }));
    return x;
  };
  for (const { m, c } of cellsOf(ctx)) {
    const i = bucketIndex(ctx, m);
    for (const [n, k] of Object.entries(c.ev || {})) {
      const e = get(n);
      e.count += k;
      e.series[i] += k;
    }
    // Events that came from counters (A5): a name sent with count() reads like any event, and says so.
    for (const [n, k] of Object.entries(c.evk || {})) get(n).counted += k;
    for (const [k, count] of Object.entries(c.evv || {})) {
      const { name, key, value } = splitAttrKey(k);
      if (!key) continue; // OTHER: past the cell's cap
      const x = valueOf(attrOf(get(name), key), value);
      x.count += count;
      x.series[i] += count;
    }
    // A list's elements are its values: each counts the events whose list has it (SPEC §2 custom).
    for (const [k, count] of Object.entries(c.evl || {})) {
      const { name, key, value } = splitAttrKey(k);
      if (!key) continue;
      const a = attrOf(get(name), key);
      a.list = true;
      const x = valueOf(a, value);
      x.count += count;
      x.series[i] += count;
    }
  }
  for (const s of ctx.sessions.values()) {
    for (const [n, v] of Object.entries(s.ev || {})) {
      const e = get(n);
      e.sessions++;
      e.players.add(s.player_id);
      for (const [key, t] of Object.entries(v.a)) {
        const a = attrOf(e, key);
        for (const value of Object.keys(t.v)) valueOf(a, value).sessions++;
        if (t.c) {
          a.sum += t.s;
          a.n += t.c;
        }
      }
    }
  }
  return (ctx.evIndex = names);
}

// How many events match a filter ({ name, key, value }, as parseFunnel gives): with a value but no key,
// the first attribute that has that value counts. A list counts the events that contain the value; one that
// must contain several at once ("contains all of", f.all) is read from the sessions' occurrences.
export function eventCount(ctx, f, field = 'count') {
  if (f.all) return occurrenceCount(ctx, f, field);
  const e = eventIndex(ctx).get(f.name);
  if (!e) return 0;
  if (f.value == null) return field === 'series' ? e.series : e[field];
  const attrs = f.key ? [e.attrs.get(f.key)].filter(Boolean) : [...e.attrs.values()];
  const xs = attrs.map((a) => a.values.get(f.value)).filter(Boolean);
  if (field === 'series') return ctx.buckets.map((_, i) => xs.reduce((s, x) => s + x.series[i], 0));
  return xs.reduce((s, x) => s + x[field], 0);
}

// How many events of one rollup cell match a filter. A value without a key counts every attribute that
// has it (as eventCount does).
export function cellCount(c, f) {
  if (f.value == null) return own(c.ev, f.name) || 0;
  if (f.key) return (c.evv?.[attrKey(f.name, f.key, f.value)] || 0) + (c.evl?.[attrKey(f.name, f.key, f.value)] || 0);
  let n = 0;
  for (const counts of [c.evv, c.evl]) {
    for (const [k, count] of Object.entries(counts || {})) {
      const a = splitAttrKey(k);
      if (a.name === f.name && a.value === f.value) n += count;
    }
  }
  return n;
}

// How many events of one session match a filter, from its state (as cellCount counts a cell's). "Contains all of"
// reads the session's occurrences.
export function sessionEventCount(s, f) {
  const v = own(s.ev, f.name);
  if (!v) return 0;
  if (f.value == null) return v.n;
  if (f.all) return Math.round(sessionOccurrenceCount(s, f));
  let n = 0;
  for (const [k, t] of Object.entries(v.a)) if (!f.key || k === f.key) n += own(t.v, f.value) || 0;
  return n;
}

// Whether a session sent an event that matches a filter.
export function sentEvent(s, f) {
  const v = own(s.ev, f.name);
  if (!v) return false;
  if (f.value == null) return true;
  if (f.all) return v.o.some((o) => matchAttrs(o[1], f));
  return Object.entries(v.a).some(([k, t]) => (!f.key || k === f.key) && own(t.v, f.value));
}

// Whether an event's attributes (smallAttrs) match a filter: an attribute equal to the value, or a list that has it;
// with f.all, a list that has every one of its values (or a word equal to the whole value).
export function matchAttrs(attrs, f) {
  if (f.value == null) return true;
  const values = f.key ? [own(attrs, f.key)] : Object.values(attrs || {});
  return values.some((v) => {
    if (v == null) return false;
    if (!Array.isArray(v)) return String(v) === f.value;
    const has = new Set(v.map(String));
    return f.all ? f.all.every((x) => has.has(x)) : has.has(f.value);
  });
}

// An event's counts split by a dimension every event has: 'version' or 'level' (from the rollup cells),
// with the sessions that sent it per version. A Steam fact (STEAM_DIMENSIONS) splits by the sessions that sent
// it instead, from their states: counts and sessions, but no series (a session counts its events, not per minute).
export function eventsBy(ctx, f, dim) {
  if (STEAM_DIMENSIONS.includes(dim)) return steamEventsBy(ctx, f, dim);
  const nb = ctx.buckets.length;
  const out = new Map();
  for (const { m, c } of cellsOf(ctx)) {
    const n = cellCount(c, f);
    if (!n) continue;
    const value = String(c[dim] ?? '(none)');
    let x = out.get(value);
    // Sessions per version come from the sessions; per level they can't be known (cells carry no session IDs).
    if (!x) out.set(value, (x = { value, count: 0, sessions: dim === 'version' ? 0 : null, series: new Array(nb).fill(0) }));
    x.count += n;
    x.series[bucketIndex(ctx, m)] += n;
  }
  if (dim === 'version') for (const s of ctx.sessions.values()) if (sentEvent(s, f) && out.has(String(s.version))) out.get(String(s.version)).sessions++;
  if (dim === 'version' && ctx.daily) dailyEventSessions(ctx, f, out);
  return [...out.values()].sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1));
}

function steamEventsBy(ctx, f, dim) {
  const out = new Map();
  for (const s of ctx.sessions.values()) {
    const n = sessionEventCount(s, f);
    if (!n) continue;
    const value = steamValue(s, dim) ?? '(none)';
    let x = out.get(value);
    if (!x) out.set(value, (x = { value, count: 0, sessions: 0 }));
    x.count += n;
    x.sessions++;
  }
  return [...out.values()].sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1));
}

// What a board can split sessions by (series and breakdowns, `by: "$<name>"`), each from the session's session_start
// device, in plain words: the platform it ran on (platformOf: Windows, macOS, Linux, Steam Deck, iOS, Android…), the
// browser it ran in (browserOf), its GPU tier as the Performance view sorts it (high to low), its connection, its
// graphics setting and the site its page was on. `order`: rows in this order rather than most first (a list of values,
// or a value's rank).
const TIERS = { __proto__: null, high: 'High-end GPU', mid: 'Mid-range GPU', low: 'Low-end GPU', software: 'Software rendering (no GPU)', unknown: 'Unknown GPU' };
export const SESSION_SPLITS = {
  __proto__: null,
  platform: { label: 'platform', of: (s) => platformOf(s.device) },
  browser: { label: 'browser', of: (s) => browserOf(s.device) },
  device_tier: { label: 'device tier', of: (s) => TIERS[s.device?.gpu_tier] ?? TIERS.unknown, order: Object.values(TIERS) },
  // The kind of connection the session played most of its connected time on (A8): Wi-Fi, mobile data, wired.
  link: { label: 'connection', of: (s) => linkOf(s) },
  // The graphics setting the session played at (graphicsOf), lowest to highest.
  graphics: { label: 'graphics quality', of: (s) => graphicsOf(s) ?? NONE, order: graphicsRank },
  // Where a web game was played (sites.js): itch.io and the other sites games are put on, localhost, or the game's own
  // site by its host; "(none)" for a session with no page (a native build, a web build from an SDK that sends none).
  site: { label: 'site', of: (s) => siteOf(s) },
};

// A session's graphics setting, for a board's $graphics and the Performance view's by_graphics: the `graphics`
// property when the game sets one (any engine, in its own words: "low", "high", "ultra"), else what the SDK read itself
// (Roblox's Graphics Quality: "Automatic", or 1 to 10, device.quality), or null. The property comes first so a game
// that already names its presets keeps them.
export function graphicsOf(s) {
  const prop = propOf(s, 'graphics');
  if (prop != null) return prop;
  const q = s.device?.quality;
  if (q == null || q === '') return null;
  return q === 'auto' ? 'Automatic' : String(q);
}

// Where a graphics setting goes in a list: Automatic first, then levels low to high (numbers by value, the usual
// preset words in their order), then other words, then sessions without one. Equal ranks keep the most first.
const GRAPHICS_WORDS = ['lowest', 'very low', 'low', 'medium', 'normal', 'high', 'very high', 'ultra', 'epic', 'cinematic', 'max'];
export function graphicsRank(v) {
  if (v === NONE) return 4e6;
  const word = String(v).trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (word === 'automatic' || word === 'auto') return -1;
  if (/^-?\d+(\.\d+)?$/.test(word)) return 1e6 + Number(word);
  const i = GRAPHICS_WORDS.indexOf(word);
  return i >= 0 ? 2e6 + i : 3e6;
}

// How sessions split by `dim` (a name without its $): one of SESSION_SPLITS, or a session property (A6,
// properties.js) → { label, of(s), order? }, or null for anything else.
export function sessionSplit(ctx, dim) {
  if (SESSION_SPLITS[dim]) return SESSION_SPLITS[dim];
  if (propertyKey(`$${dim}`)) return propertySplit(ctx, dim);
  return null;
}

// By one of SESSION_SPLITS (default the platform) or a property, from the sessions themselves, so over 31 days or less. With an event
// (`f`): its count from each group's sessions, the sessions and (with player IDs) players that sent it, and its count
// over time. A session keeps when it sent the first 16 of an event (EV.occurrences); a session that sent more has the
// rest spread over the minutes it played after the 16th, and `spread` counts them. Without one: the sessions in each
// group and their players, and the sessions playing in each time bucket. `players`: all of them, each once (a player
// can be in two groups: a phone and a PC), or null without player IDs.
// → { rows: [{ value, count, sessions, players, series, spread }] most first (or in the split's order), players }
export function sessionsBy(ctx, f = null, split = 'platform') {
  const { of, order } = sessionSplit(ctx, split);
  const nb = ctx.buckets.length;
  const ids = !playersAreSessions(ctx);
  const out = new Map();
  const everyone = new Set();
  for (const s of ctx.sessions.values()) {
    const n = f ? sessionEventCount(s, f) : 1;
    if (!n) continue;
    if (ids && hasPlayerId(s)) everyone.add(s.player_id);
    const value = of(s);
    let x = out.get(value);
    if (!x) out.set(value, (x = { value, count: 0, sessions: 0, players: new Set(), series: new Array(nb).fill(0), spread: 0 }));
    x.count += n;
    x.sessions++;
    if (ids && hasPlayerId(s)) x.players.add(s.player_id);
    if (f) x.spread += placeEvents(ctx, s, f, n, x.series);
    else for (const i of new Set([...s.minutes].map((m) => bucketIndex(ctx, m)))) x.series[i]++;
  }
  const rank = typeof order === 'function' ? order : (v) => (order ? order.indexOf(v) : 0);
  const rows = [...out.values()].map((x) => ({ ...x, players: ids ? x.players.size : null })).sort((a, b) => rank(a.value) - rank(b.value) || b.count - a.count || (a.value < b.value ? -1 : 1));
  return { rows, players: ids ? everyone.size : null };
}

// A session's `n` events matching `f` into `series`: the ones it kept the time of where they were sent, the rest spread
// evenly over the minutes it played after the last one kept. → how many were spread
function placeEvents(ctx, s, f, n, series) {
  const kept = own(s.ev, f.name)?.o ?? [];
  let placed = 0;
  for (const [ts, attrs, , k = 1] of kept) {
    if (placed >= n) break;
    if (!matchAttrs(attrs, f)) continue;
    // A counter's occurrence stands for its window's events (session-state.js addCounted).
    const x = Math.min(k, n - placed);
    series[bucketIndex(ctx, ts)] += x;
    placed += x;
  }
  const rest = n - placed;
  if (rest <= 0) return 0;
  const after = kept.at(-1)?.[0] ?? s.first_ts;
  const minutes = [...s.minutes].filter((m) => m + 60_000 > after).sort((a, b) => a - b);
  if (!minutes.length) minutes.push(after);
  minutes.forEach((m, i) => (series[bucketIndex(ctx, m)] += Math.floor(rest / minutes.length) + (i < rest % minutes.length ? 1 : 0)));
  return rest;
}

// The game's own metrics: every custom event name with its count over time, the sessions and players that
// sent it, and how each attribute's values break down. `name` keeps one event; `sdk` adds the SDKs' own.
export function customEvents(ctx, { name = null, sdk = false } = {}) {
  const sessions = sessionCount(ctx);
  const n = sessions || 1;
  const events = [...eventIndex(ctx).values()]
    .filter((e) => (name == null || e.name === name) && (sdk || !SDK_EVENTS.has(e.name)))
    .map((e) => ({
      name: e.name,
      sdk: SDK_EVENTS.has(e.name),
      // Sent with count() (A5): summed on the device per window, so its numbers have sums and averages, no spread.
      ...(e.counted ? { counted: true } : {}),
      count: e.count,
      sessions: e.sessions,
      players: e.players.size,
      sessions_pct: pct(e.sessions, n),
      per_session: e.sessions ? round(e.count / e.sessions, 2) : null,
      series: e.series,
      attrs: [...e.attrs.values()].map((a) => ({
        key: a.key,
        // A list (a deck): each value counts the events whose list has it, so they add up to more than the count.
        ...(a.list ? { list: true } : {}),
        values: [...a.values.values()].map(({ series, ...x }) => x).sort((x, y) => y.count - x.count || (x.value < y.value ? -1 : 1)),
        avg: a.n ? round(a.sum / 1e3 / a.n, 2) : null,
      })),
    }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
  return { ts: ctx.buckets, sessions, events };
}

// "open,paywall,buy=done" or "buy:step=done" → [{ name, key, value }]. A value without a key matches any
// attribute that has it, and a list that contains it. "battle_end:deck=hog_rider+ice_spirit" asks for a list that
// contains all of several values (`all`, at most 8): any pair or trio, read from the sessions' occurrences.
export const MAX_ALL = 8;
export function parseFunnel(spec) {
  return String(spec || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10)
    .map((step) => {
      const [left, value] = step.split('=');
      const [name, key] = left.split(':');
      const f = { name: name.trim(), key: key?.trim() || null, value: value?.trim() ?? null };
      const all = f.value?.split('+').map((x) => x.trim()).filter(Boolean);
      if (all?.length > 1) f.all = [...new Set(all)].slice(0, MAX_ALL);
      return f;
    });
}

// A filter as it is written: "name", "name=value", "name:key=value".
export function stepLabel(f) {
  return `${f.name}${f.key ? `:${f.key}` : ''}${f.value != null ? `=${f.value}` : ''}`;
}

// Ordered funnel over custom events: how many sessions reached each step after the one before it (the
// earliest matching occurrence at or after the previous step's), and the median seconds between steps.
export function eventFunnel(ctx, steps) {
  if (ctx.daily) return dailyEventFunnel(ctx, steps);
  const reached = steps.map(() => 0);
  const gaps = steps.map(() => []);
  for (const s of ctx.sessions.values()) {
    let t = -Infinity;
    for (let i = 0; i < steps.length; i++) {
      const hit = own(s.ev, steps[i].name)?.o.find(([ts, attrs]) => ts >= t && matchAttrs(attrs, steps[i]));
      if (!hit) break;
      if (i > 0) gaps[i].push((hit[0] - t) / 1000);
      t = hit[0];
      reached[i]++;
    }
  }
  return steps.map((st, i) => ({
    step: stepLabel(st),
    sessions: reached[i],
    pct_of_first: pct(reached[i], reached[0] || 1),
    pct_of_previous: i ? pct(reached[i], reached[i - 1] || 1) : 100,
    median_s_from_previous: i && gaps[i].length ? round(median(gaps[i]), 1) : null,
  }));
}

// Where players went and died in one place (places.js: a level, a zone, or the whole game), over its map.
// `place` may be a level's id, as it was before places.
export function heatmap(ctx, place, maps) {
  place = typeof place === 'string' ? { level: place } : placeOf(place);
  const map = pickMap(maps, place, ctx.q.version);
  const pos = positionsOf(ctx, place);
  const placeDeaths = deathsIn(ctx, place);
  const axis = levelAxis(map, pos, placeDeaths);
  const pick = (x, y, z) => (axis === 'xy' ? [x, y] : [x, z]);
  const deaths = [];
  const rageSessions = new Map();
  for (const s of ctx.sessions.values()) if (s.rage_quit && (place.level == null || s.rage?.level === place.level)) rageSessions.set(s.session_id, rageDeathTs(s.rage));
  // Deaths without coordinates (the Godot SDK's anonymous mode leaves them out) can't be placed.
  for (const d of placeDeaths) {
    if (isNum(d.x)) deaths.push({ x: d.x, y: d.y, z: d.z, cause: d.cause, version: d.version, session_id: d.session_id, ts: d.ts, rage_quit: d.rage_quit ?? rageSessions.get(d.session_id) === d.ts });
  }
  const pts = [];
  for (const e of pos) for (const p of Array.isArray(e.pts) ? e.pts : []) pts.push(pick(p[1], p[2], p[3]));
  let bounds = map?.bounds;
  if (!bounds) {
    const all = pts.concat(deaths.map((d) => pick(d.x, d.y, d.z)));
    if (all.length) {
      bounds = {
        min: [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1]))],
        max: [Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))],
      };
    }
  }
  let density = null;
  if (bounds && pts.length) {
    const spanA = bounds.max[0] - bounds.min[0] || 1;
    const spanB = bounds.max[1] - bounds.min[1] || 1;
    const cols = 160;
    const rows = Math.max(8, Math.min(120, Math.round((cols * spanB) / spanA)));
    const cells = new Array(cols * rows).fill(0);
    for (const [a, b] of pts) {
      const c = Math.floor(((a - bounds.min[0]) / spanA) * cols);
      // xy (side view): screen-up is +y. xz (top-down capture): screen-up is -z, so row 0 is min z.
      const r = Math.floor(((axis === 'xy' ? bounds.max[1] - b : b - bounds.min[1]) / spanB) * rows);
      if (c >= 0 && c < cols && r >= 0 && r < rows) cells[r * cols + c]++;
    }
    density = { cols, rows, cells, samples: pts.length };
  }
  return {
    level: place.level ?? null,
    zone: place.zone ?? null,
    axis,
    bounds: bounds || null,
    map: map ? { image: map.image, size: map.size, version: map.version, uploaded: !!map.uploaded } : null,
    deaths: deaths.slice(-3000),
    hotspots: deathHotspots(deaths, axis),
    density,
    stats: place.level != null ? levelStats(ctx, place.level) : placeStats(ctx, place, pos, placeDeaths),
  };
}

// The plane a level is drawn on: the captured map's, else top-down (xz) once positions or deaths leave z=0.
// Side-scrollers report z≈0 everywhere, so they get a side (xy) view.
function levelAxis(map, pos, deaths) {
  if (map?.axis) return map.axis;
  const off = (z) => Math.abs(z) > 0.01;
  return pos.some((e) => Array.isArray(e.pts) && e.pts.some((p) => off(p?.[3]))) || deaths.some((d) => off(d.z)) ? 'xz' : 'xy';
}

// Where players died in one place (places.js: a level, a zone, or the whole game for a hub with no levels), and with
// `show` 'path' or 'both' where they went, as counts per bin and nothing else (no sessions, versions, players or
// times), so a share link can show it and a game can draw it (board.js positions panel). Bins are squares `bin` world
// units wide (default: about a hundredth of the place) on a fixed grid, so a bin stays put as players come and go; a
// and b are its centre on the place's plane (`axis`). Rows are the busiest bins first, at most MAX_BINS of them
// (`truncated` says if more were left out). Paths use a coarser grid (about 64 bins across). Bounds are the place's
// map's, else the data's rounded out to whole bins; `background` says where its picture is (places.js mapRef), never
// the picture itself. `place` may be a level's id, as it was before places.
const MAX_BINS = 2000;
export function levelPositions(ctx, place, maps, { show = 'deaths', bin = null } = {}) {
  place = typeof place === 'string' ? { level: place } : placeOf(place);
  const map = pickMap(maps, place, ctx.q.version);
  const deaths = show === 'path' ? [] : deathsIn(ctx, place);
  // Deaths without coordinates (the Godot SDK's anonymous mode leaves them out) can't be placed.
  const placed = deaths.filter((d) => isNum(d.x));
  const pos = show === 'deaths' ? [] : positionsOf(ctx, place);
  const axis = levelAxis(map, pos, placed);
  const pick = (x, y, z) => (axis === 'xy' ? [x, y] : [x, z]);
  const points = placed.map((d) => pick(d.x, d.y, d.z));
  const pts = [];
  for (const e of pos) for (const p of Array.isArray(e.pts) ? e.pts : []) if (isNum(p[1])) pts.push(pick(p[1], p[2], p[3]));
  const on = placeWords(place);
  // An empty map whose deaths came without places says how many (unplaced): the game sends no positions, which
  // glitchless_set_dashboard's answer tells apart from a place nobody died in.
  const unplaced = deaths.length - placed.length;
  const noPlaces = unplaced ? { unplaced, why: `Deaths${on} have no positions: the game sends them without x and y.` } : null;
  if (show === 'deaths' && !points.length) return { empty: true, ...(noPlaces ?? { why: `No deaths${on} in this window.` }) };
  if (show === 'path' && !pts.length) return { empty: true, why: `No positions${placeWords(place, { level: 'from' })} in this window: the game sends them with setPosition.` };
  if (!points.length && !pts.length) return { empty: true, ...(noPlaces ?? { why: `No deaths or positions${on} in this window.` }) };

  const all = points.concat(pts);
  const extent = map?.bounds || { min: [minOf(all, 0), minOf(all, 1)], max: [maxOf(all, 0), maxOf(all, 1)] };
  const span = Math.max(extent.max[0] - extent.min[0], extent.max[1] - extent.min[1]);
  const size = bin || niceStep(span / 100);
  const pathSize = Math.max(size, niceStep(span / 64));
  const grids = show === 'deaths' ? [size] : show === 'path' ? [pathSize] : [size, pathSize];
  const bounds = map?.bounds
    ? { min: [...map.bounds.min], max: [...map.bounds.max] }
    : {
        min: [0, 1].map((k) => exact(Math.min(...grids.map((g) => Math.floor(extent.min[k] / g) * g)))),
        max: [0, 1].map((k) => exact(Math.max(...grids.map((g) => Math.max(Math.ceil(extent.max[k] / g), Math.floor(extent.min[k] / g) + 1) * g)))),
      };
  const background = mapRef(ctx.q.service, map);
  const out = { ...placeFields(place), axis, bounds, ...(background ? { background } : {}) };
  if (show !== 'path') {
    const d = binCounts(points, size);
    Object.assign(out, { bin: size, deaths: d.rows, total: points.length, truncated: d.truncated });
  } else out.bin = pathSize;
  if (show !== 'deaths') {
    const p = binCounts(pts, pathSize);
    out.path = { bin: pathSize, cells: p.rows, samples: pts.length, truncated: p.truncated };
  }
  return out;
}

// [[a, b, n]]: how many points fell in each `size` square, the busiest first (ties in grid order).
function binCounts(points, size) {
  const bins = new Map();
  for (const [a, b] of points) {
    const i = Math.floor(a / size);
    const j = Math.floor(b / size);
    const key = `${i} ${j}`;
    const bin = bins.get(key);
    if (bin) bin[2]++;
    else bins.set(key, [i, j, 1]);
  }
  const rows = [...bins.values()].sort((p, q) => q[2] - p[2] || p[0] - q[0] || p[1] - q[1]);
  return { rows: rows.slice(0, MAX_BINS).map(([i, j, n]) => [exact((i + 0.5) * size), exact((j + 0.5) * size), n]), truncated: rows.length > MAX_BINS };
}

// 1, 2 or 5 times a power of ten, the nearest at or above v.
function niceStep(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  return exact((m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p);
}

// Without the float noise of bin arithmetic (0.35000000000000003).
function exact(v) {
  return +v.toPrecision(12);
}

function minOf(points, k) {
  return points.reduce((m, p) => Math.min(m, p[k]), Infinity);
}

function maxOf(points, k) {
  return points.reduce((m, p) => Math.max(m, p[k]), -Infinity);
}

// The heatmap's level row, and whether the game is one nobody wins (no_win: an endless or flappy game), so
// the page shows its runs rather than a completion rate of 0%.
function levelStats(ctx, level) {
  const fun = funnel(ctx);
  const row = fun.find((f) => f.level === level);
  if (!row) return null;
  const sum = (f) => fun.reduce((n, l) => n + (f(l) || 0), 0);
  return { ...row, no_win: noWin({ sessions: sessionCount(ctx), starts: sum((l) => l.attempts), completes: sum((l) => l.completed), fails: sum((l) => l.fails + l.deaths) }) };
}

// A zone's or the whole game's numbers for the Heatmaps view, which has no level funnel to read: the sessions that
// went there (sent a position or died there), its deaths and the rage quits that followed one of them.
function placeStats(ctx, place, pos, deaths) {
  const sessions = new Set([...pos.map((e) => e.session_id), ...deaths.map((d) => d.session_id)].filter(Boolean));
  const here = new Set(deaths.map((d) => `${d.session_id} ${d.ts}`));
  let rage = 0;
  for (const s of ctx.sessions.values()) if (s.rage_quit && here.has(`${s.session_id} ${rageDeathTs(s.rage)}`)) rage++;
  if (ctx.daily) rage = deaths.filter((d) => d.rage_quit).length;
  const n = sessions.size;
  return { ...placeFields(place), sessions: n, deaths: deaths.length, deaths_per_session: n ? round(deaths.length / n, 2) : null, rage_quits: rage, rage_quit_pct: n ? round((rage / n) * 100, 1) : null };
}

// The places a heatmap can show: levels and zones with a map, deaths or positions (the cells count pos batches per
// level and zone, places.js), and whether players moved or died with no level set (a hub: `no_level`); and the one
// it shows: the one asked for, else the first level, else the whole game.
export function heatmapPlaces(ctx, maps) {
  const levels = new Set();
  const zones = new Set();
  let noLevel = false;
  for (const m of maps) {
    const p = placeOf(m);
    if (p.level != null) levels.add(p.level);
    else if (p.zone != null) zones.add(p.zone);
    else noLevel = true;
  }
  for (const d of deathsOf(ctx)) {
    if (d.level) levels.add(d.level);
    else if (isNum(d.x)) noLevel = true;
    if (d.zone) zones.add(d.zone);
  }
  for (const { c } of cellsOf(ctx)) {
    if (!c.n?.pos) continue;
    if (c.level) levels.add(c.level);
    else noLevel = true;
    if (c.zone) zones.add(c.zone);
  }
  const sorted = (set) => [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { levels: sorted(levels), zones: sorted(zones), no_level: noLevel };
}

export function heatmapPlace(ctx, maps, params) {
  const asked = placeFromParams(params);
  if (asked) return asked;
  const { levels } = heatmapPlaces(ctx, maps);
  return levels.length ? { level: levels[0] } : {};
}

// Deaths in time order, from the sessions' level and death marks; one level's, or all.
export function deathsOf(ctx, level = undefined) {
  if (ctx.daily) return dailyDeaths(ctx, level);
  const out = [];
  for (const s of ctx.sessions.values()) {
    for (const { ts, k: kind, level: lvl, zone, cause, x, y, z } of s.marks) {
      if (kind === MARK.death && (level === undefined || lvl === level)) out.push({ ts, level: lvl, zone: zone ?? null, cause, x, y, z, session_id: s.session_id, version: s.version });
    }
  }
  return out.sort((a, b) => a.ts - b.ts);
}

// The deaths in one place (places.js), in time order.
function deathsIn(ctx, place) {
  return place.level != null ? deathsOf(ctx, place.level) : deathsOf(ctx).filter((d) => inPlace(place, d));
}

// One place's position samples (pos events). Without raw events the store fetches them (ctx.drill, keyed by placeKey).
function positionsOf(ctx, place) {
  if (ctx.drill?.pos) return ctx.drill.pos.get(placeKey(place)) ?? [];
  return ctx.events.filter((e) => e.type === 'pos' && inPlace(place, e));
}

// The death a rage quit happened at (session-state.js keeps it as `dts` when a level_fail came after it).
export function rageDeathTs(rage) {
  return rage?.dts ?? rage?.ts;
}

// Clusters of deaths. A side view (xy) bins taller than wide, since height matters less than where along
// the level; a top-down map (xz) uses square bins, both axes being places.
export function deathHotspots(deaths, axis = 'xz', binSize = 2) {
  deaths = deaths.filter((d) => isNum(d.x));
  if (!deaths.length) return [];
  const bins = new Map();
  for (const d of deaths) {
    const a = Math.floor(d.x / binSize);
    const b = Math.floor((axis === 'xy' ? d.y : d.z) / (axis === 'xy' ? binSize * 2 : binSize));
    const key = `${a}|${b}`;
    let bin = bins.get(key);
    if (!bin) bins.set(key, (bin = { a, b, count: 0, causes: {}, rage_quits: 0, xs: [], ys: [] }));
    bin.count++;
    bump(bin.causes, d.cause);
    if (d.rage_quit) bin.rage_quits++;
    bin.xs.push(d.x);
    bin.ys.push(axis === 'xy' ? d.y : d.z);
  }
  // Merge adjacent bins along the main axis so one wide pit isn't split in two.
  const sorted = [...bins.values()].sort((p, q) => q.count - p.count);
  const used = new Set();
  const spots = [];
  for (const bin of sorted) {
    if (used.has(bin)) continue;
    const group = sorted.filter((o) => !used.has(o) && Math.abs(o.a - bin.a) <= 1 && Math.abs(o.b - bin.b) <= 1);
    group.forEach((o) => used.add(o));
    const count = group.reduce((s, o) => s + o.count, 0);
    const causes = {};
    group.forEach((o) => Object.entries(o.causes).forEach(([c, n]) => bump(causes, c, n)));
    const xs = group.flatMap((o) => o.xs);
    const ys = group.flatMap((o) => o.ys);
    spots.push({
      x: round(quantile(xs, 0.5), 1),
      [axis === 'xy' ? 'y' : 'z']: round(quantile(ys, 0.5), 1),
      x_range: [round(Math.min(...xs), 1), round(Math.max(...xs), 1)],
      [axis === 'xy' ? 'y_range' : 'z_range']: [round(Math.min(...ys), 1), round(Math.max(...ys), 1)],
      deaths: count,
      share: round(count / deaths.length, 3),
      top_cause: Object.entries(causes).sort((p, q) => q[1] - p[1])[0]?.[0] ?? 'unknown',
      causes,
      rage_quits: group.reduce((s, o) => s + o.rage_quits, 0),
    });
  }
  return spots.sort((p, q) => q.deaths - p.deaths).slice(0, 5);
}

// ───────────────────────────── sessions ─────────────────────────────

// The newest sessions first; `sent` ({ name, key, value }, as parseFunnel gives) keeps those that sent a
// matching event.
export function sessionsList(ctx, { limit = 300, sent = null } = {}) {
  if (ctx.daily) return dailySessionsList(ctx, { limit, sent });
  return [...ctx.sessions.values()]
    .filter((s) => !sent || sentEvent(s, sent))
    .sort((a, b) => (b.start ?? b.first_ts) - (a.start ?? a.first_ts))
    .slice(0, limit)
    .map(sessionSummary);
}

export function sessionDetail(ctx, id, maps) {
  const s = ctx.sessions.get(id);
  if (!s) return null;
  const events = ctx.events.filter((e) => e.session_id === id);
  const timeline = [];
  const frames = [];
  const positions = [];
  for (const e of events) {
    if (e.type === 'frame_window') {
      frames.push({ ts: e.ts, level: e.level, fps: e.fps, p50: e.ft_p50, p95: e.ft_p95, max: e.ft_max, draw_calls: e.draw_calls, geometries: e.geometries, heap_mb: e.heap_mb, hitches: e.hitches, ctx: e.ctx });
    } else if (e.type === 'pos') {
      for (const p of Array.isArray(e.pts) ? e.pts : []) positions.push([p[0], e.level, p[1], p[2], p[3], e.zone ?? null]);
    } else if (e.type !== 'map') {
      const { service, env, version, session_id, player_id, received, ft, ...rest } = e;
      timeline.push(rest);
    }
  }
  // A rage input's place: the latest position on its level just before it (session-state.js), when the game sends them.
  const placed = new Map(rageInputsOf(s).filter((r) => r.pt != null).map((r) => [r.ts, r]));
  for (const e of timeline) {
    const r = e.type === 'custom' && e.name === 'rage_input' ? placed.get(e.ts) : null;
    if (r) Object.assign(e, { x: r.x, y: r.y, z: r.z });
  }
  const levels = [...s.levels];
  // Samples with no level (a hub, a lobby) are drawn over the whole game's map, else their zone's (places.js).
  const slim = (m) => ({ image: m.image, bounds: m.bounds, axis: m.axis, size: m.size });
  const loose = positions.filter((p) => p[1] == null);
  const all = loose.length ? pickMap(maps, {}, s.version) : null;
  const zones = [...new Set(loose.map((p) => p[5]).filter(Boolean))];
  return {
    // groups: the matches, parties and runs the session was in (A7), each from its first event to its last.
    session: { ...sessionSummary(s), device: s.device, annotations: s.annotations, groups: (s.groups || []).map(({ at, ...g }) => g) },
    timeline,
    frames,
    positions,
    maps: Object.fromEntries(levels.map((l) => [l, pickMap(maps, { level: l }, s.version)]).filter(([, m]) => m).map(([l, m]) => [l, slim(m)])),
    place_map: all ? slim(all) : null,
    zone_maps: Object.fromEntries(zones.map((z) => [z, pickMap(maps, { zone: z }, s.version)]).filter(([, m]) => m).map(([z, m]) => [z, slim(m)])),
  };
}

// ───────────────────────────── versions ─────────────────────────────

// Oldest first, in release order (releaseOrder), so the last two are the newest version and the one before it.
// `by` (a Steam fact, STEAM_DIMENSIONS) compares Steam branches or builds the same way instead (steamGroups).
export function versions(ctx, { stats = [], events = 8, by = null } = {}) {
  if (by) return steamGroups(ctx, { stats, events, by });
  const sessionsBy = new Map();
  for (const s of ctx.sessions.values()) {
    if (!sessionsBy.has(s.version)) sessionsBy.set(s.version, []);
    sessionsBy.get(s.version).push(s);
  }
  // A daily context has each version's session numbers (sessionStats()) instead of its sessions.
  if (ctx.daily) for (const [version, stats] of dailyVersionStats(ctx)) sessionsBy.set(version, stats);
  const framesBy = new Map();
  for (const { c } of cellsOf(ctx)) {
    if (!sessionsBy.has(c.version)) continue;
    if (!framesBy.has(c.version)) framesBy.set(c.version, []);
    framesBy.get(c.version).push(c);
  }
  const seen = ctx.versionsFirstSeen;
  const list = [...sessionsBy].map(([version, sessions]) => ({ version, ...summarize(sessions, framesBy.get(version) || []), first_seen_ever: seen?.get(version) ?? null }));
  // The game's own numbers per version: the board's stats (`stats`, board panels of type stat) and the
  // per-session rate of its most sent events. Counts are per session, so versions with more players compare.
  const top = customEvents(ctx).events.slice(0, events).map((e) => e.name);
  for (const v of list) {
    const cells = framesBy.get(v.version) || [];
    const n = v.sessions || 1;
    const count = (spec) => {
      const [f] = typeof spec === 'string' ? parseFunnel(spec) : [spec];
      return cells.reduce((sum, c) => sum + cellCount(c, f), 0);
    };
    // Each by its name as sent, never read as a filter: "level:start" is its own event, not level's start attribute.
    v.events = Object.fromEntries(top.map((name) => [name, round(count({ name, key: null, value: null }) / n, 2)]));
    v.board = stats.map((p) => {
      // Time in one zone (zones.js): this version's own cells and sessions.
      if (p.zone) return zoneStat({ ...versionContext(ctx, v.version, cells), zoneTime: undefined }, p).value ?? null;
      // Sums (revenue per session or player), conversion (per $players or $sessions), per hour played, rates, averages,
      // percentiles, time to a first event and sessions that never sent it: sums.js, each from this version's own
      // cells and sessions.
      if (p.sum || p.per?.startsWith('$') || p.rate || p.avg || p.of || p.first || p.never || p.metric === 'hours_played' || NET_METRICS[p.metric] || (p.event && parseFunnel(p.event)[0].all)) return versionStat(ctx, p, v, cells, p.currency);
      if (p.metric) return v[VERSION_METRIC[p.metric] || p.metric] ?? null;
      if (!p.per) return round(count(p.event) / n, 2);
      const base = count(p.per);
      return base ? round((count(p.event) / base) * 100, 1) : null;
    });
  }
  return releaseOrder(ctx, list);
}

// Versions (rows with `version` and `first_seen`, the first session start in the range) oldest first, the same
// whatever the range: by the store's first sighting of each (ctx.versionsFirstSeen, version → the time of its earliest
// event, over everything the store keeps). A range that starts after a release, while players of the version
// before it still play, often sees the new version first, and must still put it last. A version the index doesn't
// have came before it began, so it goes first. Without a sighting, versions that all read as version numbers
// (1.2, 1.10.0, 2.0.0-beta.3) go in that order, and any others in the order the range first saw them.
export function releaseOrder(ctx, list) {
  const seen = ctx.versionsFirstSeen;
  const at = (v) => seen?.get(v.version);
  const numbered = list.filter((v) => at(v) == null).every((v) => versionParts(v.version));
  const fallback = (a, b) => (numbered ? compareVersionNumbers(a.version, b.version) : 0) || a.first_seen - b.first_seen;
  return list.sort((a, b) => {
    const [x, y] = [at(a), at(b)];
    if (x != null && y != null) return x - y || a.first_seen - b.first_seen;
    if (x != null || y != null) return x != null ? 1 : -1;
    return fallback(a, b);
  });
}

// "1.2.3", "v1.2", "2.0.0-beta.3+build.7" → { nums, pre }, else null (a commit hash, a name).
function versionParts(v) {
  const m = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v));
  return m ? { nums: m[1].split('.').map(Number), pre: m[2]?.split('.') ?? null } : null;
}

// Semantic version precedence: numbers part by part (1.2 = 1.2.0), then a pre-release before its release, its
// parts numbers before words.
function compareVersionNumbers(a, b) {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  if (!x.pre || !y.pre) return (x.pre ? -1 : 0) + (y.pre ? 1 : 0);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === q) continue;
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    const [np, nq] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    if (np && nq) return Number(p) - Number(q);
    if (np !== nq) return np ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

// Whether version a comes after version b in release order, as releaseOrder puts them: by the store's first sighting
// of each (seen: a Map or an object, version → time) when it has both, else by their numbers. null when neither
// tells (a name, a commit hash).
export function versionNewer(a, b, seen = null) {
  if (a == null || b == null || a === b) return false;
  const at = (v) => (seen instanceof Map ? seen.get(v) : seen?.[v]);
  if (at(a) != null && at(b) != null && at(a) !== at(b)) return at(a) > at(b);
  return versionParts(a) && versionParts(b) ? compareVersionNumbers(a, b) > 0 : null;
}

// A board stat's metric as a version summary names it.
const VERSION_METRIC = { __proto__: null, errors: 'errors_per_session', deaths: 'deaths_per_session' };

// Sessions grouped by a Steam fact (the beta branch they ran, the build), each group summarized as a version is:
// frame times from the sessions' own frame windows, the game's events from what each session sent. Rows keep
// `version` as the group's name, so a version comparison reads them unchanged. Sessions without the fact (no
// Steamworks) are left out. Sums (revenue) are kept per minute and currency, not per session: null here.
// `by` can also be a session property (A6): its values side by side (class against class), the most sessions first.
function steamGroups(ctx, { stats, events, by }) {
  const groups = new Map();
  const prop = !STEAM_DIMENSIONS.includes(by);
  const of = prop ? propertySplit(ctx, by).of : null;
  for (const s of ctx.sessions.values()) {
    const value = prop ? of(s) : steamValue(s, by);
    if (value == null || value === NONE) continue;
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(s);
  }
  const top = customEvents(ctx).events.slice(0, events).map((e) => e.name);
  const list = [...groups].map(([value, sessions]) => {
    const v = { version: value, by, ...summarize(sessions, sessions.map((s) => s.cell)) };
    const n = v.sessions || 1;
    const count = (spec) => {
      const [f] = typeof spec === 'string' ? parseFunnel(spec) : [spec];
      return sessions.reduce((sum, s) => sum + sessionEventCount(s, f), 0);
    };
    // Each by its name as sent, never read as a filter: "level:start" is its own event, not level's start attribute.
    v.events = Object.fromEntries(top.map((name) => [name, round(count({ name, key: null, value: null }) / n, 2)]));
    let own;
    v.board = stats.map((p) => {
      // Time in one zone, the time to a first event, the sessions that never sent it and the network's numbers: from
      // the group's own sessions, as a version's come from its own (versionStat). Over more than 31 days the sessions
      // aren't kept.
      if (p.zone || p.first || p.never || NET_METRICS[p.metric]) {
        if (ctx.daily) return null;
        own ??= groupContext(ctx, sessions);
        if (p.zone) return zoneStat(own, p).value ?? null;
        if (NET_METRICS[p.metric]) return netStats(own)?.[p.metric] ?? null;
        return (p.first ? firstStat(own, parseFunnel(p.first)[0], p.quantile ?? 50) : neverStat(own, parseFunnel(p.never)[0])).value ?? null;
      }
      if (p.metric === 'hours_played') return round(sessions.reduce((h, s) => h + s.cell.sec, 0) / FIXED.sec / 3600, 2);
      if (p.metric) return v[VERSION_METRIC[p.metric] || p.metric] ?? null;
      if (p.sum) return null;
      // Rates, averages, percentiles and counts per hour played, from the group's own sessions.
      if (p.rate || p.avg || p.of || p.per === '$hours') return groupStat(ctx, p, by, value, sessions);
      if (p.per === '$sessions' || p.per === '$players') {
        const [f] = parseFunnel(p.event);
        const sent = sessions.filter((s) => sentEvent(s, f));
        const base = p.per === '$players' ? v.players : v.sessions;
        return base ? round(((p.per === '$players' ? new Set(sent.map((s) => s.player_id)).size : sent.length) / base) * 100, 1) : null;
      }
      if (!p.per) return round(count(p.event) / n, 2);
      const base = count(p.per);
      return base ? round((count(p.event) / base) * 100, 1) : null;
    });
    return v;
  });
  // Steam build IDs only grow, so builds go in build order; branches in the order the range first saw them.
  if (prop) return list.sort((a, b) => b.sessions - a.sessions || (a.version < b.version ? -1 : 1));
  return list.sort((a, b) => (by === 'steam_build' ? Number(a.version) - Number(b.version) : 0) || a.first_seen - b.first_seen);
}

// One group of sessions (a Steam branch, a property's value) as a context of its own, for its zone, first, never and
// network stats: its sessions (their level attempts, for disconnect_pct), and as its cells each session's own cell
// (its frames, network windows and disconnects) holding its played seconds outside every zone, and its seconds per
// zone (zs) as cells of their own, as a session's own cell keeps no zone. They add up to the session's seconds, so
// hours played (disconnects_per_hour) are the group's.
function groupContext(ctx, sessions) {
  const cells = [];
  for (const s of sessions) {
    let rest = s.cell.sec;
    for (const [zone, sec] of Object.entries(s.zs || {})) {
      cells.push({ m: ctx.buckets[0], c: { zone, sec } });
      rest -= sec;
    }
    cells.push({ m: ctx.buckets[0], c: { ...s.cell, sec: Math.max(0, rest) } });
  }
  return { ...ctx, sessions: new Map(sessions.map((s) => [s.session_id, s])), cells, evIndex: null, zoneTime: undefined, hoursTotal: undefined, overviewCache: null, netStats: undefined };
}

// A stat panel's rate, average, percentile or count per hour played for one group of sessions (a Steam branch, a
// property's value): from the sessions' own counts and occurrences, as a split by that session fact reads them.
function groupStat(ctx, p, by, value, sessions) {
  const [f] = parseFunnel(p.event);
  if (p.rate || p.avg) {
    const m = measureOf(p);
    const g = measureBy(ctx, f, m, `$${by}`).groups.get(value);
    if (!g?.den) return null;
    return m.kind === 'avg' ? avgOf(g.num, g.den) : rateOf(g.num, g.den).rate;
  }
  const sub = { ...ctx, sessions: new Map(sessions.map((s) => [s.session_id, s])), evIndex: null, daily: null };
  if (p.of) return percentileFromOccurrences(sub, { ...f, value: f.value ?? undefined }, p.of, p.quantile);
  const hours = sessions.reduce((h, s) => h + s.cell.sec, 0) / FIXED.sec / 3600;
  return hours >= 0.1 ? round(sessions.reduce((n, s) => n + sessionEventCount(s, f), 0) / hours, 2) : null;
}

// The metrics both a version comparison and a playtest run report for one group of sessions (or their
// sessionStats()); frame time and renderer cost come from the rollup cells of those sessions' events.
function summarize(sessions, cells) {
  const st = Array.isArray(sessions) ? sessionStats(sessions) : sessions;
  const total = newCell();
  const levels = new Map();
  for (const c of cells) {
    mergeFrames(total, c);
    if (!c.fw || c.level == null) continue;
    if (!levels.has(c.level)) levels.set(c.level, { ...newCell(), key: c.level });
    mergeFrames(levels.get(c.level), c);
  }
  const sketch = total.ft;
  const frameSeconds = seconds(total);
  const levelP95 = {};
  for (const l of inFirstSeenOrder(levels)) levelP95[l.key] = round(l.ft.quantile(0.95), 2);
  const n = st.sessions || 1;
  return {
    sessions: st.sessions,
    players: st.players,
    first_seen: st.first_seen,
    last_seen: st.last_seen,
    avg_session_s: st.avg_session_s,
    avg_fps: frameSeconds ? round(total.frames / frameSeconds, 1) : null,
    level_attempts: st.starts,
    level_fails: st.fails,
    crash_free_pct: pct(st.sessions - st.crashed, st.sessions),
    error_free_pct: pct(st.sessions - st.errored, st.sessions),
    errors_per_session: round(st.errors / n, 2),
    frame_p50: round(sketch.quantile(0.5), 2),
    frame_p95: round(sketch.quantile(0.95), 2),
    frame_p99: round(sketch.quantile(0.99), 2),
    // Frames over 1.15× their own window's budget: each screen against its own refresh rate.
    pct_frames_over_budget: sketch.n ? round((total.over / sketch.n) * 100, 1) : null,
    hitches_per_min: frameSeconds ? round(st.hitches / (frameSeconds / 60), 2) : null,
    // Renderer cost per frame: on fast GPUs vsync hides a perf bug in frame time, these don't.
    draw_calls: total.calls[1] ? Math.round(meanOf(total.calls, FIXED.calls)) : null,
    render_cpu_ms: total.render[1] ? round(meanOf(total.render, FIXED.render), 2) : null,
    level_completion_pct: pct(st.completes, st.starts || 1),
    rage_quit_pct: pct(st.rage, st.sessions),
    deaths_per_session: round(st.deaths / n, 2),
    geometries_growth_per_level_load: st.geometries_growth_per_level_load,
    level_p95: levelP95,
    // The screens it ran on: the share of frame windows at each frame budget (1000 / refresh rate, in ms).
    frame_budgets: budgetShares(total.budgets),
  };
}

export function budgetShares(budgets) {
  const total = Object.values(budgets).reduce((a, n) => a + n, 0);
  return Object.fromEntries(
    Object.entries(budgets)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([b, n]) => [b, pct(n, total)]),
  );
}

// The frame time of the sessions `keep` picks, from their own frame windows: those whose screen ran at one frame
// budget (each session under the median of its windows' budgets, as by_display has it), or all of them (budget null),
// so groups that ran on different screens (120 Hz phones in one, 60 Hz in the other) compare like with like. Null for a
// daily context (no sessions) or under `min` sessions. Players only when every session sent a player ID.
export function framesOf(ctx, keep, budget = null, min = 3) {
  const cell = newCell();
  const players = new Set();
  let n = 0;
  let anonymous = false;
  for (const s of ctx.sessions.values()) {
    if (!s.cell.fw || !keep(s) || (budget != null && budgetMedian(s.cell.budgets) !== budget)) continue;
    mergeFrames(cell, s.cell);
    if (hasPlayerId(s)) players.add(s.player_id);
    else anonymous = true;
    n++;
  }
  if (n < min) return null;
  const secs = seconds(cell);
  return {
    sessions: n,
    players: anonymous ? null : players.size, // null: a session sent no player ID (anonymous mode), so count sessions
    p95: round(cell.ft.quantile(0.95), 2),
    pct_over_budget: cell.ft.n ? round((cell.over / cell.ft.n) * 100, 1) : 0,
    hitches_per_min: secs ? round(cell.hitches / (secs / 60), 2) : null,
    frame_budgets: budgetShares(cell.budgets),
  };
}

// The players among the sessions with frame windows that `keep` picks (at one frame budget, or all), without merging
// their frames: null in a daily context, or when one of them sent no player ID (count sessions then).
export function framesPlayers(ctx, keep, budget = null) {
  const ids = new Set();
  for (const s of ctx.sessions.values()) {
    if (!s.cell.fw || !keep(s) || (budget != null && budgetMedian(s.cell.budgets) !== budget)) continue;
    if (!hasPlayerId(s)) return null;
    ids.add(s.player_id);
  }
  return ids.size || null;
}

// One version's frame time on the devices that ran at one frame budget (framesOf).
export function versionFramesAt(ctx, version, budget, min = 3) {
  const f = framesOf(ctx, (s) => s.version === version, budget, min);
  return f && { sessions: f.sessions, frame_p95: f.p95, hitches_per_min: f.hitches_per_min };
}

// The session numbers summarize() reports, from a group of sessions (daily.js gives the same per version).
function sessionStats(sessions) {
  const st = { sessions: sessions.length, players: new Set(sessions.map((s) => s.player_id)).size, first_seen: Infinity, last_seen: 0, avg_session_s: meanSeconds(sessions), starts: 0, completes: 0, fails: 0, hitches: 0, crashed: 0, errored: 0, errors: 0, rage: 0, deaths: 0 };
  for (const s of sessions) {
    st.first_seen = Math.min(st.first_seen, s.start ?? s.first_ts);
    st.last_seen = Math.max(st.last_seen, s.last_ts);
    st.starts += Object.values(s.attempts).reduce((a, b) => a + b, 0);
    st.completes += s.completes;
    st.fails += s.fails;
    st.hitches += s.hitches;
    if (s.crashed) st.crashed++;
    if (s.errors !== 0) st.errored++;
    st.errors += s.errors;
    if (s.rage_quit) st.rage++;
    st.deaths += s.deaths;
  }
  st.geometries_growth_per_level_load = quantile(
    sessions.filter((s) => s.geo_first != null && s.level_loads >= 2).map((s) => (s.geo_last - s.geo_first) / (s.level_loads - 1)),
    0.5,
  );
  return st;
}

// ───────────────────────────── playtest ─────────────────────────────

// One summary for exactly the sessions a playtest run produced (buildContext filtered by q.sessions),
// with the per-level renderer cost and the error fingerprints a run-to-run comparison needs. A run plays one build, so
// an error whose function a compiler numbers (issue-ids.js) keeps the ID that build gave it, which baselines saved
// before it had one for every build hold and older versions of the CLI compare; `issue` is the one for every build.
export function playtestSummary(ctx) {
  const sessions = [...ctx.sessions.values()];
  const levels = {};
  const budgets = [];
  const all = new Sketch();
  const updateMs = [];
  for (const e of ctx.events) {
    if (e.type !== 'frame_window') continue;
    if (e.budget_ms) budgets.push(e.budget_ms);
    if (e.ft) all.merge(e.ft);
    // The game's own update code per frame (Godot's _process, Phaser's scene updates, Unity's Update).
    if (e.process_ms != null) updateMs.push(e.process_ms);
    if (e.level == null) continue;
    const l = slot(levels, e.level, () => ({ seconds: 0, calls: [], renderMs: [], updateMs: [], sketch: new Sketch() }));
    l.seconds += windowSeconds(e) || 0;
    if (e.draw_calls != null) l.calls.push(e.draw_calls);
    if (e.render_ms != null) l.renderMs.push(e.render_ms);
    if (e.process_ms != null) l.updateMs.push(e.process_ms);
    if (e.ft) l.sketch.merge(e.ft);
  }
  // Same definition as the dashboard: frames slower than 1.15× the display's frame budget. Unlike p95,
  // which jumps between vsync steps (16.7 → 33.3 ms) when ~5% of frames are slow, this moves smoothly.
  const budget = budgets.length ? median(budgets) : 1000 / 60;
  const overBudget = (sk) => round(sk.fractionAbove(budget * 1.15) * 100, 1);
  return {
    ...summarize(sessions, cellsOf(ctx).map(({ c }) => c)),
    frame_budget_ms: round(budget, 2),
    pct_frames_over_budget: overBudget(all),
    update_cpu_ms: updateMs.length ? round(avg(updateMs), 2) : null,
    crashes: sessions.filter((s) => s.crashed).length,
    deaths: sessions.reduce((a, s) => a + s.deaths, 0),
    levels: Object.fromEntries(
      naturalSort(Object.keys(levels)).map((k) => {
        const l = levels[k];
        return [k, { seconds: round(l.seconds, 1), frame_p95: round(l.sketch.quantile(0.95), 2), pct_frames_over_budget: overBudget(l.sketch), draw_calls: l.calls.length ? Math.round(avg(l.calls)) : null, render_cpu_ms: l.renderMs.length ? round(avg(l.renderMs), 2) : null, update_cpu_ms: l.updateMs.length ? round(avg(l.updateMs), 2) : null }];
      }),
    ),
    errors: errorIssues(ctx).map((i) => ({ fingerprint: i.fingerprints?.[0] ?? i.fingerprint, ...(i.fingerprints ? { issue: i.fingerprint } : {}), kind: i.kind, message: i.message, location: i.location, count: i.count, sessions: i.sessions })),
    runs: sessions.map(sessionSummary),
  };
}

// ───────────────────────────── helpers ─────────────────────────────

export function round(v, d = 2) {
  if (v == null || Number.isNaN(v) || !Number.isFinite(v)) return null;
  const m = 10 ** d;
  return Math.round(v * m) / m;
}

export function pct(a, b) {
  return b ? round((a / b) * 100, 1) : null;
}

export function avg(arr) {
  const xs = arr.filter(isNum);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

// Mean session length in seconds (sessionMs: less time away), from summed milliseconds (exact in any order, as
// daily rollups sum them).
export function meanSeconds(sessions) {
  if (!sessions.length) return null;
  let ms = 0;
  for (const s of sessions) ms += sessionMs(s);
  return round(ms / 1000 / sessions.length, 1);
}

export function median(arr) {
  return quantile(arr, 0.5);
}

export function quantile(arr, q) {
  const xs = arr.filter(isNum).sort((a, b) => a - b);
  if (!xs.length) return null;
  return round(xs[Math.min(xs.length - 1, Math.floor(q * xs.length))], 2);
}

export function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export function naturalSort(arr) {
  return arr.sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
}

function naturalSortBy(arr, key) {
  return arr.sort((a, b) => String(a[key]).localeCompare(String(b[key]), undefined, { numeric: true }));
}

// The platform a session ran on, for the performance breakdown and a board's $platform: Valve's hardware on its own,
// whatever OS the build is for (a Windows build runs on a Deck under Proton), else the OS, in the words the SDKs use
// (Windows, macOS, Linux, iOS, Android, SteamOS, ChromeOS, Web for an engine's web build…; other spellings of them are
// read as these). Steamworks names the hardware (steam_hardware) when the game uses it; otherwise the SDKs' own
// steam_deck tag finds a Deck. A console that says which one it is (the Roblox SDK reads it from its controller,
// device.console) is that console: Xbox or PlayStation, not Roblox's "Console".
const STEAM_PLATFORMS = { __proto__: null, deck: 'Steam Deck', machine: 'Steam Machine', frame: 'Steam Frame' };
const CONSOLES = new Set(['Xbox', 'PlayStation']);
const OS_NAMES = { __proto__: null, windows: 'Windows', win32: 'Windows', win64: 'Windows', macos: 'macOS', mac: 'macOS', osx: 'macOS', macosx: 'macOS', 'mac os x': 'macOS', linux: 'Linux', x11: 'Linux', ios: 'iOS', ipados: 'iOS', android: 'Android', steamos: 'SteamOS', chromeos: 'ChromeOS', tvos: 'tvOS', web: 'Web', html5: 'Web', webgl: 'Web' };
export function platformOf(dev) {
  if (STEAM_PLATFORMS[dev?.steam_hardware]) return STEAM_PLATFORMS[dev.steam_hardware];
  if (dev?.steam_deck === true) return 'Steam Deck';
  if (dev?.os === 'Console' && CONSOLES.has(dev.console)) return dev.console;
  const os = String(dev?.os ?? '').trim();
  return os ? (own(OS_NAMES, os.toLowerCase()) ?? os) : 'unknown';
}

// The browser a session ran in, for a board's $browser: the browser SDK's name for it (Chrome, Safari, Firefox, Edge,
// Opera, Other). The engine SDKs put their engine there instead, so their sessions are "Godot app" (no browser), or
// "Unity web build" for a web build, whose browser the engine doesn't say.
const ENGINES = new Set(['Godot', 'Unity', 'Unreal', 'GameMaker', 'Clay', 'Roblox']);
const WEB_OS = /^(web|html5|webgl|gx\.games|opera gx)$/i;
export function browserOf(dev) {
  const b = String(dev?.browser ?? '').trim();
  if (!b) return 'unknown';
  if (ENGINES.has(b)) return WEB_OS.test(String(dev?.os ?? '')) ? `${b} web build` : `${b} app`;
  return b;
}

// The Performance view's by_graphics rows (summarized groups keyed by graphicsOf): lowest setting to highest.
export function graphicsRows(rows) {
  return rows.sort((a, b) => graphicsRank(a.key) - graphicsRank(b.key) || b.sessions - a.sessions || (a.key < b.key ? -1 : 1));
}

function tierRank(t) {
  return { high: 0, mid: 1, low: 2, software: 3, unknown: 4 }[t] ?? 5;
}
