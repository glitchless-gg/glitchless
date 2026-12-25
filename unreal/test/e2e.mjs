// Packages the test game (unreal/test/GlitchlessTest, which loads the plugin from unreal/Plugins) as a
// Development build, plays it against a fresh local Glitchless server and checks what arrives: what
// the plugin sent (recorded on the way in) and what the server made of it (its raw events and the
// /v1/query API the dashboard and the MCP tools read). ios.mjs does the same on an iPhone.
//
//   node unreal/test/e2e.mjs              build, cook and package, then play
//   node unreal/test/e2e.mjs --no-build   play the last package again
//   node unreal/test/e2e.mjs --offscreen  render with no window (on by itself over SSH on Windows)
//   UE_ROOT=/path/to/UE_5.8 node unreal/test/e2e.mjs   another engine (by default the newest one installed)
//
//   1. autoplay   the scripted run: events, context, hitches from game code, garbage collection and a
//                 map load, a log error, an ensure, a Blueprint error, a death, a bug report
//   2. crash      the same run ending in a crash: it is written to the outbox, each batch with its batch ID, and
//                 sent on the next launch; then one ending in a UE_LOG Fatal, and one that types into the bug report box
//   2d. leave     a level left twice: the game goes to the background mid-level (failing the level as "left" there),
//                 comes back and quits mid-level, while the first batch's answer is held back, so going to the
//                 background gives that batch up and it is sent again: the server stores it once, by its batch_id
//   2e. genre     properties, groups, a level with attributes, a zone, counts, flags and lists, and a connection
//                 that drops and comes back (the recorder's health answer lists the features a newer server has)
//   2f. switch    the player turns Glitchless off mid-level and back on (Set Enabled), then off with a crash, and a
//                 launch with it off sends nothing at all
//   3. measure    -glitchless-measure prints frame stats as one line of JSON and quits
// Last, nothing the server stored over all these runs is stored twice.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { ROOT, SDK, WINDOWS, checkAutoplay, checkDialog, checkGenre, checkMeasureLine, checkSentOnce, checker, events, freePort, packageGame, query, requireEngine, startRecorder, startServer } from './harness.mjs';
import { takeTurn } from '../../scripts/turn.mjs';

const build = !process.argv.includes('--no-build');
requireEngine({ compiles: build });
await takeTurn('unreal');

const PLATFORM = WINDOWS ? 'Win64' : 'Mac';
// The staged build: on a Mac, -archive copies the .app without its content (UE 5.8), so it is run where it was staged.
const STAGED = path.join(ROOT, 'unreal/test/GlitchlessTest/Saved/StagedBuilds');
// Over SSH a Windows game runs in session 0, which has no desktop to put a window on (D3D12 can't make its
// swapchain there): it renders offscreen instead. --offscreen does the same anywhere.
const offscreen = process.argv.includes('--offscreen') || (WINDOWS && !process.env.SESSIONNAME);
const { check, finish, results } = checker();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glitchless-unreal-'));

function executable() {
  // On Windows the staged GlitchlessTest.exe at the top only starts this one (and keeps its stdout to itself).
  const candidates = WINDOWS ? [path.join(STAGED, 'Windows/GlitchlessTest/Binaries/Win64/GlitchlessTest.exe'), path.join(STAGED, 'Windows/GlitchlessTest.exe')] : [path.join(STAGED, 'Mac/GlitchlessTest.app/Contents/MacOS/GlitchlessTest')];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error(`no packaged game in ${STAGED}`);
  return found;
}

// FPaths::ProjectSavedDir() of a packaged game. A Windows Development build isn't "installed" (only Shipping is), so
// its Saved folder is beside it. UE 5.8 signs Mac builds with App Sandbox, so theirs is in the app's container
// (named for its bundle ID), and the container's tmp is the one place outside it the game may write -glitchless-out.
function bundleId() {
  const plist = path.join(STAGED, 'Mac/GlitchlessTest.app/Contents/Info.plist');
  const r = spawnSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : 'gg.glitchless.unrealtest';
}
let container = path.join(os.homedir(), 'Library/Containers/gg.glitchless.unrealtest/Data');
let savedDir = WINDOWS ? path.join(STAGED, 'Windows/GlitchlessTest/Saved') : path.join(container, 'Library/Application Support/Epic/GlitchlessTest/Saved');
let outbox = path.join(savedDir, 'Glitchless/outbox.json');
let outDir = WINDOWS ? tmp : path.join(container, 'tmp');

