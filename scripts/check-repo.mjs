// Checks npm test runs on the whole repo, for rules that used to live only as prose for agents working here:
//   bundle      the Claude Code plugin's MCP server (plugin/glitchless/mcp/glitchless-mcp.mjs) is built from
//               packages/mcp/src and the packages it bundles (glitchless-playtest, glitchless-deck) as they are now,
//               and it starts and lists its tools
//   version     the Claude Code plugin has a new version whenever a file it ships changed (scripts/plugin-version.mjs)
//   boundaries  the open-source parts (everything the public export takes) name no path into the private hosted
//               service's folder, import no AWS SDK or DuckDB, and name no one's home folder; server/ and the browser
//               SDK have no runtime dependencies
//   image       the Dockerfile's last stage copies every file the server imports, so the image can start
//   temp        tests ask scripts/temp-dir.mjs for their temp folders, so none is left behind
//   marks       Roblox's logo isn't used: its app terms want written permission for it
//   words       nothing says Glitchless sees or keeps an eye on players: it lets an agent understand them
//   engines     a list that names Unity, Godot, Unreal and Three.js names Roblox too
// Each failure says what to change, and starts with ✖ and says "failed" as the test runner's lines do, so a filtered
// look at npm test's output (agents often grep for ✖ or "fail") still shows it.
//   node scripts/check-repo.mjs
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { versionProblem } from './plugin-version.mjs';
import { tempDir } from './temp-dir.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const fail = (rule, what, fix) => failures.push(`${rule}: ${what}\n  ${fix}`);

// Tracked text files, as paths relative to the repo.
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 })
  .split('\0')
  .filter((f) => f && fs.existsSync(path.join(ROOT, f)));
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|mp3|mp4|ogg|wav|webm|glb|gltf|bin|fbx|zip|woff2?|ttf|otf|uasset|umap|dll|so|dylib|exe|pdf|psd|blend|rbxm|rbxmx|yyp|import|res|tres|scn)$/i;
const text = (f) => {
  if (BINARY.test(f)) return null;
  const buf = fs.readFileSync(path.join(ROOT, f));
  return buf.includes(0) ? null : buf.toString('utf8');
};

// bundle: rebuild to a scratch file with the package's own command and compare.
{
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages/mcp/package.json'), 'utf8'));
  const out = path.join(tempDir('bundle'), 'glitchless-mcp.mjs');
  const cmd = pkg.scripts.bundle.replace(/--outfile=\S+/, `--outfile=${out}`);
  execFileSync('sh', ['-c', `${cmd} --log-level=error`], { cwd: path.join(ROOT, 'packages/mcp'), env: { ...process.env, PATH: `${path.join(ROOT, 'node_modules/.bin')}:${process.env.PATH}` } });
  const committed = fs.readFileSync(path.join(ROOT, 'plugin/glitchless/mcp/glitchless-mcp.mjs'));
  if (!committed.equals(fs.readFileSync(out))) fail('bundle', 'plugin/glitchless/mcp/glitchless-mcp.mjs differs from a fresh build of packages/mcp and what it bundles (glitchless-playtest, glitchless-deck)', 'Run: npm run bundle -w glitchless-mcp && node scripts/plugin-version.mjs');
  // The bundle can fail where the source it's built from doesn't: a loop of imports round a top-level await never ends
  // in esbuild's output, and the server quits as it starts.
  const said = await new Promise((resolve) => {
    const child = spawn(process.execPath, [out, '--no-skills'], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: path.dirname(out), XDG_CONFIG_HOME: path.dirname(out) } });
    let answers = '';
    let errors = '';
    const done = (why) => (clearTimeout(timer), child.kill(), resolve(why));
    const timer = setTimeout(() => done('gave no tool list in 20 s'), 20_000);
    child.stdin.on('error', () => {});
    child.on('error', (err) => done(err.message));
    child.on('exit', (code) => done(`quit as it started (exit ${code}): ${errors.trim().split('\n')[0]}`));
    child.stderr.on('data', (d) => (errors += d));
    child.stdout.on('data', (d) => {
      answers += d;
      if (answers.includes('"name":"glitchless_triage"')) done(null);
    });
    const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check-repo', version: '0' } } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list', params: {} });
  });
  if (said) fail('bundle', `a fresh build of plugin/glitchless/mcp/glitchless-mcp.mjs ${said}`, 'Look for modules in packages/mcp/src that import each other (served-skills.js has a top-level await), and break the loop');
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
}

