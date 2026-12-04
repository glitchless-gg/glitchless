// Copies the Claude Code plugin's skills into plugins/glitchless, the Agent Plugins package that Codex and ChatGPT,
// Cursor, Antigravity and Grok Build install (its manifests point them at the hosted MCP server; the Claude Code plugin in
// plugin/glitchless keeps its own local server), and into plugins/dsh, the DeepSeek Harness plugin.
// plugin/glitchless/skills is the source; the copies are committed because those tools install straight from this
// repo (and plugins/dsh from its own repo, scripts/export-dsh-plugin.mjs). It also writes the MCP server's copy of the
// skills (packages/mcp/src/skills.js): glitchless_create_game's engine and glitchless_dashboard's guide hand the
// instrument and dashboard skills to an agent that has the MCP server and no skills, and the server serves the skills
// over MCP's Skills extension (served-skills.js) to the connections that have their tools (SKILLS, below).
//   node scripts/sync-agent-plugin.mjs           write the copies
//   node scripts/sync-agent-plugin.mjs --check   fail if they differ from the source (npm test runs this)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SkillsExtension, memorySkillFiles } from '@modelcontextprotocol/server/ext/skills';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FROM = path.join(ROOT, 'plugin', 'glitchless', 'skills');
const TARGETS = ['plugins/glitchless/skills', 'plugins/dsh/skills'];
// Every skill in plugin/glitchless/skills, and where it goes: the one list, which skills.js carries to the MCP server.
//   plugins  copied into plugins/glitchless and plugins/dsh. The deck skill drives a Steam Deck on the local network,
//            so it stays in the Claude Code plugin and the skills repo.
//   scope    the MCP connections that serve it (served-skills.js), by the scope of the tools it relies on: instrument
//            starts with glitchless_create_game (manage), dashboard ends with glitchless_set_dashboard (dashboard),
//            triage and deck read; null serves it nowhere.
//   local    served only by glitchless-mcp on this computer, as deck is, next to its glitchless_deck tool.
// A folder that isn't listed fails the sync, so a new skill is never left out without a word.
const SKILLS = {
  instrument: { plugins: true, scope: 'manage' },
  dashboard: { plugins: true, scope: 'dashboard' },
  triage: { plugins: true, scope: 'read' },
  deck: { plugins: false, scope: 'read', local: true },
};
const PLUGIN_SKILLS = Object.keys(SKILLS).filter((s) => SKILLS[s].plugins);
const check = process.argv.includes('--check');

// Every file under a folder, as paths relative to it.
function files(dir, rel = '') {
  if (!fs.existsSync(path.join(dir, rel))) return [];
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) =>
    e.name === '.DS_Store' ? [] : e.isDirectory() ? files(dir, path.join(rel, e.name)) : [path.join(rel, e.name)],
  );
}

