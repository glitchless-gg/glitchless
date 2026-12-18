// Per-session state: what every query needs to know about one session, folded from its events.
//
// The state is mergeable: folding a session's events in two parts and merging the two states gives the
// same state as folding all of them in order. So the raw path (indexSessions over the events of a range)
// and a store that keeps one state per session and minute (or hour) and merges the ones inside a range
// give identical sessions. Fields that depend on event order ("the last session_start", "the first frame
// window with geometries") keep the timestamp they were set at, and level/death events are kept as a list
// (`marks`) so the rage-quit state machine runs over them in order after merging.
//
// finalizeSession() then derives the fields the queries read (levels, attempts, last_fail, duration_s,
// rage_quit, crashed, p50/p95…), the same fields and values indexSessions always produced.

import { Sketch } from '../../packages/sdk/src/sketch.js';
import { newCell, addEvent, foldOne, mergeCell, cellToJSON, cellFromJSON, minuteOf, eventName, smallAttrs, overBudget, MINUTE, OTHER, ATTRS, FIXED } from './rollups.js';
import { addZoneWindow, mergeZoneSeconds } from './zones.js';
import { pageHosts } from './sites.js';
import { macSafariTier } from './gpu-tier.js';

// 'script' is a Godot GDScript runtime error, an Unreal Blueprint runtime error, and 'exception' an
// unhandled Unity exception: the function stops part way, like an uncaught JS exception.
// 'game_loop_stopped' is a Phaser or Babylon.js game whose loop died on an uncaught error: the screen froze, so the
// session crashed whatever the player did next. 'crash' is a game that died, sent on the next launch: the Unreal
// plugin and GameMaker write it down as the game goes, and the Godot addon finds the session it left running (and
// its crash handler's words, in a debug build). An Unreal 'ensure' is an error, not fatal.
export const FATAL_KINDS = new Set(['js', 'promise', 'webgl_context_lost', 'script', 'exception', 'game_loop_stopped', 'crash']);
const UNHANDLED_KINDS = new Set(['js', 'promise', 'script', 'exception', 'crash']);
const HALT_KINDS = new Set(['game_loop_stopped', 'crash']);
const RAGE_QUIT_WINDOW_MS = 20_000;
const CRASH_WINDOW_MS = 10_000;
// A frozen frame in a frame window that began this soon after the session started is the game starting up, not a
// crash: Godot 4.7 on macOS (Metal) stalls for about a second once, 1 to 4 s after the scene is ready, with or
// without Glitchless, and a check run that quits a few seconds in ends in the window holding it. For Godot that is a
// session's first three windows (they start at 0, 2 and 7 s: the first batch goes 2 s after init, then every 5 s).
const STARTUP_MS = 10_000;
// The longest frame that excuse covers. A startup hang longer than this (an Android "not responding" is 5 s) is the
// game failing to start, and a session that ends in it crashed.
const STARTUP_STALL_MS = 3_000;
// Play this long after the window with the freeze closed is the game going on. Sooner can be a goodbye: a game's own
// event as its page hides or it closes, just after the SDK closed the window. Play inside the window counts from the
// freeze itself the same way: this long after it, and this long before the window closed (playedSinceFreeze).
const PLAYED_ON_MS = 1_000;
// Time without a drawn frame that is a freeze by itself (the SDKs' frozen frame is over 700 ms). The SDKs never send the
// hang a session ends in: a long frame counts once a normal one follows it.
const FROZEN_MS = 700;
// Frozen frames a session keeps the time of, its latest: as many hitches as the SDKs send of one window.
const FREEZES = 3;
// Seconds with play a session keeps, its latest, each as the times of its first and last play. last_play alone can be a
// goodbye that hides the play before it; a goodbye's second on either side of the window's close touches three of these.
const PLAY_SECONDS = 4;
// Rage inputs a session keeps with their level, time and place (the funnel and the session show them), and how long
// before one a position sample may be to be its place.
const RAGE_INPUTS = 20;
const POS_NEAR_MS = 5_000;
// Time away a session's length keeps: the SDKs' session timeout, a player back within 5 minutes plays on in the
// same session (sessionMs).
const AWAY_MS = 5 * 60_000;
const NODE_COUNTS = ['nodes', 'orphan_nodes'];
// Custom events the SDKs send by themselves: not the game being played (see last_play).
const SDK_CUSTOM = new Set(['rage_input', 'screen_change', 'app_resume', 'webgl_context_restored', 'webgpu_device_restored', 'annotation', 'assets_loaded']);
// PlayCanvas and Babylon.js send a lost WebGPU device as a 'webgl_context_lost' error too, and its return under this
// name. Only PlayCanvas's means the game is back: it waits for the new device. Babylon.js (9.30) says it at once,
// before it has asked for one, and the canvas stays blank.
const DEVICE_BACK = 'webgpu_device_restored';
const WAITS_FOR_DEVICE = new Set(['playcanvas']);
// Context gauges (setContext) followed per session, to find counts that keep climbing (a leak). They are
// the game's own words, so capped.
const GAUGE_KEYS = 16;
// A gauge climbs when it ends within this share of its peak and its low point (the last time it was
// there) comes in the first half of its course: enemies go back to none between waves, a leak doesn't.
// Kept as first, last, peak and low point so states merge the same in any order.
const GAUGE_PEAK = 0.9;
const GAUGE_WINDOWS = 3; // frame windows (about 15 s) before a gauge's course says anything
const GAUGE_CLIMB = 50; // and how far it must climb, at least, to be a leak rather than a few objects

// Level and death events, in order: { ts, k: kind, level, cause, x, y, z, d: duration_s } (objects, so a
// missing field stays missing through JSON). An abandon is the player leaving a level before it ended
// (`level_abandon`, or a `level_fail` with the reserved cause `abandon`, SPEC §2): never a fail; `why` says what ended
// it when the SDK says (`disconnect`, A8). A start keeps the attempt's attributes (`a`, `level_start.attrs`, A7) and
// its run (`r`), which the outcome after it belongs to.
export const MARK = { start: 0, complete: 1, fail: 2, death: 3, abandon: 4 };
const MARK_OF = { level_start: MARK.start, level_complete: MARK.complete, level_fail: MARK.fail, death: MARK.death, level_abandon: MARK.abandon };
export const ABANDON_CAUSE = 'abandon';