// The game runs while this process keeps serving the recorder, so it is spawned, not spawnSync'd.
function launch(exe, args, timeout) {
  return new Promise((resolve) => {
    const child = spawn(exe, ['-windowed', '-ResX=1280', '-ResY=720', ...(offscreen ? ['-RenderOffscreen'] : []), '-unattended', '-nosound', '-nosplash', '-stdout', '-FullStdOutLogOutput', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('exit', (status, signal) => {
      clearTimeout(timer);
      resolve({ stdout: out, status, signal });
    });
  });
}

// A UE 5.8 Mac Development build sometimes dies as it starts, before it logs anything: the game thread empties
// the memory tracker (LLM, when -llm isn't given) while the main thread's first Apple Event pops a tag off it
// (FLLMGlobals::ProcessCommandLineInner, about 1 launch in 12 here). Glitchless isn't loaded yet, so such a
// launch is tried again. A planted crash comes long after the engine's first log line.
async function play(exe, args, label, { expectCrash = false, timeout = 180_000 } = {}) {
  const log = path.join(tmp, `${label}.log`);
  let run;
  for (let attempt = 1; attempt <= 3; attempt++) {
    run = await launch(exe, args, timeout);
    const diedStarting = (run.signal || run.status > 128) && !/LogInit/.test(run.stdout);
    if (!diedStarting) break;
    console.log(`   ${label}: the engine died as it started (${run.signal ?? run.status}), before Glitchless loads; again…`);
  }
  fs.writeFileSync(log, run.stdout);
  if (!expectCrash && run.status !== 0) throw new Error(`${label}: the game exited with ${run.status ?? run.signal} (log: ${log})`);
  if (expectCrash) await new Promise((r) => setTimeout(r, 2000)); // the OS writes its crash report
  return { ...run, log };
}

// Passes each request on (to the recorder, and so to the server, which stores it), but holds the answer to the first
// intake request back for holdMs: what a phone that stalled, or went to the background mid-send, sees.
async function holdingProxy(target, holdMs) {
  let first = true;
  const answers = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let status = 502;
    let text = '';
    try {
      const r = await fetch(`http://127.0.0.1:${target}${req.url}`, { method: req.method, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined, headers: { 'content-type': req.headers['content-type'] || 'text/plain' } });
      status = r.status;
      text = await r.text();
    } catch {}
    if (req.url.startsWith('/v1/intake')) {
      try {
        answers.push(JSON.parse(text));
      } catch {
        answers.push({ status, text });
      }
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, holdMs));
      }
    }
    if (res.writable) res.writeHead(status, { 'content-type': 'application/json' }).end(text);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, answers, close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))) };
}

// Answers every request with 200 and keeps what came: for a launch that must send nothing at all, GET /v1/health included.
async function tally() {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, requests, close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))) };
}

