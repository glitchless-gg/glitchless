// The low-tier GPU gap (finding device-gap-low-tier, SPEC §4 Frame budget) compares like with like: tiers that played
// on the same screens in the same shares as they are, tiers whose screens differ at all on a refresh rate both had, or
// else by frames late for their own screen alone; never one tier's milliseconds against another's on a faster screen.
// Agents' report fb_jgnv265c3k (9 December 2026): Safari on a Mac names its GPU "Apple GPU", which the SDKs called low,
// and a Safari session paced at 30 fps read as a weak GPU next to 120 Hz ones, from a p95 ratio across the two budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sketch } from '../../packages/sdk/src/sketch.js';
import { buildContext, sessionContext, indexSessions, performance, sessionSummary } from '../src/analytics.js';
import { findings } from '../src/findings.js';
import { rollup } from '../src/rollups.js';
import { foldFacts } from '../src/facts.js';
import { sessionToJSON, sessionFromJSON } from '../src/session-state.js';
import { macSafariTier } from '../src/gpu-tier.js';
import { SessionContext, describe } from '../src/exporters/events.js';
import { reportSummary } from '../src/reports.js';
import { foldDay, dayParts, dayFromParts, mergeDays, sessionDay, dailyPerformance, DAY } from '../src/daily.js';

const START = Math.floor(Date.now() / DAY) * DAY - 3 * DAY;
const T0 = START + 3_600_000;
const BUDGET = { 30: 33.33, 50: 20, 60: 16.67, 120: 8.33, 144: 6.94 };

// A 300-frame window at one screen's rate: `late` of its frames at `slow` ms, the rest at `ms`.
function frames(level, hz, ms, { late = 0, slow = ms } = {}) {
  const sk = new Sketch();
  for (let f = 0; f < 300; f++) sk.add(f < late ? slow : ms - 0.1 + (f % 3) * 0.1);
  const values = 300 * ms;
  return { type: 'frame_window', level, duration_s: values / 1000, frames: 300, hz, budget_ms: BUDGET[hz], ft: sk.toJSON(), hitches: 0 };
}

// `n` sessions (one player each) of one kind of device, two windows each on level_1.
function sessions(tag, n, device, window) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const base = { service: 'web', env: 'prod', version: '1.0.0', session_id: `s_${tag}_${k}`, player_id: `p_${tag}_${k}`, sdk: 'glitchless-godot/0.7.2', level: null };
    let ts = T0 + out.length * 1000 + k * 60_000;
    const push = (e) => out.push({ ...base, ...e, ts: (ts += 1000) });
    push({ type: 'session_start', session_type: 'user', device });
    push({ type: 'level_start', level: 'level_1' });
    push(window());
    push(window());
    push({ type: 'session_end' });
  }
  return out;
}

const SAFARI_MAC = { browser: 'Safari', os: 'macOS', mobile: false, gpu_tier: 'low' }; // as released SDKs tag "Apple GPU", anonymous mode
const CHROME_M3 = { browser: 'Chrome', os: 'macOS', mobile: false, gpu_tier: 'high' };
const UHD = { browser: 'Chrome', os: 'Windows', mobile: false, gpu_tier: 'low' };
const MID = { browser: 'Chrome', os: 'Windows', mobile: false, gpu_tier: 'mid' };
const RTX = { browser: 'Chrome', os: 'Windows', mobile: false, gpu_tier: 'high' };
const DECK = { browser: 'Godot', os: 'SteamOS', mobile: false, gpu_tier: 'low', steam_deck: true };
const LOW_PHONE = { browser: 'Godot', os: 'Android', mobile: true, gpu_tier: 'low' };
const HIGH_PHONE = { browser: 'Godot', os: 'iOS', mobile: true, gpu_tier: 'high' };

const ctxOf = (events) => buildContext(events, { service: 'web', from: START, to: START + DAY - 1, type: 'all' });