// Custom events (`custom`, the game's own metrics, and counters), per name: { n, o, a, k }. n counts them (k: those
// that came from counters); o holds the earliest occurrences as [ts, attrs] (and the level, when it had one; a
// counter's adds the number of events it stands for, [ts, attrs, level, n], and one in a zone its zone, [ts, attrs,
// level, n, zone]), for ordered funnels and what reads
// attributes together (occurrences.js); a counts each attribute's values as { v: { value: count }, s, c } (s
// and c sum numeric values, fixed point, for an average), a list each of its elements as a value. Names, keys
// and values are the game's own words, so each is capped; past a cap the counts stay right but the
// detail goes under OTHER, and only the first EV.occurrences of a name take part in funnels.
export const EV = { names: 64, occurrences: 16, keys: ATTRS.keys, values: 40, scale: 1e3 };

export function newSession(e) {
  return {
    session_id: e.session_id,
    player_id: e.player_id,
    service: e.service,
    env: e.env,
    version: e.version,
    sdk: e.sdk ?? null,
    idAt: e.ts, // ts of the event the identity fields above came from (the session's first)
    idOrder: e.__order ?? null, // its arrival order, when a store knows it (orders sessions on ties)
    first_ts: e.ts,
    last_ts: e.ts,
    startAt: null, // last session_start: ts, device, session_type, page
    device: null,
    session_type: 'user',
    page: null, // the hosts of the page a web game ran on, { host, ref } (sites.js): where it was played
    endAt: null, // last session_end: ts, end_reason (set with it)
    marks: [],
    errors: 0,
    fatal_errors: 0,
    last_unhandled: null,
    halted: false, // the game stopped running (see HALT_KINDS)
    last_play: null, // ts of the last thing the game did (a level, a death, one of its own events)
    fwAt: null, // ts of the latest frame window (when it began), and whether it had a frozen frame
    fwFrozen: false,
    fwEnd: null, // [when that window began, when it closed, its frozen frames, its frames' ms]; null without its length (closedAt)
    ctxAt: null, // last loss or return of the WebGL context, or loss of the WebGPU device
    context_lost: false,
    rage_inputs: 0,
    annotations: [],
    ev: {},
    hitches: 0,
    frozen: 0,
    frames: 0,
    cell: newCell(), // this session's frame windows, for device breakdowns and its own p50/p95
    geo: null, // { first, firstAt, last, lastAt, max }
    tex: null, // textures, the same shape as geo
    gauges: {}, // { [key]: { first, firstAt, last, lastAt, max, min, minAt, windows } }
    nodes: {}, // { [key]: { first, firstAt, last, lastAt, prev, prevAt } } (addNodeCount)
    ttffAt: null,
    ttff: null,
    first_launch: null, // the load's first_launch: the first launch of this version on the device (engine SDKs)
    ttpAt: null,
    ttp: null,
    fwLevels: new Set(), // levels this session sent frame windows on (null for menus)
    minutes: new Set(), // minutes with any event, for players per time bucket
  };
}

