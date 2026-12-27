// Errors in C# coroutines, lambdas and local functions (issue-ids.js): the compiler numbers their names by where they
// stand in the class, so a field added above makes the next build's error look like another one. They are one issue,
// and giving it one ID re-opens nothing the game's owner resolved or marked known under an ID from before, and alerts
// nobody about an error they were already told of.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fingerprint } from '../../packages/sdk/src/fingerprint.js';
import { buildContext, errorList, errorFacts, errorSessions, overview, playersView, playtestSummary, versions } from '../src/analytics.js';
import { foldDay } from '../src/daily.js';
import { foldFacts } from '../src/facts.js';
import { findings } from '../src/findings.js';
import { markKnown } from '../src/known.js';
import { evaluate, checkService } from '../src/alerts.js';
import { serverFindings } from '../src/servers.js';
import { earlierIds, savedIds } from '../src/issue-ids.js';
import { FileStore } from '../src/stores/file.js';
import { tempDir } from '../../scripts/temp-dir.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-27T15:00:00Z');
const FRAMES = JSON.parse(fs.readFileSync(new URL('./fixtures/unity-numbered-frames.json', import.meta.url), 'utf8')).errors;
const COROUTINE = FRAMES.find((f) => f.message.endsWith(': coroutine'));
const [OLD, NEW] = [COROUTINE.first.fingerprint, COROUTINE.next.fingerprint];
const NRE = 'NullReferenceException: Object reference not set to an instance of an object';

const numbered = (n, message = COROUTINE.message) => ({ kind: 'exception', message, fn: `EnemyAI+<Attack>d__${n}.MoveNext`, line: 4, fingerprint: fingerprint('exception', message, `EnemyAI+<Attack>d__${n}.MoveNext`) });
const first = { kind: COROUTINE.kind, message: COROUTINE.message, ...COROUTINE.first };
const next = { kind: COROUTINE.kind, message: COROUTINE.message, ...COROUTINE.next };

let sid = 0;
function session(version, ts, errors, type = 'user') {
  const id = `s_${++sid}`;
  const base = { service: 'arena', env: 'prod', version, session_id: id, player_id: `p_${id}`, sdk: 'glitchless-unity/0.6.0', level: null };
  return [
    { ...base, type: 'session_start', ts, session_type: type, device: { browser: 'Unity', os: 'Windows' } },
    ...errors.map((e, n) => ({ ...base, type: 'error', ts: ts + 1000 + n, source: 'EnemyAI.cs', stack: `${e.kind}: ${e.message}\n    at ${e.fn} (Assets/EnemyAI.cs:${e.line})`, ...e })),
    { ...base, type: 'session_end', ts: ts + 60_000, reason: 'quit' },
  ];
}
const sessions = (n, version, from, errors, type) => Array.from({ length: n }, (_, i) => session(version, from + i * 60_000, errors, type)).flat();
const ctxOf = (evs, extra = {}, from = NOW - 7 * DAY) => Object.assign(buildContext(evs.filter((e) => e.ts >= from && e.ts < NOW), { service: 'arena', from, to: NOW, type: 'all' }), extra);
const resolvedAs = (fp, version, at, extra = {}) => ({ fingerprint: fp, note: 'fixed', by: 'Owner', at: new Date(at).toISOString(), version, ...extra });

test('one bug in two Unity builds is one issue, whatever its frame is numbered', () => {
  for (const { kind, message, first, next } of FRAMES) {
    const evs = [...session('1.0', NOW - 3 * DAY, [{ kind, message, ...first }]), ...session('1.1', NOW - DAY, [{ kind, message, ...next }])];
    const list = errorList(ctxOf(evs));
    assert.equal(list.length, 1, `${first.fn} and ${next.fn}`);
    assert.deepEqual([list[0].count, list[0].sessions, list[0].versions, list[0].first_version], [2, 2, ['1.0', '1.1'], '1.0']);
    // The same ID whichever build a range holds, so a link, an alert and a resolved entry keep pointing at it.
    for (const v of ['1.0', '1.1']) assert.equal(errorList(ctxOf(evs.filter((e) => e.version === v)))[0].fingerprint, list[0].fingerprint, `${first.fn}, only ${v}`);
  }
});