// The same events as a store with daily rollups answers a range over 31 days: one day, folded, stored and merged back.
function dayContext(events) {
  const states = [...indexSessions(events).values()];
  const day = foldDay(START, { cells: rollup(events), facts: foldFacts(events), sessions: states.filter((s) => sessionDay(s) === START) });
  const parts = JSON.parse(JSON.stringify(dayParts(day).main));
  const { cells, facts, daily } = mergeDays([dayFromParts(START, parts)], () => true);
  const ctx = sessionContext({ service: 'web', from: START, to: START + DAY - 1, type: 'all' }, new Map());
  return Object.assign(ctx, { daily, cells, facts, meta: { approximate: [] }, drill: { hitches: [] } });
}

const gapIn = (ctx) => findings(ctx).find((f) => f.id === 'device-gap-low-tier');
const tiersOf = (ctx) => (ctx.daily ? dailyPerformance(ctx) : performance(ctx)).by_gpu_tier;
const both = (events) => [ctxOf(events), dayContext(events)];
const where = (ctx) => (ctx.daily ? 'day rollup' : 'raw events');

test('a low-tier session paced at 30 fps is not a weak GPU next to 120 Hz ones', () => {
  // The report's case: six integrated GPUs at a steady 30 fps (a frame in twenty a beat late), ten RTX cards at 120 Hz
  // on time. The old p95 ratio read 49 ms against 8.5 ms as a gap; against its own screen it is late 6% of the time.
  const events = [...sessions('uhd', 6, UHD, () => frames('level_1', 30, 33.3, { late: 18, slow: 50 })), ...sessions('rtx', 10, RTX, () => frames('level_1', 120, 8.4))];
  for (const ctx of both(events)) {
    const [high, low] = tiersOf(ctx);
    assert.ok(low.p95 > 5 * high.p95, `${low.p95} vs ${high.p95}`);
    assert.equal(low.pct_over_budget, 6);
    // Each tier's screens, for an agent: the share of its frame windows at each budget.
    assert.deepEqual([low.frame_budgets, high.frame_budgets], [{ 33.33: 100 }, { 8.33: 100 }]);
    assert.equal(gapIn(ctx), undefined, where(ctx));
  }
});

test('a Steam Deck capped at 30 fps, on time, does not make its tier read as weak', () => {
  // Sixteen laptops at 60 Hz, 6% of frames a little late (20 ms), and one Deck at 30 fps on time (6% of the tier's
  // play), against RTX cards at 60 Hz: the Deck's 33 ms frames filled the tier's p95, and it read "33 ms vs 16 ms".
  const laptops = () => sessions('lap', 16, UHD, () => frames('level_1', 60, 16, { late: 18, slow: 20 }));
  const rtx = () => sessions('rtx', 10, RTX, () => frames('level_1', 60, 16));
  const withDeck = [...laptops(), ...sessions('deck', 1, DECK, () => frames('level_1', 30, 33.3)), ...rtx()];
  // Every low-tier frame on time, 15% of the play on Decks.
  const onTime = [...sessions('lap', 17, UHD, () => frames('level_1', 60, 16)), ...sessions('deck', 3, DECK, () => frames('level_1', 30, 33.3)), ...rtx()];
  for (const events of [withDeck, [...laptops(), ...rtx()], onTime]) {
    for (const ctx of both(events)) assert.equal(gapIn(ctx), undefined, where(ctx));
  }
  assert.ok(tiersOf(ctxOf(withDeck)).find((t) => t.key === 'low').p95 > 2 * 16.1, 'the pooled p95 is the Deck\'s');
});