// version: the fix is the whole chain, since a changed skill is also in the bundle, and that changes the hash again.
{
  const problem = versionProblem(ROOT);
  if (problem) fail('version', problem, 'Run: node scripts/sync-agent-plugin.mjs && npm run bundle -w glitchless-mcp && node scripts/plugin-version.mjs');
}

// boundaries: what the public export leaves out (its EXCLUDE list) isn't scanned.
{
  const PRIVATE = ['cloud/', '.claude/', 'AGENTS.md', 'assets/brand/glitchless/_staging/'];
  const home = os.userInfo().username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const RULES = [
    [/(^|[^\w-])cloud\/(src|dashboard|infra|lake|scripts|test|SETUP)/, 'names a path into the private hosted service', 'Say what it is in words instead; the public export refuses the file'],
    [/['"]@aws-sdk\//, 'imports the AWS SDK', 'AWS code lives in the hosted service; the open-source server stays plain Node with a file store'],
    [/['"]@duckdb\//, 'imports DuckDB', 'DuckDB lives in the hosted service'],
    [new RegExp(`[/\\\\]Users[/\\\\]${home}\\b`, 'i'), "names this machine's home folder", 'Use a path relative to the repo, or an example such as /Users/me'],
  ];
  for (const f of tracked) {
    if (PRIVATE.some((p) => f === p || f.startsWith(p))) continue;
    const t = text(f);
    if (t == null) continue;
    for (const [re, what, fix] of RULES) {
      const m = t.match(re);
      if (m) fail('boundaries', `${f}:${t.slice(0, m.index).split('\n').length} ${what}`, fix);
    }
  }
  for (const p of ['server', 'packages/sdk']) {
    const deps = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, p, 'package.json'), 'utf8')).dependencies ?? {});
    if (deps.length) fail('boundaries', `${p}/package.json has runtime dependencies (${deps.join(', ')})`, `${p} ships with none: write it with Node's or the browser's own APIs, or keep it a devDependency`);
  }
}

