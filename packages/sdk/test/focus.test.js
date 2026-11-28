// Time without focus is not a frame. A window behind others, or a frame the player hasn't clicked into (itch.io, a
// Reddit post), can be throttled to a frame every half second or second while the page still says it is visible, and
// each of those frames was a hitch (glitchless_feedback fb_t7pp24f4yj, against a Godot web export, which had the same
// rule). On iOS, Control Center, a call or Siri take focus without hiding the page. A real freeze still counts.
//
// The frames come from the SDK's own requestAnimationFrame loop or, for an engine adapter, from Phaser's steps (a
// stand-in game, as in phaser.test.js), and the wall clock moves with them, so a window's start and duration say
// whether the time away was left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const listen = (map) => (name, fn) => map.set(name, [...(map.get(name) || []), fn]);
const windowListeners = new Map();
const documentListeners = new Map();
const fire = (name, event = {}) => (windowListeners.get(name) || []).forEach((fn) => fn({ isTrusted: true, ...event }));
const fireDocument = (name) => (documentListeners.get(name) || []).forEach((fn) => fn({ isTrusted: true }));
let focused = true; // what document.hasFocus() says
globalThis.document = { hidden: false, visibilityState: 'visible', referrer: '', hasFocus: () => focused, addEventListener: listen(documentListeners), createElement: () => ({ getContext: () => null }) };
globalThis.location = { origin: 'http://localhost:5175', pathname: '/' };
let wall = 1_700_000_000_000;
Date.now = () => wall;
let lastRaf = null;
globalThis.requestAnimationFrame = (fn) => {
  lastRaf = fn;
  return 0;
};

const { Glitchless } = await import('../src/core.js');
const { instrumentPhaser } = await import('../src/phaser.js');
const { builtInTools } = await import('../src/webmcp.js');

class Emitter {
  constructor() {
    this.l = new Map();
  }
  on(name, fn) {
    this.l.set(name, [...(this.l.get(name) || []), fn]);
    return this;
  }
  once(name, fn) {
    return this.on(name, fn);
  }
  off() {
    return this;
  }
  emit(name, ...args) {
    for (const fn of this.l.get(name) || []) fn(...args);
  }
}

// How a frame reaches the SDK: its own requestAnimationFrame loop, or one Phaser step (what Game.step emits).
const DRIVERS = {
  raf: (gd) => {
    const raf = gd.raf;
    return (t) => raf(t);
  },
  phaser: (gd) => {
    const game = { events: new Emitter(), isBooted: true, loop: { running: true }, scene: { scenes: [] }, renderer: { gl: { drawArrays() {}, drawElements() {}, linkProgram() {}, deleteProgram() {} } }, textures: Object.assign(new Emitter(), { list: {} }), sound: { sounds: [] }, canvas: null };
    instrumentPhaser(gd, { game });
    assert.equal(gd.externalClock, true, "Phaser's steps are the clock");
    return (t) => {
      game.events.emit('prestep', t, 16.7);
      game.events.emit('poststep', t, 16.7);
      game.events.emit('prerender', game.renderer, t, 16.7);
      game.events.emit('postrender', game.renderer, t, 16.7);
    };
  },
};

// Made without `window` (no timers or lifecycle listeners), then given the frame loop and its listeners.
function sdk({ hasFocus = true, driver = 'raf' } = {}) {
  windowListeners.clear();
  documentListeners.clear();
  focused = hasFocus;
  delete document.activeElement;
  document.hidden = false;
  document.visibilityState = 'visible';
  const gd = new Glitchless({ service: 'focus', version: '1.0.0', intake: null });
  globalThis.window = { addEventListener: listen(windowListeners) };
  gd.installFrameLoop();
  gd.raf = lastRaf;
  delete globalThis.window;
  gd.frame = DRIVERS[driver](gd);
  return gd;
}

function play(gd, t, frames, ms = 16.7) {
  for (let i = 0; i < frames; i++) {
    t += ms;
    wall += ms;
    gd.frame(t);
  }
  return t;
}

// The player goes to another window: the page loses focus, then the browser draws it every `ms`.
function leave() {
  focused = false;
  fire('blur');
}