test('a Mac in Safari that an older SDK tagged low reads as unknown', () => {
  assert.equal(macSafariTier(SAFARI_MAC).gpu_tier, 'unknown', 'anonymous mode: no GPU name');
  assert.equal(macSafariTier({ ...SAFARI_MAC, gpu: ' Apple GPU ' }).gpu_tier, 'unknown');
  // A name that names a GPU, a phone, another browser or OS, another tier: as sent.
  for (const d of [{ ...SAFARI_MAC, gpu: 'Intel(R) UHD Graphics 630' }, { ...SAFARI_MAC, os: 'iOS', mobile: true }, { ...SAFARI_MAC, mobile: true }, { ...SAFARI_MAC, browser: 'Chrome' }, { ...SAFARI_MAC, os: 'Windows' }, { ...SAFARI_MAC, gpu_tier: 'mid' }, null]) {
    assert.equal(macSafariTier(d), d, JSON.stringify(d));
  }

  // Six Macs in Safari at 30 fps, 12% of frames late, and ten in Chrome at 120 Hz: the Safari sessions are unknown.
  const events = [...sessions('safari', 6, SAFARI_MAC, () => frames('level_1', 30, 33.3, { late: 36, slow: 50 })), ...sessions('chrome', 10, CHROME_M3, () => frames('level_1', 120, 8.4))];
  for (const ctx of both(events)) {
    assert.deepEqual(tiersOf(ctx).map((t) => [t.key, t.sessions]), [['high', 10], ['unknown', 6]], where(ctx));
    assert.equal(gapIn(ctx), undefined);
  }
  const ctx = ctxOf(events);
  assert.equal(sessionSummary(ctx.sessions.get('s_safari_0')).gpu_tier, 'unknown');
  // A session stored before the fix, with the tier it was sent with, reads the same.
  const stored = JSON.parse(JSON.stringify(sessionToJSON({ ...ctx.sessions.get('s_safari_0'), device: SAFARI_MAC })));
  assert.equal(sessionFromJSON(stored).device.gpu_tier, 'unknown');
  // Exporters tag its logs the same way.
  const start = events[0];
  assert.equal(new SessionContext().observe(start).gpu_tier, 'unknown');
  assert.equal(describe(start), 'Session started on Safari / ? (unknown tier)');
  // So does a player's bug report, from its own device or its session's.
  assert.equal(reportSummary({ id: 'r1', device: { ...SAFARI_MAC, browser_version: '18', gpu: 'Apple GPU' } }).device, 'Safari 18 · macOS · Apple GPU (unknown)');
  assert.equal(reportSummary({ id: 'r2', session_id: 's_safari_0' }, ctx).device, 'Safari · macOS (unknown)');
  // An iPhone in Safari stays low.
  const phone = ctxOf(sessions('iphone', 1, { browser: 'Safari', os: 'iOS', mobile: true, gpu_tier: 'low' }, () => frames('level_1', 60, 16.6)));
  assert.equal(sessionSummary(phone.sessions.get('s_iphone_0')).gpu_tier, 'low');
});

test('low-tier phones at 95 fps on 120 Hz screens are not struggling, however late for their budget', () => {
  // The review's case A: every frame 10.6 ms against an 8.3 ms budget, under the 22 ms that is slow on any screen.
  const a = [...sessions('lo', 5, LOW_PHONE, () => frames('level_1', 120, 10.6)), ...sessions('hi', 5, HIGH_PHONE, () => frames('level_1', 120, 8.4))];
  // Case B: low-tier at 90 fps on 120 Hz screens, high-tier at 60 fps on 60 Hz ones. No screen in common.
  const b = [...sessions('lo', 5, LOW_PHONE, () => frames('level_1', 120, 11.1)), ...sessions('hi', 5, HIGH_PHONE, () => frames('level_1', 60, 16.7))];
  for (const events of [a, b]) {
    for (const ctx of both(events)) {
      assert.equal(tiersOf(ctx).find((t) => t.key === 'low').pct_over_budget, 100);
      assert.equal(gapIn(ctx), undefined, `${events === a ? 'A' : 'B'}, ${where(ctx)}`);
    }
  }
});