export function addToSession(s, e) {
  if (e.ts < s.first_ts) s.first_ts = e.ts;
  if (e.ts > s.last_ts) s.last_ts = e.ts;
  s.minutes.add(minuteOf(e.ts));
  // Every event while a group is set carries it (A7): the group spans the session's events that carry it.
  for (const kind of GROUP_KINDS) if (e[kind]) touchGroup(s, kind, e[kind], e.ts);
  switch (e.type) {
    case 'session_start':
      s.startAt = e.ts;
      s.device = macSafariTier(e.device || null);
      s.session_type = e.session_type || 'user';
      s.page = pageHosts(e.page);
      // A game's server (A9): its tick rate, capacity, build, region and host, as it described itself.
      s.server = e.server || null;
      if (WAITS_FOR_DEVICE.has(e.engine?.name)) s.deviceWaits = true;
      if (e.props) addProps(s, e.props, e.ts);
      break;
    // A server's window (A9): its ticks with the session's other numbers, its memory and objects as gauges (a leak),
    // its ticks per level and players connected (falling behind when full), and per match slot (the lobby finding).
    case 'server_window':
      addServerWindow(s, e);
      break;
    // A later change of the session's properties (A6): only the keys that changed, null for one removed.
    case 'props':
      addProps(s, e.props, e.ts);
      break;
    case 'session_end':
      s.endAt = e.ts;
      s.end_reason = e.reason;
      break;
    case 'level_start':
    case 'level_complete':
    case 'level_fail':
      if (e.type === 'level_fail' && e.cause === ABANDON_CAUSE) {
        s.marks.push({ ts: e.ts, k: MARK.abandon, level: e.level, d: e.duration_s });
        break;
      }
      s.marks.push({ ts: e.ts, k: MARK_OF[e.type], level: e.level, cause: e.cause, d: e.duration_s, ...(e.type === 'level_start' ? startOf(e) : {}) });
      played(s, e.ts);
      break;
    // Not play: the SDKs send it themselves when the game goes to the background or closes mid-level.
    case 'level_abandon':
      s.marks.push({ ts: e.ts, k: MARK.abandon, level: e.level, d: e.duration_s, ...(e.reason === 'disconnect' ? { why: 'disconnect' } : {}) });
      break;
    // A match, party or run set or ended (A7): its attributes, and an ended one's end.
    case 'group':
      if (e.id) touchGroup(s, e.kind, e.id, e.ts, e.attrs);
      else if (e.ended) touchGroup(s, e.kind, e.ended, e.ts);
      break;
    case 'death':
      s.marks.push({ ts: e.ts, k: MARK.death, level: e.level, cause: e.cause, x: e.x, y: e.y, z: e.z, ...(e.zone ? { zone: e.zone } : {}) });
      played(s, e.ts);
      break;
    case 'error':
      s.errors++;
      if (FATAL_KINDS.has(e.kind)) s.fatal_errors++;
      if (e.kind === 'webgl_context_lost') setContext(s, e.ts, true);
      if (UNHANDLED_KINDS.has(e.kind)) s.last_unhandled = e.ts;
      if (HALT_KINDS.has(e.kind)) s.halted = true;
      break;
    case 'custom':
      if (e.name === 'webgl_context_restored') setContext(s, e.ts, false);
      if (e.name === DEVICE_BACK) s.deviceBack = Math.max(s.deviceBack ?? 0, e.ts);
      if (e.name === 'rage_input') addRageInput(s, e);
      if (e.name === 'annotation') s.annotations.push({ ts: e.ts, note: e.attrs?.note });
      if (!SDK_CUSTOM.has(e.name)) played(s, e.ts);
      addCustom(s, e);
      break;
    // A window's counters (A5): play, and n custom events per entry.
    case 'counts':
      if (e.counts?.length) played(s, e.ts);
      for (const c of e.counts || []) if (isNum(c?.first_ts)) s.plays = latestPlays(s.plays, [c.first_ts]);
      addCounted(s, e);
      break;
    // A dropped and a restored connection (A8): counted with the session's network windows, and listed (at most DISC).
    case 'disconnect':
      addEvent(s.cell, e);
      if ((s.disc ||= []).length < DISC) s.disc.push({ ts: e.ts, reason: e.reason ?? 'other', level: e.level ?? null, ...(e.match ? { match: e.match } : {}) });
      break;
    case 'reconnect':
      addEvent(s.cell, e);
      break;
    case 'frame_window':
      addEvent(s.cell, e);
      if (e.match && e.net && !e.net.host && Number.isFinite(e.net.rtt_p50)) addSlot(s, e.match, e.ts, e.level, [Math.round(e.net.rtt_p50), 1]);
      if (isNum(e.frames)) s.frames += e.frames;
      s.hitches += e.hitches || 0;
      s.frozen += e.frozen || 0;
      s.fwLevels.add(e.level);
      // Its played seconds per zone (zones.js `zs`): time in each zone, per session.
      addZoneWindow(s, e);
      if (s.fwAt == null || e.ts >= s.fwAt) [s.fwAt, s.fwFrozen, s.fwEnd] = [e.ts, (e.frozen || 0) > 0, isNum(e.duration_s) && e.duration_s > 0 ? [e.ts, e.ts + Math.round(e.duration_s * 1000), isNum(e.frozen) ? e.frozen : null, isNum(e.ft?.s) ? Math.round(e.ft.s) : null] : null];
      if (e.geometries != null) s.geo = addCount(s.geo, e.geometries, e.ts);
      if (isNum(e.textures)) s.tex = addCount(s.tex, e.textures, e.ts);
      for (const [k, v] of Object.entries(e.ctx || {})) {
        if (!isNum(v)) continue;
        if (s.gauges[k]) s.gauges[k] = mergeGauge(s.gauges[k], gaugeAt(v, e.ts));
        else if (Object.keys(s.gauges).length < GAUGE_KEYS) s.gauges[k] = gaugeAt(v, e.ts);
      }
      // The Godot SDK sends scene-tree counts instead of three.js geometries.
      for (const k of NODE_COUNTS) if (isNum(e[k])) s.nodes[k] = addNodeCount(s.nodes[k], e[k], e.ts);
      break;
    // Counted with its frame window; a frozen frame's time is kept, for the play after it (playedSinceFreeze).
    case 'hitch':
      if (e.frozen > 0) s.freezes = latestFreezes(s.freezes, [e.ts]);
      break;
    // Positions (when the game sends them): only the latest is kept here, for the place of a rage input.
    case 'pos':
      for (const p of Array.isArray(e.pts) ? e.pts : []) if (Array.isArray(p) && isNum(p[0])) addPosition(s, [p[0], e.level ?? null, p[1], p[2], p[3]]);
      break;
    case 'load':
      if (e.ttff_ms != null) [s.ttffAt, s.ttff, s.first_launch] = [e.ts, e.ttff_ms, typeof e.first_launch === 'boolean' ? e.first_launch : null];
      if (e.ttp_ms != null) [s.ttpAt, s.ttp] = [e.ts, e.ttp_ms];
      break;
  }
  return s;
}

function played(s, ts) {
  if (s.last_play == null || ts > s.last_play) s.last_play = ts;
  s.plays = latestPlays(s.plays, [ts]);
}

// Two lists of times merged into a new one, oldest first. Both keep the same whatever order the parts come in: the
// latest FREEZES frozen frames (a time both have is one frame), and the first and last play of each of the latest
// PLAY_SECONDS seconds of the clock with any.
function latestFreezes(a, b) {
  return [...new Set([...(a || []), ...(b || [])])].sort((x, y) => x - y).slice(-FREEZES);
}

function latestPlays(a, b) {
  const seconds = new Map();
  for (const ts of [...new Set([...(a || []), ...(b || [])])].sort((x, y) => x - y)) {
    const second = Math.floor(ts / 1000);
    seconds.set(second, seconds.has(second) ? [seconds.get(second)[0], ts] : [ts]);
  }
  return [...seconds.values()].slice(-PLAY_SECONDS).flat();
}

// Rage inputs (the SDKs' rage_input: one key mashed), in time order: { ts, level, key, n (presses), pt, x, y, z }, the
// first RAGE_INPUTS of a session. Each takes its place from the session's latest position sample on its level at most
// POS_NEAR_MS before it (pt is that sample's time); `lastPos` is the session's latest sample, [ts, level, x, y, z]. A
// store's parts of a session split by time, so merging finds an input's sample in its own part or as the earlier part's
// latest (mergeSession).
function addRageInput(s, e) {
  s.rage_inputs++;
  const a = e.attrs || {};
  const r = { ts: e.ts, level: e.level ?? null, key: a.key == null ? null : String(a.key).slice(0, 32), n: isNum(a.count) ? a.count : null };
  placeAt(r, s.lastPos);
  s.rin = mergeByTs(s.rin || [], [r], (x) => x.ts).slice(0, RAGE_INPUTS);
}

function addPosition(s, p) {
  if (!s.lastPos || p[0] >= s.lastPos[0]) s.lastPos = p;
  for (const r of s.rin || []) placeAt(r, p);
}