function comeBack() {
  focused = true;
  fire('focus');
}

const windows = (gd) => gd.queue.filter((e) => e.type === 'frame_window');
const hitches = (gd) => gd.pendingHitches.length + gd.queue.filter((e) => e.type === 'hitch').length;
const near = (a, b, what, within = 0.1) => assert.ok(Math.abs(a - b) <= within, `${what}: ${a}, not about ${b}`);

test('time out of focus is not a frame, so it is no freeze', () => {
  const gd = sdk();
  let t = play(gd, 1000, 60);
  leave();
  t += 1500; // Control Center is down: nothing is drawn
  wall += 1500;
  comeBack();
  play(gd, t, 60);
  assert.equal(gd.win.frozen, 0);
  assert.ok(gd.win.max < 100, `worst frame ${gd.win.max} ms`);
});

test('a real freeze, with focus all along, is still a frozen frame', () => {
  const gd = sdk();
  let t = play(gd, 1000, 60);
  t += 1500;
  wall += 1500;
  play(gd, t, 60);
  assert.equal(gd.win.frozen, 1);
  assert.ok(gd.win.max >= 1500, `worst frame ${gd.win.max} ms`);
});

for (const driver of ['raf', 'phaser']) {
  test(`${driver}: a window behind others, throttled to a frame every 500 ms without focus, times none of those frames`, () => {
    const gd = sdk({ driver });
    let t = play(gd, 1000, 120);
    leave();
    t = play(gd, t, 40, 500); // 20 s behind other windows, still "visible"
    assert.equal(hitches(gd), 0, 'hitches while the page had no focus');
    assert.equal(gd.win.frames, 0, 'frames timed while the page had no focus');
    // The window open as it lost focus closed then, with the frames before it: the 20 s away are in no window.
    const [w] = windows(gd);
    assert.equal(windows(gd).length, 1);
    assert.equal(w.frames, 119);
    near(w.duration_s, 2, 'its duration');
    assert.equal(gd.stats.hitches, 0);
  });

  test(`${driver}: with focus back, frames are timed again from the next frame, in a window of their own`, () => {
    const gd = sdk({ driver });
    let t = play(gd, 1000, 60);
    leave();
    t = play(gd, t, 10, 500);
    comeBack();
    const back = Date.now();
    play(gd, t, 60);
    assert.equal(hitches(gd), 0);
    assert.equal(gd.win.frames, 59, 'the first frame after focus only starts the clock');
    assert.equal(gd.win.startedAt, back, 'the window open while away closed as focus came back');
    gd.closeWindow();
    const w = windows(gd).at(-1);
    near(w.duration_s, 1, 'its duration');
    near(w.fps, 59, 'its fps', 1);
    assert.ok(w.ft_max < 20, `worst frame ${w.ft_max} ms`);
  });

  test(`${driver}: a page without focus as the game starts (a frame not clicked into) times nothing until it has`, () => {
    const gd = sdk({ driver, hasFocus: false }); // no blur ever comes for it
    let t = play(gd, 1000, 30, 500);
    assert.equal(gd.win.frames, 0);
    assert.equal(hitches(gd), 0);
    assert.ok(gd.firstFrameAt > 0, 'the first frame drawn is still the time to first frame');
    comeBack();
    play(gd, t, 60);
    assert.equal(gd.win.frames, 59);
  });

  test(`${driver}: pressed back in without focus, then covered: the throttled frames stop timing until the next press`, () => {
    const gd = sdk({ driver, hasFocus: false });
    let t = play(gd, 1000, 30);
    fire('pointerdown', { pointerType: 'mouse' }); // a game that cancels pointerdown: no focus comes
    t = play(gd, t, 120);
    t = play(gd, t, 40, 500); // the player puts another window over it: this frame never had focus, so no blur
    assert.equal(hitches(gd), 0);
    assert.equal(gd.untimed(), 'no_focus');
    assert.equal(windows(gd)[0].frames, 119, 'the frames played before the window was covered');
    t = play(gd, t, 1, 340); // one slow frame on its own, between throttled ones: still nothing
    fire('pointerdown', { pointerType: 'mouse' }); // back in
    t = play(gd, t, 30);
    t = play(gd, t, 1, 300); // a single slow frame between normal ones is still a hitch
    play(gd, t, 30);
    assert.equal(gd.untimed(), null);
    assert.equal(gd.win.hitches, 1);
  });

  test(`${driver}: pauseTiming(true) stops timing until pauseTiming(false); on or off, the last call wins`, () => {
    const gd = sdk({ driver });
    let t = play(gd, 1000, 60);
    gd.pauseTiming(true);
    gd.pauseTiming(); // true again: not counted
    assert.deepEqual(windows(gd).map((w) => w.frames), [59], 'the window closes as timing stops');
    t = play(gd, t, 20, 250); // an idle screen drawn four times a second on purpose
    assert.equal(gd.win.frames, 0);
    assert.equal(hitches(gd), 0);
    gd.pauseTiming(false); // one call turns it back on
    const back = Date.now();
    play(gd, t, 60);
    assert.equal(gd.win.frames, 59);
    assert.equal(gd.win.startedAt, back);
  });
}