test('errors that differ by more than that number stay apart', () => {
  const at = (fn, extra = {}) => ({ kind: 'exception', message: NRE, line: 1, fn, fingerprint: fingerprint('exception', NRE, fn), ...extra });
  const apart = [
    'EnemyAI+<Attack>d__3.MoveNext', 'EnemyAI+<Flee>d__3.MoveNext', 'Boss+<Attack>d__3.MoveNext',
    'EnemyAI+<>c.<Start>b__3_0', 'EnemyAI+<>c.<Start>b__3_1', // two lambdas in one method
    'EnemyAI+<>c__DisplayClass3_0.<Start>b__0', 'EnemyAI+<>c__DisplayClass3_0.<Start>b__1', 'EnemyAI+<>c__DisplayClass3_1.<Start>b__0',
    'EnemyAI.<Start>g__Aim|3_0', 'EnemyAI.<Start>g__Aim|3_1', 'EnemyAI.<Start>g__Fire|3_0',
    'Level_3.Update', 'Level_4.Update', 'd__3', 'd__4', // the game's own names keep their numbers
  ].map((fn) => at(fn));
  // A sender that groups its errors itself keeps its own IDs.
  const own = [at('EnemyAI+<Attack>d__5.MoveNext', { fingerprint: 'attack-null' }), at('EnemyAI+<Attack>d__6.MoveNext', { fingerprint: 'attack-null-2' })];
  const list = errorList(ctxOf(session('1.0', NOW - DAY, [...apart, ...own])));
  assert.equal(list.length, apart.length + own.length);
  for (const e of [...own, ...apart.slice(-4)]) assert.ok(list.some((i) => i.fingerprint === e.fingerprint && !i.fingerprints), `${e.fn} keeps its ID`);
});

test('the issue adds up its builds: occurrences over time, sessions, players, and the IDs its errors came with', () => {
  const evs = [...sessions(3, '1.0', NOW - 3 * DAY, [first, first]), ...sessions(2, '1.1', NOW - DAY, [next])];
  const ctx = ctxOf(evs);
  const [issue] = errorList(ctx);
  assert.deepEqual([issue.count, issue.sessions, issue.players], [8, 5, 5]);
  assert.equal(issue.series.reduce((a, b) => a + b), 8);
  assert.deepEqual(issue.fingerprints, [OLD, NEW].sort());
  assert.equal(errorSessions(ctx, issue.fingerprint).length, 5, 'its sessions, for what they have in common');
  assert.equal(overview(ctx).top_errors.length, 1);
  // Its own number is written as sent: the location is what the developer reads in Unity's console.
  assert.equal(issue.location, 'EnemyAI+<Attack>d__1.MoveNext (EnemyAI.cs:4)');
});

test('the days of a long range, which keep sketches of sessions, group the same way', () => {
  const evs = [...sessions(3, '1.0', NOW - 3 * DAY, [first]), ...sessions(2, '1.1', NOW - DAY, [next])];
  const ctx = ctxOf(evs);
  const facts = foldFacts(evs);
  ctx.facts = [3, 2, 1, 0].flatMap((d) => {
    const day = Math.floor(NOW / DAY - d) * DAY;
    return [...foldDay(day, { facts }).facts.values()].map((c) => ({ m: day, c }));
  });
  const stored = JSON.stringify(ctx.facts);
  const [issue, ...more] = errorList(ctx);
  assert.equal(more.length, 0);
  assert.deepEqual([issue.count, issue.sessions, issue.versions], [5, 5, ['1.0', '1.1']]);
  assert.equal(JSON.stringify(ctx.facts), stored, 'what the store read stays as it was');
});

