// Runs one of the repo's test suites, unless it already passed on this computer with exactly the files here now.
//   node scripts/test-suite.mjs test:suite scripts/test/not-covered.txt      what npm test does after the repo checks
//   npm test -- --all                                                        runs it whatever passed before
//   node scripts/test-suite.mjs --changed scripts/test/not-covered.txt       for a pull request: run=true or run=false
//
// A suite covers every file in the repo except what its not-covered.txt lists, so a new folder counts until someone says
// it doesn't. The files themselves are compared, as they are on disk, committed or not: never commits or dates. A pass is
// kept in the repo's .git folder, which its worktrees share, and counts for a week, since a suite also depends on things
// this can't compare (which browsers and engines are installed, the clock). Only a whole run that passed is kept, and
// only if no covered file was touched while it ran. In CI, or with no git, the suite always runs.
//
// The list is checked by every run on a Mac: the suite runs in a sandbox where nothing outside its files can be read,
// so a test that starts reading a file listed as not covered fails there.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, takeTurn } from './turn.mjs';

const WEEK = 7 * 86_400_000;
// Whatever the lists say: these change what a suite runs, or which files it covers.
const ALWAYS = '(package(-lock)?[.]json|not-covered[.]txt)$';
// Variables that Node or a package reads, besides those the covered files name.
const READ_BY_PACKAGES = /^(NODE|AWS|GLITCHLESS|LC)_|^(LANG|TZ)$|_PROXY$/i;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const names = (...args) => git(...args).split('\0').filter(Boolean);

const args = process.argv.slice(2);
const changedOnly = args[0] === '--changed';
if (changedOnly) args.shift();
const script = changedOnly ? null : args.shift();
const listFile = args.shift();
// npm test --all, without the --, reaches a script only as npm's own setting.
const all = args.includes('--all') || process.env.npm_config_all === 'true';
const unknown = args.filter((a) => a !== '--all');
if (!listFile || unknown.length) {
  console.error(unknown.length ? `npm test runs whole suites and takes only --all, not ${unknown.join(' ')}. For one file: node --test <file>` : 'node scripts/test-suite.mjs <npm script> <not-covered.txt> [--all]');
  process.exit(64);
}

const notCovered = fs.readFileSync(listFile, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
const always = new RegExp(`(^|/)${ALWAYS}`);
const covers = (f) => always.test(f) || !notCovered.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));

// In a pull request's checkout HEAD merges it into the branch it's for, HEAD^1. Anything unexpected means run.
if (changedOnly) {
  let changed = [];
  try {
    git('rev-parse', '--verify', 'HEAD^2');
    changed = names('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD');
  } catch {}
  const needs = changed.filter(covers);
  if (!changed.length) console.error('No list of changed files here, so this suite runs.');
  else console.error(`This suite covers ${needs.length} of the ${changed.length} changed files${needs.length ? `, such as ${needs[0]}` : ', so it doesn\'t run'}.`);
  console.log(`run=${!changed.length || needs.length > 0}`);
  process.exit(0);
}

