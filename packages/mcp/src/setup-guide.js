// How to add Glitchless to a game, for an agent that has this MCP server (the hosted one at api.glitchless.gg/mcp, or
// glitchless-mcp) and no Glitchless skill: someone who connected Glitchless in claude.ai or ChatGPT, opened a coding
// agent in their game's folder and said "Set up Glitchless for my game in this folder". glitchless_create_game's
// engine and files (tools/workspace.js) answer with the instrument skill cut to the game's engine: where the game
// sends, the skill's settings, that engine's reference with the sections of other references it points to, and the
// game's own metrics. An agent that can't carry them out (still in that chat, with no shell or way into the game) is
// told to give the person one sentence for a coding agent instead (handOff). glitchless_dashboard's guide
// (tools/dashboard.js) answers with the dashboard skill. The text is
// skills.js, the copy scripts/sync-agent-plugin.mjs writes from plugin/glitchless/skills, so every server carries it
// and nothing is fetched. This file only shapes text: the tools look up the game and the connection.
import path from 'node:path';
import { setupSentence } from './next-steps.js';
import { TEXTS } from './skills.js';

const INSTRUMENT = 'plugin/glitchless/skills/instrument/SKILL.md';
const REFS = 'plugin/glitchless/skills/instrument/references/';
const DASHBOARD = 'plugin/glitchless/skills/dashboard/SKILL.md';
const REPO = 'https://github.com/glitchless-gg/glitchless';
const KIT = 'git clone --depth 1 https://github.com/glitchless-gg/glitchless ~/.glitchless';

