// scripts/plugin-version.mjs: a change to a file the Claude Code plugin ships needs a new version, and one command
// gives it one. Each case is a small repo of its own with no commits, so nothing here can lean on git's history (a
// shallow clone and the public export have none to read).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { raiseVersion, versionProblem } from '../plugin-version.mjs';
import { tempDir } from '../temp-dir.mjs';

const SKILL = 'plugin/glitchless/skills/triage/SKILL.md';
const MANIFEST = 'plugin/glitchless/.claude-plugin/plugin.json';
const RECORD = 'scripts/plugin-version.json';

function repo() {
  const root = tempDir('plugin');
  execFileSync('git', ['init', '-q', root]);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const version = () => JSON.parse(fs.readFileSync(path.join(root, MANIFEST), 'utf8')).version;
  write('.gitignore', '.DS_Store\n');
  write(MANIFEST, '{\n  "name": "glitchless",\n  "version": "0.2.0",\n  "author": { "name": "Glitchless" }\n}\n');
  write(SKILL, 'Find what players hit.\n');
  write(RECORD, '');
  raiseVersion(root);
  return { root, write, version };
}

test('a changed, added or removed file needs a new version, and raising it settles the check', () => {
  const { root, write, version } = repo();
  assert.equal(versionProblem(root), null);
  let last = version();
  const changes = {
    changed: () => write(SKILL, 'Find what most players hit.\n'),
    added: () => write('plugin/glitchless/skills/deck/SKILL.md', 'Send it to the Deck.\n'),
    renamed: () => fs.renameSync(path.join(root, 'plugin/glitchless/skills/deck'), path.join(root, 'plugin/glitchless/skills/steam-deck')),
    removed: () => fs.rmSync(path.join(root, 'plugin/glitchless/skills/steam-deck'), { recursive: true }),
  };
  for (const [what, change] of Object.entries(changes)) {
    change();
    assert.match(versionProblem(root) ?? '', new RegExp(`still says ${last.replaceAll('.', '\\.')}`), what);
    raiseVersion(root);
    const [was, now] = [last, version()].map((v) => Number(v.split('.')[2]));
    assert.equal(now, was + 1, what);
    assert.equal(versionProblem(root), null, what);
    last = version();
  }
});

test('with nothing changed the version stays, and files git ignores count for nothing', () => {
  const { root, write, version } = repo();
  const before = version();
  write('plugin/glitchless/skills/.DS_Store', 'Finder');
  assert.equal(versionProblem(root), null);
  raiseVersion(root);
  assert.equal(version(), before);
});

test('a version raised by hand is kept, and one put back is not', () => {
  const { root, write, version } = repo();
  const manifest = fs.readFileSync(path.join(root, MANIFEST), 'utf8');
  const at = version();
  write(MANIFEST, manifest.replace(at, '0.10.0'));
  assert.ok(versionProblem(root));
  raiseVersion(root);
  assert.equal(version(), '0.10.0');
  assert.equal(versionProblem(root), null);

  write(MANIFEST, manifest.replace(at, '0.9.0'));
  assert.ok(versionProblem(root));
  raiseVersion(root);
  assert.equal(version(), '0.10.1');
});

// Two branches that each raise 0.2.0 to 0.2.1 merge the manifest without a conflict; only the record conflicts.
test('a record left with merge conflict markers gets a version of its own', () => {
  const { root, write, version } = repo();
  const patch = Number(version().split('.')[2]);
  write(RECORD, '<<<<<<< HEAD\n{ "version": "0.2.1" }\n=======\n{ "version": "0.2.1" }\n>>>>>>> branch\n');
  assert.ok(versionProblem(root));
  raiseVersion(root);
  assert.equal(version(), `0.2.${patch + 1}`);
  assert.equal(versionProblem(root), null);
});
