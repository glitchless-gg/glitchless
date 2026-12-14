// Temp folders that go away by themselves, for every test in the repo. In November and December 2026 the tests left
// over 23,000 of them behind, gigabytes a night, because each one made its own and few removed it.
//
//   tempDir('rollups')   a new empty folder, removed when this process ends: the tests passed, failed or threw, or it
//                        was stopped with Ctrl-C or a timeout's SIGTERM
//
// They sit in one folder per process, <temp>/glitchless-tests-<user id>/<pid>-xxxxxx. Only a process that was killed
// outright (SIGKILL, a power cut) leaves its own behind, or one whose child still wrote there after it ended. The name
// says which process made it, so the next one to ask for a folder removes it, an hour after its last change, and never
// touches one whose process still runs. GLITCHLESS_KEEP_TMP=1 keeps them that hour, to look at what a test wrote.
//
// Tests ask for folders here only (scripts/check-repo.mjs says so), and one that writes a lot removes its own as soon
// as it has closed what's open in it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ABANDONED_MS = 3_600_000;
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };
let mine = null; // this process's folder, made at the first tempDir()

// maxRetries: on Windows a file can stay busy for a moment after it's closed.
const remove = (dir) => {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Still held, or another process got to it first: whoever sweeps next has it.
  }
};

const runs = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH'; // EPERM: it runs, as someone else
  }
};

// Removes what killed processes left under `parent`. → the names it removed
export function sweep(parent, now = Date.now()) {
  const gone = [];
  for (const name of fs.readdirSync(parent)) {
    const pid = Number(/^(\d+)-/.exec(name)?.[1]);
    if (!pid || runs(pid)) continue;
    const dir = path.join(parent, name);
    const changed = fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs;
    if (changed === undefined || now - changed < ABANDONED_MS) continue;
    remove(dir);
    gone.push(name);
  }
  return gone;
}

function home() {
  if (mine) return mine;
  const parent = path.join(os.tmpdir(), `glitchless-tests-${process.getuid?.() ?? 'me'}`);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  try {
    sweep(parent);
  } catch {
    // Tidying never fails a test.
  }
  mine = fs.mkdtempSync(path.join(parent, `${process.pid}-`));
  process.on('exit', () => process.env.GLITCHLESS_KEEP_TMP !== '1' && remove(mine));
  // A signal ends the process without 'exit', unless someone listens. With listeners of their own (the test runner, a
  // script that stops its game first), they end it and 'exit' follows.
  for (const [signal, number] of Object.entries(SIGNALS)) {
    process.on(signal, () => {
      if (process.listenerCount(signal) === 1) process.exit(128 + number);
    });
  }
  return mine;
}

export const tempDir = (name = 'tmp') => fs.mkdtempSync(path.join(home(), `${name}-`));
