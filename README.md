<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/glitchless/logo/png/glitchless-lockup-dark.png">
    <img src="assets/brand/glitchless/logo/png/glitchless-lockup-light.png" width="300" alt="Glitchless">
  </picture>
</p>

# Glitchless

**Coding agents can build a game. They don't know how anyone plays it. Glitchless tells them.**

Glitchless is game observability for coding agents. Your agent adds it to the game, learns what real players go through (where they get stuck and quit, whether they come back, stutters and crashes) and fixes the next build, then checks the fix. It works with Unity (6.0 LTS and later), Godot 4.5+, Unreal Engine (5.8 and 5.9), Three.js, GameMaker (2024.2+), Roblox, Phaser, Babylon.js and PlayCanvas games, on phones, desktops and in the browser. Use it free on [Glitchless Cloud](https://www.glitchless.gg/pricing.html) (5,000 play sessions a month), or run it yourself: it's open source (MIT).

> **Still building your game?** **[Glitchless Build](https://www.glitchless.gg/build.html)** ([GitHub](https://github.com/glitchless-gg/glitchless-build)) is our free, open-source desktop app for making games with the AI subscriptions you already pay for. It ships with the Glitchless SDK built in so your agent can inspect local playtests from the start.

On Starlift, a Godot game on iPhone and Android, Glitchless showed that 1 in 4 players who skipped the tutorial quit without playing. The agent made a skip start a game, and 36 of the 37 who skipped since then played ([the case study](https://www.glitchless.gg/starlift-case-study.html)). In a web game the SDK adds 33.7 KB gzipped and about 0.6 µs of work a frame, with no measurable change in frame time ([measured](https://www.glitchless.gg/glitchless-sdk-overhead.html)).

- **Stutter.** Every frame is timed on every player's device, and each hitch comes with its likely cause: a long script, a shader compile, garbage collection or an asset load.
- **Crashes.** Errors are grouped into issues, each with the gameplay just before it.
- **Where players give up.** Level funnels, death heatmaps and rage-quit detection.
- **What players tell you.** Playtesters press F8 in a web game to send a note with a screenshot, the level and the session behind it (opt-in).
- **Your coding agent.** An MCP server for production data, WebMCP tools exposed by the running game, and autoplay bots that check a fix before it ships.

It's open source and runs anywhere Node runs: one server with a file store, on a laptop, a VPS or in a container. It's anonymous by default ([what it sends](packages/sdk/PRIVACY.md)), and it can pass the same data on to Datadog or any OpenTelemetry backend.

Read more: [a five-second first launch, found in player data and fixed](https://www.glitchless.gg/starlift-case-study.html) (a Godot game's first week), [what the SDK costs a web game, measured](https://www.glitchless.gg/glitchless-sdk-overhead.html), [debugging your game with real player data in Claude Code or Cursor](https://www.glitchless.gg/debug-game-with-real-player-data.html), [playtest bots in CI](https://www.glitchless.gg/playtest-bots-in-ci.html), and [every guide](https://www.glitchless.gg/articles.html).

<p align="center">
  <img src="assets/brand/glitchless/diagram/glitchless-architecture.png" width="900" alt="Your game, with the Glitchless SDK, sends play sessions to Glitchless (dashboard and findings), which can export to Datadog or OpenTelemetry. Your coding agent reads player data from Glitchless over MCP and drives the running game over WebMCP.">
</p>

![The Glitchless dashboard: frame time by release, and findings ranked worst first](docs/screenshots/overview.png)

*The dashboard on simulated history from [`scripts/seed.js`](scripts/seed.js). Also: [performance](docs/screenshots/performance.png) and [death heatmaps](docs/screenshots/heatmaps.png).*

## What's in the box

| Path | What |
| --- | --- |
| [`packages/sdk`](packages/sdk) | `glitchless`: SDK, Three.js, Phaser (3 and 4), Babylon.js and PlayCanvas adapters, overlay, WebMCP tools, Datadog RUM bridge. 138 KB as one `<script>` (44 KB gzipped); a Three.js game's bundle adds 34 KB gzipped ([measured](packages/sdk/bench/overhead.mjs)) |
| [`godot`](godot) | Glitchless for **Godot 4.5+** (`addons/glitchless`): the same events from native Godot games, with errors through Godot's loggers, an anonymous mode and `--glitchless-measure` for agents. A demo game and end-to-end test sit alongside |
| [`unity`](unity) | Glitchless for **Unity 6.0 LTS and later** (`gg.glitchless.sdk`, installed by git URL): frame timing with the player loop split into update, physics and render, profiler counters, errors from Unity's log, scenes as levels, an offline outbox and `--glitchless-measure` for agents. A sample game and end-to-end test sit alongside |
| [`unreal`](unreal) | Glitchless for **Unreal Engine 5.8 and 5.9** (`Plugins/Glitchless`, C++ source): game, render, RHI and GPU times, hitches with their causes (pipeline states created on the spot, garbage collection, map and asset loads), ensures, Blueprint errors and crashes, maps as levels, bug reports, settings that need no code, and `-glitchless-measure` for agents. An optional toolset gives Unreal MCP `Status` and `Measure` tools. A demo with planted problems and an end-to-end test sit alongside |
| [`clay`](clay) | **Clay Engine** client SDK in one TypeScript file. Records frame times, draw calls, hitches, levels, custom events and errors the game reports. |
| [`gamemaker`](gamemaker) | Glitchless for **GameMaker 2024.2+** (GML scripts, a local package or `tools/install.mjs`): frame windows from `delta_time`, hitches named by what GameMaker can see (texture pages, room changes, collections, instance bursts), instance, surface and DS counts for leaks, rooms as levels, crashes sent on the next launch, bug reports and `-glitchless-measure` for agents. A demo with planted problems, a Node test that runs the GML without GameMaker, and an end-to-end test sit alongside |
| [`roblox`](roblox) | Glitchless for **Roblox** (a Luau ModuleScript, by Rojo, Wally or a `.rbxm` model): each player's frame windows, stutters with their causes from Roblox's `Stats` service, errors from LocalScripts and server Scripts (scrubbed of players' names), loading time and ping, and each game server's frames, players and memory, all sent from the server, the only place Roblox lets a script make HTTP requests. Anonymous only: no user ID, name or display name ([PRIVACY.md](roblox/PRIVACY.md)) |
| [`server`](server) | Intake, query API, findings and alerts: one Node 20+ server with a file store and no npm dependencies (`npm run server`, or the [Docker image](#run-it-on-a-server)) |
| [`apps/dashboard`](apps/dashboard) | The dashboard: Overview, Performance, Error Tracking, Bug Reports, Player Analytics, Heatmaps, Sessions & Replay, Versions, Live Tail, Agents |
| [`apps/zoomies`](apps/zoomies) | **Zoomies!**, a vibe-coded Three.js platformer that ships with four realistic bugs for the demo |
| [`apps/phaser-demo`](apps/phaser-demo) | **Fetch!**, a small Phaser runner (Phaser 3 or 4) with planted bugs, an autoplay bot and a playtest config (`npm run game:phaser`) |
| [`apps/babylon-demo`](apps/babylon-demo) | **Comet Garden**, a small Babylon.js game with planted bugs (a shader per shard, a crash that stops the render loop), an autoplay bot and a playtest config (`npm run game:babylon`) |
| [`apps/playcanvas-demo`](apps/playcanvas-demo) | **Spark Run**, a small PlayCanvas runner with planted bugs (a mesh per spark, a script error), an autoplay bot and a playtest config (`npm run game:playcanvas`) |
| [`packages/mcp`](packages/mcp) | Glitchless MCP server: `glitchless_triage`, `glitchless_performance`, `glitchless_get_error`, `glitchless_player_funnel`, `glitchless_compare_versions`, `glitchless_bug_reports`, … |
| [`packages/playtest`](packages/playtest) | `glitchless-playtest`: autoplay bots play every change and Glitchless compares it with a saved baseline, and game checks play any web game with nothing installed and make it a report and a dashboard. Also the `glitchless_playtest` MCP tool |
| [glitchless-build](https://github.com/glitchless-gg/glitchless-build) (its own repo) | **Glitchless Build**: free, open-source desktop app for AI game dev (Mac, Windows and Linux) using your own Claude Code, Codex, Antigravity or Grok Build plans, with built-in local Glitchless playtest telemetry |
| [glitchless-deck](https://github.com/glitchless-gg/glitchless-deck) (its own repo) | `glitchless-deck`: send a Godot, Unity, Unreal or web build from macOS, Windows or Linux to a Steam Deck on your network, start it, and measure it there against a saved baseline. Also the `glitchless_deck` MCP tool and the `/glitchless:deck` skill |
| [`packages/sourcemaps`](packages/sourcemaps) | `glitchless-sourcemaps`: a CLI and a Vite plugin that upload a web build's source maps, so errors from minified builds show the original function, file and line |
| [`plugin/glitchless`](plugin/glitchless) | Claude Code plugin: `/glitchless:instrument`, `/glitchless:dashboard`, `/glitchless:triage` and `/glitchless:deck` skills + both MCP servers |
| [`plugins/glitchless`](plugins/glitchless) | The same instrument, dashboard and triage skills with the hosted MCP server, packaged for Codex and ChatGPT, Cursor, Antigravity and Grok Build |
| [`plugins/dsh`](plugins/dsh) | `glitchless-dsh`: the same skills and the MCP server as a DeepSeek Harness plugin |
| [`datadog`](datadog) | Datadog dashboard + monitors JSON and a setup script |
| [`scripts/seed.js`](scripts/seed.js) | Simulated player history generated from the game's real level data (tagged `simulated`) |
| [`docs`](docs) | [Technical spec](docs/SPEC.md), [set-up prompt for any coding agent](docs/agent-setup-prompt.md) |

More demos in other genres (an arena shooter, an arcade racer, a tower defense game and a metroidvania), each with
its own events, planted problems, autoplay bot and dashboard, live in their own repo: [**The Glitch Arcade**](https://github.com/glitchless-gg/glitch-arcade).

## Quickstart: paste this into your coding agent

Open your game's folder in Claude Code, Codex, Cursor or any other coding agent and paste the prompt below. It starts a Glitchless server on your machine (with Docker, or Node), adds the SDK for your engine, connects the MCP server and builds a dashboard for your game. It asks you first about anything that needs a line in your privacy policy.

<!-- setup-prompt:start -->
```text
Add Glitchless to this game. Glitchless shows how the game runs and plays for real players: stutters
and what causes them, crashes and errors, the game's own moments (modes, rounds, levels, purchases),
where players get stuck or quit, who comes back, lag and dropped players in an online game, and bug
reports players send. Its MCP server lets you, the coding agent, read that data, fix what players
hit and check that the fix worked. It works with games made in Unity, Godot, Unreal, Three.js and
Roblox, in GameMaker, Clay Engine, Phaser, Babylon.js and PlayCanvas, and in plain HTML and
JavaScript with no engine.

1. Get the Glitchless agent kit, outside this project so it never gets committed:
   git clone --depth 1 https://github.com/glitchless-gg/glitchless ~/.glitchless
   If that folder already exists, run `git -C ~/.glitchless pull` instead.
   If the intake URL in step 2 starts with http://localhost, make sure a local Glitchless server is
   running there: if http://localhost:7777/v1/health answers, use it. Otherwise, with Docker, run
   `docker run -d --name glitchless -p 7777:7777 -v glitchless-data:/data ghcr.io/glitchless-gg/glitchless`
   (or `docker start glitchless` if that container already exists). Without Docker, in ~/.glitchless
   run `npm install && npm run build`, then `npm run server` in the background. The dashboard is at
   the same address.

2. Read ~/.glitchless/plugin/glitchless/skills/instrument/SKILL.md and follow it for this game. It
   covers Unity 6.0 or later, Godot 4.5 or later, Unreal Engine 5.8 and 5.9, Three.js (and React
   Three Fiber), Roblox, GameMaker 2024.2 or later, Clay Engine, Phaser 3 and 4, Babylon.js,
   PlayCanvas, and a game in plain HTML and JavaScript with no engine (a page that draws on a
   canvas, often one index.html); for Godot it sends you to
   ~/.glitchless/godot/addons/glitchless/README.md.
   For a Roblox game, the skill's Roblox part: only the game's servers can send, so the client token
   goes in a server Script, and Allow HTTP Requests must be on. If the game's code is in files (a
   Rojo project), work in them. If the place lives only in Roblox Studio, work in it through
   Studio's MCP server and do the install yourself; if its tools aren't among yours, tell me to
   switch it on in Studio and connect you. If that can't be done, use the skill's Script Sync
   installer: I make one folder in Studio and sync it to a folder you name, you write Glitchless
   into it, and I paste the one line you give me into Studio's command bar. Beyond that, don't ask
   me to insert files or paste scripts.
   For a game that runs inside a Reddit post (a devvit.json in the project), the skill's Reddit part
   comes first: the game sends through its app's own server to Glitchless Cloud, never to localhost,
   and Reddit reviews that address the next time I playtest or upload the app, so tell me to do that
   early.
   Use these settings:
   - intake URL: http://localhost:7777
   - client token: gl_pub_dev (it's public and can only send data, so it's fine inside the game
     build). On Glitchless Cloud without a token for this game, do the sign-in in step 3 first and
     make the game with the glitchless_create_game tool: it returns the token.
   - privacy: keep the default anonymous mode. Ask me before turning on install mode (what
     retention, D1/D7/D30, needs) or full mode, because either needs a line in the game's privacy
     policy.
   If the game already reports its own analytics or counters, list them for me and send the same
   moments to Glitchless with track(), under the same names. Remove the old reporting only when I
   say so.
   If the game sells anything, send each purchase as track('purchase', { amount, currency, item }),
   so the dashboard can show revenue and conversion.
   Unless it's a Roblox game (Roblox has no bug reports yet, so don't offer them there), ask me
   whether players should be able to send bug reports from inside the game (a hotkey or a button,
   with a note and a screenshot). If yes, turn them on as the skill describes; the note is whatever
   the player types, so it needs a line in the privacy policy too.
   If the game has a settings or options menu, add a "Share performance data" toggle there, wired to
   Glitchless's off switch as the skill describes, so players can turn it off and back on at any
   time. If I want players to agree before anything is collected, use the skill's opt-in option.
   If players differ in ways worth comparing (rank, class, region, mode, a graphics preset), set
   those as session properties as the skill describes: bands and the game's own words, never a name
   or an ID. They're sent in every privacy mode, so they need a line in the privacy policy.
   For a multiplayer game, also send its matches, ping and disconnects as the skill describes: the
   Unity, Godot, Unreal and Roblox SDKs read their netcode by themselves, and a web or GameMaker
   game passes its ping. If it has dedicated or authoritative servers (a Node server on ws,
   Socket.IO or Colyseus, or a Unity, Godot or Unreal dedicated-server build; a Roblox game's
   servers always are), run the SDK in server mode there too, so the servers' tick time, players and
   crashes show next to the players'. Server mode sends nothing about players.
   For a web game with a production build (Vite or another bundler), also add the source map upload
   the skill describes (glitchless-sourcemaps), so errors from the minified build show the real file
   and line. It uploads with a secret key that can upload source maps, read from GLITCHLESS_API_KEY
   at build time; ask me for one. Skip this while the game sends to a local server.

3. Add two MCP servers to your own MCP settings, in whatever way your tool adds them. For example,
   `claude mcp add` in Claude Code, ~/.codex/config.toml in Codex, or .cursor/mcp.json in Cursor.
   - glitchless: if your tools already include Glitchless's (glitchless_list_games, from a
     Glitchless connector I added in Claude or another app), you're already connected to my
     workspace: skip this server and its sign-in, and use those tools. That connection has no
     glitchless_playtest, and the skill says what to run instead. Otherwise: command `npx`,
     arguments `-y glitchless-mcp`, with the environment variable
     GLITCHLESS_URL=http://localhost:7777. A local server from step 1 needs nothing more. On
     Glitchless Cloud, connect it to my workspace once: run `npx -y glitchless-mcp login` in a
     terminal (or, once the server is loaded, call its glitchless_sign_in tool), show me the link
     and the code it gives, and wait while I approve it. That saves a workspace key that reaches
     every game I have, so name this game in its tools (game: "<the game's name>"). Signed in, you
     can do the rest of this setup yourself with its tools: glitchless_create_game makes a game and
     returns its client token, glitchless_set_dashboard saves its dashboard, and
     glitchless_share_links makes a read-only link to a board. If I'd rather give you a secret key
     for this one game, it's GLITCHLESS_API_KEY in my environment: set that instead. Never put a key
     in the game, in a file that gets committed, or in your reply.
   - webmcp, for a game that runs in a browser (Three.js, Phaser, Babylon.js, PlayCanvas, plain HTML
     and JavaScript): command `npx`, arguments `-y @jason.today/webmcp@latest --mcp`. It lets you
     drive the running game: measure frame times, inspect the scene and reproduce problems. Unity,
     Godot, Unreal and GameMaker builds don't need it: they measure themselves with
     --glitchless-measure (-glitchless-measure in Unreal and GameMaker). Clay Engine uses a native
     Page test and diagnostics. A Roblox game is measured from play tests in Roblox Studio.
   - For an Unreal game, Epic's Unreal MCP (UE 5.8 and 5.9, Experimental) can sit beside Glitchless:
     it is your hands in the editor (open maps, look inside Blueprints, edit actors, start Play In
     Editor), and Glitchless says what is wrong and whether a change fixed it. If the project uses
     it, or I ask for it, follow the "Agents in the editor: Unreal MCP" part of the instrument
     skill: it adds the Glitchless Toolset plugin, so Unreal MCP can also measure the game in Play
     In Editor. Unreal MCP listens on http://localhost:8000/mcp; the Glitchless server stays on its
     own address.
   If your tool needs a restart to load new MCP servers, tell me.

4. If your tool loads skills from a folder (for example ~/.claude/skills, ~/.codex/skills or the
   project's .agents/skills), copy ~/.glitchless/plugin/glitchless/skills/instrument,
   ~/.glitchless/plugin/glitchless/skills/dashboard and
   ~/.glitchless/plugin/glitchless/skills/triage there. If it doesn't, remember this for later: when
   I ask what's wrong with the game, read ~/.glitchless/plugin/glitchless/skills/triage/SKILL.md and
   follow it; when I ask for a dashboard or for metrics, read
   ~/.glitchless/plugin/glitchless/skills/dashboard/SKILL.md.

5. Check that it works. Run the game, play it or let it run for a minute, then confirm sessions
   arrive: call the glitchless_list_games tool, or ask me to look at http://localhost:7777. On
   Glitchless Cloud, my own play counts as a player's: ask me whether to mark it as the team's with
   the glitchless_mark_known tool and my player (glitchless_session lists the latest sessions with
   their player_id), so the game's player numbers start with real players.

6. Give the game its own dashboard: follow
   ~/.glitchless/plugin/glitchless/skills/dashboard/SKILL.md. Ask me what I want to know about my
   players (where they get stuck, which modes they play, whether they come back, what they buy), add
   the events that answer it, then save pages that fit this game with the glitchless_set_dashboard
   tool (with game set to this game's name if you're signed in to a workspace).

7. Tell me what you changed, file by file, the events you track, the properties you set, and
   anything you weren't sure about. If I use Glitchless Cloud, also tell me I can turn on alerts
   (Discord, Slack or email) in Settings → Alerts, and that you can make a read-only link to any
   board with glitchless_share_links, for a dev log or a "Live stats" button. On my own server,
   alerts go to a Discord or Slack webhook set in GLITCHLESS_ALERT_WEBHOOK. If a step of this setup
   didn't work in my engine, or a Glitchless tool failed or misled you, tell the Glitchless team
   with the glitchless_feedback tool, then tell me what you sent.

8. Only if I'm at a Glitchless jam and give you a room code: also add the glitchless-jam MCP server
   (command `npx`, arguments `-y glitchless-jam`, the same GLITCHLESS_URL; it uses the same sign-in
   as glitchless-mcp). Build the game with relative paths (`vite build --base ./` for Vite), then
   publish the build folder to the room with its glitchless_jam tool (action "publish", or
   `npx -y glitchless-jam publish <folder> --room <code>` in a terminal) and show me the link and
   the QR code it gives. After every fix, bump the version passed to Glitchless.init and publish
   again.
   If the jam's games are on itch.io instead: the game sends to a Glitchless address its players can
   reach, never localhost. Export it for the web and zip that folder, with index.html at the root of
   the zip, for me to upload to the game's itch.io page as an HTML5 game. Once I have, link that
   version to the room with the glitchless_jam tool (action "link", url: the page,
   https://<name>.itch.io/<game>, and the version), or
   `npx -y glitchless-jam link <page> --room <code> --version <version>`. After every fix, bump the
   version, and link it once I've uploaded the new zip.
```
<!-- setup-prompt:end -->

On [Glitchless Cloud](https://app.glitchless.gg), the Get started page gives you the same prompt with your project's address and keys. In Claude Code, the [plugin](#connect-your-coding-agent) does the same in two commands.

## Quickstart by hand

Just the server and dashboard: `docker run -p 7777:7777 -v glitchless-data:/data ghcr.io/glitchless-gg/glitchless`, then open http://localhost:7777. To work on Glitchless or try the demo game:

```bash
npm install
npm run build -w glitchless -w glitchless-dashboard
node scripts/seed.js --reset      # a day of simulated history (optional)
npm run server                    # http://localhost:7777  → dashboard
npm run game                      # http://localhost:5173  → Zoomies (press ` for the overlay)
```

Datadog forwarding switches on automatically when `DD_API_KEY` (or `DATADOG_KEY`) is in `.env`, and OpenTelemetry export when `OTEL_EXPORTER_OTLP_ENDPOINT` is (see [Exporters](#exporters-datadog-or-any-opentelemetry-backend)).

### Add it to your game

```bash
npm install glitchless
```

```js
import * as THREE from 'three';
import { Glitchless, instrumentThree } from 'glitchless';

const glitchless = Glitchless.init({ service: 'my-game', version: '1.0.0', intake: 'http://localhost:7777' });
instrumentThree(glitchless, { renderer, scene, camera, THREE });

glitchless.levelStart('level-1');
glitchless.death({ ...player.position, cause: 'fell' });
glitchless.setContext({ particles, enemies });   // correlated with hitches
glitchless.captureMap('level-1', { axis: 'xy', bounds: { min: [0, -6], max: [180, 12] } });
```

Or ask your agent: `/glitchless:instrument`.

For a Phaser game (3.60+ or 4), hand the game to the Phaser adapter right after you create it. Scenes become levels on their own:

```js
import { Glitchless } from 'glitchless';
import { instrumentPhaser } from 'glitchless/phaser';

const glitchless = Glitchless.init({ service: 'my-game', version: '1.0.0', intake: 'http://localhost:7777' });
const game = new Phaser.Game(config);
instrumentPhaser(glitchless, { game, Phaser });
```

For Babylon.js, hand over the engine and the first scene (a scene with `metadata.level` set is that level); for
PlayCanvas, the app. Both adapters time frames from the engine's own loop and give engine-specific fix advice:

```js
import { instrumentBabylon } from 'glitchless/babylon';
instrumentBabylon(glitchless, { engine, scene, BABYLON });

import { instrumentPlayCanvas } from 'glitchless/playcanvas';
instrumentPlayCanvas(glitchless, { app, pc });
```

For a Godot game, copy [`godot/addons/glitchless`](godot/addons/glitchless) into it, add the `Glitchless` autoload and call `Glitchless.init("my-game", "", "prod", "http://localhost:7777")`. See its [README](godot/addons/glitchless/README.md).

For a Unity game, add the package by git URL (**Package Manager → + → Add package from git URL**):

```
https://github.com/glitchless-gg/glitchless.git?path=unity/Packages/gg.glitchless.sdk
```

or from [OpenUPM](https://openupm.com/packages/gg.glitchless.sdk/) with `openupm add gg.glitchless.sdk`, then call `Glitchless.Init(new GlitchlessOptions { Service = "my-game", Intake = "http://localhost:7777" })` in the `Awake` of your first scene (`using GlitchlessSdk;`). See its [README](unity/Packages/gg.glitchless.sdk/README.md).

For an Unreal game, copy [`unreal/Plugins/Glitchless`](unreal/Plugins/Glitchless) into the project's `Plugins` folder, enable it in **Edit → Plugins**, and fill in **Service** and **Intake** in **Project Settings → Plugins → Glitchless**; no code is needed. See its [README](unreal/Plugins/Glitchless/README.md), and [`unreal/demo`](unreal/demo) for a small game with planted problems.

For a Roblox experience, put [`roblox/src`](roblox/src) in ReplicatedStorage as `Glitchless` (with Rojo or Wally, `glitchless-gg/glitchless`; for a place that lives only in Studio, with one call over Studio's MCP server, or with Script Sync and [`roblox/studio-install.mjs`](roblox/studio-install.mjs)), turn on **Allow HTTP Requests** in Game Settings → Security, and call `require(ReplicatedStorage.Glitchless).init({ service = "my-game", clientToken = "gl_pub_dev", intake = "http://localhost:7777" })` from a server Script. A play test in Studio reaches a local server; a published game needs an `https://` one. See its [README](roblox/README.md).

For a GameMaker game, run `node gamemaker/tools/install.mjs path/to/Game.yyp` (or import `Glitchless-0.4.4.yymps` from the [release](https://github.com/glitchless-gg/glitchless/releases/tag/glitchless-gamemaker/v0.4.4) with **Tools → Import Local Package**), then call `glitchless_init("my-game", "", "prod", "http://localhost:7777");` in the first room's creation code. See its [README](gamemaker/README.md).

For a game in a Reddit post (Devvit Web), the post can fetch only its own app's `/api/` routes: the game sends to `/api/glitchless`, and the app's server mounts the relay from `glitchless/devvit` (`glitchlessRelay({ clientToken, context })`) and asks Reddit for `api.glitchless.gg` in `devvit.json`. Every session through it is anonymous. See [SPEC §5g](docs/SPEC.md#5g-games-in-a-reddit-post-devvit-web) and the instrument skill's [Reddit steps](plugin/glitchless/skills/instrument/references/reddit.md).

## Connect your coding agent

```bash
# production telemetry + ranked findings
claude mcp add glitchless -e GLITCHLESS_URL=http://localhost:7777 -- npx -y glitchless-mcp
# the live game as a tool server (WebMCP); ask Claude for a token, paste it into the WebMCP widget
claude mcp add webmcp -- npx -y @jason.today/webmcp@latest --mcp
# or both at once, plus the skills
/plugin marketplace add glitchless-gg/glitchless
/plugin install glitchless@glitchless
```

On [Glitchless Cloud](https://app.glitchless.gg), connect the hosted MCP server, `https://api.glitchless.gg/mcp`, and you sign in through the browser. [`plugins/glitchless`](plugins/glitchless) packages it with the instrument, dashboard and triage skills for other agents:

```bash
# Codex
codex plugin marketplace add glitchless-gg/glitchless
codex plugin add glitchless@glitchless
# Antigravity
git clone --depth 1 https://github.com/glitchless-gg/glitchless ~/.glitchless
agy plugin install ~/.glitchless/plugins/glitchless
# Grok Build
grok plugin marketplace add glitchless-gg/glitchless
grok plugin install glitchless@glitchless --trust
# DeepSeek Harness (the agent signs in with a code; plugins/dsh)
dsh plugin --profile web add glitchless-dsh
# Claude Code, the hosted server alone (it serves the instrument, dashboard and triage skills too, from v2.1.331)
claude mcp add --transport http glitchless https://api.glitchless.gg/mcp
```

In Claude, open [Glitchless in the connector directory](https://claude.ai/directory/connectors/glitchless) and connect it. In ChatGPT, open [Glitchless in the plugin directory](https://chatgpt.com/plugins/plugin_asdk_app_6b11ece27d60819194d92f934331a3c6) and press Connect.

In Cursor, add `"glitchless": { "url": "https://api.glitchless.gg/mcp" }` under `mcpServers` in `.cursor/mcp.json`.

## Playtest every change

Vibe-coded games rarely have tests. Their autoplay bots can stand in: `glitchless-playtest` plays fixed-seed runs in real Chrome on the current code, asks Glitchless for the numbers from exactly those sessions, and compares them with a saved baseline. Add it to your game's project with `npm install -D glitchless-playtest playwright`, then:

```bash
npx glitchless-playtest --save baseline   # before the change
npx glitchless-playtest                   # after it: PASS, or FAIL with what got worse (exit code 1)
npx glitchless-playtest --compare-only baseline latest
```

A metric only counts as worse when it moves past both a relative and an absolute margin (slow frames: +50% and +2 percentage points), so noise on a fast machine doesn't fail a build. The share of slow frames, render CPU, update CPU (the game's own update code, where the SDK can time it, as with Phaser) and draw calls are checked overall and per level; any new error type or crashed run fails too. Frame time p95, hitches, deaths, completion and geometry growth produce warnings. p95 is only a warning because with vsync, frame times cluster at 16.7 and 33.3 ms, so p95 jumps between them when about 5% of frames are slow. A quick run is compared with the matching runs of a full baseline. Scenarios, thresholds and URLs can be overridden in `glitchless.playtest.json`. Runs are saved in `.glitchless/playtest/`.

For your own game, give the playtest URL parameters that start your autoplay bot and an expression that is true when a run is over:

```json
{
  "game": "http://localhost:5173/",
  "scenarios": [
    { "name": "speedrun", "params": { "bot": 1, "seed": 3 }, "max_s": 120 },
    { "name": "careful player", "params": { "bot": 1, "seed": 9, "skill": 0.5 }, "max_s": 120 }
  ],
  "done_when": "window.myGame?.over === true",
  "thresholds": { "draw_calls": { "label": "Draw calls per frame", "higher": true, "pct": 40, "abs": 100, "severity": "warn" } }
}
```

**Clay Engine** runs a [Page test](clay/README.md#playtest) and compares native diagnostics without uploading a session.

**Unity, Godot, Unreal and GameMaker** builds play the same way without a browser or a server: give the playtest the command that starts the build, and each scenario starts it with the game's own autoplay flags plus `--glitchless-measure`, which makes the SDK in the build measure itself, print the numbers and quit. Frame time p99, GPU time and what grew over a run (a leak) are compared too, run by run:

```json
{
  "command": ["godot", "--path", "."],
  "scenarios": [{ "name": "seed 7", "params": { "autoplay": true, "seed": 7 }, "seconds": 10 }]
}
```

The Godot demo, [`godot/glitchless.playtest.json`](godot/glitchless.playtest.json), is a working example; [the playtest README](packages/playtest/README.md#engine-builds) has the rest. A **Roblox** game (`"engine": "roblox"`) plays in the open Roblox Studio over Studio's MCP server: each scenario's params become Workspace attributes for the game's bot, and the play test's sessions are read back from the Glitchless server ([Roblox](packages/playtest/README.md#roblox)).

The bots run one at a time, because parallel browsers compete for the GPU and wreck frame times. Compare runs from the same machine. Coding agents get the same check as the `glitchless_playtest` MCP tool, and the triage skill uses it before reporting a fix as done. For CI, [`docs/playtest-github-action.yml`](docs/playtest-github-action.yml) plays the main branch and the pull request on one runner and posts the report on the PR.

## Exporters: Datadog or any OpenTelemetry backend

The server can send every game's telemetry on to other backends. Switch on either, both or neither in `.env`. With neither, nothing leaves the server. `/v1/health` and the dashboard's **Agents & MCP** page show each exporter's status: what it has sent, failures and the last error. Credentials never appear there.

| Exporter | Switch it on | What arrives |
| --- | --- | --- |
| Datadog | `DD_API_KEY` (or `DATADOG_KEY`), `DD_SITE`. `GLITCHLESS_DATADOG=off` turns it off | `glitchless.frame.time` as a distribution metric; gauges and counts tagged `service`, `env`, `version`, `level`, `gpu_tier`, `browser`; logs with `error.*` for Error Tracking; an event for each new version |
| OpenTelemetry (OTLP/HTTP, JSON) | `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`. `GLITCHLESS_OTLP=off` turns it off | `glitchless.frame.time` as an exponential histogram; counters `glitchless.frame.count`, `glitchless.frame.slow`, `glitchless.frame.hitches`, `glitchless.sessions`, `glitchless.level.starts`/`completes`/`fails`, `glitchless.deaths`, `glitchless.errors`; log records for gameplay events and errors |

How Glitchless maps onto OpenTelemetry:

- **Resource:** the game build: `service.name`, `service.version` and `deployment.environment.name`, plus a `service.instance.id` for the Glitchless server process.
- **Metric attributes:** `game.level`, `game.gpu_tier`, `user_agent.name` (the browser, or `godot`, `unity`, `unreal` or `gamemaker`) and `game.session_type`. Deaths add `game.cause` and errors add `error.type`. Sessions aren't metric attributes, because one stream per session would swamp any backend.
- **Log records:** `session.id` and `user.id`, then the event's own fields under `game.*`, with event names like `glitchless.death`. Errors are `ERROR` records with `exception.type`, `exception.message` and `exception.stacktrace`.

The standard variables work as they do in any OpenTelemetry SDK:

- `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` and `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` set one signal's endpoint, and only signals with an endpoint are sent.
- `OTEL_METRICS_EXPORTER=none` and `OTEL_LOGS_EXPORTER=none` turn one signal off.
- `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE` is `cumulative` (the default) or `delta`.
- `OTEL_METRIC_EXPORT_INTERVAL` holds metrics for that many ms. Without it, metrics go out after every intake request, so nothing waits in memory.
- `OTEL_RESOURCE_ATTRIBUTES` adds resource attributes.

Glitchless only speaks OTLP/HTTP with JSON bodies, so it needs no OpenTelemetry packages. Not every vendor accepts JSON, so the dependable setup is an [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) (or Grafana Alloy) next to the server, re-exporting in whatever your backend prefers:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318          # the Collector's OTLP/HTTP receiver
```

Sending straight to a vendor works where its OTLP endpoint takes JSON. Grafana Cloud does, though it recommends JSON only for light traffic. For anyone else, check their docs or try it: a rejected request shows up as a failure on the Agents page.

Datadog's OTLP metrics intake takes JSON, with delta temporality only. Its OTLP logs intake documents protobuf only. The native exporter (`DD_API_KEY`) is still the fuller path into Datadog. Don't point both at the same org, or every `glitchless.*` metric arrives twice. To try metrics over OTLP instead:

```bash
OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=https://otlp.datadoghq.com/v1/metrics   # use your Datadog site's endpoint
OTEL_EXPORTER_OTLP_HEADERS=dd-api-key=YOUR_API_KEY
OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=delta
```

`npm run test:otlp` checks the exporter end to end against a real Collector (`otel/opentelemetry-collector` in Docker, with the debug exporter), or against a small local OTLP receiver when Docker isn't running. The exporters live in [`server/src/exporters`](server/src/exporters). Each takes plain JSON settings, so a hosted server could build them per project from stored settings.

## Alerts in Discord or Slack

Set `GLITCHLESS_ALERT_WEBHOOK` to a Discord or Slack incoming-webhook URL and `npm run server` checks the game every 15 minutes. It posts only when something got worse for real players, by enough to act on today:

- crashes jumped: 5 or more players crashed in the last 6 hours, at least 3 times the usual share for those hours over the last week;
- a new error is spreading: first seen within a day, it has reached 10 players or 5% of sessions;
- a release made it worse: the newest version stutters (2 or more hitches a minute) or crashes for noticeably more players than the one before, with enough players on each that it isn't chance;
- the game went quiet: next to no sessions for 3 hours when those hours usually have 10 or more an hour, and a short note when they're back.

Each message is one plain sentence, such as `zoomies is crashing: 14 players in the last 6 hours (usually about 2 a day). Started with 1.1.1.`, then how many players next to what's normal, what to do, a link to the dashboard page and a line to paste into your coding agent. The measurements behind it (rates, frame times, finding ids) are in a small "For your agent" part at the bottom. Players are counted by the player IDs a game sends, else in sessions, and the message says which. Problems that were already there when the server started don't post, and an alert doesn't repeat while its problem lasts. The state is kept in memory, so a restart starts over. For a Slack-compatible webhook on another host (Mattermost, for one), add `GLITCHLESS_ALERT_FORMAT=slack`. The rules are in [`server/src/alerts.js`](server/src/alerts.js), and [SPEC §3e](docs/SPEC.md) has the numbers. Glitchless Cloud adds Google Play's store limits, the plan's play sessions and a weekly summary.

## Run it on a server

The server is one Node process that keeps its data in files, so anything that runs Node 20+ or a container can host it: a VPS, a home server, Fly.io, Railway or a Raspberry Pi. The Docker image has the server, the dashboard and the browser SDK:

```bash
docker run -d --name glitchless -p 7777:7777 -v glitchless-data:/data \
  -e GLITCHLESS_CLIENT_TOKENS=gl_pub_my_game \
  -e GLITCHLESS_API_KEY=pick-a-long-read-key \
  ghcr.io/glitchless-gg/glitchless
```

Without Docker: `npm install && npm run build -w glitchless -w glitchless-dashboard`, then `npm run server` with `PORT` and `GLITCHLESS_DATA_DIR` set. To build the image yourself, `docker build -t glitchless .` in this folder.

- **Data**: events, level maps, bug reports, source maps and dashboards are files under `/data` (`GLITCHLESS_DATA_DIR`). Back that folder up. The file store reads back the last 14 days.
- **Keys**: games send with a client token from `GLITCHLESS_CLIENT_TOKENS` (public, write-only). On a server others can reach, set `GLITCHLESS_API_KEY`, so the dashboard, the MCP server and deletes need it.
- **HTTPS**: put a proxy in front (Caddy, nginx or your host's), since web games on HTTPS can't send to plain HTTP.
- **Everything else** (exporters, alerts, rate limits) is an environment variable; [`.env.example`](.env.example) lists them.

## How the numbers are computed

- **Frame time.** The SDK infers the display refresh rate (60/120/144 Hz) to set the frame budget. Every 5 s it ships a **DDSketch-style mergeable histogram** (2% relative error). The server merges sketches across players, so global p95s are exact rather than averages of averages. Datadog receives the same data as a **distribution metric**, and OpenTelemetry backends as an **exponential histogram**.
- **Hitches.** A hitch is a frame over 50 ms *and* more than 2× the recent median, so a stutter counts but a slow device doesn't. Each hitch is attributed to a long script (Long Animation Frames API: function plus file), a shader compile (program count changed), GC (heap dropped) or an asset load in flight. It's also tagged with the game-context gauges and the gameplay events in the preceding 1.5 s, ranked by **lift over base rate**.
- **Crash-free (game-aware).** A crash is a WebGL context or WebGPU device lost with no restore, the game stopping, a player leaving within 10 s of the 5-second window that held a frozen frame (>700 ms) with nothing played after the freeze, unless it was a stall of 3 s or less while the game started up, or an unhandled error followed by the player leaving within 10 s. *Error-free* sessions are reported separately.
- **Rage quit.** The session ends within 20 s of a death or fail without the player continuing.

See [docs/SPEC.md](docs/SPEC.md) for the wire format.