// r takes p as its place when p is on its level, before it, within POS_NEAR_MS, and later than the place it has.
function placeAt(r, p) {
  if (!p || p[0] > r.ts || r.ts - p[0] > POS_NEAR_MS || (p[1] ?? null) !== r.level) return;
  if (r.pt != null && r.pt >= p[0]) return;
  [r.pt, r.x, r.y, r.z] = [p[0], p[2] ?? null, p[3] ?? null, p[4] ?? null];
}

// A session's rage inputs, as kept; a session stored before they were kept has its first ones from its custom events'
// occurrences (time, level and key, without a place).
export function rageInputsOf(s) {
  if (s.rin) return s.rin;
  return (s.ev?.rage_input?.o || []).map(([ts, a, level]) => ({ ts, level: level ?? null, key: a?.key ?? null, n: isNum(a?.count) ? a.count : null }));
}

// A session's ping in each 30-second slot of each match it played (A8, finding 1: a whole lobby lagging at once points
// to the server, one player alone to their connection): { [match]: { l: its level, s: { [slot]: [sum, n] } } }, slots
// counted from the epoch so every session of a match shares them, the windows' median round trips summed. A server
// session (A9) keeps its ticks the same way: [tick p95 sum, windows, players, net objects]. At most SLOT_MATCHES
// matches and SLOT_COUNT slots each.
export const SLOT_MS = 30_000;
const SLOT_MATCHES = 8;
const SLOT_COUNT = 480;
const DISC = 20;
export function addSlot(s, match, ts, level, x) {
  const all = (s.mslots ||= {});
  let m = own(all, match);
  if (!m) {
    if (match === '__proto__' || Object.keys(all).length >= SLOT_MATCHES) return;
    m = all[match] = { l: level ?? null, s: {} };
  }
  if (m.l == null && level != null) m.l = level;
  const i = Math.floor(ts / SLOT_MS);
  const have = m.s[i];
  if (have) mergeSlot(have, x);
  else if (Object.keys(m.s).length < SLOT_COUNT) m.s[i] = [...x];
}

// Sums add; players and net objects (a server's) keep the highest.
function mergeSlot(have, x) {
  have[0] += x[0];
  have[1] += x[1];
  for (let k = 2; k < x.length; k++) have[k] = Math.max(have[k] ?? 0, x[k] ?? 0);
}

function mergeSlots(a, b) {
  for (const [match, m] of Object.entries(b || {})) {
    for (const [i, x] of Object.entries(m.s)) {
      const all = (a.mslots ||= {});
      let into = own(all, match);
      if (!into) {
        if (match === '__proto__' || Object.keys(all).length >= SLOT_MATCHES) break;
        into = all[match] = { l: m.l, s: {} };
      }
      if (into.l == null) into.l = m.l;
      if (into.s[i]) mergeSlot(into.s[i], x);
      else if (Object.keys(into.s).length < SLOT_COUNT) into.s[i] = [...x];
    }
  }
}

function addServerWindow(s, e) {
  addEvent(s.cell, e);
  for (const [k, v] of [['mem_mb', e.mem_mb], ['net_objects', e.net_objects], ...Object.entries(e.ctx || {})]) {
    if (!isNum(v)) continue;
    if (s.gauges[k]) s.gauges[k] = mergeGauge(s.gauges[k], gaugeAt(v, e.ts));
    else if (Object.keys(s.gauges).length < GAUGE_KEYS) s.gauges[k] = gaugeAt(v, e.ts);
  }
  if (isNum(e.players)) {
    const levels = (s.svl ||= {});
    const level = e.level ?? '(none)';
    const byPlayers = levels[level] ?? (Object.keys(levels).length < SV_LEVELS ? (levels[level] = {}) : null);
    if (byPlayers && (byPlayers[e.players] || Object.keys(byPlayers).length < SV_PLAYERS)) {
      const x = (byPlayers[e.players] ||= [0, 0, 0, 0, 0]);
      x[0]++;
      if (overBudget(e)) x[1]++;
      x[2] += isNum(e.ticks) ? e.ticks : 0;
      x[3] += isNum(e.late) ? e.late : 0;
      x[4] = (x[4] || 0) + (isNum(e.tick_p95) ? e.tick_p95 : 0);
    }
    if (s.svLast == null || e.ts >= s.svLast[0]) s.svLast = [e.ts, e.players];
  }
  if (e.match && isNum(e.tick_p95)) addSlot(s, e.match, e.ts, e.level, [e.tick_p95, 1, isNum(e.players) ? e.players : 0, isNum(e.net_objects) ? e.net_objects : 0]);
}

// A server's windows per level and players connected: { [level]: { [players]: [windows, over budget, ticks, late, the
// windows' tick p95 added up] } }.
const SV_LEVELS = 16;
const SV_PLAYERS = 256;
function mergeServerLevels(a, b) {
  for (const [level, byPlayers] of Object.entries(b || {})) {
    const into = (a.svl ||= {})[level] ?? (Object.keys(a.svl).length < SV_LEVELS ? (a.svl[level] = {}) : null);
    if (!into) continue;
    for (const [players, x] of Object.entries(byPlayers)) {
      if (!into[players] && Object.keys(into).length >= SV_PLAYERS) continue;
      const y = (into[players] ||= [0, 0, 0, 0, 0]);
      for (let k = 0; k < 5; k++) y[k] = (y[k] || 0) + (x[k] || 0);
    }
  }
}

// A level start's attempt: its attributes (as a custom event's, smallAttrs) and the run it is in.
function startOf(e) {
  const a = e.attrs ? smallAttrs(e.attrs) : null;
  return { ...(a && Object.keys(a).length ? { a } : {}), ...(e.run ? { r: e.run } : {}) };
}

// The session's groups (A7): [{ kind, id, from, to, attrs? }], each from the first to the last event that carried it
// (or set or ended it), with the attributes it was set with. At most GROUPS; merged by kind and id.
const GROUP_KINDS = ['match', 'party', 'run'];
const GROUPS = 32;
function touchGroup(s, kind, id, ts, attrs = null) {
  addGroup((s.groups ||= []), { kind, id, from: ts, to: ts, ...(attrs ? { attrs, at: ts } : {}) });
}

