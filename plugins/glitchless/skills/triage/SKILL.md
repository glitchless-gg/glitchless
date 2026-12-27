---
name: triage
description: Find and fix the most important problem in a game (Unity, Godot, Unreal, Three.js, GameMaker, Roblox, Clay Engine, Phaser, Babylon.js or PlayCanvas) using Glitchless player telemetry — frame-time hitches, leaks, errors, difficulty spikes, rage quits, and in multiplayer games lag, rubber-banding and disconnects — then verify the fix with measurements. Use when the user asks what's wrong with their game, why it stutters or lags, why players quit, or to "fix the Glitchless findings"; also when they ask whether their game is fun or boring, or what their first playtesters did.
---

# Triage a game with Glitchless

You have two sources of truth:
- **Glitchless MCP** (`glitchless_*` tools without "live") — production telemetry from every player, aggregated.
- **The running game.** For a web game (Three.js, Phaser, Babylon.js, PlayCanvas): **WebMCP** (`glitchless_live_performance`, `glitchless_measure`, `glitchless_inspect_scene`, `glitchless_errors`, plus the game's own tools like `<game>_load_level`) in the user's browser right now. Tool names may carry a channel prefix (e.g. `localhost_5173-glitchless_measure`).
  If WebMCP tools are missing, ask the user to open the game, call the `_webmcp_get-token` tool and have them paste the token into the WebMCP widget. Work without it if they decline.
  For Clay Engine use a Page test with `engine: "clay"` and `command: ["clay", "test", "race.test.ts"]`. Compare the same route with the local `glitchless_playtest` tool or the playtest CLI. The recording separates startup from headless host work.
  For Unity, Godot, Unreal and GameMaker there is no WebMCP: `glitchless_playtest` with `command` (on the Glitchless MCP server on this computer; the hosted one at api.glitchless.gg has none, so there run `npx -y glitchless-playtest` in a shell, which reads the same `glitchless.playtest.json`) runs a build with its autoplay bot and compares it with a baseline (steps 5 and 8), and for one measurement, run a build with `--glitchless-measure=SECONDS` (Unity: `--glitchless-out=FILE` writes the JSON; Godot prints one line starting `{"glitchless_measure"`; Unreal takes `-glitchless-measure=SECONDS`, prints that line too and writes `-glitchless-out`), started with the game's autoplay flags if it has them. The JSON has the same fields as `glitchless_measure`. In the Unreal editor, Unreal MCP with the Glitchless Toolset adds a `Measure` tool for Play In Editor (the instrument skill sets it up); confirm with a packaged Development build, since the editor compiles shaders on first use.

## Loop

When the user asks whether the game is fun, or only a handful of people have played it (no players' sessions yet: its findings read every session, bots included), read "Is it fun so far?" below first.

1. **Rank.** Call `glitchless_triage` (24h by default). Pick the top finding, or the one the user named. Say in one line which one and why (severity × share of players affected). Findings marked `known` come last: the team has accepted them, so skip them unless the user asks. When the user says a finding is accepted and shouldn't come back in the weekly summary, offer `glitchless_mark_known` with their reason as the note. When an `error-*` finding is fixed in a release or isn't worth fixing (test devices, a driver bug), offer `glitchless_resolve_error` with their reason: it leaves triage until players hit it again in a newer version (test phones, bots and testers don't bring it back unless it was resolved with `all_sessions`). A finding with `came_back` is a resolved error that's back: say which version brought it back. An error with `no_players` (glitchless_get_error) was hit only by store test phones, bots, testers or dev builds: check it can happen on players' devices before changing code, and say so.
2. **Get the evidence.** Drill in by category:
   - performance → `glitchless_performance` with `level`: look at `hitch_context` (which gauges spike during hitches, which events precede them) and `slowest_recent_hitches[].loaf` (script attribution). Players and benchmarks say "1% lows": roughly 1000 ÷ the p99 frame time, which it gives per level (tools that average the slowest 1% of frames read a little lower).
   - memory → `glitchless_performance` `memory` + `by_level.geometries_max`.
   - stability → `glitchless_get_error` with the fingerprint: stack, `location`, breadcrumbs.
   - design → `glitchless_player_funnel` with the level and `hotspots: true` for where players die, then without it for the level's funnel (`recent_rage_inputs` says where players mashed a key).
   - one session (a crash, a rage quit, a playtest) → `glitchless_session`: a summary level by level; `level` or `types` gives its events.
   - the game's own metrics (plays, purchases, the paywall, whatever it sends with `track`) → `glitchless_events`,
     with a `funnel` for drop-off between steps; `glitchless_dashboard` shows the pages and panels this game cares about.
   - multiplayer (players say lag, rubber-banding, desync, teleporting or disconnects) → `glitchless_network`: ping,
     lag, packet loss and disconnects by level, version, platform, kind of connection and region. Then
     `glitchless_match` with a match's id: its verdict tells a whole lobby lagging at once (the server or its network)
     from one player lagging alone (their connection). Then `glitchless_servers`: the server's tick time against its
     budget by players connected and by map, and server crashes (their stacks are under `service: "<game>.server"`).
   - **a Roblox game** with Roblox's analytics connected → `glitchless_store` with `show: "vitals"` and
     `store: "roblox"`: Roblox's own crash rate and frame rate by place version and by platform next to Glitchless's,
     with a line where they disagree (a crash of the Roblox app itself, or out of memory, shows only on Roblox's side),
     and its D1, D7 and D30 retention. The Roblox SDK is anonymous, so "do players come back?" is answered by Roblox's
     retention, never by Glitchless's; `glitchless_revenue` with `source: "roblox"` has Robux, paying users and daily
     active users. Not connected: on Glitchless Cloud, tell the user they can connect with Roblox (Settings →
     Integrations → Roblox), and these numbers then come in once a day. To read them now, use Studio's MCP server
     (`open_cloud_invoke`; the instrument skill's `references/roblox.md`, section 7). Never ask for an Open Cloud API
     key: Roblox's policy forbids it.
3. **Find the code.** Use the evidence as search keys: event names from `preceding_events` (e.g. the `glitchless.track('powerup')` call site), gauge names passed to `glitchless.setContext`, the error's function/file, level data near the hotspot's x range.
4. **Reproduce and baseline.** Web: load the level / trigger the effect with the game's tools, then run `glitchless_measure` for 5–10s. Unity, Godot and Unreal: build (Unreal: a packaged Development build), then run the measure flag on the level in question. Record p95, worst frame, draw calls, render and update CPU, peak gauges, the memory delta. For errors, reproduce and confirm with `glitchless_errors` (web) or the session in `glitchless_session`.
5. **Save a playtest baseline before touching code.** Call `glitchless_playtest` with `save_as: "baseline"` (when it answers that the run is still going, call it with only `wait: true` until the result comes); on the hosted server, which has no playtests, run `npx -y glitchless-playtest --save baseline` in a shell instead, with these flags for the tool's parameters: `--command` (one line, `"godot --path ."`), `--engine`, `--studio`, `--game` for `game_url`, `--max` for `max_seconds`, `--compare` for `compare_to` and `--quick`. It ignores a flag it doesn't know, so spell them so. A Unity, Godot, Unreal or GameMaker build needs no Glitchless server. A web or Roblox run reads its sessions back from Glitchless Cloud: add `--server https://api.glitchless.gg`. It reads with the workspace key `npx -y glitchless-mcp login` saves and finds the game by its service: if `npx -y glitchless-mcp whoami` says this computer isn't signed in, run `npx -y glitchless-mcp login` first. It prints a link and a code at once and waits for the user to approve them in the browser, so run it in the background if your shell times out, and give the user the link. The game's autoplay bot plays fixed-seed runs on the current code so you can prove later that your change made nothing else worse. A web game needs the game and Glitchless server running and Playwright in the project. For Unity, Godot, Unreal and GameMaker, pass `command` (what starts the build: `["godot", "--path", "."]`, or the exported build, rebuilt first) or set it in `glitchless.playtest.json`; each run starts the build with `--autoplay --seed=N` and the SDK's measure flag, and the game's autoplay mode has to keep playing for the whole measure (the error says how to add one if it has none). For Roblox, pass `engine: "roblox"` (and `studio` with several Studios open): it plays the place open in Studio over Studio's MCP server, with the scenario's params as Workspace attributes for the game's bot. If it isn't available or can't run, say so, keep the measure JSON from step 4 as the baseline, and continue.
6. **Fix the root cause**, minimally and idiomatically:
   - many short-lived meshes → one `InstancedMesh`/`THREE.Points` or a pool; shared geometry/material; remove **and** `dispose()` when done
   - geometry growth per level load → dispose geometries/materials/textures on unload; share per-tile geometry
   - shader-compile hitches → `renderer.compileAsync(scene, camera)` during loading
   - unchecked lookups (`pool.find()` → undefined) → handle exhaustion gracefully, and apply game state (score) before anything that can throw
   - **Phaser:** objects and bodies that pile up → destroy them or recycle through a Group, one collider per group; `listeners` growing per restart → remove handlers on `shutdown` (scene events outlive a restart); `texture_upload` hitches → make textures once in the preloader; `game_loop_stopped` → the uncaught error stopped Phaser's loop for good, so make that callback fail safe
   - **Unity:** `gc` hitches → stop per-frame allocations (LINQ, string building, new lists); `object_spawn` → pool with `UnityEngine.Pool.ObjectPool`; mesh or material counts growing per level → `Destroy()` runtime meshes and materials, use `sharedMaterial`; `physics` → fewer rigidbodies, simpler colliders; `exception` → the rest of that `Update` never ran: guard the null or missing key
   - **Godot:** follow the finding's suggestion; it names Godot APIs
   - **Roblox:** follow the finding's suggestion (it names Roblox's fixes: StreamingEnabled, pooling instead of Clone and Destroy, anchoring, draw calls and shadows); a crash rate Roblox counts high on Phone or Tablet, with Glitchless seeing few crashes, is usually memory: lower texture and mesh detail, turn on StreamingEnabled, check `memory_mb` in `glitchless_session`
   - **Unreal:** `pso_compile` hitches → keep PSO precaching on, ship a bundled PSO cache (record with `-logPSO`), spawn first-use effects behind the loading screen; `-LogCmds="LogPSOHitching Verbose"` names each material; `gc` hitches → pool actors and objects instead of SpawnActor/NewObject per shot, keep short-lived data out of UObjects; `ensure` or `crash` → a UObject that is null or pending kill: test with `IsValid()`, keep it in a `UPROPERTY()`; `script` → a Blueprint read None: add an Is Valid node. With Unreal MCP connected, make Blueprint changes through it
   - **multiplayer:** a whole lobby lagging while the server's ticks go over budget → the server's simulation: find
     what grows with players (sending every object to every player instead of what each is near, physics bodies,
     per-player loops) and cut its cost per player. One kind of connection or one region lagging → players'
     connections: draw other players a little further in the past so jitter and lost packets don't show (a longer
     interpolation delay), send less per tick on mobile data, add a server near that region. Rubber-banding (a player
     snaps back) → usually the server correcting the client's prediction of its own movement: run the same movement code
     on both at the same tick, replay the inputs the server hasn't confirmed after each correction, and blend small
     corrections in instead of snapping. Shots that hit on screen but miss → lag compensation: the server checks the
     hit against where the target was when the shooter saw it. Disconnects up in a release → diff its netcode,
     timeouts and the load at a match's start (a long load can time a client out).
   - **design findings** (a jump nobody makes): propose 1–2 concrete level-data changes with the numbers, and ask the user before changing game design.
7. **Verify.** Repeat the exact reproduction and measure again (web: reload and `glitchless_measure`; Unity, Godot and Unreal: rebuild and run the measure flag). Show a before/after table. On the web, drop a breadcrumb with `glitchless_annotate` (e.g. "agent: confetti → InstancedMesh, p95 48→15ms").
8. **Playtest the change.** Where step 5 saved a baseline, rebuild an engine game's export first, then call `glitchless_playtest` with no arguments (and the same `command`), or run `npx -y glitchless-playtest` with step 5's flags, to compare every scenario against the baseline. A FAIL means the work isn't done: read the regressions and new errors, fix them, and run it again. Report the verdict and the improvements table to the user. If no playtest can run, repeat step 7's measurement on every level the change touched, and say that no playtest ran.
9. **Version it.** Bump the patch version the game reports (`version` in `Glitchless.init`; Unity's `Application.version`; Godot's `application/config/version`; Unreal's `ProjectVersion` in `DefaultGame.ini`; Roblox's place version goes up by itself on each publish) so production data from the fix is separable, and tell the user to run `glitchless_compare_versions` (or open Versions in the dashboard) once players have played the new build. In a jam room, publish the new build to the room straight after (`glitchless_jam` with `action: "publish"`), so the next round of players gets the fix.

Never claim a fix worked without a measurement and, where a playtest can run, a passing one; if you couldn't run either, say so and say what to watch in production.

## Is it fun so far? (a game only a few people have played)

Most developers ask "is my game fun?" before anyone else has played it. Glitchless measures what people did, not fun: say so once, then answer with what each person did. Findings' percentages mislead here, since a few sessions (and bots) make every rate look big.

1. **List who played.** `glitchless_session` without `session_id`, `session_type: "all"`, `hours` covering the playtest and a `limit` that takes them all. Leave out `synthetic` sessions (bots, playtests, store test phones).
2. **Ask which runs weren't playtesters, before reading anything as evidence.** Show the list briefly (device, version, day, length) and ask. The developer's own runs (debugging, checking a build) say nothing about fun, and neither do store reviewers': a build sent to TestFlight beta review or App Review is played by Apple's reviewers on their own devices, and nothing marks those sessions as theirs. Leave out what the user names. To keep their own runs out of players' numbers later, offer `glitchless_mark_known` with `player` (an anonymous game: `session`) and a note.
3. **Group by person.** One person is one player ID, which is one install: a reinstall looks like a new person. In anonymous mode (`player_id` equals the session ID; Roblox always) each session is one visit, and nothing tells whether anyone came back. On Roblox, sessions from Studio (`tester`, env `dev`) are the developer's.
4. **Read each person** (open their sessions with `session_id` for the summary):
   - Did they start playing? Time before their first level; never starting one means they were lost before play.
   - How far did they get, and how did their last sitting end: finished, failed, left mid-level, or never closed (the app put away)?
   - Did they play again in the same sitting: another round or level?
   - After a fail, did they try again, or quit within 20 seconds (`rage_quit`) or mash a key (rage inputs)? Only for games with a fail state.
   - Did they come back an hour or more later, and play longer or shorter? Needs player IDs.
   - How long did they play? Use time on levels and the median sitting, never the average: one sitting left running for hours swamps it.
   - What did they tell you? Their bug reports (`glitchless_bug_reports`).
5. **Say it in plain words.** One line per person, up to about 10; above that, group them ("6 of 14 came back"). Counts ("2 of 3"), never percentages, no fun score or verdict, and say plainly when there are too few people to call it. Name the one thing to look at first (where someone stopped, with the session ID). End with the next step: how many more people, on which build.
6. **Say what's missing**, if anything: no levels marked (mark them, so "how far" can be read); no player IDs on Unity, Godot, Unreal or the web SDKs (install mode adds them, so "came back" can be read; the instrument skill sets it); Roblox (Roblox's own retention via `glitchless_store`, once Roblox's analytics are connected and enough people play).

Once players' sessions come in, the findings and the loop above take over.
