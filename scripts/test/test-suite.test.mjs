// scripts/test-suite.mjs in a small repo of its own, with a suite that counts its runs and does what the file `now` says.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../temp-dir.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const TOOL = path.join(REPO, 'scripts/test-suite.mjs');
const SUITE = `const fs = require('fs'), now = process.env.NOW_FILE;
fs.appendFileSync(now + '.runs', 'x');
if (fs.existsSync(now)) eval(fs.readFileSync(now, 'utf8'));`;

function repo() {
  const home = fs.realpathSync(tempDir('test-suite'));
  const dir = path.join(home, 'repo');
  const now = path.join(home, 'now');
  // A stand-in for npm, whose start would take most of these tests' time.
  fs.mkdirSync(path.join(home, 'bin'));
  fs.writeFileSync(path.join(home, 'bin/npm'), `#!/bin/sh\n[ "$*" = "run suite" ] && exec "${process.execPath}" suite.cjs\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${home}/bin:${process.env.PATH}`, HOME: home, NOW_FILE: now, HEAVY_JOBS_HELD: '', CI: '', npm_config_all: '' };
  const write = (f, text) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), text));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8' });
  const commit = () => (git('add', '.'), git('commit', '-qm', 'x'));
  const tool = (args, extra, cwd = dir) => spawnSync(process.execPath, [TOOL, ...args], { cwd, env: { ...env, PWD: cwd, INIT_CWD: cwd, ...extra }, encoding: 'utf8' });
  const runs = () => (fs.existsSync(`${now}.runs`) ? fs.statSync(`${now}.runs`).size : 0);
  // As npm would start it there. → [did the suite run, exit code]
  const go = (extra, args = [], cwd) => {
    const had = runs();
    const r = tool(['suite', 'not-covered.txt', ...args], extra, cwd);
    if (runs() === had) assert.match(r.stdout, /^Skipped: npm run suite passed on this computer on \d+ \w+.* npm test -- --all\n$/);
    return [runs() > had, r.status];
  };
  write('package.json', '{}');
  write('suite.cjs', SUITE);
  write('not-covered.txt', '# words\ndocs/   # never read\nREADME.md\n');
  write('.gitignore', 'local/\n');
  write('src/a.js', '1');
  write('src/where.js', 'process.env.PWD || process.env.INIT_CWD');
  write('docs/a.md', '1');
  git('init', '-q');
  commit();
  return { home, dir, now, env, write, git, commit, tool, go };
}
const RAN = [true, 0];
const SKIPPED = [false, 0];

test('a passed suite is skipped until a file it covers changes, committed or not', () => {
  const { dir, write, commit, go, home, git } = repo();
  assert.deepEqual(go(), RAN);
  assert.deepEqual(go(), SKIPPED);
  for (const [f, text] of [['docs/a.md', '2'], ['docs/new.md', '2'], ['README.md', '2'], ['local/state', '2']]) write(f, text);
  assert.deepEqual(go(), SKIPPED, 'files it doesn\'t cover');
  commit();
  assert.deepEqual(go(), SKIPPED, 'a commit changes no file');
  for (const [f, text] of [['src/a.js', '2'], ['a new folder/x', ''], ['docs/package.json', '{}'], ['README.md.js', '']]) {
    write(f, text);
    assert.deepEqual(go(), RAN, f);
  }
  write('src/a.js', '1');
  for (const f of ['a new folder', 'docs/package.json', 'README.md.js']) fs.rmSync(path.join(dir, f), { recursive: true });
  assert.deepEqual(go(), SKIPPED, 'back to what passed');
  git('worktree', 'add', '-q', path.join(home, 'other'));
  assert.deepEqual(go({}, [], path.join(home, 'other')), SKIPPED, 'the same files in another worktree');
  fs.rmSync(path.join(dir, 'src/a.js'));
  assert.deepEqual(go(), RAN, 'a deleted file');
});

test('other variables, packages, an old pass, --all, CI and no git run it', () => {
  const { dir, write, go } = repo();
  assert.deepEqual(go(), RAN);
  assert.deepEqual(go({ GLITCHLESS_X: '1' }), RAN);
  assert.deepEqual(go({ SOMETHING_ELSE: '1' }), SKIPPED);
  write('src/env.js', 'process.env.SOMETHING_ELSE');
  assert.deepEqual([go(), go({ SOMETHING_ELSE: '1' })], [RAN, RAN], 'a variable the code names');
  assert.deepEqual([go({}, ['--all']), go({ npm_config_all: 'true' }), go({ CI: 'true' }), go()], [RAN, RAN, RAN, SKIPPED]);
  write('node_modules/.package-lock.json', '{}');
  write('.gitignore', 'local/\nnode_modules/\n');
  assert.deepEqual(go(), RAN);
  write('node_modules/.package-lock.json', '{ }');
  assert.deepEqual([go(), go()], [RAN, SKIPPED]);
  const passes = path.join(dir, '.git/test-passes');
  for (const f of fs.readdirSync(passes)) fs.writeFileSync(path.join(passes, f), String(Date.now() - 8 * 86_400_000));
  assert.deepEqual(go(), RAN);
  fs.rmSync(path.join(dir, '.git'), { recursive: true });
  assert.deepEqual([go(), go()], [RAN, RAN]);
});