test('an issue resolved under an ID from before stays resolved, whichever build a range holds', () => {
  const evs = [...sessions(3, '1.0', NOW - 5 * DAY, [first]), ...sessions(2, '1.1', NOW - 4 * DAY, [next]), ...sessions(2, '1.0', NOW - DAY, [first])];
  // Resolved in 1.1, where it was d__3; only 1.0's players, on d__1, hit it since.
  const extra = { resolved: { entries: [resolvedAs(NEW, '1.1', NOW - 3 * DAY)] } };
  for (const from of [NOW - 7 * DAY, NOW - 2 * DAY]) {
    const ctx = ctxOf(evs, extra, from);
    const list = errorList(ctx);
    assert.equal(list.length, 1);
    assert.equal(list[0].resolved?.version, '1.1', JSON.stringify(list[0].came_back));
    assert.ok(!findings(ctx).some((f) => f.id.startsWith('error-')));
    assert.equal(overview(ctx).top_errors.length, 0);
  }
  // Resolved once for each number: the later one holds.
  const both = [resolvedAs(OLD, '1.0', NOW - 5 * DAY + HOUR), resolvedAs(NEW, '1.1', NOW - 3 * DAY)];
  for (const entries of [both, both.toReversed()]) assert.ok(errorList(ctxOf(evs, { resolved: { entries } }))[0].resolved);
});

test('one resolved under an ID from before comes back when a later build hits it, under any number', () => {
  const evs = [...sessions(3, '1.0', NOW - 5 * DAY, [first]), ...sessions(3, '1.2', NOW - DAY, [next])];
  const ctx = ctxOf(evs, { resolved: { entries: [resolvedAs(OLD, '1.0', NOW - 4 * DAY)] } });
  const [issue] = errorList(ctx);
  assert.equal(issue.came_back?.version, '1.2');
  assert.deepEqual(issue.came_back.resolved.fingerprints, [OLD], 'the entry it was resolved under');
  assert.match(findings(ctx).find((f) => f.id === `error-${issue.fingerprint}`).came_back.why, /^came back in 1\.2/);
});

test('players and test sessions are told apart across the numbers', () => {
  const evs = [...sessions(2, '1.0', NOW - 5 * DAY, [first]), ...sessions(3, '1.1', NOW - DAY, [next], 'synthetic')];
  const ctx = ctxOf(evs, { resolved: { entries: [resolvedAs(OLD, '1.0', NOW - 4 * DAY)] } });
  ctx.playerErrors = errorFacts(playersView(ctx, 'prod'));
  const [issue] = errorList(ctx);
  assert.ok(issue.resolved && !issue.no_players, 'bots on 1.1 do not bring it back, and players did hit it');
});

test('a finding marked known under an ID from before stays known', () => {
  const evs = [...sessions(6, '1.0', NOW - 5 * DAY, [first]), ...sessions(6, '1.1', NOW - DAY, [next]), ...sessions(28, '1.1', NOW - 2 * DAY, [])];
  const known = (entries, from) => findings(ctxOf(evs, { known: { entries, now: NOW } }, from)).filter((f) => f.id.startsWith('error-'));
  const entry = { id: `error-${OLD}`, note: 'accepted', by: 'Owner', at: new Date(NOW - 4 * DAY).toISOString() };
  for (const from of [NOW - 7 * DAY, NOW - 3 * DAY]) {
    const [f, ...more] = known([entry], from);
    assert.equal(more.length, 0);
    assert.equal(f.known?.id, entry.id);
  }
  // An entry for another error, or for the start of an ID that no error in the range came with, covers nothing.
  assert.ok(!known([{ ...entry, id: 'error-00000000' }])[0].known);
});

// Each build's errors were a finding of their own, marked known or not: n sessions in 100 hit it as OLD, m as NEW.
const LATER = numbered(9).fingerprint;
const mark = (fp, was = null, at = NOW - 4 * DAY) => ({ id: `error-${fp}`, note: `as ${fp}`, by: 'Owner', at: new Date(at).toISOString(), ...(was == null ? {} : { worse: true, was: { [`error-${fp}`]: { severity: was > 0.25 ? 'high' : was > 0.05 ? 'medium' : 'low', impact: was } } }) });
function knownWith(n, m, entries) {
  const evs = [...sessions(n, '1.0', NOW - 5 * DAY, [first]), ...sessions(m, '1.1', NOW - DAY, [next]), ...sessions(100 - n - m, '1.1', NOW - 2 * DAY, [])];
  // The answer is the same whatever order the entries were saved in.
  const [a, b] = [entries, entries.toReversed()].map((list) => findings(ctxOf(evs, { known: { entries: list, now: NOW } })).filter((f) => f.id.startsWith('error-')));
  assert.deepEqual(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.length, 1);
  return a[0];
}

