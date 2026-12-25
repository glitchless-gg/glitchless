// Waiting in the tests that play against a stand-in build or Studio.

/**
 * Waits until check() answers something. → its answer. It fails after `ms`, and given the playtest that should bring it
 * about, as soon as that ends without it, so a run that goes wrong fails the test instead of holding it for ever.
 */
export async function until(check, what, { run, ms = 30_000 } = {}) {
  let ended = null;
  run?.then(
    () => (ended = new Error(`the run ended before ${what}`)),
    (err) => (ended = new Error(`the run failed before ${what}: ${err.message}`, { cause: err })),
  );
  for (const end = Date.now() + ms; ; ) {
    const over = ended ?? (Date.now() > end && new Error(`${ms / 1000} s passed before ${what}`));
    const v = await check();
    if (v) return v;
    if (over) throw over;
    await new Promise((r) => setTimeout(r, 20));
  }
}

// How often a run asks Studio and the server (src/roblox.js and src/run.js), in ms.
const PAUSES = new Set([500, 1000, 1500, 3000]);

/**
 * Asks ten times as often in this process: the stand-in's play test is over in 0.3 s, and most of a run was the pause
 * before it asked. Only those pauses are shorter. Time caps and waits go by the clock, as they are set.
 */
export function askOften() {
  const { setTimeout: real } = globalThis;
  globalThis.setTimeout = (fn, ms, ...args) => real(fn, PAUSES.has(ms) ? ms / 10 : ms, ...args);
}