test('a failure, a stopped run, one with no turn and one whose files changed meanwhile are not kept', { skip: process.platform === 'win32' }, async () => {
  const { home, now, dir, env, tool, go } = repo();
  fs.writeFileSync(now, 'process.exit(3)');
  assert.deepEqual(go(), [true, 3]);
  // Changed, and changed back.
  fs.writeFileSync(now, "fs.writeFileSync('src/a.js', '2'); fs.writeFileSync('src/a.js', '1');");
  assert.deepEqual(go(), RAN);
  // Nothing kept so far. Stopped while the suite, which passes even so, is running.
  fs.writeFileSync(now, "process.on('SIGTERM', () => process.exit(0)); process.kill(+fs.readFileSync(now + '.pid', 'utf8'), 'SIGTERM'); setInterval(() => {}, 1000);");
  const child = spawn(process.execPath, [TOOL, 'suite', 'not-covered.txt'], { cwd: dir, env, stdio: 'ignore' });
  fs.writeFileSync(`${now}.pid`, String(child.pid));
  assert.equal(await new Promise((resolve) => child.on('exit', resolve)), 143);
  fs.rmSync(now);
  const queue = path.join(home, '.local/bin/heavy-jobs');
  fs.mkdirSync(path.dirname(queue), { recursive: true });
  fs.writeFileSync(queue, '#!/bin/sh\nexit 75\n', { mode: 0o755 });
  assert.equal(tool(['suite', 'not-covered.txt']).status, 75);
  fs.writeFileSync(queue, `#!/bin/sh\necho "$1" >> ${home}/turns; shift; HEAVY_JOBS_HELD=1 exec "$@"\n`);
  assert.deepEqual([go(), go()], [RAN, SKIPPED]);
  assert.equal(fs.readFileSync(path.join(home, 'turns'), 'utf8'), 'tests\n', 'a skipped suite takes no turn');
});

test('on a Mac a suite can read neither what its list leaves out nor what git ignores', { skip: process.platform !== 'darwin' }, (t) => {
  if (spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0) return t.skip('inside another sandbox');
  const { now, write, go } = repo();
  write('local/state', '1');
  write('docs/package.json', '{}');
  for (const f of ['docs/a.md', 'local/state']) {
    fs.writeFileSync(now, `fs.readFileSync(${JSON.stringify(f)})`);
    assert.deepEqual(go(), [true, 1], f);
  }
  fs.writeFileSync(now, "if (fs.existsSync('docs/a.md') || fs.existsSync('local/state')) process.exit(1); for (const f of ['src/a.js', 'docs/package.json']) fs.readFileSync(f); require('child_process').execFileSync('/bin/ps')");
  assert.deepEqual(go(), RAN);
});

test('a pull request runs a suite only when it changes a file the suite covers', () => {
  const { home, dir, write, git, commit, tool } = repo();
  const merged = (files) => {
    git('checkout', '-qB', 'change', 'base');
    for (const [f, text] of Object.entries(files)) text === null ? fs.rmSync(path.join(dir, f)) : write(f, text);
    commit();
    git('checkout', '-q', '--detach', 'base');
    git('merge', '-q', '--no-ff', 'change');
    const out = tool(['--changed', 'not-covered.txt']);
    assert.equal(out.status, 0, out.stderr);
    return out.stdout;
  };
  git('branch', 'base');
  assert.equal(merged({ 'docs/a.md': '2', 'README.md': '2' }), 'run=false\n');
  // The checkout CI makes: the merge and its parents, no more.
  git('branch', 'pull');
  git('clone', '-q', '--depth', '2', '--branch', 'pull', `file://${dir}`, path.join(home, 'ci'));
  assert.equal(tool(['--changed', 'not-covered.txt'], {}, path.join(home, 'ci')).stdout, 'run=false\n');
  assert.equal(merged({ 'docs/a.md': '3', 'src/a.js': '2' }), 'run=true\n');
  assert.equal(merged({ 'src/a.js': null }), 'run=true\n');
  for (const f of ['not-covered.txt', '.github/workflows/test.yml', 'docs/package.json', 'docs/package-lock.json']) assert.equal(merged({ [f]: 'docs/\n' }), 'run=true\n', f);
  git('checkout', '-q', 'base');
  assert.equal(tool(['--changed', 'not-covered.txt']).stdout, 'run=true\n', 'not a merge');
});

// npm publish runs a package's own npm test (prepublishOnly), and a release never goes out on a skipped one.
test('only the whole suites can be skipped, never a package\'s own tests', () => {
  for (const f of execFileSync('git', ['ls-files', '*package.json'], { cwd: REPO, encoding: 'utf8' }).trim().split('\n')) {
    const { scripts = {}, workspaces } = JSON.parse(fs.readFileSync(path.join(REPO, f), 'utf8'));
    const skips = Object.keys(scripts).filter((s) => /test-suite/.test(scripts[s]));
    if (!workspaces && scripts.prepublishOnly) assert.deepEqual(skips, [], f);
    assert.ok(skips.every((s) => s === 'test'), f);
  }
});