test('known until it gets worse, marked for each build: each is compared with itself, in any order', () => {
  // Twice the sessions together, and neither build any worse than when it was marked.
  assert.ok(knownWith(20, 20, [mark(OLD, 0.2), mark(NEW, 0.2)]).known);
  assert.ok(knownWith(20, 20, [mark(OLD, 0.2), mark(NEW)]).known, 'one of them accepted however bad it gets');
  // One build got worse while the other went away: 44 sessions in 100 together before, 50 now.
  assert.match(knownWith(0, 50, [mark(OLD, 0.4), mark(NEW, 0.04)]).came_back.why, /severity low → high; impact 4% → 50%/);
  assert.match(knownWith(50, 20, [mark(OLD, 0.2), mark(NEW)]).came_back.why, /impact 20% → 50%/, 'though the other is accepted');
});

test('a build nobody marked: new to a mark until it gets worse, and part of one that accepts the error', () => {
  const back = knownWith(20, 20, [mark(OLD, 0.2)]).came_back;
  assert.deepEqual([back.new, /got worse|→/.test(back.why)], [true, false], back.why);
  // Accepted however bad it gets, it stays known whichever build it is in and however many it hits, as any error does.
  const known = knownWith(2, 60, [mark(OLD)]);
  assert.deepEqual([known.known?.id, known.severity], [`error-${OLD}`, 'high']);
  assert.ok(knownWith(20, 20, [mark(LATER)]).known, 'marked in a build the range does not have');
  // Marked under the issue's own ID, that entry decides.
  const id = known.id.slice('error-'.length);
  assert.ok(knownWith(20, 20, [mark(id, 0.4), mark(OLD, 0.01)]).known);
  assert.match(knownWith(50, 20, [mark(id, 0.4), mark(OLD)]).came_back.why, /impact 40% → 70%/);
  // The start of an ID covers what it did.
  assert.ok(knownWith(20, 0, [{ ...mark(OLD), id: `error-${OLD.slice(0, 5)}` }]).known);
});

test('a server crash marked known until it gets worse is compared build by build too', () => {
  const crash = (version, at, e, n) => Array.from({ length: n }, (_, i) => session(version, at + i * 60_000, [{ ...e, kind: 'crash', fingerprint: fingerprint('crash', e.message, e.fn) }]).map((x) => (x.type === 'session_start' ? { ...x, server: { tick_hz: 30, build: 'dedicated' } } : x.type === 'session_end' ? { ...x, reason: 'crash' } : x))).flat();
  const evs = [...crash('1.0', NOW - 5 * DAY, first, 4), ...crash('1.1', NOW - DAY, next, 6)];
  const [a, b] = [first, next].map((e) => `server-error-${fingerprint('crash', e.message, e.fn)}`);
  const of = (entries) => markKnown(serverFindings({ server: ctxOf(evs) }, 100), { entries, now: NOW }).find((f) => f.id.startsWith('server-error-'));
  assert.deepEqual([of([]).severity, of([]).impact], ['medium', 0.1]);
  const was = (id, impact) => ({ id, note: 'x', by: 'Owner', at: new Date(NOW - DAY).toISOString(), worse: true, was: { [id]: { severity: 'medium', impact } } });
  assert.ok(of([was(a, 0.04), was(b, 0.06)]).known);
  assert.match(of([was(a, 0.04), was(b, 0.01)]).came_back.why, /impact 1% → 6%/);
});

test('a build that kept the version it was resolved in brings the error back under a number nobody resolved', () => {
  const evs = [...sessions(3, '0.1', NOW - 5 * DAY, [first]), ...sessions(20, '0.1', NOW - DAY, [next])];
  const of = (entries, list = evs) => errorList(ctxOf(list, { resolved: { entries } }))[0];
  const back = of([resolvedAs(OLD, '0.1', NOW - 4 * DAY)]);
  assert.equal(back.came_back?.version, '0.1');
  assert.ok(findings(ctxOf(evs, { resolved: { entries: [resolvedAs(OLD, '0.1', NOW - 4 * DAY)] } })).some((f) => f.id === `error-${back.fingerprint}`));
  // The same for one resolved as the issue it is now, which knows the numbers it had by then.
  assert.ok(of([resolvedAs(back.fingerprint, '0.1', NOW - 4 * DAY, { ids: [OLD] })]).came_back);
  assert.ok(of([resolvedAs(back.fingerprint, '0.1', NOW - 4 * DAY, { ids: [OLD, NEW] })]).resolved, 'stragglers on a build it was resolved in');
  assert.ok(of([resolvedAs(OLD, '0.1', NOW - 4 * DAY), resolvedAs(NEW, '0.1', NOW - 4 * DAY)]).resolved, 'each number resolved');
  assert.ok(of([resolvedAs(NEW, '0.2', NOW - 4 * DAY)], [...evs, ...sessions(2, '0.1', NOW - HOUR, [numbered(9)])]).resolved, 'an older version is not a later build');
});