function addGroup(groups, g) {
  const have = groups.find((x) => x.kind === g.kind && x.id === g.id);
  if (!have) {
    if (groups.length < GROUPS) groups.push({ ...g });
    return;
  }
  if (g.from < have.from) have.from = g.from;
  if (g.to > have.to) have.to = g.to;
  if (g.attrs && (have.at == null || g.at < have.at)) [have.attrs, have.at] = [g.attrs, g.at];
}

// Session properties (A6): { key: [value, ts] }, the latest value of each key by time (null once removed), so a
// session has one value per property however its events are folded and merged. At most PROPS keys.
const PROPS = 12;
function addProps(s, props, ts) {
  for (const [k, v] of Object.entries(props || {})) setProp((s.props ||= {}), k, [v ?? null, ts]);
}

function setProp(props, k, x) {
  const have = props[k];
  if (!have) {
    if (Object.keys(props).length < PROPS) props[k] = x;
  } else if (x[1] >= have[1]) props[k] = x;
}

// A count that is read once per frame window (geometries, textures): its first, last and highest value.
function addCount(c, v, ts) {
  if (!c) return { first: v, firstAt: ts, last: v, lastAt: ts, max: Math.max(0, v) };
  [c.last, c.lastAt, c.max] = [v, ts, Math.max(c.max, v)];
  return c;
}

function mergeCount(a, b) {
  if (!b) return a;
  if (!a) return { ...b };
  if (b.firstAt < a.firstAt) [a.first, a.firstAt] = [b.first, b.firstAt];
  if (b.lastAt >= a.lastAt) [a.last, a.lastAt] = [b.last, b.lastAt];
  a.max = Math.max(a.max, b.max);
  return a;
}

// One frame window's scene-tree count (Godot's nodes, orphan_nodes) added to its course: the earliest, the latest (the
// later on a tie) and the one before the latest (prev), each with its window's ts. Two parts merge by adding one's
// three to the other's (into nothing, a copy), so a part stored before prev was kept still gives its latest as the
// merged prev.
function addNodeCount(n, v, ts) {
  if (!n) return { first: v, firstAt: ts, last: v, lastAt: ts };
  if (ts < n.firstAt) [n.first, n.firstAt] = [v, ts];
  if (ts >= n.lastAt) {
    if (ts > n.lastAt) [n.prev, n.prevAt] = [n.last, n.lastAt];
    [n.last, n.lastAt] = [v, ts];
  } else if (n.prevAt == null || ts > n.prevAt) [n.prev, n.prevAt] = [v, ts];
  return n;
}

// The Godot addon versions whose last frame window, on get_tree().quit(), counted the scene after Godot had taken it
// out of the tree: 0.7.0 and before (glitchless.gd's _shutdown keeps play's counts since).
function countsOnQuit(sdk) {
  const m = /^glitchless-godot\/(\d+)\.(\d+)\.(\d+)/.exec(sdk || '');
  return !!m && Number(m[1]) * 1e6 + Number(m[2]) * 1e3 + Number(m[3]) <= 7000;
}

// One frame window's value of a gauge, and two parts of a gauge's course merged: the earliest value, the
// latest (the later part on a tie), the peak, and the low point with the last time it was there.
function gaugeAt(v, ts) {
  return { first: v, firstAt: ts, last: v, lastAt: ts, max: v, min: v, minAt: ts, windows: 1 };
}

function mergeGauge(a, b) {
  const [first, firstAt] = b.firstAt < a.firstAt ? [b.first, b.firstAt] : [a.first, a.firstAt];
  const [last, lastAt] = b.lastAt >= a.lastAt ? [b.last, b.lastAt] : [a.last, a.lastAt];
  const [min, minAt] = b.min < a.min ? [b.min, b.minAt] : a.min < b.min ? [a.min, a.minAt] : [a.min, Math.max(a.minAt, b.minAt)];
  return { first, firstAt, last, lastAt, max: Math.max(a.max, b.max), min, minAt, windows: a.windows + b.windows };
}

function setContext(s, ts, lost) {
  s.ctxAt = ts;
  s.context_lost = lost;
}

function addCustom(s, e) {
  if (typeof e.name !== 'string' || !e.name) return;
  const name = eventName(e.name);
  let v = own(s.ev, name);
  if (!v) {
    if (name === '__proto__' || Object.keys(s.ev).length >= EV.names) return;
    v = s.ev[name] = { n: 0, o: [], a: {} };
  }
  const attrs = smallAttrs(e.attrs);
  v.n++;
  v.o = mergeByTs(v.o, [e.zone ? [e.ts, attrs, e.level ?? null, 1, e.zone] : e.level == null ? [e.ts, attrs] : [e.ts, attrs, e.level]], (x) => x[0]).slice(0, EV.occurrences);
  for (const [k, value] of Object.entries(attrs)) {
    if (Array.isArray(value)) countAttr(v.a, k, { v: Object.fromEntries(value.map((x) => [String(x), 1])) });
    else countAttr(v.a, k, { v: { [String(value)]: 1 }, ...(typeof value === 'number' ? { s: Math.round(value * EV.scale), c: 1 } : {}) });
  }
}

// A window's counters (SPEC §2 counts): each entry is `n` events of its name with its words and flags, its numbers
// their sums. It keeps one occurrence, at its first_ts, that stands for its n events (the occurrence's 4th element), so
// a funnel step a counter reaches is reached at its first one, and what reads occurrences weighs it by n. `k` counts
// the name's events that came from counters.
function addCounted(s, e) {
  for (const c of e.counts || []) {
    if (typeof c?.name !== 'string' || !c.name || !(c.n >= 1)) continue;
    const name = eventName(c.name);
    let v = own(s.ev, name);
    if (!v) {
      if (name === '__proto__' || Object.keys(s.ev).length >= EV.names) continue;
      v = s.ev[name] = { n: 0, o: [], a: {} };
    }
    const attrs = smallAttrs(c.attrs);
    v.n += c.n;
    v.k = (v.k || 0) + c.n;
    v.o = mergeByTs(v.o, [e.zone ? [c.first_ts ?? e.ts, attrs, e.level ?? null, c.n, e.zone] : [c.first_ts ?? e.ts, attrs, e.level ?? null, c.n]], (x) => x[0]).slice(0, EV.occurrences);
    for (const [k, value] of Object.entries(attrs)) countAttr(v.a, k, { v: { [String(value)]: c.n } });
    for (const [k, sum] of Object.entries(c.sums || {})) if (isNum(sum)) countAttr(v.a, k, { v: {}, s: Math.round(sum * EV.scale), c: c.n });
  }
}

