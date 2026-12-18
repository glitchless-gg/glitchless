// A query's budget: how long it may run, and how its work is told to stop.
//
// app.js runs each query inside one (runWithin). A store finds it from wherever it is in that query's work (budget(),
// kept in an AsyncLocalStorage so nothing is passed down through every call):
//
//   checkpoint()   between steps of a long read: throws once the time is up, so no further step starts
//   signal         aborts what is already waiting on a network or a database
//   hold()         keeps one of something scarce (a store's limit on heavy reads) for the whole query, given back
//                  when its work has stopped
//   notes          what the answer's Server-Timing header says about it (app.js)
//   caller         who asked (a key, a person, a share link), so a store can share what is scarce out fairly
//   inLine         set by a store while the query waits in line for a heavy read: → the refusal it gets if its time
//                  runs out there, since it was kept waiting, not too big
//
// A read is refused in three ways (ReadRefused): `busy`, a 429 with Retry-After, the server is doing as many heavy reads
// as it takes on at once, so try again shortly (the server working as designed, not a fault, so not a 5xx);
// `deadline`, a 503, this one took too long and was stopped, so ask for less; and too large (reason `deadline` too,
// which every client answers by asking for less), a 422: the range holds more than the server can read at once,
// which asking again never changes, so a fault of the ask, not of the server (a 5xx pages whoever runs it).
// A timer can't fire while synchronous work holds the event loop, so checkpoints read the clock themselves, and the
// answer is checked against it once more before it goes out.

import { AsyncLocalStorage } from 'node:async_hooks';

export const DEFAULT_QUERY_DEADLINE_MS = 25_000;
// How long work that was told to stop may keep what it holds: a step with no checkpoint in it mustn't keep a heavy
// read's slot from everyone else for good.
export const GRACE_MS = 5_000;

export class ReadRefused extends Error {
  // reason: 'busy' (429) or 'deadline' (503); retryAfter: seconds, when trying again soon is the thing to do; behind:
  // 'own' when what it waited on was the same caller's other read (an agent's parallel calls, a person's other tab).
  // tooLarge: refused for what it would hold, not for time (a store may answer it another way: by day).
  constructor(reason, message, { retryAfter = null, behind = null, tooLarge = false } = {}) {
    super(message);
    this.reason = reason;
    this.status = reason === 'busy' ? 429 : tooLarge ? 422 : 503;
    this.retryAfter = retryAfter;
    this.behind = behind;
    this.tooLarge = tooLarge;
  }
}

// "25 seconds", "1 second", "0.2 seconds".
export function seconds(ms) {
  const s = ms / 1000;
  const n = s >= 10 ? Math.round(s) : Math.round(s * 10) / 10 || Math.round(s * 100) / 100;
  return `${n} second${n === 1 ? '' : 's'}`;
}

export const tooLong = (deadlineMs) => new ReadRefused('deadline', `This took more than ${seconds(deadlineMs)} to read, so it was stopped. Ask for a shorter range.`);
// Refused before it starts: more than the server can hold in memory at once (a store's limit on what its reads keep).
// The same reason as one stopped for taking too long, which every client already answers by asking for less; a 422.
export const tooLarge = () => new ReadRefused('deadline', 'This range holds more than Glitchless can read at once, so it was not read. Ask for a shorter range.', { tooLarge: true });

// A refused read's code in an API that names its errors by code (Glitchless Cloud's /api and /v1/agent): BUSY (429),
// RANGE_TOO_LARGE (422: the range holds more than can be read at once; those APIs' TOO_LARGE is a request body over
// their limit, a 413), or TOO_LONG (503).
export function refusedCode(err) {
  return err.reason === 'busy' ? 'BUSY' : err.tooLarge ? 'RANGE_TOO_LARGE' : 'TOO_LONG';
}
export const tooBusy = (retryAfter) => new ReadRefused('busy', `Glitchless is busy with other large reads. Try again in ${seconds(retryAfter * 1000)}, or ask for a shorter range.`, { retryAfter });
export const ownBusy = (retryAfter) => new ReadRefused('busy', 'Your other large read was still running, so this one waited for it and ran out of time. Ask again once that one is done, or ask for a shorter range.', { retryAfter, behind: 'own' });
// Stopped at once: the same caller's other read, running at the same time, needs the memory this one holds.
export const ownRoom = (retryAfter) => new ReadRefused('busy', 'Your other large read running at the same time needed the memory this one was using, so this one was stopped. Ask again once that one is done, or ask for a shorter range.', { retryAfter, behind: 'own' });

const current = new AsyncLocalStorage();

// The budget of the query being answered, or null outside one (a host's own reads, tests of a store).
export const budget = () => current.getStore() ?? null;

// Between steps of a long read: throws ReadRefused once the query's time is up.
export function checkpoint() {
  current.getStore()?.check();
}

// deadlineMs: 0 (or less) for no deadline. graceMs: how long stopped work may keep what it holds. caller: who asked.
export function newBudget({ deadlineMs = DEFAULT_QUERY_DEADLINE_MS, graceMs = GRACE_MS, now = Date.now, caller = null } = {}) {
  const controller = new AbortController();
  const holds = new Map();
  const ends = [];
  let ended = false;
  const b = {
    now,
    startedAt: now(),
    deadlineMs,
    graceMs,
    deadlineAt: deadlineMs > 0 ? now() + deadlineMs : Infinity,
    signal: controller.signal,
    notes: {},
    caller,
    inLine: null,
    stop() {
      if (!controller.signal.aborted) controller.abort(tooLong(deadlineMs));
    },
    check() {
      if (!controller.signal.aborted && now() >= b.deadlineAt) b.stop();
      if (controller.signal.aborted) throw controller.signal.reason;
    },
    // The query's one hold on `key`: `acquire()` → a function that gives it back, called at the first ask. Every ask
    // while that one is pending waits on it (or gets its refusal); a refusal isn't kept, so a later ask tries again
    // (a read the answer needs, after one that only added to it was refused).
    hold(key, acquire) {
      if (!holds.has(key)) {
        const held = acquire().then((release) => {
          if (ended) release();
          else ends.push(release);
        });
        holds.set(key, held);
        held.catch(() => holds.get(key) === held && holds.delete(key));
      }
      return holds.get(key);
    },
    end() {
      ended = true;
      for (const release of ends.splice(0)) release();
    },
  };
  return b;
}

// fn's answer, or ReadRefused at the deadline, when the work is told to stop (it carries on to its next checkpoint,
// and what it held goes back once it has stopped, or after a few seconds if it doesn't).
export function runWithin(b, fn) {
  const work = current.run(b, async () => fn());
  work.then(b.end, b.end);
  if (b.deadlineAt === Infinity) return work;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => {
        const waiting = b.inLine?.();
        b.stop();
        reject(waiting ?? b.signal.reason);
        setTimeout(b.end, b.graceMs).unref?.();
      },
      Math.max(0, b.deadlineAt - b.now()),
    );
    work.then(
      (value) => {
        clearTimeout(timer);
        // The work may have finished late with the timer still waiting for its turn.
        try {
          b.check();
          resolve(value);
        } catch (err) {
          reject(err);
        }
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

// A deadline setting from the environment (milliseconds; 0 turns it off), or the default.
export function deadlineFrom(value) {
  const ms = Number(value);
  return value != null && value !== '' && Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_QUERY_DEADLINE_MS;
}