// image: lay out what the Dockerfile's last stage copies, and follow the server's imports there from the file CMD
// starts. It's a folder of its own, not a list compared with the repo, so a package that only this repo's node_modules
// has fails too. dist/ is built inside the image and only served, so it's left out.
{
  const stage = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8').replace(/\\\n/g, ' ').split(/^FROM .*$/m).at(-1);
  const app = tempDir('image');
  for (const [, args] of stage.matchAll(/^COPY (.+)$/gm)) {
    const paths = args.split(/\s+/).filter((a) => a && !a.startsWith('--'));
    const to = paths.pop();
    for (const from of paths.map((p) => path.join(ROOT, p.replace(/^\/src\//, '')))) {
      if (!fs.existsSync(from)) continue;
      const dest = to.endsWith('/') && fs.statSync(from).isFile() ? path.join(to, path.basename(from)) : to;
      fs.cpSync(from, path.join(app, dest), { recursive: true, filter: (f) => !['dist', 'node_modules'].includes(path.basename(f)) });
    }
  }
  const entry = JSON.parse(stage.match(/^CMD (\[.+\])$/m)[1]).at(-1);
  const { errors } = await build({ absWorkingDir: app, entryPoints: [`./${entry}`], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' }).catch((err) => err);
  for (const e of errors) fail('image', `the Docker image can't start: ${e.location ? `${e.location.file}:${e.location.line} ` : ''}${e.text}`, "Copy the file in the Dockerfile's last stage; a package can't be used there, as the image installs none");
  fs.rmSync(app, { recursive: true, force: true });
}

// temp: a test that makes its own temp folder leaves it behind when it fails, or always. The runs on a real engine are
// left out: they're started by hand, and keep their folder to say where the logs are.
{
  const ENGINE_RUNS = /^(godot|unity|unreal)\/test\/|^gamemaker\/test\/e2e\.mjs$|^roblox\/test\/studio\.mjs$/;
  const OWN = /mkdtemp|join\((os\.)?tmpdir\(\)|env\.TMPDIR|['"`]\/tmp\/\S*\$\{/;
  for (const f of tracked) {
    if (!/\/test\/.*\.[cm]?js$/.test(f) || f.startsWith('.claude/') || f.startsWith('scripts/test/temp-dir') || ENGINE_RUNS.test(f)) continue;
    const t = text(f);
    const m = t && t.match(OWN);
    if (m) fail('temp', `${f}:${t.slice(0, m.index).split('\n').length} makes its own temp folder (${m[0]})`, "Use tempDir('name') from scripts/temp-dir.mjs: it's removed when the process ends, passed or failed");
  }
}

// marks: Roblox's Creator Third Party App Terms let an app that signs in with Roblox show its logo only with its written
// permission, and its name and logo guidelines give none. Its path in Simple Icons, which logos here come from. (The
// architecture diagram is the team's own, and shown to nobody else.)
{
  for (const f of tracked) {
    if (f.includes('docs/architecture/')) continue;
    const t = text(f);
    const i = t ? t.search(/M18\.926 23\.998/) : -1;
    if (i >= 0) fail('marks', `${f}:${t.slice(0, i).split('\n').length} has Roblox's logo`, 'Name Roblox in words, with a plain icon');
  }
}

// words: "see your players", "watching players" and the like read as spyware. Glitchless lets an agent understand
// players; it measures and records their play.
{
  const SPY = /\b(see|sees|seeing|saw|watch|watches|watching)\s+(your\s+|the\s+|every\s+|each\s+|real\s+|how\s+)?players?\b/i;
  for (const f of tracked) {
    if (f.startsWith('.claude/') || f.endsWith('check-repo.mjs')) continue;
    const t = text(f);
    const m = t && t.match(SPY);
    if (m) fail('words', `${f}:${t.slice(0, m.index).split('\n').length} says "${m[0]}"`, 'Say Glitchless lets an agent understand players, or that it measures or records their play');
  }
}

// engines: most developers who sign up build on Roblox, so a list of the main engines never stops at the first four.
// Left out: the text already sent to directories and stores (kept as it was sent), and a saved copy of the site.
{
  const FOUR = /\bUnity,\s+Godot,\s+Unreal(?: Engine)?(?:,|,?\s+and)\s+Three\.js\b/g;
  const SENT = /^docs\/directory-submissions\.md$|^docs\/release\/|\/fixtures\/|^\.claude\/text-eval\//;
  for (const f of tracked) {
    if (SENT.test(f) || f.endsWith('check-repo.mjs')) continue;
    const t = text(f);
    for (const m of t ? t.matchAll(FOUR) : []) {
      const end = m.index + m[0].length;
      if (!/\bRoblox\b/.test(t.slice(end, end + 120))) fail('engines', `${f}:${t.slice(0, m.index).split('\n').length} lists the main engines without Roblox`, 'Name it after Three.js: Unity, Godot, Unreal, Three.js and Roblox, then the rest');
    }
  }
}

if (failures.length) {
  console.error(failures.map((f) => `✖ ${f}`).join('\n'));
  console.error(`✖ ${failures.length} repo check(s) failed, so npm test stops here`);
  process.exit(1);
}
console.log('Repo checks pass: the MCP bundle is current, the version of the Claude Code plugin stands for the files it ships, the open-source parts keep to themselves, the Docker image has every file the server imports, tests clean up their temp folders, no Roblox logo is used, no text says Glitchless sees players, and lists of the main engines name Roblox.');
