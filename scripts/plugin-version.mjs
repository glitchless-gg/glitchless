// Gives the Claude Code plugin (plugin/glitchless) a new version when a file it ships has changed. Claude Code keeps
// an installed plugin's copy until the version in its manifest changes, so a fix pushed under the old version reaches
// no one who has it (https://code.claude.com/docs/en/plugins/loading.md, "Versions and updates").
//   node scripts/plugin-version.mjs    raise the version if a shipped file changed, and record it
// scripts/check-repo.mjs (npm test) fails until that's done. What the version stands for is recorded in
// scripts/plugin-version.json as a hash of the files, not read from git's history, which a shallow clone doesn't have.
// The record stays outside the plugin and its manifest: some Claude Code versions refuse a manifest with keys they
// don't know. For more than a patch, set the manifest's version by hand first, then run this.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN = 'plugin/glitchless';
const MANIFEST = `${PLUGIN}/.claude-plugin/plugin.json`;
const RECORD = 'scripts/plugin-version.json';

// Files git tracks or would (a new skill counts before it's added; .DS_Store never does), by path and content.
function shippedHash(root) {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', PLUGIN], { cwd: root, encoding: 'utf8' });
  const files = [...new Set(listed.split('\0'))].filter((f) => f && fs.existsSync(path.join(root, f))).sort();
  const hash = createHash('sha256');
  for (const f of files) {
    const body = fs.readFileSync(path.join(root, f));
    hash.update(`${f}\0${body.length}\0`).update(body);
  }
  return hash.digest('hex');
}

const manifestVersion = (root) => JSON.parse(fs.readFileSync(path.join(root, MANIFEST), 'utf8')).version;

// null when it's missing or a merge left conflict markers in it: two branches that raised the version to the same
// number conflict here and nowhere else, and what they merged into needs a number of its own.
function recorded(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, RECORD), 'utf8'));
  } catch {
    return null;
  }
}

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] > y[i];
};

// What's wrong, or null when the files are the ones the manifest's version was given to.
export function versionProblem(root) {
  const version = manifestVersion(root);
  const record = recorded(root);
  if (!record) return `${RECORD} can't be read, so nothing says which files ${PLUGIN} ${version} stands for`;
  if (record.sha256 === shippedHash(root)) return null;
  return version === record.version
    ? `files in ${PLUGIN} changed and its manifest still says ${version}, so Claude Code offers no one who has the plugin an update`
    : `${MANIFEST} says ${version} and ${RECORD} ${record.version}`;
}

// → the version the manifest has now
export function raiseVersion(root) {
  const version = manifestVersion(root);
  if (!versionProblem(root)) return version;
  const last = recorded(root)?.version ?? version;
  let next = version;
  if (!newer(version, last)) {
    const [major, minor, patch] = last.split('.').map(Number);
    next = `${major}.${minor}.${patch + 1}`;
    const file = path.join(root, MANIFEST);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(`"version": "${version}"`, `"version": "${next}"`));
  }
  fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify({ version: next, sha256: shippedHash(root) }, null, 2)}\n`);
  return next;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const was = manifestVersion(root);
  const now = raiseVersion(root);
  console.log(`The Claude Code plugin is at ${now}${now === was ? '' : `, from ${was}`}. Commit ${MANIFEST} and ${RECORD} if they changed.`);
}