test('a press in the page starts timing again, though focus never came back', () => {
  for (const [name, event] of [
    ['pointerdown', { pointerType: 'mouse' }],
    ['pointerdown', { pointerType: 'touch' }],
    ['keydown', { code: 'Space' }],
  ]) {
    const gd = sdk();
    let t = play(gd, 1000, 60);
    leave();
    t = play(gd, t, 10, 500);
    focused = true; // the browser says it has focus, but no focus event came
    fire(name, event);
    play(gd, t, 60);
    assert.equal(gd.win.frames, 59, `${name} (${event.pointerType || event.code})`);
  }
});

test('a click in a frame that never gets focus (a game that cancels pointerdown) still starts timing', () => {
  // Measured in Chromium: a game in a frame whose pointerdown or mousedown handler calls preventDefault never gets
  // focus from a click, so no focus event comes and document.hasFocus() stays false the whole session.
  const gd = sdk({ hasFocus: false });
  let t = play(gd, 1000, 30);
  fire('pointerdown', { pointerType: 'mouse' });
  play(gd, t, 60);
  assert.equal(gd.win.frames, 59);
  gd.checkFocus(); // the window timer's check leaves a page a press brought back alone
  assert.equal(gd.untimed(), null);
});

test('a press the page made itself (dispatchEvent) is not the player coming back', () => {
  const gd = sdk();
  let t = play(gd, 1000, 60);
  leave();
  fire('keydown', { isTrusted: false, code: 'ArrowLeft' });
  play(gd, t, 20, 500);
  assert.equal(gd.win.frames, 0);
  assert.equal(hitches(gd), 0);
});

test('focus moving into a frame of the page (an ad, a widget) leaves its frames timed', () => {
  const gd = sdk();
  let t = play(gd, 1000, 60);
  document.activeElement = { tagName: 'IFRAME' };
  fire('blur'); // the page itself still has focus: document.hasFocus() is true
  play(gd, t, 60);
  gd.checkFocus();
  assert.equal(gd.win.frames, 118, 'one frame is skipped across the blur, as before');
  assert.equal(windows(gd).length, 0);
});

test('focus in a frame of the page, then the browser loses it: no blur comes, but timing stops', () => {
  // Throttled: the run of slow frames stops it at once.
  const covered = sdk();
  let t = play(covered, 1000, 120);
  document.activeElement = { tagName: 'IFRAME' };
  fire('blur');
  focused = false; // the browser goes behind other windows: the page hears nothing
  play(covered, t, 40, 500);
  assert.equal(hitches(covered), 0);
  assert.equal(covered.untimed(), 'no_focus');
  // Not throttled (beside the window that has focus): the window timer's check stops it.
  const beside = sdk();
  t = play(beside, 1000, 120);
  document.activeElement = { tagName: 'IFRAME' };
  fire('blur');
  focused = false;
  t = play(beside, t, 60);
  beside.checkFocus();
  assert.equal(beside.untimed(), 'no_focus');
  play(beside, t, 60);
  assert.equal(beside.win.frames, 0);
  comeBack();
  assert.equal(beside.untimed(), null);
});