// ── alerts ──

const issueOf = (errors, extra = {}, version = '1.1') => errorList(ctxOf(sessions(12, version, NOW - 5 * HOUR, errors), extra, NOW - DAY));
const alertsOf = (o) => evaluate({ now: NOW, enabledAt: NOW - 20 * DAY, settings: {}, ...o }).signals.filter((s) => s.rule === 'new_error' && s.holds && !s.told);

test('an error seen before under another number is not new to the alerts', () => {
  assert.equal(alertsOf({ errors: issueOf([next]), seen: {} }).length, 1, 'a new one is');
  // Seen for weeks as d__3 (the same build, the check after the change) or as d__1 (the build before).
  for (const id of [NEW, OLD]) assert.equal(alertsOf({ errors: issueOf([next]), seen: { [id]: [NOW - 9 * DAY, NOW - 2 * DAY] } }).length, 0);
  // What it remembers from now on is the issue's own ID, with when it was first seen.
  const [issue] = issueOf([next]);
  const { seen } = evaluate({ now: NOW, errors: [issue], seen: { [OLD]: [NOW - 9 * DAY, NOW - 2 * DAY] } });
  assert.equal(seen[issue.fingerprint][0], NOW - 9 * DAY);
});

// A check's state as the host keeps it, starting from what checks before the change left.
function stateOf({ seen, active = {} }) {
  const keys = new Map(Object.entries(active));
  let saved = { seen, baselineAt: NOW - 15 * DAY, hours: {}, hoursAt: NOW - HOUR, versions: {}, v: 2 };
  return {
    keys,
    seen: async () => saved,
    saveSeen: async (_, s) => void (saved = s),
    active: async () => new Map(keys),
    claim: async (_, key, record) => !keys.has(key) && !!keys.set(key, record),
    hold: async (_, key, record) => void keys.set(key, record),
    release: async (_, key) => void keys.delete(key),
  };
}
const check = (state, errors, now) => checkService({ store: {}, state, projectId: 'p', service: 'arena', enabledAt: NOW - 20 * DAY, now, read: async () => ({ to: now, errors, back: [], hours: {}, versionsSeen: {} }) });

test('an alert already sent under an ID from before is not sent again', async () => {
  const at = NOW - 4 * HOUR;
  const state = stateOf({ seen: { [NEW]: [at, NOW - HOUR] }, active: { [`error-${NEW}`]: { key: `error-${NEW}`, rule: 'new_error', firedAt: at, heldAt: at } } });
  for (let i = 0; i < 30; i++) assert.deepEqual(await check(state, issueOf([next]), NOW + i * HOUR), [], `check ${i}`);
});

test('a resolved error whose next build was its own open issue sends nothing when the two become one', async () => {
  // Resolved in 1.0 as d__1; 1.1 has shown it as a new error, d__3, for nine days, and the team was told then.
  const back = issueOf([next], { resolved: { entries: [resolvedAs(OLD, '1.0', NOW - 12 * DAY)] } });
  assert.equal(back[0].came_back?.version, '1.1');
  const state = stateOf({ seen: { [OLD]: [NOW - 15 * DAY, NOW - 12 * DAY], [NEW]: [NOW - 9 * DAY, NOW - 2 * HOUR] } });
  assert.deepEqual(await check(state, back, NOW), []);
  // Nor once the ID from before has been forgotten (30 days), while players keep hitting it.
  for (let d = 0.5; d < 40; d += 0.5) {
    const errors = back.map((i) => ({ ...i, last_seen: NOW + d * DAY, came_back: { ...i.came_back, since: NOW + d * DAY - 20 * HOUR } }));
    assert.deepEqual(await check(state, errors, NOW + d * DAY), [], `day ${d}`);
  }
});