// Add one attribute's counts ({ v, s, c }) into a name's attributes.
function countAttr(a, key, add) {
  let t = own(a, key);
  if (!t) {
    if (key === '__proto__' || Object.keys(a).length >= EV.keys) return;
    t = a[key] = { v: {} };
  }
  for (const [value, k] of Object.entries(add.v)) {
    if (value === '__proto__') continue;
    const label = Object.hasOwn(t.v, value) || Object.keys(t.v).length < EV.values ? value : OTHER;
    t.v[label] = (own(t.v, label) || 0) + k;
  }
  if (add.c) {
    t.s = (t.s || 0) + add.s;
    t.c = (t.c || 0) + add.c;
  }
}

function mergeCustom(a, b) {
  for (const [name, bv] of Object.entries(b || {})) {
    let av = own(a, name);
    if (!av) {
      if (name === '__proto__' || Object.keys(a).length >= EV.names) continue;
      av = a[name] = { n: 0, o: [], a: {} };
    }
    av.n += bv.n;
    if (bv.k) av.k = (av.k || 0) + bv.k;
    av.o = mergeByTs(av.o, bv.o, (x) => x[0]).slice(0, EV.occurrences);
    for (const [k, t] of Object.entries(bv.a)) countAttr(av.a, k, t);
  }
}

// Merge `b` into `a`. Where both set an order-dependent field, the later timestamp wins, and on a tie
// `b` (merge later states as `b`: they hold events that arrived later).
export function mergeSession(a, b) {
  if (b.idAt < a.idAt) for (const k of ['session_id', 'player_id', 'service', 'env', 'version', 'sdk', 'idAt', 'idOrder']) a[k] = b[k];
  if (b.first_ts < a.first_ts) a.first_ts = b.first_ts;
  if (b.last_ts > a.last_ts) a.last_ts = b.last_ts;
  if (b.startAt != null && (a.startAt == null || b.startAt >= a.startAt)) {
    a.startAt = b.startAt;
    a.device = b.device;
    a.session_type = b.session_type;
    a.page = b.page ?? null;
    a.server = b.server ?? null;
  }
  if (b.svl) mergeServerLevels(a, b.svl);
  if (b.svLast && (a.svLast == null || b.svLast[0] >= a.svLast[0])) a.svLast = b.svLast;
  if (b.endAt != null && (a.endAt == null || b.endAt >= a.endAt)) {
    a.endAt = b.endAt;
    a.end_reason = b.end_reason;
  }
  a.marks = mergeByTs(a.marks, b.marks, (m) => m.ts);
  a.errors += b.errors;
  a.fatal_errors += b.fatal_errors;
  if (b.last_unhandled != null && (a.last_unhandled == null || b.last_unhandled > a.last_unhandled)) a.last_unhandled = b.last_unhandled;
  if (b.ctxAt != null && (a.ctxAt == null || b.ctxAt >= a.ctxAt)) setContext(a, b.ctxAt, b.context_lost);
  if (b.deviceWaits) a.deviceWaits = true;
  if (b.deviceBack != null) a.deviceBack = Math.max(a.deviceBack ?? 0, b.deviceBack);
  a.halted = !!(a.halted || b.halted);
  if (b.last_play != null && (a.last_play == null || b.last_play > a.last_play)) a.last_play = b.last_play;
  if (b.plays) a.plays = latestPlays(a.plays, b.plays);
  if (b.freezes) a.freezes = latestFreezes(a.freezes, b.freezes);
  if (b.fwAt != null && (a.fwAt == null || b.fwAt >= a.fwAt)) [a.fwAt, a.fwFrozen, a.fwEnd] = [b.fwAt, b.fwFrozen, b.fwEnd ?? null];
  a.rage_inputs += b.rage_inputs;
  if (a.rin?.length || b.rin?.length) {
    const theirs = (b.rin || []).map((r) => ({ ...r }));
    for (const r of a.rin || []) placeAt(r, b.lastPos);
    for (const r of theirs) placeAt(r, a.lastPos);
    a.rin = mergeByTs(a.rin || [], theirs, (x) => x.ts).slice(0, RAGE_INPUTS);
  }
  if (b.lastPos && (!a.lastPos || b.lastPos[0] >= a.lastPos[0])) a.lastPos = b.lastPos;
  for (const [k, x] of Object.entries(b.props || {})) setProp((a.props ||= {}), k, x);
  for (const g of b.groups || []) addGroup((a.groups ||= []), g);
  if (b.mslots) mergeSlots(a, b.mslots);
  if (b.disc?.length) a.disc = mergeByTs(a.disc || [], b.disc, (x) => x.ts).slice(0, DISC);
  a.annotations = mergeByTs(a.annotations, b.annotations, (x) => x.ts);
  mergeCustom((a.ev ||= {}), b.ev);
  a.hitches += b.hitches;
  a.frozen += b.frozen;
  a.frames += b.frames;
  mergeCell(a.cell, b.cell);
  mergeZoneSeconds(a, b.zs);
  a.geo = mergeCount(a.geo, b.geo);
  a.tex = mergeCount(a.tex, b.tex);
  for (const [k, g] of Object.entries(b.gauges || {})) {
    if (a.gauges[k]) a.gauges[k] = mergeGauge(a.gauges[k], g);
    else if (Object.keys(a.gauges).length < GAUGE_KEYS) a.gauges[k] = { ...g };
  }
  for (const [k, n] of Object.entries(b.nodes)) {
    const m = a.nodes[k];
    if (!m) a.nodes[k] = { ...n };
    else for (const [v, at] of [[n.first, n.firstAt], [n.prev, n.prevAt], [n.last, n.lastAt]]) if (at != null) addNodeCount(m, v, at);
  }
  if (b.ttffAt != null && (a.ttffAt == null || b.ttffAt >= a.ttffAt)) [a.ttffAt, a.ttff, a.first_launch] = [b.ttffAt, b.ttff, b.first_launch ?? null];
  if (b.ttpAt != null && (a.ttpAt == null || b.ttpAt >= a.ttpAt)) [a.ttpAt, a.ttp] = [b.ttpAt, b.ttp];
  for (const l of b.fwLevels) a.fwLevels.add(l);
  for (const m of b.minutes) a.minutes.add(m);
  return a;
}