test('with no screen in common, tiers compare by their late frames alone', () => {
  // Low-tier laptops at 60 Hz with a 40 ms p95, every frame late; high-tier desktops only at 144 Hz, on time.
  const events = [...sessions('uhd', 6, UHD, () => frames('level_1', 60, 40)), ...sessions('rtx', 8, RTX, () => frames('level_1', 144, 6.5))];
  for (const ctx of both(events)) {
    const f = gapIn(ctx);
    assert.ok(f, where(ctx));
    assert.equal(f.title, 'Players on low-tier GPUs get a choppier game: 100% of frames late, against 0% on high-tier (under 5% is normal)');
    assert.equal(
      f.summary,
      `Players on low-tier GPUs (integrated Intel HD/UHD, phones, a Steam Deck) had 100% of their frames late for their screen, against 0% for players on high-tier GPUs (under 5% is normal); from ${ctx.daily ? '6 sessions on low-tier and 8 sessions' : '6 players on low-tier and 8 players'} on high-tier. ` +
        "The two tiers played on different screens (low-tier: 100% of play at 60 Hz; high-tier: 100% at 144 Hz), so their frame times in milliseconds don't compare: only their late frames do.",
    );
    assert.equal(f.evidence.late_frames_only, true);
  }
});

test('tiers on different screens compare on the screen they share, which the finding names', () => {
  // Low-tier: six PCs late at 60 Hz (25 ms), two at 50 Hz. High-tier: six on time at 60 Hz, ten at 120 Hz.
  const events = [
    ...sessions('uhd60', 6, UHD, () => frames('level_1', 60, 25)),
    ...sessions('uhd50', 2, UHD, () => frames('level_1', 50, 30)),
    ...sessions('rtx60', 6, RTX, () => frames('level_1', 60, 16.6)),
    ...sessions('rtx120', 10, RTX, () => frames('level_1', 120, 8.4)),
  ];
  const f = gapIn(ctxOf(events));
  assert.ok(f);
  assert.equal(f.title, 'Players on low-tier GPUs get a choppier game on 60 Hz screens: 100% of frames late, against 0% on high-tier (under 5% is normal)');
  // Fastest screen first: whole-number budgets ("20") would otherwise come first and take " of play".
  assert.match(
    f.summary,
    /; from 6 players on low-tier and 6 players on high-tier\. The two tiers played on different screens \(low-tier: 75% of play at 60 Hz, 25% at 50 Hz; high-tier: 62\.5% at 120 Hz, 37\.5% at 60 Hz\), so only their sessions on 60 Hz screens are compared\.$/,
  );
  assert.match(f.summary, /^Players on low-tier GPUs \(integrated Intel HD\/UHD, phones, a Steam Deck\) had a p95 frame time of 25(\.\d+)?ms on 60 Hz screens, against 16\.\d+ms for players on high-tier GPUs, and 100% of their frames late for their screen, against 0% \(under 5% is normal\)/);
  assert.deepEqual([f.evidence.frames_compared_at_budget_ms, f.evidence.late_frames_only], [16.67, false]);
  assert.deepEqual([f.evidence.low_frames.sessions, f.evidence.reference_frames.sessions, f.evidence.low.sessions, f.evidence.reference.sessions], [6, 6, 8, 16]);
  // A daily rollup keeps tiers and screens apart: it compares their late frames alone.
  assert.equal(gapIn(dayContext(events)).evidence.late_frames_only, true);
});

test('the reference is the fastest tier with 3 sessions or more', () => {
  // One high-tier session, itself slow, and 50 mid-tier ones on time: low-tier GPUs, every frame late, compare with mid.
  const events = [...sessions('rtx', 1, RTX, () => frames('level_1', 60, 16.6, { late: 120, slow: 40 })), ...sessions('mid', 50, MID, () => frames('level_1', 60, 16.6)), ...sessions('uhd', 10, UHD, () => frames('level_1', 60, 25))];
  for (const ctx of both(events)) {
    const f = gapIn(ctx);
    assert.ok(f, where(ctx));
    assert.equal(f.title, 'Players on low-tier GPUs get a choppier game: 100% of frames late, against 0% on mid-tier (under 5% is normal)');
    assert.equal(f.evidence.reference.key, 'mid');
  }
});