test('a resolved error that comes back in a new build does alert, once', async () => {
  const back = issueOf([next], { resolved: { entries: [resolvedAs(OLD, '1.0', NOW - 12 * DAY)] } });
  const state = stateOf({ seen: { [OLD]: [NOW - 15 * DAY, NOW - 12 * DAY] } });
  const fired = await check(state, back, NOW);
  assert.deepEqual(fired.map((s) => s.key), [`error-${back[0].fingerprint}-back-1.1`]);
  assert.deepEqual(await check(state, back, NOW + HOUR), []);
  // Resolved under the issue's own ID, it is as any other.
  const again = issueOf([numbered(9)], { resolved: { entries: [resolvedAs(back[0].fingerprint, '1.1', NOW - DAY)] } }, '1.2');
  assert.equal((await check(stateOf({ seen: { [back[0].fingerprint]: [NOW - 9 * DAY, NOW - DAY] } }), again, NOW)).length, 1);
});

// The check as the hosted service runs it, on stored events: measure() reads them, and `seen` is what main left.
async function checked(evs, { resolved, seen, active, now = NOW }) {
  const store = new FileStore(tempDir('issue-ids'));
  await store.put('p', evs.filter((e) => e.ts < now));
  const state = stateOf({ seen, active });
  const fired = await checkService({ store, state, projectId: 'p', service: 'arena', settings: { resolved }, enabledAt: NOW - 20 * DAY, now });
  return { keys: fired.filter((s) => s.rule === 'new_error').map((s) => s.key), state, store, again: (later) => checkService({ store, state, projectId: 'p', service: 'arena', settings: { resolved }, enabledAt: NOW - 20 * DAY, now: later }) };
}
const N = issueOf([next])[0].fingerprint;

test('an error back in a new build alerts, though players of the old builds never stopped hitting it', async () => {
  // d__1 in 1.0 and d__3 in 1.1, resolved in 1.1. Three players are still on 1.0, and 1.2 has it as d__9.
  const evs = [...sessions(3, '1.0', NOW - 6 * HOUR, [first]), ...sessions(40, '1.2', NOW - 5 * HOUR, [numbered(9)])];
  const seen = { [OLD]: [NOW - 15 * DAY, NOW - DAY], [NEW]: [NOW - 9 * DAY, NOW - 4 * DAY] };
  const { keys } = await checked(evs, { resolved: [resolvedAs(NEW, '1.1', NOW - 3 * DAY)], seen });
  assert.deepEqual(keys, [`error-${N}-back-1.2`]);
  // With an entry for each number, an old one in the new version doesn't stand for having been told.
  const both = await checked([...sessions(40, '1.2', NOW - 5 * HOUR, [first])], { resolved: [resolvedAs(OLD, '1.0', NOW - 5 * DAY), resolvedAs(NEW, '1.1', NOW - 3 * DAY)], seen });
  assert.deepEqual(both.keys, [`error-${N}-back-1.2`]);
});

test('an error back in a build that kept its version alerts, once', async () => {
  const evs = sessions(20, '0.1', NOW - 5 * HOUR, [next]);
  const { keys, again } = await checked(evs, { resolved: [resolvedAs(OLD, '0.1', NOW - 4 * DAY)], seen: { [OLD]: [NOW - 9 * DAY, NOW - 4 * DAY] } });
  assert.deepEqual(keys, [`error-${N}-back-0.1`]);
  assert.deepEqual(await again(NOW + HOUR), []);
});

test('bots do not alert for an issue that is resolved, though one of its entries counts every session', async () => {
  const evs = [...sessions(3, '1.0', NOW - 20 * HOUR, [first]), ...sessions(12, '1.2', NOW - 5 * HOUR, [numbered(9)], 'synthetic')];
  const seen = { [OLD]: [NOW - 15 * DAY, NOW - DAY], [NEW]: [NOW - 9 * DAY, NOW - 4 * DAY] };
  const all = resolvedAs(OLD, '1.0', NOW - 5 * DAY, { all_sessions: true });
  const normal = resolvedAs(NEW, '1.1', NOW - 3 * DAY);
  assert.deepEqual((await checked(evs, { resolved: [all, normal], seen })).keys, []);
  assert.deepEqual((await checked(evs, { resolved: [all], seen })).keys, [`error-${N}-back-1.2`], 'they do for one that only counts every session');
  // Players bring it back past both, and one alert goes, whichever entry was the later.
  const players = [...evs, ...sessions(12, '1.2', NOW - 4 * HOUR, [numbered(9)])];
  for (const at of [NOW - 5 * DAY, NOW - 2 * DAY]) assert.deepEqual((await checked(players, { resolved: [{ ...all, at: new Date(at).toISOString() }, normal], seen })).keys, [`error-${N}-back-1.2`]);
});