// Derive what the queries read. Safe to call once per state; merge before finalizing.
export function finalizeSession(s) {
  s.start = s.startAt;
  s.end = s.endAt;
  s.ended = s.endAt != null;
  s.levels = new Set();
  s.completed = new Set();
  s.attempts = {};
  s.level_loads = 0;
  s.completes = 0;
  s.fails = 0;
  s.deaths = 0;
  s.last_fail = null;
  // Abandons per level. One counts once its attempt is over (the next level_start, or the session's end); if the
  // level goes on instead (a complete, fail or death on it: the player came back from the background and played
  // on), the SDK's abandon was early and is dropped. Two in a row before anything else are one.
  s.abandons = 0;
  s.abandoned = {};
  // Attempts a disconnect ended (A8: an abandon with reason disconnect), per level: never a fail, never a quit.
  s.dropped = {};
  const pending = new Map(); // level → what ended it, if the SDK said
  const settle = (level) => {
    if (!pending.has(level)) return;
    const why = pending.get(level);
    pending.delete(level);
    s.abandons++;
    s.abandoned[level] = (s.abandoned[level] || 0) + 1;
    if (why === 'disconnect') s.dropped[level] = (s.dropped[level] || 0) + 1;
  };
  for (const { ts, k: kind, level, cause, x, y, z, why } of s.marks) {
    if (kind === MARK.abandon) {
      pending.set(level, why ?? null);
      continue;
    }
    if (kind === MARK.start) settle(level);
    else pending.delete(level);
    if (kind === MARK.start) {
      s.levels.add(level);
      s.attempts[level] = (s.attempts[level] || 0) + 1;
      s.level_loads++;
      s.last_fail = null;
    } else if (kind === MARK.complete) {
      s.completed.add(level);
      s.completes++;
      s.last_fail = null;
    } else if (kind === MARK.fail) {
      s.fails++;
      // A fail takes its place from the death before it; `dts` says which death that was, so a rage quit
      // can be put on the map where it happened even when the game sent a level_fail after the death.
      s.last_fail = { ts, level, cause, x: s.last_fail?.x, y: s.last_fail?.y, z: s.last_fail?.z, dts: s.last_fail?.dts };
    } else if (kind === MARK.death) {
      s.deaths++;
      s.last_fail = { ts, level, cause, x, y, z, dts: ts };
    }
  }
  for (const level of [...pending.keys()]) settle(level);
  s.groups = (s.groups || []).sort((x, y) => x.from - y.from);
  s.sketch = s.cell.ft;
  s.geo_first = s.geo ? s.geo.first : null;
  s.geo_last = s.geo ? s.geo.last : null;
  s.geo_max = s.geo ? s.geo.max : null;
  s.tex_first = s.tex ? s.tex.first : null;
  s.tex_last = s.tex ? s.tex.last : null;
  // Gauges followed long enough to judge, and those that only climbed: ending at their peak, far above where
  // they started, without going back to their low after the first half. Enemies come and go; a leak grows.
  s.gauge_seen = [];
  s.gauge_climbs = {};
  for (const [k, g] of Object.entries(s.gauges || {})) {
    if (g.windows < GAUGE_WINDOWS) continue;
    s.gauge_seen.push(k);
    const lowEarly = g.minAt - g.firstAt <= (g.lastAt - g.firstAt) / 2;
    if (lowEarly && g.last >= g.max * GAUGE_PEAK && g.last >= Math.max(g.first * 4, g.first + GAUGE_CLIMB)) s.gauge_climbs[k] = { first: g.first, last: g.last };
  }
  // Scene-tree counts from the session's first frame window to its last. The Godot addon up to 0.7.0 counted the
  // window a get_tree().quit() closed (session_end reason quit) in its autoload's _exit_tree, after Godot had taken the
  // scene out of the tree, so that window read the whole level as orphan nodes and the tree as empty: for those
  // sessions the window before it stands in. Every other session keeps its last window, and so does one with no
  // window before it kept (a state stored before prev was).
  const torn = s.endAt != null && s.end_reason === 'quit' && countsOnQuit(s.sdk);
  s.node_counts = {};
  for (const [k, n] of Object.entries(s.nodes)) {
    const skip = torn && n.lastAt < s.endAt && n.prevAt != null;
    s.node_counts[k] = { first: n.first, last: skip ? n.prev : n.last };
  }
  // The session's properties as they stand at its end (A6): what splits and filters read.
  s.prop = Object.fromEntries(Object.entries(s.props || {}).filter(([, [v]]) => v != null).map(([k, [v]]) => [k, v]));
  const end = s.end ?? s.last_ts;
  s.duration_s = sessionMs(s) / 1000;
  // The end has to come after the fail: a fail the game logged as it closed, after the session had ended (a
  // level torn down as the app quits), is not the player quitting in anger.
  s.rage_quit = !!(s.ended && s.last_fail && s.last_fail.ts <= end && end - s.last_fail.ts <= RAGE_QUIT_WINDOW_MS);
  s.rage = s.rage_quit ? s.last_fail : null;
  // Game-aware crash: the run actually broke. The WebGL context or WebGPU device was lost for good, the game loop stopped,
  // the player left soon after a frozen frame, or an unhandled error came right before the end with nothing
  // played after it. A long frame the game recovered from (a shader compile, a level load) is a hitch, and
  // an error the player kept playing through (a weapon that throws on some shots) didn't end the session.
  // A frozen frame in a window that began in the session's first STARTUP_MS is the game starting up, whenever the
  // session ended, as long as no frame of the session took over STARTUP_STALL_MS. It needs the session's start: a
  // store that read only part of a session (one that began before the range) has none, and the rule then holds as
  // before. Only fields the state already kept, so states stored before this read the same way.
  const brokeAtEnd = !!(s.last_unhandled && s.ended && end - s.last_unhandled <= CRASH_WINDOW_MS && !(s.last_play > s.last_unhandled));
  const startingUp = s.start != null && s.fwAt - s.start < STARTUP_MS && s.sketch.max <= STARTUP_STALL_MS;
  // A freeze in the last window is no crash when the game was played after that window closed, or when the session
  // ended over CRASH_WINDOW_MS after: no frames are timed in a background tab or without focus, so a freeze long
  // before a clean end can still be in the last window. Nor when it was played inside the window, after the freeze.
  // Without the window's closing time the rule holds as before.
  const closed = closedAt(s);
  const wentOn = closed != null && ((s.last_play <= end && s.last_play - closed > PLAYED_ON_MS) || end - closed > CRASH_WINDOW_MS || playedSinceFreeze(s, closed, end));
  const frozeAtEnd = !!(s.ended && s.fwFrozen && !startingUp && !wentOn);
  // Lost for good: code that doesn't know deviceBack (a lake rolled back) can only read it as that.
  const lostForGood = s.context_lost && !(s.deviceWaits && s.deviceBack > s.ctxAt);
  s.crashed = lostForGood || !!s.halted || frozeAtEnd || brokeAtEnd;
  s.p95 = s.sketch.quantile(0.95);
  s.p50 = s.sketch.quantile(0.5);
  return s;
}