// Everything the server stored, as its file store wrote it.
function stored(dataDir) {
  if (!fs.existsSync(dataDir)) return [];
  return fs.readdirSync(dataDir).filter((f) => /^events-.*\.jsonl$/.test(f)).flatMap((f) => fs.readFileSync(path.join(dataDir, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
}

const BATCH_ID = /^b_[a-z0-9]{16}$/;
const port = await freePort();
const recorderPort = await freePort();
const batches = [];
let server;
let recorder;
try {
  if (build) packageGame(PLATFORM, path.join(tmp, 'package.log'));
  const exe = executable();
  if (!WINDOWS) {
    container = path.join(os.homedir(), 'Library/Containers', bundleId(), 'Data');
    savedDir = path.join(container, 'Library/Application Support/Epic/GlitchlessTest/Saved');
    outbox = path.join(savedDir, 'Glitchless/outbox.json');
    outDir = path.join(container, 'tmp');
  }
  fs.rmSync(path.join(savedDir, 'Glitchless'), { recursive: true, force: true });
  server = await startServer(port, path.join(tmp, 'data'));
  recorder = await startRecorder(recorderPort, port, batches);
  const intake = `-glitchless-intake=http://127.0.0.1:${recorderPort}`;

  // 1. autoplay
  console.log('1. autoplay…');
  await play(exe, ['-autoplay', intake], 'autoplay');
  checkAutoplay(check, batches, events(batches));
  checkSentOnce(check, batches);
  check('nothing is left in the outbox', () => assert.ok(!fs.existsSync(outbox), 'outbox.json is still there'));
  // Unreal's ini reads an unquoted // as the start of a comment: the test game's Intake is in quotes, as Project
  // Settings writes it, and the log names the address the run sends to (-glitchless-intake here), not the setting's.
  check('the log names where it sends, and the Intake setting loaded whole', () => {
    const text = fs.readFileSync(path.join(tmp, 'autoplay.log'), 'utf8');
    assert.match(text, new RegExp(`sending .* to http://127\\.0\\.0\\.1:${recorderPort}`));
    assert.doesNotMatch(text, /the Intake setting reads/);
  });

  // 2. crash
  console.log('2. crash, then a launch that sends it…');
  const before = batches.length;
  const crashed = await play(exe, ['-autoplay', '-glitchless-test-crash', intake], 'crash', { expectCrash: true });
  check('the crash run dies', () => assert.ok(crashed.status !== 0, `exited with ${crashed.status}`));
  const saved = fs.existsSync(outbox) ? fs.readFileSync(outbox, 'utf8') : '';
  check('the crash is in the outbox, with no ID (anonymous mode)', () => {
    assert.ok(saved.includes('"kind":"crash"'), 'no crash in the outbox');
    assert.ok(saved.includes('"reason":"crash"'), 'no session end');
    assert.ok(!/"(sid|pid|session_id|player_id)"/.test(saved), 'an ID was written to disk');
  });
  const savedIds = saved ? JSON.parse(saved).batches.map((b) => b.bid) : [];
  check('each batch in the outbox keeps its own batch ID, for the server to spot a repeat', () => {
    assert.ok(savedIds.length > 0 && savedIds.every((id) => BATCH_ID.test(id)), JSON.stringify(savedIds));
    assert.equal(new Set(savedIds).size, savedIds.length);
  });
  const beforeAfterCrash = batches.length;
  await play(exe, ['-glitchless-measure=2', intake], 'after-crash');
  check('the next launch sends the crash, with its callstack', () => {
    const crash = events(batches.slice(before)).find((e) => e.type === 'error' && e.kind === 'crash');
    assert.ok(crash, 'no crash arrived');
    assert.match(crash.fn || '', /UGlitchlessTestScript::Step/);
    assert.match(crash.stack, /^crash: /);
  });
  check('the next launch sends the saved batches under the batch IDs they were saved with', () => {
    const sent = new Set(batches.slice(beforeAfterCrash).map((b) => b.json?.batch_id));
    for (const id of savedIds) assert.ok(sent.has(id), `${id} was not sent: ${JSON.stringify([...sent])}`);
  });
  check('a crash whose session\'s first batch had gone comes after that session_start again, continued, with its device', () => {
    const outboxed = saved ? JSON.parse(saved) : { batches: [] };
    const hadStart = outboxed.batches.some((b) => b.events.some((e) => e.type === 'session_start'));
    const after = batches.slice(beforeAfterCrash);
    const sid = after.find((b) => b.json?.events?.some((e) => e.type === 'error' && e.kind === 'crash'))?.json.session_id;
    const first = after.find((b) => b.json?.session_id === sid)?.json.events[0];
    assert.equal(first?.type, 'session_start');
    if (hadStart) return; // the crash came before the first batch went: its own start goes with it
    assert.equal(outboxed.starts?.length, 1, 'its session_start saved beside the batches');
    assert.equal(first.continued, true);
    assert.equal(first.session_type, 'synthetic');
    // The plugin sends the engine as browser and its version apart; the server's sessions join them ("Unreal 5.8.0").
    assert.equal(first.device?.browser, 'Unreal');
    assert.match(first.device?.browser_version || '', /^5\./);
  });

  // 2b. a fatal error (UE_LOG Fatal) goes the same way
  console.log('2b. a fatal error, then a launch that sends it…');
  const beforeFatal = batches.length;
  const fatal = await play(exe, ['-autoplay', '-glitchless-test-fatal', intake], 'fatal', { expectCrash: true });
  check('the fatal run dies', () => assert.ok(fatal.status !== 0, `exited with ${fatal.status}`));
  await play(exe, ['-glitchless-measure=2', intake], 'after-fatal');
  check('the next launch sends the fatal error as a crash, with its message', () => {
    const crash = events(batches.slice(beforeFatal)).find((e) => e.type === 'error' && e.kind === 'crash');
    assert.ok(crash, 'no crash arrived');
    assert.match(crash.message, /Planted fatal error/);
  });

  // 2c. the bug report box, typed into and sent with Ctrl+Enter
  console.log('2c. the bug report box…');
  const beforeBox = batches.length;
  await play(exe, ['-autoplay', '-glitchless-test-dialog', intake], 'dialog');
  checkDialog(check, events(batches.slice(beforeBox)));

  // 2d. a level left twice, and a batch sent twice
  console.log('2d. a level left by going to the background and by quitting, and a batch sent again…');
  const beforeLeave = batches.length;
  const proxy = await holdingProxy(recorderPort, 4000);
  try {
    await play(exe, ['-autoplay', '-glitchless-test-leave', `-glitchless-intake=http://127.0.0.1:${proxy.port}`], 'leave');
  } finally {
    await proxy.close();
  }
  const leave = batches.slice(beforeLeave);
  // Each batch as it first arrived: a batch sent again repeats its events, which the server drops.
  const firstTries = leave.filter((b, i) => leave.findIndex((o) => o.json?.batch_id === b.json?.batch_id) === i);
  const leaveSid = leave[0]?.json?.session_id;
  check('leave: going to the background mid-level abandons the level before the end; the game\'s "left" fail after it is dropped; quitting mid-level abandons it again', () => {
    const outcomes = events(firstTries).filter((e) => e.type === 'session_end' || (e.level === 'arena-1' && /^level_/.test(e.type)));
    assert.deepEqual(outcomes.map((e) => [e.type, e.reason ?? e.cause ?? null]), [['level_start', null], ['level_abandon', 'background'], ['session_end', 'background'], ['level_abandon', 'quit'], ['session_end', 'quit']]);
    const [, abandon, end] = outcomes;
    assert.ok(abandon.ts <= end.ts, 'the abandon comes before the end');
    assert.ok(typeof abandon.duration_s === 'number' && abandon.duration_s > 0, `duration_s ${abandon.duration_s}`);
    assert.ok(events(firstTries).some((e) => e.type === 'custom' && e.name === 'app_resume'), 'no app_resume: the session did not go on');
    assert.equal(new Set(leave.map((b) => b.json?.session_id)).size, 1, 'coming back soon keeps the session');
  });
  check('repeats: the batch given up on in the background goes again under its batch_id, and the server answers it as a duplicate', () => {
    for (const b of leave) assert.match(b.json?.batch_id || '', BATCH_ID);
    const twice = leave.filter((b) => leave.filter((o) => o.json.batch_id === b.json.batch_id).length > 1);
    assert.ok(twice.length >= 2, `no batch was sent again: ${JSON.stringify(leave.map((b) => b.json.batch_id))}`);
    assert.deepEqual(twice[1].json.events, twice[0].json.events, 'a batch sent again must be the same batch');
    assert.ok(proxy.answers.some((a) => a.duplicate === true), JSON.stringify(proxy.answers));
  });
  await new Promise((r) => setTimeout(r, 300));
  check('leave: the server stores the session once, the level as abandoned, and no rage quit', () => {
    const mine = stored(path.join(tmp, 'data')).filter((e) => e.session_id === leaveSid);
    assert.ok(mine.length > 0, `nothing stored for ${leaveSid}`);
    assert.equal(mine.filter((e) => e.type === 'session_start').length, 1);
    assert.equal(mine.filter((e) => e.type === 'level_fail').length, 0, 'the "left" fail was stored');
    assert.equal(mine.filter((e) => e.type === 'level_abandon').length, 2);
  });
  const leaveSession = (await query(port, 'sessions')).sessions.find((s) => s.session_id === leaveSid);
  check('leave: the server reads the session as one that left arena-1, not a rage quit', () => {
    assert.ok(leaveSession, `no session ${leaveSid}`);
    assert.deepEqual(leaveSession.abandoned, ['arena-1']);
    assert.equal(leaveSession.rage_quit, false);
  });

  // 2e. the genre additions
  console.log('2e. properties, groups, counts, zones and a dropped connection…');
  const beforeGenre = batches.length;
  const genre = await play(exe, ['-autoplay', '-glitchless-test-genre', intake], 'genre');
  checkGenre(check, events(batches.slice(beforeGenre)), genre.stdout);

  // 2f. the player's off switch
  console.log("2f. the player's off switch…");
  const enabledFile = path.join(savedDir, 'Glitchless/enabled');
  const beforeSwitch = batches.length;
  await play(exe, ['-autoplay', '-glitchless-test-switch', intake], 'switch');
  const switched = batches.slice(beforeSwitch).filter((b) => b.json);
  const sids = [...new Set(switched.map((b) => b.json.session_id))];
  const ofSession = (sid) => switched.filter((b) => b.json.session_id === sid).flatMap((b) => b.json.events);
  const [offSession, onSession] = sids.map(ofSession);
  check('switch: turned off mid-level, the session goes quiet: no session_end, no level_abandon', () => {
    assert.equal(sids.length, 2, `sessions ${JSON.stringify(sids)}`);
    assert.ok(offSession.some((e) => e.type === 'custom' && e.name === 'before_off'), 'before_off was not sent');
    assert.ok(!offSession.some((e) => e.type === 'session_end' || e.type === 'level_abandon'), JSON.stringify(offSession.map((e) => e.type)));
  });
  check('switch: nothing done while it was off is sent: no event, error, hitch, frame or bug report', () => {
    const all = [...offSession, ...onSession];
    assert.ok(!all.some((e) => e.name === 'while_off' || e.type === 'bug_report' || /while off/.test(e.message || '')), 'something from while it was off arrived');
    const off = all.find((e) => e.name === 'before_off').ts + 2500;
    const on = all.find((e) => e.name === 'back_on').ts - 500;
    const kept = all.filter((e) => e.ts > off && e.ts < on);
    assert.deepEqual(kept.map((e) => e.type), []);
  });
  check('switch: turned back on, a new session with the properties still set, without a load or the outcome of the level it was in', () => {
    assert.equal(onSession[0]?.type, 'session_start');
    assert.deepEqual(onSession[0].props, { mode: 'squads', difficulty: 'hard' });
    assert.ok(onSession.some((e) => e.type === 'custom' && e.name === 'back_on'), 'back_on was not sent');
    assert.ok(!onSession.some((e) => e.type === 'load'), 'a second load');
    assert.deepEqual(onSession.filter((e) => /^level_(complete|fail|abandon)$/.test(e.type)).map((e) => e.level), ['arena-3']);
  });
  check('switch: the choice is saved on the device', () => assert.equal(fs.readFileSync(enabledFile, 'utf8').trim(), 'on'));
  const beforeOffCrash = batches.length;
  const offCrash = await play(exe, ['-autoplay', '-glitchless-test-switch-crash', intake], 'switch-crash', { expectCrash: true });
  check('switch: a crash with it off is not written to the outbox', () => {
    assert.ok(offCrash.status !== 0, `exited with ${offCrash.status}`);
    assert.equal(fs.readFileSync(enabledFile, 'utf8').trim(), 'off');
    assert.ok(!fs.existsSync(outbox), 'outbox.json was written');
    assert.ok(!events(batches.slice(beforeOffCrash)).some((e) => e.name === 'never'));
  });
  const quiet = await tally();
  let offLaunch;
  try {
    offLaunch = await play(exe, ['-glitchless-measure=2', `-glitchless-intake=http://127.0.0.1:${quiet.port}`], 'switch-off-launch');
  } finally {
    await quiet.close();
  }
  check('switch: a later launch with it off sends nothing at all, not even GET /v1/health, and its measure says so', () => {
    assert.deepEqual(quiet.requests, []);
    const line = offLaunch.stdout.split('\n').map((l) => l.trim()).find((l) => l.startsWith('{"glitchless_measure"'));
    assert.ok(line, 'no measure line');
    assert.match(JSON.parse(line).glitchless_measure.error || '', /Glitchless is off/);
  });
  fs.rmSync(enabledFile, { force: true }); // the runs after this one start on

  // 3. measure
  console.log('3. measure…');
  fs.mkdirSync(outDir, { recursive: true });
  const measureOut = path.join(outDir, 'glitchless-measure.json');
  fs.rmSync(measureOut, { force: true });
  const m3 = await play(exe, ['-glitchless-off', '-glitchless-warmup=1', '-glitchless-measure=5', `-glitchless-out=${measureOut}`], 'measure');
  const printed = checkMeasureLine(check, m3.stdout);
  check('measure: writes the same JSON to -glitchless-out', () => {
    assert.ok(fs.existsSync(measureOut), `nothing written to ${measureOut}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(measureOut, 'utf8')).glitchless_measure.frames, printed?.frames);
  });

  // What the server made of it.
  await new Promise((r) => setTimeout(r, 300));
  const { sessions } = await query(port, 'sessions');
  check('the server has the sessions, with the Unreal device', () => {
    // An anonymous crash arrives as a short session of its own, under a new ID after its session's start again
    // (continued): nothing on disk ties it to the one it ended.
    const started = sessions.filter((s) => s.browser);
    assert.ok(started.length >= 4, `${started.length} sessions with a start`);
    for (const s of started) assert.match(s.browser, /^Unreal 5\./);
  });
  const { issues } = await query(port, 'errors');
  check('the server groups the errors', () => {
    for (const kind of ['log_error', 'ensure', 'script', 'crash']) assert.ok(issues.some((i) => i.kind === kind), `no ${kind} issue: ${JSON.stringify(issues.map((i) => i.kind))}`);
    assert.ok(issues.find((i) => i.kind === 'ensure').sessions >= 2, 'the ensure should be one issue across both runs');
  });
  const { reports } = await query(port, 'reports');
  check('the server keeps the bug reports, with their screenshots', () => {
    const planted = reports.filter((r) => /Planted bug report|Door stuck/.test(r.note));
    assert.ok(planted.length >= 2, JSON.stringify(reports.map((r) => r.note)));
    assert.ok(planted.every((r) => r.has_screenshot), 'a report lost its screenshot');
  });
  const one = reports.length ? (await query(port, 'report', { id: reports[0].id })).report : null;
  check('a report reads back with its screenshot, recent events and frames', () => {
    assert.match(one?.screenshot || '', /^data:image\/jpeg;base64,/);
    assert.ok(one.recent.length > 0 && one.frames.length > 0, 'no recent events or frames');
    assert.equal(one.sdk, SDK);
  });
  const perf = await query(port, 'performance');
  check('the server reads the frame times', () => assert.ok(perf.distribution && JSON.stringify(perf).includes('Template_Default'), 'no performance for the level'));
  check('every batch carries a batch_id, and the server stored no event twice over all the runs', () => {
    for (const b of batches) assert.match(b.json?.batch_id || '', BATCH_ID);
    // How many times the game made each event, counting a batch sent again (same batch_id) once. The genre run
    // tracks "shot" 30 times in one frame on purpose, so equal events in one batch are each stored.
    const key = (sid, e) => `${sid}|${e.type}|${e.ts}|${e.name ?? ''}`;
    const made = new Map();
    const sent = new Map(batches.filter((b) => b.json).map((b) => [b.json.batch_id, b.json]));
    for (const b of sent.values()) for (const e of b.events || []) made.set(key(b.session_id, e), (made.get(key(b.session_id, e)) || 0) + 1);
    const kept = new Map();
    for (const e of stored(path.join(tmp, 'data'))) {
      const k = key(e.session_id, e);
      kept.set(k, (kept.get(k) || 0) + 1);
      assert.ok(kept.get(k) <= (made.get(k) || 1), `stored twice: ${e.type} ${e.ts} in ${e.session_id}`);
    }
    assert.ok(kept.size > 0, 'nothing stored');
  });
} catch (err) {
  results.push(['FAIL', 'run', err.message]);
} finally {
  server?.kill();
  recorder?.close();
  fs.writeFileSync(path.join(tmp, 'batches.json'), JSON.stringify(batches)); // everything the plugin sent, for a look
}

finish(PLATFORM, tmp);
