#!/usr/bin/env node
// glitchless-playtest: autoplay bots play your game, and Glitchless compares the result with a baseline.
//
//   glitchless-playtest --save baseline        # before changing the code
//   glitchless-playtest                        # after: compares with "baseline", exits 1 on a regression
//   glitchless-playtest --compare-only baseline latest
//   glitchless-playtest --baseline-url http://localhost:5174/   # CI: main build vs this branch's build
//   glitchless-playtest --command "godot --path ." --save baseline   # an engine build instead of a web game
//   glitchless-playtest --command "clay test race.test.ts" --save baseline   # a Clay Page test
//   glitchless-playtest --engine roblox --studio "My Obby" --save baseline   # a play test in Roblox Studio
//   glitchless-playtest --check https://someone.itch.io/their-game   # a game check: any web game, nothing installed
//
// A web game needs the game and a Glitchless server running, and Playwright installed in the game project.
// An engine build (Unity, Godot, Unreal, GameMaker) needs only the build, with the Glitchless SDK in it.
// A Roblox game needs its place open in Roblox Studio with Studio's MCP server on, and the Glitchless server it sends to.
// On Glitchless Cloud, web and Roblox runs read back with a workspace key (gl_ws_…): the one `glitchless-mcp login`
// saved, unless --api-key or GLITCHLESS_API_KEY gives one.
// A game check needs Playwright and a Glitchless server; with a workspace key (gl_ws_…) on Glitchless Cloud it also makes
// the game and an unlisted share link.

import { playtest, compareSaved, gameCheck } from '../src/index.js';

const HELP = `Usage: glitchless-playtest [options]

  --save NAME            save this run as NAME (e.g. baseline)
  --compare NAME         compare with the saved run NAME (default: baseline, if saved)
  --compare-only A B     compare two saved runs without playing
  --baseline-url URL     play another running build as the baseline first (for CI)
  --game URL             game to play (default http://localhost:5173/)
  --command CMD          run an engine build instead (Unity, Godot, Unreal, GameMaker): an exported
                         build, or the engine with the project path, e.g. "godot --path ." or "clay test race.test.ts"
  --baseline-command CMD run another engine build as the baseline first (for CI)
  --engine NAME          clay, godot, unity, unreal or gamemaker, when the command's name doesn't say;
                         roblox plays the place open in Roblox Studio, over Studio's MCP server
  --studio NAME          Roblox: which open Studio (part of its place's name), when several are open
  --server URL           Glitchless server (default $GLITCHLESS_URL or http://localhost:7777)
  --service NAME         game service name (default: read from the page)
  --api-key KEY          Glitchless API key (default $GLITCHLESS_API_KEY, else the workspace key
                         \`glitchless-mcp login\` saved, for the server it was saved for)
  --quick                play only the first scenario
  --max SECONDS          cap each run (an engine build: the seconds it measures)
  --channel NAME         browser: chrome (default, uses your real GPU) or chromium
  --headed               show the browser windows
  --json                 print the full result as JSON instead of markdown

Game check (any web game, with nothing installed in it):
  --check URL            play the game at URL (an itch.io page, github.io, Vercel, Netlify…) on a
                         desktop and a throttled phone, then make its report, dashboard and share link
  --name NAME            the game's name in Glitchless (default: its page's title)
  --seconds N            seconds of desktop play (default 90, at most 240; the phone plays 2/3 as long)
  --profiles LIST        desktop, phone or desktop,phone (default)
  --ai                   a Claude model picks the inputs from screenshots and types the words a typing
                         game asks for (the Claude Code CLI signed in, or ANTHROPIC_API_KEY and
                         @anthropic-ai/sdk)
  --out DIR              where the report and screenshots go (default .glitchless/checks/<game>-<time>)
  --no-share             no share link

Scenarios, thresholds, URLs and the command can also be set in glitchless.playtest.json.
Exit code: 0 pass (or nothing to compare), 1 regression, 2 error.`;

const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const val = (f) => {
  const i = argv.indexOf(`--${f}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
};

if (has('help') || has('h')) {
  console.log(HELP);
  process.exit(0);
}

const log = (msg) => process.stderr.write(`${msg}\n`);
const config = { game: val('game'), command: val('command'), engine: val('engine'), studio: val('studio'), server: val('server'), service: val('service'), api_key: val('api-key'), channel: val('channel'), headed: has('headed') || undefined };

try {
  let result;
  const only = argv.indexOf('--compare-only');
  if (val('check')) {
    const r = await gameCheck({
      url: val('check'),
      server: config.server,
      apiKey: config.api_key,
      name: val('name'),
      seconds: val('seconds') ? Number(val('seconds')) : undefined,
      profiles: val('profiles') ? val('profiles').split(',').map((s) => s.trim()) : undefined,
      ai: has('ai'),
      outDir: val('out'),
      share: !has('no-share'),
      channel: config.channel,
      headed: config.headed,
      log,
    });
    if (has('json')) console.log(JSON.stringify(r, null, 2));
    else console.log(`${r.report}\n\n---\nTo send its maker:\n\n${r.dm}\n\nSaved in ${r.dir}`);
    process.exit(0);
  }
  if (only >= 0) {
    const [a, b] = argv.slice(only + 1, only + 3);
    if (!a || !b) throw new Error('--compare-only needs two saved run names, e.g. --compare-only baseline latest');
    result = compareSaved(a, b, { config });
  } else {
    result = await playtest({ saveAs: val('save'), compareTo: val('compare'), baselineUrl: val('baseline-url'), baselineCommand: val('baseline-command'), quick: has('quick'), maxSeconds: val('max') ? Number(val('max')) : undefined, config, log });
  }
  if (has('json')) console.log(JSON.stringify(result, null, 2));
  else console.log(result.report);
  process.exit(result.verdict === 'fail' ? 1 : 0);
} catch (err) {
  log(`glitchless-playtest: ${err.message}`);
  process.exit(2);
}