// When a session's latest frame window closed, or null when the state can't say: a window sent without its length, a
// state stored before fwEnd was kept, or one merged since by code that doesn't know it (a lake rolled back), which
// moves fwAt and leaves an earlier window's fwEnd. Null for Roblox too: there the game's server says when the session
// ended and sends its own events for the player, 10 s and more after their game died.
function closedAt(s) {
  if (!s.fwEnd || s.fwEnd[0] !== s.fwAt || /^glitchless-roblox\//.test(s.sdk || '')) return null;
  return s.fwEnd[1];
}

// Whether the game was played on after the last freeze of its latest frame window, which closed at `closed`: something
// was played over PLAYED_ON_MS after the freeze and, as what a game sends while it closes is no play, over
// PLAYED_ON_MS before the window closed or the session ended. A level started or completed is no goodbye, so it counts
// up to the end. False when the window had more frozen frames than the state has times for: an SDK sends the 3 longest
// hitches of a window, and none for a frame that is no outlier on a slow device, so the last freeze may be one of the
// others. A freeze that ended as the window began is the window before's, which closed on it. False too when the frames
// drawn since the window began leave over FROZEN_MS of it, or of the time from its close to the session's end: the game
// hung again, and that is the hang the player left in. Code that doesn't know `freezes` and `plays` (a lake rolled back)
// can only leave some out, which reads so too.
function playedSinceFreeze(s, closed, end) {
  const [began, , frozen, drawn] = s.fwEnd;
  if (!isNum(drawn) || Math.max(closed, end) - began - drawn > FROZEN_MS) return false;
  const freezes = (s.freezes || []).filter((ts) => ts > s.fwAt);
  if (!(frozen > 0) || freezes.length < frozen) return false;
  const from = freezes.at(-1) + PLAYED_ON_MS;
  const goodbye = Math.min(closed, end) - PLAYED_ON_MS;
  return (s.plays || []).some((ts) => ts > from && ts < goodbye) || s.marks.some((m) => (m.k === MARK.start || m.k === MARK.complete) && m.ts > from && m.ts <= end);
}

// A session's length in ms: its first event to its last, less time away. A game in the background draws no frames,
// so time beyond its frame windows' and AWAY_MS was spent away: an older SDK kept a phone game's night in the
// background as one session (Starlift on Godot SDK 0.2.0: 16.7 hours, 19 minutes of it on screen). Without frame
// windows (a server, a game with frame timing off), first to last.
export function sessionMs(s) {
  const wall = Math.max(0, (s.end ?? s.last_ts) - (s.start ?? s.first_ts));
  const sec = s.cell?.sec || 0;
  return sec ? Math.min(wall, Math.round((sec / FIXED.sec) * 1000) + AWAY_MS) : wall;
}

// Fold events into one state per session (keyed by session_id), in the order given.
export function foldSessions(events, into = new Map()) {
  for (const e of events) {
    let s = into.get(e.session_id);
    if (!s) into.set(e.session_id, (s = newSession(e)));
    foldOne(addToSession, s, e);
  }
  return into;
}

// Storage form: plain JSON, sets as arrays, minutes as offsets from the first one.
export function sessionToJSON(s) {
  const { cell, fwLevels, minutes, ...rest } = s;
  const mins = [...minutes].sort((x, y) => x - y);
  return { ...rest, cell: cellToJSON(cell), fwLevels: [...fwLevels], m0: mins[0] ?? null, mins: mins.map((m) => (m - mins[0]) / MINUTE) };
}

export function sessionFromJSON(o) {
  const { cell, fwLevels, m0, mins, ...rest } = o;
  return {
    ...rest,
    device: macSafariTier(o.device ?? null),
    gauges: o.gauges || {},
    marks: o.marks || [],
    annotations: o.annotations || [],
    ev: o.ev || {},
    nodes: o.nodes || {},
    cell: cellFromJSON(cell),
    fwLevels: new Set(fwLevels),
    minutes: new Set((mins || []).map((d) => m0 + d * MINUTE)),
  };
}

// Merge two lists already sorted by `key`, keeping `a` first on ties.
function mergeByTs(a, b, key) {
  if (!b.length) return a;
  if (!a.length) return b.slice();
  if (key(a[a.length - 1]) <= key(b[0])) return a.concat(b);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) out.push(key(b[j]) < key(a[i]) ? b[j++] : a[i++]);
  while (i < a.length) out.push(a[i++]);
  while (j < b.length) out.push(b[j++]);
  return out;
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// An object's own value under k: never one it inherits (a game's event or attribute named "constructor").
function own(o, k) {
  return Object.hasOwn(o, k) ? o[k] : undefined;
}

export { Sketch };