// The covered files, and all else that decides how the suite goes, as one hash; and when each file last changed, which
// also tells of one changed and changed back. null: can't tell, so the suite runs and its pass isn't kept.
let root;
let passes;
function look() {
  try {
    [root, passes] = git('rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir').trim().split('\n');
    passes = path.join(passes, 'test-passes');
    const hash = crypto.createHash('sha256');
    const touched = [];
    // Not npm's own variables and the working folder's, which say where the checkout is, nor the job queue's, which say
    // whether this has its turn already.
    const vars = Object.keys(process.env).filter((n) => /^[a-z]\w+$/i.test(n) && !/^(npm_|HEAVY_JOBS|(OLD)?PWD$|INIT_CWD$)/i.test(n));
    const read = new Set(vars.filter((n) => READ_BY_PACKAGES.test(n)));
    const anyVar = new RegExp(`\\b(?:${vars.join('|')})\\b`, 'g');
    for (const f of new Set(names('-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').sort())) {
      const file = path.join(root, f);
      const st = covers(f) && fs.lstatSync(file, { throwIfNoEntry: false });
      if (!st) continue; // not covered, or deleted and not committed yet
      const body = st.isSymbolicLink() ? Buffer.from(fs.readlinkSync(file)) : fs.readFileSync(file);
      hash.update(`${f}\0${st.mode & 0o170100}\0${body.length}\0`).update(body);
      touched.push(st.ctimeMs);
      if (!body.includes(0)) for (const [n] of body.toString('latin1').matchAll(anyVar)) read.add(n);
    }
    // What's installed, which can be behind package-lock.json; in a worktree with no packages of its own, those of the
    // folder it's in.
    const installed = (dir) => {
      const lock = path.join(dir, 'node_modules/.package-lock.json');
      if (fs.existsSync(lock)) return fs.readFileSync(lock, 'utf8');
      return path.dirname(dir) === dir ? null : installed(path.dirname(dir));
    };
    // npm puts each checkout's own node_modules/.bin on the PATH, and Claude Code a folder for each session.
    const value = (n) => (n === 'PATH' ? process.env.PATH.split(path.delimiter).filter((p) => !/node_modules|[/\\]\.claude[/\\]/.test(p)) : process.env[n]);
    hash.update(JSON.stringify([script, path.relative(root, process.cwd()), process.version, process.platform, process.arch, os.release(), installed(root), installed(process.cwd()), [...read].sort().map((n) => [n, value(n)])]));
    return { key: hash.digest('hex'), touched: touched.join() };
  } catch (err) {
    if (root) console.error(`Can't compare the files here with an earlier pass (${err.message}), so the suite runs.`);
    return null;
  }
}

function passed(key) {
  try {
    const at = Number(fs.readFileSync(path.join(passes, key), 'utf8'));
    return Date.now() - at < WEEK && at;
  } catch {
    return false;
  }
}

function keep(key) {
  try {
    fs.mkdirSync(passes, { recursive: true });
    for (const f of fs.readdirSync(passes)) if (Date.now() - fs.statSync(path.join(passes, f)).mtimeMs > WEEK) fs.rmSync(path.join(passes, f), { force: true });
    fs.writeFileSync(path.join(passes, key), String(Date.now()));
  } catch (err) {
    console.error(`Couldn't keep this pass (${err.message}), so the suite runs again next time.`);
  }
}

// → the words before a command that run it where the files a pass doesn't compare aren't there to read: the ones not
// covered, and the ones git ignores (local state, old builds) but for the packages. None on other systems, or inside a
// sandbox.
function sandbox() {
  if (process.platform !== 'darwin' || !root) return [];
  const ignored = names('-C', root, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory').filter((f) => !f.includes('node_modules/'));
  const hide = (files) => files.map((f) => `(deny file-read* file-test-existence (subpath ${JSON.stringify(path.join(root, f))}))`).join('');
  // The last rule that fits decides. ps runs as root, which a sandbox refuses unless told; and there's no sandbox inside
  // a sandbox, which this file's own tests need.
  const rules = `(version 1)(allow default)${hide(notCovered)}(allow file-read* file-test-existence (regex #"/${ALWAYS}"))${hide(ignored)}(allow process-exec (with no-sandbox) (literal "/bin/ps") (literal "/usr/bin/sandbox-exec"))`;
  const words = ['/usr/bin/sandbox-exec', '-p', rules];
  return spawnSync(words[0], [...words.slice(1), '/usr/bin/true']).status === 0 ? words : [];
}

const before = process.env.CI ? null : look();
const at = !all && before && passed(before.key);
if (at) {
  const when = new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const where = path.relative(root, process.cwd());
  console.log(`Skipped: npm run ${script}${where && ` in ${where}/`} passed on this computer on ${when} with exactly these files. To run it anyway: npm test -- --all`);
  process.exit(0);
}
// Through the queue this file starts again from the top, so a pass from while it waited counts too.
await takeTurn('tests');
const box = before ? sandbox() : [];
const [command, ...rest] = [...box, 'npm', 'run', script];
const code = await run(command, rest);
if (code === 0 && before) {
  const after = look();
  if (after?.key === before.key && after.touched === before.touched) keep(before.key);
  else console.log('Passed, but a file these tests cover changed while they ran, so nothing is kept and they run again next time.');
} else if (code && box.length) {
  console.error(`If a test failed with EPERM or "not permitted" on a file of this repo: it reads one that ${listFile} says it doesn't. Take that line out.`);
}
process.exit(code);