test('a hidden page shows again in a window of its own, though no timer ran while it was hidden', () => {
  const gd = sdk();
  let t = play(gd, 1000, 120);
  document.hidden = true;
  document.visibilityState = 'hidden';
  fireDocument('visibilitychange');
  t += 60_000; // a minute in the background, the phone's timers frozen
  wall += 60_000;
  document.hidden = false;
  document.visibilityState = 'visible';
  fireDocument('visibilitychange');
  play(gd, t, 180);
  gd.closeWindow();
  const [before, after] = windows(gd);
  near(before.duration_s, 2, 'the window before');
  assert.equal(after.frames, 179);
  near(after.duration_s, 3, 'the window after');
  near(after.fps, 60, 'its fps', 1);
});

test('pauseTiming and focus are apart: focus back while paused stays untimed, and so does unpausing without focus', () => {
  const gd = sdk();
  let t = play(gd, 1000, 60);
  gd.pauseTiming(true);
  leave();
  comeBack();
  t = play(gd, t, 20, 250);
  assert.equal(gd.win.frames, 0, 'focus back while paused');
  leave();
  gd.pauseTiming(false);
  t = play(gd, t, 20, 500);
  assert.equal(gd.win.frames, 0, 'unpaused without focus');
  comeBack();
  play(gd, t, 60);
  assert.equal(gd.win.frames, 59);
});

test("measure() still times a page without focus (an agent's browser is seldom the focused window) and says so", async () => {
  const gd = sdk({ hasFocus: false });
  const result = gd.measure(0.05);
  play(gd, 1000, 31);
  const r = await result;
  assert.equal(typeof r, 'object', String(r));
  assert.equal(r.frames, 30);
  assert.equal(r.unfocused_frames, 30);
  assert.equal(gd.win.frames, 0, "the session's own frames stay untimed");
  // With focus, nothing is said.
  const focusedSdk = sdk();
  const again = focusedSdk.measure(0.05);
  play(focusedSdk, 1000, 31);
  assert.equal((await again).unfocused_frames, undefined);
});

test('measure() on a page that never had focus reads hitches and the frame budget from its own frames', async () => {
  // A heavy scene drawn steadily at 60 ms a frame is slow, not stuttering; a 120 Hz screen has an 8.33 ms budget.
  for (const [ms, budget] of [
    [60, 33.33],
    [8.33, 8.33],
  ]) {
    const gd = sdk({ hasFocus: false });
    const t = play(gd, 1000, 700, ms);
    const result = gd.measure(0.05);
    play(gd, t, 100, ms);
    const r = await result;
    assert.equal(r.hitch_count, 0, `${ms} ms frames`);
    assert.equal(r.frame_budget_ms, budget, `${ms} ms frames`);
  }
});

test('measure() times nothing while the game has paused timing, and says why', async () => {
  const gd = sdk();
  gd.pauseTiming(true);
  const result = gd.measure(0.05);
  play(gd, 1000, 31);
  const r = await result;
  assert.equal(typeof r, 'string');
  assert.match(r, /pauseTiming/);
});

test("glitchless_live_performance says when frames aren't timed now, and starts over when they are", () => {
  const live = (gd) => builtInTools(gd).find((t) => t.name === 'glitchless_live_performance').execute();
  const gd = sdk();
  let t = play(gd, 1000, 60);
  assert.equal(live(gd).not_timed_now, undefined);
  leave();
  assert.match(live(gd).not_timed_now, /no focus.*from the frames before/);
  comeBack();
  assert.equal(live(gd), 'No frames rendered yet.', 'the frames from before focus left are not shown as now');
  t = play(gd, t, 40);
  assert.equal(live(gd).frame_ms.window_frames, 39);
  gd.pauseTiming(true);
  assert.match(live(gd).not_timed_now, /pauseTiming\(true\)/);
  const unclicked = sdk({ hasFocus: false });
  play(unclicked, 1000, 30);
  assert.match(live(unclicked), /^No frames timed yet: the page has no focus/);
});