test('on the same screens the finding gives both tiers\' p95, from players when both sides say who', () => {
  // Integrated Intel GPUs late on 15% of frames at 60 Hz, RTX cards on time at 60 Hz.
  const events = [...sessions('uhd', 4, UHD, () => frames('level_1', 60, 16.6, { late: 45, slow: 45 })), ...sessions('rtx', 8, RTX, () => frames('level_1', 60, 16.6))];
  const [raw, day] = both(events).map(gapIn);
  for (const f of [raw, day]) {
    assert.ok(f);
    assert.equal(f.title, 'Players on low-tier GPUs get a choppier game: 15% of frames late, against 0% on high-tier (under 5% is normal)');
    assert.match(f.summary, /had a p95 frame time of 4\d(\.\d+)?ms, against 16\.\d+ms for players on high-tier GPUs, and 15% of their frames late for their screen, against 0% \(under 5% is normal\); from /);
    assert.deepEqual([f.evidence.frames_compared_at_budget_ms, f.evidence.late_frames_only], [undefined, false]);
  }
  assert.match(raw.summary, /; from 4 players on low-tier and 8 players on high-tier\.$/);
  // A daily rollup counts sessions by tier, not players, and so does a game whose sessions send no player ID, on
  // either side: one unit for both.
  assert.match(day.summary, /; from 4 sessions on low-tier and 8 sessions on high-tier\.$/);
  const anonymous = events.map(({ player_id, ...e }) => e);
  assert.match(gapIn(ctxOf(anonymous)).summary, /; from 4 sessions on low-tier and 8 sessions on high-tier\.$/);
  const lowAnonymous = events.map(({ player_id, ...e }) => (e.session_id.startsWith('s_uhd') ? e : { ...e, player_id }));
  assert.match(gapIn(ctxOf(lowAnonymous)).summary, /; from 4 sessions on low-tier and 8 sessions on high-tier\.$/);
});

test('a hitch in twenty frames at 60 ms is a gap; a slow game for everyone, a mild one or a few sessions are not', () => {
  // 6% of frames at 60 ms: a p95 of 60 ms against 16.6 ms, as the rule always had it (raw events: the same screens).
  const hitchy = [...sessions('uhd', 5, UHD, () => frames('level_1', 60, 16.6, { late: 18, slow: 60 })), ...sessions('rtx', 5, RTX, () => frames('level_1', 60, 16.6))];
  assert.equal(gapIn(ctxOf(hitchy))?.title, 'Players on low-tier GPUs get a choppier game: 6% of frames late, against 0% on high-tier (under 5% is normal)');
  // The game is slow for everyone: the low tier's late frames are the game's, not the GPU's.
  const slow = [...sessions('uhd', 4, UHD, () => frames('level_1', 60, 16.6, { late: 90, slow: 40 })), ...sessions('rtx', 8, RTX, () => frames('level_1', 60, 16.6, { late: 60, slow: 30 }))];
  assert.equal(gapIn(ctxOf(slow)), undefined);
  // 6% of frames at 30 ms: under twice the other tier's p95 and under 10% late.
  const mild = [...sessions('uhd', 4, UHD, () => frames('level_1', 60, 16.6, { late: 18, slow: 30 })), ...sessions('rtx', 8, RTX, () => frames('level_1', 60, 16.6))];
  assert.equal(gapIn(ctxOf(mild)), undefined);
  // Under three low-tier sessions could be one player's bad day.
  const few = [...sessions('uhd', 2, UHD, () => frames('level_1', 60, 25)), ...sessions('rtx', 8, RTX, () => frames('level_1', 60, 16.6))];
  assert.equal(gapIn(ctxOf(few)), undefined);
});