// The engines, one per reference, in the order of the skill's own table: { id: 'godot', name: 'Godot', ref }. The name
// is the reference's title, except where that isn't a proper noun and reads lower-case mid-sentence ("Add Glitchless to
// this plain HTML and JavaScript game"): a game with no engine.
const NAMES = { html: 'plain HTML and JavaScript' };
export const ENGINES = [...new Set([...TEXTS[INSTRUMENT].matchAll(/\]\(references\/(\w+)\.md\)/g)].map((m) => m[1]))]
  .filter((id) => TEXTS[`${REFS}${id}.md`])
  .map((id) => ({ id, name: NAMES[id] ?? TEXTS[`${REFS}${id}.md`].match(/^# (.+)$/m)[1], ref: `${REFS}${id}.md` }));

// What an engine's steps need beyond its reference: where its SDK is in the agent kit (a clone of the Glitchless repo
// the references copy from), and for Godot the parts of the addon's README its reference sends the agent to (not
// "Web exports": the reference has what differs there, and the kit has the whole README). Each part comes up to its
// first sub-heading: what sets the game up sits above it, and what an agent looks up when it needs it (every init
// option, what the measure prints, what the off switch does in each case) sits under one, so it stays in the file,
// which the steps point to by its headings, and the answer stays under the tool's cap as the README grows.
const EXTRAS = {
  godot: { kit: 'godot/addons/glitchless', readme: { path: 'godot/addons/glitchless/README.md', parts: ['Install', 'Use', 'Off in debug builds', "The player's off switch", 'For agents: `--glitchless-measure`'] } },
  unreal: { kit: 'unreal/Plugins/Glitchless' },
  roblox: { kit: 'roblox' },
  clay: { kit: 'clay' },
  gamemaker: { kit: 'gamemaker' },
};

// The signs of each engine in a project's files and package.json dependencies, a native engine's first: its project
// file wins over a package.json kept for tooling. A Reddit app (Devvit Web) comes before them all: its steps (the
// relay) lead, and the engine its client is made with follows (a web game's package, or a Unity or Godot web build:
// Unity's has Build/<name>.loader.js and TemplateData/, Godot's a .pck and an audio worklet, GameMaker's html5game/).
// A script a page loads from a CDN names its engine by its file (three.module.js, phaser.min.js).
const SIGNS = [
  ['reddit', /(^|\/)devvit\.(json|yaml)$|^@devvit\/(web|server|client|start)$|^devvit$/],
  ['unreal', /\.uproject$/],
  ['godot', /(^|\/)(project\.godot|export_presets\.cfg)$|\.pck$|\.audio\.worklet\.js$/],
  ['clay', /(^|\/)clay\.json$/],
  ['gamemaker', /\.yyp$|(^|\/)html5game(\/|$)/],
  ['unity', /(^|\/)(projectsettings(\/projectversion\.txt)?|projectversion\.txt|packages\/manifest\.json|assembly-csharp\.csproj)$|\.unity(web)?$|(^|\/)templatedata(\/|$)|(^|\/)build\/[^/]+\.(loader|framework)\.js(\.br|\.gz)?$/],
  ['roblox', /\.project\.json$|(^|\/)wally\.toml$|\.rbxlx?$|\.(server|client)\.luau?$/],
  ['threejs', /^(three|@react-three\/fiber|three(\.module)?(\.min)?\.js)$/],
  ['phaser', /^phaser((\.min)?\.js)?$/],
  ['babylon', /^(@babylonjs\/core|babylonjs|babylon(\.max)?\.js)$/],
  ['playcanvas', /^playcanvas((-stable)?(\.min)?\.js)?$/],
];

// A game in plain HTML and JavaScript (most often one index.html drawing on a canvas, as an agent writes it when asked
// for a game in a chat) is a page at the folder's root, or a Reddit app's client page, with nothing that names an engine
// beside it. A page deeper down is a build's or a site's (docs/, coverage/, a web export), and a project of an engine
// Glitchless has no SDK for (Bevy, Flutter's Flame, LÖVE, Defold, Construct, RPG Maker…) has a page in its web build
// too: its files leave the page unclaimed, so the answer is the table of engines (findEngine), not steps that don't fit.
const PAGE = /^[^/]+\.html?$/;
const CLIENT_PAGE = /^src\/client\/[^/]+\.html?$/;
const NO_SDK = /(^|\/)(cargo\.toml|pubspec\.yaml|conf\.lua|main\.lua|go\.mod|cmakelists\.txt|build\.zig|game\.project|c3runtime\.js)$|\.(rmmzproject|rpgproject|sln|csproj|rpy)$|(^|\/)js\/(rmmz|rpg)_core\.js$/;

// The names to test an entry by: the entry, a package name without its version or quoting ("phaser": "^3.80.1",
// three@0.170.0), the last part of a path, and for a URL its path's (https://unpkg.com/three@0.160.0/build/three.module.js
// is three.module.js; a scoped package's two parts are kept: …/npm/@babylonjs/core@9 is @babylonjs/core).
function names(file) {
  let url = null;
  if (/^[a-z][a-z\d+.-]*:\/\//.test(file)) try { url = new URL(file); } catch {} // URL.parse is Node 22's; this runs on 20
  const parts = url ? url.pathname.split('/').filter(Boolean) : [file];
  const out = new Set(url ? [] : [file]);
  parts.forEach((part, i) => {
    const one = url && part.startsWith('@') && parts[i + 1] ? `${part}/${parts[i + 1]}` : part;
    const dep = one.match(/^(@?[^@\s:"']+)/)?.[1] ?? one;
    for (const n of [one, dep, path.posix.basename(dep)]) out.add(n);
  });
  return [...out];
}

// → { engine, sign, also }: the engine a list of files and dependencies names, the entry that named it, and any other
// engine they name too.
export function engineFrom(files = []) {
  const found = new Map();
  let page = null;
  let clientPage = null;
  let noSdk = false;
  for (const raw of files) {
    const file = String(raw).trim().toLowerCase().replace(/\\/g, '/').replace(/^["'`]+|["'`,]+$/g, '').replace(/^\.\//, '');
    const all = names(file);
    for (const [id, sign] of SIGNS) if (!found.has(id) && all.some((f) => sign.test(f))) found.set(id, String(raw).trim());
    if (PAGE.test(file)) page ??= String(raw).trim();
    if (CLIENT_PAGE.test(file)) clientPage ??= String(raw).trim();
    if (NO_SDK.test(file)) noSdk = true;
  }
  // Clay supplies its own three module. Its games cannot run the browser SDK.
  if (found.has("clay")) found.delete("threejs");
  const engines = [...found.keys()].filter((id) => id !== 'reddit');
  if (!engines.length && !noSdk && (page || (found.has('reddit') && clientPage))) found.set('html', page ?? clientPage);
  const [engine, ...also] = [...SIGNS.map(([id]) => id), 'html'].filter((id) => found.has(id));
  return { engine: engine ?? null, sign: engine ? found.get(engine) : null, also };
}

// The engine a call names (engine) or its files do: { engine: one of ENGINES or null, sign, also: other engines' names }.
// An engine named with files that name a Reddit app is that app's client: Reddit's steps, then the engine's.
export function pickEngine({ engine, files } = {}) {
  let found = engine ? { engine, sign: null, also: [] } : engineFrom(files);
  const app = engine && engine !== 'reddit' ? engineFrom(files) : null;
  if (app?.engine === 'reddit') found = { engine: 'reddit', sign: app.sign, also: [engine] };
  return { engine: ENGINES.find((e) => e.id === found.engine) ?? null, sign: found.sign, also: found.also.map((id) => ENGINES.find((e) => e.id === id)).filter(Boolean) };
}

// ── Markdown ──────────────────────────────────────────────────────

const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const slug = (title) => title.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');
const body = (md) => md.replace(/^---\n[\s\S]*?\n---\n+/, '');
const nameOf = (p) => TEXTS[p].match(/^# (.+)$/m)?.[1] ?? p;
const resolve = (from, href) => path.posix.normalize(path.posix.join(path.posix.dirname(from), href));

// A file's sections, one per heading outside code: { level, title, slug, text (to the next heading at its level or
// above), intro (to the next heading of any level) }.
function sections(md) {
  const lines = md.split('\n');
  const heads = [];
  let code = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) code = !code;
    const m = !code && line.match(/^(#{1,6}) (.+)$/);
    if (m) heads.push({ i, level: m[1].length, title: m[2].trim() });
  });
  return heads.map((h, n) => ({
    level: h.level,
    title: h.title,
    slug: slug(h.title),
    text: lines.slice(h.i, heads.slice(n + 1).find((x) => x.level <= h.level)?.i ?? lines.length).join('\n').trimEnd(),
    intro: lines.slice(h.i, heads[n + 1]?.i ?? lines.length).join('\n').trimEnd(),
  }));
}

// The sections of other files a text points to (Phaser's "as for Three.js, step 4b"), and the ones those point to:
// [{ file, sections }] in each file's own order. `own` are the files the guide carries whole.
function borrowed(from, text, own) {
  const want = new Map();
  const queue = [[from, text]];
  while (queue.length) {
    const [src, md] = queue.shift();
    for (const [, , href] of md.matchAll(LINK)) {
      const [file, hash] = href.split('#');
      if (!file || !hash || /^[a-z]+:/i.test(href)) continue;
      const target = resolve(src, file);
      if (own.has(target) || !TEXTS[target] || want.get(target)?.has(hash)) continue;
      const s = sections(TEXTS[target]).find((x) => x.slug === hash);
      if (!s) continue;
      want.set(target, (want.get(target) ?? new Set()).add(hash));
      queue.push([target, s.text]);
    }
  }
  return [...want].map(([file, slugs]) => ({ file, sections: sections(TEXTS[file]).filter((s) => slugs.has(s.slug)) }));
}

// Links in a text from `from`: one to a file or section the guide carries becomes its words ("As for Three.js"), or
// its heading where the words are a file name; any other goes to GitHub (the agent has no copy of the repo to follow a
// relative link into).
function relink(text, from, carried) {
  return text.replace(LINK, (all, label, href) => {
    if (/^[a-z]+:/i.test(href)) return all;
    const [file, hash = ''] = href.split('#');
    const target = file ? resolve(from, file) : from;
    if (!carried.has(target) && !carried.has(`${target}#${hash}`)) return `[${label}](${REPO}/blob/main/${target}${hash ? `#${hash}` : ''})`;
    if (!/\.md$/.test(label)) return label;
    return `the "${(hash && sections(TEXTS[target]).find((s) => s.slug === hash)?.title) || nameOf(target)}" part of this guide`;
  });
}

// ── The guides ────────────────────────────────────────────────────

// Where the game sends, as the tool found it for this connection:
//   { cloud: true, workspace, intake, game: { name, client_token } or null, others: [names], can_make, blocked, dashboard }
//     Glitchless Cloud, signed in to a workspace: the game the call made or named, or how to get one (blocked:
//     { name, why } when the game the call named couldn't be made, such as a plan with no room for another; name null
//     when the call named none and the plan has no room);
//   { server: url }  a Glitchless server somewhere else, which this MCP server reads with no workspace;
//   { local: url }   a Glitchless server on this computer.
function sending(where, again) {
  const head = '## Where this game sends\n\nThese go where the steps below put the intake URL and client token (their examples show a local server, http://localhost:7777 and gl_pub_dev).';
  const pub = "It's public and can only send data, so it may live in the game's source. A key that starts gl_sk_ or gl_ws_ never goes in the game.";
  if (where.cloud) {
    const here = where.others?.length ? ` Games already here: ${where.others.join(', ')}; to set one of those up, pass game with its name instead.` : '';
    const token = where.game
      ? where.game.client_token
        ? `${where.game.client_token} (${where.game.name}'s). ${pub}`
        : `${where.game.name} has no active client token: ask the person to make one in Glitchless (${where.dashboard ?? 'the dashboard'}, Settings → Keys & access).`
      : where.blocked
        ? 'none yet: see the top of this answer.'
        : where.can_make
        ? `none yet. Call glitchless_create_game again with name (the game's name, as players know it) and ${again}: it makes the game and returns these steps with its client token.${here}`
        : `none yet, and this connection may only read, so it can't make the game: ask the person to add it in Glitchless (${where.dashboard ?? 'the dashboard'}), then call this again with game set to its name. Or they connect again with "Create games and share links" ticked.${here}`;
    return [
      head,
      '',
      `Glitchless Cloud${where.workspace ? `, workspace ${where.workspace}` : ''}:`,
      `- intake URL: ${where.intake}`,
      `- client token: ${token}`,
      `- In this server's tools, name the game: game: "${where.game?.name ?? "<the game's name>"}".`,
    ].join('\n');
  }
  if (where.server) {
    return [head, '', `- intake URL: ${where.server}, the Glitchless server this MCP server reads`, `- client token: the game's public one (gl_pub_…): one of that server's GLITCHLESS_CLIENT_TOKENS, or on Glitchless Cloud the one on the game's page in Glitchless. Ask the person for it. ${pub}`].join('\n');
  }
  return [
    head,
    '',
    `This MCP server reads a Glitchless server on this computer (${where.local}) and isn't signed in to Glitchless Cloud.`,
    "- If the person uses Glitchless Cloud (app.glitchless.gg), sign this server in first: glitchless_sign_in (they approve a code in the browser), or `npx -y glitchless-mcp login` in a terminal. Then call glitchless_create_game again, with the game's name and the engine, for the cloud's intake URL and the game's client token.",
    `- Otherwise: intake URL ${where.local}, client token gl_pub_dev. Check that ${where.local}/v1/health answers. If it doesn't, start a server: with Docker, \`docker run -d --name glitchless -p 7777:7777 -v glitchless-data:/data ghcr.io/glitchless-gg/glitchless\` (\`docker start glitchless\` if that container exists); without, in the agent kit (\`${KIT}\`), \`npm install && npm run build\`, then \`npm run server\` in the background.`,
  ].join('\n');
}

// For an agent that can't carry the steps out (a chat in claude.ai, ChatGPT or a phone app, with no shell and no way
// into the game): one sentence for the person to paste into a coding agent in the game's folder, the setup prompt
// (docs/agent-setup-prompt.md) with this game's intake URL and client token, as the claim page gives it. The person
// never walks through the steps by hand. A Roblox game that lives only in Studio is reached through Studio's MCP
// server, which only the person can switch on, so that is the one thing asked of them (without it, the agent uses
// Script Sync, which asks them for one Folder and one line in the command bar). A game in plain HTML and JavaScript
// is the exception: its steps change only the page and run nothing, so a chat that holds the page (the person's game,
// made in that chat or pasted into it) does them there and hands back the whole file; the sentence is for when it
// doesn't. Only where the game sends to a server a chat app can reach (Glitchless Cloud, or a server by its address):
// on this computer the agent is local.
function handOff(where, engine, reddit) {
  const intake = where.cloud ? where.intake : where.server;
  // With no room for the game, the person chooses first (noRoom), and the next call brings the sentence with its token.
  if (!intake || where.blocked) return [];
  const token = where.game?.client_token;
  const sentence = setupSentence({ engine: engine?.name, reddit: !!reddit, game: where.game?.name, intake, token });
  const page = engine?.id === 'html' && !reddit;
  const out = [
    "## If you can't do these steps from here",
    '',
    page
      ? "These steps only change the game's page: they run no commands, and need no install. So if you have the game's HTML here (made in this chat, pasted or attached, or a file you can read and write), do them here, then give the person the whole updated file, not the changes alone. Tell them it reports only once it's on the web (itch.io, GitHub Pages, Netlify or their own site): a preview inside a chat app, such as an Artifact in claude.ai, may send nothing to another address. If you don't have the HTML, ask for it. If the game is more than a page you can see (a folder of files you can't reach), don't walk the person through the steps by hand: give them this sentence, as it is, to paste into a coding agent opened in the game's folder (Claude Code, Codex, Cursor or another), which does all of it there:"
      : `These steps run on the person's computer: they run commands and change the game itself, in its project folder${engine?.id === 'roblox' ? " or, for a game that lives only in Roblox Studio, in the open place through Studio's MCP server" : ''}. If you can't (a chat with no shell or no way into the game, as in claude.ai, ChatGPT or a phone app), don't walk the person through them by hand, and don't ask them to copy files, insert models or paste scripts. Give them this sentence, as it is, to paste into a coding agent opened in the game's folder (Claude Code, Codex, Cursor or another), which does all of it there:`,
    '',
    '```text',
    sentence,
    '```',
  ];
  if (!token && where.cloud && where.can_make) out.push('', "Make the game first (glitchless_create_game with name and engine, below), so the sentence carries its client token.");
  if (engine?.id === 'roblox') out.push('', "If the game lives only in Studio (no Rojo project, so any folder will do), that agent works in it through Studio's MCP server, which only the person can switch on, so tell them to do it first: in Studio, Assistant → … → Manage MCP Servers → Enable Studio as MCP server, then their agent's switch under Quick connect (Claude Code, Codex and Cursor have one). If they can't, that agent puts Glitchless in with Studio's Script Sync instead, and asks them for one Folder and one line in the command bar.");
  return ['', ...out];
}

// Why there's no game to send to yet, and what to do about it, ahead of the steps: an agent that starts on the code
// can't check that anything arrives until this is settled.
function noRoom({ blocked, others }, again) {
  const here = others?.length ? `If this game is one already here (${others.join(', ')}), call glitchless_create_game again with game set to its name and ${again}: the steps come with its client token. Otherwise tell` : 'Tell';
  return `${blocked.name ? `${blocked.name} wasn't made` : "There's no room for a new game"}: ${blocked.why}\n\nSettle this before changing the game's code. ${here} the person why and ask which they want, then call this again with name and ${again}. Until then there's no client token, and nothing the game sends can be checked.`;
}

// An engine's steps: where the game sends, getting the SDK, the skill's opening and settings with the engine table
// cut to this game, the engine's own reference (with, for Godot, the README parts it sends the agent to), what it
// borrows from other references, and the skill's last sections (the game's own metrics, a jam room, the report).
// picked: what pickEngine answered; where: sending()'s.
export function instrumentGuide({ engine: picked, sign, also = [] }, where) {
  // A game in a Reddit post: Reddit's steps (the relay), then those of the engine its client is made with, if known.
  const reddit = picked.id === 'reddit' ? picked : null;
  const engine = reddit ? (also.find((e) => e.id !== 'reddit') ?? null) : picked;
  if (reddit) also = also.filter((e) => e !== engine);
  const lead = reddit ?? engine;
  const extras = (engine && EXTRAS[engine.id]) ?? {};
  const [top, settings, ...rest] = sections(body(TEXTS[INSTRUMENT])).filter((s) => s.level <= 2);
  const ref = engine ? body(TEXTS[engine.ref]) : '';
  const readme = extras.readme ? sections(TEXTS[extras.readme.path]).filter((s) => extras.readme.parts.includes(s.title)) : [];
  const own = [INSTRUMENT, ...(reddit ? [reddit.ref] : []), ...(engine ? [engine.ref] : [])];
  const lent = engine ? borrowed(engine.ref, ref, new Set(own)) : [];
  const carried = new Set([...own, ...readme.map((s) => `${extras.readme.path}#${s.slug}`), ...lent.flatMap((b) => b.sections.map((s) => `${b.file}#${s.slug}`))]);

  // The skill's table of every engine becomes the one line about this game.
  const lines = settings.text.split('\n');
  const table = lines.findIndex((l) => l.startsWith('|'));
  const end = lines.findIndex((l, i) => i > table && !l.startsWith('|'));
  const order = [...(reddit ? [`"${nameOf(reddit.ref)}"`] : []), ...(readme.length ? ["the addon's README"] : []), ...(engine ? [`"${nameOf(engine.ref)}"`] : [])];
  const what = reddit ? `a game in a Reddit post${engine ? `, its client made with ${engine.name}` : ''}` : engine.name;
  if (table >= 0) lines.splice(table, end - table, `This game: ${what}${sign ? ` (${sign})` : ''}. Its steps follow these settings${order.length > 1 ? `: ${order.slice(0, -1).join(', ')} first, then ${order.at(-1)}` : `, under ${order[0]}`}.`);

  const again = reddit && engine ? `engine: "${engine.id}" and files: ["devvit.json"]` : `engine: "${lead.id}"`;
  // This call has settled whether the plan has room for the game (noRoom says when it hasn't).
  const room = lines.findIndex((l) => l.startsWith('- **Room for the game,**'));
  if (room >= 0) lines.splice(room, lines.findIndex((l, i) => i > room && l.startsWith('- ')) - room);

  const out = [
    ...(where.blocked ? [noRoom(where, again), ''] : []),
    `# Add Glitchless to this ${reddit ? `${reddit.name}${engine ? ` (${engine.name})` : ''}` : engine.name} game`,
    '',
    `These are the steps of Glitchless's instrument skill, the one in the Glitchless plugin for Claude Code, Codex and Cursor, cut to ${reddit ? `a game in a Reddit post${engine ? ` made with ${engine.name}` : ''}` : engine.name}. Work through them in order, ${!reddit && engine.id === 'html' ? "in the game's page" : "in the game's folder"}. Where they say to follow the \`dashboard\` skill, call glitchless_dashboard with guide: true.`,
    ...handOff(where, engine, reddit),
    '',
    sending(where, again),
  ];
  if (extras.kit) {
    out.push('', '## Get the SDK', '', `The ${engine.name} steps copy files from the Glitchless agent kit, a copy of the Glitchless repo kept outside the game's folder so it never gets committed. Get it first:`, '', '```bash', KIT, '```', '', `If ~/.glitchless is already there, run \`git -C ~/.glitchless pull\` instead. The ${engine.name} SDK is at ~/.glitchless/${extras.kit}${extras.readme ? `, with its whole README, which the ${engine.name} steps quote below` : ''}.`);
  }
  out.push('', relink(top.intro, INSTRUMENT, carried), '', relink(lines.join('\n'), INSTRUMENT, carried));
  if (reddit) out.push('', relink(body(TEXTS[reddit.ref]), reddit.ref, carried));
  // The README comes before the reference, as the skill's table orders them: it installs the addon and wires the game.
  if (readme.length) {
    // The file's other headings, for the agent to look up there: the sub-headings the parts stop at, and the rest.
    const more = sections(TEXTS[extras.readme.path]).filter((s) => s.level > 1 && !extras.readme.parts.includes(s.title)).map((s) => `"${s.title}"`);
    out.push('', `# From the ${engine.name} addon's README`, '', `Start here: the parts of ~/.glitchless/${extras.readme.path} (also at ${REPO}/blob/main/${extras.readme.path}) that install the addon and wire it into the game, each up to its first sub-heading. The "${nameOf(engine.ref)}" steps after them add the rest. Read the file itself when a step needs more; its other headings are ${more.join(', ')}. PRIVACY.md beside it lists what each privacy mode sends.`);
    for (const s of readme) out.push('', relink(s.intro, extras.readme.path, carried));
  }
  if (engine) out.push('', relink(ref, engine.ref, carried));
  for (const b of lent) {
    out.push('', `# From the ${nameOf(b.file)} steps`, '', `The ${engine.name} steps above point here.`);
    for (const s of b.sections) out.push('', relink(s.text, b.file, carried));
  }
  for (const s of rest) out.push('', relink(s.text, INSTRUMENT, carried));
  if (also.length) out.push('', `(The files also name ${also.map((e) => e.name).join(' and ')}. If this game is made with that instead, call glitchless_create_game again with engine: "${also[0].id}".)`);
  return out.join('\n');
}

// Before the engine is known: the skill's table of what to look for, with each engine's id.
export function findEngine(files) {
  const rows = sections(body(TEXTS[INSTRUMENT])).find((s) => s.level === 2).text.split('\n').filter((l) => l.startsWith('|'));
  const table = rows.map((row, i) => {
    const cells = row.split('|').slice(1, -1).map((c) => c.trim());
    const id = i === 0 ? 'engine:' : i === 1 ? '---' : `\`${cells[2].match(/references\/(\w+)\.md/)?.[1]}\``;
    return `| ${cells[0]} | ${cells[1]} | ${id} |`;
  });
  return [
    files?.length ? `None of these names an engine Glitchless has an SDK for: ${files.slice(0, 20).join(', ')}${files.length > 20 ? ', …' : ''}. Nothing was made.\n` : '',
    "To add Glitchless to a game, find its engine first. In the game's folder, look for:",
    '',
    ...table,
    '',
    'Then call glitchless_create_game again with engine, or with files: the names of the files at the project\'s root and its package.json dependencies (for example ["project.godot"], or ["package.json", "phaser", "vite"]).',
    '',
    `Glitchless has SDKs for these engines only. For a game made with something else, tell the person so; a game can still send the wire format itself (${REPO}/blob/main/docs/SPEC.md#2-wire-format).`,
  ].join('\n').trimStart();
}

// The dashboard skill, with the references it sends the agent to.
export function dashboardGuide() {
  const refs = Object.keys(TEXTS).filter((p) => p.startsWith(`${path.posix.dirname(DASHBOARD)}/references/`));
  const carried = new Set([DASHBOARD, ...refs]);
  return [
    "# Design this game's Glitchless dashboard",
    '',
    "These are the steps of Glitchless's dashboard skill, the one in the Glitchless plugin, with its references after it. The game should send data first: if it doesn't, call glitchless_create_game with game and engine for the steps that add Glitchless to it.",
    '',
    relink(body(TEXTS[DASHBOARD]), DASHBOARD, carried),
    ...refs.flatMap((p) => ['', relink(body(TEXTS[p]), p, carried)]),
  ].join('\n');
}