// Skill loaders read frontmatter as strict YAML: an unquoted value with ": " or " #" in it breaks it.
function checkFrontmatter(file, text) {
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  if (!fm) throw new Error(`${file}: no frontmatter`);
  for (const line of fm.split('\n')) {
    const value = line.match(/^[\w-]+: (.*)$/)?.[1];
    if (value && !/^["'|>]/.test(value) && /: | #/.test(value)) throw new Error(`${file}: "${line.slice(0, 60)}…" has ": " or " #" in an unquoted value`);
  }
}

const folders = fs.readdirSync(FROM, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
for (const f of folders) if (!SKILLS[f]) throw new Error(`plugin/glitchless/skills/${f} isn't in SKILLS (scripts/sync-agent-plugin.mjs): say where it goes`);
for (const s of Object.keys(SKILLS)) if (!folders.includes(s)) throw new Error(`SKILLS lists ${s}, which plugin/glitchless/skills doesn't have`);

// Every skill as the MCP SDK reads it (served-skills.js loads them the same way): strict, so a name that isn't its
// folder's, a description over 1,024 characters or frontmatter outside the YAML it reads fails here, not in a server.
for (const skill of Object.keys(SKILLS)) {
  const dir = path.join(FROM, skill);
  checkFrontmatter(`plugin/glitchless/skills/${skill}/SKILL.md`, fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'));
  const own = Object.fromEntries(files(dir).map((f) => [[skill, ...f.split(path.sep)].join('/'), fs.readFileSync(path.join(dir, f))]));
  await SkillsExtension.load(memorySkillFiles(own), { strict: true }).catch((err) => {
    throw new Error(`plugin/glitchless/skills/${skill}: the MCP SDK refuses it: ${err.problems?.map((p) => `${p.path}: ${p.message}`).join('; ') ?? err.message}`);
  });
}

const stale = [];
for (const target of TARGETS) {
  const TO = path.join(ROOT, target);
  for (const skill of PLUGIN_SKILLS) {
    const src = path.join(FROM, skill);
    const dst = path.join(TO, skill);
    const want = files(src);
    const have = files(dst);
    for (const f of new Set([...want, ...have])) {
      const a = want.includes(f) ? fs.readFileSync(path.join(src, f)) : null;
      const b = have.includes(f) ? fs.readFileSync(path.join(dst, f)) : null;
      if (a && b && a.equals(b)) continue;
      stale.push(path.join(target, skill, f));
      if (check) continue;
      if (a) {
        fs.mkdirSync(path.dirname(path.join(dst, f)), { recursive: true });
        fs.writeFileSync(path.join(dst, f), a);
      } else fs.rmSync(path.join(dst, f));
    }
  }
  for (const extra of files(TO).filter((f) => !PLUGIN_SKILLS.includes(f.split(path.sep)[0]))) {
    stale.push(path.join(target, extra));
    if (!check) fs.rmSync(path.join(TO, extra));
  }
}

// The MCP server's copy, as one module in the package's src/, so the npm package, the Claude Code plugin's bundle and
// the hosted server all carry it and nothing is fetched: every skill's Markdown, and the Godot addon's README, which
// the instrument skill sends Godot games to. Keyed by path in this repo, which is how setup-guide.js follows a link
// from one file to another.
const MCP_COPY = 'packages/mcp/src/skills.js';
const texts = [
  ...Object.keys(SKILLS).flatMap((skill) => files(path.join(FROM, skill)).filter((f) => f.endsWith('.md')).sort().map((f) => ['plugin/glitchless/skills', skill, ...f.split(path.sep)].join('/'))),
  'godot/addons/glitchless/README.md',
];
const copy = [
  "// The skills (plugin/glitchless/skills), where each is served, and the Godot addon's README, as text, for",
  '// setup-guide.js and served-skills.js. Written by scripts/sync-agent-plugin.mjs: edit the skills, the README or its',
  '// SKILLS, then run it.',
  `export const SKILLS = ${JSON.stringify(Object.fromEntries(Object.entries(SKILLS).map(([k, { scope, local = false }]) => [k, { scope, local }])))};`,
  'export const TEXTS = {',
  ...texts.map((p) => `  ${JSON.stringify(p)}: ${JSON.stringify(fs.readFileSync(path.join(ROOT, p), 'utf8'))},`),
  '};',
  '',
].join('\n');
if (!fs.existsSync(path.join(ROOT, MCP_COPY)) || fs.readFileSync(path.join(ROOT, MCP_COPY), 'utf8') !== copy) {
  stale.push(MCP_COPY);
  if (!check) fs.writeFileSync(path.join(ROOT, MCP_COPY), copy);
}

if (check && stale.length) {
  console.error(`✖ Sync check failed: the copies of plugin/glitchless/skills are behind it (${stale.slice(0, 5).join(', ')}${stale.length > 5 ? ', …' : ''}).\nRun: node scripts/sync-agent-plugin.mjs`);
  process.exit(1);
}
console.log(check ? `${TARGETS.join(', ')} and the MCP server's copy match the Claude Code plugin.` : `${TARGETS.join(', ')} and the MCP server's copy: ${stale.length} file(s) written or removed.`);