test('what a check saves keeps the IDs a server from before the change goes by', async () => {
  const { state } = await checked(sessions(12, '1.2', NOW - 5 * HOUR, [numbered(9)]), { resolved: [], seen: { [OLD]: [NOW - 15 * DAY, NOW - DAY] } });
  const { seen } = await state.seen();
  assert.deepEqual([seen[LATER][0], seen[N][0], seen[OLD][0]], [NOW - 5 * HOUR + 1000, NOW - 15 * DAY, NOW - 15 * DAY]);
});

test('IDs are looked for only among what is saved, and hundreds of issues take no time', () => {
  const evs = session('1.1', NOW - DAY, Array.from({ length: 300 }, (_, i) => numbered(i % 40, `${COROUTINE.message} (case ${String.fromCharCode(97 + (i % 26))}${i % 90}) ${'in a long message '.repeat(12)}`)));
  const plain = errorList(ctxOf(evs));
  const entries = plain.slice(0, 200).map((i) => resolvedAs(i.fingerprints[0], '1.1', NOW - HOUR));
  const time = (fn) => Math.min(...Array.from({ length: 5 }, () => { const t = performance.now(); fn(); return performance.now() - t; }));
  const ctx = ctxOf(evs, { resolved: { entries } });
  assert.equal(errorList(ctx).filter((i) => i.resolved).length, entries.length);
  const seen = Object.fromEntries(plain.map((i) => [i.fingerprints[0], [NOW - 9 * DAY, NOW - HOUR]]));
  // Writing out the 500 IDs each issue can have had, as each look-up once did: 100 ms or so for these, on any machine
  // several times what the look-ups may take now.
  const written = time(() => plain.forEach((i) => new Set(Array.from({ length: 500 }, (_, n) => fingerprint(i.kind, i.message, i.fn.replace(/\d+/, n))))));
  const least = { errorList: time(() => errorList(ctx)), evaluate: time(() => evaluate({ now: NOW, errors: plain, seen })) };
  for (const [name, ms] of Object.entries(least)) assert.ok(ms < written / 2, `${name}: ${ms.toFixed(1)} ms, writing them out ${written.toFixed(1)} ms`);
  // Once the state and the entries have the issues' own IDs, there is nothing to look for.
  const { seen: settled } = evaluate({ now: NOW, errors: plain, seen });
  assert.ok(time(() => evaluate({ now: NOW, errors: plain, seen: settled })) < written / 10);
});

test('the numbers per version are the same whatever the functions are numbered', () => {
  const renumbered = (errors) => [...sessions(3, '1.0', NOW - 3 * DAY, [first]), ...sessions(4, '1.1', NOW - DAY, errors), ...sessions(5, '1.1', NOW - 20 * HOUR, [])];
  const of = (errors) => JSON.stringify(versions(ctxOf(renumbered(errors)))).replace(/[ps]_\d+/g, '');
  assert.equal(of([next]), of([first]));
});

test('a playtest keeps the ID its build gave an error, with the one for every build', () => {
  const [e] = playtestSummary(ctxOf(session('1.0', NOW - DAY, [first]))).errors;
  assert.deepEqual([e.fingerprint, e.issue], [OLD, N]);
});

test('an issue without a number has no earlier IDs', () => {
  const plain = { kind: 'exception', message: NRE, line: 1, fn: 'Shop.Buy', fingerprint: fingerprint('exception', NRE, 'Shop.Buy') };
  const [issue] = issueOf([plain]);
  assert.equal(issue.fingerprint, plain.fingerprint);
  assert.equal(issue.fingerprints, undefined);
  assert.equal(earlierIds(issue, savedIds([plain.fingerprint, OLD, NEW])).size, 0);
});
