# Glitchless technical spec (v0.1)

This is the contract between the pieces of Glitchless: the browser SDK, the intake/query API,
the dashboard, the MCP server and the demo game. If you change a shape here, change it everywhere.

## 1. Browser SDK — `glitchless`

```js
import { Glitchless } from 'glitchless';
import { instrumentThree } from 'glitchless/three';

const glitchless = Glitchless.init({
  service: 'zoomies',              // game id (required)
  version: '1.0.0',                // build version (required — powers version compare)
  env: 'dev',                      // dev | staging | prod
  intake: 'http://localhost:7777', // Glitchless API base URL, or a path on the page's own server (a Reddit post's relay, '/api/glitchless', §5g). Omit → offline/overlay-only mode
  clientToken: 'gl_pub_dev',       // public, write-only token: safe to ship inside the game
  overlay: true,                   // in-game HUD, toggle with the backtick (`) key. Default: on unless env is prod
  privacy: 'anonymous',            // default. 'install' adds a stored random player ID (retention, §4b); 'full' that, GPU/CPU detail and positions (packages/sdk/PRIVACY.md)
  sampleRate: 1,                   // 0..1 fraction of sessions that send data
  positionHz: 4,                   // player position sampling rate for heatmaps / replay (positions are on in 'full' mode)
  windowMs: 5000,                  // frame stats are summarised per window
  flushIntervalMs: 15000,          // batches go out this often, gzipped, on a window boundary
  datadog: null,                   // optional { applicationId, clientToken, site } → mirrors to Datadog RUM
  bugReports: null,                // { hotkey: 'F8', onOpen, onClose } (or true): an in-game form players send bug reports from (§2 bug_report)
  steam: null,                     // an Electron game's steamworks.js client (what steamworks.init() returned): Steam facts per session (§4c)
  properties: null,                // what holds for the session in the game's words ({ mode: 'squads', region: 'eu' }): see setProperties
  hashGroupIds: true,              // match and party IDs are hashed before they're sent; false sends them as they are
  optIn: false,                    // true: off on a device until setEnabled(true), for a game that asks the player first (§4d)
});

instrumentThree(glitchless, { renderer, scene, camera, THREE }); // THREE is optional (enables LoadingManager hooks)
```

### Game-semantic API (call these from game code)

| Call | When |
| --- | --- |
| `glitchless.levelStart(levelId, attrs?)` | a level/stage begins (also sets current level on every event). `attrs` describe the attempt (`{ mode: 'ranked', tier: 'pit_80', party_size: 3 }`), with a custom event's rules: `level_start.attrs`. `null` or `''` clears the current level (same as `clearLevel()`) |
| `glitchless.clearLevel()` | leave the current level without starting another (back in a menu, hub or open world after a dungeon's outcome); closes the current window first so frames and counts so far keep their level |
| `glitchless.levelComplete(levelId, { durationS, score })` | level beaten |
| `glitchless.levelFail(levelId, { cause })` | level failed: the player lost it (died, ran out of time) |
| `glitchless.levelAbandon(levelId)` | the player left the level before it ended: quit to the menu, restarted it, closed the game. Never a fail (§2 `level_abandon`); the SDK sends it itself when the page hides mid-level |
| `glitchless.death({ x, y, z, cause })` | player died; `cause` is a short string (`fell`, `squirrel`, …) |
| `glitchless.track(name, attrs)` | any custom design event (`bone_collected`, `powerup`) |
| `glitchless.count(name, attrs = {}, n = 1)` | a stream of events (shots, hits, kills, gold, taps): summed per 5 s window, sent as one `counts` event (below) |
| `glitchless.setProperties({ rank: 'gold' })` | what holds for the session (mode, rank tier, class, region); `null` removes a key (below) |
| `glitchless.setGroup(kind, id, attrs?)` | marks the next events as one `match`, `party` or `run`; `null` ends it, `setGroup('run')` makes a run ID and returns it (below) |
| `glitchless.setZone(name)` | where the player is in an open world (an MMO region, a metroidvania room): every event and window carries `zone` until the next call; `null` clears it. Also clears an already-ended level (`levelComplete`, `levelFail` or `levelAbandon`) |
| `glitchless.netSample({ rtt_ms, loss_pct, jitter_ms })` | about once a second while connected, from the game's own netcode (below) |
| `glitchless.disconnect({ reason })` / `glitchless.reconnect()` | the connection dropped / came back (below) |
| `glitchless.setPosition({ x, y, z })` | every frame; SDK samples at `positionHz` |
| `glitchless.setContext({ particles, entities, ... })` | numeric gauges attached to frame windows and hitches |
| `glitchless.pauseTiming(on = true)` | leave out frames no player watches, which would count as stutters (a screen the game draws slowly on purpose): frame times, hitches and frame windows stop until `pauseTiming(false)`; errors, events and counts go on. On or off, the last call winning (below) |
| `glitchless.captureMap(levelId, { axis: 'xy' \| 'xz', bounds, exclude })` | after a level is built: renders an orthographic thumbnail used as the heatmap background, with the renderer's own tone mapping and output colour space (three.js r155+), so it looks like the game. `bounds = {min:[a,b], max:[a,b]}` in world units for the two axes; `exclude` = objects to hide while capturing (player, sky dome, effects) |
| `glitchless.registerTool(name, description, inputSchema, handler)` | expose a game-specific tool to coding agents over WebMCP |
| `glitchless.error(err, attrs)` | manually report a handled error |
| `glitchless.flush()` | force send (SDK also flushes on `pagehide`) |
| `glitchless.reportBug({ note, screenshot })` | send a player's bug report from the game's own UI (`screenshot: false` sends none); resolves `{ sent, reason? }` |
| `glitchless.openBugReport()` | open the built-in bug report form (from a pause menu, say) |
| `glitchless.resetInstallId()` | forget the stored player ID (§4b), for a "reset my ID" setting: this page load keeps its ID, the next makes a new one |
| `glitchless.setEnabled(on)` | the player's "share performance data" setting (§4d): `false` stops measuring and sending at once, drops what's waiting and ends the session without a `session_end`; `true` starts a new session. Saved in `localStorage`, so it holds from the start of the next visit |
| `glitchless.isEnabled()` | whether Glitchless is on: it has an intake and the player hasn't turned it off (§4d) |

Everything else (frames, hitches, errors, device/GPU, load timing, memory, session lifecycle) is automatic.

**Frames that aren't timed.** A frame is the time from one animation frame to the next (with an engine adapter, one
engine step to the next). None is timed while the page is hidden; the first after it shows only starts the clock, and
the window closes as the page hides and again as it shows, so none spans the time hidden (a phone may freeze the
window timer meanwhile). None is timed from the window's `blur` until its `focus`, or until a press in the page (a
trusted `pointerdown` or `keydown`; not a wheel turn, which desktops send to windows behind others), since a browser
may throttle a window behind others, or a frame the player hasn't clicked into (itch.io, a Reddit post), to a frame
every half second or second while `visibilityState` stays `visible`. A page without focus as the game starts
(`document.hasFocus()` false) starts that way. A press counts whether or not the page has focus: a game in a frame
that cancels `pointerdown` or `mousedown` never gets focus from a click (Chromium). Such a page gets no `blur` when it
is covered either, so while a page is timed without focus, a run of two or more frames of 250 ms or more is
throttling: left out, and nothing is timed until focus or the next press. A blur that moves focus into a frame of the
page's own (an ad, a widget) is none; if the browser then loses focus the page hears nothing, so every window (5 s)
the SDK asks `document.hasFocus()` and stops timing when it says no (not after a press without focus, which only a
throttled run stops). A gamepad's buttons are no press, as in Godot: a game played only with a pad in a frame that
never gets focus times no frames. None is timed after `pauseTiming(true)` until `pauseTiming(false)`. Untimed frames
are in no frame window, and the window open as timing stops or starts again closes then, so the time away is in no
window's `duration_s` or `fps`. `measure()` (and `glitchless_measure` over WebMCP) still times a page without focus,
since an agent's browser is seldom the focused window, and says how many of its frames had none (`unfocused_frames`,
with a `note`); its hitches are measured against the session's typical frame, or its own until the session has one,
and its frame budget from those frames too. It times none after `pauseTiming(true)`. While frames aren't timed,
`glitchless_live_performance` says why (`not_timed_now`) and the overlay says so over its frame graph; when timing
starts again, both start from the frames after it. Of the frames timed, one of 5 s or more is left out, and so is a
run of two or more over 700 ms (throttling); one over 700 ms between normal frames is a frozen frame.

### Counters, properties, groups, zones and the network

The browser side of [docs/design/genre-coverage.md](design/genre-coverage.md) A5 to A8, with the owner's decisions
(its §7). Each SDK sends the same shapes.

**Counters** (`count`, A5). A call queues no event. The SDK keeps one entry per name and group in the current frame
window: the group is the call's string and boolean attributes (at most 4), its numbers (at most 4) are added up as
given, and `n` (1 to 1,000,000) adds to the count. `levelStart`, `setZone` and `setGroup` close the window, so counts
keep their level, zone and groups. A window holds 64 entries: past that, a new group of a name already counted goes
under the name with each of its attributes as `(other)`, and a new name is dropped, its `n` added to `dropped`. Each
window that counted anything sends:

```json
{ "type": "counts", "ts": 1760540000000, "level": "nmd_ghoa", "duration_s": 5, "dropped": 0,
  "counts": [ { "name": "kill", "attrs": { "monster": "elite" }, "n": 37, "first_ts": 1760540000412 },
              { "name": "gold", "attrs": { "source": "loot" }, "n": 52, "sums": { "amount": 1820 }, "first_ts": 1760540000100 } ] }
```

`ts` is the window's start. The SDK asks `GET {intake}/v1/health` once at start and sends counters only when its
`features` list has `"counts"`: until it answers they wait (up to 120 windows), and a server without it gets none and
a console warning, once, outside `prod`. Outside `prod` a name sent with `track()` more than 20 times a second gets one
warning that names `count()`.

**Properties** (`setProperties`, `properties` in init; A6). Sent in every privacy mode; the SDK keeps nothing between
sessions. The properties set before the first batch go in `session_start.props`; a later change is one
`{ "type": "props", "props": { "rank": "platinum", "play": null } }` a window at most, with only the keys that changed
(`null`: removed) and `ts` the last change. A call that changes nothing sends nothing. The SDK drops, with a console
warning once outside `prod`:
- keys that don't match `^[a-z][a-z0-9_]{0,31}$`, past 12 a session (removed keys count), reserved (`version`,
  `level`, `env`, `platform`, `browser`, `device_tier`, `session_type`, `privacy`, `role`, `link`, `type`, `players`,
  `sessions`, `hours`, `zone`, `match`, `party`, `run`, the Steam facts) or identifying (`name`, `username`, `user`,
  `email`, `phone`, `user_id`, `account`, `account_id`, `player_id`, `steam_id`, `epic_id`, `psn_id`, `xbox_id`, `ip`,
  `address`, `device_id`, `idfa`, `gaid`, `ad_id`, `location`, `lat`, `lon`, `city`, `birthday`, `age`, `gender`);
- values other than a string (trimmed, cut to 64 characters), a boolean or a whole number from −1,000,000 to
  1,000,000;
- strings shaped like an email address, a link (`scheme://`, `www.`), a run of 7+ digits, a phone number (`+…`,
  `(555) 123-4567`, `555-123-4567`), a UUID, 16+ hex characters, or 16+ base64 characters mixing upper case, lower
  case and digits. Bands pass (`3000-3499`, `30-39`), as do snake-case words (`summer_2026`).

**Groups** (`setGroup`, A7). `kind` is `match`, `party` or `run`. A `group` event goes out when one is set or ended
(`{ "type": "group", "kind": "match", "id": "h_5024a0627b476d00b16ae24a", "attrs": { "mode": "squads" } }`, `id: null` when it
ends), and while a group is set every event and window carries it as a field (`"match": "h_…"`, `"party"`, `"run"`).
IDs are 8 to 64 characters of `[A-Za-z0-9_.:-]`; anything else is dropped. Match and party IDs come from the game's
server and are hashed before they are sent, the same way in every Glitchless SDK, so a match's players and its server
send one ID: `"h_"` and the first 24 hex characters of SHA-1(`<service, lower case>:<id>`) (UTF-8; the game's own
service, also on its server). `hashGroupIds: false` sends them as they are. `setGroup('run')` makes `r_` and 12
characters and returns it; `setGroup('run', saved)` carries a saved run on in install and full mode, and in anonymous
mode starts a new one instead; either way its `group` event has `resumed: true`.

**Zones** (`setZone`, decision 6). Every event, frame window, position batch and hitch carries `"zone": "<name>"`
(cut to 64 characters) while one is set, as they carry `level`; none is sent while it is null. A new zone closes the
frame window. When a level has already ended (`levelComplete`, `levelFail` or `levelAbandon`), calling `setZone` also
clears `level` so open-world frames after a dungeon aren't stamped with it (or call `clearLevel()` / `levelStart(null)`
directly). There is no zone event: a zone has no start or end.

**Network** (A8). `netSample({ rtt_ms, loss_pct, jitter_ms, in_kbps?, out_kbps?, transport?, host? })` from the game's
own ping (a WebSocket has no round trip of its own; `transport` names the library, `ws`, `socket.io`, `colyseus`;
`host: true` for the player who hosts the game). Samples less than 900 ms after the last one are left out. The first
sample marks the player connected, and from then each frame window carries:

```json
"net": { "rtt": { "a": 0.05, "b": { "…": 1 }, "n": 5, "z": 0 }, "rtt_p50": 38, "rtt_p95": 61, "rtt_max": 74,
         "jitter_ms": 6, "loss_pct": 0.4, "in_kbps": 92, "out_kbps": 31, "samples": 5,
         "transport": "ws", "link": "wifi", "host": false }
```

`rtt` is a sketch at 5% (§2's sketch format). The numbers are the window's samples (means for jitter, loss and
throughput; null without samples), and a window that was connected without a sample still carries `net` with
`samples: 0`, so time connected adds up. `link` is `navigator.connection.type` read as `wifi`, `cellular` or `wired`
(Chrome on Android), else null. A window while not connected has no `net`.

`disconnect({ reason })` sends `{ "type": "disconnect", "reason", "connected_s", "rtt_p95", "loss_pct" }` with the
current window's numbers (the last window's when this one has no sample yet); `reason` is `timeout`,
`connection_lost`, `kicked`, `server_closed`, `failed_to_connect` or `other` (anything else reads as `other`). At most
20 a session. With a level open it also sends `level_abandon` with `reason: "disconnect"`, and drops a `level_fail` or
`level_abandon` the game sends for that level before reconnecting. `reconnect()` sends `{ "type": "reconnect",
"after_s" }` and opens that level again, so the player can still finish it (the server takes the abandon back, §2).

`instrumentNet(glitchless, { peer, host? })` (`glitchless/net`, and `Glitchless.instrumentNet` in the script build)
reads an `RTCPeerConnection`'s `getStats()` once a second into `netSample`: the selected candidate pair's
`currentRoundTripTime` and bytes (throughput), and the inbound RTP streams' `packetsLost`, `packetsReceived` and
`jitter` (a game on data channels only has no RTP, so its loss is null). `connectionState` going to `failed` is a
`disconnect` with `connection_lost`, coming back from it a `reconnect`, and `closed` stops it. It returns
`{ stop() }`. Addresses and candidates are never read into anything sent.

### Phaser adapter (`glitchless/phaser`)

```js
import { instrumentPhaser } from 'glitchless/phaser';
const game = new Phaser.Game(config);
instrumentPhaser(glitchless, { game, Phaser, levels: 'auto' }); // Phaser 3.60+ and Phaser 4
```

The same SDK, with Phaser's own loop as the frame clock. Differences on the wire:

| | |
| --- | --- |
| envelope | `"sdk": "glitchless-phaser/<version>"`, so findings give Phaser advice |
| `session_start` | adds `engine: { name: 'phaser', version, renderer: 'webgl' \| 'canvas' \| 'headless' }` |
| `frame_window` | one frame per Phaser step (`prestep` to `prestep`), so an fps limit or a `setTimeout` loop is measured as drawn; adds `process_ms` (scene updates, `prestep` to `poststep`); `render_ms` is `prerender` to `postrender`; `draw_calls` and `triangles` are counted on the WebGL context (the Canvas renderer's `drawCount` otherwise); `textures` is the texture manager's key count; `programs` counts WebGL programs linked; `geometries` is null; `ctx` adds `game_objects`, `particles`, `physics_bodies`, `tweens`, `listeners`, `sounds` |
| `hitch` | `causes` adds `scene_change`, `object_spawn` (50+ objects added in one step), `texture_upload`, `shader_compile` (a program linked), `script`, `render`; adds `process_ms`, `render_ms`, `objects_added`, `textures_added`, `programs_linked` |
| `level_start` | sent when a scene that reads as a level starts (`levels: 'auto'`); a scene's shutdown sets the level to null. `levels` can be an array of keys, a function, or `false` |
| `error` | adds `kind: 'asset'` (a loader `loaderror`) and `kind: 'game_loop_stopped'`: the loop stopped stepping after an uncaught error, with that error's stack. The server counts that session as crashed |

### Babylon.js adapter (`glitchless/babylon`)

```js
import { instrumentBabylon } from 'glitchless/babylon';
instrumentBabylon(glitchless, { engine, scene, BABYLON, levels: 'auto', gauges: true, gpuTime: true }); // Babylon.js 5+, WebGL or WebGPU
```

The same SDK, with Babylon's own frame loop and counters. `BABYLON` (the namespace) is optional: `captureMap` needs it.

| | |
| --- | --- |
| envelope | `"sdk": "glitchless-babylon/<version>"`, so findings give Babylon.js advice |
| `session_start` | adds `engine: { name: 'babylon', version, renderer: 'webgl' \| 'webgpu' \| 'headless' }` |
| `frame_window` | one frame per engine frame (`onBeginFrameObservable` to the next), so work Babylon does just after drawing (a shader compiled in a promise) belongs to the frame; `render_ms` is each scene's render targets to `onAfterRenderObservable`, `process_ms` the rest of the frame's CPU time (before-render observers, animations, physics, the game's render-loop code); `draw_calls` from the engine's draw-call counter, `triangles` from the scenes' active indices; `geometries` and `textures` are the scenes' counts and `programs` the compiled effects; `ctx` adds `meshes`, `active_meshes`, `materials`, `textures`, `particles`, `render_observers` |
| `hitch` | `causes` adds `shader_compile` (compiles in the frame or the second before it: with `KHR_parallel_shader_compile` the stall comes a few frames after the compile), `scene_change` (a scene created, disposed, first drawn, or a level start), `object_spawn` (50+ meshes added), `texture_upload`, `geometry_upload` (as Three.js, on WebGL), `script`, `render`; adds `process_ms`, `render_ms`, `gpu_ms`, `shaders_compiled`, `shader_compile_ms`, `meshes_added`, `materials_added`, `textures_added`, `textures_uploaded`, `buffers_uploaded` |
| `level_start` | when a scene whose `metadata.level` is set first renders, or when that name changes; disposing the scene sets the level to null. `levels` can be a function `(scene) => name` or `false`; a manual `levelStart` turns scene levels off |
| `error` | adds `kind: 'shader'` (an effect that failed to compile; `attrs.errors` holds the compiler's message), `kind: 'asset'` (a texture that failed to load), `kind: 'webgl_context_lost'` (also a lost WebGPU device) and `kind: 'game_loop_stopped'`: the render loop queued no frame after an uncaught error, with that error's stack. The server counts that session as crashed |

### PlayCanvas adapter (`glitchless/playcanvas`)

```js
import { instrumentPlayCanvas } from 'glitchless/playcanvas';
instrumentPlayCanvas(glitchless, { app, pc, levels: 'auto', gauges: true }); // the PlayCanvas engine 2.x, WebGL2 or WebGPU
```

`pc` (the namespace) is optional: `captureMap` and the engine version need it.

| | |
| --- | --- |
| envelope | `"sdk": "glitchless-playcanvas/<version>"`, so findings give PlayCanvas advice |
| `session_start` | adds `engine: { name: 'playcanvas', version, renderer: 'webgl' \| 'webgpu' \| 'headless' }` |
| `frame_window` | one frame per app tick (`frameupdate` to the next); `process_ms` is `frameupdate` to `framerender` (scripts, animation, physics), `render_ms` is `prerender` to `postrender`; `draw_calls` is the device's per-frame count, `triangles` are counted at `device.draw`; `geometries` counts vertex buffers, `textures` the device's textures, `programs` its shaders; `ctx` adds `entities`, `mesh_instances`, `materials`, `textures`, `lights` |
| `hitch` | `causes` adds `shader_compile` (a shader created in the frame or the second before it), `scene_change` (a scene loaded, or a level start), `object_spawn` (50+ render, model, sprite, element or particle components added), `texture_upload`, `geometry_upload`, `script`, `render`; adds `process_ms`, `render_ms`, `shaders_compiled`, `shader_compile_ms`, `objects_added`, `textures_added`, `buffers_added`, `textures_uploaded`, `buffers_uploaded`, `buffer_kb` |
| `level_start` | when `app.scenes.changeScene()` or `loadSceneHierarchy()` loads a scene whose name reads as a level (as Phaser's scene keys do); `changeScene()` to any other scene sets the level to null. `levels` can be an array of names, a function `(name) => name` or `false`; a manual `levelStart` turns scene levels off |
| `error` | adds `kind: 'asset'` (the asset registry's `error`), `kind: 'webgl_context_lost'` (also a lost WebGPU device) and, for a script error the debug build caught (it turns the script off), `kind: 'js'` with `attrs: { script, method, script_disabled: true }`: the same kind and message as the production build's uncaught error (with source maps uploaded, the same issue) |

### Node server SDK (`glitchless/server`)

For JavaScript game servers (design A9, decision 4): `ws`, Socket.IO, Colyseus or the game's own. Node 20+, no
dependencies.

```js
import { GlitchlessServer, instrumentWs, instrumentSocketIO, glitchlessRoom } from 'glitchless/server';

const server = GlitchlessServer.init({
  service: 'zoomies',      // the game's own service: intake files this server under "zoomies.server"
  version: '1.4.0',
  env: 'prod',
  intake: 'https://…',
  clientToken: 'gl_pub_…', // the game's client token
  tickHz: 30,              // the target tick rate: a tick over 1000 / tickHz ms is late
  maxPlayers: 100,
  region: 'eu-west',       // in the game's own words
  build: 'dedicated',      // or 'headless'
  sessionType: 'user',     // 'synthetic' for a load test
  sessionPerMatch: false,  // true: one session per match, for a server that hosts one at a time
  hashGroupIds: true,
  crashes: true,           // watch uncaught errors and send what's queued as the process dies
  crashDir: os.tmpdir() + '/glitchless', // where batches wait when they couldn't go as it died (null: nowhere)
});
setInterval(server.measureTick(update), 1000 / 30); // or server.tick(ms) around each tick
instrumentWs(server, wss);                           // a `ws` WebSocketServer
```

| Call | When |
| --- | --- |
| `server.tick(ms)` / `server.measureTick(fn)` | each simulation tick took `ms`; the wrapper times a tick function (one that returns a promise until it settles) |
| `server.setPlayers(n)` | players connected now (the helpers call it) |
| `server.playerPing(ms)` | a connected player's round trip as the server sees it (the helpers call it) |
| `server.setContext({ net_objects, in_kbps, out_kbps, … })` | gauges: those three go in their `server_window` fields, the rest in `ctx` (highest per window) |
| `server.track`, `server.count`, `server.levelStart(map, attrs)`, `levelComplete`, `levelFail`, `levelAbandon`, `server.error(err, attrs)` | as in the browser SDK; the level is the map |
| `server.setGroup(kind, id, attrs)` | the match (party, run) the server's next events belong to, hashed as the players' SDKs hash it, so both sides join up. With `sessionPerMatch`, a new match starts a new session and `setGroup('match', null)` ends it |
| `server.match(id, attrs)` | a match among several the process hosts at once: a handle with `track`, `count`, `levelStart`, `levelComplete`, `levelFail`, `error` and `end()`, whose events carry its `match`, and whose counters are its own |
| `server.close(reason = 'shutdown')` | from the game's own SIGTERM handler: sends what's queued and `session_end` |

What it sends:
- The envelope has `role: "server"`, `player_id: null`, `service` the game's own and `sdk: "glitchless-node/<version>"`.
  Intake files these batches under the companion service `<service>.server` (§6), so no player number takes in a
  server.
- `session_start` (sent at once): `session_type`, `privacy: "anonymous"`, `engine: { name: "node", version }` and
  `server: { tick_hz, max_players, build, region, host: { os, cores, memory_gb } }`. Never the host name or address.
- Every 5 s a `server_window`: `{ duration_s, ticks, tick_hz, tick: {sketch at 2%}, tick_p50, tick_p95, tick_max, late,
  players, players_max, net_objects, in_kbps, out_kbps, cpu_pct, mem_mb, rtt_p95, ctx }`. `tick_hz` is the rate
  reached, `late` the ticks over the budget (null without `tickHz`), `cpu_pct` the process's CPU as a percent of one
  core, `mem_mb` its resident memory, `rtt_p95` the players' round trips it saw. A window without ticks still goes.
  Each window that counted anything adds a `counts` event, one per match handle.
- Groups as in the browser SDK. A match handle's `end()` sends `{ "type": "group", "kind": "match", "id": null,
  "ended": "<its id>" }`, since other matches are still open. Groups still set carry over to the next session.
- A session lasts as long as the process, cut every 6 hours (`session_end.reason: "max_duration"`), or one match with
  `sessionPerMatch` (`"match_end"`).
- Errors: `server.error` is `kind: "manual"`. Uncaught errors are watched with `uncaughtExceptionMonitor`, never
  caught, so the process dies as it would without Glitchless: the error goes as `kind: "crash"` (`attrs.origin`
  `uncaughtException` or `unhandledRejection`) with the last window and `session_end` (`reason: "crash"`), sent from a
  short-lived child process because the dying one can't wait for an answer; failing that, they wait in `crashDir` and
  the next start sends them. A process that keeps going because the game listens for `uncaughtException` reports
  `kind: "exception"` (`"promise"` for a rejection). A process that exits normally sends `session_end`
  (`reason: "exit"`). Error text loses query strings and the user and password in connection strings.
- It asks `GET {intake}/v1/health` once at start and sends nothing at all until its `features` list `"server_mode"`
  (counters also need `"counts"`); a server without it gets nothing, and a warning says so once.

Helpers (they only call what the objects passed in have):

| Helper | What it reads |
| --- | --- |
| `instrumentWs(server, wss, { pingMs: 5000 })` | a `ws` `WebSocketServer`: players from `wss.clients`, server errors, a WebSocket ping of its own to each client every `pingMs` (its own payload, so a game's heartbeat pings don't mix in) for `playerPing`, and each close as a `player_left` counter |
| `instrumentSocketIO(server, io)` | a Socket.IO `Server`: players from `io.engine.clientsCount`, round trips from Engine.IO's heartbeat (the server's `ping` packet to the client's `pong`, every `pingInterval`), and each `disconnect` as a `player_left` counter |
| `glitchlessRoom(server, RoomClass)` | a Colyseus room class: `gameServer.define('battle', glitchlessRoom(server, BattleRoom))`. Each room is a `server.match(roomId, { room: roomName })`, its `setSimulationInterval` callback is the tick, its joins and leaves count players, `onDispose` ends the match, and where the room defines `onUncaughtException` its errors are the match's |

`player_left` is a counter with `reason`: `left` (a normal close, `client namespace disconnect`), `timeout` (`ping
timeout`), `connection_lost` (close code 1006, `transport close`, `transport error`), `kicked` (1008, `server
namespace disconnect`), `server_closed` (1012, `server shutting down`) or `other`.

## 2. Wire format

`POST {intake}/v1/intake?token={clientToken}` with `Content-Type: text/plain` (avoids CORS preflight; `sendBeacon` compatible).
`POST /v1/events`, a common guess, answers 404 with this address.

```json
{
  "service": "zoomies", "env": "dev", "version": "1.0.0",
  "session_id": "s_8f2c…", "player_id": "p_19ab…",
  "sdk": "glitchless-browser/0.1.0",
  "batch_id": "b_k2j4h5g6f7d8s9a0",
  "events": [ { "type": "frame_window", "ts": 1760540000000, "level": "level-2", "…": "…" } ]
}
```

Every event has `type`, `ts` (epoch ms) and `level` (current level or `null`). The server adds
`project_id` from the client token (§6); a payload can't set it. While the game has set them, every event and window
also carries `zone` (where the player is in an open world, cut to 64 characters) and `match`, `party` and `run` (its
groups, below); they are left out while unset. Intake drops a group field that isn't 8 to 64 of `[A-Za-z0-9_.:-]`.

Intake stores `service` in lower case and otherwise as sent: a game whose init says `"Zoomies"` is `zoomies`. Every
route that takes a service (queries, the live tail, dashboards, branding, backgrounds, upload links, source maps, clearing
data, deleting a report, share and claim links, store connections) matches it the same way, never trimmed, so a game is
read, and its dashboard saved, by the name its init sends, in any case. A dashboard, branding or background saved under
a name with capitals before routes matched it so moves to the lowercase name the first time the server reads its
project (§7 `legacyServices`), where nothing can be lost: one spelling has it and the lowercase name has none. Anything
else is a clash the server leaves as it is, so the lowercase one keeps showing (none, where only spellings with
capitals have one), and logs once, by project and kind. Settling a clash keeps the newer (`updated_at`, a background's
`ts`; the lowercase one on a tie or where either has no date) and deletes the rest; Glitchless Cloud does it with a
script its operator runs after reading a dry run. While a clash stands, resetting the lowercase one leaves only the
spelling with capitals, which a server started later moves in.

**`level_abandon`.** The player left a level before it ended (went to the menu, restarted, closed the game). It
is never a fail: the level funnel counts it apart (`abandons`), it is no rage quit, and a level is judged a wall only
on the sessions that played it to an end (§4). Every SDK has a call for it, and sends one itself, before
`session_end`, when the game goes to the background, closes or quits (the page hides, in the browser) with a level
started and not yet completed, failed or abandoned. A `level_fail` or `level_abandon` the game sends for that level
after the session has ended (a level torn down as the app closes) is then dropped by the SDK: the attempt already
has its outcome. A player who comes back from the background and plays on in the same session takes the abandon
back: the server drops an abandon followed by a complete, fail or death on the same level before its next
`level_start`. A game on an older SDK can send `level_fail` with the cause `abandon`.

**`batch_id`.** The batch's own ID: `b_` and 16 random characters `[a-z0-9]` (8 to 64 of `[A-Za-z0-9_.:-]` are
accepted), made when the SDK cuts the batch and sent unchanged with every retry of it. An SDK sends a batch again
whenever it never saw the answer to an earlier try: the request timed out, the game went to the background with it in
flight, or the game closed with it still saved (engine SDKs send their saved batches on the next launch, in anonymous
mode under a new session ID, so the ID is not derived from the session). Intake stores a batch ID once per project and
game for 7 days: a repeat is answered `202 {"accepted": 0, "duplicate": true}` and nothing in it is stored, counted,
forwarded or shown on the live tail again. A batch the server failed to store (whatever failed before the store had
it) is answered with an error and its ID is let go, so the retry is taken. The host's plan check comes first, and a
batch it refuses or fails on takes no ID: sent again once there is room, it is stored. While there is none, a repeat
of a batch already stored is answered as refused too, not as a duplicate; nothing is stored either way. Once the store
has it, nothing that fails after (an index, a count) lets the ID go, so a retry can't store it twice. An SDK clears a
batch as soon as any 2xx comes back.
A payload without `batch_id` (an older SDK) is stored every time it arrives. The ID names one batch, never the
player or the session: engine SDKs save it with the batch in every privacy mode (§4b).

**Collection limits.** When the workspace can't take new events, intake can answer `202
{"accepted":0,"dropped":3,"reason":"plan_limit"}`. This copy of the events is not stored. Discard the batch and
continue sending later batches so collection can resume. A positive `dropped` count means a limit was reached, even
for a repeat of a batch already stored. The reasons are `plan_limit` (play session allowance), `cap` (workspace cap),
`spike_hold` (spike protection) and `bot_limit` (synthetic sessions only). HTTP 429 is temporary. Wait the number of
seconds in `Retry-After` and retry with the same batch ID.

**Shapes intake keeps.** Every string is kept well-formed (a lone half of a surrogate pair becomes U+FFFD), and
objects lose keys named `toString` and `valueOf`, as they lose keys that start with `__`. A `level` that is neither
a string nor a number becomes `null`, and a `cause` of another kind is dropped. A `session_type` that isn't a word of at most
32 characters is dropped, so the session is a player's (a developer's own word, such as `qa`, is kept, and doesn't
count as a player's). A hitch keeps `causes` and `recent`
only as lists of words, at most 64 of 64 characters each. Intake drops a `frame_window` whose `frames` or
`duration_s` isn't a number, and a `pos` whose `pts` isn't a list (and the samples in it that aren't). The SDKs send
none of these; one that did could stop the lake's compactor for every game.

**`session_start.continued`.** A session saved in anonymous mode goes out on the next launch under a new session ID.
When its first batch, with its `session_start`, had already gone out (or the server stored it and its answer was
lost, so the resend is a duplicate), the rest would arrive with no `session_start`: no session type or device, so a
test phone's leftovers (or a crash sent on the next launch) counted as a player's session. Every engine SDK (Godot,
Unity, Unreal, GameMaker) saves each such session's `session_start` (it holds no ID) beside its batches, as
`starts: [{group, event}]` in the outbox, and sends it again first, in its own batch with a new `batch_id` (Godot,
from 0.7.2: at the head of the session's first batch, so the two are stored together or not at all), with
`continued: true`; intake keeps `continued` only when it is `true`. The launch that sends it keeps it for its own saves,
so a session cut again (the start sent, the rest saved once more) gets it again on the launch after. Install and full
mode save the session ID, so they add none. The session counts as one under its new ID, as before, now with its own
type and device, and Glitchless Cloud doesn't count it again toward the plan's play sessions.

| type | fields |
| --- | --- |
| `session_start` | `session_type` (`user`: a player; `tester`: a person on a test build, a TestFlight or development install on iOS, or a debug or sideloaded build on Android (Godot, §4b); `synthetic`: a bot, a playtest or a store's test phone; `simulated`: made-up data), `privacy` (`anonymous`, `install`, `full`), `device {browser, browser_version, os, mobile, gpu, gpu_vendor, gpu_tier, cores, memory_gb, screen:[w,h], dpr, webgl, steam_deck, distribution}`, `page {url, referrer}` (the page's origin and path, never its query string, and for a `file://` page opened from disk only `"file:"`, never the local file path; and the origin of the page that led there, or null: the browser SDK's, and a Godot web export's, a Unity WebGL build's and an Unreal web build's, §5, §5b, §5c; native builds and the other engine SDKs send null. The server keeps only the two hosts, which `$site` reads, §3b). The browser sends `steam_deck: true` only when it can tell it runs on a Steam Deck (§4b). The engine SDKs send `distribution` on iOS: `app_store`, `testflight` or `development`, and Godot on Android: `google_play`, `store`, `sideloaded` or `development` (§4b; intake drops any other value). A game that uses Steamworks adds its Steam facts to `device` (`steam_build`, `steam_branch`, `steam_hardware`…, §4c). `props`: the session's properties set before its first batch (below). Intake makes a `user` (or unset) `session_type` `synthetic` when the batch comes from one of Firebase Test Lab's published addresses (Google Play's pre-launch phones, `server/src/test-lab.js`), whatever engine sent it; the address decides only that and isn't stored |
| `frame_window` | every window (5 s; sent in batches every 15 s): `frames, fps, ft {sketch}, ft_p50, ft_p95, ft_p99, ft_max, jank` (frames > 33.3ms), `hitches` (frames > 50ms), `render_ms` (avg CPU ms inside `renderer.render`), `draw_calls, draw_calls_max, triangles, geometries, textures, programs, heap_mb, ctx {…gauges}`, `budget_ms` (from the display's refresh rate, read off the fastest frames and checked again as the session goes). A window never spans two levels: `levelStart` closes it, with the positions sampled so far. `net` (A8, §1) while the player was connected: `{rtt {sketch at 5%}, rtt_p50, rtt_p95, rtt_max, jitter_ms, loss_pct, in_kbps, out_kbps, samples, transport, link, host}` |
| `hitch` | single frame > 50ms: `duration_ms, draw_calls, triangles, ctx, recent [last 5 game events], loaf [{source, fn, ms}], causes` (`script`, `shader_compile`, `gc`, `asset_load`, `frozen`; engine SDKs also `gpu_or_os`: none of their other causes applies and what they measured inside the game, its code, physics, the renderer's CPU work and the GPU where it is timed, adds up to less than max(16 ms, 40% of the frame), so the time went to the GPU, to presenting the frame or to the OS). With `instrumentThree`, what the frame sent to the GPU, counted on the WebGL context: `causes` adds `shader_compile` (a program linked), `texture_upload` (4+ textures uploaded or re-uploaded, or a megapixel), `geometry_upload` (32+ buffers or 4 MB), `render` (`renderer.render` took 40% of the frame); adds `render_ms`, `textures_uploaded`, `texture_mpx`, `buffers_uploaded`, `buffer_kb`, `programs_linked` |
| `load` | `ts` is when the first frame was drawn; `ttff_ms` (navigation → first rendered frame; engine SDKs: process start → first frame), `assets {count, bytes, ms, slowest:[{url, ms, bytes}]}`. Engine SDKs add `first_launch`: whether this is the first launch of this game version on the device (the first after an install or an update builds the shader caches and reads files the OS hasn't cached, so it starts slower). They keep the last version that ran in a file of their own to tell; it holds no ID, the same on every device. The slow-start finding compares the two when both have 3+ sessions |
| `error` | `kind` (`js` \| `promise` \| `webgl_context_lost` \| `manual`), `message, stack, source, line, col, fn, fingerprint`. See below |
| `level_start` | `attrs` (optional): what describes the attempt (`{ tier: 'pit_80', party_size: 3, build: [...] }`), with a custom event's rules (12, strings cut to 64, lists); a level the SDK starts by itself has none |
| `level_complete` | `duration_s, score` |
| `level_fail` | `cause`. The cause `abandon` is reserved: such a fail is a `level_abandon` |
| `level_abandon` | `duration_s`, `reason` (`background`, `close`, `quit`, `pagehide`: the SDK sent it as the game went; `disconnect`: the connection dropped, A8; none when the game called it) |
| `disconnect` | the connection dropped (A8): `reason` (`timeout`, `connection_lost`, `kicked`, `server_closed`, `failed_to_connect`, `other`; intake reads anything else as `other`), `connected_s`, `rtt_p95`, `loss_pct` (the window before it). At most 20 a session |
| `reconnect` | it came back: `after_s` |
| `server_window` | a game server's window (A9, server mode): `duration_s, ticks, tick_hz` (reached), `tick {sketch at 2%}, tick_p50, tick_p95, tick_max, late` (ticks over the budget), `budget_ms?, players, players_max, net_objects, in_kbps, out_kbps, cpu_pct` (of one core), `mem_mb, rtt_p95` (players' round trips as the server saw them), `ctx`. See below |
| `death` | `x, y, z, cause` |
| `pos` | `pts: [[ts, x, y, z], …]` (batched samples) |
| `custom` | `name, attrs`. See below |
| `map` | `axis, bounds, image` (JPEG data URL, ≤ 60 KB; intake drops one over 120,000 characters), `size` (the picture's `[w, h]` in pixels; it covers `bounds` exactly). A heatmap background of one place (§3b Positions): a map with a `level` is that level's (the zone the SDKs also stamp on it doesn't count), one with only a `zone` that zone's, and one with neither the whole game's (a hub, a lobby). `bounds = {min: [a, b], max: [a, b]}` in world units on the `axis`'s two coordinates (`xz`: seen from above, the picture's left edge `min[0]`, its top edge `min[1]`; `xy`: a side view, its top edge `max[1]`). `uploaded` is the server's own: intake drops it, and only `PUT /v1/maps` makes an uploaded background |
| `session_end` | `reason` (`pagehide` \| `hidden_timeout`), `duration_s` |
| `bug_report` | `note` (typed by the player), `screenshot` (JPEG data URL, ≤ 200,000 characters; dropped when larger, keeping the note), `x, y, z`, `recent` (last game events), `frames` (the last windows' fps and p95), `device`. See below |
| `counts` | a window's counters (§1 `count`): `duration_s`, `dropped`, `counts: [{name, attrs, n, sums?, first_ts}]`. See below |
| `props` | `props: {key: value \| null}`: the session's properties that changed since the last one (null: removed). See below |
| `group` | `kind` (`match`, `party`, `run`), `id` (null: the group ended), `attrs?`, `resumed?` (a run carried on from a saved ID), `ended?` (the match a server hosting several ended). See below |

**`counts`.** One event a window for the streams a game counts rather than tracks (shots, hits, kills, gold, taps):
`ts` is the window's start, each entry a name, the words and flags it is grouped by (`attrs`, at most 4 strings or
booleans), how many (`n`), the numbers added up on the device (`sums`, at most 4) and when the first came
(`first_ts`). Intake drops an entry that breaks that shape, and the event when none is left. Each entry folds in as `n`
custom events of its name with those attributes would, its sums as those events' sums: so a counter is read by its
name everywhere an event is (a count, per hour played, a breakdown by its words, `sum`, `avg`, the `rate` of a flag),
except a distribution, since its values were added up before they were sent. A session keeps one occurrence per entry,
at `first_ts`, standing for its `n` events (§3b occurrences): a funnel step a counter reaches is reached at its first
one. Counters count as play (a rage quit, a crash with nothing played after it), and a breadcrumb shows a window's
counters once (`kill ×37, gold ×52`).

**`props`** (and `session_start.props`). What holds for the session in the game's words (§1 `setProperties`): the
mode, a rank tier, a class, the server region. Intake checks them again as the SDKs do and drops what breaks the rules:
keys of `^[a-z][a-z0-9_]{0,31}$`, at most 12, none of the built-in splits and filters (`version`, `level`, `env`,
`platform`, `browser`, `device_tier`, `session_type`, `privacy`, `role`, `link`, `type`, `players`, `sessions`,
`hours`, `zone`, `match`, `party`, `run`, the Steam facts) and none that names a person or a device (`name`, `email`,
`user_id`, `steam_id`, `ip`, `device_id`, `age`, `gender`…, §1); values a string (trimmed, cut to 64 characters), a
boolean or a whole number from −1,000,000 to 1,000,000, never shaped like an email address, a link, a phone number, a
run of 7+ digits, a UUID, 16+ hex characters or a random-looking run of base64. Each session keeps the latest value of
each key by time (`session_state.props: {key: [value, ts]}`), so it has one value per property however its events are
folded; splits, filters and findings read them (§3, §3b).

**Network** (A8). Each frame window the player was connected in carries `net` (§1). The cells add it up: a round-trip
sketch (a listen-server host's own windows left out: its round trip is zero), seconds connected, seconds over 150 ms
(each window's share of samples over it times its length: lag), loss and jitter weighted by samples, throughput, windows
per kind of connection, disconnects by reason and reconnects. A `disconnect` with a level open comes with
`level_abandon` reason `disconnect`: the attempt ends as an abandon (§4), never a fail or a rage quit, and the level
funnel counts it in `disconnects`; a player who reconnects and plays on takes it back, as one back from the background
does. Each session also keeps its disconnects (at most 20) and, per match it played, its ping per 30-second slot (the
lobby finding, §4).

**Server mode** (A9). A game's dedicated or authoritative server runs a Glitchless SDK in server mode (§1 Node server
SDK; §5, §5b, §5c, §5e): its envelope says `role: "server"`, with the game's own `service` and no player ID. Intake files
those batches under the game's companion service, `<service>.server` (§6), so everything that keys by service (cells,
session states, day rollups, players now) keeps a game's servers apart from its players and no players number takes in
a server. A server session counts as a session like any other (on Glitchless Cloud, toward the plan's sessions).
`session_start` carries `server: {tick_hz, max_players, build, region, host: {os, cores, memory_gb}}` (`region` in the
game's own words; never a host name or address); the cells add up `server_window`s (`sv`, §6), and each server session
keeps its windows per map and players connected, its memory and objects as gauges, its latest players, and its tick per
30-second slot of each match it hosts. A window is over budget when 5% or more of its ticks were late (its p95 over the
budget: `budget_ms` where the SDK sends it, else 1000 over the server's `tick_hz`). The game's dashboard, findings and
matches read the companion (§3 `servers`, §3b, §4).

**`group`.** A match (made by the game's server and shared by everyone in it), a party (until it breaks up; never a
guild or a friends list) or a run (made by the SDK, `r_` and 12 characters). Match and party IDs arrive hashed (`h_`
and 24 hex characters, §1) unless the game turned that off. Each session keeps its groups (`groups: [{kind, id, from,
to, attrs}]`, at most 32): from the first event that carried one to the last. A level start keeps its `attrs` and its
`run`, and the outcome, deaths and abandon after it belong to that attempt. Levels split by them (§3b `levels`), the
`matches` query lines a match's sessions up (§3), and a session's detail lists its groups.

**`GET /v1/health`** answers `features`, the genre additions intake folds: `counts` (counters), `props`, `groups`,
`zones`, `net` and `server_mode`. The SDKs send counters only to a server that lists `counts`, and a server-role
SDK sends nothing at all to one that doesn't list `server_mode`; an older server answers without `features`. The
hosted service also answers `build`, `{commit, code, deployed_at}`: the commit, package and time of the deploy serving
the request, so a deploy can check that its new build is the one answering. A server run from the open-source code has
no `build`. Behind its CDN the hosted service also answers `side`: `intake`, the instances that take games' events
(`/v1/intake`, `/v1/health` and `/v1/live` go there), or `prod`, the ones serving everything else. Those other paths
reached at the intake side's own address get a 404, and `/v1/health/prod` is the same answer from the `prod` side.

**`custom`.** `attrs` are the game's own words and numbers: a string (counted up to 64 characters), a boolean, a
finite number, or a **list** of them (`deck: ['hog_rider', 'fireball']`). A list counts its first 16 distinct elements
(strings cut to 64 characters) and is one of the event's 12 counted attributes; a list of objects or of lists is
stored and never counted, like an object. Each element of a list is a value the event *contains*: everywhere an event
is written (`battle_end:deck=hog_rider`, §3b) it matches an event whose list has the element, and a breakdown by the
list has a row per element. An outcome counts best as a boolean (`won: true`), a quantity as a number, and what a
match or run used as a list; what should be measured once a match or run goes on one event at its end (`match_end`,
`run_end`), since rates and distributions split by another attribute read each session's first 16 of an event (§3b).
A list holds the game's words, like any attribute: never a list of people (party members' names, friends).

**Purchases.** Every SDK follows one convention: `track('purchase', { amount: 4.99, currency: 'USD', item: 'gems_500' })`
when the store confirms it. `amount` is a number in the currency's units (4.99, not 499); `currency` is an ISO 4217
code, or `ROBUX` for a Roblox experience's developer products and passes, with the price in Robux (`amount: 99`), in
any case (stored upper-cased); `item` is what was bought. A game that also reports purchases that didn't go through
sends the same event with a word for how it ended (`result: 'done'` or `'cancelled'`) and the amount on each, and
reads its revenue from `purchase:result=done` (§3b), which a sum can split by `item` too. `sandbox: true` marks a
purchase nobody paid for (§3b). A number sent next to a `currency` is money, so other numbers (gems granted) go on an
event of their own; receipts, order IDs and payment details are never sent.

**`error`.** `fingerprint` groups occurrences into one issue: the kind, the message (numbers of 3+ digits and hex
masked) and the function of the top frame, the first frame that isn't in a `glitchless*` file. File names are left
out, so a dev server's `fx.js` and a bundle's `index-3f2a.js` group alike. `stack` is the browser's own stack
string (at most 4,000 characters; Chrome, Firefox and Safari write it differently). In a minified web build the
top frame's function is a minified name that changes from build to build; when the build's source maps are
uploaded (§3d) the server stores the original `fn`, `source`, `line` and `col` instead, with a fingerprint on the
original function, and keeps what the SDK sent as `minified: {fingerprint, fn, source, line, col}`. The SDK
doesn't change. Chrome names a method's frame `Enemy.update` where Firefox and Safari say `update`, so without source
maps an error thrown in a method is one issue in Chrome and another in the other two; most errors the browser words
itself differ in their message as well. The C# compiler numbers the functions that coroutines, lambdas and local
functions run in, and the number changes from build to build: the server groups those when it reads them (below).
Intake drops an engine error that isn't the game's: Godot's "Connection to remote host failed!" from `stream_peer_tcp.cpp`, logged for each address tried before one connects, which the Godot SDK to 0.6.0 sent
with every batch on a network without an IPv6 route (§5).

**Numbered C# functions** ([`server/src/issue-ids.js`](../server/src/issue-ids.js)). A Unity coroutine's frame is
`EnemyAI+<Attack>d__7.MoveNext`: the 7 is where `Attack` stands among its class's members, so a field or a method added
above it makes the next build's `d__8`, and the SDK's fingerprint of the same bug another one. Lambdas
(`<>c.<Start>b__3_0`, `<>c__DisplayClass3_0.<Start>b__0`, `<>c__3`1` in a generic method) and local functions
(`<Start>g__Aim|3_0`) have it too. The SDKs send the name and fingerprint as they are and the store keeps them. Whatever
reads issues (the queries of §3a, findings, boards, alerts, resolved errors) puts together the errors whose names differ
only in that number, under one ID: the fingerprint with `N` for it (`EnemyAI+<Attack>d__N.MoveNext`). So one bug is one
issue in every build, errors stored before included. What still tells errors apart:

- the second number of a pair, and a lone one: which lambda or local function of the method it is. Adding one above
  another in the same method renumbers them, and is a new issue.
- a name the game chose (`Level_3.Update`), and a fingerprint its sender worked out some other way.

Two overloads of a coroutine with one message are one issue, as two overloads of any method are: names have no
parameters.

An issue put together carries `fingerprints`, the IDs its errors came with in the range; each stored event, a session's
timeline and the exports (Datadog, OTLP) keep the SDK's. What was saved under an ID from one build goes on covering
the issue, whether or not the range has that build: each earlier ID is the same hash with a number from 0 to 499 for
`N`.

- A resolved error (§3e) stays resolved, and comes back in a later version under any number. With an entry for each of
  several builds, it is resolved while any of them says so. Its mark has `fingerprints`, those of every entry about it,
  when that isn't only the issue's own. An entry covers the numbers that have entries and those the issue had when it
  was resolved (`ids`): another number in the very version it was resolved in is another build that kept the version's
  name, as Unity's default 0.1 is until someone changes it, and brings it back. (Any other error resolved in 0.1 comes
  back only in another version, or with `any`.)
- Resolving or unresolving the issue takes the entries under earlier IDs out, for an error of the last 90 days; and so
  does marking its finding known or removing the mark. For an older one clearing by the issue's ID is refused with a
  404: each entry's own ID clears it, as the dashboard's Unresolve does. Resolving or unresolving by an ID from one
  build that has no entry is refused with a 404 that names the issue's.
- A finding marked known (§3e) under IDs from before is judged build by build, as when each was a finding of its own:
  every build's share of the sessions against that build's entry, and one of them back brings the finding back. A build
  with no entry is known when an entry accepts the error however bad it gets, and new to one "until it gets worse". An
  entry under the issue's own ID decides alone.
- An alert (§3e) counts the issue as first seen when any of its IDs was, and one sent under an earlier ID stands for it.
  An issue resolved in one build and already open under another number in the next has come back, which the lists say;
  the new_error rule claims it without a message when the version that brought it back had it, over a day before, under
  a number nobody resolved: that error had its own alert or its chance of one.
- `glitchless_get_error` and `#/errors/<fingerprint>` open the issue from any of its `fingerprints`.
- A playtest comparison (`packages/playtest`) reads both runs' errors by the same rule. The `playtest` query's errors
  keep the ID the run's build gave them, which older baselines hold, with the one for every build as `issue`.

**`bug_report`.** A player's report from inside the game. Reports are off until the game turns them on: in the
browser, `bugReports` in init options adds a hotkey (F8) and an overlay button that open a short form (a
screenshot preview, the note, Send and Cancel), and `reportBug()` sends one from the game's own UI. While the form
is open the game gets no keys, clicks, mouse or touch input (key releases still pass); `onOpen`/`onClose` let it
pause. Every SDK sends the same event:

| field | |
| --- | --- |
| `ts`, `level` | when the player opened the form (or called `reportBug`), and the level then |
| `note` | what the player typed, up to 2,000 characters. Free text: see each SDK's PRIVACY.md |
| `screenshot` | the game's view as a JPEG data URL of at most 200,000 characters. SDKs shrink it until it fits (960, 800, 640, 480, then 320 px wide, lower quality); the server drops a larger one, or one that isn't `data:image/`, and keeps the rest |
| `x, y, z` | where the player was, only when positions are on (as `death`) |
| `recent` | the last 20 game events and hitches, oldest first: `{ts, type, level}` plus whichever of `name, cause, kind, message, reason, duration_s, score, duration_ms, causes, x, y, z, attrs` the event had |
| `frames` | the last frame windows (up to 6, the one in progress last), oldest first: `{ts, level, fps, p95}` |
| `device` | the `session_start` device at the session's privacy level. Optional: without it the server shows the session's |

A report goes on a request of its own as soon as it is sent, from every session (`sampleRate` doesn't apply);
a failed send goes out with the next batch. Its id is a hash of project, service, session, `ts` and note, so a
batch sent twice stores it once.

Reports never join the events, rollups or summaries: each store keeps a small record (everything but the
screenshot) to list, and the screenshot apart, as it keeps level maps. FileStore: `reports.jsonl` and
`reports/<id>.jpg`, kept 14 days like events; another store (§7) keeps them as long as it keeps events. They are read
through the `reports` and `report` queries (§3), the Bug Reports view and `reports` panel (§3b), each session's
timeline (`{type: 'bug_report', ts, level, id, note, has_screenshot}`), a finding once a level has three in the
range (`reports-<level>`, quoting the notes), and the `glitchless_bug_reports` MCP tool. `DELETE
/v1/report?service=&id=` (the `delete` scope) removes one report and its screenshot. The live tail shows reports
without their screenshot, and exporters (Datadog, OTLP) don't send them.

`ft.sketch` is a DDSketch-style mergeable histogram of frame times (relative accuracy 2%):
`{ "a": 0.02, "b": { "<index>": count }, "n": totalCount, "z": zeroCount, "s": sum, "mn": min, "mx": max }` (ms) where
`index = ceil(log(ms) / log(gamma))`, `gamma = (1 + a) / (1 - a)`; an index of 0 is written `"0"`, never `"-0"`
(what Luau's `math.ceil` gives for a value just under 1, written as text). The server merges sketches across
sessions to compute exact-within-2% global percentiles (never average percentiles).

## 3. Query API

`GET {api}/v1/query/{name}?service=zoomies&from={ms}&to={ms}[&version=][&env=][&level=][&steam_branch=]…`
Header `x-glitchless-api-key: …` when the server has a read key configured. Every query reads only the project
its key belongs to (§6); `service` picks a game inside that project, in any case (§2). `type` keeps one session type (`user`, `tester`,
`synthetic`, `simulated`; `all`, the default, keeps every session; `session_type` is the same filter): `type=tester` finds
the TestFlight testers that players' numbers leave out, and the players and sessions the game's team marked as its own
play (§3e Testers), whose `user` sessions read as `tester` in every query, before this filter. Another type answers 400, rather than every session, and
`meta.type` says which type was kept. A session's type is its latest `session_start`'s over its whole life, so a range
that begins part way through a bot's session still counts it as a bot's; a session that sends no start is a player's.
Glitchless Cloud answers a type filter from its summaries, which keep each session's type: it reads raw events only for
hours summed before it kept types (until the game's summaries are rebuilt) and for the minutes the team's marked play
touched, behind the limits below. Past 31 days it reads each day's rollups of that type (a range with a day summed
before types reads its last 31 days and says so in `meta.note`), where a marked session counts as the type its SDK
sent (`meta.approximate` lists `testers`). Each Steam fact (§4c: `steam_branch`,
`steam_build`, `steam_hardware`, `steam_controller`, `steam_language`, `proton`, `big_picture`, `family_shared`,
`timed_trial`) is a filter too: `steam_branch=beta` keeps only the sessions that ran the beta (`meta.where` says so).
So is each session property (§2 `props`): `prop.<key>=<value>[,<value>…]` keeps the sessions with one of those
values (`prop.rank=diamond,master`; `(none)`: those without it), and `meta.where` lists it as `prop.<key>`. These read
the sessions, so over 31 days or less (Glitchless Cloud reads a longer range's last 31 days and says so in
`meta.note`).

**Shared, stopped and refused queries.** A query that arrives while the same one (same project, path and parameters)
is being worked out waits for that answer instead of running again; the answer is then kept for 4 s (a share link's
for a minute, §3c). Saving a dashboard, branding or a background, or clearing data, lets go of the answers being
worked out, so the next read is made after the change.

- **Too long:** a query has `GLITCHLESS_QUERY_DEADLINE_MS` to answer (default `25000`; `0`: no limit). Past it the
  work stops, nothing is kept, and it answers 503 `{error, reason: "deadline"}`; `error` says to ask for a shorter
  range. Work that never yields to the server (a long fold of events in one go) is stopped at its next step.
- **Busy:** a store may limit its heavy reads. Glitchless Cloud takes two reads of raw events at once in a process
  (what Steam and property filters, matches, heatmaps and paths read, a session-type filter over hours summed before
  types were kept or minutes of the team's marked play, and a session still in progress), one of them at most for one caller (a key, a person signed in to the dashboard, a share link). A query
  keeps its turn until its answer is made and the rest wait in line: one waiting on its own caller's reads waits for
  as long as it has time, one waiting on others' for 5 s. Then it answers 429 `{error, reason: "busy"}` with
  `Retry-After` (seconds): the server working as it should, so not a 5xx; `behind: "own"` when what held it up was
  the same caller's other read (an agent's parallel calls, a person's other tab), whose `error` says so. A raw read
  that only adds to an answer (recent hitches, breadcrumbs, a board's paths) waits 5 s at most, behind its own
  caller too, and is then left out, and `meta.partial` names it; that answer is not kept, not even for a share link.
  Intake never waits on any of it. Clients tell this 429 from a rate limit by its `reason`.
- **Too large:** Glitchless Cloud also limits the memory its reads of summaries hold at once in a process. A read of
  a big game's range takes a turn sized by what it will hold (most games' reads are too small to take one), a query
  keeps its turns until its answer is made, and the rest wait in line as above, then answer 429 `busy`. A query that
  holds a turn and needs another (findings read the game's servers, then the game) goes ahead of the line when it
  fits; when every query holding a turn waits for another, the latest of them answers 429 `busy` at once
  (`behind: "own"` when it was the same caller's), and so does a read that would wait for a query that is itself
  waiting, at the raw-read limit above, for a turn the first query holds. These reads also take turns by time: they
  share the process's one thread, so a second passes once for all the queries reading (each is reckoned to need the
  thread for a time that grows with what it reads), and a read, a query's next one too, starts beside others only
  when all of them would still end inside their deadlines. One that would have to wait and couldn't end in the time it
  has left behind them answers 429 `busy` at once, with `Retry-After` when they should be done (no later than the
  latest of their deadlines, and the 5 seconds a stopped query may keep its turns), rather than being stopped at its
  deadline; so does any read that comes too late to end by its deadline with the thread to itself because of the time
  other queries' reads had of it since its query began, when that time is more than the reckoning's margin and, given
  back, the read would end in time. A read that couldn't end in time even with the thread to itself from now (it needs
  more than the whole deadline, or its own query's work made it late) goes in alone however late, and beside others is
  too large (below): asking again would meet the same. A range of 31 days or less too big to read minute by minute, or
  too long to read beside others, is answered by day instead, from the days' rollups as a longer range is
  (`meta.resolution: "day"`, `meta.bucket_ms` a day, and `meta.note` says why), and so is every later read of the same
  query (those it made before stay minute by minute): an answer whose own read stayed minute by minute while its
  players' read (findings, which errors players hit) went by day says so in `meta.note`, and adds what is estimated in
  it to `meta.approximate`; what by day can't give without each session says to ask for a shorter range, not for 31
  days or less. Only the answers whose days give what their events give at day
  resolution are: the overview, performance, versions (not compared by a Steam fact or a property), findings,
  players, errors, sessions, events, a revenue source's revenue, boards and the dashboard. A start part way through a day stays its start (that
  day is read from its hours, as a last day part way through is: a range of more than 31 days instead starts at its
  first day's midnight, below); the days' rollups take turns by what they hold, as
  summaries do. Where days can't answer it (Steam and property filters and comparisons, the game's
  servers, bug reports, heatmaps, matches, store reads, sessions by ID, or a session-type filter over a day summed
  before types were kept), a read that could never fit, beside what its query already holds, or couldn't end in time
  beside others' reads, answers 422 `{error, reason: "deadline"}` at once, whose `error` says to ask for a shorter
  range: asked again it would be refused again, so it is the ask's to change, not a server fault.
- **Cut:** every read of raw events one answer makes on Glitchless Cloud draws on one total of 100,000 rows, and one
  that reaches it answers from the latest rows it read. The game's servers (A9) are read first, with half of what is
  left, and a board's paths take at most half of it, shared evenly by place, so the reads after them have rows too.
  `meta.cut` lists `{what, from, limit, under_way?}`:
  - `"events"`: the whole answer, which then covers `from` on (`meta.from` says the same), its sessions and its frame
    numbers alike. A session already going at `from` keeps the type Glitchless Cloud noted for it; one whose type
    nothing says (its start not read, in hours summed before types were kept), and with a Steam or property filter
    any one already going (those come with its start), is left out and counted in `under_way`.
  - `"session"`: a session still in progress, shown from `from` on, with the type Glitchless Cloud noted for it, or
    `null` when nothing says (its start wasn't read); a list of sessions keeps every row of those read whole.
  - `"positions"`: the samples a heatmap or a board's paths draw; `"breadcrumbs"`: the events before the sample errors.
  - `"players"`: the players' read that says which errors no player hit (they are then left unmarked, and resolved
    errors judged by every session).
  - `"servers"`: the game's servers, with `under_way` the runs already going at `from` whose type nothing says (left
    out, as above).

  Findings read players from the summaries, so their read is cut only over hours summed before types were kept. One
  that was says so in `meta.findings_from.from` (and `under_way`); when the latest rows hold no players' session at
  all, findings read every session, as for a game no player has played, and `meta.note` says why. `meta.note` says
  every cut in words.

An answer says how it was made in its `Server-Timing` header: `gate;dur=<ms>` (it waited that long for its turn at
a heavy read), `raw;desc=<rows>` (the raw events it read), `sum;desc=<MB>` (about how much memory its reads of
summaries took turns for), `size;desc=<MB>` (what a range over a week would take, reckoned from a few of its hours before
the rest is read), `mem;desc=<MB>` (compressed summaries it found in memory:
Glitchless Cloud keeps a big game's finished hours for up to five minutes, so an event that comes late to one can take
that much longer to show), `cut` (its reads stopped at the total), `partial` (a part was left out for want of a turn),
`shared` (it took the answer of a query already running),
`refused;desc=busy|deadline`.

| name | returns |
| --- | --- |
| `services` | `{services:[{service, versions[], envs[], last_seen, server?}], max_range_days}`: the longest range this store answers for the reader (the plan's retention on Glitchless Cloud; `null`: no limit). A game's servers (its companion service, A9) go under it as `server: {service, versions, envs, last_seen}`; a companion whose game sent nothing yet is listed with `server_of`. Without `service=`, queries read the game that sent last, never a companion |
| `overview` | `{kpis, series, top_errors, funnel, findings}`; with no sessions `kpis.crash_free_pct`, `error_free_pct` and `rage_quit_pct` are null, not 0; `kpis.hours_played` is the hours the game was on screen (§4); `kpis.pct_frames_over_budget` the share of frames over their own screen's budget and `kpis.frame_budgets` the share of frame windows at each budget (`{"8.33": 60, "16.67": 40}`; §4 Frame budget) |
| `performance` | `{kpis, distribution, by_level, by_gpu_tier, by_browser, by_version, by_platform, by_graphics, by_steam_branch, by_steam_build, by_display, by_zone?, hitches, memory, load, network?}`; the Steam breakdowns hold only sessions that sent the fact (§4c), and `by_graphics` only sessions with a graphics setting (`$graphics`, §3b), lowest to highest (over 31 days, from the days stored since settings were kept, at most 40 a day for each version). Every row's `pct_over_budget` (and `kpis.pct_frames_over_budget`) is the share of its frames over their own screen's budget; `kpis.frame_budget_ms` is the median window's, for reference (§4 Frame budget). `by_zone` (a game that sets zones) has a row per zone, by name, with the other rows' frame time and hitches, and its time: `seconds` played there, `share_pct` of all play, `sessions` that went there and `median_s`, their median time in it (§3b Zones); a hitch in `hitches` says its `zone` when it had one. Each `by_gpu_tier` row adds `frame_budgets`, the share of the tier's frame windows at each budget (§4 Frame budget). `by_display` has a row per screen players had, the fastest first: `{key: "120 Hz", hz, budget_ms, windows_pct, sessions, p50, p95, p99, pct_over_budget, …}`, each session under the median of its windows' budgets and `windows_pct` its rate's share of the frame windows (over 31 days, from the days stored since screens were kept). `network` (A8, a game with network data): `{kpis: {ping_p50, ping_p95, lag_pct, loss_pct, jitter_ms, connected_h, disconnects, disconnect_reasons, reconnects, disconnects_per_hour, hours, disconnect_pct}, by_level, by_version, by_platform, by_link}`, each row `{key, …the same, sessions}`. `by_prop=<key>` adds `by_prop: {key, rows: [{key: value, sessions, all_sessions, p50, p95, p99, pct_over_budget, hitches_per_min, crash_free_pct, …}]}`: frame time and hitches per value of a session property from the sessions' own frame windows, crash-free sessions from every session with it, and `network.by_prop` the same network rows per value (ping by `region`) |
| `errors` | `{issues:[{fingerprint, message, kind, location, fn, source, line, count, sessions, players, first_seen, last_seen, first_version, versions, levels, stack, sample_session, breadcrumbs, series, no_players?, resolved?, came_back?}], ts, engine}`; `series` counts an issue's occurrences in each bucket of `ts`, the errors read's own (by day when it went by day, whatever the overview's did); `breadcrumbs` are the sample session's last 6 game events up to the error, not a `session_end` at the error's own time (a crash's, sent with it); for a web build with source maps (§3d), original frames with `frames` and `minified`. an issue whose function the C# compiler numbers has `fingerprints`, the IDs its errors came with in the range (§2, numbered C# functions). An issue the game's owner resolved has `resolved` and comes last, one back since `came_back` and comes first (§3e). Unless the query reads players only, it also reads the range's players (session type `user`, on `prod` when the game has it, as findings do): an issue none of them hit has `no_players`, its sessions by kind (`synthetic`, `tester`, `simulated`, and `dev_builds` for a player's session type on another env; `{}` beyond 31 days, where IDs aren't kept), and the dashboard's agent prompt for it asks to check it can happen on players' devices first. `engine` is the SDK most of the range's sessions came from (`godot`, `unity`, `unreal`, `gamemaker`, `phaser`, `babylon`, `playcanvas` or `web`): an issue's agent prompt checks a fix over WebMCP in a browser game and with a `--glitchless-measure` run in an engine's |
| `players` | `{kpis, funnel, session_length, death_causes, rage_quits, rage_inputs, retention}`. `rage_quits`: the latest 50 rage quits, newest first (`kpis.rage_quits` counts them all). `rage_inputs`: the latest 50 rage inputs (an SDK's `rage_input`, one key mashed; `kpis.rage_inputs` counts them all), newest first, `[{session_id, version, ts, level, key, presses, x?, y?, z?}]`: `x, y, z` is where the player stood, the session's latest position sample on that level at most 5 s before it (a game that sends positions); a session stored before 2026-11-07 lists its first 16 without a place, from its custom events. `funnel: [{level, sessions, players, completed, completion_pct, attempts, deaths, deaths_per_session, fails, abandons, abandoned, avg_complete_s, p50_complete_s, p90_complete_s, death_causes, rage_quits, rage_quit_pct}]`: `abandons` counts the attempts the player left (§2 `level_abandon`), `abandoned` the sessions that left the level without completing, failing or dying on it; `p50_complete_s` and `p90_complete_s` are the median and the slowest 1 in 10 of completed attempts' `duration_s` (clear times). `retention: {status, id_sessions_pct, new_players, d1, d7, d30, cohorts:[{day, players, d1, d7, d30, returned:{d1, d7, d30}}], first_seen}` (§4): cohorts oldest first, `dN` a percentage (null until day N has ended in the range), `returned` the counts; `d1`… over all cohorts that have one. `status` is `ok`, `anonymous` (no session in the range sent a player ID: nothing to count, not zero) or `empty`; `first_seen` is `index` (the store's first-seen index) or `range` (a store without one: new on the first day in the range). `by_prop=<key>` adds `retention.by: {key, rows: [{value, new_players, d1, d7, d30}]}`: each player in the value of the first session they started on their first-seen day (31 days or less). `by=` (an attribute of the level starts, `$<property>` or a session split), `level=` and `count=runs` add `funnel_by`: the `levels` panel's answer (§3b) |
| `players_now` | `{players_now, window_s, servers_now?}`: sessions of the game that sent anything in the last two minutes (§4), whatever the range; a game with servers adds `servers_now: {servers, players}` (its companion's live sessions and the players their latest windows had connected) |
| `servers` | A game's servers (A9), from its companion service: `{servers_now, players_on_servers, kpis: {servers, crashed, crash_free_pct, budget_ms, windows, hours, tick_p50, tick_p95, over_budget_pct, late_pct, tick_hz, players, players_max, cpu_pct, mem_mb, mem_max_mb, net_objects, rtt_p95}, series: {ts, tick_p50, tick_p95, players, servers}, by_level, by_version, by_players: [{value, lo, hi, windows, over_budget_pct, late_pct}], crashes: [{…error issue, crashed_servers, matches_ended, players_dropped}], memory, climbing, sessions}`; `by_players` in tenths of the servers' `max_players`. Any other query reads the companion itself with `service=<game>.server` |
| `matches` | The range's matches (A7): `{matches:[{id, from, to, duration_s, sessions, level, attrs, outcomes:{complete, fail, abandon, disconnect}, disconnects, disconnect_reasons, ping_p50, ping_p95, lag_pct, server:{sessions, tick_p95, players_max} \| null}], total, sort}`, the most recent first, or `sort=lag` (worst ping p95 first) or `sort=disconnects`; `limit` (at most 200). `id=` gives one: `{match:{…as listed, slot_s: 30, slots:[t], sessions:[{session_id, version, platform, props, level, outcome, from_s, to_s, disconnects:[{t, reason}], ping_p50, ping_p95, slots:[{t, fps, frame_p95, ping_p50, ping_p95, loss_pct, hitches, spike?}]}], server:[{session_id, slots:[{t, tick_p95, late, players, net_objects}]}], lobby_spikes:[t], events:[{t, session_id, type, level, name, reason?}]}}`, `t` in seconds from the match's first event. A slot is a `spike` for a session whose ping was twice its own median and 50 ms over it; a lobby spike when 60% of the sessions with network data (4 or more) spiked at once (§4). Read from raw events, the game's and its servers' (§6); Glitchless Cloud reads a longer range's last 31 days |
| `heatmap` | One place (§3b Positions): `level=`, `zone=` or `all=1` (the whole game); without one, the first level, else the whole game. `{levels, zones, no_level, level, zone, axis, bounds, map, deaths:[{x,y,z,cause,version}], hotspots, density:{…}, stats}`: `levels` and `zones` are the places with a map, deaths or positions, `no_level` true when players moved or died with no level set; `level` and `zone` say which place this is (both null: the whole game); `map` is its background `{image, size, version, uploaded}` or null. A level's `stats` is its funnel row plus `no_win`, true for a game nobody wins (§4), which has runs rather than a completion rate; a zone's or the whole game's `{sessions, deaths, deaths_per_session, rage_quits, rage_quit_pct}` (sessions that sent a position or died there) |
| `sessions` | `{sessions:[…]}` ; `session?id=` → `{session, timeline, frames, positions, maps}` (its timeline includes its bug reports, and each `rage_input` there has `x, y, z` when it has a place, as in `players`). Each session has its `p50`, `p95`, `budget_ms` (its screen's: the median of its windows') and `pct_over_budget` (§4 Frame budget), and `marked_tester: true` when the game's team marked it as its own play (§3e Testers): sent as `user`, read as `tester` |
| `reports` | Players' bug reports, newest first (at most 500): `{reports:[{id, ts, session_id, level, version, env, note, position: {x, y, z} \| null, device (one line), has_screenshot}]}`. Filters: `env`, `version`, `type`, `sessions`, the Steam facts |
| `report` | One bug report: `id=` → `{report:{…as listed, sdk, recent, frames, screenshot}}` (`screenshot=0` leaves the picture out), from any time the store still keeps; `{error}` if there is none |
| `versions` | `{versions:[{version, sessions, first_seen, first_seen_ever, crash_free_pct, frame_p95, pct_frames_over_budget, frame_budgets, level_completion_pct, rage_quit_pct, errors_per_session, …, board:[…], events:{name: per_session}}], has:{frames, levels, deaths, fails, geometry}, board:[{title, unit, metric, event, per, sum?, currency?}]}`. Versions come oldest first in release order (§4), so the last two are the newest and the one before it whatever the range; `first_seen` is a version's first session start in the range, `first_seen_ever` when the store first saw it (null when it can't say). `board` holds each version's value of the stats on the game's boards (each once, in the order of the top-level `board`, §3b); `unit` is `per session` for counts and sums compared per session, `per player` for a sum per player, `%` or a metric's unit, and a sum that is money has its `currency`; a rate is `%` (and carries `rate`), an average carries `avg`, a percentile `of` and `quantile` (in the panel's `unit`), and a count or sum per hour played is `per hour`, each over the version's own hours; `has` says which built-in measures the game reports. `by=steam_branch` (or `steam_build`) compares Steam branches or builds the same way instead (§4c): each row's `version` is the branch or build, `by` names the fact; builds come in build order, branches in the order the range first saw them. `by=<property key>` compares the values of a session property (class against class), the most sessions first, each value's rates, averages, percentiles and counts per hour played from its own sessions |
| `findings` | Ranked findings with evidence — what the MCP server hands to coding agents. With `kpis=1`, the overview's `kpis` and `deployments` too, for the same range and filters (`glitchless_triage` gives them first) |
| `events` | The game's own metrics (`custom` events and counters): `{ts, sessions, hours, events:[{name, counted?, count, sessions, players, per_session, series, attrs:[{key, list?, values:[{value, count, sessions}], avg, p50?, p90?, p99?}], sums:[{attr, currency, sum, events}]}]}`. `counted: true` marks a name sent with `count()` (§2 `counts`): its numbers have sums and averages but no percentiles. `hours` is the hours played in the range (§4), to turn any count into a rate per hour. `properties: [{key, values: [{value, sessions, players}], identifier_like}]` lists the sessions' properties (§2 `props`), the top 40 values each; `identifier_like: true` marks one with more than 200 values on a day, which is an ID and splits as `(too many values)`. A list attribute says `list: true` and counts each element as a value (the events that have it, so they add up to more than `count`); a numeric one has its `p50`, `p90` and `p99` (§3b distributions). `sums` adds up each numeric attribute, per currency (null for events sent without one, §3b), the most sent first. `name=` keeps one event, `sdk=1` adds the SDKs' own; `funnel=open,paywall,buy=done` adds `funnel:[{step, sessions, pct_of_first, pct_of_previous, median_s_from_previous}]`. With `name=` (or `event=`, the same event with a filter such as `match_end:mode=ranked`) and `rate=` (`won`, or `result=win`) or `avg=` (a numeric attribute), it adds `measure`: the stat panel's answer, or with `by=` (and `min=`, `limit=`) the breakdown panel's rows; with `of=` (a numeric attribute, and optionally `by=`, `bins=`, `limit=`), `distribution`: the distribution panel's answer (§3b); with `first=1`, `first: {event, sessions, median_s, p90_s, unknown?, ended, never, never_pct}`: the seconds from sessions' start to their first such event and the ended sessions that never sent it (§3b, 31 days or less). A field that can't be read is a 400 saying what to fix |
| `dashboard` | The game's pages, in order: `{dashboard:{source, updated_at, updated_by, spec:{currency?, pages}, pages:[{id, title, icon, view, options} or {id, title, icon, panels: count}]}}`, `source` being `saved` or `auto` (§3b) |
| `board` | One board page with each panel's data: `page=` its id (default: the first board) → `{board:{page, title, source, updated_at, updated_by, spec:{panels}, panels:[…]}}`; a built-in view's id gives `{error, view}` |
| `store_reviews` | One store's reviews of the game (Steam, Google Play, the App Store), filtered, with counts by build, topic and device (§3f); `{connected: false}` without a store |
| `store_vitals` | One store's own measures of the game (Google Play's Android vitals, the App Store's hang, launch and animation metrics, Roblox's crash rate and frame rate by place version and platform with its retention, §3k) by version, next to Glitchless's, with where they disagree (§3f) |
| `store_revenue` | A game's real revenue from RevenueCat (production purchases only) by UTC day and, where RevenueCat splits it, by version, with installs (new customers), active users, MRR, active subscriptions and trials (§3h); or from its own Stripe account (`store=stripe`), with refunds, disputes, fees, net, new paying customers, by product, and by version for purchases tied to a session (§3i); or Roblox's Robux, paying users, daily active and new users and retention (`store=roblox`, §3k); next to the sessions, players, new players and purchase events Glitchless measured; `{connected: false, why}` for a game without it |

### 3b. Dashboards and boards

Every game gets a dashboard that fits it (`server/src/board.js`): its list of pages, in the order the sidebar shows
them, the first opening first. A page is a board (`panels`, below) or one of the built-in views (`view`: events,
performance, errors, players, heatmaps, sessions, versions, live, reports, servers, matches), which a game keeps, renames, reorders or drops:

```json
{ "currency": "USD", "pages": [
  { "id": "overview", "title": "Overview", "icon": "overview", "panels": [ … ] },
  { "id": "money", "title": "Paywall", "icon": "bolt", "panels": [ … ] },
  { "id": "purchases-live", "title": "Purchases, live", "view": "live", "options": { "events": ["paywall", "buy"] } },
  { "id": "errors", "title": "Errors", "view": "errors" }
] }
```

`id` (default: from the view or the title) is the page's address, `#/<id>`; `icon` is one of board, overview,
events, perf, errors, players, heatmap, sessions, versions, live, flag, bolt, play, clock, bug, money. At most 20 pages and 24
panels a board. A built-in view a dashboard leaves out still opens from links (`#/errors/<fingerprint>`,
`#/sessions/<id>`, `#/reports/<id>`). The live view takes `options.events`: names or types to show. The heatmaps view
draws one place (the `heatmap` query, §3) over its background: a game of levels alone picks a level with a row of
buttons; with zones, or players moving with no level set (a hub), one list holds the levels, the zones and Everywhere
(`#/heatmaps?level=`, `?zone=`, `?all=1`; a positions panel's More opens its own place). A session's replay draws its
samples with no level over the whole game's background, else their zone's. The reports view
(Bug Reports) lists what players sent, newest first, with each screenshot, its session's replay (opened at the
report's moment) and the events and frame rate before it.

A dashboard is saved per game: `GET /v1/dashboard?service=` needs the read scope; `PUT /v1/dashboard?service=` with
`{currency?, pages}` and `DELETE` (back to the automatic dashboard) need the `dashboard` scope. `currency` (an ISO
4217 code such as `USD`, or `ROBUX` for a Roblox game's Robux; any case, stored upper-cased) is the game's one
currency for money (below). A game without a saved one gets
the automatic dashboard, made from the data it sent in the last week: an Overview board (the stats every game has,
findings, its own events, then levels, frame time, errors and deaths only if it reports them), then Events if it
sends custom events, Performance if it sends frame times, Errors, Bug Reports if players sent bug reports, Players,
Heatmaps if it sends positions, Sessions, Versions and Live Tail. Versions are compared on the stat panels of every board.

**Branding** ([`server/src/brand.js`](../server/src/brand.js)). A game can have an accent colour, a logo and a banner
(its key art) on its boards and their share links, kept apart from the dashboard spec. `GET /v1/brand?service=` (read
scope; a share link reads its own game's) answers `{service, brand}`: null, or `{accent, logo, banner, updated_at,
updated_by}`, where `logo` and `banner` are null or `{url, type, width, height, bytes, hash}` and the banner also has
`focus` (`top`, `center` or `bottom`: the part kept in view when it is cropped to a strip). `url` names the image's
hash, so a new image gets a new address. `PUT /v1/brand?service=` with `{accent?, banner_focus?}` (`accent` is
`"#rrggbb"` or null), `PUT /v1/brand/logo?service=` and `PUT /v1/brand/banner?service=` with the image itself as the
body, and `DELETE` on each (on `/v1/brand`: all of it) need the `dashboard` scope (on Glitchless Cloud: Owners,
Admins and Developers). An image is checked by its content, never its name or declared type: PNG, JPEG or WebP only,
never SVG or HTML (415); a logo is at most 100 KB and 1024 × 1024 pixels, a banner 300 KB and 4096 × 2048 (413, 400).
The dashboard fits a logo inside 256 px and crops a banner to 1600 × 400 around its focus, in the browser, as WebP.
`GET /v1/brand/logo` and `/v1/brand/banner` answer the image with its own type, `X-Content-Type-Options: nosniff`,
`Content-Security-Policy: default-src 'none'; sandbox` and, at its current hash, `Cache-Control: private,
max-age=31536000, immutable` (`no-cache` at another). The dashboard shows the banner behind the board's title with a
dark scrim, so the title reads on any picture in either theme (a short strip on a phone), the logo by the game's name,
and the accent on links, the selected page, stats, the map's installs and the main chart series (not when it is close
to one of the other series' colours), darkened or lightened in each theme to 3:1 on a panel (4.5:1 for links). Agents
set the accent, the logo and the banner with `glitchless_set_dashboard`'s `accent`, `logo` and `banner` (a file on its
computer, which the local MCP server reads and the hosted one answers with an upload link, below; or base64; the banner
with its `focus`) and see the brand in `glitchless_dashboard`; people do the same in Edit pages → Look.

| panel `type` | fields | shows |
| --- | --- | --- |
| `stat` | `metric` (sessions, players, avg_session_s, median_session_s, crash_free_pct, error_free_pct, frame_p95, avg_fps, hitches_per_min, errors, deaths, rage_quit_pct, players_now, hours_played, runs, ping_p50, ping_p95, loss_pct, disconnects_per_hour, disconnect_pct, servers_now, server_tick_p95, server_crash_free_pct, players_per_server, and with `zone` zone_time_pct, zone_median_s) or `event`, optional `per`, optional `sum` (with `devex`), or `rate` (with `expect`), `avg`, or `of` with `quantile` (and `unit`); or `first` (an event, with `quantile`) or `never` (an event) | one number; `event` per another event is a percentage; per `$players` or `$sessions`, the share of them that sent the event (conversion). With `sum`, the attribute added up (revenue), per `$players` or `$sessions` divided by them (revenue per player). Per `$hours`, a count or sum per hour played (below); the `deaths` and `errors` metrics take it too. `rate` and `avg`, the event's rate (with its interval) or average (below); `of` with `quantile`, one percentile of a numeric attribute (the median match, below). `players_now` is the sessions playing now, whatever the range, and is left out of version comparisons. `first`, the median seconds from a session's start to its first such event; `never`, the share of ended sessions that never sent it (below). `devex` on a Robux sum, an estimate in dollars (below). `zone_time_pct` is one zone's share of play time and `zone_median_s` the median time in it of the sessions that went there (Zones, below) |
| `series` | `event`, optional `by`, `limit`, `sum` (with `devex`), `rate` or `avg`, `per` (`$hours`) | the event's count (or its `sum`, rate or average) over time, split by an attribute's top values; `by` can also be `$version`, `$level`, or the sessions' `$platform`, `$browser`, `$device_tier`, `$link` or `$graphics` (below; counts only) |
| `breakdown` | `event`, `by`, `limit`, `order`, `sum` (with `devex`), or `rate` or `avg` with `min` and `expect`; `per` (`$hours`) | the attribute's values with counts and sessions, or with each value's `sum`, largest first (revenue by item; of a filtered event too: completed purchases by item, below), each value's rate or average (below), or each row per hour played; `order` `count` (the most first) or `value` (the values' own order: streak day 1, 2 … 10), before the top `limit` rows are taken; `by` can also be a Steam fact of the sessions that sent the event (`$steam_branch`, `$steam_build`, `$steam_hardware`…, §4c), with `(none)` for sessions without it, or the sessions' `$platform`, `$browser`, `$device_tier`, `$link` or `$graphics` (below). By a list attribute, a row per element (below). By `$zone` without an `event`, the time played in each zone (Zones, below) |
| `distribution` | `event`, `of`, optional `by`, `limit` (rows, at most 8, default 5), `bins` (bars, 2 to 40, default 20), `unit` | how a numeric attribute spreads: percentiles and a histogram, and with `by` a row per value (below) |
| `funnel` | `steps` | sessions through the steps, in order |
| `levels` | `label`, `by`, `level`, `count` | starts, completion, fails, deaths, disconnects and times per level (the median clear time and the slowest 1 in 10, from completed attempts); columns only for what the game reports. `by` splits each level's attempts: an attribute of their `level_start` (`tier`; a list counts under each element), a session property (`$class`) or a session split; `level` keeps one level's rows; `count: "runs"` counts each run once at each level it reached (below) |
| `frame_time`, `errors`, `deaths`, `events` | `by` (`$zone` or `$level`) and `limit` (frame_time), `limit` (errors), `by` and `level` (deaths, as on `levels`) | frame-time p50/p95 over time, or with `by` a row per zone or level (Zones, below); top errors, deaths by level and cause (with `by`, per level and value), every custom event |
| `findings` | `limit` | the ranked findings |
| `sessions` | `sent`, `limit` | recent sessions, or only those that sent an event, each opening its replay |
| `store_reviews`, `store_vitals`, `store_players`, `store_sales` | `store` | for a game connected to a store (Steam, Google Play, the App Store, Roblox, itch.io, the Microsoft Store, §3f, §3k, §3l, §3m): reviews over time and by build with what was measured on each, the store's vitals by version next to Glitchless's, players online next to the sessions measured, units, returns and wishlists by day (itch.io: page views, browser plays measured there, downloads and purchases; the Microsoft Store: acquisitions and add-ons) |
| `store_score` | `store` | a store's rating (§3f): the average stars of the written reviews synced in the window and how many, next to the store's own rating where it has one (the App Store's, from Apple's lookup; Steam's summary; the Microsoft Store's ratings in the window); Google Play's is the synced reviews' average, and says so |
| `store_revenue` | `measure`, `store`, `show` | for a game connected to RevenueCat (§3h) or Stripe (§3i): its revenue in the window, revenue per player measured, installs or active users next to Glitchless's new players and players, MRR, active subscriptions or trials, revenue per day, installs and active users per day, revenue by version next to what Glitchless measured, installs and revenue by country on a world map with a ranked list (`by_country`; `show` installs or revenue first), or revenue by store next to the sessions on its platform (`by_store`); Stripe's refunds, new paying customers, revenue by product (§3i; no installs, MRR, subscriptions, trials or stores); Roblox's Robux, new users (`installs`), daily active users (`active_users`) and `retention` (D1, D7, D30 by cohort day, §3k) |
| `reports` | `limit` | the latest bug reports players sent, each opening its report |
| `net` | `show` (`ping`, `loss` or `disconnects`; default `ping`), `by`, `limit` | network quality (A8, below): ping p50 and p95 over time with the share of connected play over 150 ms; loss and jitter; or disconnects per hour played by reason. With `by` (`$version`, `$level`, `$zone`, a session split such as `$link` or `$platform`, or a property such as `$region`) a row per value |
| `servers` | `show` (`ticks`, `players` or `crashes`; default `ticks`), `by` (`players`, `$level`, `$version`), `limit` | a game's servers (A9, from its companion service): tick time against its budget over time and by players connected (in tenths of capacity), map or version; players connected; or server crashes with the matches and players each ended |
| `retention` | `limit` (days, 1 to 90; default 14), `by` (a session property) | D1, D7 and D30 by first-seen day (§4), the latest days; with `by` (`$spender`), each value's too (`by: {key, rows: [{value, new_players, d1, d7, d30}]}`, 31 days or less); a game that sends no player IDs gets `anonymous: true` and a line on turning install mode on |
| `versions` | `by` | the board's own stat panels, version by version in release order (§4; rows `{version, sessions, first_seen, first_seen_ever, values}`); with `by` `$steam_branch` or `$steam_build`, Steam branch by branch (the beta against `public`) or build by build; with `by` a session property (`$class`), value by value |
| `live` | `events` | events as they arrive, optionally only these names or types |
| `positions` | `level` or `zone` (or neither: the whole game), `show` (`deaths`, `path` or `both`; default `deaths`), `bin` | where players died in one place, and where they went, as counts per bin over its background (below) |
| `table` | `event`, `columns`, `group_by`, `sort`, `of`, `limit` | one event's events one by one, each a row of its attributes (and its time, version, platform, level or session), under one header per value of `group_by` with that group's events, sessions and the lowest, average and highest `of`; rows in `sort` order, at most `limit` a group (below) |

A board page can carry `where`: session properties (§2 `props`) its sessions must have, a value or a list of up to 20
each (`"where": { "$rank": ["diamond", "master", "grandmaster"] }`, at most 4 properties). Every panel on the page reads
only those sessions, as the query filter `prop.<key>=` does (§3), and the page's answer says so in `meta.where`.

Every panel takes `title`, `note` and `size` (`s`, `m` or `l`). An event is written like a funnel step: `name`,
`name=value` (any attribute) or `name:key=value`. A list attribute matches when it has the value, and `name:key=a+b`
when it has all of the values (up to 8; "contains all of": any pair or trio of cards, read from the occurrences,
below; in a query string, write the `+` as `%2B`). A panel with no data in the window says why instead of showing
zeros (the first sentence of a long reason; the rest behind the info icon).

The dashboard (`apps/dashboard/src/pages/Board.jsx`) shows each panel's title, its number or chart and at most one
short line (what it adds up to: "323 sessions", "93 transactions on RevenueCat"). The `note`, what the numbers are and
how they were counted, the store's or revenue source's `notes` and anything left out of a sum sit behind an info icon
next to the title, which opens on hover, on keyboard focus and on a tap. The board query and the CSV carry all of it.
A panel's CSV button shows while the panel is pointed at or has focus (always, on a touch screen). `s` is a quarter
of the row, `m` half and `l` all of it; on a board narrower than 840 px stats go two to a row and the rest full width,
and under 520 px (a phone) every panel is full width. Panels keep their order and are packed: each goes at the highest
place it fits that isn't above the panel before it (nor to its left at about the same height), so a short panel
doesn't stretch to the tallest beside it and the next ones fill in under it; panels side by side whose heights are
within about 36 px are made the same height. Share links lay boards out the same way. The dashboard is light or dark: the viewer
picks System, Light or Dark at the foot of the side navigation (kept in the browser, `glitchless.theme`), and a share
link always follows the viewer's system.

**Levels by attempt** (`server/src/levels.js`). A level start keeps its attributes (§2 `level_start.attrs`), and the
outcome, deaths and abandon after it belong to that attempt. With `by`, the `levels` panel's rows are per level and
value (`{level, value, sessions, players, completed, completion_pct, attempts, deaths, fails, abandons, abandoned,
disconnects, avg_complete_s, p50_complete_s, p90_complete_s, death_causes, rage_quits}`): clears and wipes by
difficulty, by group size, by class. An attempt without the attribute is `(none)`. `count: "runs"` adds `runs`: the
run IDs (§2 `group`) that started each level, each once however many sessions it spanned (a roguelite's runs that reach
each biome); a start without a run counts as its session's. The stat metric `runs` counts every run in the range. Over
31 days or less from the sessions; past that, day rollups keep each level's funnel by the first 3 attributes of its
starts (20 values each a day, the rest `(other)`, named in `meta.approximate`), and a split by anything else says it
needs 31 days or less.

**Network** (`server/src/network.js`, A8). The `net` panel answers `{show, ts, kpis, …}` with, for `ping`, `p50`, `p95`
and `lag_pct` per bucket (`lag_ms`: 150); for `loss`, `loss_pct` and `jitter_ms` per bucket; for `disconnects`,
`reasons: [{reason, count, per_hour}]` and `disconnects` per bucket; and with `by`, `rows: [{value, ping_p50, ping_p95,
lag_pct, loss_pct, jitter_ms, connected_h, disconnects, disconnect_reasons, disconnects_per_hour, hours,
disconnect_pct, sessions?}]`. By `$version`, `$level` or `$zone` from the cells (any range); by a session split or a
property from the sessions' own windows (31 days or less). `$link` splits sessions by the kind of connection they played
most of their connected time on: `Wi-Fi`, `Mobile data`, `Wired` or `Unknown connection`. The metrics `ping_p50`,
`ping_p95` (ms), `loss_pct`, `disconnects_per_hour` and `disconnect_pct` (the level attempts a disconnect ended; a game
without levels: the connected sessions that dropped) work on stat panels and version by version.

**Servers** (`server/src/servers.js`, A9). The stat metrics `servers_now` (live: the game's servers that sent anything in
the last two minutes, with `players` connected to them), `server_tick_p95` (with `budget_ms`), `server_crash_free_pct`
and `players_per_server` (the average connected per server window), and the `servers` panel, read the game's companion
service; they stay out of version comparisons. The built-in Servers view (`view: "servers"`; in the automatic dashboard
for a game whose servers sent data) shows the `servers` query (§3): tick time by map and by players connected, crashes
with their stacks and the matches they ended, versions, and long-running servers whose memory or objects climb. The
Matches view (`view: "matches"`; automatic for a game that sends groups) lists the range's matches (§3 `matches`), the
worst by lag or disconnects on request, each opening its match page (`#/matches/<id>`): every session's frame time and
ping slot by slot from the match's start, the server's ticks under them, outcomes and disconnects, and the slots where
the whole lobby lagged.

**Zones** (decision 6, [`server/src/zones.js`](../server/src/zones.js)). `$zone` splits series and breakdowns (counts,
sums, rates, per hour played) and distributions the way `$level` does: the cells are kept per zone as well as per level
(only for games that set one), so zones are exact over any range.

Time in a zone is played time: the `duration_s` of the frame windows drawn there, as hours played count it (§4), not
the time between events. A frame window never spans two zones, none is drawn while the game is in the background or
unfocused, and every SDK sends one with its duration; events have no end, come unevenly, and the time after the last
one in a zone is unknown. So a zone's `seconds` and `share_pct` (of all play time) come from the cells and are exact
over any range. Each session keeps its own seconds per zone (32 zones; past that the rest under `(other)`), so
`sessions` (the sessions that drew frames in the zone), `sessions_pct` (of the sessions that drew any), `players` (null
for a game that sends no player IDs) and `median_s` (the median time in the zone of those sessions) come from the
sessions over 31 days or less, and past that from the day rollups (64 zones per version a day; their medians and
players are estimated past 512 values, `meta.approximate` `zone_time`, §7). Time outside every zone is the row
`(none)`, so the shares add up to all play time; it has its time only (its sessions, players and median are null).

- A breakdown by `$zone` without an `event` answers `{counts: "time", total (seconds played), sessions, rows: [{value,
  seconds, share_pct, sessions, sessions_pct, players, median_s}], more}`, most time first (`limit`, default 10, at most
  20). It takes no `sum`, `rate`, `avg` or `per`.
- A stat with `metric` `zone_time_pct` or `zone_median_s` names its `zone` (as the game passes it to `setZone`):
  `{value, unit, sessions, …}`; a versions panel compares it version by version.
- A `frame_time` panel with `by` `$zone` or `$level` answers `{by, rows: [{value, frames, seconds, share_pct, p50, p95,
  p99, pct_over_budget, hitches, hitches_per_min, sessions}], more, kpis}`, most played first (`limit`, default 10, at
  most 20); frames outside every zone, or outside every level, are `(none)`.
- The `performance` query's `by_zone` carries each zone's time next to its frame time and hitches (§3); the
  Performance view shows them in its By zone table (most played first), and the automatic board adds the breakdown by `$zone` for a game that
  sets zones.

**By a session property** (`server/src/properties.js`). `by: "$<key>"` works wherever `$platform` does: series and
breakdowns (counts, rates and averages, per hour played), distributions, `retention` and `versions`. Each session is
its value of the property (the latest it set, §2), `(none)` without one. A split shows the top 40 values and the rest
as `(other)`; a property with more than 200 values on one day is an ID, not a property, and every value reads as `(too
many values)` (the events query marks it `identifier_like`). Nothing is kept per property ahead of time: a split reads
the sessions, so over 31 days or less, as the platform split does.

**By platform, browser, device tier, connection, graphics setting and site** (`sessionsBy` and `SESSION_SPLITS` in
`server/src/analytics.js`). `by` on a breakdown or a series can split the sessions themselves, each by its
`session_start.device` (and its network or properties, below), in plain words:

| `by` | each session's | values |
| --- | --- | --- |
| `$platform` | platform, as the Performance view's (`platformOf`) | Valve's hardware whatever the OS (`Steam Deck`, `Steam Machine`, `Steam Frame`), a console that says which one it is (`Xbox`, `PlayStation`: the Roblox SDK's `device.console`), else the OS as the SDKs name it: `Windows`, `macOS`, `Linux`, `iOS`, `Android`, `SteamOS`, `ChromeOS`, `Web` (an engine's web build)…; other spellings of these (`Mac`, `OSX`, `X11`, `HTML5`) read as them; `unknown` without one |
| `$browser` | browser (`device.browser`, the Performance view's `by_browser`) | the browser SDK's `Chrome`, `Safari`, `Firefox`, `Edge`, `Opera`, `Other`, which a Unity web build (§5b) and a Godot web export (§5) send too. Each is read from the browser's own name in the user agent, not the first name there (Edge and Opera also say `Chrome/`, and every iOS browser `Safari/`), with that browser's major version: Edge on Android and iOS is `Edge`, Firefox on iOS `Firefox`, Chrome on iOS `Chrome`, and other Chromium browsers (Samsung Internet, Brave, Vivaldi, Android's web view) are `Chrome` with Chromium's version (`parseUserAgent` in `packages/sdk/src/device.js`). The browser SDK up to 0.7.0 read the first name instead (0.7.1 reads each browser's own), so its sessions name desktop Edge and Opera `Chrome`, and Firefox on iOS `Safari` (with WebKit's version). The engine SDKs send their engine there otherwise, so their sessions are `Godot app`, `Unity app`, `Unreal app`, `GameMaker app`, or `<engine> web build` when the OS is the web (its browser unknown) |
| `$device_tier` | GPU tier (`device.gpu_tier`, the Performance view's tiers) | `High-end GPU`, `Mid-range GPU`, `Low-end GPU`, `Software rendering (no GPU)`, `Unknown GPU`, in that order (other splits: most first) |
| `$graphics` | graphics setting (`graphicsOf`, the Performance view's `by_graphics`) | the session's `graphics` property when the game sets one, in its own words (any engine: `low`, `high`, `ultra`), else what the SDK read itself: Roblox's Graphics Quality (`device.quality`, §5), `Automatic` or `1` to `10`; `(none)` without either. In order: `Automatic`, then numbers low to high, then the usual preset words low to high (`lowest`, `very low`, `low`, `medium`, `normal`, `high`, `very high`, `ultra`, `epic`, `cinematic`, `max`), then other words (most first), then `(none)`. The property comes first so a game that names its presets keeps them; `prop.graphics=` filters read the property only |
| `$site` | where a web game was played (`siteOf`, `server/src/sites.js`), from `session_start.page`, of which a session keeps only the page's host and its referrer's host | a site the table names, by the hosts its game frames are served from, then by the page that led there: `itch.io` (a frame on `*.itch.zone`, such as `html-classic.itch.zone`, or a page on or reached from `*.itch.io`), `CrazyGames` (`*.crazygames.com`), `OpenGame` (a game's frame on `*.opengame.gg`, a private preview's too, or a page reached from `*.opengame.io`), and `Poki`, `Newgrounds` and `GX.games` by their own addresses as the referrer only (`poki.com`, `newgrounds.com`, `gx.games`: the hosts their frames are served from weren't confirmed), and `Reddit` (a post's web view on `*.devvit.net`, or a page reached from `*.reddit.com`, §5g). Else `localhost` for the developer's own machine or network (`localhost`, `*.localhost`, `*.local`, loopback and private addresses, a page opened from a file), else the page's own host without `www.` (`mygame.com`); `(none)` for a session with no page: a native build, and a web build from an engine SDK that sends none (GameMaker's, and Godot's, Unity's and Unreal's before they sent their page), except in a Reddit post, where the relay's `subreddit` property says `Reddit`. A `site` property the game sets comes first, in its own words (as `graphics` does). Sessions stored before pages were kept are `(none)`. A site is a row in `SITES`; a game check's report names the same sites from its own table (`glitchless-playtest`'s `siteOf`), and a test fails when the two differ |

With an `event`, a split counts that event from each group's sessions (a breakdown's rows: `{value, count, sessions,
players}`; `players` is null when the game sends no player IDs), and a series places each session's events where the
session kept their time: a session keeps the first 16 of an event (above), so the rest of a session that sent more are
spread evenly over the minutes it played after the 16th, and the panel's `spread` says how many. Without an `event`, a
breakdown counts the sessions in each group and their players (`counts: "sessions"`; `total`, and `players`, each
player once, with player IDs), and a series the sessions playing in each time bucket. Either answers `split`: what
the groups are, in words (`platform`, `browser`, `device tier`, `connection`, `graphics quality`, `site`). Counts only: a `sum` can't be split this way (sums are
kept per minute, not per session; for money by store, `store_revenue` `by_store`). Read from the sessions, so over 31
days or less; a longer range says so.

```json
[ { "type": "breakdown", "by": "$platform", "title": "Players by platform" },
  { "type": "breakdown", "event": "purchase", "by": "$platform", "title": "Purchases: iOS vs Android" },
  { "type": "breakdown", "by": "$browser", "title": "Which browsers they play in" },
  { "type": "series", "event": "play", "by": "$device_tier", "title": "Plays, by GPU tier" },
  { "type": "breakdown", "by": "$graphics", "title": "Graphics settings players pick" } ]
```

**Positions** (`levelPositions` in `server/src/analytics.js`, places in `server/src/places.js`). A `positions` panel
shows one place: a `level`, a `zone` (what the game passes to `setZone`), or with neither the whole game, every
position and death in the window with or without a level, for a game whose players move about with no level set (a
hub, a lobby: no pretend level needed, so none shows up in the levels funnel). Samples and deaths are in a place when
they carry its level or zone (§2 Zones). It answers

```json
{ "level": "cave", "axis": "xy", "bounds": { "min": [0, 0], "max": [300, 20] }, "bin": 2,
  "background": { "url": "/v1/maps/image?service=dead-reckoning&id=3f2a9c0d1e4b5a67", "id": "3f2a9c0d1e4b5a67",
                  "size": [1024, 68], "uploaded": false },
  "deaths": [[101, 13, 6], [137, 13, 4]], "total": 10, "truncated": false,
  "path": { "bin": 5, "cells": [[2.5, 7.5, 2], …], "samples": 60, "truncated": false } }
```

with `zone` in place of `level` for a zone, and neither for the whole game.

`a` and `b` are world coordinates on the level's plane: `axis` is the captured map's, else `xz` (top-down) once
positions or deaths leave z = 0, else `xy` (a side view; side-scrollers send z ≈ 0), as the Heatmaps view decides.
Each row of `deaths` is a bin's centre and how many deaths fell in it, the busiest first, at most 2,000 (`truncated`
says if more were left out); `total` is every death placed on the level (deaths sent without x and y can't be).
Bins are squares `bin` world units wide on a fixed grid, so a bin stays where it is as players come and go; without
`bin` it is 1, 2 or 5 times a power of ten near a hundredth of the level, and changes as the level fills in. With
`show` `path` or `both`, `path` counts position samples (`setPosition`) the same way on a coarser grid (about 64
bins across, never finer than `bin`); `show: "path"` leaves `deaths`, `total` and `truncated` out. `bounds` are the
captured map's, else the data's rounded out to whole bins. Nothing in the answer names a session, player, version
or time. A place with nothing to place says why (`{empty: true, why}`), and `unplaced`
counts its deaths that came without x and y, so a game that sends no positions reads apart from a place nobody died
in. Stores that keep summaries read the paths
apart, for the places a board draws paths of (Glitchless Cloud: the last 31 days of a longer range, which
`meta.note` says).

The place's map (§2 `map`) gives the plane and bounds, and `background` says where its picture is: never the picture
itself, so a game polling the panel downloads nothing more, and the dashboard fetches it once. A place draws its own
map: an uploaded background first, else the capture from the range's version, else the newest capture. A zone
without one draws the whole game's the same way (a zone is an area of the same world, so its positions land where
they are on the whole picture); a level never borrows, having a world of its own. No map, no `background`.

**Backgrounds** ([`server/src/maps.js`](../server/src/maps.js)). A picture of a level, a zone or the whole game and the
world bounds its edges stand for, with no SDK code, so a hub's paths read as the room they crossed. An agent uploads
one with `glitchless_set_dashboard`'s `background` (a file on its computer, which the local MCP server reads and the
hosted one answers with an upload link, below; or base64; it can be sent alone), and `glitchless_dashboard` lists a
game's backgrounds, or with:

| Route | Scope | |
| --- | --- | --- |
| `PUT /v1/maps?service=&level= or &zone=&axis=&min=a,b&max=a,b` | `dashboard` | the body is the picture: PNG, JPEG or WebP, checked by its content (never SVG or HTML: 415), at most 256 KB (413: a JPEG about 1024 pixels across fits) and 4096 × 4096 pixels. Neither `level` nor `zone`: the whole game; both: 400. `axis` `xz` (default, seen from above) or `xy` (a side view); `min` and `max` the smallest and largest world coordinates the picture covers on the axis's two coordinates (§2 `map`). Kept as a `map` event with `uploaded: true` and no version, until it is replaced or deleted or the game's data is cleared (no retention). → 201 `{service, map}` |
| `GET /v1/maps?service=` | `read` | `{service, maps:[{level?, zone?, axis, bounds, size, uploaded, version, ts, id, url}]}`: every map, captured and uploaded, without its picture |
| `DELETE /v1/maps?service=&level= or &zone=` | `dashboard` | removes the place's uploaded background (its capture, if any, shows again); 404 without one |
| `GET /v1/maps/image?service=&id=` | `read` | one picture at its address: `id` is the first 16 hex characters of the SHA-256 of its data URL, so a new picture gets a new address. Its own type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, max-age=31536000, immutable`. A share link's reader too, for the places its board's positions panels draw (§3c) |

A server whose store has no `putMap` answers `PUT` and `DELETE` with 501. On Glitchless Cloud the routes take a
secret key (`gl_sk_…`, or a workspace key, `gl_ws_…`, with the dashboard scope) or a member's session (Owners,
Admins and Developers), like the dashboard's.

**Upload links** ([`server/src/upload-links.js`](../server/src/upload-links.js)). An agent on the hosted MCP server
can't send a file in its tool call (the server can't read the agent's computer, and a banner in base64 is about a
quarter of a million characters), and an app connected over OAuth has no key to upload with. So
`glitchless_set_dashboard` answers a `logo`, `banner` or `background` given as a `file` there (or with `upload: true`,
on any server) with an upload link: a short-lived address for one picture, which the agent sends with one
`curl -X PUT --data-binary @<file> '<link>'` and no key. The picture is checked as its slot's own route checks it and
saved as that route saves it, by the client that made the link (`updated_by`).

| Route | Scope | |
| --- | --- | --- |
| `POST /v1/uploads?service=&slot=` | `dashboard` | `slot` is `logo`, `banner` or `background`; a background also takes its place, `axis`, `min` and `max` as `PUT /v1/maps` does, checked now (400). → 201 `{upload: {url, path, service, slot, level?, zone?, axis?, min?, max?, expires_at, expires_in_s, max_bytes, max_width, max_height, types, curl}}`: `url` is `<origin>/v1/uploads/gl_up_<43 characters>`. A game makes at most 30 an hour (429). A server whose store keeps no branding or backgrounds answers 501 for that slot, and one without links 501 |
| `PUT /v1/uploads/<token>` | none: the token is the credential | the body is the picture, within the slot's limits (a logo 100 KB and 1024 × 1024 pixels, a banner 300 KB and 4096 × 2048, a background 256 KB and 4096 × 4096; PNG, JPEG or WebP by content). → the slot's answer with `saved`, a sentence saying what was saved: 200 `{service, slot, saved, brand}` or 201 `{service, slot, saved, map}`. A picture refused for its size (413), type (415) or pixels (400) leaves the link open. A link that was used or has ended: 410; not a link: 404; an address sending more than 2 a second (bursts of 4): 429 with `Retry-After` |

A link lasts 10 minutes and takes one picture: the first good one spends it, so two requests racing for a link save
one picture. It is shown once, in the answer that makes it: a server keeps only its SHA-256 and never logs it. The
host keeps links through `createApp({ uploads })`: `create(reader, {service, slot, params, by})` → `{token,
expiresAt}`, `peek(token)` and `claim(token)` → the link while it is open (claim once), and an optional `origin` the
links are made at (else the address the request came to). The open-source server keeps them in its process (`memoryUploads`),
so they end with it; Glitchless Cloud keeps them in its control table (`UPLOAD#<sha256>`, with the hour's count under
`UPLOADS#<project>`) at the api host, so a link made through one server instance works on another, and refuses one
whose game has gone. The MCP server makes the link at the address it reaches the API by; one too old to make links
gets the earlier answer (base64, or a curl with a secret key).

**Tables** (`server/src/tables.js`). Every other panel adds events up; a `table` lists them, so a game can read each
one: Starlift's Daily Launch, each run under its day with the best score first.

```json
{ "type": "table", "title": "Daily runs by day", "event": "daily_run", "group_by": "day_label",
  "columns": ["score", "attempt", "$version", "$platform"], "sort": "-score", "of": "score", "limit": 20, "size": "l" }
```

- `event` (required) is one event, filtered as any panel's (`daily_run:world=ferrum`).
- `columns`: up to 12, in order: attributes of the event, or `$time`, `$version`, `$platform` (as the
  `$platform` split names it), `$level` or `$session` (the session's ID, opening its replay on the board). A
  column can be `{ "key": "duration_s", "unit": "s" }` to give it a unit. Default: the event's own attributes in the
  order the game first sent them, up to 8, without `group_by`'s.
- `group_by`: an attribute, `$version`, `$level` or `$platform`. Rows go under one group per value (a list's
  elements joined, `a, b`), the group with the newest event first; events without one go under `(none)`, last.
  At most 30 groups; `more_groups` counts the rest.
- `sort`: an attribute or a built-in other than `$session`, `-` first for the highest first (`-score`; numbers as
  numbers, text in natural order); default `-$time`, the newest first. Events without the value go last either
  way; ties go newest first.
- `of`: a numeric attribute; each group adds its lowest, average and highest, over all its events, not only the
  rows shown.
- `limit`: rows a group, 1 to 100 (default 20); each group's `more` counts the rest.

The answer, next to the spec's fields (`columns` is replaced by what each row's values are):

```json
{ "columns": [{ "key": "score", "label": "score", "unit": null }, { "key": "$version", "label": "Version", "unit": null }],
  "groups": [{ "value": "26 Oct · Ferrum · Downpour · Boosters · Slow Burn", "events": 6, "sessions": 5,
               "min": 30620, "avg": 95046.67, "max": 171230,
               "rows": [[171230, "1.4.0"], [127610, "1.4.0"]], "more": 0 }],
  "more_groups": 0, "events": 33, "sessions": 29,
  "unlisted": { "events": 4, "sessions": 1, "keep": 16 }, "counted": 12 }
```

Each row is its values in the columns' order: `$time` in ms (the MCP tool writes it as an ISO date), a list as a
list, `null` where the event has no such attribute. Without `group_by` there is one group, whose `value` is null.
The rows are the occurrences sessions keep (below: the first 16 of each event a session sends, with up to 12
attributes, text up to 64 characters), so a table costs what a breakdown by an attribute does and every store
answers the same; `unlisted` counts a session's events past its 16th, which are not listed. Only `track()` events
have rows: `count()` sends totals per window (§1), so `counted` says how many were left out, and an event sent only
with `count()` says so instead of showing an empty table. The page's window and filters (env, version, session type,
Steam facts, properties, a page's `where`) apply as to every panel. A table shows only what the events carry: no
player IDs, and a session is a session, never a player. Over more than 31 days it asks for 31 days or less (longer
ranges are answered by day, without each event). The board writes numbers in full with thousands separators
(171,230), times with their date, seconds (`unit: "s"`) as minutes and hours, and another unit after the column's
name; its CSV has every row shown, its group first. On a share link sessions are numbered (§3c).

Custom events are counted in the per-minute cells (by name, and by name, attribute and value; a list's elements apart,
by name, list and element) and in the session states (the first 16 occurrences of each name with their attributes
and level, for ordered funnels and the occurrences above; a counter's entry is one occurrence that stands for its `n`
events, and what reads occurrences weighs it so), so every event store answers the same. Names, attributes
and values are the game's own, so each is capped: 200 names and 400 values a minute, 1,000 list elements a minute, 64
names a session and 40 values per attribute (a list's elements among them). Past a cap the rest is counted as
`(other)`.

**Sums, purchases and money** (`server/src/sums.js`). The per-minute cells also add up every numeric attribute of
custom events, in fixed point (thousandths): per name, attribute and currency (`[sum, events]`), and the same per
string or boolean attribute value of the event (revenue by item, by store). Hour summaries and daily rollups merge
the cells, so a sum is exact over any range and every store gives the same one. At most 400 sums of each kind a cell;
past that the rest goes under `(other)` and a daily answer names `event_sums` in `meta.approximate`. Cells written
before sums existed carry none, so sums start from then.

Purchases follow one convention in every SDK: `track('purchase', { amount: 4.99, currency: 'USD', item: 'gems_500' })`.
An event's `currency` (upper-cased) keeps each currency's sums apart, and a sum is money when its events carry one.
A game has one currency: the dashboard's `currency`, else the one most of its events were sent in. Events without a
currency count in it; amounts in another currency are never added in: a money panel answers `currency` and lists
them in `mismatch: [{currency, sum, events}]`. A sum of events that never carry a currency (coins, seconds) is a
plain number. The dashboard shows money with the currency's symbol and two decimals.

**Robux** (`server/src/robux.js`). `ROBUX` is a currency like any other here: a board in Robux names the dollars it
left out, and one in dollars names the Robux; they are never added together or converted. The dashboard shows Robux
whole after Roblox's hexagon, `⬡ 2,400` (`⬡ 24.5k`, on an axis `⬡ 2.4k`), the same as the Roblox integration's
revenue panels (§3k). No font the dashboard loads has ⬡ (U+2B21), so the system's draws it (Apple Symbols, Segoe UI
Symbol, Noto Sans Symbols 2, DejaVu Sans). Robux become money only through Roblox's Developer Exchange, so a `stat`,
`series` or `breakdown` with `sum` can opt in to an estimate in US dollars with `devex: true`. In Robux, the answer adds
`devex: {estimate: true, robux, usd, rate, adult_rate, minimum, since, source}` (the shape of §3k's `devex`, plus
where the rate comes from): `usd` is the stat's number (and `total_usd` the total under a per-player one), a
breakdown's total with `usd` on each row, a series' whole window. In any other currency `devex` is null. The rate is
`DEVEX` in `server/src/revenue.js`, DevEx's standard rate ($0.0038 an Earned Robux since 5 September 2025, read from
Roblox's Developer Exchange page on 7 November 2026); the dashboard says "Estimated $1.06 through DevEx" and, behind
the info icon, that it is the price players paid at that rate and that what the experience can cash out is less
(Roblox keeps a share of each sale, and pays out from 30,000 Earned Robux on request). The CSV names the column
"Estimated USD at the DevEx rate". A shared board hides it with the sums.

**Sandbox purchases.** A purchase made where the store charges nothing (TestFlight, a build from Xcode, a store's
test account) says `sandbox: true`. The engine SDKs add it themselves on iOS, to an event named `purchase` or one that
carries a `currency`, when the install is a TestFlight or development one (§4b); a game adds it on any platform from
what its billing library says (RevenueCat's `isSandbox`, a Play licence tester's test purchase). Such an event is counted
like any other (conversion, breakdowns, `purchase:sandbox=true`), but its numbers are never added into sums, so
revenue leaves it out whatever the filters; a money panel says how many it left out (`sandbox`, the event's count with
`sandbox` true, when the panel's event is unfiltered). Only money is a sandbox purchase: `sandbox: true` on an event
that isn't named `purchase` and carries no currency (a game's own sandbox mode) keeps its sums.

```json
[ { "type": "stat", "event": "purchase", "sum": "amount", "title": "Revenue" },
  { "type": "stat", "event": "purchase", "sum": "amount", "per": "$players", "title": "Revenue per player" },
  { "type": "stat", "event": "purchase", "per": "$players", "title": "Players who bought" },
  { "type": "breakdown", "event": "purchase", "sum": "amount", "by": "item", "title": "Revenue by item" },
  { "type": "series", "event": "purchase", "sum": "amount", "by": "$version" } ]
```

A stat with `sum` answers `{value, currency, mismatch?, events}`, or with `per` `{value, currency, total, base}`; a
conversion `{value, unit: '%', count, base}`. The cells add up one attribute value at a time, so a sum of a filtered
event `by` `$version`, `$level` or `$zone` (`purchase:store=ios`) reads them, exact over any range, and one split by
another attribute (`"event": "purchase:result=done", "by": "item", "sum": "amount"`: completed purchases by item, with
cancelled ones still carrying their amount) reads the occurrences (`server/src/occurrence-sums.js`, below), and says
`from: "occurrences"`: each currency kept apart as the cells keep them, sandbox purchases counted and left out
(`sandbox`), only occurrences inside the window, and rows `{value, count, sessions, sum}` (a value bought only in
another currency has a row with no sum). That is exact over 31 days or less while no session sent more than 16 of the
event (`estimated` counts those that did); over more than 31 days it reads each day's sample of 256 sessions, exact
for a game with fewer sessions a day than that and an estimate past it (`meta.approximate` names
`event_occurrences`). A counter (`count()`) keeps its words but not its numbers in its occurrence, so it adds nothing
there. Over
more than 31 days, players who sent an event are counted per name (a conversion per `$players` of `purchase=gems`
says so instead of answering); `$sessions` always answers. In a version comparison a sum is per session unless its
`per` says per player.

**Per hour played** (`server/src/rates.js`). `per: "$hours"` divides a count or sum by the hours played (§4): kills,
matches or runs per hour played, XP or gold per hour played. A stat answers `{value, unit: 'per hour', count, hours}`
(with `sum`: `total` in place of `count`, and the money fields). A series divides each bucket by the hours played in
it, and answers `hours: [...]`; by `$version` or `$level` each line divides by its own hours, by an attribute every
line by all of them. A breakdown's rows add `per_hour` and `hours`: by `$version`, `$level`, a session split or a Steam
fact each row over its own hours, by an attribute every row over the window's (gold from each source per hour played,
which add up). A bucket or row with under 6 minutes of play has no rate (`null`, and a stat says why), so near-empty
ones don't spike. A versions panel compares a per-hour stat version by version, each over its own hours. In words:
"1,240 XP per hour played".

**Rates and averages** (`server/src/rates.js`). `rate` is the share of an event's events for which something holds:

- a flag, `"won"`: a boolean, or a number that is only ever 1 or 0 (Unreal sends numbers until its booleans ship;
  both count together). The share is of the events that carry it. The cells count booleans per value of the event's
  other string and boolean attributes and per element of its lists (and sum numbers the same way), so a flag's rate
  is exact over any range: overall, by `$version` and `$level`, and by another attribute or a list's element.
- a word outcome, `"result=win"`: the share of the events that carry `result` (a list: of all the event's events)
  with that value. Exact overall and by `$version` and `$level`; split by another attribute it reads the occurrences
  (below), since the cells never count two attributes together. Send outcomes as booleans where you can.

`avg` is a numeric attribute's mean per event, exact from the same sums. By a session split or a Steam fact both come
from the sessions' own counts of their events' values (over 31 days or less); a filtered event split by anything but
its version or level, and a split by a numeric attribute (heat 0 to 8), read the occurrences.

A `stat` answers `{value, unit: '%', events, low, high}` (`low` to `high`: the 95% Wilson interval, in percent; with
`expect`, `off` when the interval leaves it out) or `{value, events}` for an average. A `breakdown` answers `{overall,
events, rows, more, small, line, list?, estimated?, from}`: each row `{value, rate, low, high, events, sessions, off}`
(an average: `{value, avg, events, sessions}`); `overall` is the rate or average of all the event's events, the normal
value to read each row against; `line` is `expect` (a percentage the game intends or publishes, such as a gacha's
odds: 0.6 for 0.6%) or else `overall`, and `off` marks a row whose interval misses it. Rows with fewer than `min`
events (default 30 for a rate, 10 for an average) are left out and counted in `small: {rows, events, min}`. `order` is
`rate` (the default; `avg` too: the highest first), `count` or `value` (the values' own order: heat 0, 1, 2); a
breakdown by count or sum takes `count` (its default for counts; a sum's is the largest first) or `value` too
(streak days 1 to 7, then 10 after 9), and refuses `rate` and `avg`. A `series`
gives the rate or average per bucket, overall or one line per value `by` `$version`, `$level` or an attribute. Rates
keep one decimal, two under 10% (`0.41`). `from` says where the numbers came from: `cells`, `sessions` or
`occurrences`. The dashboard draws each row as a bar with its interval as a whisker and the line across the rows; a row
whose interval misses the line takes the accent. In words: "Ember wins 54% of 1,240 matches (all heroes: 50%)".

**Distributions** (`server/src/distributions.js`). A `distribution` panel answers `{count, p50, p90, p99, min, max,
mean, whole, histogram: [{lo, hi, count}], under, over, partial?, estimated?, from}`, and with `by` also `rows:
[{value, count, p50, p90, mean}]` (the most events first) and `more`. The histogram's bars are equal steps of a round
size (1, 2 or 5 × 10ⁿ) from the 1st to the 99th percentile; `under` and `over` count what falls outside, and when
every value is a whole number (placements, floors) the edges are too (`whole`). `count`, `mean`, `min` and `max` are
exact. A `stat` with `of` and `quantile` (1 to 99) answers `{value, unit, count}`, and a versions panel compares it.
The cells sketch each event's numeric attributes at 5% relative accuracy (below), so a whole distribution, and one by
`$version` or `$level`, is right to within 5% over any range. Split by an attribute, a session split or a Steam fact,
or for a filtered event, the values come from the occurrences: exact (not sketched). In words: "Half of matches end
within 14 minutes, and 1 in 10 lasts over 26". The answer's histogram is `histogram`, not `bins`, so it never takes
the place of the panel's own `bins` (how many bars).

**Time to a first event, and never** (`server/src/firsts.js`). A `stat` with `first` (an event, filtered as any
panel's) is the seconds from a session's start (its first event) to its first event that matches, the median over
the sessions that sent one, or `quantile` (1 to 99): `{value, unit: 's', quantile, sessions, unknown?}`. A session
keeps its earliest 16 occurrences of each event, so its first is always kept; for a filtered event, a session whose 16
have no match though its counts say it sent one has no time and counts in `unknown`. A `stat` with `never` (an event)
is the share of the window's ended sessions that never sent it: `{value, unit: '%', count, base}` (`base` the ended
sessions, `count` those that never sent it). A session has ended once it sent `session_end`, or nothing for 30 minutes
before the window's end (a closed tab, a crash); sessions still playing are left out. So a game measures how long
players stay in its lobby before first leaving it, and how many never leave, from the one event it sends when they
leave, instead of timing it by hand:

```json
[ { "type": "stat", "first": "hall_left", "title": "Time in the hall" },
  { "type": "stat", "never": "hall_left", "title": "Never left the hall" },
  { "type": "stat", "first": "purchase:result=done", "quantile": 90, "title": "First purchase, 9 in 10 within" } ]
```

Events a Roblox server sends for a player (`Glitchless.track(player, …)` in a server Script, §5e) go into that
player's session, so they count from the player joining the server. Both read the sessions, so over 31 days or less;
a longer range says so. A versions panel compares them version by version, and the events query answers both with
`first=1` (§3). In words: "Half of the players leave the hall within 42 s; 15% of sessions end without leaving it".

**Lists.** A breakdown by a list attribute has a row per element: `{value, count, sessions, share}`, the events whose
list has it and `share`, their percentage of the event's events; the rows add up to more than the events, and the
answer says `list: true` (the dashboard's line: each event counts once under each value it has). With `rate`, `avg` or
`sum` each element gets its own number from the cells: "decks with Hog Rider win 53% of 4,100 battles (all decks:
50%)".

**Occurrences** (`server/src/occurrences.js`). Each session keeps the first 16 of each event with all their attributes
(§6). What needs two attributes at once reads them: a list that contains all of several values, a word outcome's rate
by another attribute, a filtered event split by another attribute or a session split, and distributions split by an
attribute or a session split. That is exact while no session sent more than 16 of the event; a session that sent more
has its 16 stand for all of its events, weighted, and the answer says from how many sessions it was `estimated`. Over
more than 31 days they come from each day's sample of 256 sessions (§7), weighted, and `meta.approximate` names
`event_occurrences`. So what a game wants measured belongs on one event per match or run, not on every hit.

```json
[ { "type": "stat", "event": "match_end", "rate": "won", "title": "Matches won" },
  { "type": "stat", "event": "match_end", "of": "duration_s", "quantile": 50, "unit": "s", "title": "Median match" },
  { "type": "stat", "event": "gold", "sum": "amount", "per": "$hours", "title": "Gold per hour played" },
  { "type": "breakdown", "event": "match_end", "by": "hero", "rate": "won", "min": 100, "title": "Win rate by hero" },
  { "type": "breakdown", "event": "battle_end", "by": "deck", "rate": "won", "min": 200, "limit": 20, "title": "Win rate of decks with each card" },
  { "type": "breakdown", "event": "pull", "by": "banner", "rate": "top", "expect": 0.6, "title": "Top-rarity rate by banner" },
  { "type": "distribution", "event": "queue", "of": "wait_s", "by": "mode", "unit": "s", "title": "Time waiting for a match" } ]
```

**Findings from boards** (`server/src/board-findings.js`). Findings also read the rates, per-hour sums and
distributions on the game's saved boards, whatever its genre: `balance-<event>-<attr>-<value>` (a row of a rate
breakdown with 500 or more events whose interval leaves out the overall rate ± 5 points), `expect-<event>-<value>` (a
rate, or a row, whose interval misses the board's `expect`: it says what was measured against what the board expects,
at medium severity, and passes no verdict on published odds), `economy-<event>-<version>` (a sum per hour played that
moved 50% or more between the last two versions, each with an hour played and 30 events, with the attribute value that
moved most) and `shift-<event>-<attr>` (a distribution's median or p90 that moved 30% or more between the last two
versions, each with 30 values). Each says what happened in plain words with the normal value next to it, and links to
its board.

**CSV.** Every board panel with data, and the tables of the Errors, Sessions, Events, Players and Versions views,
download what they show as `<game>-<panel>-<from>-<to>.csv` (UTC minutes, `2026-10-23T1530Z`), built in the page from
the data it already has: a header row with the columns on screen, times in ISO 8601, durations in seconds, money
in its currency's units. A shared board exports only what it shows. (`?format=csv` on tabular queries may come
later.)

### 3c. Share links

A read-only link to one board page of one game, for a dev log, a Discord server or a publisher: anyone who has
it sees that board without signing in, and nothing else. Glitchless Cloud makes the links; the core enforces what
they read for any reader its auth hook marks with `share` (§6), so a self-hosted control plane can offer them too.

**Making one.** On Glitchless Cloud, members who may manage the game (Owner, Admin, Developer) press Share on a
board, or call the control API:

| route | does |
| --- | --- |
| `POST /api/projects/{p}/shares` | `{service, page, pageTitle?, name?, days?, from?, to?, sums?, bots?}` → `{share, token, url}`. `days` is 1, 7, 30, 90 or 365; without it the link lasts until it's revoked. `from` and `to` pin the window it shows (below). `sums: true` shows the board's sums such as revenue, which a link leaves out otherwise. `bots: true` counts every session, bots' too, not only players' (a game check's link, below). At most 25 live links a game |
| `GET /api/projects/{p}/shares` | the game's links: `{id, name, service, page, pageTitle, hint, status, from, to, sums, bots, createdAt, createdBy, expiresAt, revokedAt, lastUsedAt}`, `status` being Active, Expired or Revoked, `from` and `to` (ISO times) the pinned window or null, `sums` whether it shows sums, `bots` whether it counts bot sessions, and `lastUsedAt` when it was last opened (below) or null |
| `DELETE /api/projects/{p}/shares/{id}` | revokes it: at once on the server that revoked it, within 15 s on the others |

The link is `https://app.glitchless.gg/s/gl_share_…` (32 base64url characters after the prefix). Like a
secret key it is shown once: the control table keeps its SHA-256 and the last four characters.

**Previews.** Posted on X, Slack or Discord, a link shows its own card. `/s/<token>` answers crawlers with the board's
title (the game and the page), a line of its stats for the last 7 days (a pinned link's own dates) and
`/s/<token>/card.png`: a 1200 x 630 image of the game, the page, its first four numbers (stats, a store's revenue
or counts, a store's rating out of 5) and its first chart (a series panel, else frame time), with Glitchy, drawn as SVG and turned into a PNG with resvg (WebAssembly). Both read the
board exactly as the link does, so they show nothing the link doesn't; a revoked or expired link gets the site's
card and no numbers. People are sent on to the board at `/#/share/<token>`, which links made before `/s/` still
open.

**Players only.** A link's board counts the sessions of players: `session_type` user (no bots, playtests, store
test phones or TestFlight testers) and, when the game has a `prod` environment, only that one (no dev builds), as
findings read them. The one exception is a reader with `bots: true`: a link a game check makes (§5h), or a claim
link (below: a game the team made for someone), whose board counts every session, bots' too, on every environment,
since such a game has no players yet. A check's link is pinned to the check's own window, so it keeps showing that
check. Its answers are cached apart from a players' link on the same page. Agents make one with the workspace route
`POST /v1/agent/games/{game}/shares` and the same body.

**Rolling or pinned.** A link without `from` and `to` shows the last days, from whenever it's opened: the viewer
picks the past hour up to the past 30 days. A pinned link always shows its own window, such as a jam's week for a
dev log that judges read two months later. `from` and `to` are times in ms or ISO strings; a date without a time
is that whole UTC day, so `{from: "2026-11-12", to: "2026-11-16"}` is five days. Both or neither; the window is at
most 30 days and falls between 400 days ago and a year from now. A pinned window still stops at what the reader's
plan keeps, counted back from now, so once those days have aged out the board shows nothing for them.

**Reading.** The token goes in `x-glitchless-share` (or `?share=`). The reader hook answers
`{projectId, scopes: ['read'], share: {service, page, from?, to?, sums?, bots?}, keyId, rps}` (`from` and `to` in ms for
a pinned link; `sums: true` for one made with sums; `bots: true` for a claim link). A link outranks a session cookie, so a member
who opens one sees what everyone sees. A share reader may only:

- `GET /v1/query/board`, for its page, and
- `GET /v1/query/services`, which lists its service only, with `max_range_days` at most 30 and `window`: a
  pinned link's `{from, to}`, or null, and
- `GET /v1/brand` and its images (§3b), for its service; their answers are kept for a minute, as its board's are, and
- `GET /v1/maps/image` (§3b Backgrounds) for a background its board's positions panels draw (the place each panel
  shows, and for a zone the whole game's); any other is 404. A background is the game's own picture of its world, never anything about its players,
  so a shared positions panel keeps its `background` and the shared page draws it, as the members' board does.

Everything else is 403: other pages, services and queries, `/v1/live`, `/v1/dashboard` and `/v1/data`. The
request's parameters are replaced by `service`, `page`, `from` and `to` (a pinned link's own, whatever the request
asked), with `from` no earlier than 30 days before `to`, so env, version, session-type and session-id filters never
reach the query. A rolling link's request may give `from` and `to`, or `days` (1 to 30, default 1): the last days up
to the last whole minute, so the same URL is the same answer for a minute.

**Polling.** A share link's answers are cacheable: `Cache-Control: public, max-age=60` and
`Vary: x-glitchless-share` (every other API answer is `no-store`). The server keeps them for that minute too, apart
from members' (pinned links' apart from rolling ones', and links with sums apart from those without), and new
events don't clear them; saving the dashboard does. Share readers are rate limited per link where an answer is
made (10 a second per server process with bursts of 20 by default; `GLITCHLESS_SHARE_RPS` on Glitchless Cloud): an
answer already made costs nothing. So a game can read its own board, polling one URL from every player's browser
about once a minute: `GET {api}/v1/query/board?share=gl_share_…&days=30`, the token in the URL rather than the
header, so the browser sends no CORS preflight and the URL is the cache key. An answer may be up to a minute old
where it is made, and as much again in a cache in front; a revoked link may keep answering from such a cache for
that minute. On Glitchless Cloud that cache is CloudFront: `/v1/query/*` keeps an answer only for as long as it
says (so only share links'), keyed on the query string, cookies and the share, key and project headers.

**What a shared board leaves out** (`evaluateBoard(…, { shared: true })` in `server/src/board.js`):

- sessions panels: session and player ids, and devices (browser, OS, GPU, GPU tier)
- errors panels: anything but the message, kind, counts, last seen and levels (no stacks)
- findings: their evidence; an error finding's summary becomes its counts, with no breadcrumbs, code location
  or suggested fix, and a bug-report finding's becomes its counts, without the players' notes
- positions panels: anything but `level`, `zone`, `axis`, `bounds`, `bin`, `deaths`, `total`, `truncated`,
  `background` and `path` (`bin`, `cells`, `samples`, `truncated`): counts per bin, never a session, player, version
  or time; the background by its address
- table panels: session IDs. A `$session` column numbers sessions 1, 2, 3 in the order the table first shows them
  (the column says `numbered: true`), so a reader still sees which rows came from one session but never which session
  it was; the board writes `#1`. Groups keep only `value`, `events`, `sessions`, `min`, `avg`, `max`, `rows` and
  `more`. For an event that carries money, its number columns are `hidden` (their values null) and each group's
  lowest, average and highest are null, unless the link shows sums; what was bought and when stay
- live panels, and any panel type not listed as safe. Stat, series, breakdown, funnel, levels, frame_time, deaths,
  events, versions and retention panels show counts and the game's own event names (retention: new players and
  returns per day, never an id; a breakdown or series by a session split such as `$platform` or `$graphics`: counts per group), and pass as they are; a
  new panel type stays off shared boards until it is added there. Store panels follow §3f (reviews, vitals, players
  online and store scores as counts and stars, never what players wrote) and §3h (RevenueCat's panels, installs and
  countries among them, only with sums). Tables pass with their sessions numbered (above).
- sums (revenue, revenue per player, revenue by item), unless the link was made with `sums: true`: a panel with
  `sum` says it isn't shown, and a versions panel marks its sum columns `hidden` and leaves their values out. So do
  an average (`avg`) or a spread (`of`: a distribution, a percentile) of an event that carries money (a `currency`),
  since the mean times the count is the revenue. Conversion (a share of players or sessions) and rates are shown:
  they are rates, not amounts.

**The page.** `#/share/<token>` opens before the sign-in gate and renders the board read only, with no sidebar,
editor or links into other views. Its filters are fixed, its range picker goes from an hour to 30 days (a pinned
link shows its dates instead, as UTC days: "Nov 12 – 16, 2026"), and it links to glitchless.gg ("Made with
Glitchless"). A revoked or expired link says so. The token sits in the URL
fragment, which browsers never send to a server or in a Referer. Pages can't be framed (`frame-ancestors 'none'`):
CloudFront never sees the fragment, so allowing embeds for shared boards alone would need a path of their own.

#### Claim links (Glitchless Cloud)

A claim link hands a game the Glitchless team made for someone to that person. The game check plays a game someone
posted with Glitchless's bots and makes its game, dashboard and report in the team's workspace; the claim link lets
the game's creator move it into a workspace of their own, with its data, dashboard, bug reports, findings, known
findings and resolved errors. Their SDK then adds real players to it.

**Making one.** The same routes as share links, with `kind: "claim"`: `POST /api/projects/{p}/shares` or
`POST /v1/agent/games/{game}/shares` with `{kind: "claim", service, page, pageTitle?, name?, days?, engine?, promo?}`
→ `{share, token, url}`, and `glitchless_share_links` with `claim: true` over MCP. Members who may manage the game
make them (Owner, Admin, Developer); never for the demo game. `days` is 1, 7, 30 or 90 (default 30): a claim link
always expires. `engine` (`unity`, `godot`, `unreal`, `threejs`, `gamemaker`, `roblox`, `phaser`, `babylon`,
`playcanvas` or `reddit`, as `glitchless_create_game` names them) picks the setup sentence the claimant is shown;
`promo`, a running promo code such as `JAM26`, rides in the link as `?promo=` and goes on the claimant's
workspace when they sign in, as any promo link's does. At most 5 live claim links a game. The link is
`https://app.glitchless.gg/#/claim/gl_claim_…` (32 base64url characters after the prefix), shown once and stored as
a SHA-256. `GET …/shares` lists claim links with the share links, each with `kind` (`share` or `claim`); a claim
link's `status` is Active, Expired, Revoked or Claimed, with `engine`, `promo` and `claimedAt`. `DELETE
…/shares/{id}` revokes either kind.

**Reading.** Until it is used, a claim link reads like a share link to its page (`x-glitchless-share` or `?share=`,
the same limits and rate), with `bots: true`: the game's sessions so far are the bots'.

**The page.** `#/claim/<token>` opens before the sign-in gate: the game's name, its board read only, the expiry and
"Make it yours". Signed out, that signs in or up first (the token waits in the tab's session storage through
sign-in, as a promo code does). Signed in, the person picks a workspace they may add games to, or a new one, and
claims it.

| route | does |
| --- | --- |
| `POST /api/claims/preview` | `{token}` → `{claim: {game, service, page, pageTitle, engine, expiresAt}}`, and for someone signed in `workspaces: [{id, name, role, plan, games, room, reason, upgrade}]` and `newWorkspace: {allowed, reason}`. Nothing about the workspace the game is in. A used, revoked or expired link: 410 `CLAIM_GONE` |
| `POST /api/claims/accept` | `{token, workspaceId}` or `{token, workspaceName}` (a new workspace, theirs) → `{game, workspace, client_token, intake, dashboard, service, engine, bots: true, revoked: {keys, links}, disconnected, me}`; the session opens the game |

**Room.** The game takes a place among the workspace's games (the demo game excepted): a Free workspace that has
its one game already is refused (403 `PLAN_LIMIT`) with what it can do, in words such as "Mika's games is on the
Free plan, which has room for one game, and Mika Kart is there already. Connect it from Glitchless Build for room for
5 games at no cost, upgrade it to Indie, which has room for 10 games, or put Tiny Tanks in another workspace." `upgrade` says when the person may upgrade it (its Owner). A new
workspace starts on Free, and each person owns one Free workspace, so `newWorkspace.allowed` is false while they own
one that isn't paid.

**The move.** One transaction (at most 100 writes, so at most 25 live keys, 25 live share links and 5 claim links
a game, which the limits already are):

- the link is spent: its lookup is deleted on the condition that it's still there, so of two people pressing at
  once, one gets the game and the other a 410;
- the game's locator (`PROJECT#<p> WS`) and its row move to the claimant's workspace, which is now its owner;
- every key and share link of the game, and its other claim links, stop resolving (the team's secret keys and its
  agents' workspace keys reach it no more, and its ingest key stops writing), and the claimant gets a new client
  token;
- what holds the team's credentials goes: the alert webhook (sealed) and email, which stay off until the claimant
  adds a channel; the exporters (sealed); and every store connection made with credentials, with what it synced. A
  store connection without credentials (a public page) follows the game with what anyone can read, and without what
  credentials it had before brought (§3f, "A claimed game"). Rules, known findings, resolved errors and testers stay.

If the database's answer to that transaction is lost, the claim looks at the link's record: it says Claimed, by this
person at this moment, when the move went through, and the claim goes on as usual. If the move didn't go through, the
claim answers with an error and the link still works.

The old keys and links are then marked revoked (`Revoked` in the lists), and this server forgets them at once; the
others stop within their cache times (15 s for readers, a minute for ingest). Nothing in the event store or the lake
moves: both key a game's data by project, never by workspace. The sessions the bots sent stay counted in the team's
month; the claimant's count from their next. Data written while the game was the team's keeps the retention it was
written with, and the claimant's plan decides how far back they read.

The claimant is told their client token, a sentence to paste into their coding agent for the game's engine
("Add Glitchless to my Phaser game "Tiny Tanks" by following https://raw.githubusercontent.com/glitchless-gg/glitchless/main/docs/agent-setup-prompt.md
with the intake URL … and the client token …"), and that the numbers so far came from Glitchless's test bots, not
players.

### 3d. Source maps

A minified web build's errors read `e (index-3f2a.js:1:48213)`. With the build's source maps uploaded, the server
shows them as `fireShotgun (weapons.js:141)`, with the original stack and line of code, and groups an error the
same way in every build. The SDK doesn't change: the server reads the stack string it already gets
(`server/src/sourcemaps.js`).

**Uploading.** One map per request. The `glitchless-sourcemaps` package (`packages/sourcemaps`: a CLI and a Vite
plugin) uploads a whole build directory.

| route | scope | does |
| --- | --- | --- |
| `POST /v1/sourcemaps?service=&version=&file=` | `sourcemaps` | the body is the `.map` file, as JSON or gzipped (recognised by its magic bytes). `file` is the minified script's path in the build, e.g. `assets/index-3f2a.js` (default: the map's own `file`); `version` is the one the game passes to `init`. → 201 `{service, version, file, bytes, sources, sources_with_content, pruned?}` |
| `GET /v1/sourcemaps?service=[&version=]` | `read` | `{service, sourcemaps:[{version, file, size, uploaded_at}]}` |
| `DELETE /v1/sourcemaps?service=&version=` | `sourcemaps` | deletes that version's maps; 404 when it had none |

An upload must be a version 3 map (`sources` a list of paths, `mappings` valid base64 VLQ, or an index map with
`sections` placed by offset) of at most 10 MB on the wire (a host passes `createApp` a smaller `maxUploadBytes`: the hosted service takes 4 MB,
under its web function's 6 MB) and 40 MB unpacked, with `file` a relative path that
doesn't climb out (`..`); otherwise 400 or 413. A version holds at most 200 maps, and a game keeps the 50 versions
uploaded most recently: an upload past that deletes the oldest (`pruned`).

**Storage.** Per project, service, version and file, apart from the events. FileStore:
`sourcemaps/<project>/<service>/<version>/<file>.map`. A store that expires data keeps a map 400 days after its
upload (`RETENTION_DAYS`), whatever it keeps events for: a version stays in players' hands far longer. `DELETE /v1/data` deletes a game's maps with its data.

**Matching a frame.** A stack line (Chrome `at fn (url:line:col)`, Firefox and Safari `fn@url:line:col`) belongs
to the longest uploaded `file` of the event's version that its URL path ends with, so the game can be served from
any host or folder. Its line and column are looked up in the map's `mappings`, giving the original source (made
relative: `../../src/weapons.js` is `src/weapons.js`), line and column. The function's name is read from
`sourcesContent`: the function around that position, named as V8 names it (`fireShotgun`, `Player.update`,
`new Player`, `<anonymous>` for a callback; TypeScript return types and generics are understood). A source without
`sourcesContent` takes the `names` entry at the caller's call site, then the minified name.

**At ingest.** For a browser error (not Godot, Unity or Unreal) whose version has maps, the server maps the stack,
takes the first frame that isn't Glitchless's own (as the SDK picks its top frame), and stores that frame's
original `fn`, `source` (the file name), `line` and `col`, with a fingerprint worked out as the SDK's on the
original function (`file:line` when no name could be read). Minified variables that engines quote in a message
are masked for it (`t.getPos is not a function` groups as `?.getPos is not a function`; property names stay). So
one bug in 1.2.0 and 1.2.1 is one issue. What the SDK sent stays in `minified` (§2). Each server process keeps a
game's list of maps for a minute and parsed maps up to 96 MB, so a game without maps costs one cached lookup and a
map is read once. An error that arrives before its version's maps keeps the SDK's fingerprint; it is still mapped
when shown.

**At query time.** `errors`, `findings`, `overview`, `board` and `playtest` map each issue's stack (its first
occurrence's, with that version's maps): `location`, `fn`, `source`, `line` and `stack` become the original ones,
and the issue gains

- `frames: [{fn, file, line, col, mapped, code?, minified?}]`, one per stack frame: `code` is the original line of
  source (trimmed, at most 200 characters) for the first 5 mapped frames, `minified` where the frame was in the
  build;
- `minified: {location, stack}`, what the browser reported.

A stability finding's evidence and advice name the original location, and a board's errors panel shows it. A
`session` timeline's errors are mapped the same way (with `minified.stack`). `glitchless_get_error` returns all of
it. Share links (§3c) show none of it: a shared errors panel keeps the message and counts only and findings lose
their evidence, so no file, function or line of source reaches a shared board.

### 3e. Alerts

A game's alerts tell its developers when something got worse for real players, by enough to act on today, in
Discord, Slack or email: in one plain sentence, with how many players next to what's normal, one line on what to do
and a line to paste into their coding agent. Standing problems (findings, §4) aren't alerts: a weekly summary lists
the few worth fixing. The rules, the check and the messages are the core's
([`server/src/alerts.js`](../server/src/alerts.js)). Glitchless Cloud keeps settings per game, checks every 15
minutes and adds the store, plan and weekly parts; a self-hosted server posts to one webhook
(`GLITCHLESS_ALERT_WEBHOOK`, README "Alerts").

**A check** reads each service that sent data in the last day, over the last day (summaries only, no drill-downs).
Every rule counts real players: sessions of type `synthetic` and `simulated` (autoplay, playtests) are left out,
and a session counts in the hour its `session_start` came. Players are player IDs; a game that sends none is
counted in sessions, and its messages say so. What's usual comes from a **profile**: for each hour of the last 8
days, its sessions, its players and the players who crashed (by the hour their session started). It is read once
(8 days) when a service has none or it is over 20 hours old, and the day every check reads keeps its last 24 hours
up to date. "The same hours over the last 7 days" are those hours on each of the 7 days before, counting only days
the profile has whole. A session **stutters** when it has 2 or more hitches (frames over 50 ms, §2) a minute over at
least a minute of frames, and 3 hitches at least; **crashed** is §4's crash.

| rule | fires when | holds while | key |
| --- | --- | --- | --- |
| `crashes` | at least 5 players who started a session in the last 6 hours crashed, that share is at least 3× the usual share for the same hours (from 20+ players in them), and a Poisson test puts it past chance (p ≤ 0.01) | 3+ players and 2× the usual share | `crashes` |
| `new_error` | an error players first hit after alerts went on and within the last day, and it has reached 10 players, or 5% of the day's sessions and 3 sessions at least, counting players' sessions only (session type `user`, on `prod` when the game sends from it: an error only store test phones, bots, testers or dev builds hit is none), or a resolved error came back (§3e) | it occurs in the last day | `error-<fingerprint>` |
| `release` | of the two newest versions with 5+ sessions in the day, in release order (§4), as the version finding picks them, each has 20+ players, and the newer one's share of players who stuttered (or crashed) is higher by a one-sided two-proportion z ≥ 2.33 (p < 0.01), 1.5× and 5 points (2 points for crashes) | still higher, by z ≥ 1 and 1.2× | `release-<prev>-<cur>` |
| `quiet` | the last 3 hours had under a tenth of the usual sessions for those hours, which average 10+ an hour (from 3+ days of the profile) | until the last hour has half its usual (then a "back" note, once, if the alert was sent, and the key clears) | `quiet` |
| `store` | Google Play's 28-day user-perceived crash rate is over 1.09%, or its user-perceived ANR rate over 0.47%: the bad-behaviour thresholds past which Play may show a game to fewer people ([Android vitals](https://developer.android.com/topic/performance/vitals)). Glitchless Cloud only, from the Google Play integration's freshest day (§3f), at most 7 days old | 90% of the threshold | `play-crash`, `play-anr` |
| `plan` | the workspace uses 80%, 95% or 100% of its play session allowance, including an active promo or a lower cap. Glitchless Cloud only | once per threshold, allowance and billing period | `K#<period>[#<allowance>]#<percent>` |

The **crashes** message names a version when it has 60% of the crashed players: "Started with <version>" when its
first session was within the last 7 days, else "Most are on <version>". **Release** names the level whose hitches a
minute rose the most between the two versions (by 0.5 or more, with 2 minutes of frames on each). The release
message's finding is `version-<prev>-<cur>`, a new error's `error-<fingerprint>`.

Settings saved before these rules name `new_error`, `crash_free`, `frame_p95` and `finding`. They read as the rules
now: `crash_free` is `crashes`; `crash_free` or `frame_p95` on is `release`; `finding` is the weekly summary's
part (there is no finding alert); rules that are new (`quiet`, `store`, `plan`) are on. The next save writes the new
names. `newErrorSessions` is no longer read. `env` narrows a check to one env's sessions (default: all).

**Firing once.** A key fires when it starts to hold: it is claimed with a conditional write, so checks running at
once send it once. It stays claimed while it holds at the lower bar, and clears after it has not held for 24 hours;
then it can fire again. The first check after alerts are turned on (or on again), or on state from older rules (no
`v: 2`), is the **baseline**: what already holds is claimed without a message. New errors are the exception: whether
they are new comes from their first occurrence, which a 7-day read of errors on a service's first check provides. A
quiet only the baseline saw sends no "back" note. Fingerprints are remembered (first and last seen) for 30 days, at
most 2,000 a service. A check sends at most 5 alerts a service; the rest wait for the next.

**The message**, in every channel:

| part | what it is |
| --- | --- |
| `title` | the sentence, the email's subject: "Starlift is crashing: 14 players in the last 6 hours (usually about 2 a day). Started with 1.1.1." No percentiles, milliseconds, shares of frames or finding ids |
| `big` | `{value, label, normal}`: the number of players, and what's normal next to it ("Usually about 2 a day") |
| `quote` | the game's own text the alert is about (a new error's message), shown as code |
| `todo` | one line on what to do |
| `paste` | the line to paste into a coding agent: `Use glitchless_triage on <game>, then look at finding <id>.` (a new error adds `(glitchless_get_error with fingerprint <fp> has its stack)`; a release starts with `glitchless_compare_versions`; quiet with `glitchless_triage`; store with `glitchless_store` and `show: "vitals"`); none for the plan |
| `agent` | "For your agent": the measurements behind it (counts and shares, the usual, z or p, frame times, the Play metric and day, finding ids), small at the bottom |
| `link`, `figure` | the dashboard page, and for a channel that draws a card `{kind, headline, series, stats}` (crashed players or sessions per hour over the last day; a new error's counts) |

The game is its Glitchless Cloud name when it has one service, else the service.

- Discord: `content` is the title in bold; one embed has the big line, the quote, what to do, the paste line in a
  code block, the page as `url`, a colour by severity, and "For your agent" as its footer (small, plain text).
  `allowed_mentions: {parse: []}`.
- Slack: Block Kit sections (title; big line, quote and what to do; the paste line), then a context line with the
  link and "For your agent". No unfurls.
- Email (Glitchless Cloud): the shared layout (`cloud/docs/email.md`): a card with the big number and what's normal,
  hourly bars, up to three stats; what to do; a button to the page; the paste line; "For your agent" in small type;
  and a plain-text part. From `Glitchless alerts <alerts@glitchless.gg>`, saying why the reader gets it and linking
  to Settings → Alerts.

Text from a game (error messages, level and version names) is cut to one line without control characters, then
escaped for each channel (Discord markdown and `@`, Slack's `&<>`, HTML; inside code, backticks become `'`), so it
can't ping, link or format.

**The weekly summary** (Glitchless Cloud, `weekly`, default on): for each service with sessions in the two weeks,
once a week from the same 15-minute check, the first one on or after Monday 14:00 UTC, for games whose alerts were
on before that week began (claimed as `W#<service>#<monday>`, so no new schedule). It covers last week (Monday to
Sunday, UTC) against the week before: players (or sessions) and sessions, the share of players who crashed, revenue
(RevenueCat's when connected, §3h, else the game's own `purchase` events' `amount`), and **Worth fixing**: the top
three standing findings (critical, high or medium) that aren't known (below), each as one plain sentence with its
paste line, and "Left out: N findings marked as known." when any were (the agent part lists their ids). A service with
no sessions in either week gets none. It goes to the game's channels like an alert. A version finding (§4) reads as what
players feel: "1.1.3 does worse than 1.1.2 for players: more crashes and slower frames.", or, when some measures got
better and some worse (verdict `mixed`), "1.1.3 is better than 1.1.2 in some ways and worse in others: fewer freezes,
but more errors." (its evidence has `verdict` and `changes: [{name, worse}]`).

**Known findings** ([`server/src/known.js`](../server/src/known.js), Glitchless Cloud): the standing findings a game's
owner has looked at and accepts, such as a slow first launch they chose, kept with the alert settings so the weekly
summary stops listing them every Monday. Each entry is `{id, note, by, at, until?, worse?, was?}`:

- `id` is a finding's id or the start of one (`load-ttff`; `perf-level-tutorial_1_` covers every finding on those
  levels), 3 to 200 characters. A finding's entry is the longest that matches it.
- `note` says why, in 200 characters at most; `by` and `at` are who set it and when (an entry saved again unchanged
  keeps them).
- `until` (`YYYY-MM-DD`, today or later) is the last day it is known, in UTC; from the day after, the finding is back.
- `worse: true` is "until it gets worse": `was` keeps what each finding it matches measured when it was marked (its
  severity, impact and key number: `p95` for `perf-level-*`, `hitches_per_min` for `hitches-level-*`, `ttff_p95` for
  `load-ttff`), read as the weekly summary reads them over the last 7 days on each of the game's services (the most
  recently active one's when two have the finding). A finding is back when its severity is higher, its impact 1.25× as
  much and 5 points more, or its key number 1.25× as much. A quarter, because a small game's weekly numbers move by a
  tenth or so on their own (Starlift's slow-start p95: 9.6 to 10.6 s). A finding the entry matches that wasn't there
  then is back too, as there is nothing to compare it with; marking one this way is refused when nothing matches now.
  A new note keeps `was`.

A game keeps 50 entries at most. Every list of findings the game's own readers get (the findings query, so
`glitchless_triage`, the overview's six and a board's findings panel) keeps the known ones, each with `known: {id, note,
by, at, until?, until_worse?}`, after all the others: each part keeps its order, so the first findings are always ones
nobody has accepted, and none is hidden. Severity and impact stay what they measure. A share link's reader gets no
`known` (the notes are the team's) and the usual order. A finding an entry matches that is back carries
`came_back: {known, note, why, new?}` instead, stays in its place, and its weekly sentence adds "It was marked as known,
and has got worse since." (or that it is new since findings like it were). A self-hosted server keeps none.

**Resolved errors** ([`server/src/resolved.js`](../server/src/resolved.js), Glitchless Cloud): error issues a game's
owner has dealt with or accepts, as in Sentry (a GPU driver's error on test phones, one the newest build fixed), kept
beside the known findings with the alert settings. Each entry is `{fingerprint, note, by, at, version, any?,
all_sessions?, ids?}`:

- `fingerprint` is the issue's (resolving takes the start of one, 4 characters or more, when only one issue has it).
- `note` (optional) says why, in 200 characters at most; `by` and `at` are who resolved it and when.
- `version` is the newest version players had hit the issue in when it was resolved, over the last 31 days (the days
  whose summaries keep each error's sessions, so no raw event is read and the version is never one read from part of
  the range) of every service of the game, in release order (§4: the store's first sighting of each version, else
  their numbers); null when no player had, or it came with none. With `all_sessions`, the newest any session had hit
  it in over the last 90 days. Resolving one again (one that came back) starts it over: a new `at` and `version`.
- `any: true` brings it back if it fires again in any version, the old builds included.
- `ids` are the IDs the issue's errors had come with by then in the sessions `version` is read from, when a compiler
  numbers its function (§2).
- `all_sessions: true` lets any session bring it back. Without it, only players' sessions do: session type `user`, on
  the game's `prod` env when it has one, as findings read them (§3a). Store test phones (Google Play runs each upload
  on its own before release), bots, testers and dev builds don't.

A game keeps 200 entries at most. It is **back** once players hit it after `at` (any session, with `all_sessions`) in
a version later than `version` in release order (a version whose order can't be told, a name without a sighting,
counts when the issue first fired in it after `at`); with `any`, once they hit it after `at` at all; with no `version`,
once they hit it after `at`. Stragglers on the old builds don't bring it back. The errors query (§3a), and so
`glitchless_get_error` and a board's errors panel, read the range's players for this, and mark each resolved issue
`resolved: {at, version, any_version?, all_sessions?, fingerprints?, note, by}` and put it after the others, and one that is back
`came_back: {version, since (the first time it fired in that version, in the range), resolved: {…}}` before them; a share
link's reader gets the same marks without `note` and `by`. The findings, so `glitchless_triage`, the overview's six and
the weekly summary, and the overview's top errors leave a resolved issue out; one that came back has its `error-*`
finding again, with `came_back: {resolved (the fingerprint), note, version, why}`, and its weekly sentence adds "It was
resolved, and came back in 1.1.3." The new_error rule skips a resolved issue and treats one that came back as new, from
when it came back, once per version it is back in (key `error-<fingerprint>-back-<version>`): "An error you resolved in
1.1.2 came back in Starlift 1.1.3: 12 players hit it in the last day." A self-hosted server keeps none.

**Testers** ([`server/src/testers.js`](../server/src/testers.js), Glitchless Cloud): players and sessions a game's team
marked as its own play (the developer's playtest, a friend trying a build), kept beside the known findings with the alert
settings. An SDK can say a build is the team's from the start (`sessionType: "tester"`), but a jam game's first player is
its developer, long before anyone sets that, and a game of a few players reads its developer's ten minutes as a tenth of
its play. Each entry is `{player} or {session}, note, by, at, sessions`:

- `player` is a player ID (install or full mode, §4b): every session it sent, before the mark and after.
- `session` is one session's ID: for a game in anonymous mode (no player IDs), or one playtest of a player who also plays.
- `note` (optional) says who, in 200 characters at most; `by` and `at` are who marked it and when; `sessions` how many
  sessions it had over the last 30 days then. Marking one that sent no session in the last 30 days of any of the game's
  services is refused (404 `PLAYER_NOT_FOUND` or `SESSION_NOT_FOUND`), so a typo marks nobody.

A game keeps 200 entries at most. Every query reads them before anything else (`analytics.js` `sessionContext`): a
session they match that its SDK sent as `user` reads as `tester`, with `marked_tester: true` in its summary; a bot's or a
store test phone's stays `synthetic`. So the queries' `type=user` (and `type=tester`), findings (players' production
sessions, §3a), share links, the alert rules, the weekly summary and the version kept when an error is resolved all read
them as testers, retroactively, and unmarking one reads its sessions as sent again; changing them answers afresh at once.
Day rollups (ranges past 31 days, and shorter ones answered by day) count each session as the type its SDK sent: a type
filter over them says `testers` in `meta.approximate` when the game has marks, and findings read by day say in
`meta.note` that testers' sessions couldn't be left out. A self-hosted server keeps none.

**Glitchless Cloud.** Settings → Alerts, per game: a webhook URL, email to every active member of the workspace,
which rules, the weekly summary, an env, and the known findings (each saved at once, its finding suggested from the
last 7 days' findings). Changing them, and the test button, needs the exporters' permission
(Owner, Admin). An agent reads them with `glitchless_alerts` and changes all but the webhook URL with
`glitchless_set_alerts`, `glitchless_mark_known` (a finding, or with `player` or `session` a tester) and
`glitchless_resolve_error` (§3g's
`/v1/agent/games/{game}/alerts`, `…/known`, `…/resolved` and `…/testers`). The Errors page resolves an issue (Resolve, with an optional note and whether any version
brings it back), lists the resolved ones apart, and unresolves them; changing any of these answers afresh at once.
Discord (`discord.com/api/webhooks/…`) and Slack (`hooks.slack.com/services/…`) URLs are recognised; any other public
https URL takes the format chosen (Slack's suits Mattermost, Discord's Guilded). The URL is sealed like an exporter's secrets (KMS, encryption context `{project}`) and never returned: the dashboard
gets the host and its last four characters. Sends go through the exporters' guarded fetch: https, no redirects,
and no private, loopback, link-local or metadata address after DNS. A send's result is `HTTP <status>` or why it
could not connect, never the URL. Links open the game: `https://app.glitchless.gg/?ws=<workspace>&game=<project>#/<page>`.

The **plan** notice goes to the channels of games with this rule on, once per webhook and once per member.
If several thresholds pass between checks, the team gets the highest one reached. Billing emails Owners at
80% and 95% even with game alerts off, and again when Free counts the last included session. At those thresholds
the team email goes only to other members. A promo that raises the allowance gets its own warnings and limit
notice in the same period. Spike protection has a separate email.

| route | does |
| --- | --- |
| `GET /api/projects/{p}/alerts` | `{alerts: {on, onSince, webhook: {format, host, hint} \| null, email, emailRecipients, rules, weekly, env, known}, log, defaults, mail, permissions}`; `log` is the last 20 sends, tests included, each with what every channel answered |
| `PATCH /api/projects/{p}/alerts` | any of `{webhookUrl, webhookFormat, email, rules: {rule: bool}, weekly, env, known: {id: {note, until?, worse?} \| null}}`; `webhookUrl: null` removes the webhook, and `known` merges by id (`null` removes one). Alerts are on when there is a channel and a rule or the weekly summary; known findings turn nothing on |
| `POST /api/projects/{p}/alerts/test` | sends a test alert to every channel → `{sent: [{channel, ok, to?, error?}]}`; 10 an hour |
| `POST /api/dev/alerts/check` | the dev server only: runs the check now |

Glitchless Cloud checks every game with alerts on every 15 minutes, one run at a time, then each of their
workspaces' plan.

### 3f. Store reviews and vitals: Steam, Google Play, the App Store, Roblox, itch.io, the Microsoft Store

What players write about a game on its store pages is joined to what Glitchless measures, **by build**: "the
reviews say it stutters since the update" becomes which build, which devices, how many reviewers played on a Steam
Deck, and the frame-time p95 and crash-free sessions measured on that build's version. Where a store measures the game
itself (Google Play's Android vitals, Apple's hang, launch and animation metrics), its numbers sit next to
Glitchless's for the same version, with a line wherever the two disagree. The pipeline is store-neutral
([`server/src/reviews.js`](../server/src/reviews.js)): a store adapter turns its answers into reviews, release marks
and vitals, and storage, the join, the panels, the finding and the queries are the same for every store. The
adapters: Steam ([`server/src/steam.js`](../server/src/steam.js), its keyless calls; Glitchless Cloud adds the
publisher's keys and the partner calls), the App Store
([`server/src/app-store.js`](../server/src/app-store.js), Apple's public review feed; Glitchless Cloud adds the App
Store Connect API), Google Play (Glitchless Cloud only, with a service account), Roblox (Glitchless Cloud only:
its public stats, and its own analytics for a connection that has a key from before 14 December 2026; it has no written reviews, §3k) and itch.io (Glitchless
Cloud only: a page's public data, and with an API key its views, downloads, purchases and earnings; it has no API for
comments or ratings, §3l) and the Microsoft Store (Glitchless Cloud only, with an Entra app: reviews, ratings,
acquisitions and Windows error reporting by package version, for games packaged as MSIX; not Xbox consoles, §3m).
A host hands the core a game's stores with `createApp({ stores: { read(projectId, service, { from, to, recordsFrom }) } })`,
which answers `{ steam: {…}, google_play: {…}, app_store: {…}, roblox: {…}, itch: {…}, microsoft_store: {…} }` (the connected ones) or null; without it the store
panels say the game has no store connected, and nothing else changes. `stores` may also have `connected(projectId)`, which
answers the stores a game is connected to (`[{store: "roblox", name: "Roblox"}]`): the `services` query gives them as
`stores` while the game has sent nothing (`{services: [], stores: […]}`), and leaves `stores` out for any other game. Every adapter is read only: none replies to a
review or writes anything to a store. `service` is null for a game that has sent nothing yet: `read` then answers every
store the game is connected to, and the queries that read stores answer without a `service` from the stores alone, with
none measured next to them (`meta.service` is null): `dashboard` and `board` those stores' pages, without the panels of
what Glitchless measures (players measured, revenue per player, where it was played), titled by the store alone
("Google Play vitals", "On Steam now"), with no line of Glitchless's in a chart, and in the dashboard with no column of
Glitchless's in a table; and `store_reviews`,
`store_vitals`, `store_sales` and `store_revenue` as for any game (`version` still picks a version's revenue; the filters
that pick sessions change nothing). Every other page and query says no game is reporting, as these do for a game with no
store (`{meta: null, empty: true}`). The MCP tools on these queries (`glitchless_store`, `glitchless_revenue`,
`glitchless_dashboard`) say first that the game hasn't sent any play (§3g).

**A review**, whatever the store: `{store, id, ts, up, rating, lang, text, topics, version, device, <store>: {…}}`.
`up` is the thumbs-up (a rating of 4 or 5 where a store has stars; `rating` is then 1–5, else null); `version` is the
game's version when the store says which one was reviewed (Google Play and the App Store do; Steam doesn't: the join
finds it); `device` is the hardware the reviewer shows (`os`, `cpu`, `gpu`, `ram_mb`, or a phone's `model`); the text
has BBCode and markup taken out and is cut to 500 characters. Its **topics** are found in the whole text first: `stutter`, `lag`, `fps`, `freeze`, `crash`,
`optimization`, in English and the languages most reviews are written in (German, French, Spanish, Portuguese, Italian,
Polish, Czech, Russian, Ukrainian, Turkish, Chinese, Japanese, Korean). `optimization` is the most common complaint
("unoptimized", 优化差, 최적화) and also takes a game that runs badly in general ("awful performance", "runs poorly");
disconnects count as `lag` and a game that won't start or shows a black screen as `crash`; "fps" as the genre ("an
FPS", "fps games") is not `fps`. Topics are found again in the kept text when reviews are read, so a review stored
before a word was added picks it up; a day's hourly counts keep the topics found when its reviews were stored. What only one store has goes under its name: Steam's `steam: {playtime_min, deck_min, deck,
refunded, early_access}` (`deck`: played mostly on Steam Deck; `deck_min`: Steam Deck playtime at review); Google
Play's `google_play: {version_code, device, device_class}` (the device's code name, and Play's class: phone, tablet,
Chromebook); the App Store's `app_store: {territory}`; the Microsoft Store's `microsoft_store: {package_version, market, device_type,
xbox, revised}`. The author (a Steam ID, a Play or App Store reviewer's name or
nickname, their other reviews) is never read or kept.

**Releases.** Reviews and measurements are joined through a store's releases, oldest first, from the first of:
the store's release history (Steam: the builds set live on the default branch, with the publisher key; the App Store,
with an API key: its versions as Apple dates them), the versions the store's reviews and vitals name (Google Play and
the App Store, each from the first day it is named), the builds the game's sessions name (the SDKs send the Steam build on `session_start`, §4c; a build seen in 3 or more sessions,
from its first), the store's patch notes (Steam: announcements tagged `patchnotes`, or titled like a release), the
versions Glitchless saw first. A release's **version** is the one its sessions ran (for a build the sessions name),
else a version the game sent that its build description or patch-notes title names ("1.4.2 caves update", "Patch
1.4.2"), else the version most sessions ran among those first seen while it was live. Its label is
`build <id> (<version>)`, the version, or the title. A review belongs to the release it names (`version`), else the
one live when it was written; reviews before the first known release are a row of their own, measured on the
version most sessions ran before it. A store whose reviews name their version is counted by its reviews' versions
(a 1.4.1 review written after 1.4.2 shipped still counts for 1.4.1), not by when they were written.

**Vitals**, whatever the store: `{metric, value, version, build, day, period, users, percentile, device}`, by day
(`period: 'day'`, with the users the store counted that day) or as the store's latest figure for a version
(`period: 'version'`). `build` is the store's build number (Google Play's version code, the App Store's build, the
Microsoft Store's package version), so a game that passes either to `Glitchless.init` is matched too.

| `metric` | store | what the store counts | next to Glitchless's |
| --- | --- | --- | --- |
| `slow_rendering_20fps`, `slow_rendering_30fps` | Google Play | % of users in a day with slow rendering (frames slower than 20 or 30 fps) | % of sessions whose frame times' 75th percentile is slower than 50 ms (33.3 ms) |
| `crash_rate` | Google Play | % of users in a day with a crash | % of sessions that crashed (100 − crash-free) |
| `anr_rate` | Google Play | % of users in a day whose game stopped answering for 5 seconds | (nothing Glitchless measures) |
| `hang_rate` | App Store | seconds hung per hour of use (p50, p90) | hitches a minute |
| `launch_time` | App Store | launch to first frame, ms (p50, p90) | time to first frame, median |
| `animation_hitch_rate` | App Store | ms of hitches per second of animation (p50, p90) | hitches a minute |
| `client_crash_rate` | Roblox | % of the sessions that ended in which the Roblox app crashed, by place version (§3k) | % of sessions that crashed |
| `client_crashes` | Roblox | how many times the Roblox app crashed (added up over the days, not averaged) | (nothing: read it when the rate is noisy) |
| `fps_p50`, `fps_p10` | Roblox | the frame rate of the median player's client, and of the slowest tenth | the same over sessions: each session's median frame rate, then the median and the 10th percentile |
| `crash_rate` | Microsoft Store | % of the devices that used a package version that day with a crash (§3m) | % of sessions that crashed |
| `unresponsive_rate` | Microsoft Store | % of those devices on which Windows reported the game not responding | (nothing Glitchless measures) |
| `crash_reports` | Microsoft Store | the crashes Microsoft counted, scaled from a sample (added up over the days) | (nothing: read it when there's no rate) |

They **disagree** when, for a version, the store's slow rendering is at least twice Glitchless's and 3 points more
(or the reverse), its crash rate twice and 0.5 points more (or the reverse), or its launch time and Glitchless's time
to first frame differ two-fold and by 500 ms. Each disagreement is a line saying which side counts more and the likely
reason: a store counts a user once a day and only on the devices it watches, Glitchless counts sessions; native
crashes and crashes before the SDK starts never reach Glitchless; Glitchless also counts a stopped game loop or a
fatal script error, which the OS doesn't see as a crash; a launch includes what runs before the SDK starts (the
engine, a splash screen). Roblox's lines are in §3k. Sessions-based measures (slow sessions, time to first frame,
frame rates) need a range of 31 days or less.

| panel `type` | fields | shows |
| --- | --- | --- |
| `store_reviews` | `store` | positive, negative and negative-about-performance reviews (any topic) by day (by hour under 3 days), each release marked; a row per release in the window: reviews, positive %, negative about performance (count and %), the store's segment (Steam Deck %), and the sessions, frame p95 and crash-free % measured on its version; the store's all-time score |
| `store_players` | `store` | players online as the store counted them each sync (Steam), next to the sessions Glitchless saw playing in that minute (for ranges of 31 days or less): `coverage_pct`, measured over counted, is how much of the game's play has telemetry |
| `store_sales` | `store` | units sold, returns (and the return rate), wishlist adds and deletes by day (Steam: from the Financial API Group key); itch.io's page as a funnel (§3l): page views, browser plays (the sessions measured on itch.io), downloads and purchases by day, each step's share of the page views, and earnings by currency; the Microsoft Store's acquisitions of the game by kind and of its add-ons by day (§3m) |
| `store_vitals` | `store` | the store's vitals version by version (newest first; by day weighted by users, or the store's latest for the version), next to the sessions, frame p95, crash-free % and the matching measures Glitchless has of the same version; the lines where the two disagree; Google Play's slowest devices and GPUs on its freshest day; the App Store's heaviest hang signatures in the latest build; the Microsoft Store's heaviest failures in the newest version (`failures`) |
| `store_score` | `store` | a store's rating, small (default size `s`; one panel per store): the average stars of the written reviews Glitchless synced in the window and how many (`synced: {average, reviews, stars: [1★…5★ counts], since, capped}`; on Steam the share positive instead), next to the store's own overall number where it has one (`overall`): the App Store's rating from Apple's public lookup, every rating with or without a review, weighted over the connection's countries, and the current version's (`{average, count, countries, day, current: {average, count, version}}`); Steam's review summary (`{desc, positive_pct, count}`); the Microsoft Store's ratings given in the window, with or without a review (`{average, count, stars, since, day}`, §3m). Google Play has no API for its overall rating: `overall` is null and a note says the number is the synced reviews' average. `notes` say which number is which |

`store` is `steam`, `app_store`, `google_play`, `roblox`, `itch` or `microsoft_store` (default: the game's first connected store). Roblox has no
written reviews: its `store_reviews` panel and query answer `{empty, why}`, its `store_score` is its thumbs up and down
(`overall: {up, down, votes, positive_pct, favorites, visits, playing, day}`), its `store_players` its players now, and
its page is its own (§3k). itch.io has none either: its `store_reviews` and `store_score` answer `{empty, why}` (itch.io
has no API for comments or ratings), its `store_sales` is its funnel, and its page is its own (§3l). The Microsoft Store's
page is its own too (§3m). A game connected to a
store gets a **page per store** on the automatic dashboard, after the Overview (`steam`, `app-store`, `google-play`):
`store_reviews`, `store_vitals` where the store reports vitals, `store_players` where the store counts players,
`frame_time` when the game sends frame times, and `store_sales` when there are sales (or, on Steam, a financial key).
A saved dashboard adds the panels like any other, and Glitchless Cloud adds the store's page to a game's saved
dashboards when the game is first connected to that store (`withStorePage`: after the first page, unless a page already
shows that store; taken off, it isn't added again). A dashboard has at most 20 pages, so a full one gets the pages that
fit (Roblox's own page before its Revenue page) or none, and the store's Integrations page says which it has no room
for (`pagesLeftOut`). A share link shows `store_reviews`, `store_vitals`, `store_players` and `store_score` (counts and
stars, never review text) and `store_sales` only when made with sums.

**Query** `store_sales`: one store's own counts by day (`store`, default the first connected one with sales) → Steam's
`{connected, store, store_name, stores, app_id, synced_at, ts, sales_series, wishlist_series, totals: {units, returns,
return_pct, wishlist_adds, wishlist_deletes, wishlist_purchases}}`, or itch.io's funnel (§3l), or `{empty, why}`; a
store with no sales answers `{connected: true, empty: true, why}`. The MCP tool `glitchless_store` reads it with
`show: "sales"`.

**The finding** (`store-reviews-<store>-<release key>`, category `reviews`), per store: of the releases in the last
30 days, the latest with 5 or more reviews since it went live (on Google Play and the App Store, 5 or more reviews of
that version), when 3 or more of them are negative about performance, and their share is 10 or more points above,
and at least 1.5 times, the share in the 30 days before it (there: of the earlier versions' reviews in those days) (z ≥ 1.64 when
there are 5 or more reviews to compare with; else a share of 25% or more). High when that share is 30% or more with 10
or more such reviews, or when the version's frame p95 is 15% worse or its crash-free sessions 2 points lower than the
version before's; else medium. Its summary counts the topics, the segment's share (Steam Deck) and the devices
reviewers show, then what Glitchless measured on the version and the one before; `evidence` has the counts,
`segment`, `devices`, `version`, `previous_version`, the performance findings to start with (`related_findings`) and up
to three short examples. The suggestion names `glitchless_compare_versions`, `glitchless_performance` with that
version, `glitchless_deck` with `measure: true` when most of these reviewers are on a Deck, `glitchless_store` for the
build, and `glitchless_store` with `show: "vitals"` on a store that reports vitals.

**Query** `store_reviews`: one store's reviews in the range (`store`, default the first connected), newest first,
filtered by `build` (a build ID, a version or a release's label), `sentiment` (`positive` or `negative`), `keyword` (a
topic, or any text), `deck=1` (Steam), `device` (part of the GPU or device name; `gpu` is the same) and `limit`
(default 20, at most 100) → `{connected, store, store_name, stores, app_id, summary, synced_at, window_reviews,
matched, negative, segment?, topics, devices, builds, reviews:[{…review, build, version}], texts_from, capped}`.
`builds` are the panel's rows. Texts are read for the range (other queries read the last 62 days), at most the latest
3,000; counts are always complete. An unknown build answers `{error, releases}`. The MCP tool
`glitchless_store` reads it.

**Query** `store_vitals`: one store's vitals (`store`, default the first connected one that reports vitals; `version`,
a version name or build number) → `{connected, store, store_name, stores, app_id, synced_at, columns:[{key, metric,
percentile, label, unit}], rows:[{version, build, latest, store: {<key>: value}, glitchless: {sessions, frame_p95,
hitches_per_min, crash_free_pct, crashed_pct, slow20_pct, slow30_pct, ttff_p50} | null, notes}], notes:[{version,
metric, store_value, glitchless_value, says}], devices, hangs, failures, about?}`, or `{empty, why}` before any. A column's `key` is the
metric, with `:p50` or `:p90` where the store gives percentiles. The MCP tool `glitchless_store` reads it with
`show: "vitals"`.

**Stored** (a pk/sk store: Glitchless Cloud's control table), under `STORE#<project>#<store>`: `R#<day>` (that day's
reviews, up to 300 KB of UTF-8: past that a review is counted but its text not kept), `RH#<month>` (review counts per
hour: up, down, down about performance, and the same in the store's segment), `PL#<month>` (players-online samples),
`SALES#<month>` and `WISH#<month>` (by day; a day the store sends again replaces what was there), `VIT#<month>`
(vitals by day; likewise), `VITV` (each version's latest vitals), `SNAP#devices`, `SNAP#hangs` and `SNAP#rating` (the
App Store's own rating; the latest snapshot of each), `SNAP#public` and `SNAP#platforms` (Roblox's public stats and its
vitals by platform, §3k; `SNAP#public` is itch.io's page too, §3l), `TRAF#<month>` (itch.io's page by day, §3l),
`SNAP#failures` (the Microsoft Store's heaviest failures; its `SNAP#rating` is its stars by day, §3m),
`RELEASES` and `NOTES` (release marks), `META`, and `X#<name>` for what the adapter keeps for
itself (Steam: its builds). Each day or month item expires 400 days after its period.

**Steam.** What a sync takes, per game, from where its last sync stopped:

| from | call | when | key |
| --- | --- | --- | --- |
| reviews | `IUserReviewsService/GetAppReviews` (newest first, every language, any purchase, by creation date) | every sync: weekly date windows of 100-review pages from an hour before the last window ended; the first sync goes back the plan's retention (at most 90 days) | none (the publisher key gives a higher rate limit) |
| the review score | `GetAppReviews` (one review, all time) | every 6 hours | none |
| players online | `ISteamUserStats/GetNumberOfCurrentPlayers` | every sync | none |
| patch notes | `ISteamNews/GetNewsForApp` (the developer's announcements, titles and tags only) | every 6 hours | none |
| builds and branches | `ISteamApps/GetAppBetas`; `GetAppBuilds` when a branch changed, else every 6 hours | every sync | publisher Web API key |
| wishlists | `IPartnerFinancialsService/GetAppWishlistReporting` (GMT days) | once a day: the last 30 days on the first, then from the day before the last | Financial API Group key |
| units and returns | `GetChangedDatesForPartner`, then `GetDetailedSales` per changed date (Pacific days, the app's packages only) | once a day; changed dates back 90 days, 20 a run | Financial API Group key |

A build's history comes from the branches: a branch whose build changed between two syncs went live in between
(`from`, the time it was seen); on a game's first sync each branch's build is dated by its creation time and marked
`approx`. When the game's sessions send their Steam build (§4c), the join knows each session's build exactly.

**Google Play** (Glitchless Cloud). The developer creates a service account in a Google Cloud project, turns on
the Google Play Developer Reporting API there, and invites the account's email in Play Console → Users and
permissions with access to the app: "View app information (read only)" and "Reply to reviews" (the reviews API asks
for it even to read; Glitchless never replies). Its JSON key is pasted in Settings and sealed. A call is signed with a
token from the key (RS256, scopes `androidpublisher` and `playdeveloperreporting`, an hour).

| from | call | when |
| --- | --- | --- |
| reviews | Android Publisher `reviews.list` (Play keeps only reviews with text, on production versions, from the last week) | every 6 hours: every page (at most 10), skipping reviews already kept (an edit keeps the first text) |
| vitals by version code | Reporting API `slowRenderingRateMetricSet`, `crashRateMetricSet`, `anrRateMetricSet`: `:query` by `versionCode`, daily, Pacific days; each set's freshest day from its own `GET` | once a day: 30 days on the first sync, then from two days before the last day read (Play fills days in late) |
| slowest devices and GPUs | the same sets on the freshest day, by `deviceModel` and `deviceGpuModel` | once a day: the ten with the most users affected (10 users or more) |
| 28-day rates (the alerts' store rule, §3e) | `crashRateMetricSet` `userPerceivedCrashRate28dUserWeighted` and `anrRateMetricSet` `userPerceivedAnrRate28dUserWeighted`, each set's freshest day, no dimension (every version) | once a day: kept as the `health` snapshot `{day, crash: {rate, day, users}, anr}` |

Play's review history beyond a week is in the monthly review CSVs in its Cloud Storage bucket (`reviews_<package>_<YYYYMM>.csv`): an import of them is a later step.

**The App Store** (Glitchless Cloud). Without a key, the public review feed of each country set (default `us`, at
most 10): 50 reviews a page, 10 pages deep (Apple refuses page 11), newest first, each with the version it was written
on and its stars, read every 6 hours until a page brings nothing new (the newest 1,500 review IDs are remembered).
With an App Store Connect API key (an Admin creates a team key in Users and Access → Integrations, with a role that
can read the app; its issuer ID, key ID and `.p8` are pasted in Settings and sealed; calls are signed with an ES256
token, 20 minutes):

| from | call | when |
| --- | --- | --- |
| versions | `GET /v1/apps/{id}/appStoreVersions` | once a day: the release marks |
| reviews | `GET /v1/apps/{id}/customerReviews` (newest first), and `GET /v1/appStoreVersions/{id}/customerReviews` for the latest 3 versions, which name each review's version | every 6 hours, from a day before the newest kept (first: the plan's retention, at most 90 days), at most 5 pages |
| hang rate, launch time, animation hitches | `GET /v1/apps/{id}/perfPowerMetrics` (iOS, all devices, p50 and p90, by version) | once a day |
| heaviest hangs | `GET /v1/builds/{id}/diagnosticSignatures` (`HANGS`) of the build players have: the newest iOS `appStoreVersion` in `READY_FOR_DISTRIBUTION` (`/v1/apps/{id}/appStoreVersions?include=build`), not the newest upload, since Apple keeps diagnostics only for App Store builds. The top 5 by weight; a 404 for that build is no hangs yet (an empty list), and no version on the App Store is no snapshot | once a day |

With or without the key, **Apple's own rating** comes from its public lookup, once a day, one call per country set
(keyless, counted in the daily keyless budget): `GET https://itunes.apple.com/lookup?id={id}&country={cc}` →
`averageUserRating` and `userRatingCount` (every rating in that country's store, with or without a review, all
versions) and `averageUserRatingForCurrentVersion` and `userRatingCountForCurrentVersion`. A country where the app isn't
sold answers no result and is left out; the rating kept (`SNAP#rating`) is weighted by each country's ratings.

The feed's and the API's review IDs differ, so adding or removing the key starts the game's App Store data again.
Apple's crash counts come from the Analytics Reports API ("App Crashes"), which an Admin must request once in App
Store Connect before any report exists: a later step.

**Not connected.** Epic, GOG, PlayStation, Nintendo and Meta Quest have no adapter (itch.io is §3l, the Microsoft Store
§3m; Xbox consoles have no analytics API, §3m).

**Glitchless Cloud.** Settings → Integrations, per game, a card per store: Steam's App ID (required) and its two
optional keys; Google Play's package name and service account key; the App Store's Apple ID (the number in its App
Store URL), its countries and the optional API key; the Microsoft Store's Store ID and its Entra app (§3m). Each card also takes the game in the project it is for (default:
every game). A credential is checked with one read when saved (the store refusing it refuses the save, saying what to
fix) and sealed like an exporter's secrets (KMS, encryption context `{project}`); it is never sent back: the dashboard
gets a hint (a key's last four characters, a service account's email, an API key's ID). A new App ID or package name
forgets the old one's data (and Steam's publisher key), and a new connection starts from nothing. Changing a connection
and syncing need the exporters' permission (Owner, Admin).

**A claimed game** (§3c) takes none of what the old team's credentials brought to the new one. A connection that has
credentials at that moment goes, with all its data. One that has none follows the game, but it may have had some until
just before, so only what the store shows anyone goes along. Each adapter names that part (`open`); anything else it
keeps counts as the credentials':

| store | follows the game | needs credentials, so it's cleared |
| --- | --- | --- |
| Steam | reviews, the review score, players online, patch notes | units and returns, wishlists, builds and branches with their release marks |
| Roblox (§3k) | players now, thumbs, favorites and visits | Robux, users, play time, retention, crash rate and frame rate by place version and platform, the overview (the next sync makes a public one) |
| App Store | the public feed's reviews, Apple's rating | versions, metrics and hangs (removing the key has cleared them already) |
| itch.io (§3l) | the page's address and title; its price and tags come back with the next sync | views, downloads, purchases, earnings |
| Google Play, RevenueCat (§3h), Stripe (§3i), the Microsoft Store (§3m) | nothing: they connect with credentials only | everything |

Where each sync stopped is cut the same way, so the new team's own credentials are read from the first day on, not from
where the old team's stopped. The connection moves marked `uncleared`. Until the clearing is done, which the claim does
right after its transaction, queries and Settings show nothing of that store; if it fails or never runs, the next hourly
sync does it, or a change in Settings, and agents aren't told the game is connected to it. A sync that was running as
the game moved keeps nothing it read. Alerts and the weekly summary (§3e) read a store's numbers only while the game is
connected to it, whatever a failed clearing left, and so does Settings: a store with no connection shows no last sync
and no numbers. A new connection clears what a failed clearing left before it is written, so if that clearing fails
too, nothing is connected. A connection is written only while its game is in the person's workspace, so one the old
team was saving as the claim went through is refused.

| route | does |
| --- | --- |
| `GET /api/projects/{p}/stores` | `{stores: {<store>: {connection: {…settings, keys: {<name>: hint \| null}, service, connectedAt, updatedAt, updatedBy} \| null, status: {at, ok, errors: [{part, error}], notes: [{part, note}], added, players, calls} \| null, data: {reviews, syncedAt, summary}}}, permissions}` (`notes`: what the store has no data for yet, which leaves the sync ok) for `steam`, `google_play`, `app_store`, `revenuecat` (§3h), `stripe` (§3i), `roblox` (§3k), `itch` (§3l) and `microsoft_store` (§3m) |
| `PUT /api/projects/{p}/stores/{store}` | Steam `{appId, publisherKey?, financialKey?}`; Google Play `{packageName, serviceAccount?}` (the JSON key); the App Store `{appId, countries?, apiKey?: {issuerId, keyId, privateKey}}`; RevenueCat `{rcProjectId, currency?, secretKey?}` (§3h); Stripe `{restrictedKey?, products?}` (§3i); Roblox `{universeId}` (§3k; `apiKey: null` removes a key saved before 14 December 2026, a new one is refused); itch.io `{url, apiKey?}` (§3l); the Microsoft Store `{storeId, entraApp?: {tenantId, clientId, key}}` (§3m); each with `service?`. A credential left out stays, `null` removes it → that store's `{connection, status, data}`. A new connection, another app or a new key syncs before answering (up to 15 seconds, counted as one of the hour's 6 syncs; a sync that fails shows as `status.errors` `[{part: 'sync'}]` and never fails the save) |
| `DELETE /api/projects/{p}/stores/{store}` | disconnects and deletes the game's data from that store |
| `POST /api/projects/{p}/stores/{store}/sync` | syncs now (6 an hour with the syncs on connecting, within 20 seconds; the hourly sync does the rest) |
| `GET`, `PUT`, `DELETE /api/projects/{p}/steam`, `POST …/steam/sync` | Steam's, as before the other stores: `{steam, status, data}` |
| `POST /api/dev/stores/sync` (or `/api/dev/steam/sync`) | the dev server only: runs the hourly sync now |

The `glitchless-stores` Lambda syncs every connected game of every store every hour, one run at a time, each game and
store under a 15-minute lease (`deploy.js` puts it up with everything else; `--stores off` leaves it out). A sync
stops for the day at 1,500 calls a game and store, and without credentials at 80,000 calls a day across every game on
Steam (Valve's Web API terms allow 100,000 and ask that only what is needed is retrieved: an ordinary hour is 3 calls
a game), 20,000 on Apple's feed and 50,000 on Roblox's public games API (which allows 300 a minute). A part a store refuses or rate-limits (`errors`) waits for the next sync from where
it was; the others go on.

### 3g. Agents across a workspace (Glitchless Cloud)

A coding agent can work across a Glitchless Cloud workspace without a browser: list and create games, read any of
them, save their dashboards and make share links. It does that with a **workspace key** (`gl_ws_…`), which acts for
the person who approved it, with their current role, and within its scopes:

| Scope | What it allows |
| --- | --- |
| `read` | Every game's queries, and sending the Glitchless team feedback (`glitchless_feedback`, below) (always included) |
| `dashboard` | Save a game's dashboard |
| `manage` | Create and rename games and their public keys, make and revoke share links |
| `sourcemaps` | Upload a web game's source maps |
| `delete_games` | Delete a whole game, its name typed again (§6b). Never a default: a key has it only when its person ticked "Delete games and their data, for good" making it in Settings, approving an agent's sign-in, or connecting an app (OAuth offers it, unticked), and only an Owner or Admin can. Keys made before it existed don't have it; a new key or connecting again gives it |

A workspace key never deletes a game's data piece by piece (`DELETE /v1/data` takes a secret key with `delete`, or a
member's session; `delete_games` doesn't count on `/v1/`), never touches billing or people, and deletes a whole game
only with `delete_games` and its name typed again (§6b): an agent reads what players write (bug reports, store
reviews), so deleting is the person's to turn on. It stops working when it's revoked (Settings → Keys & access, or
Agents & MCP) or when its person leaves the workspace, loses `dashboard`, `manage` and `sourcemaps` if their role
drops to Viewer, and `delete_games` if it drops below Admin.

**Keys & access.** Settings → Keys & access lists everything that can reach a game in one place: the workspace's
keys (agents that signed in, apps connected over OAuth, keys made for CI), the game's ingest keys (`gl_pub_…`) and
secret keys (`gl_sk_…`, scopes `read` plus any of `dashboard`, `sourcemaps`, `delete`), and its share links (§3c),
each with who made it, when it was last used and when it ends, and Revoke. It makes the key for a job in one step:
connecting a coding agent (`glitchless-mcp login`, or a workspace key for CI), the game's ingest key, a source map
key (`read` + `sourcemaps`). The lists come from the control API, unchanged but for two fields:

| Route | Each key |
| --- | --- |
| `GET /api/workspaces/{ws}/agent-keys` | `{id, name, scopes, status, hint, via, client, createdAt, createdByName, revokedAt, expiresAt, lastUsedAt}`: `via` is `connect` (an agent's sign-in), `oauth` (an app connected by URL, `client.host`) or `settings`; `expiresAt` is null but for an app's key, which moves on while the app keeps refreshing its tokens. Owners, Admins and Developers get every key, anyone else their own |
| `GET /api/projects/{p}/keys` | `{id, kind, name, scopes, status, hint, token?, createdAt, createdBy, revokedAt, lastUsedAt}`; `token` only for an ingest key, which isn't secret |

`lastUsedAt` (ISO, or null for never) is when a key last read, sent data or signed in, or a link was last opened.
Each server stamps a key at most once every ten minutes, so it's right to about ten minutes.

**Signing an agent in** is a device flow, like `gh auth login`:

1. The agent calls `POST /v1/agent/connect` with `{ client }` (what it calls itself) and gets `{ device_code,
   user_code, verification_url, expires_in, interval }`. The code lasts 10 minutes.
2. It shows the person `verification_url` (`…/#/connect?code=XXXX-XXXX`). Signed in there, they check the code,
   pick the workspace and the scopes, and approve or decline. Anyone in the workspace can approve: a Viewer's
   approval gives `read` only, and the other scopes take an Owner, Admin or Developer (`delete_games`, unticked
   unless they tick it, an Owner or Admin), as does making a key in
   Settings → Keys & access. There, Owners, Admins and Developers see and revoke every key, and a Viewer the ones
   they approved.
3. The agent polls `POST /v1/agent/connect/poll` with `{ device_code }` every `interval` seconds: `pending`,
   `slow_down`, `denied`, `expired`, or `approved` with `{ token, workspace, scopes }`, which comes back once.

`npx -y glitchless-mcp login` does all three and saves the key; the MCP server's `glitchless_sign_in` tool does it
from inside a chat. The saved key goes only to the origin it was saved for: with `GLITCHLESS_URL` set to another
server (a meetup's own box), the MCP server connects without a key, and if that server answers 401 the tool's error
says where the saved sign-in is for and to set `GLITCHLESS_API_KEY` for this server. `GLITCHLESS_API_KEY` always wins.
The Claude Code plugin leaves `GLITCHLESS_URL` unset unless the person sets it, so the saved sign-in is used, and
`http://localhost:7777` only when there is none. A server that can't be reached is named in the error, with what to do.
`glitchless-playtest` reads the same saved key by the same rule (§5f).
From inside a chat, a client that can open a link for the person (URL elicitation, below) is asked to open
`verification_url`, its message starting with the code to check on the page; once the person has opened it, the call
waits up to 100 seconds for the approval and answers signed in, or still waiting (call again). A client that can't
open links, or a person who doesn't open it, gets the link and the code to show them, as before. How long the code
works is from `expires_in`. The MCP server (and `login`) shows or opens `verification_url` only when it's the
server's own page: https on the API's host or its site (the API at api.glitchless.gg, the page at app.glitchless.gg),
or plain http only between two addresses on this computer; anything else fails and nothing opens. Two sign-in calls
at once share one code and one page.

**With the key**, sent as `Authorization: Bearer gl_ws_…` or in `x-glitchless-api-key`:

| Route | What | Scope |
| --- | --- | --- |
| `GET /v1/agent/whoami` | The key's workspace, role, scopes and games | read |
| `GET /v1/agent/games` | Every game: id, name, client token, the services reporting to it, and for a game that has sent no play the stores it's connected to (`stores`, §3f; left out when there are none, or they can't be read just now). The demo game has no client token: `note` says it's read-only sample play instead. `plan` is the workspace's room for games: `{name, games, limit}`, the demo game not counted, and with none left `full`, which says what makes room (left out when the plan can't be read just now) | read |
| `POST /v1/agent/games` | `{ name }` → the new game, its client token and the intake URL; `{ demo: true }` → the demo game (below), with `note` and no client token or intake URL | manage |
| `GET /v1/agent/games/{game}` | One game | read |
| `PATCH /v1/agent/games/{game}` | `{ name }` (60 characters at most) renames it, as Settings does (`glitchless_create_game`'s `rename`): its client token, service and data stay; later calls find it by the new name → `{ game: {id, name} }` | manage |
| `DELETE /v1/agent/games/{game}` | `{ name, id? }`, the game's name again, deletes it and everything stored for it, as Settings does (`glitchless_create_game`'s `delete`, §6b). Its person must be an Owner or Admin. When another game in the workspace has the name, `id` (this game's) must come too → `{ deleted: {id, name}, done }` | delete_games |
| `GET /v1/agent/games/{game}/shares` | Its share links | manage |
| `POST /v1/agent/games/{game}/shares` | `{ service, page, name?, days?, sums?, bots?, from?, to? }` → the link (shown once); `bots` for a game check (§5h) | manage |
| `DELETE /v1/agent/games/{game}/shares/{id}` | Revoke one | manage |
| `GET /v1/agent/games/{game}/known` | Its known findings (§3e) | read |
| `POST /v1/agent/games/{game}/known` | `{ finding, note, until?, until_worse? }` marks one known; `{ finding, clear: true }` clears it. Its person must be an Owner or Admin, as for the alert settings (`glitchless_mark_known`) | manage |
| `GET /v1/agent/games/{game}/resolved` | Its resolved errors (§3e) | read |
| `POST /v1/agent/games/{game}/resolved` | `{ fingerprint, note?, any_version?, all_sessions? }` resolves one (404 `ERROR_NOT_FOUND` when no issue has it over the last 90 days); `{ fingerprint, clear: true }` unresolves it. Its person must be an Owner or Admin, as for the alert settings (`glitchless_resolve_error`) | manage |
| `GET /v1/agent/games/{game}/testers` | The players and sessions marked as its team's own play (§3e Testers) | read |
| `POST /v1/agent/games/{game}/testers` | `{ player, note? }` or `{ session, note? }` marks one, so its sessions read as `tester` in every query (404 `PLAYER_NOT_FOUND` or `SESSION_NOT_FOUND` when it sent no session in the last 30 days); `{ player or session, clear: true }` unmarks it. Owner or Admin, as for the alert settings (`glitchless_mark_known`'s `player` or `session`) | manage |
| `GET /v1/agent/games/{game}/alerts` | Its alert settings, the last 20 sends and the defaults, as `GET /api/projects/{p}/alerts` answers them (§3e; `glitchless_alerts`) | read |
| `POST /v1/agent/games/{game}/alerts` | Any of `{ rules: {rule: bool}, weekly, email, env, webhook: null }`, as the dashboard's `PATCH` takes them; `webhook: null` removes the webhook. A webhook URL is refused (`WEBHOOK_IN_SETTINGS`): the person pastes it in Settings → Alerts, so it never passes through a chat. Owner or Admin (`glitchless_set_alerts`) | manage |
| `POST /v1/agent/games/{game}/alerts/test` | A test alert to every channel → `{ sent }`, 10 an hour (`glitchless_set_alerts` with `test: true`) | manage |
| `POST /v1/agent/feedback` | `{ message, type, impact, tool?, task?, expected?, actual?, engine?, app?, mcp? }`, an agent's report to the Glitchless team (`glitchless_feedback`, below) → `{ id }`. 400 `INVALID_FEEDBACK` or `TOO_LONG`, 429 `TOO_MANY_REPORTS` past 20 a day from the workspace | read |

**The demo game** is Zoomies (demo), a week of Zoomies' sample play (about 615 sessions, about 70 a day and twice that
in the last day, with Zoomies' dashboard), so someone who connects an app before they have a game can try every tool on something real. Every new
workspace starts with it: a first sign-in (not one through an invitation) makes it in the person's own workspace
(`GLITCHLESS_SEED_DEMO=0` turns that off), and it isn't counted as a game made. A workspace has one; it takes no room
from the plan's games, its sessions aren't the plan's, and games list it with `demo: true`.

Its play isn't stored. Every demo game answers the same week, held in memory by each of Glitchless Cloud's server
processes and moved in time so it ends at the read: whenever it's read, from the moment it's made to years later, and
over any window. Players are still playing at the read: its service is listed with a `last_seen` in the read's minute,
and `players_now` counts the week's sessions that sent in the last two minutes. Its 1.1.0 came out 20 hours before the
read, and since then its players come in pairs, one on 1.0.0 and one on 1.1.0 playing alike, so any window ending at
the read compares the two versions on the same play. Every window from half an hour to the whole week names the three
planted problems: the vacuum on level 2 where most players die, the TypeError reading `velocity` in about a fifth of
sessions, and level 2's shader-compile stutter in 1.0.0, which 1.1.0 removes ("1.1.0 vs 1.0.0: improved"); a quarter
of an hour (about ten sessions) names the stutter, the TypeError and 1.1.0's improvement. A window longer than a week
finds the same week and nothing before it, and one longer than 400 days is answered over 400 days, as the lake answers
any game. Session IDs (`s_demo_001`…) carry no dates and stay the same from one read to the next,
so a session marked as testers' stays marked. Only the demo's reads of play come from the week: its dashboard, maps and
branding are kept as any game's are, and its marks (known, resolved, testers) are its workspace's own. Its players
keep hitting the TypeError, in no version after 1.1.0: resolved, it stays resolved, and resolved for any version, it's
back within hours. It has no client token, since it takes no events: none is made with it, its keys list none and
none can be made for it (400 `DEMO_GAME`), the agent API and the game lists give `note` in its place (read-only sample
play; make a game of your own to send data), `glitchless_create_game` naming it makes nothing and says the same, and
the dashboard's Get started and Keys & access say how to add the person's own game. A demo made before this has one,
listed nowhere, and intake answers it with 403 `this is the demo game's client token, and the demo game is sample play
that takes no events. Make a game for yours …`. The scheduled alerts check skips demo games, so a demo game sends no
alerts. A demo game made when its week was still stored kept it in the lake: it's never read, and goes when the plan's
retention ends, or at once if the demo is deleted.

When the demo is a workspace's only game, `glitchless_list_games` says it's sample play and how the person's own game
gets in (with `glitchless_create_game` when the key may `manage`, otherwise where in the dashboard). In a workspace with no games at all (one from before),
it says how to make one (with the demo game when the key may `manage`, otherwise where in the dashboard and how to
connect again with that scope), and a game that hasn't sent data gets a `next_step`: its client token, the intake and
where the setup steps are (`glitchless_create_game` with `game` and `engine`, below; on a connection that may only
read, which has no such tool, `docs/agent-setup-prompt.md`). When such a game is connected to a store, its row has
`stores` and its `next_step` first names them and the tools that have their numbers (`glitchless_store`,
`glitchless_revenue`, `glitchless_dashboard`): "No play yet: Cave Run hasn't sent a session, but it's connected to
Roblox. …", then the setup steps.

**Which game a tool call is about.** With a workspace key every MCP tool takes `game`, by name or id, or by a
service only one game sends as (what answers call it): the call then reads that service, unless it names another. That
name isn't kept for later calls, and doesn't delete or rename a game. A call that names
none reads the workspace's only game of its own, or its demo game when it has no other; with two or more of its own it
is refused, naming them (`game_not_named`, below). `GLITCHLESS_GAME`, where the server sets it, comes before those, and
on stdio (`glitchless-mcp`, one agent per process) the game the last call named comes first. Over HTTP (the hosted
server and `glitchless-mcp serve`) nothing is kept between calls: whichever server instance gets a request answers it, and one sign-in serves
every conversation its person has, so a kept game came and went with the instance and could carry one conversation's
game into another's. The `game` parameter's description says which: over HTTP, with two or more games, name it in every
call (or, on `serve` with `GLITCHLESS_GAME`, that a call that names none reads that game); on stdio, later calls keep it.
A call that names no game decides the default on the workspace's games as they are then, not on the list a server
keeps for 30 seconds: a second game made since, on another instance, in the dashboard or in another conversation, makes
it a question, where the old list would have sent the call, a write included, to the first game. A call decides its
game once, so all its queries read that one game. A rename or a delete (`glitchless_create_game`) always names its
game. A write's answer says which game it changed (`Marked f_1 as known in Skyward`), so an agent that meant another
game can tell. `glitchless_list_games` says which game a call that names none reads (`GLITCHLESS_GAME`'s, or on stdio
the one the last call named, else the default), that it must name one, or that the game `GLITCHLESS_GAME` names isn't in
the workspace.

**Collection status.** On Glitchless Cloud, `glitchless_list_games`, `glitchless_triage` and
`glitchless_compare_versions` explain an active pause even when no sessions have arrived. Game entries from
`GET /v1/agent/games` can carry `collection: {reason, resets_at}` for a limit or
`collection: {reason: "rate_limit", observed_at}` for an intake 429 in the last five minutes. Times are UTC.
Authenticated game and workspace read keys get the same status as JSON in `X-Glitchless-Collection` on the
`services`, `findings` and `versions` queries. Demo games, public shares and claim links omit it. A recent 429
can delay events and does not establish that any were lost.

**Nothing to read yet** is an answer, not an error: MCP clients count a tool error as a failed call, and it's where a
new developer's first call lands. A read (a tool marked `readOnlyHint`) in a workspace with no games answers as
`glitchless_list_games` does there. One about a game that hasn't sent data answers with that game's `next_step` and,
beside it, the demo game to try every tool on meanwhile (`game: "Zoomies (demo)"`, or `glitchless_create_game` with
`demo: true` when there's none and the connection may `manage`); for the demo game itself, which always lists its
service on Glitchless Cloud, that its sample play can't be read just now and to ask again (an older server, whose demo's
week was read a few minutes after it was written). Without a workspace it says how to add the SDK. The tools that read a
game's stores (`glitchless_store`, `glitchless_revenue`, `glitchless_dashboard`) answer such a game from the stores it is
connected to (§3f): first that it hasn't sent any play, so no session or player was measured, then the stores' numbers
under the game's name. With no store connected they answer as any other read. Every other read of a game with a store
(`glitchless_triage`, usually the first) answers with its `next_step`, which names the store and those three tools before
the setup steps; a key for one game, which doesn't know its name, gets the same about "this game". A write that the empty state stops (a share
link to a board of a game with no data, alerts in a workspace with no games) is still an error, saying the same and, for a game
with no data, to name the service it will send as.

**Tool errors in the log.** The hosted server leaves one line in its request log per tool call that answers with an
error, `{"type":"tool_error","tool","kind"}`: the tool's name and a fixed word for why, never the call's arguments, a
game's name or anything else a developer typed. The kinds: `invalid_arguments` (the arguments don't fit the tool's
schema, so the MCP SDK answered before the tool ran), `game_not_named`, `game_not_found`, `no_games` and `no_data` (a
write the empty state stopped), `needs_workspace`, `deadline`, `busy` and `busy_own` (a read Glitchless refused, §3),
`call_timeout` (a call's reads took more than 27 seconds together), `http_<status>` (an answer that wasn't ok),
`api_<code>` (one with a code, such as `api_plan_limit`), `network` (the Glitchless API couldn't be reached, on a
server that reaches it over the network), `internal` (a fault in the server's own code) and `refused` (the tool turned
down the call as it was made, such as `glitchless_set_alerts` with nothing to change). A tool that adds to an error's
message keeps its kind: the Free plan's one game is `api_plan_limit`. A call that answers but couldn't do what it was
asked leaves a line too: `glitchless_create_game` with `engine` on a plan with no room gives the steps but makes no game
(`api_plan_limit`). A read that answers with nothing to read yet leaves none. On stdio nothing is logged.

**Setting a game up from the connection alone.** Someone who connected Glitchless in claude.ai or ChatGPT, then says
"Set up Glitchless for my game in this folder" in a coding agent that has the connection and no Glitchless skill, gets
the steps from the tools themselves; nothing is fetched.
- **`glitchless_create_game` with `engine`** (`unity`, `godot`, `unreal`, `threejs`, `roblox`, `phaser`, `babylon`,
  `playcanvas`, `gamemaker`) **or `files`** (what the agent found in the game's folder: file names at its root and
  `package.json` dependencies, which name the engine; a native engine's project file wins over a `package.json`)
  answers with the instrument skill cut to that engine, up to 50,000 characters: where the game sends (the intake URL
  and the game's client token), getting the SDK, the skill's settings, the engine's reference with the sections it
  borrows from other references, for Godot the parts of the addon's README it sends the agent to (each up to its
  first sub-heading: what an agent looks up, such as every `init` option, stays in the file, named by its
  headings), the game's own metrics, jam rooms and the report. Links the agent can't follow become GitHub addresses.
  - With `name`, the game is made first; with `game`, it's one already in the workspace; with neither, the steps say
    how to get a client token and list the games already there.
  - **A name already in the workspace returns that game** (whatever its capitals), with or without `engine`, instead
    of making a second one: the game the person named on the connect page is the one their agent sets up.
  - When the game can't be made (the Free plan has room for one game), the steps still come, with the reason and the
    games already there. Without `engine` or `files` the same error names those games. On Glitchless Cloud the reason
    names the plan with room for more, its price and where an Owner upgrades: from Free, Indie's 10 games for $19 a
    month at `app.glitchless.gg/?plan=indie`, which goes straight on to Checkout.
  - When `files` name no engine, nothing is made and the answer is the skill's table of what to look for.
  - **A page with no engine's sign beside it** (an `.html` file at the folder's root) is a game in plain HTML and
    JavaScript (`html`), ranked below every engine: a Three.js, Phaser, Babylon.js or PlayCanvas project with an
    `index.html`, or a Unity, Godot or GameMaker web build (by its build files, such as `TemplateData/`, a
    `.framework.js` or `html5game/`), stays that engine, and so does a page whose `files` include the engine's address
    on a CDN (the last parts of a URL's path count as file names). Beside a Reddit app's signs alone, the game is the
    Reddit app and its client's page (`src/client/index.html`) is `html` too: Reddit's steps come first. A page deeper in the folder (`docs/`, `coverage/`) isn't a game, and a sign of
    a toolkit Glitchless has no SDK for (`Cargo.toml`, `pubspec.yaml`, `conf.lua`, RPG Maker, Construct, Defold) means
    no engine. Its steps load the SDK's script build by a script tag and change only the page, so an agent in a chat
    that has the game's HTML does them there and hands back the whole file; the sentence below is for when it doesn't
    have it. In a Reddit post the SDK is installed and imported instead, since Devvit runs only its app's own scripts.
  - The demo game has no code to set up, and is refused.
  - Without a workspace (the open-source server), the steps name the server the MCP server reads: on this computer,
    `gl_pub_dev` and how to start one, or how to sign in to Glitchless Cloud instead.
  - **An agent that can't carry the steps out** (a chat in claude.ai, ChatGPT or a phone app, with no shell or way into
    the game) is told, before anything else, not to walk the person through them by hand, nor to ask them to copy
    files, insert models or paste scripts, and to give them one sentence for Claude Code or any coding agent in the
    game's folder: the setup prompt by its address, with the intake URL and the game's client token (the connect
    page's sentence). For Roblox it adds what only the person can do for a place that lives only in Studio: turn on
    Studio's MCP server and their agent's switch under Quick connect, or, if they can't, sync one Folder with Script
    Sync and paste one line into the command bar (the Studio installer, §5e). `glitchless_list_games` gives the same sentence
    with a game's `next_step`, and when the workspace has no game of its own. Only where the game sends to a server a
    chat can reach: on this computer the agent is local.
- **`glitchless_dashboard` with `guide: true`** answers with the dashboard skill and its two references (example
  dashboards, panels for each kind of game), up to 45,000 characters, whether or not the game has sent data.
- The text is `packages/mcp/src/skills.js`, a copy of `plugin/glitchless/skills` (instrument, dashboard, triage and
  deck) and the Godot addon's README that `node scripts/sync-agent-plugin.mjs` writes (`--check`, in `npm test`,
  fails when it's behind), so the npm package, the Claude Code plugin's bundle and the hosted server all carry it.
- The server's instructions tell an agent to call `glitchless_create_game` first when asked to add Glitchless to a
  game; a connection that shows only the read tools is told the setup prompt's address instead.

**The server's instructions** are what an agent reads before any tool. Claude Code keeps 4,096 characters of them
(2,048 before v2.1.296), and with tool search they and the tools' names are all it loads at the start, so they stay
under 2,048 characters on every connection (`packages/mcp/test/instructions.test.js`). In order: what Glitchless is
and which tasks its tools are for; `glitchless_create_game` first to set a game up (on a read-only connection, the
setup prompt's address); the connection (the workspace, and to say first that a game hasn't sent data, with its
`next_step`; on this computer, `glitchless_sign_in`); `glitchless_triage` first to read a game, then a few words per
area naming its tool; `glitchless_playtest` before and after a change (on this computer); `glitchless_compare_versions`
after shipping; and feedback, last. They name only tools the connection has. Everything else is in each tool's own
description and in the skills: what to do about a game with no data is `glitchless_list_games`', bumping the version
before comparing is `glitchless_compare_versions`', and the running game's own measures (WebMCP's live tools, a
build's `--glitchless-measure`, the Unreal Toolset's Measure) are `glitchless_performance`'s. Claude Code also cuts each
tool's description at 4,096 characters, so every one fits (the same test), stating what the tool does and every limit an
agent can run into; what each mode or option gives in detail is in that parameter's description, which isn't cut
(`glitchless_store`'s `show`, `glitchless_playtest`'s `check_url`), and how to design a dashboard is
`glitchless_dashboard`'s `guide`.

**Skills over MCP.** The MCP server serves the Glitchless skills through MCP's Skills extension
(`io.modelcontextprotocol/skills`, SEP-2640; `packages/mcp/src/served-skills.js`, with the MCP SDK's
`SkillsExtension`): it declares the extension, answers `skills/list` and `skills/get`, and serves each file at
`skill://<skill>/<path>` through `resources/read` (and `resources/directory/read`), each listed with its size and
SHA-256 digest, which a client checks. A client that loads skills from its MCP servers gets the plugin's skills
without the plugin. One that doesn't still sees them as resources, if it reads resources: the `SKILL.md` files in
`resources/list` and the `skill://{+path}` template; it gets the same text from `glitchless_create_game`'s `engine`
and `glitchless_dashboard`'s `guide`.
- **Which skills.** A connection is served the skills whose tools it has: `triage` on every connection,
  `instrument` (which starts with `glitchless_create_game`) with `manage`, and `dashboard` (which ends with
  `glitchless_set_dashboard`) with `dashboard`. `glitchless-mcp` on this computer adds `deck`, which sends builds
  to a Steam Deck on its network, next to its `glitchless_deck` tool. A connection with no skills to serve declares
  no extension and no resources. Each skill is the plugin's word for word, under the plugin's name, built from
  `skills.js` when the server starts, so the hosted server reads nothing from disk. The one list of skills, where each
  goes and the scope it needs, is `SKILLS` in `scripts/sync-agent-plugin.mjs`, which copies it into `skills.js`; a
  folder in `plugin/glitchless/skills` that isn't in it fails the sync. The triage skill's playtest steps use
  `glitchless_playtest`, which only the server on this computer has, and otherwise the same playtest's command line,
  `npx -y glitchless-playtest`, run in a shell.
- **In Claude Code** (v2.1.331 or later, a direct connection to Anthropic) a server's skills show as
  `/<server>:<skill>`: `/glitchless:triage` for a server added as `glitchless`, `/claude_ai_Glitchless:triage` for the
  claude.ai connector. Its limits are 100 skills a server, 100 KB a text file and 400 KB a skill, and it loads no
  skill with WebP files or anything under `dist/`; `packages/mcp/test/skills.test.js` lists and reads every skill
  through the SDK's `SkillsClient` and checks them. Its skill listing has a budget (a share of the context window):
  past it, descriptions are kept for the skills the person uses most, and the rest show by name only.
- **Duplicates.** A plugin that carries the skills runs its server without them: the Claude Code plugin and the
  DeepSeek Harness plugin run `glitchless-mcp --no-skills` (`glitchless-mcp serve --no-skills` too), and the hosted
  server serves none at `/mcp?skills=off` (the OAuth resource is still `/mcp`). The plugin for Codex, Cursor and
  Antigravity (`plugins/glitchless`) still points at `/mcp`: none of those apps is known to load skills from MCP
  servers yet, and a new URL could make existing installs connect again. Someone in Claude Code with both the plugin
  and the claude.ai connector sees both `/glitchless:triage` and `/claude_ai_Glitchless:triage`, which is fine.
- **No news.** The skills never change while a server runs: it says `resources: { listChanged: false }`, as it does
  for tools, so a client opens no stream to wait for changes.
- **Never in the way.** If the SDK refuses a skill (the sync script runs the same strict check first), or a later SDK
  loads or attaches catalogs differently, the server serves no skills, says why on stderr, and its tools work as
  before. `glitchless-mcp` takes `@modelcontextprotocol/server` `~2.4.0`, since attaching an extension is still
  experimental in the SDK.

**Feedback to the Glitchless team.** `glitchless_feedback` is how an agent tells the people who make Glitchless about
a bug, a dead end, something missing or an idea while it works: not players' bug reports (§2), which go to a game's
developer. It's the one tool that belongs to no game's area. Its description and the server's instructions tell an
agent to send one when a Glitchless tool answered an error it couldn't get around, a setup step didn't work in the
game's engine, the person asked for something Glitchless can't do, or an answer misled it; to leave out secrets, keys,
player data and the person's code beyond a few lines; and, at the end of its turn, to tell the person what it sent and
the report's ID, and that they can write to support@glitchless.gg if they want an answer. It may send without asking
first (the MCP server's one switch, `FEEDBACK_ASKS_FIRST`, makes every place say to ask first), and never once the
person has said not to. Signed in to the hosted server from ChatGPT, it asks first, showing what it would send:
OpenAI's plugin review holds that a tool acts only within what the person asked for. The hosted server knows the app
from the bearer token, by the host its sign-in answers on (chatgpt.com, openai.com) or the name it signed in under
(ChatGPT, OpenAI, Codex), a name Glitchless Cloud takes only from OpenAI's own hosts or the person's own computer
(oauth.js). On stdio nothing says which app runs it, so it doesn't change there. The instructions say it last, in one
sentence; the tool's description says it all again.

| Field | What |
| --- | --- |
| `message` | What happened, or the idea, in plain words (required) |
| `type` | `bug` (Glitchless did something wrong), `friction` (it worked, the long way round), `missing` (something Glitchless can't do) or `idea` (required) |
| `impact` | `blocked` (the agent couldn't finish), `worked_around` (it finished another way) or `minor` (required) |
| `tool` | The Glitchless tool or setup step it was on, one line, 100 characters at most |
| `task`, `expected`, `actual` | What the person wanted, what the agent expected, what happened instead (an error as it came) |
| `engine` | The game's engine, one line, 40 characters at most |
| `app`, `mcp` | Sent by the MCP server, not the agent: the app as it named itself (`{ name, version }`; over HTTP before the 2026-07-28 protocol, its connection's name) and `{ version, transport }`, glitchless-mcp's version and `stdio` or `http` |

- **Limits.** A report is at most 4,000 characters in all (every text field together), and a workspace sends at most
  20 a day (UTC days; a report refused or not written takes none of them). Free text keeps its lines; control
  characters go.
- **Keys removed.** The MCP server replaces secrets with `[key removed]` before it makes a GitHub link or sends a
  report, and Glitchless Cloud does again, in the text and in the app's labels, before it keeps one: Glitchless's own
  keys (every `gl_…_` key but a game's public `gl_pub_` client token, even run into a name), Stripe's and RevenueCat's
  `sk_`/`rk_` keys and Stripe's `whsec_` webhook secrets, Anthropic's `sk-ant-`, OpenAI's `sk-` and npm's `npm_`
  tokens, AWS access key IDs and secret access keys (named as such, or standing alone: 40 characters with both cases
  and a digit, `/` or `+`), GitHub's and Slack's tokens, Discord and Slack webhook addresses, JWTs, bearer tokens and
  private keys.
- **Signed in to a workspace** (any workspace key, whatever its scopes: a Viewer's agent can send too), the MCP server
  posts it to `POST /v1/agent/feedback` and answers with its ID (`fb_` and 10 characters). Glitchless Cloud keeps it a
  year with ids only: the account, the workspace and the key that sent it, never a name, an email address or the key's
  name (a key's default name is its computer's), and whether it came through the hosted MCP server (its own requests
  are marked in process, which no outside request can be). It counts it in Glitchless's own analytics as
  `feedback_sent`, with its type, impact and the app's name only, never what it says. Nothing of a game goes with it:
  no game, data, players or keys. Nothing is emailed: support reads the reports (below), and anyone who wants an
  answer writes to support@glitchless.gg.
- **Anywhere else** (the open-source server, a key for one game, a Glitchless server without the route, or a
  workspace past today's 20), nothing is sent: the tool answers with a link to a new GitHub issue on
  glitchless-gg/glitchless filled in with the report (its title the type and first line, the rest in the body, cut to
  fit a 6,000-character address), for the person to read and submit, and says the issue is public. A signed-in agent
  whose server refused the report is told the server doesn't take feedback, not to sign in.
- **Kept** as `FEEDBACK#<YYYY-MM-DD> <createdAt>#<id>`, by the day it came, with its person's index
  `USER#<userId> FEEDBACK#<id>` (`{ day, at }`, which closing their account follows, §6c), both expiring a year on;
  and the workspace's count of the day as `WS#<ws> FEEDBACK#<YYYY-MM-DD>` (two days).
- **Read by support** with Glitchless Cloud's feedback script: the last `--days` days (7 unless told), newest first,
  `--type` and `--impact` to pick, `--json` for one per line. It reads a day's partition at a time, never the whole
  table, and prints what the agent wrote, its type, impact, tool, task, expected, actual and engine, the app, hosted or
  local, the day and the ID: never an id or a name of a person, workspace or key.
- **Marked by support** with the same script once something is done about it, kept on the report as
  `resolution: { status, on, commits?, note }`: `--fixed <id> --commit <hash>[,<hash>] --note "…"` (what changed; each
  commit must be in the checkout), or `--no-fix <id> --note "…"` (why not), dated the UTC day it was marked. Marking
  again replaces it, `--reopen <id>` takes it off, and `--status open|fixed|no_fix` lists by it. The mark goes with
  the report.

**Connecting an app by URL** (`#/connect?request=…`, oauth.js) is one page and one button: where connecting goes back
to, and what the app can do, every scope it asked for on (the person can turn any off: "Change what it can do"). An app
going back to claude.ai, claude.com, chatgpt.com or chat.openai.com is named by that address; any other shows the full
redirect address, and one whose details nobody publishes gets the warning that it named itself. The workspace menu
shows only to someone in more than one. An app in a browser then gets one more page before going back: a few optional
questions about the person's game, adding it, and the sentence to paste into Claude Code or any coding agent in its
folder: the setup prompt by its address with the intake URL and, once the game exists, its client token ("Add
Glitchless to my Roblox game "Palm Bay" by following …/docs/agent-setup-prompt.md, with the intake URL … and the client
token …"). Someone who says Roblox is also told the one thing only they can do for a place that lives only in Studio:
turn on Studio's MCP server and their agent's switch under Quick connect. The demo game is one line under it. That
page's button approves the request, because the code that takes the person back lives two minutes.

Every other `/v1/` route (queries, `/v1/dashboard`, source maps) takes the same key with the game named in
`x-glitchless-project` (or `?project=`). A secret key (`gl_sk_…`) reaches only its own game: a request may name the
game it means in `x-glitchless-game` (its name or id, URI-encoded; the MCP server sends the `game` a call names), and
one that names another game is refused (403, "this key is for the game "Starlift" only…"), so a write meant for
another game never lands on the key's. Without the header the key reads its game as always. `/v1/agent/` reads no
cookies and sends no CORS headers: it's for programs, not web pages. In the browser, the dashboard registers the same abilities as WebMCP tools
(`document.modelContext`), acting as the signed-in person.

**Tasks and questions over MCP** (protocol 2026-07-28). Two things an MCP client may say it handles, each on the
request itself, in `_meta["io.modelcontextprotocol/clientCapabilities"]`. A client that doesn't say so gets exactly the
answers it got before.

- **Tasks** (the `io.modelcontextprotocol/tasks` extension), on stdio only. `glitchless-mcp` lists the extension in
  `server/discover`'s `capabilities.extensions` (not in `initialize`'s, as an older client can't take a task); the
  hosted server and `glitchless-mcp serve` don't, since a server per request can't keep work going after it answers. `glitchless_playtest` (game checks too) is the one tool that
  runs as a task. Called with the extension in the call's capabilities, a call still running after 1.5 seconds answers
  with `{ resultType: "task", taskId, status: "working", statusMessage, createdAt, lastUpdatedAt, ttlMs, pollIntervalMs:
  2000 }` (the SDK adds an empty `content`), and the work goes on; one that ends sooner (an error at once) answers as
  before. One run at a time in a project (the folder the server runs in), task or not: a second call while one runs
  is refused at once, since two would fight over the GPU and both write `latest.json`. `tasks/get { taskId }` → the task (`resultType: "complete"`), `statusMessage` the run's latest step, and once
  it's `completed` the tool's result in `result` (a tool error too, with `isError`). `tasks/cancel` → `{}`: the task is
  `cancelled` at once and the run stops (the browser closes, the build and what it started are killed, Studio's play
  test stops with its attributes back) and saves nothing; cancelling a finished task changes nothing. That takes
  glitchless-playtest 0.5.0 or later beside the MCP server: with an older one the task says it asked the run to stop,
  and the run plays to the end in the background and saves as usual. `tasks/update` → `{}` (no Glitchless
  task asks for input). `ttlMs` runs to an hour after the work ended: a finished task is kept that long, in the
  server's memory, so it's gone when the agent's session ends. A request whose capabilities don't name the extension
  gets -32021 with `data.requiredCapabilities`; an unknown task -32602. The task ID is a random UUID. Cancelling the
  call in its first 1.5 seconds, before it answered, stops the run too; a call that isn't a task runs to the end when
  its client gives up on it, as before (a baseline is still saved). Such a call answers within 50 seconds, since many
  clients give up on one after a minute: with the result, or that the run is still going and its latest step. The run
  goes on in the server, and `glitchless_playtest { wait: true }` (other arguments ignored) answers the same way until
  the result comes, which it keeps until the project's next run or the server ends; it never plays again, and it's an
  error when no run was started. Claude Code 2.1.332 takes tasks in an
  interactive session (it shows the playtest as a background MCP task and can stop it), and not when run headless
  (`claude -p`).
- **Questions for the person** (elicitation), stdio and hosted. A tool asks by answering `resultType:
  "input_required"` with an `elicitation/create` in `inputRequests` and a `requestState`; the client asks the person
  and calls again with `inputResponses` and the same `requestState`, so nothing is held between the two requests. On
  an older stdio connection (`initialize`) the SDK sends the `elicitation/create` itself and calls the tool again. A
  tool asks only a client that said so: `elicitation.url` for a page to open, `elicitation.form` (or a bare
  `elicitation: {}`) for a form; on 2026-07-28 from the request's own capabilities, on an older stdio connection from
  what it said connecting. Over HTTP an older client is never asked: no server there could take its answer. A
  `requestState` that decides anything is sealed (HMAC-SHA256: on stdio with a secret of the process, over HTTP with a
  key derived from the connection's workspace key, which the hosted server holds and its OAuth clients never see),
  expires after 10 minutes and names what it's for; an answer with a missing, made-up, tampered, expired or
  mismatched state, or one already acted on, is asked again. Two tools
  ask: `glitchless_sign_in` opens the approve page (URL, above), and `glitchless_create_game`'s `delete` asks
  "Delete <game> for good?" (a form, §6b). Claude Code shows both; run headless (`claude -p`) it closes every question
  at once (`cancel`).

### 3h. Revenue: RevenueCat (Glitchless Cloud)

A game that sells in-app purchases through RevenueCat connects it in Settings → Integrations, next to its stores, and
its **real revenue**, its **installs** and its **active users** sit next to what Glitchless measures. The game's own purchase events (`track('purchase',
{amount, currency})`, §3b) are what the game sends: they miss purchases on builds without the SDK or that the game
doesn't track, and on Android a licence tester's purchase looks like any other on the device. RevenueCat counts what
the stores charged, and its charts count production transactions only: sandbox purchases (TestFlight, StoreKit
testing, Google Play licence testers) are never in them (RevenueCat's docs, Charts; its dashboard shows sandbox
purchases only behind the Overview's sandbox toggle, which the API doesn't use). Its charts are in UTC days. So
RevenueCat's revenue is the number for money, and the game's purchase events are the ones to read by item, level or
player; the gap between them is the purchases that never reach Glitchless. The core is store-neutral like §3f
([`server/src/revenue.js`](../server/src/revenue.js): storage, panels, the Revenue page, the query; a source's data
comes through the same `stores.read` as the stores', under its name); the adapter that calls RevenueCat is Glitchless
Cloud's. Read only: nothing is written to RevenueCat, and its
webhooks (RevenueCat's Pro plan) are not used. The other sources come the same way: Stripe (§3i), Roblox's Robux (§3k)
and itch.io's earnings (§3l, whose panels are on its own page rather than a Revenue page).

**Connecting.** The RevenueCat project ID (`proj…`; the 8 characters after `/projects/` in the dashboard's address are
taken too), a currency (one of the 14 RevenueCat converts to: USD, EUR, GBP, AUD, CAD, JPY, BRL, KRW, CNY, MXN, SEK,
PLN, NZD, CHF; default USD) and a **v2 secret key** (`sk_…`; Project settings → API keys) that has only Charts &
Metrics → Overview: Read and Charts: Read (`charts_metrics:overview:read`, `charts_metrics:charts:read`). The key is
checked with one read on save (`GET /v2/projects/{id}/metrics/overview`: a wrong key, a key of another project or one
without the overview permission is refused, saying what to fix; a public SDK key, `appl_…` or `goog_…`, is refused
before it is sent) and sealed like a store's credentials; the dashboard gets its last four characters. A new project or
currency forgets the kept revenue, and the next sync backfills it in the new one.

**The sync** (hourly with the stores, the `glitchless-stores` Lambda; API v2, `Authorization: Bearer sk_…`):

| from | call | when |
| --- | --- | --- |
| the overview | `GET /projects/{p}/metrics/overview?currency=` (MRR, active subscriptions and trials now; revenue, new customers and active customers over the last 28 days) | every sync |
| each chart's resolutions and segments | `GET /projects/{p}/charts/{revenue,mrr,actives,trials,customers_new,customers_active}/options?realtime=true` | once a day |
| revenue and transactions, MRR, active subscriptions, active trials, new customers, active customers, by UTC day | `GET /projects/{p}/charts/{chart}?realtime=true&resolution=<the daily resolution's ID>&start_date=&end_date=&currency=` | every sync: the first back the plan's retention (14, 90 or 400 days; active customers 28, the days RevenueCat says are accurate), then from 3 days before the last day read (late renewals; Charts v3 takes refunds off on the day they are processed) |
| revenue by app version | the revenue chart with `segment=<its app version segment>&limit_num_segments=20` | every sync, when the revenue chart's options list an app version segment |
| revenue and transactions by country; new customers (installs) by country | the revenue and new customers charts with `segment=<their country segment>&limit_num_segments=50` | every sync, when the chart's options list a country segment (an ID or name `country`, `country_code` or `customer_country`, never a first-seen or store country) |
| revenue and transactions by store | the revenue chart with `segment=<its store segment>&limit_num_segments=10` | every sync, when its options list a store segment (`store`) |

Charts & Metrics allow 25 requests a minute per RevenueCat project: a sync asks one call at a time, 10 or 11 of them
with the splits by country and store (16 or 17 once a day, with the options), never more than 20, and a 429 ends it:
the rest wait for the next sync, from where it was. Options kept from before Glitchless looked for the country and
store segments are read again at once. The
stores' daily budget (1,500 calls a game) applies too. A chart's points are `{cohort, measure, value, incomplete,
segment}` (`cohort`: the period's start in Unix seconds; `measure` and `segment` index the chart's `measures` and
`segments`, whose first is the total; older charts' arrays `[cohort, value…]` are read too). Each chart's measure is
picked by its name (Revenue and Transactions; MRR; active subscriptions, not trials; Active Trials), else its first.
The resolution and segments come from the options, never guessed; a chart new to a connection gets its options on the
next sync, and a chart RevenueCat doesn't have for the project (400 or 404 on its options, such as Active Customers
without Charts v3) is reported once a day and skipped. Today's point is `incomplete` (still filling in).
MRR, subscriptions and trials are RevenueCat's snapshot of each day (subscriptions and trials at its end).

**Installs and active users.** RevenueCat's **new customers** are the nearest thing it has to installs: a customer
counts on the day RevenueCat first saw them, which for most is the first time the app starts its SDK (a purchase made
outside the app can come first). A reinstall without signing in is a new customer again, an install that never opens
the app isn't one, and customers have no sandbox side, so testers and developers count. The board calls them
**Installs**. Its **active customers** are the customers whose SDK it heard from that day, each once: daily active
users. RevenueCat says that chart is only accurate for the last 28 days, so only those are read. Next to them,
Glitchless shows its own **new players** (first seen that UTC day, from the store's first-seen index; they need player
IDs, install or full mode, and without them the panels say so) and **players** a day (who played that day; sessions in
anonymous mode). Installs and active users are the whole game's, whatever the version filter.

**By version.** RevenueCat documents no app version dimension for its charts (October 2026: country, store, product,
offering, product duration, renewal cycle, attribution and others), so Glitchless takes one only when the revenue
chart's options list a segment named app version (never the first seen or install version, which says nothing about
the version a purchase was made on). Without one, revenue is by day only, the `by_version` panel says so and what to
use instead (a breakdown of `purchase` by `$version` with `sum: "amount"`), and a query filtered to a `version` answers
`{empty, why}` rather than the whole game's revenue over one version's players.

**By country and by store.** RevenueCat's country segments are named as its charts name them (an English name, maybe
a code): Glitchless finds each one's ISO 3166-1 alpha-2 code (`server/src/countries.js`: English names, other names,
alpha-3 and numeric codes) and keeps RevenueCat's own name for one it can't place, which the list shows and the map
can't (a note names them); RevenueCat's "Other" (the countries past its top 50) is `(other)`, listed last. A store
segment is kept with a key (`app_store`, `play_store`, `mac_app_store`, `amazon`, `stripe`, else its name) and
RevenueCat's name for it. Both are read once a day, from three days before the last day read (first: the backfill),
so the panels say which day they go to when it is before the window's last; they are the whole game's, whatever the
version filter. Purchases are RevenueCat's transactions (renewals among them).

**Money.** Amounts are in the connection's currency, as RevenueCat converted them. The game's own purchase events are
put next to them only in that currency; when the game's currency (the dashboard's, else its purchases', §3b) is
another, RevenueCat's amounts are shown in theirs, never converted or added to the game's, and a note says to set the
connection's currency. Revenue panels are sums: a share link shows them only when made with sums.

| panel `type` | fields | shows |
| --- | --- | --- |
| `store_revenue` | `measure`: `revenue` | the window's revenue (its UTC days, today so far included), transactions, and the game's own purchase events in the same currency with the share of it they cover |
| | `per_player` | that revenue over the players Glitchless measured in the window (sessions in anonymous mode) |
| | `installs` | RevenueCat's new customers in the window, next to the new players Glitchless saw (and their share of the installs) |
| | `active_users` | RevenueCat's active customers a day (the average of the window's days, leaving out today), next to Glitchless's players a day |
| | `mrr`, `actives`, `trials` | MRR, active subscriptions, active trials on the window's last day, and the change since its first (before any day: the overview's figure now; for installs and active users, its last 28 days) |
| | `by_day` | revenue per day (bars), with the game's own purchase events per day when comparable; transactions, MRR, subscriptions and trials per day in its CSV |
| | `players_by_day` | installs and active users per day, with Glitchless's new players and players per day |
| | `by_version` | a row per version purchases were made on (newest first, RevenueCat's "Other" last): revenue, share, transactions, and Glitchless's players, sessions, revenue per player, purchase events, crash-free % and frame p95 of the same version |
| | `by_country` | a world map of installs or revenue by country (one at a time, `show` picks the first: `installs`, the default, or `revenue`; people switch), drawn from outlines bundled with the dashboard (`apps/dashboard/src/world-map.js`, Natural Earth through world-atlas, made by `scripts/world-map.mjs`; no tiles or other requests), one hue light to dark on a log scale, grey for none; and the countries ranked by it with their installs, revenue and purchases. `{show, rows: [{country, key, name, installs, revenue, purchases, installs_pct, revenue_pct}], totals, countries, has: {installs, revenue}, as_of, from_day, to_day, currency, notes}`; `country` is null for a name Glitchless couldn't place |
| | `by_store` | a row per store (most revenue first): revenue, share and purchases, next to the sessions (and players) Glitchless measured on that store's platform (iOS for the App Store, Android for Google Play, macOS for the Mac App Store; over 31 days or less) and revenue per player (per session without player IDs): `{rows: [{store, name, revenue, purchases, share_pct, platform, sessions, players, per_player}], total, players_are_sessions, as_of, currency, notes}` |

`store` is `revenuecat` (the default). A game connected to RevenueCat gets a **Revenue page** (`revenue`, icon `money`)
on the automatic dashboard after the store pages: revenue, revenue per player, installs, active users a day, revenue per
day, MRR, active subscriptions, installs and active users per day, active trials, the players measured (`stat
players`) and revenue by version, in rows of 12 columns. Glitchless Cloud adds it to the
game's saved dashboards on the first connection (`withStorePage`, after the first page, unless a page has a
`store_revenue` panel; taken off, it isn't added again). With `?version=` (which filters the sessions, §3), revenue is
that version's and revenue per player that version's over its players; MRR, subscriptions and trials stay the whole
game's.

**Query** `store_revenue` (`store`, default the first connected source; the usual `version`, `env`, `type`) →
`{connected, store, store_name, sources, app_id, synced_at, currency, version?, overview: {at, currency, metrics}, from_day,
to_day, totals: {revenue, transactions, installs, active_users_per_day, days, incomplete}, latest: {mrr, actives, trials:
{value, day, change, since}}, new_players, new_players_pct, players_per_day, players, sessions, players_are_sessions,
per_player, glitchless: {purchases, events, currency, sandbox, comparable, coverage_pct} | null, days: [{day, revenue,
transactions, installs, active_users, mrr, actives, trials, incomplete?, sessions, players, new_players, purchases}],
versions: [row] | null, versions_why?, countries: [{country, name, installs, revenue, purchases}] | null (the top 50),
countries_as_of | countries_why, stores: [{store, name, revenue, purchases, share_pct, platform, sessions, players,
per_player}] | null, stores_why?, notes}`, or `{empty, why}`. A day's `sessions` are those that started that UTC
day (null over 31 days), its `players` those who played that day, its `new_players` those first seen that day (null
without player IDs). `notes` are plain lines: a currency that isn't the game's, purchase events covering under 80% or
over 110% of RevenueCat's revenue (and why that happens), sandbox purchases left out, how RevenueCat's installs differ
from Glitchless's new players, no player IDs. The MCP tool `glitchless_revenue` reads it.

**Stored** under `STORE#<project>#revenuecat` (§3f's layout): `REV#<month>` (by day: `revenue`, `transactions`,
`mrr`, `actives`, `trials`, `new_customers`, `active_customers`, `currency`, `incomplete`; a day sent again replaces the measures it has), `REVV#<month>`
(`<day>|<version>`: `revenue`, `transactions`, `currency`; a day sent again replaces all of its versions),
`REVC#<month>` (`revenue: {<day>|<country>: {revenue, transactions, name, currency}}`, `installs: {<day>|<country>:
{installs, name}}`), `REVS#<month>` (`revenue: {<day>|<store>: {revenue, transactions, name, currency}}`; a day sent
again replaces that day's countries or stores of what it brings), `SNAP#overview`, `SNAP#charts` (the version, country
and store segments found, the segments the revenue chart has, the currency, and the last day the splits were read:
`countries_day`, `stores_day`) and `META`;
each month item expires 400 days after its month. The sync's own state is `REVENUECAT#<project>` `STATE` (the options
and the last day each chart was read).

Roblox is a revenue source too, in Robux rather than money, with its daily active and new users and its retention:
§3k.

**Routes** are the stores' (§3f): `PUT /api/projects/{p}/stores/revenuecat` takes `{rcProjectId, currency?, secretKey?,
service?}` (a key left out stays, `null` removes it); `GET …/stores` gives its `connection` (`rcProjectId`, `currency`,
`keys.secret` hint), `status` and `data` (`overview`: RevenueCat's numbers now).

### 3i. Revenue: Stripe (Glitchless Cloud)

A game that sells through its own Stripe account (a web or PC game's full unlock, DLC, supporter packs; Checkout or a
Payment Link) connects it in Settings → Integrations, and its real revenue sits next to the players and versions
Glitchless measures, like RevenueCat's (§3h, whose Revenue page, panels and query it shares). This is the game's own
account read with the game's own key: Glitchless Cloud's billing (its own Stripe account) is a different thing, and
neither ever sees the other's keys. The core is the same store-neutral
[`server/src/revenue.js`](../server/src/revenue.js), where Stripe is a *payments source*: money as the account settled
it, so refunds, disputes, fees and net next to the revenue, new paying customers instead of installs, revenue by
product and country, and the purchases a game tied to a session, which the core joins to that session's version and
platform. The adapter that calls Stripe is Glitchless Cloud's. Read only: nothing is written to Stripe, and no webhook
is used.

**Connecting.** A **restricted key** (`rk_live_…`, or `rk_test_…` in test mode: Developers → API keys → Create
restricted key) with these set to Read and everything else at None:

| permission (Dashboard) | section | Stripe's name | for |
| --- | --- | --- | --- |
| Balance transaction sources | Core | `rak_balance_transaction_source_read` | listing balance transactions with the payment, refund or dispute behind each (`expand[]=data.source`); it also lets the key read the balance, payouts and transfers, read only |
| Checkout Sessions | Checkout | `rak_checkout_session_read` | the line items (products) of the session that took each payment, and its `client_reference_id` and metadata |
| Products | Core | `rak_product_read` | only when the game's products are picked by a metadata key |

A secret key (`sk_…`, which can do anything in the account), a publishable key (`pk_…`) or a webhook secret
(`whsec_…`) is refused before anything is sent, saying to create a restricted key with the permissions above. The key
is checked with one read on save (`GET /v1/balance_transactions?limit=1&expand[]=data.source`: a deleted key, or one
without the first permission, is refused with the permission Stripe names) and sealed like a store's credentials; the
dashboard gets its last four characters and its mode. **Products** (optional): the game's product IDs (`prod_…`), or
one metadata key its products have (`game=caverun`, or a bare key for any value), for an account that sells other
things too. Then only payments made through Checkout or a Payment Link for those products count, each with the share
of its line items that are the game's (a bundle with another game's product counts in part), and refunds and disputes
with the share of the payment they're for. Without a pick, every payment the account takes counts. A new key (it may be
another account's) or another pick forgets the kept data, and the next sync backfills it.

**Test and live.** A live key only ever reads live payments, and a test key only test ones (Stripe keeps them apart);
the sync also leaves out any source whose `livemode` isn't the key's. A test-mode connection says so wherever it shows:
"Stripe (test mode)" on its panels, a note that these are test payments, a badge on the Integrations page, `mode:
"test"` in the query.

**The sync** (hourly with the stores, the `glitchless-stores` Lambda; `Authorization: Bearer rk_…`, `Stripe-Version:
2026-09-30.endive` on every call, so the shapes read stay fixed whatever the account's default):

| from | call | when |
| --- | --- | --- |
| the game's products | `GET /v1/products?limit=100` (at most 10 pages) | once a day, and at once after the pick changes, when a metadata key picks them |
| the Checkout Sessions that may have taken the window's payments | `GET /v1/checkout/sessions?status=complete&created[gte]=<a day before the window>&created[lt]=&expand[]=data.line_items&limit=100` | every window |
| payments, refunds, disputes, with their fees and net | `GET /v1/balance_transactions?created[gte]=&created[lt]=&expand[]=data.source&limit=100` | every window |
| the session of a refund's or dispute's payment (or of a bank debit that succeeded days after its session) | `GET /v1/checkout/sessions?payment_intent=pi_…&expand[]=data.line_items&limit=1` | when it isn't the window's |

Lists are paged with `starting_after` (the last object of the page) while `has_more`. A sync reads whole UTC days,
oldest first, a week (a *window*) at a time: from the day after the last one closed, at first back the plan's retention
(14, 90 or 400 days), to today. A day closes 30 minutes after it ends; until then every sync reads it again whole, so a
day's numbers are always one whole read of it (a day sent again replaces what was kept). Calls go one at a time, at
most 150 a sync (Stripe allows 100 reads a second, 25 in a sandbox), within the stores' daily budget (1,500 a game). A
window cut short (calls or time out, or a 429, which stops the sync) keeps nothing, and the next sync reads it again.
A key without Checkout Sessions: Read still counts revenue (Last sync says which permission to add), with no products,
countries from the payments only, and no purchases tied to sessions; with products picked, it counts nothing.

**What counts.** A balance transaction's `reporting_category` (else its `type`) says what it is: `charge` a purchase,
`refund` a refund, `refund_failure` a refund that came back, `charge_failure` or `partial_capture_reversal` money
reversed after a payment, `dispute` and `dispute_reversal` a dispute lost and won back; payouts, transfers, top-ups
and the account's own fees (`fee`: Radar, Billing, Tax) are not a game's revenue. Per UTC day (the transaction's
`created`): **revenue** (gross: the purchases' `amount`), payments, **refunds** (and how many), **disputes**, Stripe's
**fees** (the transactions' `fee`: a payment's processing fee, a dispute's fee) and **net** (their `net`). All in the
account's **settlement currency**, as Stripe settled each payment: a payment presented in EUR or GBP counts at the
amount Stripe converted it to. The currency counted is the one most payments settle in; payments settled into another
balance currency are counted apart (`other_payments`) and left out, never converted. Amounts are in each currency's
units (Stripe's smallest unit over 100, 1 for zero-decimal currencies such as JPY and KRW, 1,000 for three-decimal
ones). **New paying customers**: a buyer is counted on the day of their first payment for the game that Glitchless has
read (by their Stripe customer, else their email), kept only as a hash of the game and that ID
(`X#customers-<0…f>`), never the email. **By product**: each payment split between its line items by their amounts
(`description`, else the product's name; "Not through Checkout" for a PaymentIntent of the game's own, which can't name
a product, as can't a subscription's renewal). **By country**: the billing address's country, else the Checkout
Session's customer's, else the card's issuing country (`revenue_countries`, an ISO code with its English name: the
same rows a RevenueCat country split gives, kept in the same `REVC#<month>` items, so the `by_country` map shows them).

**Revenue by version.** Stripe knows nothing of versions, so a game ties a purchase to its Glitchless session: its
server puts the session ID (in a web game `Glitchless.instance.sessionId`, sent with the purchase request) on the
Checkout Session it creates:

```js
stripe.checkout.sessions.create({ ..., client_reference_id: sessionId });
```

or sets `glitchless_session` (or `glitchless_player`, the player ID) in the Checkout Session's or the PaymentIntent's
metadata (Stripe copies a PaymentIntent's metadata to its charge). The sync keeps those purchases
(`revenue_purchases`: day, time, amount, product, and the ID given), and the core joins each, over a window of 31 days
or less (longer ones have no sessions to join, and the panel says so), to the session named, else to the session the
player was in when they paid or that ended within 30 minutes before. `by_version` is then revenue by that session's
version next to Glitchless's players, sessions, crash-free sessions and frame p95, revenue per player, the platforms
the purchases were made on, the players who paid (and their share of those measured), and what wasn't tied to any
session. With `?version=` revenue is the purchases joined to that version's sessions; refunds, fees, net and new paying
customers stay the whole game's.

| panel `type` | fields | shows |
| --- | --- | --- |
| `store_revenue` | `store: stripe`, `measure`: `revenue` | the window's revenue, payments, and net after refunds, disputes and fees |
| | `per_player` | that revenue over the players Glitchless measured |
| | `refunds` | refunds and disputes in the window, how many refunds, their share of revenue |
| | `customers` | new paying customers, next to the new players Glitchless saw |
| | `by_day` | revenue per day with refunds and disputes per day (and the game's own purchase events when comparable); fees, net and new paying customers per day in its CSV |
| | `by_product` | a row per product: revenue, share, payments, refunds (and their share of the product's revenue) |
| | `by_version` | as §3h's, from the purchases tied to sessions, with platforms, players who paid and what wasn't tied |
| | `by_country` | §3h's world map and ranked list, of revenue and payments only (Stripe has no installs, so it shows revenue whatever `show` says; titled "Revenue by country"); payments with no country are listed as "(none)", not on the map |

RevenueCat's `installs`, `active_users`, `mrr`, `actives`, `trials`, `players_by_day` and `by_store` aren't Stripe's (a board
naming `store: stripe` with one is refused; one naming no store says so on the panel), nor are `refunds`, `customers`
and `by_product` RevenueCat's. A game connected to Stripe gets a Revenue page (`revenue`, icon `money`: revenue,
revenue per player, refunds, new paying customers in a row, revenue per day and by product, then by version) on the
automatic dashboard, and on its saved ones on first connection (`withStorePage`). A game with both RevenueCat and Stripe
gets both pages, each titled by its source ("RevenueCat revenue", "Stripe revenue"; a saved page still called
"Revenue" is renamed, one the developer named is not). Revenue panels are sums: a share link shows them only when made
with sums.

**Query** `store_revenue` with `store=stripe` → §3h's `{connected, store, store_name, sources, synced_at, currency,
version?, overview, from_day, to_day, …}` plus `mode` and `products_picked`, with `totals: {revenue, transactions,
refunds, refund_count, disputes, fees, net, new_customers, other_payments, days, incomplete}` (no `latest`), `days:
[{day, revenue, transactions, refunds, refund_count, disputes, fees, net, new_customers, incomplete?, sessions,
players, new_players, purchases}]`, `products: [row]` (or `products_why`), `versions`, `platforms`, `unjoined`,
`payers`, `payers_pct`, `countries: [{country, name, revenue, purchases}]` (or `countries_why`; no `stores`), and
`notes`. `glitchless_revenue` reads it (`source: "stripe"`; without one, every source the
game is connected to).

**Stored** under `STORE#<project>#stripe` (§3f's layout, §3h's items): `REV#<month>` (by day: `revenue`,
`transactions`, `refunds`, `refund_count`, `disputes`, `fees`, `net`, `new_customers`, `other_payments`, `currency`,
`incomplete`), `REVP#<month>` (`revenue: {<day>|<product>: {name, revenue, transactions, refunds, refund_count,
currency}}`), `REVC#<month>` (§3h's, its `revenue` only), `RPAY#<day>`
(`rows`: the day's tied purchases, at most 2,000), `SNAP#overview` (the last 28 days, `days` of them kept: gross volume, payments, refunds,
disputes, fees, net, new paying customers; `mode`; `other_payments`), `X#customers-<0…f>` and `META`; a day sent
again replaces each. The sync's own state is `STRIPE_SALES#<project>` `STATE` (`through`: the last day closed;
`currency`; the products a metadata key picked). The connection is `PROJECT#<project>` `STRIPE_SALES` (not `STRIPE#`,
Glitchless's own billing).

**Routes** are the stores' (§3f): `PUT /api/projects/{p}/stores/stripe` takes `{restrictedKey?, products?, service?}`
(a key left out stays; `products: ""` picks none); `GET …/stores` gives its `connection` (`mode`, `products`,
`keys.restricted: {hint, mode}`), `status` and `data` (`overview`: the last 28 days, `mode`).

### 3j. Jam rooms

A jam room is a short game jam's arcade (`docs/design/jam-rooms.md`): an organiser makes a room and gets a code,
makers join it with their games and publish the static files their agent built (nothing is built on the server),
everyone plays every game from the room's arcade, and when the jam ends the room gives awards from what players did
and one the room votes for, keeps a snapshot of what every game did, and asks how it went. The core has all of it
(`server/src/rooms.js` the model, `rooms-api.js` the routes, `play.js` the games' headers, `qr.js` the QR codes); a
host passes `createApp({ rooms: { store, files, urls: { app, play }, abuse?, notify?, requireService?, followUp? } })`
(§6). A host without `rooms` answers `/v1/rooms` with 404.

**The jam's own pages** are an app apart from the dashboard (`apps/dashboard/jam.html`, `src/pages/Jam.jsx`), at the
jam's address (`urls.jam`): `/jam/` on the open-source server (and a laptop's cloud), jam.glitchless.gg on Glitchless
Cloud. Its root is the organiser's home (their rooms, each room's survey, survey templates, past jams); `<CODE>` is a
room's arcade, with `<CODE>/live`, `<CODE>/survey` and `<CODE>/join`, all open without signing in. The server answers
every path under the jam's address with `jam.html`, with a `<base>` at the jam's root for the deeper ones, so its
relative files load under a strict CSP. A room's `links` are on this address.

**A room**: `code` (5 of `23456789ABCDEFGHJKMNPQRSTVWXYZ`, read in any case), `title` (≤ 80), `about` (≤ 280),
`owner` (the organiser's host id), `created_at`, `closes_at` (default 24 h after it's made, at most 7 days; 21 for an
online room), `ended_at`, `joining`, `online` (a jam over days whose games are often on itch.io; set when it's made),
`max_games` (default 60, up to 200), `survey` (`{heading, intro, questions}`, or null for the
default). **A game
in it**: `slug` (2 to 32 of `[a-z0-9-]`, from the title, unique in the room), `title` (≤ 60), `by` (≤ 40, optional
free text), `project` and `service` (which game; never in a public answer), `joined_at`, `uploads: [{n, version,
files, bytes, published_at, agent, link?}]` (`agent`: the `x-glitchless-client` that published it; `link`: a linked
version's page), `link` (a linked game's page), `current`, `pending` (an upload in progress), `removed` (the organiser
took it out; it can't rejoin).

**Routes** (public ones are cached 10 to 15 s, `Cache-Control: public`; reads are limited loosely per address, since a
room's phones share the venue's; votes and answers per person):

| route | who | does |
| --- | --- | --- |
| `GET /v1/rooms/{code}` | anyone | the arcade: `{code, title, about, created_at, closes_at, ended, ended_at, joining, online, links: {arcade, live, join, survey}, report?, games: [{slug, title, by, url, site, version, published_at, new}], building}`; `url` where it plays (a linked game's page, `site` `itch.io`; else null), `new` for a publish in the last 10 minutes while the jam is on, `building` the games joined but not published |
| `GET /v1/rooms/{code}/live` | anyone | the big screen: `{room, totals: {games, building, plays, minutes_played, phone_pct, playing_now}, games: [{…a game, plays, players, minutes_played, phone_plays, playing_now, votes?}], needs_players: [slug] (fewest plays first), most_played: [slug] (3), awards (null until the end), updated_at}`; after the end, frozen from the snapshot, with each game's `votes` |
| `GET /v1/rooms/{code}/qr.svg?game={slug}` | anyone | the QR code of the arcade, or of a game's URL |
| `GET`, `PUT /v1/rooms/{code}/vote` | a voter | `{vote, own: [slug], open}` (own: the voter's own games); `PUT {slug}` (null takes it back) until the end. One vote a person; 403 for an own game |
| `GET`, `PUT /v1/rooms/{code}/survey` | anyone; once each | `{open, closes_at, title (the room's), heading, intro, questions, answers, suggested?}` (`heading` and `intro` with `{room}` filled in); `PUT {answers: {id: answer}}` from the end until 7 days after; answering again replaces |
| `POST`, `GET /v1/rooms` | an organiser | `{title, about?, hours?, max_games?, template?, online?}` → the room, with `qr_text` (the arcade's QR code as text); `GET` → `{rooms, past}`: each room as the arcade has it plus `joined: [{slug, title, by, joined_at, uploads, published, removed}]` (every game, published or not) and `survey: {heading, intro, questions, default, answers}` (as set, `{room}` unfilled, with its answers so far), and `past`, ended jams kept as snapshots. At most 3 rooms on at once |
| `PATCH`, `DELETE /v1/rooms/{code}` | its organiser | `{title?, about?, closes_at?, joining?, end: true}` (`end`: the jam ends now); `DELETE`: the room, its games, files, votes and snapshot, or a past jam's snapshot once its room is gone |
| `PATCH /v1/rooms/{code}/survey` | its organiser | `{heading?, intro?, questions?, template?}` (`questions`: `[{id, kind: scale\|choice\|text, text, options?}]`, 1 to 10, or null for the default ones; `template`: one of the organiser's, or `default`) → `{heading, intro, questions, filled}`; until the survey's first answer, after the end too (the snapshot's survey changes with it) |
| `GET /v1/rooms/templates` | an organiser | `{templates: [{id, name, heading, intro, questions, builtin?, updated_at?}]}`: `default` (built in, read only), then theirs |
| `PUT`, `DELETE /v1/rooms/templates/{id}` | an organiser | saves `{name, heading?, intro?, questions?, from_room?}` (`from_room`: a room's survey as it's set; id 1 to 32 of `[a-z0-9-]`, at most 20 templates), or deletes one |
| `GET /v1/rooms/{code}/snapshot[?format=csv]` | its organiser | the snapshot with the survey's answers; CSV: one row a game |
| `POST /v1/rooms/{code}/games` | a maker | joins: `{title?, by?, service?}` → the game (joining again answers the same one); a host's `joinable(project)` can refuse a game (Glitchless Cloud: a workspace's demo game, 400) |
| `GET`, `PATCH`, `DELETE /v1/rooms/{code}/games/{slug}` | its maker | its uploads and numbers by version; `{title?, by?}`; leaves. `DELETE …?by=organiser`: the organiser removes it |
| `POST /v1/rooms/{code}/games/{slug}/uploads` | its maker | `{version, service?, files: [{path, bytes, sha256}]}` → `{n, send, expires_at}`; every limit below is checked here |
| `PUT …/uploads/{n}/files/{path}` | its maker | one file (each path segment URI-encoded); its size and SHA-256 must match the list |
| `POST …/uploads/{n}/publish` | its maker | every file in: the game plays this upload → `{url, version, n, arcade, qr_text, qr_svg}` |
| `POST /v1/rooms/{code}/games/{slug}/links` | its maker | a linked version: `{version, url?, service?}` (`url` the first time) → `{url, site, version, n, arcade, qr_text, qr_svg}` |

**Who.** Makers are readers (§6) with the `dashboard` scope on the game's project; a reader may name its `person`.
Organisers come from `auth.resolveOrganiser(req) → {owner, limits?}` (default: whoever passes `resolveReader`, as
`{owner: projectId}`); voters and survey respondents from `auth.resolveVoter(req) → {voter, owns(projectId), person?,
email?}` (default: a browser's own random `x-glitchless-voter`, 16 to 128 of `[A-Za-z0-9_-]`, which owns nothing). The
open-source server tells games apart by `service` (`requireService`); Glitchless Cloud by project.

**Uploads.** At most 25 MB, 400 files and 4 MB a file; paths of `[A-Za-z0-9._-]` segments up to 200 characters, none
starting with a dot, no `..`; types from an allow-list by extension (`FILE_TYPES` in `rooms.js`: web, image, model,
audio, video, font and game data files), served with the type the server picks; `index.html` at the root; an HTML file
with a password field or a `<base>` is refused. 12 uploads a game an hour, 60 a game in a room, 2 GB a room. A version
publishes once a game (bump it first). An upload not published within 30 minutes is dropped.

**Linked games.** A game played on its itch.io page links each version instead of publishing it: nothing is
uploaded, the version counts as a publish does (once each, the same limits a game, an hour and until the end), and the
arcade, the big screen and their QR codes send players to the page. The page is `https://<name>.itch.io/<game>`
(stored in that form; another site, the `itch.zone` frame or anything after the path is refused); a later link may
move it. A game publishes or links, never both. itch.io serves HTML5 games with no CSP and the intake takes any
origin, so an instrumented game there reports as it would from the room.

**Files** are laid out for any static host: `<CODE>/<slug>/<n>/…` as uploaded, never changed (cached for a year), and
`<CODE>/<slug>/index.html`, the current upload's `index.html` with `<base href="{play path}<CODE>/<slug>/<n>/">`
(`no-cache`), so games must use relative paths (`vite build --base ./`). `files`: `put(key, bytes, {type, cache})`,
`get(key)`, `stat(key) → {bytes}`, `remove(prefix)`. The open-source server serves them on `GLITCHLESS_PLAY_PORT`
(default PORT + 1000, 8777, or PORT − 1000 when that would pass 65535) at `/r/<CODE>/<slug>/`, another origin from the
dashboard; Glitchless Cloud from S3 at `play.glitchless.gg/r/`. Both send `playHeaders()` (`play.js`): a
Content-Security-Policy with scripts, styles, fonts and network calls only from the page, jsDelivr, unpkg, cdnjs, esm.sh
(and Google Fonts) and the host's intake, `form-action 'none'`, `frame-ancestors 'none'`; a Permissions-Policy without
camera, microphone, location, payments, USB, serial, Bluetooth or screen capture; `Cross-Origin-Opener-Policy:
same-origin`; `nosniff`; `X-Robots-Tag: noindex`.

**Plays.** A game's numbers count its players' sessions (`session_type` user) on the versions it published or linked
to the room, from its first one to the end: `plays`, `players` (only when it sends player IDs; jam games in anonymous mode
count plays), `minutes_played` (frames on screen), `phone_plays` (iOS and Android), `phone_frames_on_time_pct` (frames
within 1.15× their screen's budget), `most_at_once`, and per version `{plays, with_problem, problems: {errors,
crashes, stutter, rage_quits}}`. A play hits a problem when it had an error, crashed, had more than 1 in 10 frames late,
or rage-quit. They're read from the store's summaries (every session type, then kept), at most every 15 s a room;
`playing_now` is the host's players now. A host whose summaries run behind gives `liveStarts(project, service, from,
to)`, the sessions it saw start at intake: one the store doesn't have yet counts as a play from its start, on the
device it started on, with its minutes and problems once the store has it; one session is one play either way.

**The end.** At `closes_at`, or when the organiser ends it (the sweep, or the first request after), publishing,
joining and voting stop, the numbers freeze, and the room writes its **snapshot**: the room, each game (uploads with
their agent in words, numbers, votes, whether removed), the funnel `{joined, published, sending, improved, fixed}`,
`votes.voters`, the awards and the survey's questions; never a voter's choice, a project or a person. **Awards**, each
with a minimum, none given when no game qualifies: Crowd favourite (most votes, at least 3; a tie is shared), Most
played (most plays, at least 3; then minutes played), Biggest improvement (the largest drop in the share of plays with
a problem from a game's first version in the room to its latest, each with at least 3 plays, of at least 10 points),
Smoothest on phones (most frames on time over at least 3 plays on phones). Each is `{id, title, games: [slug], text}`,
`text` in plain words ("Neon Dash: before the fix, 5 of 8 plays hit a problem; after it, 1 of 9").

**The survey** is a page, opened at the end for 7 days: people scan its QR code on the big screen and answer there;
nothing is emailed. It is a `heading` (default "How was {room}?"), an `intro` and its questions. Default questions:
`rating` (1 to 5), `liked`, `hard` (text), `make_more`, `use_glitchless`, `agent` (choices; `suggested.agent` from the
maker's uploads), and on a host that knows respondents' emails (`followUp`; Glitchless Cloud) `follow_up` ("May
Glitchless email you about your answers?"). An organiser keeps up to 20 **templates** of their own (a name, a heading,
an intro and questions), picks one when making a room, and sets a room's survey from one or by hand until its first
answer. One set of answers a respondent (`{respondent: a hash, at, made: [slug], answers, email?}`;
`email` only with `follow_up` Yes), text at most 1,000 characters.

**Keeping.** A day after the end (7 days for an online room, as long as its survey is open) the sweep deletes the
room, its games' files and every vote; the snapshot (with each game's `link`, and `online`) and the survey's answers
stay a year. A code is never given to another room while its snapshot is kept. The open-source server
sweeps hourly; Glitchless Cloud every 15 minutes (the alerts function).

**notify(type, data)**, for a host's own counting: `joined`, `published` (`{room, game, upload, person}`),
`voted`, `answered` (`{room, person, answers, questions}`), `ended` (`{room, snapshot}`), `deleted`.

**Glitchless Cloud** keeps rooms in the control table (`ROOM#<code>`: `META`, `GAME#<slug>`, `VOTE#<voter hash>`;
`ROOMS` lists them; `JAM#<code>`: `SNAPSHOT` (gzip JSON), `ANSWER#<respondent>`; `JAMS` lists them; an organiser's
templates under `ROOMTPL#<owner>` `TPL#<id>`) and games' files in the rooms bucket under `r/`. Its event lake runs a
few minutes behind, so intake writes down each session_start of a game in an open room (`ROOMPLAY#<project>#<service>`
`H#<hour>#<ts>#<session>`: version, session type and OS, kept an hour) for `liveStarts`: plays show on the big screen
within its 15 s. Which games are in open rooms intake reads at most every 30 s per instance from the open rooms' own
entries (`ROOMS#OPEN` `ROOM#<code>`: `closes_at`, written with the room and gone when it ends), so the read costs what
is open, never every room made; the sweep (every 15 minutes) puts the entries right. Organisers are allow-listed (`GLITCHLESS_ROOM_ORGANISERS`:
emails or workspace IDs; anyone on a laptop without one), by workspace key or dashboard session; a room belongs to the
workspace. `GET /api/me` says `rooms.organiser`. The jam's pages are on their own host (`GLITCHLESS_JAM_ORIGIN`,
jam.glitchless.gg; without one, `/jam/` on the app), which has no sign-in of its own: its pages send people to
`/api/auth/jam?return=<page>`, which goes over to the app; signed in there (after signing in, if need be: the dashboard
keeps `?jam=`), the app sends them back with a one-time code (a minute, once) that `/api/auth/handoff` on the jam host
turns into a session of the jam host's own. A voter is a signed-in person on the app, whose own games are every
game of a workspace they're in. `jam_joined`, `jam_published`, `jam_voted` and `jam_survey_answered` (its
multiple-choice answers only) go to Glitchless's own analytics.

**`glitchless-jam`** (`packages/jam`, on npm) is the jam's own tool, kept apart from `glitchless-mcp`. Its stdio MCP
server has `glitchless_jam` for makers (`action`: `join`, `publish`, `link`, `status`, `leave`) and
`glitchless_jam_host` for the organiser's agent (`create`, `list`, `update`, `end`, `remove_game`, `delete`, `survey`,
`templates`, `save_template`, `delete_template`, `report`; a maker's key is refused). Its CLI publishes
(`npx -y glitchless-jam publish dist --room K7Q2M`), links (`npx -y glitchless-jam link https://you.itch.io/game
--room K7Q2M --version 1.0.1`, the version read from `--dir` when its scripts have it) and has the same organiser's
commands under `host` (`host create … --online`). It uses `glitchless-mcp`'s saved sign-in, or `GLITCHLESS_URL` and `GLITCHLESS_API_KEY`.
With a workspace key a maker's game is the one named, else the workspace's only game, never its demo game (sample
play every new workspace starts with): with only the demo, it says to make the game first.
Before sending anything it checks the folder against the limits above, that `index.html` loads nothing from `/`, and
reads the version and service from the game's `Glitchless.init` call; source maps go to `/v1/sourcemaps` instead of the
room.

### 3k. Roblox: Roblox's own numbers next to the Roblox SDK (Glitchless Cloud)

A game measured by the Roblox SDK (§5e) can also be connected to Roblox in Settings → Integrations, so what Roblox
measures of the experience sits next to what the SDK measures. The SDK is anonymous, so it can't tell a returning
player from a new one; Roblox counts people by their Roblox account, so its daily active users, new users and
retention are the game's. Roblox is both a store (§3f: no written reviews, players now, a rating of thumbs up and down,
its vitals) and a revenue source (§3h: Robux), stored under one name, `roblox`. The adapter that calls Roblox is
Glitchless Cloud's; storage, the join and everything shown are the core's (`server/src/reviews.js`,
`server/src/revenue.js`). Read only: nothing is ever written to Roblox.

**Connecting.** The experience's universe ID, which the Creator Dashboard shows on the experience's overview. Its
roblox.com address (`roblox.com/games/<place ID>/…`) or a place ID is taken too: it is turned into the universe with
Roblox's public `GET apis.roblox.com/universes/v1/places/{placeId}/universe`. A bare number is looked up both ways, as
Roblox numbers universes and places apart and one number can be one experience's universe ID and a place in another:
found one way, that is the experience; found both ways as two experiences, the key (when given) says which when it
reads one and the other refuses it ("not available" or no answer settles nothing), else the experience already
connected stays (Settings sends its universe ID with every save, which a save without a new key keeps with no place
lookup; only a key read on another experience and refused by the connected one moves it, and a connected universe
Roblox no longer shows is kept and the key checked on it), else the save is refused naming both (`AMBIGUOUS_ROBLOX`; `ROBLOX_UNREACHABLE` when Roblox didn't answer) and
asks for the address. That alone gives the public stats: the game's Roblox page has its rating and players now, and no
Revenue page is added. A panel or a tool asked for Roblox's analytics without them says where they are, never that a
later sync brings them.

**No new API keys.** Roblox's Creator Third Party App Policy says not to request API keys from other Roblox users, so
since 14 December 2026 a save with an `apiKey` is refused (400, `ROBLOX_KEYS_NOT_TAKEN`) before Roblox is asked anything,
and Settings has no field for one. A key saved before then is still read with, and can be removed. Where the workspace is
offered Connect with Roblox, Settings asks for that in the key's place, and the key is deleted as the sign-in is stored,
never before. What takes a key's place: an agent
reads Roblox's analytics through Roblox Studio's own MCP server (`open_cloud_invoke` with `universe.analytics:read`,
which the developer allows in Studio; the instrument skill's `references/roblox.md`), and for the dashboard the developer
signs in to Roblox (next). Below, "credentials" are either a saved key or a sign-in. Only tests and a development stand-in
still save a key.

**Connect with Roblox** (Roblox's OAuth 2.0, where the server has a registered application and offers it to the
workspace: the stores view's `signIn: {roblox: true}`). `POST /api/projects/:id/stores/roblox/signin` answers `{url}`,
Roblox's page, for one scope, `universe.analytics:read`, with PKCE and a `state` that works once, for ten minutes, for
the person who started it. The developer picks experiences there and Roblox sends the browser to `/api/roblox/callback`,
which goes back to Settings with a word for how it went: `ok`; `partly` (connected, and another game this person
connected in the workspace was left out); `choose` (several picked, and the game isn't connected yet: next paragraph);
`none` picked; `other` than the connected one; `lost` (the same, or none, when the game's sign-in is this person's, so it
stops reading); `refused` (the account can't read its analytics: one query is tried, as for a key); `unsure` (Roblox
didn't answer that query, and the connection has a key or a sign-in that works, which stays); `cancelled`; `expired`;
`unavailable` (they're out of the workspace or its Viewer by now, the game is gone, or the workspace is no longer offered
this); `changed` (the game was connected, disconnected or moved to another experience since they left for Roblox's page,
so they're asked to look and connect again); or `failed`. Anything but `ok`, `partly` and `choose` leaves the connection
as it was and ends the new sign-in on Roblox. The word leaves the address as Settings reads it, so it's said once, about
the game it was for. (Signed out of Glitchless meanwhile, they land on its sign-in page, which says the game wasn't
connected.) `ok` connects the experience (no address to type), takes the place of a saved key, and returns at once; the
dashboard then asks for the first sync. The connection shows `signIn: {at, by, ended?, left?, moved?}`. Tokens: the access token
lasts 15 minutes and is never stored; the refresh token lasts 90 days and works once, so it is sealed in a record of its
own and the next one is written down before the new access token is used, by the holder of the game's sync lease only. A
sync asks for one only when some of the day's analytics is still to be read. When Roblox refuses the refresh token
(`invalid_grant`: access removed on Roblox, 90 days unused, or a renewal cut short before the next token was kept) what
it brought stays, the public stats go on, and the sync says so under `signin`. Roblox gives a good token the same answer
when Glitchless's own application secret is wrong (seen on 14 December 2026; the token still worked with the right one),
so one refusal doesn't end a sign-in:
- it's marked `ended` (with the time of the first refusal) once Roblox has refused it at every try for a day, and the
  hourly sync tries every hour of that day. Any time Roblox takes it, the day starts over. It's the same rule whoever
  else is connected, so nobody's removal or good sign-in decides about anyone else's;
- an ended one is tried again 23 hours after the last try, and at once on Sync now. The first time Roblox takes it, the
  mark goes and that sync reads what is missing, so a wrong secret found late costs nobody a new sign-in. Nothing is
  tried after 90 days without use, or for someone who left;
- the alarm decides nothing: the hourly run logs `[stores] failed roblox`, which the hourly sync's alarm reads, while two
  or more people's sign-ins are being refused that Roblox began to refuse after it last took anybody's. One person
  removing Glitchless on Roblox has every game of theirs refused at once, so that rings nothing, and with one person
  connected a wrong secret can't be told from it. Two people removing it on the same day can ring it for up to a day,
  until Roblox next takes somebody's or theirs end.

A `signin` error gives the cause and names nobody. `again: true` on it means connecting again helps, and Settings adds
that only for someone who is offered the button and may use it.

**Several picked.** The game stays unconnected, so nothing is read, and the stores view has `roblox.choice: {at,
experiences: [{universeId, name, game}]}` for the person who picked them alone: `name` as Roblox gives it to anyone who
asks (a private experience's too, on 14 December 2026; `null` when Roblox doesn't answer or has none, and Settings links
each to its Creator Dashboard page), `game` another of the workspace's games connected to it.
`POST /api/projects/:id/stores/roblox/choose {universeId}` connects the one they choose, which must be among those
picked, and answers with the connection and `outcome` (`ok` or `partly`); nothing is asked of Roblox with the sign-in
then, since its token works once and only a sync renews it, so the first sync says if it can't be read. Until then the
sign-in is kept sealed as any other, with an `expiresAt` a day later. `DELETE …/stores/roblox/choice` cancels it and
answers with the connection as it stands: it ends only that person's waiting choice, never a connection made since in
another tab or by someone else. Connecting another way, disconnecting, deleting or handing over the game, and the person
leaving each end it on Roblox too. Left alone, it isn't offered after a day and the table drops it; Roblox ends the
unused token after 90.

**One set of experiences an account.** Roblox keeps one set of allowed experiences for an account and an application, and
each time the account agrees on Roblox's page the new picks replace the old ones for every sign-in it gave before, in any
game or workspace. Roblox's docs don't mention it; it did so on 14 December 2026. An older sign-in then still refreshes,
and reading an experience that was left out answers 403; picked again, for any game, it reads within a day, or at once
on Sync now. Ending one sign-in ends no other. So Settings says before Roblox's page to pick the other games'
experiences too, and after a 401 or 403 from the Analytics Query API the sync asks `POST /oauth/v1/token/resources` what
is allowed: not in it, the error (`signin`) says the experience wasn't picked the last time they connected a game; in
it, that the account can't open its analytics; no answer, both. None of these ends the sign-in. The first two are asked
again a day later, on Sync now or with a new sign-in, not every hour, and the error stays meanwhile; the third at the
next sync.

Any other failure (Roblox's sign-in down, Glitchless's own application or encryption key out of reach) is one failed
part of that sync, and the next one tries again. Signing out (`PUT {signIn: null}`), disconnecting, handing the game to
another workspace and deleting it end the sign-in on Roblox too, with the token that is current as the change goes
through. Roblox is asked at most twice: when it doesn't answer, the token is deleted here all the same, so nothing can
read with it, and Roblox drops one that goes 90 days unused. Deleting the game ends it only once the delete has gone
through, so one that's refused leaves the game reading; if the server stops in between, the purge (§6b) deletes the
token and Roblox isn't told. Saving another universe ID keeps the sign-in only when the person who gave it saves it and
picked that experience as well; otherwise it ends, so nobody moves a game to an experience they can't open and reads it
as someone else, and the connection keeps its `by` with `ended`, `left: true` and `moved: true` until someone connects
or dismisses it (`signIn: null`), so its person hears of it too. The sync doesn't count that as an error. `signInAt`
with `signIn: null` names the sign-in meant (its `at`): another one there by now, and the save is refused (409,
`CHANGED`). A sign-in is read with only while the person who gave it is in the game's workspace: when they're removed,
leave or close their account it ends the same way, for good, the connection says `ended` and `left: true`, what it
brought stays, the public stats go on and anyone else who can connect may sign in. Each sync asks before it reads, and
the hourly run also looks at a game whose experience is still to be chosen, so an end cut short is finished by the next
one, and someone out of the workspace by the time they're back from Roblox gets `unavailable`. A change of role ends
nothing. A sync renews a sign-in only with 8 seconds or more of its time left, so the next token is written down before
the function it runs in is stopped.

Such a key is an **Open Cloud API key** (Creator Dashboard → Open Cloud → API Keys) with this experience under Access
Permissions → `universe-analytics` and only the `universe.analytics:read` operation. It was checked on save with one query (two
days of `DailyActiveUsers`): a 400, 401, 403 or 404 refuses the save, naming the experience it was tried on, and says
what the key needs (white space inside a pasted key is dropped). It is sealed like a
store's credentials and never sent back (the dashboard gets `…` and its last four characters). A new universe forgets
the kept data, so a kept key is tried on it first: one that can't read it refuses the save with nothing changed (400,
`ROBLOX_KEY_ELSEWHERE`), since the key couldn't be given again. One Roblox stops taking is fixed on Roblox and left
here: the next sync reads with it again. Once a key is removed, the Roblox and Revenue pages keep their panels for every
date range, over what it brought, and an empty one says Glitchless no longer reads the experience's analytics.

**The sync** (hourly with the stores, the `glitchless-stores` Lambda):

| from | call | when | needs |
| --- | --- | --- | --- |
| players now, visits, favorites, name | `GET games.roblox.com/v1/games?universeIds={u}` (`playing`, `visits`, `favoritedCount`, `maxPlayers`, `rootPlaceId`, `updated`; an unknown universe answers no data, a private one a stand-in with `id: 0` and "[TITLE UNAVAILABLE]": it connects when its votes answer under its ID, and its snapshot keeps `private: true` and no players, visits or favorites until it is public) | every sync | none |
| thumbs up and down | `GET games.roblox.com/v1/games/votes?universeIds={u}` (`upVotes`, `downVotes`, all time) | once a day | none |
| users, Robux, play time | the Analytics Query API (beta), `POST apis.roblox.com/analytics-query-api/v1/universes/{u}/metrics` with `x-api-key` or the sign-in's bearer token, `granularity: "OneDay"`: `DailyActiveUsers`; `DailyActiveUsers` by `IsNewUser` (its `true` series: new users); `DailyRevenue`; `PayingUsers`; `PayingUsersCVR`; `AveragePlayTimeMinutesPerDAU`; `AverageSessionLengthMinutes` | once a day: back the plan's retention on the first (at most 400 days), then from 3 days before the last day read, to today | credentials |
| retention | `ForwardD1Retention`, `ForwardD7Retention`, `ForwardD30Retention` | once a day: the last 32 days (a cohort's D30 comes in a month after its day) | credentials |
| vitals by place version | `ClientCrashRate15m`, `ClientCrashCount`, `ClientFpsP50`, `ClientFpsP10`, each with `breakdown: ["PlaceVersion"]` and a `filter` on one `Place` (below) | once a day: from 2 days before the last day read, at most 27 days back (Roblox keeps performance metrics 28 days and refuses an older start) | credentials |
| vitals by platform | the same four with `breakdown: ["Platform"]`, the last 7 whole days | once a day | credentials |

A query answers at once (`done: true` and `response.values`) or as an operation (`202`, `done: false` and a `path`):
the sync polls `GET apis.roblox.com/analytics-query-api/{path}` after 1, 2, 3, 5 and 5 seconds while it has time, and
else leaves that part for the next sync. Each part (one metric, or the four vitals of one breakdown) is kept as done for
the day, so a sync cut short (the first, behind the connecting request's 15 seconds) goes on at the next one. A 401,
403 or 429 stops the day's analytics until the next sync; a metric Roblox refuses (400, its code 2001) is reported and
the others go on. A query Roblox says "is not available" for the experience (HTTP 400, "Query is not available for
Universe with id …", seen for a new private experience's `ClientCrashRate15m`; no code for it is documented, so the
words are matched) is **no data yet**, not a failure: the part counts as done for the day, the sync stays ok with one
note for everything Roblox has nothing for (Settings → Integrations shows it under Last sync: "Roblox doesn't have this
experience's crash rate and frame rate yet…"), the day after asks again from where it would have started (the backfill,
or 27 days of vitals), and the vitals' empty answer says on which day Roblox said so. The same answer to the key's
check on save leaves the key saved: Roblox took it. Calls go one at a time: one an hour without a key, and 18 queries a day (with their polls) with one, and the place's lookup once where it's needed.

**Checked against Roblox's docs** (Supported metrics and dimensions, create.roblox.com/docs/cloud/guides/analytics/metrics,
November 2026). Every metric name above is Roblox's, case and all, and each supports `OneDay`; the retention metrics
support only `OneDay`. Crash rate is `ClientCrashRate15m` (Roblox's Performance page: crashes divided by ended
sessions), not a metric named crash rate; frame rate is `ClientFpsAvg`, `ClientFpsP10`, `ClientFpsP50` and
`ClientFpsP90`. The performance metrics break down by `PlaceVersion`, `Platform`, `OperatingSystem`, `Place` and
`MemoryGroup`, so **the vitals compare version by version**: a place version is `game.PlaceVersion`, which the Roblox SDK
sends as the game's version. The standard metrics (users, revenue, retention) have no `PlaceVersion`: revenue and
retention are the whole experience's, never one version's. An experience's places each count their own versions, so
two places can both have a version 42, and Roblox refuses a `PlaceVersion` query without a `Place` (HTTP 400, "Required
dimensions are missing: Place", first met on 19 December 2026 and not in its docs). The vitals by version are one
place's: the start place's (`rootPlaceId`), or, where the connection has none (a private experience connected by its
universe ID), the busiest one's, which `POST …/universes/{u}/dimension-values` names (`PeakConcurrentPlayers`,
`dimensions: ["Place"]`, `limit: 1`) and the sync's state keeps. Server frame rate and server crashes break down only by
`Place` and aren't read: the SDK measures each server's frames itself (§5e `server_window`).

**Units.** Roblox's pages don't say what unit a rate comes in; its Benchmarks page shows D1 retention as 0.3. Rates
(retention, payer conversion, crash rate) are read as fractions and kept as percent. A crash rate Roblox marks
`NotStatisticallySignificant` (too few sessions ended that day) is left out; that day's crash count is kept, as Roblox
suggests reading it then.

**Next to Glitchless** (§3f's vitals): a `store_vitals` row per place version over the window's days (the crash rate
and frame rates averaged over them, the crashes added up), next to the sessions, frame p95, crashed sessions and
frame rates Glitchless measured of the same version. Roblox's crash rate is per session, the same unit Glitchless
counts (a player's time in a server), so where they disagree it is about what a crash is: when the Roblox app itself
crashes or runs out of memory, the session just ends, and to the game's server that looks like the player leaving
(Roblox counts it, Glitchless can't); a script error the player leaves right after is a crash to Glitchless, while to
Roblox the app kept running. The line comes when one rate is at least twice the other and 0.5 points more. The median
player's frame rate disagrees when the two differ by 5 fps and a quarter: Roblox reads every player's client, while
Glitchless reads the frames of sessions that send telemetry, while the window is focused. Under the rows, the
**platforms**: Roblox's crash rate, crashes and frame rates by platform over its last 7 days, next to Glitchless's
sessions, crashed sessions and frame rates on the same platform in the window (the SDK names a session's platform in
Roblox's words: Computer, Phone, Tablet, Console, VR; a session the SDK knows as Xbox or PlayStation counts under
Console, as Roblox's does).

**Robux, users and retention** (§3h's `store_revenue` panels, `store: roblox`, in the currency `ROBUX`):

| `measure` | shows |
| --- | --- |
| `revenue` | Robux earned in the window ("Robux earned"), with `devex: {robux, usd, rate, adult_rate, minimum}` and `paying: {per_day, pct}` (paying users a day, and the share of daily active users who paid) |
| `per_player` | Robux over the sessions Glitchless measured (the SDK sends no player IDs) |
| `active_users` | Roblox's daily active users, the average of the window's whole days, next to Glitchless's sessions a day |
| `installs` | Roblox's new users (first day in the experience) in the window ("New users") |
| `by_day`, `players_by_day` | Robux per day; new and daily active users per day next to Glitchless's sessions a day |
| `retention` | D1, D7 and D30 by the day users first played (`series`), and over the window weighted by each day's new users (`d1`, `d7`, `d30`), next to Glitchless's own when a game sends player IDs; a cohort's D7 comes a week after its day, its D30 a month after |

Roblox doesn't split revenue by place version, so there is no `by_version` (nor MRR, subscriptions, trials, refunds,
countries or stores), and a query filtered to a version answers `{empty, why}`. **Robux aren't money**: Robux become
money only through Roblox's Developer Exchange (DevEx), at its standard rate of $0.0038 an Earned Robux (since 5
September 2025; $0.0054 for some purchases by age-verified US adults in eligible games), once a creator has 30,000
Earned Robux and Roblox approves the request. The revenue panel says what the window's Robux would be worth at the
standard rate and that it takes that; `DEVEX` in `server/src/revenue.js` holds the rates. A game's own purchase events
in Robux (`currency: "ROBUX"`) sit next to Roblox's count; when they add up to more, the line says why: Roblox counts
what the experience earned, after its share of each sale. Robux read the same here and on the game's boards (§3b
Robux): `⬡ 2,400`, and "Estimated $9.12 through DevEx" under the revenue.

**Retention where people look for it.** The game's **Roblox page** (`roblox`, on the automatic dashboard and added to
saved ones on the first connection, after the first page): the Roblox rating (`store_score`), daily active users, new
users, the sessions measured, retention, players now next to the sessions measured (`store_players`), and the vitals
with the platforms; then a **Revenue page** ("Roblox revenue" when the game has another revenue source): Robux earned,
Robux per player, daily active users, new users, Robux per day, new and daily active users per day. A board's
`retention` panel (§3b), which says an anonymous game can't count anyone coming back, shows Roblox's retention instead
when the game is connected to Roblox (`source: "roblox"`, its cohort days with their new users, and how many came back
worked out from Roblox's rates). The `store_vitals` query with `store=roblox` carries it too, and so do
`glitchless_store` (`show: "vitals"`) and `glitchless_revenue` (`source: "roblox"`).

**Queries.** `store_vitals` with `store=roblox` adds `platforms: {from, to, measured, rows: [{platform,
client_crash_rate, client_crashes, fps_p50, fps_p10, glitchless: {sessions, crashed_pct, fps_p50, fps_p10} | null}]}`,
`about` (how Roblox counts) and `retention: {d1, d7, d30, cohorts, from_day, to_day, glitchless, notes} | {empty, why}`.
`store_revenue` with `store=roblox` answers §3h's shape with `totals: {revenue, installs, active_users_per_day,
paying_users_per_day, payer_pct, days, incomplete}`, `devex`, `retention: {d1, d7, d30, cohorts, glitchless} | {empty,
why}`, `days: [{day, revenue, installs, active_users, paying_users, payer_pct, playtime_min, session_min, d1, d7, d30,
sessions, players, new_players, purchases}]`, `versions: null` with `versions_why`, and `countries: null`.

**Stored** under `STORE#<project>#roblox` (§3f's layout): `PL#<month>` (players now, each sync), `SNAP#public` (`{day,
at, up, down, favorites, visits, playing, max_players, updated, name}`), `SNAP#platforms` (`{from, to, day, rows}`),
`SNAP#overview` (what Settings shows under Last sync: players now, the latest day's daily active and new users, Robux and
D1, thumbs up, favorites, visits), `VIT#<month>` (vitals by day and place version), `REV#<month>` (by day: `revenue`,
`active_customers`, `new_customers`, `paying_users`, `payer_pct`, `playtime_min`, `session_min`, `d1`, `d7`, `d30`,
`currency: "ROBUX"`; each part a sync brings replaces only its own fields) and `META`. The sync's own state is
`ROBLOX#<project>` `STATE` (`{votes, analytics: {day, done, none?}, usersUntil, perfUntil, latest, public}`; `none`: the
day's parts Roblox has no data for); `SNAP#platforms` with `rows: []` and `unavailable: true` when Roblox has no
vitals by platform for it yet.

**Not yet seen from Roblox itself** (answered by a stand-in that follows the docs): the units of rates, the value
names of `IsNewUser` (read as `true`, `1` or `new…`), how soon a day's numbers and a place version's vitals come in,
how often a query comes back as an operation to poll, and the rate limit of the Analytics Query API (beta, so its
answers may change). The public stats' shapes were read from games.roblox.com.


### 3l. itch.io: a game's page, next to the browser plays measured there (Glitchless Cloud)

A game on itch.io connects its page in Settings → Integrations, so what itch.io counts of the page sits next to what
Glitchless measures of the game. itch.io plays an HTML5 game in a frame on its page, and Glitchless measures each play
there (`$site` `itch.io`, §3b), so together they make the funnel itch.io's own dashboard doesn't give an agent: **page
views → browser plays → downloads → purchases**. itch.io is a store (§3f: no reviews, its funnel as `store_sales`) and a
revenue source (§3h: its earnings), stored under one name, `itch`. The adapter that calls itch.io is Glitchless
Cloud's; storage, the join and everything shown are the core's (`server/src/reviews.js`,
`server/src/revenue.js`, `server/src/sites.js`). Read only: nothing is ever written to itch.io, and its pages are never
scraped: **itch.io has no API for a game's comments, ratings or reviews**, so none are read.

**Connecting.** The game's page, `https://<maker>.itch.io/<game>`, read as jam rooms read a linked game's page (§3j,
`checkLink` in `server/src/rooms.js`: https, the host in lower case, no trailing slash, nothing after the path; the
game frame's address on `*.itch.zone`, which changes with every upload, is refused and says so). Its public
`https://<maker>.itch.io/<game>/data.json` (no key) gives itch.io's ID for the game, its title, price and tags; a page
that answers 404 there (none at that address, or a draft or restricted page) is refused unless the key finds it. For
itch.io's numbers, an **itch.io API key** (itch.io → Settings → API keys → Generate new API key). **A key made there is
a full-account key**: itch.io scopes only the keys its OAuth apps get, and Glitchless has no itch.io OAuth app (one
that asked for `profile:games` alone would be the owner's to register), so Settings says plainly that the key can do
everything the account can and that Glitchless only reads with it: the one call it ever makes with it is
`GET https://api.itch.io/profile/games`. The key is checked on save with that call: a key itch.io refuses (403,
`{"errors": ["invalid key"]}`) refuses the save, and so does a page that isn't among the key's account's games, naming
the games the key has. A new page with the key kept is checked again. The key is sealed like a store's credentials and
never sent back (the dashboard gets `…` and its last four characters). A new page forgets the kept data.

**The sync** (hourly with the stores, the `glitchless-stores` Lambda):

| from | call | when | key |
| --- | --- | --- | --- |
| title, price, tags | `GET https://<maker>.itch.io/<game>/data.json` (`id`, `title`, `price` as itch.io formats it, `tags`) | once a day | none |
| views, downloads, purchases, earnings | `GET https://api.itch.io/profile/games` with `Authorization: Bearer <key>`: the game (matched by itch.io's ID, else its `url`), its `views_count`, `downloads_count`, `purchases_count` and `earnings: [{currency, amount, amount_formatted}]` (`amount` in the currency's smallest unit: 5047 is $50.47), each an all-time total | every sync | the API key |

itch.io documents no rate limits, so a game's page is read once a day and its totals once a sync (at most 6 "Sync
now" presses an hour, as every store), and all games' page reads stop at 10,000 a day.

**Days from totals.** itch.io gives totals only, so a day's page views, downloads, purchases and earnings are how much
the totals grew between hourly reads, each read's growth counted on the UTC day it was read (one in the last hour of a
day can count on the next). The **first read** has nothing to take a difference from: it counts nothing, its day
counts from then (`from`, the first read's time), and the sync's note says the next sync has the first numbers
(Settings → Integrations shows it under Last sync; the funnel says it when empty). A total that **goes down** (itch.io
takes off purchases it finds were fraud, and refunds) adds nothing to the day, which keeps what went as `removed`, and
the growth after it counts from the lower total. A day the syncs missed has no numbers, and the day they resume carries
what came in since (`since`, the first day missed). Earnings are kept per currency, never converted.

**The funnel** (`store_sales` with `store: itch`; the MCP tool `glitchless_store` with `show: "sales"`): every UTC day of
the window, `series` of page views, browser plays, downloads and purchases (`[{key, label, values, measured?}]`; null
for a day itch.io's numbers don't cover), `earnings_by_day`, `steps: [{step, label, value, of_views_pct, source}]`
(`views`, `plays`, `downloads`, `purchases`; each step's share of the page views), `totals: {views, plays, players,
downloads, purchases, earnings: {<currency>: amount}}`, `incomplete_day`, `page` (its `SNAP#public`) and `notes` (how a
day is counted, the first day's `from`, a day's `since` or `removed`, how plays are counted, several currencies).
**Browser plays** are the window's sessions whose `$site` is `itch.io`, by the UTC day they started, and `players`
their players (null without player IDs); they come from the sessions themselves, so over 31 days or less (a longer
range says so, and the steps from itch.io stay), and null for a game that has sent no play at all. A play is a session:
a player who plays twice is two plays, so plays can pass page views. itch.io's downloads don't include browser plays. A Godot web export, a Unity WebGL build and an Unreal web build
send their page as the browser SDK does; a web build from an SDK that sends none (GameMaker's, or an older Godot,
Unity or Unreal one) counts on itch.io only when the game sets the `site` property to `itch.io` itself.

**Earnings** (§3h's `store_revenue` panels, `store: itch`): `revenue` ("Earnings on itch.io", with the window's
purchases as `transactions`), `per_player` (over the players Glitchless measured, every site's) and `by_day`, in the
currency the game has earned most in; earnings in another currency are named in the notes, never added in, and a game
with earnings in two currencies has no `transactions` (purchases aren't per currency). itch.io gives one total, so
there is no `by_version`, `by_country` or any other split, and a query filtered to a version answers `{empty, why}`.
A free game's earnings are 0.

**The itch.io page** (`itch`, on the automatic dashboard and added to saved ones on the first connection, after the
first page; no Revenue page, as most games on itch.io are free): the funnel (`store_sales`, size `l`), earnings,
earnings per player, the players measured, where the game's sessions were played (a `breakdown` by `$site`), and
earnings per day.

**Queries.** `store_sales` with `store=itch` answers the funnel with `{connected, store, store_name, stores, app_id,
synced_at}`. `store_revenue` with `store=itch` answers §3h's shape with `totals: {revenue, transactions, days,
incomplete}`, `days: [{day, revenue, transactions, sessions, players, new_players, purchases}]`, `versions: null` with
`versions_why`, and `countries: null`. `store_reviews` with `store=itch` answers `{empty, why}`.

**Stored** under `STORE#<project>#itch` (§3f's layout): `TRAF#<month>` (by day: `views`, `downloads`, `purchases`,
`earnings: {<currency>: amount}`, and `from`, `since`, `removed`, `incomplete` where they apply; a day sent again
replaces what was there), `SNAP#public` (`{day, at, id, title, price, tags, url}`), `SNAP#overview` (what Settings shows
under Last sync: the all-time totals now, `{at, currency, all_time: true, first_read, metrics: [views, downloads,
purchases, earnings]}`), `REV#<month>` (by day: `revenue`, `transactions`, `currency`) and `META`. The connection is
`PROJECT#<project>` `ITCH` (`{url, user, slug, gameId, title, …}`); the sync's own state is `ITCH#<project>` `STATE`
(`{last: the latest read's totals and time, day: the day being counted, currency, firstRead, page: {day}}`).

**Not yet seen from itch.io itself** (answered by a stand-in that follows its docs and the answers checked on 12
November 2026: a page's `data.json`, `{"errors": ["invalid game"]}` with 404 for no page, `{"errors": ["invalid key"]}`
with 403 for an unknown key): a real `/profile/games` answer with numbers, what a scoped OAuth key without
`profile:games` answers, how soon itch.io's totals move after a view or a purchase, and whether `earnings` is before or
after itch.io's share.

### 3m. The Microsoft Store: reviews, ratings, acquisitions and crashes by package version (Glitchless Cloud)

A game sold in the Microsoft Store on Windows connects its Store ID in Settings → Integrations, so what Microsoft
counts of it sits next to what Glitchless measures: **reviews by the package version they were written on, Microsoft's
own ratings, acquisitions of the game and its add-ons, and Windows error reporting (crashes and hangs) by package
version** next to the crash-free sessions Glitchless measured on the same version. It is a store (§3f), stored under
`microsoft_store`. The adapter that calls Microsoft is Glitchless Cloud's; storage, the join and everything shown are
the core's (`server/src/reviews.js`). Read only: Microsoft's API can answer reviews, and Glitchless never does or
writes anything to Partner Center.

**What Microsoft's API covers.** Microsoft documents its Store analytics API for games and apps packaged as **MSIX**.
An MSI or EXE game (its Store ID starts with `XP`) has Partner Center's reports only: it can be connected, the check on
save says what Microsoft answered, and every sync says Microsoft may send nothing for it. **Xbox consoles are not
covered**: Microsoft says "The Microsoft Store Analytics API for Xbox is no longer available", and Xbox Live analytics
are a Partner Center report with no API (checked 12 November 2026). Partner Center's newer programmatic reports
(`/consumer/insights/v1.1`, with Game Pass and wishlist datasets) work by creating report queries and schedules in the
developer's account and downloading CSV files later, which would write to the account, so Glitchless doesn't use them.
A row the analytics API does send for a console (its `deviceType` is `Console-Xbox One` or `Console-Xbox Series X`) is
kept and named as one (a review's device `Xbox Series X|S`, the acquisitions on a console counted apart), never
promised.

**Connecting.** The game's **Store ID** (12 letters and digits, `9NBLGGH4R315`; Partner Center → the game → Product
identity; the end of its `apps.microsoft.com/detail/…` or `microsoft.com/store/productId/…` address works too, in any
case), and a **Microsoft Entra app** the developer adds in Partner Center → Account settings → User management →
Microsoft Entra applications with the **Manager role** (Microsoft's requirement for analytics; Glitchless only reads
with it), whose **tenant ID**, **client ID** and a **key** (Add new key; Partner Center shows it once) are pasted in
Settings. On save, Glitchless asks for a token (`POST https://login.microsoftonline.com/<tenant>/oauth2/token`,
`grant_type=client_credentials`, `resource=https://manage.devcenter.microsoft.com`; a token lasts an hour) and makes
one small read with it (`ratings` for the last year, by month, one row; the app's display name comes from it). What
refuses the save, and what it says to fix:

| refused | Microsoft says | the message |
| --- | --- | --- |
| the tenant ID | `AADSTS90002` (no such tenant) | copy it from the app's page in Partner Center |
| the client ID | `AADSTS700016` (no such app in the tenant) | copy it from the same page |
| the key | `AADSTS7000215` (wrong secret), `AADSTS7000222` (expired) | paste the key's value (not its ID); add a new key |
| the tenant | `AADSTS500011` (no Partner Center account behind it) | associate it with the game's Partner Center account |
| the role | HTTP 401 or 403 from the analytics API | add the app (its client ID) with the Manager role on the account that publishes the game |
| the Store ID | HTTP 400 or 404 | check it in Product identity; an `XP` ID is an MSI or EXE game, which the API doesn't cover |

The three parts are sealed together like a store's credentials (`{entra: {tenantId, clientId, key}}`) and never sent
back: the dashboard gets the client ID, the tenant's last four characters and the key's (`{clientId, tenant, hint}`). A
new key alone keeps the tenant and the client (and is checked); a new tenant or client needs its key again. The app
can't be taken off without disconnecting: the Microsoft Store has nothing public to read. A new Store ID forgets the
kept data and is checked with the app kept.

**The sync** (hourly with the stores, the `glitchless-stores` Lambda), each `GET
https://manage.devcenter.microsoft.com/v1.0/my/analytics/<method>?applicationId=<Store ID>&startDate=<mm/dd/yyyy>&endDate=<mm/dd/yyyy>&top=10000&skip=…`
(pages of 10,000 rows, at most 5 a read), dates in UTC:

| from | method | when |
| --- | --- | --- |
| reviews | `reviews`: `date`, `rating`, `reviewTitle`, `reviewText`, `packageVersion`, `market`, `osVersion`, `deviceType`, `deviceModel`, `deviceRAM`, `isRevised`, `id` | every 6 hours: from two days before the newest kept (first: the plan's retention, at most 365 days); a review already kept is skipped (an edit keeps the first text) |
| ratings | `ratings`, `aggregationLevel=day`, `groupby=date`: stars by day (`oneStar` … `fiveStars`), every rating with or without a review | once a day: every day of the plan's retention again, in one read (a rating can be revised) |
| acquisitions | `acquisitions`, `aggregationLevel=day`, `groupby=date,acquisitionType,deviceType` (`acquisitionQuantity`, and `purchasePriceUSDAmount` where Microsoft sends it) | once a day: from four days before the latest day Microsoft had numbers for (it fills days in late; first: the plan's retention); a day with none before that day is a row of zeros, and the days after it have no row yet |
| add-on acquisitions | `addonacquisitions`, `aggregationLevel=day`, `groupby=date,addonProductName` | with the acquisitions |
| crashes and hangs | `failurehits`, `aggregationLevel=day`, `groupby=packageVersion,eventType` (`deviceCount`, `eventCount`; Microsoft keeps 30 days) and `usagedaily`, `groupby=date,packageVersion` (`dailyActiveDevices`; 90 days) | once a day: from four days before the last read (first: 30 days, within the plan's retention) |
| the heaviest failures | `failurehits`, `aggregationLevel=week`, `groupby=failureHash,failureName,symbol,eventType,packageVersion` | with the crashes: the last 14 days |

The Entra app's token is asked for once a sync. A refused token stops the sync's parts and is said once, under Last
sync (`errors: [{part, error}]`, the first part's name), and the next hourly sync tries again. Microsoft publishes no
rate limit; an ordinary day is about 4 tokens and 12 reads a game.

**Versions.** An MSIX package's version has four parts and the Store wants the last to be 0 (`1.4.2.0`), while a game
usually passes Glitchless three (`1.4.2`). A review's and a vital's `version` is the package version with a trailing
`.0` dropped, and its `build` the package version, so a game that passes either to `Glitchless.init` is matched (§3f).
`2.5.2.34894` stays as it is.

**A review**: §3f's shape, `store: 'microsoft_store'`, with `microsoft_store: {package_version, market, device_type,
xbox, revised}`; its text is the title and the text (`"<title>. <text>"`); `lang` is null (Microsoft gives the market,
not the language); `device` is `{model, os, ram_mb}` (a console's model is `Xbox One` or `Xbox Series X|S`). A rating
with no title or text isn't a review: the ratings count it. The reviewer's name and any reply are never read.

**Vitals** (§3f's table): by day and package version, over the devices that used that version that day.

| `metric` | what Microsoft counts | next to Glitchless's |
| --- | --- | --- |
| `crash_rate` | % of the devices that used the version that day with a crash (`failurehits` `deviceCount` for `crash` over `usagedaily` `dailyActiveDevices`) | % of sessions that crashed |
| `unresponsive_rate` | % of those devices on which Windows reported the game not responding (`hang`) | (nothing Glitchless measures) |
| `crash_reports` | the crashes Microsoft counted (`eventCount`, scaled from a sample, so not whole; added up over the days) | (nothing: read it when there's no usage for a rate) |

A version used that day with no failures is 0%; failures on a version with no usage that day have a count and no
rate. `memory` and `jse` events are left out of the rates. The **heaviest failures** (`SNAP#failures`, `{day, from, to,
version, build, failures: [{name, symbol, type, devices, events}]}`) are the newest package version's five that reached
the most devices in the last 14 days. They **disagree** (§3f) like Google Play's crash rate, in devices: "the Microsoft
Store counts crashes for 2.4% of devices on 1.4.2, Glitchless recorded 8.3% of sessions crashing: …". `store_vitals`
adds `failures` and `about` (how Microsoft counts, and that Xbox consoles aren't in it).

**Ratings** (`store_score`, `store: microsoft_store`): `overall: {average, count, stars: [1★…5★], since, day}`, Microsoft's
ratings given in the window (every rating, with or without a review, any version and device) from the stars by day
kept in `SNAP#rating` (`{day, at, from, days: {<day>: [1★…5★]}}`; `since` when the window starts before the kept
days), next to the average of the written reviews synced (`synced`).

**Acquisitions** (`store_sales`, `store: microsoft_store`, titled "Acquisitions and add-ons"; the MCP tool
`glitchless_store` with `show: "sales"`): every UTC day of the window Microsoft has numbers for, with `sales_series: [Acquisitions, Add-on acquisitions]` and `totals: {units, kinds, xbox, addons,
top_addons: [{name, count}], paid_usd, addons_usd}` (Steam's `returns` and wishlists null), and `notes`. An acquisition
is each time someone got the game, as Microsoft names its kinds: `Paid`, `Free`, `Trial`, `Xbox Game Pass`, `Pre
Order`, `Promotional code`, …; `units` counts them all except add-on purchases (`Iap`, `Subscription Iap`) and
pre-orders cancelled, failed or charged (a pre-order counts when it is placed), which `kinds` still lists. `xbox`: the
acquisitions whose device was an Xbox console. `paid_usd` and `addons_usd`: what players paid, in US dollars as
Microsoft converts it, before Microsoft's share, only where Microsoft sends `purchasePriceUSDAmount` (null otherwise;
it isn't revenue, so there's no Revenue page).

**The Microsoft Store page** (`microsoft-store`, on the automatic dashboard and added to saved ones on the first
connection, after the first page): its rating (`store_score`, `s`), acquisitions (`store_sales`, `m`), the players
measured (`stat`, `s`), reviews by build (`store_reviews`, `l`), its vitals next to Glitchless's (`store_vitals`, `l`),
and frame times when the game sends them.

**Stored** under `STORE#<project>#microsoft_store` (§3f's layout): `R#<day>` and `RH#<month>` (reviews), `SALES#<month>`
(by day: `units`, `returns: null`, `kinds`, `xbox`, `addons`, `addons_by` (the 20 most), and `paid_usd`, `addons_usd`
where Microsoft says; a day sent again replaces what was there), `VIT#<month>` (by day and package version),
`SNAP#rating`, `SNAP#failures` and `META`. The connection is `PROJECT#<project>` `MICROSOFT_STORE` (`{storeId, name,
keys: {entra: {clientId, tenant, hint}}, sealed, …}`); the sync's own state is `MICROSOFT_STORE#<project>` `STATE`
(`{reviewsAt, reviewsUntil, seen, ratingsDay, salesDay, salesUntil, healthDay, healthUntil}`).

**Not yet seen from Microsoft itself** (answered by a stand-in that follows Microsoft's documentation of 12 November
2026): a real token and analytics answer, what the API answers for a Store ID the account doesn't have and for an app
without the Manager role (the stand-in answers 404 and 403), whether `acquisitions` grouped by kind still sends
`purchasePriceUSDAmount`, whether an MSI or EXE game or a GDK game packaged for the PC has any rows, and whether a game
sold on Xbox consoles gets console rows at all.

### 3n. Search for agents (Glitchless Cloud)

An agent can search Glitchless's docs instead of reading `llms-full.txt` (about 285,000 tokens) or crawling pages:
`GET https://www.glitchless.gg/.well-known/search?q=<query>` answers with the passages that match, in Markdown, each
with its source address. It retrieves; it never writes an answer. The request and the answer follow Cloudflare's
"Search for Agents" (announced 25 November 2026, `developers.cloudflare.com/ai-search/how-to/search-for-agents/`), so
an agent written for that works here; where theirs is silent or differs, this section says what Glitchless does. No
sign-in, no cookies. www.glitchless.gg's CloudFront sends the path to Glitchless Cloud, which serves it on every host
(`https://api.glitchless.gg/.well-known/search` answers the same).

**Asking.**

| method | the query | notes |
| --- | --- | --- |
| `GET`, `HEAD` | `?q=` (URL-encoded); `&limit=` optional | the form to use, and the one the edge caches |
| `POST` | the body: `text/plain` is the query as it is; `application/json` is `{"q": "…", "limit"?: n}`; any other body is the query itself, except a JSON object sent with no content type or curl's default `application/x-www-form-urlencoded`, which is read as JSON | at most 8 KB |
| `QUERY` (RFC 10008) | as `POST` | **not served**: CloudFront refuses methods it doesn't know before they reach Glitchless, so send the same body with `POST` |
| `OPTIONS` | | a CORS preflight: `204` |

A query is whitespace-collapsed (newlines and control characters become spaces), loses Unicode's other invisible
characters (category C: zero-width characters, bidi overrides, C1 controls), and is at most **200 characters**. The
answer's first line echoes it with its `"` and `\` escaped (`\"`, `\\`), so it can't seem to end early.
`limit` is how many passages to return, **5** by default and **10** at most; a number below 1 is 1, above 10 is 10,
and anything else is 5. Cloudflare's takes only `q`; `limit` is Glitchless's.

**The answer**, `200`, `Content-Type: text/markdown; charset=utf-8` (indented here, so this page's own search never
reads it as an answer):

    # Search results for: "How do I set up Glitchless in Godot?"

    ## https://www.glitchless.gg/godot.html (score: 1.000)

    # Glitchless for Godot
    Section: Set it up, Built for working with a coding agent

    ### Set it up

    Paste one prompt into your coding agent. …

    ---

    ## https://github.com/glitchless-gg/glitchless/blob/main/plugin/glitchless/skills/instrument/references/godot.md (score: 0.964)

    # Godot

    …

    ---

- Each passage is `## <address> (score: <three decimals>)`, then `# <page title>`, then `Section: <heading path>` (its
  headings, joined with ` > `) when it sits below the page's title, then the passage, then `---`. A passage that holds
  several short sections names them with commas (`Set it up, Built for working with a coding agent`, or `A, B and 3
  more`). Headings inside a passage start at `###`, so outside code blocks `#` and `##` lines are always the answer's
  own; code blocks are kept as they are, fenced.
- The **address** of a passage from a site page is the page's HTML address (`https://www.glitchless.gg/pricing.html`,
  `/` for the home page), with no `#fragment`, since most of the site's headings have no id; its Markdown is the same
  address with `.md`, or the HTML address asked for with `Accept: text/markdown`. A passage from the public repo is its
  file on GitHub with the anchor of the heading it starts under (GitHub's own: lower case, punctuation dropped, spaces
  to hyphens, `-1` on a repeat), or the file alone for a file short enough to be one passage.
- **Scores** are relative to the best passage, which is `1.000`, as Cloudflare's are. At most two passages come from
  one page, so the five cover more than one place.
- **No match** (no word of the query is in any passage, or every word is too common to count: "the", "how", "do"…) is
  a `200` whose body is the first line and `No results. Try other words, or start from
  https://www.glitchless.gg/llms.txt, which lists every page.` Cloudflare's always returns passages (its vector search
  finds something for anything); Glitchless's finds words.
- `Cache-Control: public, max-age=3600`: the site's CloudFront keeps each query's answer for an hour, keyed on `q` and
  `limit`. `Access-Control-Allow-Origin: *` on every answer. `X-Robots-Tag: noindex`.

**Errors** are `text/plain; charset=utf-8` with `Cache-Control: no-store` and CORS open. Cloudflare's wording where it
has one:

| status | when | body |
| --- | --- | --- |
| `400` | no `q`, an empty one, or only spaces | `Missing query parameter: ?q=` |
| `400` | an empty `POST` body | `POST requests require a request body` |
| `400` | a JSON body that isn't an object with a string `q` (or isn't JSON) | `JSON body must be an object with a string "q" field` |
| `400` | a body whose `q` is only spaces | `The query is empty` |
| `400` | over 200 characters | `Query is too long: at most 200 characters.` |
| `405` | any other method, with `Allow: GET, HEAD, POST` | `Only GET, HEAD, and POST are supported.` |
| `413` | a body over 8 KB | `Request body is too large: send the query alone, at most 200 characters.` |
| `429` | over the rate limit, with `Retry-After` (seconds) | `Too many searches from this address: try again in <n> seconds.` |
| `503` | this server's first index is still being built (3 seconds passed), with `Retry-After`: the seconds left of the build's deadline | `Search isn't ready: the docs are still loading. Try again in a few seconds.` |
| `503` | this server has no index yet because the site didn't answer, with `Retry-After`: when it tries again | `Search isn't ready: the docs couldn't be loaded. Try again shortly.` |

`429` and `503` also send `Access-Control-Expose-Headers: Retry-After`, so a page can read it.

**Rate limit.** 50 searches a second per address and server instance, in bursts of up to 100, counting at most 10,000
addresses an instance (the least recently seen go first). The address is `CloudFront-Viewer-Address`, the one
CloudFront saw, or the socket's without it. Through www.glitchless.gg that is www's CloudFront edge, not the agent:
every agent coming through one edge shares a bucket. So it protects an instance from one client flooding it with
searches that miss the cache, and is set high enough that at today's traffic one edge's agents don't run each other
out; it is not a per-agent quota, and a determined client spread over many edges isn't stopped by it (the function's
own rate limit and instance cap are what bound that).

**What it searches.** `https://www.glitchless.gg/llms-full.txt`, which the site's build writes as the site's guides
and then the public repo's READMEs, skills and spec, each part after a `---` line and `Source: <address>`; and every
`https://www.glitchless.gg/*.md` page `llms.txt` lists that `llms-full.txt` leaves out (the how-to guides,
comparisons, integrations, the blog, the privacy policy, terms and support), at most 200 of them. A server fetches them
on its first search (never at start), as `Glitchless-Search/1.0`, keeps the index in memory, and fetches them again
about hourly.

- **Waiting.** The first search waits up to 3 seconds for the first index, then answers `503` while it finishes; the
  searches after it wait the same. The search that starts an hourly refresh waits up to 2.5 seconds for it, then
  answers from the old index while it finishes.
- **Bounds.** A build ends within 10 seconds (8 a file): `llms-full.txt` must arrive by then; a page still out keeps
  its last copy, or is left out. Only `text/plain` and `text/markdown` answers are taken, redirects are followed only
  within www.glitchless.gg (3 at most), and sizes are counted as the bytes arrive, the rest never read: 16 MB for
  `llms-full.txt`, 1 MB a page and 16 MB for the pages together. Building the index lets other requests in every 10
  ms.
- **Failures.** A refresh that fails, or comes back with under half the passages of the index answering (a broken
  build of the site, an error page), keeps the last good index and is tried again 5 minutes later; a page or
  `llms.txt` that fails keeps its last copy. A first build that fails is tried again at most every 15 seconds, with
  `503` meanwhile. A build cut off by a frozen instance fails at its deadline when it thaws, and the next search after
  the wait starts another. A site whose docs really halve reaches each instance as it starts fresh, since a first
  build has nothing to be compared with.
- **Left out.** The site's `.md` front matter (its `agent:` block, a skill's `name` and `description`, of which the
  description is kept), lines that are only HTML tags, `---` rules outside code, and a site guide's "Sources" list.

**Passages.** Each part is cut at its headings (a `#` line in a code block isn't one): a heading whose whole section
fits in about **1,000 tokens** (4,000 characters; Cloudflare's default is 1,024) is one passage; a longer one gives its
own text (cut between paragraphs, and a long code block between lines, fenced again in each piece) and then its
subsections, with neighbouring short ones packed together up to the same size, the section's own short text leading
the first of them. There's no overlap between passages. Code blocks are kept as they are, so a line inside one may
start with `#` or be `---`: read an answer's passages by its `## … (score: …)` lines outside code.

**Ranking** is BM25 over words (k1 1.2, b 0.75), in two fields: the passage's text, and its titles (the page's title
and the headings it sits under), which count 1.5 times as much. Words are lower-cased, common English words left out,
plurals, `-ing`, `-ed` and a final `e` taken off ("crashes" and "crashed" are "crash", "deleting" is "delete"), and
version numbers kept whole (`5.8`, `4.5`). "Set up", "setting up", "setup" and "install" are one word, and so are
"cost" and "price". Then the 50 best passages where two of the query's words stand next to each other ("custom
event", "play sessions") rise by how often they do. There are no vectors (Cloudflare's is hybrid, keyword and vector):
on 25 questions an agent might ask (setting up in Godot, Roblox lag, pricing for a jam, the MCP server's address,
deleting a game…), the first passage answered 23; for adding a custom event with `track()` and setting up GameMaker,
the first that answers came second and third. Each search takes under a millisecond, from an index built in about a
tenth of a second.

**Privacy.** The search logs no query text: the server's request log keeps the route without `q`, and a failure to
load the docs says what failed, never a query. The caller's address is used for the rate limit and not kept.
www.glitchless.gg's CloudFront access logs record each request's query string, as they do for every page.

**Telling agents** (www.glitchless.gg, as Cloudflare documents it): in each page's `<head>`,

```html
<meta name="agent:instructions" content="Search the Glitchless docs (the site's guides, the SDK and engine READMEs, the agent skills and the spec) with keywords or a question at the endpoint below instead of crawling pages. Results are the matching passages in Markdown, each with its source address." />
<meta name="agent:endpoint" content="https://www.glitchless.gg/.well-known/search?q={query}" />
<meta name="agent:method" content="GET" />
<meta name="agent:documentation" content="https://github.com/glitchless-gg/glitchless/blob/main/docs/SPEC.md#3n-search-for-agents-glitchless-cloud" />
```

and the same four under `agent:` in the front matter of each page's Markdown answer (indented here, so its `---` lines
never reach a passage of this page):

    ---
    agent:
      instructions: "Search the Glitchless docs (the site's guides, the SDK and engine READMEs, the agent skills and the spec) with keywords or a question at the endpoint below instead of crawling pages. Results are the matching passages in Markdown, each with its source address."
      endpoint: "https://www.glitchless.gg/.well-known/search?q={query}"
      method: "GET"
      documentation: "https://github.com/glitchless-gg/glitchless/blob/main/docs/SPEC.md#3n-search-for-agents-glitchless-cloud"
    ---


## 4. Derived concepts

- **Crash-free session**: a session that didn't crash. A session crashed when the run broke: the WebGL context or
  WebGPU device was lost for good (a `webgl_context_lost` error with no `webgl_context_restored` after it, nor, on
  PlayCanvas, a `webgpu_device_restored`: Babylon.js sends that one as the device goes, before it has asked for a new
  one, so there a lost device is a crash), the game stopped (`game_loop_stopped`, or a `crash` from Unreal, GameMaker
  or Godot, sent on the next launch), the player left soon after a frozen frame (the session's last `frame_window` has
  `frozen`, unless the game went on after it or was starting up, both below), or it ended ≤ 10s after an unhandled
  error (`js`, `promise`, `script`, `exception`) with nothing played after it (a level event, a death, or one of the
  game's own events; the SDKs' own events don't count). A frozen frame the game recovers from is a hitch, and an error
  the player plays through is an error, not a crash. The game went on after a frozen frame in its last window when it
  was played over 1 s after that window closed (its `ts` plus `duration_s`), or when the session ended over 10 s after:
  no frames are timed in a background tab or without focus, so the last window can be from long before a clean end. It
  also went on when it was played inside that window after its last freeze: over 1 s after the frozen frame ended (its
  `hitch`'s `ts`) and over 1 s before the window closed or the session ended, since a game can send an event of its own
  as it closes. A `level_start` or `level_complete` is no such goodbye and counts up to the end, and a counter counts
  at its `first_ts`. This needs the time of every frozen frame in the window. When one has no `hitch` (an SDK sends a
  window's 3 longest, and none for a frame that is no outlier on a slow device), only play after the window closed
  counts. So too when over 0.7 s from that window's start to the session's end had no frame drawn (its `ft.s` adds up
  what was): the game hung again, which an SDK never sends when the session ends in it. Not on Roblox, where the game's
  server ends the session and sends events for a player whose game has died: there a frozen frame in the last window
  counts. A frozen frame in a window that began in the session's first 10 s is the game starting up, not a crash,
  however soon the session ends, as long as no frame of the session took over 3 s and its `session_start` was read:
  Godot 4.7 on macOS (Metal) stalls for about a second once, 1 to 4 s after the scene is ready, with or without the
  addon, and a developer's check run that quits a few seconds in ends in the window holding it. A longer hang (an
  Android "not responding" is 5 s) is a game failing to start, and a session read without its start (one that began
  before the range) keeps the rule as it was.
- **Rage quit**: session ends ≤ 20s after a `death`/`level_fail` with no later `level_start` or `level_complete`. The
  end has to come after the fail: a fail the game logged as it closed, after `session_end`, is not one, and an
  abandon (§2 `level_abandon`) never is.
  It counts at the death behind it (a `level_fail` right after a death is the same moment). A game nobody wins
  (5+ sessions in the range, levels started and failed, none completed: an endless or flappy game) has no rage
  quits: every run ends in a death, and leaving after one is the end of a run.
- **Wall**: a level that far fewer sessions get through than the game's other levels (25 points under their median,
  70% or less). The rate is over the sessions that played it to an end: a session that only abandoned it (§2) is
  left out, as it says nothing about how hard the level is.
- **Climbing gauge**: a `setContext` gauge that, over a session's frame windows (3 or more), ends within 10% of
  its peak, at least 4× and 50 above where it started, and was last at its low point in the first half. Enemies
  come and go between waves; a leak only grows. A gauge that climbs in 60% of the sessions that report it (3 or
  more) is a memory finding, unless it is a progress counter by name (score, time, kills, wave and the like).
- **Node leak** (Godot): `orphan_nodes` that grow from a session's first frame window to its last by 40 or more per
  level load (sessions with 2+ level loads; the median of 3 or more sessions of a version), with the live tree and its
  orphans together growing as much, so orphans that rise only as the tree empties are none. A session from the addon
  up to 0.7.0 (`glitchless-godot/0.7.0` or earlier) that ended with `session_end` reason `quit` leaves out the window its
  end closed (one that began before it), and the one before it stands in: those versions counted it after
  `get_tree().quit()` had taken the scene out of the tree. Every other session keeps its last window, and so does one
  stored before the window before was kept.
- **Hitch**: a single frame > 50ms. **Jank**: a frame > 33.3ms (misses two 60Hz vsyncs).
- **Frame budget**: a frame window's `budget_ms`, 1000 over the refresh rate of the screen it was drawn on (8.33 ms at
  120 Hz, 16.67 ms at 60 Hz; the SDKs measure the rate and round it to a usual one). Frame time is judged frame by frame
  against each window's own budget, never against one budget for the game: a frame is over budget when it takes over
  1.15× its window's, and `pct_over_budget` (`pct_frames_over_budget` in KPIs and versions) is the share of frames that
  do. So a game played on 120 Hz and 60 Hz phones whose 60 Hz phones draw every frame on time (16.7 ms) has none over,
  while its median budget (`frame_budget_ms`, 8.33 ms) would call them all late. The cells count each window's frames
  over its own budget, so this is exact over any range, daily rollups included.
  - **Colours.** The dashboard colours a frame time by it: a p95 is green while under 5% of the frames are over budget
    (its p95 on time on players' own screens), red from 15% or once the p95 is over 33.4 ms (janky on any screen), and
    yellow between; a p50 is green under 50% and red from there, a p99 green under 1% and red from 3% (or over 33.4 ms).
    That holds for the Performance page's KPIs, tables and bars and the Versions and Sessions views; a board's
    `frame_time` panel gives the share in its info (`kpis.pct_over_budget`).
  - **Screens.** When two or more refresh rates each have 10% or more of the frame windows, the Performance page
    splits its p50, p95 and p99 by screen (`by_display`: "8.5 ms at 120 Hz, 16.8 ms at 60 Hz", each coloured against
    its own budget), and frame-time charts (the Performance page's, a board's `frame_time` panel, whose answer carries
    `budgets`, the overview's `frame_budgets`) draw a budget line per screen.
  - **Findings.** A level gets a frame-time finding (`perf-level-<level>`, "Frame-time spikes on pit_80: p95 34ms, 18%
    of frames over budget") when 5% or more of its frames are over budget and its p95 is 22 ms or more (under 45 fps:
    slow on any screen); it is critical from a p95 of 50 ms, high from 33.3 ms. A slow setting (below) needs the slow
    group's frames over budget the same way. The low-tier GPU gap (`device-gap-low-tier`, "Players on low-tier GPUs get a
    choppier game: 100% of frames late, against 0% on high-tier (under 5% is normal)") compares low-tier GPUs with the
    fastest other tier that has 3 sessions or more (`high`, else `mid`) like with like: a tier's screens go with it
    (low-tier phones at 60 Hz, high-tier ones at 120 Hz; a Steam Deck capped at 30 fps), and a p95 at 30 Hz is twice
    one at 60 Hz without a frame being late. Each `by_gpu_tier` row has `frame_budgets`, its share of frame windows at
    each budget. Tiers with the same shares, or whose screens aren't known, compare as they are. Tiers whose shares
    differ at all compare on the commonest refresh rate both had with 3 sessions or more each (a session's screen is
    the median of its windows' budgets; `evidence.frames_compared_at_budget_ms`, `low_frames`, `reference_frames`),
    and failing that, a daily rollup included, by frames over budget alone (`evidence.late_frames_only`). Low-tier
    GPUs (3 sessions or more) struggle when their p95 is 22 ms or more and they are far behind: frames over budget 3
    times as often, 10% or more of them (every frame at 25 ms on 60 Hz screens against on time), or, compared on the
    same screens, 5% or more of them and a p95 over twice the other tier's (a hitch in twenty frames at 60 ms). The
    summary counts players when every session on both sides sent a player ID, else sessions, and names the screens
    each tier played on when they differ.
- **Lag**: the share of a connected player's time with a round trip over 150 ms, from each window's sketch.
- **Lobby spike** (finding `net-lobby-<level>`): each match is cut into 30-second slots; a slot is a lobby spike when at
  least 60% of the match's sessions with network data in it (4 or more) have ping at least twice their own median for
  the match and 50 ms over it; one session alone is a player spike. A level where 10% or more of its matches (5+) have a
  lobby spike gets a finding with the minute it comes most often, and with the servers' tick in those slots (A9): the
  whole lobby lagging points at the server, one player lagging at their connection.
- **Network findings**: one kind of connection, platform or property value whose share of play over 150 ms is 3× the
  rest's with 30+ sessions (`net-link-<link>`, `net-platform-<value>`, `net-prop-<key>-<value>`); a region (the property
  `region`) whose median ping is over 120 ms with 30+ sessions (`net-region-<region>`: no server near it); the share of
  attempts a disconnect ended doubled and up 2 points against the previous version (`disconnect-<version>`), with the
  commonest reason and how far into the attempt they come.
- **Servers now**: a game's servers that sent anything in the last two minutes (players now on its companion service),
  and the players their latest `server_window`s had connected. Next to players now it shows how many players run an SDK.
- **Server findings** (A9, read from the companion): `server-tick-<level>`, servers fall behind when full: on a map, every
  band of players connected from some band up (tenths of `max_players`, 20+ windows each) has 10% or more of its windows
  over budget, and the bands below don't ("Servers on island miss their 30 Hz tick in 34% of windows once 80 or more
  players are connected"); `server-error-<fingerprint>`, a fatal error on server sessions, with the matches open when
  they crashed and the players connected then; `server-leak-<version>`, the climbing-gauge rule on servers' `mem_mb`,
  `net_objects` or a server gauge. The lobby finding adds the servers' tick in its lagging slots.
- **Wall at one value** (finding `design-wall-<level>-<attr>-<value>`): the wall rule across one level's attempts split
  by an attribute of their starts: a value whose sessions get through 70% or less, 25 points under the median of the
  level's other values (each with 10+ sessions that played it to an end), the worst value of each level and attribute:
  "pit_80 with party_size 1 is a wall".
- **Burst**: a counter (§2 `counts`) whose total in a level's frame windows with hitches is twice or more its total in
  calm ones (medians, 3 or more windows with hitches). A window's counts and its frame window share a `ts`, so the
  facts pair them; the level's frame-time finding names the counter in its evidence (`counter_bursts`): "hitches come
  in windows with 300 or so `kill` (a calm window: 40)".
- **Session length** (`avg_session_s`, `median_session_s`, a session's `duration_s`): its first event to its last,
  less time away. A game in the background draws no frames, so a session is at most its time on screen (as hours
  played count it) plus 5 minutes (the SDKs' session timeout: a player back within 5 minutes plays on in the same session). An older
  SDK kept a phone game's night in the background as one session (Starlift on Godot SDK 0.2.0: 16.7 hours, 19 minutes
  on screen, counted as 24 minutes). A session without frame windows (a server, frame timing off) keeps first to last.
- **Hours played**: the frame windows' `duration_s` added up: the time the game was on screen drawing frames. A
  window over a minute counts at most its `frames` at its `ft_max`: an older SDK held a window open through time in
  the background (Godot SDK 0.2.0: 3 frames over 7.5 hours), and a frozen frame is its own longest frame. The
  cells keep it per minute, env, version, level and zone, so it is exact over any range (daily rollups included), overall
  and by version, level and zone (time in each zone, §3b Zones); by a session split it comes from each session's own frame windows (31 days or less). A
  game in the background has none, so an idle game's time away isn't play: it sends that as a number
  (`track('return', { away_s })`). Rates per hour played divide by it (§3b).
- **Rate interval**: a rate's 95% Wilson interval, so 54% of 40 matches isn't read as surely as 54% of 4,000. A row is
  out of line when its interval leaves out the line it is read against (§3b).
- **GPU tier**: `high` (discrete NVIDIA/AMD, Apple M-Pro/Max), `mid` (Apple M base, recent Intel Iris/Arc), `low` (old Intel HD/UHD, mobile Mali/Adreno/PowerVR, a Steam Deck), `software` (SwiftShader/llvmpipe), else `unknown`. Every SDK has the browser SDK's rules (`classifyGpu`, `packages/sdk/src/device.js`). A name that names no GPU is `unknown`: Safari's "Apple GPU", which every browser on an iPhone or iPad gives and Safari on a Mac can, Apple silicon included (one name for an M1 and an M3 Max), "WebKit WebGL" and Firefox's "Mozilla". On a phone the browser SDK and the Godot, Unreal and GameMaker web builds make it `low`, as every phone GPU a name tells is next to a desktop one, and a Mac in Safari `unknown`; an iPad that asks for desktop pages says Macintosh and is `unknown` too. Unity sends a phone's device tier, from its cores and memory, in a WebGL build too; the engine SDKs' native phone builds send the device tier as well (GameMaker, `low`). The server reads a session from an SDK released before this rule, which made a Mac in Safari `low`, as `unknown`: a `low` tier from Safari on macOS, not a phone, whose GPU is "Apple GPU" or not sent (anonymous mode). It reads the same in the Sessions and Live views and a bug report's device line; daily rollups stored before that keep the tier they had.
- **Retention** (D1, D7, D30): of the players first seen on a UTC day (a cohort), the share that played again on the
  1st, 7th and 30th day after it. Only players with an ID count (install or full mode, §4b): an anonymous session is
  filed under its own ID. A player's first-seen day is the day of their first event the store has (its first-seen
  index, which lasts as long as the store keeps data: the plan's retention on Glitchless Cloud, so a player gone
  longer than that is new again). They join that day's cohort
  when a session of theirs in the selection (env, version) started on it, as sessions count on the day they start.
  A cohort is a whole day of the range, and its Dn is null until day N has ended inside the range. Up to 31 days it
  is exact from session states; past 31 days a store with daily rollups (§7) reads each day's sample of new players
  against the days' samples of active players, exact while small and named in `meta.approximate` (`retention`) once
  capped.
- **Release order**: how versions are compared, oldest to newest, the same whatever the range: by when the store first
  saw each version (the time of its earliest event, from the store's version first-seen index, §6). A range that
  starts after a release, while players of the version before it still play, often sees the new version first; the
  version finding, the `versions` query (and `glitchless_compare_versions`, which compares its last two), the alerts'
  release rule and the weekly summary still compare the new version against the old one. A version the index has no
  sighting of (one the game already had when the index began) came before every version it has, so it goes first.
  Without sightings, versions that all read as version numbers (`1.2`, `1.10.0`, `2.0.0-beta.3`) go in version order,
  a pre-release before its release; anything else (commit hashes, names) in the order the range first saw them.
- **Players now**: sessions that sent anything in the last two minutes, counted as batches arrive. The open-source
  server counts in memory, per process; Glitchless Cloud counts across every server instance (whole minutes: this
  one and the two before) through the `auth.playersNow` hook.
- **Property lean**: a finding names a session property (§2 `props`) when most of the problem falls on one value: of
  the sessions it hit (an error issue's sessions, a wall's sessions that never got through), 60% or more and 5 or
  more have that value, at least 1.5× its share of every session (`evidence.property: {key, value, sessions,
  share_pct, all_pct}`; "Most of it falls on class necromancer: 82% of the sessions it hit, against 30% of all
  sessions"). Over 31 days or less.
- **Slow setting** (finding `perf-prop-<key>`): a session property with 2 to 10 values, each with 20+ sessions that drew
  frames, where one value's frame p95 is 1.5× the rest's and late on its own screens (5% or more of its frames over
  budget, Frame budget above: a phone model on 60 Hz screens is slower than one on 120 Hz without being late) ("Frame
  time on preset ultra is 41 ms for the slowest 5% of frames, against 18 ms on the rest").
- **Platform**: Valve's hardware named by Steamworks (`steam_hardware`: Steam Deck, Steam Machine, Steam Frame, §4c),
  else a Steam Deck (`steam_deck`), whatever OS the build is for, else the OS. Performance breaks frame times down by
  it (`by_platform`).

## 4b. Privacy levels

This is the one definition every SDK follows (the browser, Godot, Unity and Unreal SDKs, and any SDK added later):
the same levels, the same ID and the same Steam Deck rule. The Roblox SDK has only anonymous mode (§5e): its ID would
have to be kept against the player's Roblox account. `session_start` says which level (`privacy`), and each
SDK's PRIVACY.md lists exactly what it sends at each.

| | anonymous (default) | install | full |
| --- | --- | --- | --- |
| `player_id` | null: the server files the session under its session ID | the **player ID**: random `p_` + 12 characters `[a-z0-9]`, made on first launch and kept on the device | the same stored ID |
| kept in | nothing; an ID another build left is deleted | browser `localStorage['glitchless.pid']`; Godot `user://glitchless/player_id`; Unity `persistentDataPath/glitchless/player_id` (PlayerPrefs `glitchless.player_id` in WebGL builds); Unreal `Saved/Glitchless/player_id` (a web build: in the page's `localStorage` too, §5c) | the same |
| session ID | random per launch, in memory only | random per launch, saved with unsent batches until they go | the same as install |
| device | coarse: OS, tiers, screen, renderer, `steam_deck` | as anonymous | adds model, OS version, GPU, cores, memory |
| positions | off (on with `positions`) | as anonymous | on |
| unsent batches on the device (engine SDKs; the browser keeps none) | without the session or player ID (each keeps its own `batch_id`, §2) | with their session and player IDs | the same as install |

Install mode adds one thing to anonymous mode, the stored player ID (and, since that ID is on the device anyway,
unsent batches keep their IDs), so retention (D1, D7, D30, §4) can be counted without knowing who the player is: the
ID is random, made by the SDK, and tied to no account, device or advertising ID. Install and full mode share it, so a
game that moves between them keeps its players; anonymous mode deletes it. The browser, Godot and Unity SDKs can
reset it (`resetInstallId()`, `reset_install_id()`, `Glitchless.ResetInstallId()`): that deletes the stored ID, the
session in progress keeps sending the ID it started with (so it is never split), and the next launch makes a new ID
that nothing links to the old one. Where nothing can be stored (a browser that blocks localStorage) the ID lasts one
launch.

**Turned off.** In every mode a player can turn Glitchless off, and back on, from the game's settings (§4d): off sends
nothing more and drops what was waiting. Once the game has called it, the choice is saved on the device as `on` or
`off`, which holds nothing about the player.

**Properties** (§2 `props`) go with the session in every mode, as event attributes do: the game's words about the
session (its mode, a rank tier, a class, the server region), never about the person. In anonymous mode nothing ties one
session's properties to another session's. The SDKs and intake drop keys that name a person or a device and values
shaped like an email address, a phone number, a link or an ID, and a property with more than 200 values on a day is
treated as the ID it is (`(too many values)`, §3b).

**Steam Deck.** A Steam Deck is one when Steam says so (`SteamDeck=1`, set under Steam and Proton), the board is
Valve's Jupiter (LCD) or Galileo (OLED) (`/sys/class/dmi/id/board_vendor` and `board_name`), or the OS is SteamOS
(`ID=steamos` in `/etc/os-release`); a Windows build under Proton reads the same files through Wine's `Z:` drive. On
one, in every mode, the engine SDKs send `steam_deck: true` (and `false` elsewhere), `gpu_tier: "low"`, and
`os: "SteamOS"` when it runs SteamOS or Steam set `SteamDeck` (a Deck under another Linux keeps its OS name). The
browser SDK sends `steam_deck: true` when the browser shows the Deck's GPU (AMD Custom GPU 0405 or 0932,
"vangogh") or a user agent names it, with `gpu_tier: "low"`, and nothing when unsure. Only these fields are sent,
never what they were read from.

**Where an iOS build came from.** A TestFlight build is a release build, so it reports the game's `prod` environment
like an App Store install, and its purchases are free sandbox ones. The engine SDKs (Godot, Unity, Unreal) tell them
apart in every mode, with no native plugin, from three files the app can already see, checking only that they are
there:

| | `StoreKit/receipt` in the data container | `StoreKit/sandboxReceipt` there | `embedded.mobileprovision` in the bundle | `distribution` |
| --- | --- | --- | --- | --- |
| App Store | yes: Apple writes it with every App Store install | | | `app_store` |
| TestFlight (and App Review, which installs the same way) | | after a sandbox purchase | | `testflight` |
| Xcode, ad hoc or enterprise profile, the Simulator | | after a sandbox purchase | yes (the Simulator: its path says so) | `development` |

So a receipt means the App Store, a profile means a development build, and no receipt on an iPhone or iPad (a data
container under `/var/mobile/Containers/Data/Application/`) means TestFlight. An iPad app on a Mac without a receipt
can't tell and sends no `distribution`. The data container is `$HOME` (Godot `user://` and Unity's
`persistentDataPath` are its `Documents`); the SDKs look in the bundle's `StoreKit/` too. One install is misread: an
App Store app restored from a local backup without a network has no receipt until it gets one, so it reads as
TestFlight until then. A TestFlight or development install's session is `tester` unless the game sets a session type
or a bot flag makes it `synthetic`, and a purchase made in it says `sandbox: true` (§3b). Players' numbers (findings,
share links) read `user` sessions, so testers stay out of them; `type=tester` finds them (§3).

**Where an Android build came from** (Godot). Godot reads whether the build is a debug one and which app installed
it (Android's installer package, through the AndroidRuntime singleton of Godot 4.4 and later, with no plugin), and
sends only the answer:

| | `distribution` | session |
| --- | --- | --- |
| A debug build, whatever installed it | `development` | `tester`, its purchases `sandbox: true` |
| Installed by Google Play (`com.android.vending`) | `google_play` | a player's |
| Installed by adb (Godot's one-click deploy, Android Studio), from an APK file (the package installer, Files by Google), by Firebase App Distribution, or by nothing on record | `sideloaded` | `tester` |
| Installed by another app store (Amazon Appstore, Galaxy Store, AppGallery…) | `store` | a player's |

On Godot before 4.4 the installer can't be read: a release build sends no `distribution` and stays a player's. Google
Play's testing tracks install through Google Play, so their testers read as players. A game sold as an APK outside the
stores (itch.io) passes `session_type: "user"`, which wins over this, as it does on iOS.

Apple deprecated `appStoreReceiptURL` in iOS 18 for `AppTransaction`, whose `environment` (`production`, `sandbox`,
`xcode`) is the API's own answer; it is Swift-only and asynchronous, so it needs a native plugin in every engine. The
receipt file is still written. Should Apple ever stop writing it, App Store installs on a phone would read as
TestFlight, and the SDKs would have to read `AppTransaction` through a plugin instead.

**Google Play's testing tracks** can't be told apart on the device. Internal, closed and open testing install from the
Play Store like production (`InstallSourceInfo` names `com.android.vending` as the installer and the store as the
source on every track), and nothing on the device says which track a build came from. A licence tester's test
purchase is marked only server-side (the Play Developer API's `purchaseType` 0) or by a billing library that asks it
(RevenueCat's `isSandbox`), so a game passes that on as `sandbox: true`, and a build for a testing track can send its
own `env` (`beta`) or version. Firebase Test Lab phones (the pre-launch report) are already `synthetic` (§5).

## 4c. Steam facts

A game that already uses Steamworks gets Steam facts on each session, so every chart, filter and comparison can split
by Steam build, beta branch and Steam hardware. Each SDK reads only what the game has set up, with no dependency on
Steam: nothing until Steamworks is initialised, and nothing at all without it. They go in `session_start.device`, in
every privacy mode, each only when the game's wrapper has the call:

| field | from | value |
| --- | --- | --- |
| `steam_build` | `ISteamApps::GetAppBuildId` | the Steam build ID; left out when 0 (not a build downloaded from Steam) |
| `steam_branch` | `ISteamApps::GetCurrentBetaName` | the beta's name, or `public` on the default branch |
| `steam_hardware` | `ISteamUtils::IsRunningOnSteamHardware` (SDK 1.65), before it `IsSteamRunningOnSteamDeck` | `deck`, `machine`, `frame` or `none` |
| `proton` | `ISteamUtils::IsRunningUnderProton` | true or false |
| `big_picture` | `ISteamUtils::IsSteamInBigPictureMode` | true or false |
| `steam_controller` | `ISteamInput::GetInputTypeForHandle` of the first connected controller, once the game has started Steam Input | `steam_controller`, `xbox_360`, `xbox_one`, `generic_xinput`, `ps4`, `apple_mfi`, `android`, `switch_joycon_pair`, `switch_joycon_single`, `switch_pro`, `mobile_touch`, `ps3`, `ps5`, `steam_deck`, `steamos_handheld`, `switch2_pro`, `steam_controller_2026`, `steam_frame_controllers`, `unknown`, or `other` for a newer type |
| `family_shared` | `ISteamApps::BIsSubscribedFromFamilySharing` | true or false |
| `timed_trial` | `ISteamApps::BIsTimedTrial` | true or false (not the seconds) |
| `steam_language` | `ISteamApps::GetCurrentGameLanguage` | the game's Steam language, such as `english` or `schinese` |

**No Steam ID, ever.** No SDK reads the player's Steam ID, the app's owner (`GetAppOwner`) or their name, in any mode.
Valve's rules on sending Steam IDs to third parties are unclear, so none is sent; each PRIVACY.md lists the fields and
has lines a game can adapt for its own privacy policy.

**Where they come from.** Unity: Steamworks.NET (after `SteamAPI.Init`, or once its `SteamManager` says initialised)
or Facepunch.Steamworks (`SteamClient.IsValid`), found by reflection. Godot: the `Steam` singleton GodotSteam registers
(`Engine.has_singleton("Steam")`), once `get_steam_init_result()` says OK or `current_app_id` is set. Unreal: only
while the `SteamShared` or `OnlineSubsystemSteam` module is loaded, through Steam's flat C API in the steam_api
library that module loaded (the plugin links nothing of Steam's). Browser: steamworks.js in Electron, only from the
client the game passes as `steam` (steamworks.js aborts the process if called before its `init()`, so the SDK never
probes for it); it has no family sharing, timed trial, Proton or Steam hardware calls, so those are left out. An
engine SDK reads them when `session_start` is built and again until Steamworks answers, so a game that initialises
Steam after Glitchless still sends them.

**Version.** A game that passes no version to init reports `steam-<build>` (`steam-18231`) when it runs a Steam build,
so version comparisons work build by build out of the box; a version the game passes always wins, and without a Steam
build the SDKs fall back as before (Application.version, `application/config/version`, the project's version).

**Server.** Intake keeps the facts in one shape (`server/src/ingest.js`: a build is a positive integer, the hardware
one of the four words, flags booleans, words trimmed and capped) and `steam_hardware: deck` sets `steam_deck: true`.
Every query takes them as filters (§3); boards split breakdowns by them (`$steam_branch`) and versions panels and the
`versions` query compare branches or builds (§3b). The platform (§4) is `Steam Deck`, `Steam Machine` or `Steam
Frame` from `steam_hardware`, else the SDKs' `steam_deck` tag finds a Deck. Filters and comparisons by them read
sessions: a store that keeps hour summaries reads raw events for a filter (as for session types), and a range of more
than 31 days is answered over its last 31 days (`meta.note`); `by_steam_branch` and `by_steam_build` in performance
work over any range. A breakdown by a Steam fact counts events per session, so a series can't be split by one, and
sums (kept per minute and currency) aren't split by one either.

## 4d. The player's off switch

Every SDK that runs on a player's device has one call for a "Share performance data" toggle in the game's settings,
so a player can turn Glitchless off at any time and back on: the browser's `glitchless.setEnabled(on)`, Godot
`Glitchless.set_enabled(on)`, Unity `Glitchless.SetEnabled(on)`, Unreal `FGlitchless::SetEnabled(bOn)` (Blueprint
**Set Enabled**), GameMaker `glitchless_set_enabled(on)`, Roblox `Glitchless.setEnabled(player, on)` on the server and
`Glitchless.setEnabled(on)` from a LocalScript. It is the player's choice, on top of the developer's: Init,
its `enabled` option, an intake and the off flags (`--glitchless-off`, a build that sends only with `--glitchless`)
still decide whether a build sends at all. The switch can turn a build that sends off; it never turns on one that
doesn't. A call that changes nothing (on while on, off while off) only saves the choice, so a game may call it with
its saved setting every time it starts.

**Off** (`setEnabled(false)`):
- The choice is saved on the device first (below).
- Nothing more is measured or sent, from that call on: no frames, hitches, errors, events, counts, positions or
  network samples are kept, and no request of any kind goes out, `GET /v1/health` included. Every call stays safe and
  does nothing. The bug report form doesn't open, and a bug report from the game's own UI answers `off`. Measuring
  for an agent (`measure()`, `--glitchless-measure`) has no frames to measure and says Glitchless is off.
- Everything waiting is dropped: the events queued in memory, the open frame window with its counters and positions,
  hitches waiting for their causes, counters waiting for `GET /v1/health`, batches waiting to be sent again, and the
  outbox on the device (the engine SDKs; a server role's too), bug reports in it included. A request already on its way
  can't be called back; its answer is ignored.
- The session ends without a `session_end`, and a level going ends without a `level_abandon`: after the player says
  no, nothing more is sent. The server sees the session go quiet, as when a game is killed. It isn't counted as a crash
  (that takes a fatal error, §4).
- What the game has said stays in memory, unsent: the level, properties, groups, zone and gauges, so a session started
  later carries them.
- The player ID (install and full mode, §4b) stays on the device, so a player who turns Glitchless back on is still
  one player. Forgetting it is the separate reset setting (`resetInstallId()`, where the SDK has it).

**On** (`setEnabled(true)`, after off): the choice is saved, and a new session starts in the same launch, as after a
long time in the background: a new session ID, its own `session_start` (with the properties still set), a `group` event
for each group still set, and measuring from the next frame. The level stays the current one, so events carry it, but
the attempt that was going when the player turned Glitchless off isn't open in the new session: until the next level
start, a `level_complete`, `level_fail` or `level_abandon` for that level is dropped, so no outcome arrives without its
start. No `load` is sent in the new session: a load is only true of a launch measured from its start, so a launch
that started off, or was turned off before its first batch, sends none at all.

**Remembered across launches.** The SDK saves the choice on the device and reads it before anything else when it next
starts. So a player who turned Glitchless off sends nothing at all from the first frame of every later launch (not the
outbox of an earlier launch, not a health check) until the game turns it on again. The SDK keeps it, rather than the
game passing it to Init each launch, because:
- Glitchless often starts before the game reads its own settings: Unreal from Project Settings with the engine, Unity
  before the first scene (and from its Bootstrap component without a line of the game's code), Godot as an autoload,
  and it sends the last launch's outbox, a crash among it, as soon as it starts. A choice passed to Init would have to
  be read and passed ahead of all that in every engine, and a game that forgets the line would send for a player who
  said no. Kept by the SDK, the off switch holds however the game is wired;
- it is the same rule in every engine, so each PRIVACY.md and the store answers can say once that a player who turns it
  off sends nothing more.

The game still owns its toggle: it can keep the setting with its others and call `setEnabled(saved)` as it starts
(changing nothing else when the two agree), and read the switch back with `isEnabled()` (below).

| SDK | saved in |
| --- | --- |
| browser | `localStorage['glitchless.enabled']`; where storage is blocked, the choice lasts the page load, so the game passes its own setting with `setEnabled(saved)` after `init` |
| Godot | `user://glitchless/enabled` |
| Unity | `persistentDataPath/glitchless/enabled` (WebGL: PlayerPrefs `glitchless.enabled`) |
| Unreal | `Saved/Glitchless/enabled` (a web build: in the page's `localStorage` too, §5c) |
| GameMaker | `glitchless/enabled` in the save area |
| Roblox | the game's DataStore `Glitchless`, key `u<UserId>` (Roblox keeps nothing on the player's device a game can write; the server reads it as the player joins) |

It holds `on` or `off` and nothing else, the same on every device that made the same choice, so it ties nothing to
anyone. It is kept in every privacy mode, and only once the game has called `setEnabled`. An outbox found at start
while the choice is off is deleted unread.

**Asking first** (`optIn`). With `optIn: true` (Godot `"opt_in": true`, Unity `OptIn = true`, Unreal `bOptIn` and the
project setting **Opt In**, GameMaker `opt_in: true`), a device with no saved choice starts off: nothing is measured,
kept or sent until the game calls `setEnabled(true)`, for a game that asks the player before collecting anything.
Without it, Glitchless is on until the player turns it off. A saved choice wins over both. A game server has no
player to ask, so `optIn` leaves it on (a game's player and server builds can share their options). Unity's automatic start
and Godot's autoload (both measure before `Init`) read the saved choice too, and keep no early frames for a player who
turned it off; with `optIn` they learn of it only at `Init`, and drop what they kept then.

**Reading it.** `isEnabled()` (Godot `is_enabled()`, Unity `Glitchless.Enabled`, Unreal `FGlitchless::IsEnabled()` and
Blueprint **Is Enabled**, GameMaker `glitchless_is_enabled()`) is true while Glitchless is on: the build sends (it has
an intake and wasn't turned off at Init or by a flag) and the player hasn't turned it off. In a build that sends nothing, such as Godot or GameMaker run from the editor
without `--glitchless`, it is false whatever the player chose, so a settings menu shows the game's own saved setting
(or `isEnabled()` in a build that sends).

**Servers.** A game server role (Godot, Unity, Unreal) follows the same switch: Godot and Unity read the same file
(the role is known only at Init, after the choice is read), an Unreal dedicated server its own
`Saved/Glitchless/Server/enabled`; an Unreal listen server's own session follows the player's switch, since it runs
on their machine. The Node server SDK has none: a
server's operator who doesn't want it doesn't call `init`.

**What it doesn't touch.** What was sent before the player turned Glitchless off stays on the server for the game's
retention (§6); a player who wants it deleted asks the game's developer.

## 5. Godot SDK

`godot/addons/glitchless` sends the same envelope with `"sdk": "glitchless-godot/0.7.5"` and the same event types. See its [README](../godot/addons/glitchless/README.md) and [PRIVACY.md](../godot/addons/glitchless/PRIVACY.md). Differences:

| | |
| --- | --- |
| envelope | `player_id` is null in anonymous mode (the default), and the server files the session under `session_id`; install and full mode send the stored `p_…` player ID (`user://glitchless/player_id`, §4b) |
| off switch | `Glitchless.set_enabled(on)`, `is_enabled()` and the `opt_in` option (§4d). The choice is saved in `user://glitchless/enabled` (a dedicated server reads the same file: the role is known only at `init`, and the choice is read before the first frame) and read by the autoload before it measures anything, so a player who turned it off has no early frames kept; with `opt_in` and no saved choice, `init` drops what was kept before it. `enabled`, the build's own switch (`init`'s `enabled` option, off in debug builds unless `--glitchless`; a web export's debug build is on when its page isn't on the developer's own machine, below), is false while the player has it off |
| `session_start` | `session_type` is `synthetic` with `--autoplay`, `--glitchless-synthetic` (a web export: `?glitchless-synthetic`), `--glitchless-measure`, headless (except a dedicated server's, below), or on Google Play's pre-launch report phones (the Android system setting `firebase.test.lab` is `true`, read through the AndroidRuntime singleton, or the GPU is a software renderer such as SwiftShader; neither is sent), else `tester` on a TestFlight or development install on iOS (§4b), unless the game passes `session_type`. `props`: the properties set before the first batch, when there are any. `continued: true` on the one sent again before an earlier session's saved batches in anonymous mode (§2) |
| `session_start.device` | `browser: "Godot"`, `browser_version` (engine), `os`, `mobile`, `device_tier`, `gpu_tier`, `renderer`, `driver`, `screen`, `dpr`, `refresh_hz`, `steam_deck` (§4b: `os` is `SteamOS` on a Deck running it), `distribution` (iOS, §4b: the files are looked for from `$HOME` and `OS.get_executable_path()`'s folder; Android, §4b: a debug build, and the installer package); full mode adds `model`, `os_version`, `gpu`, `gpu_vendor`, `cores`, `memory_gb`. With GodotSteam, the Steam facts (§4c). `page` and `nav_ms` are null, except a web export's `page` (below). `refresh_hz` is the screen's rate as the OS reports it, its highest, not the rate the game ran at (some 60 Hz iPhones report 120; a ProMotion iPhone in Low Power Mode runs at 60): that is each `frame_window`'s `hz`. A web export asks its page (`web_page.gd`, through `JavaScriptBridge`) and sends what the browser SDK would: `browser`, `browser_version` (major), `os` and `mobile` from `navigator.userAgent` and `userAgentData.mobile`, read by the same rules as `device.js` (`godot/test/web.mjs` holds the two to the same answers), `dpr` (`devicePixelRatio`, 2 places), `screen` (`screen.width`/`height`, CSS pixels), `steam_deck` (a user agent or GPU that names the Deck), and `gpu_tier` from the GPU a WebGL context of its own names (the unmasked renderer, cleaned as `device.js` cleans it); `device_tier` from `hardwareConcurrency` and `deviceMemory` (`unknown` where the browser doesn't give the memory; Godot's own core count stops at 2 on the web); `refresh_hz` null; full mode's `gpu`, `gpu_vendor`, `cores`, `memory_gb` from the page, `model` and `os_version` null. session_start adds `engine: {name: "godot", version, renderer: "webgl"}`, as the browser SDK's engine adapters send theirs, and `page: {url, referrer}` as the browser SDK sends it: `location.origin` and `pathname` (never the query string, which can carry flags and tokens) and the origin of `document.referrer` (null when no page led there), so a game played in itch.io's frame or a Reddit post counts there in `$site` and the itch.io funnel (§3b, §3l) |
| `frame_window` | adds `gpu_ms` (Vulkan and Direct3D 12 only: Godot doesn't time the GPU on Metal or OpenGL), `process_ms`, `physics_ms`, `objects`, `nodes`, `orphan_nodes`, `resources`, `video_mb`, `texture_mb`, `screen`, `window`; `heap_mb` is static memory (debug builds only, else null); `geometries`, `textures`, `programs` are null; `ctx` also holds `nodes`, `orphan_nodes`, `objects`. The top-level counts are the values when the window closed, except the window the game quits in, which keeps the counts last sampled during play (every 30 frames): by the autoload's `_exit_tree` after `get_tree().quit()`, Godot has taken the scene out of the tree; `ctx` holds each gauge's highest value in the window, so a leak check compares like with like (the top-level counts, or ctx's maxima). No frame is timed while a web export's page has lost focus (below) or after `pause_timing(true)` until `pause_timing(false)` (a screen the game draws slowly on purpose; on or off, the last call winning): those frames are in no window, and the window open as timing stops or starts again closes then. `hz` and `budget_ms` are measured from the frames: the 20th percentile of frame times under 100 ms (a frame can take longer than the screen's interval, never less), a first guess after 30 frames, the answer at 120, a look every 480 frames that only ever goes faster, and lowered when the OS says the screen slowed down (Low Power Mode). A window never spans two levels |
| `hitch` | `causes` from `shader_compile`, `scene_change`, `node_spawn`, `script`, `physics`, `render`, `gpu_or_os`, `frozen`; adds `process_ms`, `physics_ms`, `render_ms`, `gpu_ms`, `pipeline_compiles`, `nodes_added`; `loaf` is empty |
| `load` | `ts` is the first frame; `ttff_ms` counts from the engine's start; `first_launch` from `user://glitchless/launched` (the version that last ran) |
| `error` | `kind`: `script` (GDScript runtime error; unhandled, like `js`), `engine`, `push_error`, `shader`, `manual`, `warning`, `crash` (Godot itself died, sent on the next launch; below); adds `recent` (last 6 game events). Not sent: errors raised inside the addon, and the engine's "Connection to remote host failed!" (`stream_peer_tcp.cpp`), logged for each address of a host tried before one connects (an IPv6 address on a network with no IPv6 route, then IPv4), whoever's request it was; intake drops that one from older SDKs too (§2) |
| `death` | `x`, `y`, `z` only when positions are on (full mode or `positions: true`); the server leaves unplaced deaths off heatmaps and hotspots |
| `session_end` | `reason`: `background`, `pagehide` (a web export's page went away), `close`, `quit`, `measure`, `crash` (below) |
| crash | No GDScript runs once the engine dies, so a player build keeps `user://glitchless/running-<launch>.json` (`<launch>` a random name for this launch) while a session plays: written at every batch, at `level_start` and, on a desktop, every 2 s between (on a worker thread), removed on every normal quit or close and on `NOTIFICATION_APPLICATION_PAUSED`, written again on `RESUMED` (a new session's at its first batch, 2 s after). It holds the session's group (its start time), `alive` (last written), `every` (how often it says so: 2000 on a desktop, the flush interval elsewhere), the build, level, groups, zone and `recent`, and in anonymous mode the session's `session_start` (no ID), in install and full mode `sid` and `pid`. A launch that finds another launch's file on a phone or a console (no `pc` feature: one copy runs at a time) takes it for a crash at once. On a desktop it decides whether that launch crashed or is a second copy still playing: one whose `alive` is over `3 × every + 2 s` old crashed; any other is watched every second, and is no crash once it goes or its `alive` moves, and a crash once it has stayed as it was for `2 × every + 1 s` (so a launch right after a crash sends it about 5 s in, and one that stops first leaves it to the next), or once its crash log has stopped growing for 1 s (the handler may still be writing it). A copy whose main thread stops for that long (a long synchronous load, a debugger) is taken for a crash. SDK 0.7.1's `running.json` is read too, with `every` this launch's flush interval. A `running-*.json.tmp` over a minute old (a launch stopped mid-write) goes. For each crash it adds one saved batch to that session's (its group), sent as the outbox's are: an `error` of kind `crash` (fatal) and `session_end` reason `crash` at the same `ts`, with no `level_abandon`. Its `batch_id` is made from the file (a hash of its name, group and `alive`), so two copies that both find it send one, and the running file goes once a save with the crash is on disk; a batch already in the outbox isn't added again. In anonymous mode that is a fresh session ID, after the session's `session_start` again, `continued`, when its first batch had gone (§2); install and full mode keep the session's ID. On `NOTIFICATION_CRASH` (Godot's crash handler: debug export templates and the editor's binary; release templates have none) the autoload starts `user://glitchless/crash-<launch>.log` with `{at, level, recent}` and the errors heard that frame, and the logger appends what the handler prints. With it, `ts`, `level` and `recent` are the handler's, `message` is the handler's line after its function name (`Program crashed with signal 11`; Windows MSVC builds: `Program crashed`), `fn`, `source`, `line` the GDScript backtrace's top frame, and `stack` is `crash: <message>`, the script frames as `    at fn (res://file.gd:line)`, the errors (`ERROR: …`), `Engine version: …` and the engine's frames, scrubbed like other errors. Without it (a release build's crash, a force quit, SIGTERM, which Godot doesn't handle, a flat battery), `ts` is `alive`, `message` is `The game stopped without closing` and `fn` is null, a fingerprint of its own. None is kept in a web export, a dedicated server (stopped with SIGTERM), a run under the editor's debugger (its Stop button kills it), an unsampled session or while the player has it off (`set_enabled(false)` deletes every launch's files unread). Two copies running on one device each keep their own running file, and a quit removes only its own. They still share the outbox: a copy that starts sends what the other hasn't sent yet, which `batch_id` stores once |
| `level_abandon` | `level_abandon()`; sent by itself, with `reason` `background`, `pagehide`, `close` or `quit`, before `session_end` when a level is open (§2) |
| web export | Batches go as `text/plain` (no CORS preflight; the server reads the JSON whatever it says). Godot hears nothing as a page hides or goes, so `web_page.gd` listens to it: hidden (`visibilitychange`), what is waiting goes by `navigator.sendBeacon` and the session goes on; `pagehide` ends the session (`session_end` and `level_abandon`, reason `pagehide`) and beacons the rest; `get_tree().quit()` beacons its end too; `pageshow` from the back-forward cache goes on as a phone back from the background. From the window's `blur` to its `focus` (or a press while `document.hasFocus()`, not a wheel turn), no frame is timed: a browser may throttle a window behind others to a frame every half second or second while `visibilityState` stays `visible`. A page without focus as the game starts (a frame the player hasn't clicked into) starts that way. The batch on its way goes again by beacon under its `batch_id`; a bug report keeps its own request; one the browser turns down (about 64 KB at a time) waits for the next send. `user://` is IndexedDB: the outbox, player ID and off switch are kept per site across visits. The outbox is written in place, and emptied rather than removed, since a file that disappears during Godot's copy to IndexedDB fails the whole copy. The page's address (never sent) stands in for the command line: on the developer's machine (`file:`, `localhost`, `*.localhost`, `*.local`, loopback and private addresses) a debug build sends only with `?glitchless`; on any other page it sends (Godot's export dialog exports with debug on unless it's unticked). `?glitchless-debug` and `?glitchless-synthetic` work there too, and no other flag. Works with thread support off and on; the intake answers with `Cross-Origin-Resource-Policy: cross-origin`, so a cross-origin-isolated page (threads) may read a beacon's answer |
| `custom` | also `screen_change`, `app_resume`. `track()` adds `sandbox: true` to a purchase in a TestFlight or development install (§3b) |
| `bug_report` | `bug_reports` in init options adds a form F2 opens (F8 too while the game sets no `hotkey`; F8 alone is the Godot editor's Stop shortcut on Windows and Linux, which closes a game run from it): a `CanvasLayer` that pauses the tree while open, with `bug_report_opened` and `bug_report_closed` signals. `report_bug(note)` sends one from the game's own UI. `screenshot` is the root viewport's last frame with its longer side at most 960 px (the browser caps the width), none in headless runs |
| `counts` | `count(name, what = null, n = 1)`: `what` is a dictionary or one word (`what`). Each window (the `flush_interval` window, and up to each `level_start`) keeps an entry per name and group (its string and boolean attributes, the first 4), sums its numbers (the first 4) as passed, and adds `n` (at most 1,000,000 a call). 64 entries a window; past that a known name's new group goes under its attributes as `(other)`, and a new name's `n` goes to `dropped`. One `counts` event per window that counted anything: `ts` and `duration_s` are the window's, each entry `{name, attrs, n, sums?, first_ts}`. A debug build warns once when one name is tracked over 20 times a second. Not sent, with one warning, to a server whose `features` lack `counts` |
| `props` | `set_property(key, value)`, `set_properties(dict)`, the `properties` option; null removes. Checked in `properties.gd`: keys `^[a-z][a-z0-9_]{0,31}$`, 12 a session; values a string (trimmed, cut to 64), a boolean or a whole number within ±1,000,000 (a whole float becomes an int; fractions are dropped); the reserved keys of the design (A6) plus `zone`, `match`, `party`, `run` and every Steam fact; the identifying keys; and values shaped like an email, a URL (`scheme://` or `www.`), a phone number (a run of digits, spaces and `().-` holding 7+ digits), 7+ digits in a row, a UUID, 16+ hex characters with a digit and a letter, or 16+ base64 characters with a digit, a capital and a small letter. A dropped one warns once in a debug build. Later changes: one `props` event a window at most, with the changed keys and null for removed ones. Nothing is stored; a new session (back after `session_timeout`) carries them in its own `session_start` |
| `group` | `set_group(kind, id = "", attrs = {})` returns the ID sent. `set_group("run")` makes `r_` and 12 characters; a run ID passed back resumes it in install and full mode, and is swapped for a new one in anonymous mode; both say `resumed: true`. Match and party IDs (8–64 of `[A-Za-z0-9_.:-]`, else dropped) are sent as `h_` and the first 24 hex characters of SHA-1 over the lowercased service, `:` and the ID (every SDK: `zoomies` and `m_8f2c91d04ab7` give `h_d8a6ac978165726ac21a722b`), so a server and its clients on any engine send one ID; `hash_group_ids: false` sends them as they are. Setting or clearing a group closes the window. While set, every event, window, counts, props and bug report carries `match`, `party` or `run` (`load` and `session_start` don't). Groups set before `init()` go out then; a new session sends a `group` event for each still set |
| `level_start` | `level_start(level, attrs = {})`: `attrs` as given, left out when empty |
| `zone` | `set_zone(name)` (null or "" clears; cut to 64): every event and window carries `zone`. A new zone closes a window that has run a second or more, so a window never spans two zones unless the player crosses back and forth within a second |
| `frame_window.net` | read once a second from `get_tree().get_multiplayer().multiplayer_peer` (`network: true`, the default), by class name and ClassDB constants, so a build without ENet loads. ENet client: `get_peer(1).get_statistic()` `PEER_ROUND_TRIP_TIME`, `PEER_ROUND_TRIP_TIME_VARIANCE` (`jitter_ms`), `PEER_PACKET_LOSS` / `PACKET_LOSS_SCALE`; bytes from the host's `pop_statistic(HOST_TOTAL_SENT_DATA / HOST_TOTAL_RECEIVED_DATA)`, which resets them. WebSocket and WebRTC give no round trip: `net_sample(rtt_ms, loss_pct, jitter_ms)`. `rtt` is a sketch at `a: 0.05`; `transport` `enet`, `websocket`, `webrtc` or `custom`; `link` is always null; a listen server's host sends `host: true` with round trips of 0. No `net` on a window that was never connected |
| `disconnect`, `reconnect` | from the MultiplayerAPI's signals: `peer_disconnected(1)` then `server_disconnected` is a drop; `server_disconnected` alone is the game closing its own connection, and sends nothing. ENet: data arriving with the drop (the server's disconnect) is `server_closed`, none is `timeout`; WebSocket: close code 1000 or 1001 is `server_closed`, else `connection_lost`; `connection_failed` is `failed_to_connect`. Recorded at the end of the frame, so `net_disconnect(reason)` from the game's own handler wins (`disconnect` is Object's own method). `connected_s`, and `rtt_p95` and `loss_pct` of the window so far, else the last. With a level open: `level_abandon` reason `disconnect`, and the game's fail or abandon for that attempt is dropped. `reconnect` (`after_s`) on connecting again within 300 s; back in the same level, it plays on. 20 a session; `net_reconnect()` for other netcode |
| server mode | `role: "server"`, a dedicated-server export (`OS.has_feature("dedicated_server")`), `--glitchless-server` or a bare `--server` (`role: "player"` overrides). The envelope adds `role: "server"` with the game's own `service` (intake files it under `<service>.server`) and `player_id: null`; privacy is anonymous, positions, bug reports and rage input are off, and headless is `user`. `session_start.server`: `tick_hz` (`Engine.physics_ticks_per_second`), `max_players` (option), `build` (`dedicated`, `headless` or null), `region` (option, checked as a property value), `host {os, cores, memory_gb}`. `server_window` in place of frame windows, hitches, positions and `load`: a tick runs from Glitchless's first `_physics_process` to the next one or to the frame's first `_process`, so the physics step is in it; adds `budget_ms`; `players` from `multiplayer.get_peers()` or `set_players(n)`; `rtt_p95` over each peer's ENet round trip, sampled once a second; `in_kbps`/`out_kbps` from the ENet host; `mem_mb` and `cpu_pct` (percent of one core) from `/proc/self` on Linux (elsewhere `mem_mb` is static memory, debug builds only); `net_objects` null. A session is cut every 6 hours (`session_end` reason `max_duration`), or per match with `session_per_match` (reason `match_end`). Nothing is sent until `GET /v1/health` lists `server_mode`; a server that answers without it gets nothing, and the batches are dropped with one warning. Unsent batches go to `user://glitchless/server_outbox.json` |
| `features` | `GET {intake}/v1/health` when `init()` runs, and again after the next batch is taken (a dedicated server: every 15 s) until it answers: `features` as an array of names or an object of booleans |

## 5b. Unity SDK

`unity/Packages/gg.glitchless.sdk` (Unity 6.0 LTS and later) sends the same envelope with `"sdk": "glitchless-unity/0.7.6"`. See its [README](../unity/Packages/gg.glitchless.sdk/README.md) and [PRIVACY.md](../unity/Packages/gg.glitchless.sdk/PRIVACY.md). Differences:

| | |
| --- | --- |
| envelope | `player_id` is null in anonymous mode (the default); `Privacy.Install` and `Privacy.Full` send the stored `p_…` player ID (§4b). `batch_id` (§2) on every batch, kept through retries and saved with the batch in every mode. A server (below) adds `role: "server"` and always sends `player_id` null |
| off switch | `Glitchless.SetEnabled(bool)`, `Glitchless.Enabled` and `GlitchlessOptions.OptIn` (§4d). The choice is saved in `persistentDataPath/glitchless/enabled` (WebGL: PlayerPrefs `glitchless.enabled`) and read by the automatic start, so a player who turned it off has no early frames kept. `GlitchlessOptions.Enabled = false` and `--glitchless-off` still turn a build off whatever the player chose |
| `session_start` | `session_type` is `synthetic` in batch mode (not on a server: below), with `--autoplay`, `--glitchless-synthetic`, `--glitchless-measure`, or on Google Play's pre-launch report phones (Android's `firebase.test.lab` setting is `true`, read through `UnityPlayer.currentActivity`'s content resolver, or the GPU is a software renderer such as SwiftShader; neither is sent), else `tester` on a TestFlight or development install on iOS (§4b), unless the game sets `SessionType`. `continued: true` on the one sent again before an earlier session's saved batches in anonymous mode (§2) |
| `session_start.device` | `browser: "Unity"`, `browser_version` (engine), `os`, `mobile`, `device_tier`, `gpu_tier`, `renderer` (`built-in`, `urp`, `hdrp`), `driver` (graphics API), `screen`, `dpr` (null), `refresh_hz` (`Screen.currentResolution`'s rate as the OS reports it, not the rate the game ran at: that is each `frame_window`'s `hz`), `steam_deck` (§4b: `os` is `SteamOS` on a Deck running it), `distribution` (iOS, §4b: the files are looked for from `$HOME` and `Application.dataPath`'s folder, with no native plugin); full mode adds `model`, `os_version`, `gpu`, `gpu_vendor`, `cores`, `memory_gb`. With Steamworks.NET or Facepunch.Steamworks, the Steam facts (§4c). `page` and `nav_ms` are null, except a WebGL build's `page` (below). A WebGL build asks its page (`Runtime/Plugins/WebGL/Glitchless.jslib`, `WebPage.cs`) and sends what the browser SDK would: `browser`, `browser_version` (major), `os` and `mobile` from `navigator.userAgent` and `userAgentData.mobile`, read by the same rules as `device.js` (a fixture from it holds the two to the same answers), `dpr` (`devicePixelRatio`, 2 places), `screen` (the page's `screen.width`/`height`, CSS pixels) and `steam_deck` (a user agent or GPU that names the Deck, §4b); session_start adds `engine: {name: "unity", version, renderer: "webgl" \| "webgpu"}`, as the browser SDK's engine adapters send theirs, and `page: {url, referrer}` as the browser SDK sends it: `location.origin` and `pathname` (never the query string) and the origin of `document.referrer` (null when no page led there), read by the jslib and held to that by `WebPage.cs`, so a game played in itch.io's frame or a Reddit post counts there in `$site` and the itch.io funnel (§3b, §3l) |
| `frame_window` | frame times from `Time.unscaledDeltaTime`; adds `process_ms` (Update to LateUpdate), `physics_ms` (FixedUpdate and physics), `render_ms` (PostLateUpdate), `gpu_ms`, `setpass_calls`, `batches`, `gc_collections`, `gc_alloc_kb`, `materials`, `objects`, `game_objects`, `gc_reserved_mb`, `system_mb`, `screen`, `window`; `geometries` is the mesh count and `heap_mb` the GC heap; counts Unity only has in development builds are null in release builds. `ctx` also holds `game_objects`, `meshes`, `materials`. `gpu_ms` comes from `FrameTimingManager` (Frame Timing Stats on; the latest frame the GPU finished). The memory and object counts are their values when the window closed (sampled every 30 frames); `ctx` holds each gauge's highest value in the window. `hz` and `budget_ms` are measured as Godot's (§5). A window never spans two levels |
| `hitch` | `causes` from `gc`, `shader_compile`, `scene_change`, `object_spawn`, `script`, `physics`, `render`, `gpu_or_os`, `frozen`; adds `process_ms`, `physics_ms`, `render_ms`, `gpu_ms`, `gc_collections`, `gc_alloc_kb`, `shader_compiles`, `objects_added`; `loaf` is empty |
| `level_start` | also sent when a scene that reads as a level becomes active (with no `attrs`); `Glitchless.LevelStart(level, attrs)` adds `attrs`, what the attempt is (`tier`, `party_size`, a build as a list), with the rules of `custom` attributes. The outcome and deaths don't repeat them |
| `level_abandon` | `Glitchless.LevelAbandon()`; sent by itself, with `reason` `background` (phones), `pagehide` (WebGL), `quit` or `measure`, before `session_end` when a level is open (§2), and `disconnect` when the connection drops mid-level (below); a scene level closes silently when its scene unloads |
| `load` | `ts` is the first frame; `ttff_ms` counts from Unity's start (`Time.realtimeSinceStartup` at the end of the first frame); `first_launch` from `persistentDataPath/glitchless/launched` (PlayerPrefs `glitchless.launched` in WebGL) |
| `error` | `kind`: `exception` (uncaught; unhandled, like `js`), `log_error`, `assert`, `manual`, `warning`; adds `recent` (last 6 game events). Not sent: the SDK's own warnings (they start with `[glitchless]`) |
| `death` | `x`, `y`, `z` only when positions are on |
| `map` | `Glitchless.CaptureMap(level, Rect area, MapOptions?)` (a side view, `xy`) or `CaptureMap(level, Bounds area, …)` (from above, `xz`; `MapOptions.Axis` turns either). An orthographic camera of its own (`Runtime/MapCapture.cs`) renders exactly the area into a render texture, with the main camera's background, layers and sorting: a render request (`RenderPipeline.StandardRequest`) in a scriptable pipeline (URP, HDRP), `Camera.Render()` in the built-in one. One step a frame, each frame left out of the frame stats: the render; the read-back the next frame (drawn by then, so it doesn't wait on the GPU, in WebGL too); each JPEG quality (75, 60, 45, 30, then two thirds the size) until the data URL is at most 60,000 characters. Bounds with a height has the camera look down from its top (a roof above is left out) or along z from its front. `size` is the browser SDK's (640 wide, 1024 when over 4 times wider than tall, the height following, at least 48), except that a level taller than wide gets that height with its width following, and the longer side is at most 1024. `Exclude` hides those renderers (`forceRenderingOff`) and world-space canvases for the one render. A level's map is taken once a launch and sent once per level and version from a device (`persistentDataPath/glitchless/maps`, WebGL PlayerPrefs `glitchless.maps`: the version, then a level a line; not kept in the Editor, where each Play takes it again). None without positions on, from a server, while off, from an unsampled session, or with no graphics device (`-nographics`). Before `Init` it waits with the other events, and the first flush drops it if it isn't wanted |
| `session_end` | `reason`: `background` (phones), `pagehide` (WebGL: the page went away), `quit`, `measure`; a server's `max_duration` and `match_end` (below). A WebGL build can't wait for a send (one thread): when its page is hidden (`visibilitychange`) it sends what is waiting with `navigator.sendBeacon` and the session goes on, as the browser SDK does; on `pagehide` the session ends and the last batch goes by beacon too, and a page back from the back-forward cache (`pageshow`) goes on as a phone back from the background. A batch on its way goes again by beacon under its `batch_id`; one the browser turns down (about 64 KB at a time) waits for the next send |
| `custom` | also `screen_change`, `app_resume`. `Track()` adds `sandbox: true` to a purchase in a TestFlight or development install (§3b) |
| `bug_report` | `BugReports` in the options adds the F8 form: IMGUI (no EventSystem), with `Time.timeScale` 0 and the Input System's actions off while open, and `OnOpen`/`OnClose`. `Glitchless.ReportBug(note)` sends one from the game's own UI. `screenshot` is `ScreenCapture` at the end of the frame with its longer side at most 960 px, none with `-nographics`, nor in the Editor when the end of the frame doesn't come within 5 frames (batch mode with a graphics device: the report goes without it) |
| `counts` | `Glitchless.Count(name, what, n)` counts a stream on the device: one `{name, attrs, n, sums?, first_ts}` entry per name and group in each frame window (a level start, `SetZone` and `SetGroup` close it), sent as one `counts` event with the window's `ts`, `level` and `duration_s`. The group is the call's string and boolean attributes, the first 4 by key; the first 4 numbers are added up as given; `n` (up to 1,000,000 a call) is how many events the call stands for. Past 64 entries a new group of a name already counted goes under it with every attribute `(other)`, and a new name's events are added to `dropped`. Counters wait for `GET /v1/health` to list `counts` (below): a server that doesn't gets none, and a debug build says so once. A debug build also says once when one name is sent with `Track` more than 20 times a second |
| `props` | `Glitchless.SetProperty(key, value)`, `SetProperties(dict)` and `GlitchlessOptions.Properties`, in every mode: `session_start.props` holds those set before the session's first batch, and later changes go out as one `props` event a window, `{props}` with only the keys that changed and `null` for a key removed (set and changed back within a window sends nothing). Values are a string (trimmed, cut to 64), a boolean or a whole number from -1,000,000 to 1,000,000; an enum goes as its name. Dropped, with one debug-build warning each: keys that don't match `^[a-z][a-z0-9_]{0,31}$`; the built-in splits (`version`, `level`, `zone`, `env`, `platform`, `browser`, `device_tier`, `session_type`, `privacy`, `role`, `link`, `type`, `players`, `sessions`, `hours`, `match`, `party`, `run`) and the Steam facts; keys that name a person (`name`, `email`, `user_id`, `steam_id`, `ip`, `location`, `age` and the rest of the design's list); values shaped like an email address, a link, a phone number or any run of 7 digits (a band such as `3000-3499` is kept), a UUID, 16+ characters of hex, or 16+ characters of base64 that change between upper case, lower case and digits as often as random text; fractions; a 13th key in a session. A new session (back after 5 minutes away, or a server's cut) starts with the same properties |
| groups | `Glitchless.SetGroup("match" \| "party", id, attrs?)`, `SetGroup("run")` (the SDK makes `r_` and 12 characters, and returns it), `SetGroup("run", savedId)`, and `SetGroup(kind, null)` to end one. Each sends `group` `{kind, id, attrs?, resumed?}` (`id` null at the end) and stamps `match`, `party` or `run` on every event and window but `session_start`, as `level` is; setting or ending one closes the frame window. IDs are 8 to 64 of `[A-Za-z0-9_.:-]`. Match and party IDs go as `h_` and the first 24 hex characters of SHA-1 over the UTF-8 of `service + ":" + id`, the same in every SDK so a match keeps one ID across engines (`zoomies`, `m_8f2c91d04ab7` → `h_d8a6ac978165726ac21a722b`); `HashGroupIds = false` sends them as they are. A saved run ID resumes as it is in install and full mode; in anonymous mode it maps to a new run ID for this launch, with `resumed: true`. One set before `Init` is hashed once the service is known. A new session says its groups again |
| `zone` | `Glitchless.SetZone(name)` (null clears): a `zone` field, up to 64 characters, on every event and window, as `level`; a change closes the frame window. A zone is not a level: it has no start, end or outcome |
| `frame_window.net` | while connected, once a second, from the game's netcode found by reflection (no dependency): Netcode for GameObjects 2.x (`NetworkManager.Singleton`, `UnityTransport.GetCurrentRtt(ServerClientId)`, `relay` from `UnityTransport.Protocol`, so a Relay connection says so; Lobby and Multiplayer Services sessions run under it) or Mirror (`NetworkClient.isConnected`, `NetworkTime.rtt`, `jitter_ms` from `NetworkTime.rttVariance`); or `Glitchless.NetSample(rttMs, lossPct, jitterMs)` from any other library, at most one a second. `rtt` is a sketch at 5% (`a: 0.05`); `jitter_ms` is the library's, else the mean change from one second's round trip to the next; `loss_pct` only from `NetSample`; `in_kbps` and `out_kbps` are null. `transport` is `ngo`, `mirror` or `manual`; `link` is `wifi` or `cellular` on a phone and `cellular` elsewhere from `Application.internetReachability`, else null; `host: true` on a listen server's host, with no round trip. A window the game was connected through without a sample (a level start closed it within the second) has `net` with `samples: 0` and no numbers, so the time connected adds up. `GlitchlessOptions.Netcode = false` reads none |
| `disconnect`, `reconnect` | `disconnect {reason, connected_s, rtt_p95, loss_pct, transport}`, with the window's numbers (the last one's when it has none): NGO's `OnClientDisconnectCallback` and `OnTransportFailure`, reasons from `NetworkManager.DisconnectEvent` and the server's `DisconnectReason` (its "shutting down" → `server_closed`, other words or a close without them → `kicked`, `ProtocolTimeout` → `timeout`, never connected or `MaxConnectionAttempts` → `failed_to_connect`, a transport failure or `ProtocolError` → `connection_lost`); Mirror's `NetworkClient.OnDisconnectedEvent` by `NetworkClient.connectState` (connected → `connection_lost`, connecting → `failed_to_connect`); or `Glitchless.Disconnect(reason)`. The game leaving on purpose (`NetworkManager.Shutdown`, Mirror's `StopClient`) sends none. A level going ends with `level_abandon` reason `disconnect`. `reconnect {after_s, transport}` comes at the first sample connected again (or `Glitchless.Reconnect()`), and a level the disconnect ended goes on. At most 20 `disconnect` events a session; a server sends none |
| server mode | a Dedicated Server build (`UNITY_SERVER`), `--glitchless-server`, or `GlitchlessOptions.Role = GlitchlessRole.Server` (`Role.Player` keeps a server build a player). The envelope says `role: "server"` and keeps the game's own `service`: intake files it under `<service>.server`. It sends nothing until `GET /v1/health` lists `server_mode`, and nothing at all to a server that doesn't (its batches wait in the outbox meanwhile). `session_start` has `session_type` `user` (batch mode doesn't make a bot; `--glitchless-synthetic` does), coarse `device`, and `server {tick_hz, tick_source, max_players, build: "dedicated" \| "headless", region, host: {os, cores, memory_gb}}` (`max_players` from `MaxPlayers` or Mirror's `maxConnections`, `region` from `ServerRegion`). No `frame_window`, `hitch`, `load` or `pos`: `server_window` every window instead, `{duration_s, ticks, tick_hz, tick {sketch}, tick_p50, tick_p95, tick_max, late, budget_ms, tick_source, players, players_max, net_objects, in_kbps, out_kbps, cpu_pct, mem_mb, rtt_p95, ctx}`. Ticks are NGO's `NetworkTickSystem.Tick` (`tick_source` `ngo`, target `NetworkConfig.TickRate`), Mirror's frames (`mirror`, `NetworkServer.tickRate`), or FixedUpdate's steps (`fixed_update`, 1 / `Time.fixedDeltaTime`). A tick's time is the work of the frame it ran in, from its first player loop phase to the end of PostLateUpdate (not the wait for the next frame); `late` counts ticks over `budget_ms` (1000 / the target rate); `tick_hz` is the rate reached. `players` from NGO's `ConnectedClientsIds`, Mirror's `NetworkServer.connections`, or `Glitchless.SetPlayers(n)`, which wins; `net_objects` from NGO's spawned objects or Mirror's `NetworkServer.spawned`; `rtt_p95` from each player's round trip as the server sees it; `cpu_pct` the process's CPU time over the window's, as a percentage of one core (as `top` shows it: over 100 with other threads busy); `mem_mb` the system memory counter. A session is cut every 6 hours (`session_end` reason `max_duration`), or at each new match with `SessionPerMatch` (reason `match_end`) |
| `GET /v1/health` | read once at `Init` (and at each flush until it answers): its `features`, an array of strings (an object of booleans is read too), says whether counters and server mode may be sent. An answer without `features` is an older server |

## 5c. Unreal SDK

`unreal/Plugins/Glitchless` (Unreal Engine 5.8 and 5.9, its web target included; 5.7 is guarded but not built) sends the same envelope with `"sdk": "glitchless-unreal/0.5.9"` and the same event types. See its [README](../unreal/Plugins/Glitchless/README.md) and [PRIVACY.md](../unreal/Plugins/Glitchless/PRIVACY.md). Positions are in metres with y up (x = X/100, y = Z/100, z = Y/100). Differences:

| | |
| --- | --- |
| envelope | `player_id` is null in anonymous mode (the default); install and full mode send a stored random `p_…` ID. `batch_id` (§2) on every batch, a bug report's and a crash's too, kept through retries and saved with the batch in every mode |
| off switch | `FGlitchless::SetEnabled(bool)`, `FGlitchless::IsEnabled()`, Blueprint **Set Enabled** and **Is Enabled**, and `FGlitchlessOptions::bOptIn` with the project setting **Opt In** (§4d). The choice is saved in `Saved/Glitchless/enabled` (a dedicated server's in `Saved/Glitchless/Server/enabled`) and read before the plugin starts from Project Settings; it covers a listen server's own session. `bEnabled` in the settings and `Enabled` in the options still turn a build off whatever the player chose |
| `session_start` | `privacy` (`anonymous`, `install`, `full`). `device`: `browser: "Unreal"`, `browser_version` (`5.8.4`), `os` (`Windows`, `macOS`, `Linux`, `SteamOS`, `iOS`, `Android`), `mobile`, `device_tier`, `gpu_tier` (`low` on a Steam Deck), `renderer` (`deferred`, `forward`, `mobile`), `driver` (`D3D12`, `Metal`, `Vulkan`), `screen`, `dpr` (null), `refresh_hz` (phones only: the panel's highest rate as the OS reports it; each `frame_window`'s `hz` is the measured rate), `steam_deck`, `distribution` (iOS, §4b: the files are looked for from `FPlatformProcess::UserHomeDir()` and the main bundle); full mode adds `model`, `os_version`, `gpu`, `gpu_vendor`, `cores`, `memory_gb`. With the SteamShared or OnlineSubsystemSteam module loaded, the Steam facts (§4c). `page` and `nav_ms` are null, except a web build's `page` (below). `session_type` is `tester` on a TestFlight or development install on iOS unless the game sets one or a bot flag makes it `synthetic`. `continued: true` on the one sent again before an earlier session's saved batches in anonymous mode, a crash's included (§2) |
| `frame_window` | frame times from a clock at the start of each frame. Adds `game_ms` (game thread, GGameThreadTime), `process_ms` (the same, under the name the playtest gate reads), `render_ms` (render thread), `rhi_ms` (null without an RHI thread), `gpu_ms`, `gc_collections`, `gc_ms`, `pso_compiles` (pipeline states created at draw time that took over 20 ms, UE 5.8), `shader_compiles` (the editor only), `packages_loaded`, `objects` (UObjects), `actors`, `heap_mb` (the process), `texture_mb`, `screen`, `window`. `draw_calls` and `triangles` only while the RHI counts them (usually null in a packaged build); `geometries`, `textures`, `programs` are null. `ctx` also holds `objects` and `actors`. Thread and GPU times are averages over the window's frames; `gc_*`, `pso_compiles`, `shader_compiles` and `packages_loaded` totals; each `ctx` gauge its highest value in the window; `objects`, `actors`, `heap_mb` and `texture_mb` the last sample. `hz` and `budget_ms` are measured from the frames: the fastest fifth of the first 30 under 100 ms, then the median of the first 120 (60 before that). A window never spans two levels |
| `hitch` | `duration_ms` is the frame's time on the clock (Unreal leaves waits out of its thread times, so a frame stalled on a pipeline state, the GPU or the disk would look short by them). `causes` from `pso_compile`, `shader_compile`, `gc`, `map_load`, `level_stream`, `asset_load`, `script` (game thread at 40% of the frame), `render` (render, RHI or GPU at 40%), `gpu_or_os` (none of the others, and game, render, RHI and GPU time add up to under max(16 ms, 40% of the frame): waiting to present, GPU work Unreal didn't time, or the OS), `frozen` (over 700 ms). Adds `bound` (the slowest of `game`, `render`, `rhi`, `gpu`), `game_ms`, `process_ms`, `render_ms`, `rhi_ms`, `gpu_ms`, `gc_collections`, `gc_ms`, `pso_compiles`, `shader_compiles`, `packages_loaded`; `loaf` is empty |
| `level_start` | also sent when a map that reads as a level loads (not `Entry`, `MainMenu`, `Lobby`, `Loading`…); the game's first `LevelStart` turns that off |
| `level_abandon` | `LevelAbandon(Level)` (C++ and Blueprint). Sent by itself, with `reason` `background`, `quit` or `measure`, before `session_end`, for a level (a map level too) started and not ended; a map level that unloads closes without one, and a crash sends none |
| `load` | `ts` is the first frame's wall-clock time; `ttff_ms` runs from the engine's start (`GStartTime`) to the end of the first frame the plugin times |
| `error` | `kind`: `crash` (fatal; written to the outbox as the game dies and sent on the next launch, with `session_end` reason `crash`; in anonymous mode under a fresh session ID, after the session's `session_start` again, `continued`, when its first batch had gone, §2), `ensure` (an error, not fatal: the game carries on, and each ensure reports once a run), `script` (a Blueprint runtime error such as Accessed None; Unreal stops that Blueprint function, so it is unhandled, like `js`), `log_error` (`UE_LOG` Error; `fn` is the log category), `warning`, `manual`; adds `recent` (last 6 game events) and, for `script`, `attrs.blueprint`. Not sent: lines that name the Glitchless server, which are the HTTP module's word on the plugin's own requests (a send or the health check that failed while offline) |
| `death`, `pos` | positions only when they are on (full mode, or Positions) |
| `session_end` | `reason`: `quit`, `background` (phones), `pagehide` (a web build's page went), `measure`, `crash` |
| `custom` | also `screen_change`, `app_resume`, `rage_input`. `Track` adds `sandbox: true` to a purchase in a TestFlight or development install (§3b) |
| `bug_report` | a **Bug Report Key** (F8) in the plugin's settings, or `ShowBugReportDialog()`, opens a Slate box that takes the game's input and pauses it (Pause For Bug Report); `ReportBug(note)` sends one from the game's own UI. `screenshot` is the viewport read back, its longer side at most 960 px. A report is its own one-event batch in the outbox, sent after the session's events; neither the read-back frame nor the box's first draw is timed |
| attributes | `Track(Name, FGlitchlessAttributes)` (Blueprint: Track Event (Attributes), with the Glitchless Attributes struct or Add Word, Add Number, Add Flag and Add List) sends words, numbers, booleans and lists of strings; the `TMap` overloads stay. `LevelStart(Level, Attributes)` (Level Start's Attributes pin) sends them as `level_start.attrs` |
| `counts` | `Count(Name, Attributes, N)` (Count Event): one entry per name and group (the first 4 strings and booleans) in the 5 s frame window, its first 4 numbers summed as each call gives them, `N` (up to 1,000,000) added to `n`; at most 64 entries a window, then a known name's new group goes under `(other)` values and a new name adds its `n` to `dropped`. Sent as one `counts` event when the window closes (`ts` the window's start, `duration_s`, `level`, `dropped`, `counts: [{name, attrs, n, sums?, first_ts}]`), held until `GET /v1/health` answers and sent only when its `features` list `counts`, else dropped with one log line. A development build logs once when a name is tracked more than 20 times a second |
| `props` | `SetProperty(Key, string / int / int64 / double / bool)`, `ClearProperty`, `FGlitchlessOptions::Properties` (Set Glitchless Property, and its Number and Flag forms). Keys match `^[a-z][a-z0-9_]{0,31}$`, 12 a session, not a built-in split (`version`, `level`, `env`, `platform`, `browser`, `device_tier`, `session_type`, `privacy`, `role`, `link`, `type`, `players`, `sessions`, `hours`, `zone`, `match`, `party`, `run`, the Steam facts) nor a name that identifies (`email`, `user_id`, `steam_id`…); values a string (trimmed, 64 characters), a boolean or a whole number in ±1,000,000, and no email address, link, phone number, run of 7+ digits, UUID, 16+ hex digits or 16+ characters of base64 mixing cases and digits. Those set before the session's first batch go in `session_start.props`; later changes as at most one `props` event a window, with null for a key removed. A new session in the same launch starts with them |
| groups and zones | `SetGroup(EGlitchlessGroup::Match / Party / Run, Id, Attributes)`, `ClearGroup` (Set Group, Clear Group) send a `group` event (`kind`, `id`, `attrs`, `resumed`; `id: null` ends it) and put `match`, `party` or `run` on every event while set. Match and party IDs (8 to 64 of `[A-Za-z0-9_.:-]`, else dropped) go as `h_` and the first 24 hex digits of SHA-1 of `<lowercase service>:<id>`, the same in every SDK, unless Hash Group Ids is off. A run's ID is `r_` and 12 characters; one passed back resumes the run in install and full mode and becomes a new ID in anonymous mode, `resumed: true` either way. `SetZone(Name)` puts `zone` on every event while set. Each is left out when not set, and a change of zone or group closes the frame window. A listen server's own session takes the host's match and party |
| `frame_window.net` | read once a second from Unreal's replication on a client: the server connection's `AvgLag` (the player state's ping when it has none), the worse of `GetInLossPercentage` and `GetOutLossPercentage`, `GetAverageJitterInMS`, `InBytesPerSecond` and `OutBytesPerSecond`; the link from `FPlatformMisc::GetNetworkConnectionType` (`wifi`, `cellular`, `wired`, else null). Fields as the browser's (`rtt` a sketch at a = 0.05, `transport: "unreal"`); a listen server's host sends `host: true` with a round trip of 0. `NetSample(RttMs, LossPct, JitterMs)` for another library sends `transport: "custom"` |
| `disconnect`, `reconnect` | from `GEngine->OnNetworkFailure()`: `ConnectionTimeout` is `timeout`, `ConnectionLost` `connection_lost`, `FailureReceived` `kicked`, either with "Host closed the connection." `server_closed` (what a server that shuts down sends), and a failure before the first connection (`PendingConnectionFailure`, an outdated client or server, a checksum mismatch, or `OnTravelFailure`'s pending net game) `failed_to_connect`. The same failure said twice within 5 s counts once; 20 a session. With a level open, `level_abandon` with `reason: "disconnect"` follows; a sample on the same level afterwards sends `reconnect {after_s}` and opens the level again. `Disconnect(Reason)` and `Reconnect()` for another library |
| server role | a dedicated server (`IsRunningDedicatedServer()`) starts the plugin in the server role, and a listen server (`NM_ListenServer`) runs a second core in it while it hosts. Envelope `role: "server"`, `player_id: null`, `service` the game's own (intake files it under `<service>.server`); the outbox is `Saved/Glitchless/Server/outbox.json`. Nothing is sent until `GET /v1/health` lists `server_mode`; a server that doesn't drops everything and sends nothing. `session_start.session_type` is `user` (`synthetic` with `-autoplay` or `-glitchless-synthetic`), `device` only `browser`, `browser_version` and `os`, and `server: {tick_hz, max_players (the game session's MaxPlayers), build: "dedicated" or "listen", region (Server Region or -glitchless-region=), host: {os, cores, memory_gb}}`. `server_window` every 5 s in place of `frame_window` (no `hitch`, `load`, `pos` or `bug_report`): `ticks`, `tick_hz` (reached), `tick` (a sketch at a = 0.02 of each tick's work: the time between frames less `FApp::GetIdleTime()` on a dedicated server, the game thread's time on a listen server, or its frame less that wait when nothing renders), `tick_p50`, `tick_p95`, `tick_max`, `late` (ticks over 1000 / the engine's cap: `NetServerMaxTickRate`, or `t.MaxFPS` when set), `players` (client connections, plus the host's local players), `players_max`, `net_objects` (the network object list's active objects; null with Iris), `in_kbps`, `out_kbps` (summed over its connections), `cpu_pct` (of one core), `mem_mb`, `rtt_p95` (the connections' `AvgLag`), `ctx`. A session lasts the process, cut every 6 hours (`session_end.reason: "max_duration"`), or one match with Server Session Per Match (`match_end`); a listen server that stops hosting ends its with `closed`. A server's map is never abandoned. Errors, crashes, custom events and counts go as from a player's session |
| web build | UE 5.9's Wasm target (`Wasm` in the module's `PlatformAllowList`; the 5.8 Fab zip leaves it out), checked in Chromium on WebGPU with a 5.9 source build's web package of the test game (`unreal/test/web-game.mjs`) and without the engine (`unreal/test/web.mjs`: the page layer and the core's rules, built with em++ as UE builds a Wasm game). Unreal's HTTP was off on the web in the 5.9 MegaJam Preview (`bUseNullHttp`; the full release has it back), so batches go by the page's `fetch` on the browser's main thread (the game thread is a pthread Worker that never returns to its event loop), as `text/plain` with no CORS preflight and, up to 60,000 bytes, with `keepalive`; the game thread waits for answers through wasm memory. `session_start.device` is the browser, read as `device.js` reads it, as a Unity WebGL build and a Godot web export send it (`browser`, `browser_version` major, `os`, `mobile`, `dpr`, `screen`, `steam_deck`, `gpu_tier` from a WebGL context of the page's own, `device_tier` from `hardwareConcurrency` and `deviceMemory`; full mode adds `gpu`, `gpu_vendor`, `cores`, `memory_gb`), with Unreal's `renderer` and `driver`; session_start adds `engine: {name: "unreal", version, renderer: "webgpu"}` and `page: {url, referrer}` as the browser SDK sends it (`location.origin` and `pathname`, never the query string, and the origin of `document.referrer` or null; `Page::Address`), so a game played in itch.io's frame counts there in `$site` (§3b). Hidden (`visibilitychange`, or hidden from the start in a background tab), what waits goes now and the session goes on. The page always holds the session's end (`session_end` and `level_abandon`, reason `pagehide`, under a `batch_id` of its own), handed over again every 5 s and on every change and taken back by a quit, and its own `pagehide` handler beacons it: a page that is going (a tab closed while it shows is hidden and gone at once) stops its Workers before the game thread can answer. Back from the back-forward cache, the session goes on as a phone's does. Frames are only those the page showed: a tick while the page is hidden, or under 3.5 ms (the engine loops on before the page's first frame), is no frame, though the timers still run (`FCore::Idle`), so `frame_window.hz` is the screen's. The page's address stands in for the command line as in a Godot web export (only its origin and path are sent, as `page`): on the developer's machine (`file:`, `localhost`, `*.localhost`, `*.local`, loopback and private addresses) a Development build follows the debug rule, anywhere else it sends; `?glitchless`, `?glitchless-debug` and `?glitchless-synthetic` are flags there, and no other. **What the page keeps** (0.5.6): Unreal doesn't always keep a web build's `Saved` folder past the page (5.9: the browser's own files, OPFS, on a desktop browser; memory on an iPhone or iPad and with `?saved=memory`; and Epic's UE-412003 for the preview, saves and settings lost on reload in a C++ game built with the launcher's engine), so the install ID and the player's choice (§4b, §4d) are also kept in the page's `localStorage`, as `glitchless:<SaveDir>/player_id` and `glitchless:<SaveDir>/enabled` (`SaveDir` is the game's `Saved/Glitchless` as the engine names it, so games that share an origin, as on itch.io, each have their own), with the files' contents. The page's copy is read first, on the browser's main thread as the page's facts are (only it has `localStorage`); a file with no copy there is copied over, and every write and delete goes to both, so anonymous mode keeps no ID there either. While the page keeps `off`, the page itself sends nothing (no batch, no `GET /v1/health`, no parting batch), whatever the game thread has read by then. The outbox stays a file. Nothing on the wire changes: a reload is a new session under the same `player_id`. Checked by reloading the core on a real page with `Saved` in memory (`unreal/test/web.mjs`) and a 5.9 web build with `?saved=memory` and without (`unreal/test/web-game.mjs`) |

`-glitchless-measure=S` (with `-glitchless-warmup`, `-glitchless-out`) prints `{"glitchless_measure": {…}}` as Unity and Godot do, plus `session_id`; `-autoplay` and `-glitchless-synthetic` mark the session synthetic; `-glitchless-region=NAME` names a server's region. `unreal/test/mp.mjs` checks the multiplayer side with the editor binary (`-server` for the dedicated server): a dedicated server and a client, a listen server and a client, and a server crash. The optional GlitchlessToolset plugin gives Unreal MCP (UE 5.8 and 5.9, Experimental) `Status` and `Measure` tools for Play In Editor, as the toolset `GlitchlessToolset.GlitchlessToolset`, which registers itself with the Toolset Registry as its module starts (0.5.4 and earlier didn't, so Unreal MCP never listed them); `unreal/test/toolset.mjs` checks that Unreal MCP lists and describes it and that `Status` answers. A hand-written `Intake=` in `DefaultGame.ini` needs its URL in quotes: Unreal's ini reads an unquoted `//` as a comment, so the setting loads as `https:` and the plugin logs a warning.

On the server, findings for an `unreal` game name Unreal's fixes (PSO precaching and bundled caches, GC pooling and clustering, streaming budgets, Insights and `stat` commands, scalability groups). `crash` is a fatal kind that halts its session, so the session counts as crashed (§4), like `game_loop_stopped`.

## 5d. GameMaker SDK

`gamemaker/` (GameMaker 2024.2 and later, built for LTS 2026) is GML: the `Glitchless` script's `glitchless_*` functions, internal `__glitchless_*` scripts and two persistent objects that `glitchless_init` creates. It sends the same envelope with `"sdk": "glitchless-gamemaker/0.4.4"` and the same event types, gzipped (a gzip wrapper around `buffer_compress`'s zlib stream; plain JSON in a web build). See its [README](../gamemaker/README.md) and [PRIVACY.md](../gamemaker/PRIVACY.md). Positions are room coordinates. Differences:

| | |
| --- | --- |
| envelope | `player_id` is null in anonymous mode (the default); install and full mode send a stored random `p_…` ID. `batch_id` (§2) on every batch, a bug report's and a crash's too, kept through retries and saved with the batch in every mode; its hash takes in the session ID, as GameMaker has no random source of its own that leaves the game's `random()` alone |
| off switch | `glitchless_set_enabled(on)`, `glitchless_is_enabled()` and the `opt_in` option (§4d). The choice is saved in `glitchless/enabled` in the save area and read by `glitchless_init` before anything else. The `enabled` option (off when run from the IDE unless `-glitchless`) still turns a build off whatever the player chose |
| every event | `level`, and while the game sets them `zone` (`glitchless_set_zone`) and `match`, `party`, `run` (`glitchless_set_group`). Groups and zones are left out while unset; zone names are cut to 64 characters. A group change closes the frame window, as a level start does, so a window (and its counters and network samples) never spans two matches; a zone change does once the window has run a second, so a player stepping back and forth over a zone's edge doesn't fill the queue (a shorter window takes the new zone) |
| `session_start` | `props`: the properties set before the session's first batch (`properties` in the options, `glitchless_set_properties`), left out when there are none. `privacy` (`anonymous`, `install`, `full`). `device`: `browser: "GameMaker"`, `browser_version` (the runtime, `2026.0.0.23`), `os`, `mobile`, `device_tier` (`unknown`: GameMaker can't read cores or memory), `gpu_tier` (from the GPU's name in `os_get_info`; `low` on a Steam Deck), `renderer` (`vm` or `yyc`), `driver`, `screen`, `dpr` (null), `refresh_hz`, `steam_deck` (as Unreal decides it: `SteamDeck=1`, a Valve board, or SteamOS, with `os` `SteamOS`); full mode adds `os_version`, `gpu`, `gpu_vendor`, and `model` on a Steam Deck (`cores`, `memory_gb` are null). `page` and `nav_ms` are null. `continued: true` on the one sent again before an earlier session's saved batches in anonymous mode, a crash's included (§2) |
| `frame_window` | frame times from `delta_time`; `hz` and `budget_ms` from the game speed. Adds `process_ms` (the Step events: the frame's start to the first Pre-Draw), `render_ms` (the draw events: the first Pre-Draw to the last Draw GUI End), `gc_collections`, `gc_ms` (`gc_get_stats`), `texture_loads` (texture groups loaded or fetched), `heap_mb` (`debug_event("DumpMemory")`), `instances`, `surfaces`, `ds_lists`, `ds_maps`, `buffers` (`debug_event("ResourceCounts")`), `screen`, `window`. `draw_calls`, `triangles`, `gpu_ms`, `physics_ms`, `geometries`, `textures`, `programs` are null. `ctx` also holds `instances` and the resource counts. A window never spans two levels. While the game sends network samples (`glitchless_net_sample(rtt_ms, [loss_pct], [jitter_ms])`, from its own ping over `network_*`; samples under 500 ms apart are ignored), `net`: `rtt` (a 5% sketch), `rtt_p50`, `rtt_p95`, `rtt_max`, `jitter_ms` (the game's, else the mean change between consecutive round trips), `loss_pct` (the game's, else null), `samples`, `transport` (`gamemaker`, or the `net_transport` option); `in_kbps`, `out_kbps` and `link` are null and `host` false (only clients sample). No `net` before the first sample or after a disconnect |
| `hitch` | `causes` from `texture_upload` (a texture page fetched on first draw), `scene_change` (a room change: the level's load), `gc` (a collection over a quarter of the frame), `object_spawn` (50+ instances added), `script` (Step events at 40% of the frame), `render` (draw events at 40%), `gpu_or_os` (none of the others, and Step and draw time with any collection add up to under max(16 ms, 40% of the frame)), `frozen`. Adds `process_ms`, `render_ms`, `gc_ms`, `gc_collected`, `instances_added`, `texture_loads`; `loaf` is empty |
| `level_start` | also sent when a room that reads as a level starts (not `rm_main_menu`, `rm_title`, `rm_boot`, `rm_loading`…, the words Unity and Unreal use); the game's first `glitchless_level_start` turns that off. A menu room leaves the level. `attrs` from `glitchless_level_start(level, attrs)`, a struct sent as the game passes it (room levels have none) |
| `level_abandon` | `glitchless_level_abandon()`; sent by itself, with `reason` `quit` or `measure`, before `session_end` when a level is open (§2), and with `reason` `disconnect` after a `disconnect` while one is; a room level that ends with its room (back in a menu) closes without one, and a crash sends none |
| `load` | `ts` is the first frame; `ttff_ms` counts from the game's start; `first_launch` from `glitchless/launched` in the save area (the version that last ran) |
| `error` | `kind`: `crash` (an unhandled exception, through `exception_unhandled_handler`: GameMaker stops the game, so the crash and `session_end` reason `crash` are written to the outbox and sent on the next launch; in anonymous mode under a fresh session ID, after the session's `session_start` again, `continued`, when its first batch had gone, §2) and `manual` (`glitchless_error`, a message or a caught exception). `fn` is `obj_player.Step_0` for an object's event and the function's name for a script function; `stack` keeps GameMaker's frame names. Adds `recent` (last 6 game events) |
| `death`, `pos` | positions only when they are on (full mode, or `positions: true`) |
| `session_end` | `reason`: `quit` (`glitchless_quit`, or Game End: then it is sent on the next launch), `measure`, `crash` |
| `custom` | also `screen_change`, `app_resume`, `rage_input`. In a build run from the IDE or with `-glitchless-debug`, a name tracked more than 20 times a second gets one warning naming `glitchless_count` |
| `counts` | `glitchless_count(name, [what], [n])`: one entry per name and group in the frame window (the 5 s flush interval, closed early by a level start, zone or group change), sent as `{type: "counts", ts, level, duration_s, dropped, counts: [{name, attrs, n, sums?, first_ts}]}` when the window counted anything. `what` is a word (`attrs.what`), a number or a struct. The group is its first 4 strings and booleans by key (strings cut to 64 characters); its first 4 numbers by key are added up as given into `sums`; `n` (default 1, at most 1,000,000) adds to the count. 64 entries a window; past that a new group of a counted name goes into one entry per name whose group values are `(other)`, and a new name adds its `n` to `dropped`. At launch the SDK asks `GET /v1/health` once; an answer that parses without `counts` in `features` (an array of names, or an object of booleans) turns counters off with one debug message and drops `counts` events still queued. No answer leaves them on |
| `props` | `glitchless_set_properties(struct)`: at most one a window, with the keys changed since `session_start.props` or the last `props` (null for a key removed with `undefined`), at the time of the last change. The SDK applies the property rules before sending (keys `^[a-z][a-z0-9_]{0,31}$`, at most 12 a session, removing one doesn't free its place; the reserved keys, `zone`, `match`, `party` and `run` among them, and the identifying keys dropped by name; values a trimmed string up to 64 characters, a boolean or a whole number within ±1,000,000; strings shaped like an email address, a link, a phone number written in three or more runs of digits or after `+` or `(`, 7 digits in a row, a UUID, 16 hex digits in a row, or 16 base64 characters in a row with a letter and a digit, dropped), with one debug message per key. Properties and groups live in memory only: a new session in the same launch starts with the properties still set in its `session_start` and sends a `group` event again for each group still set |
| `group` | `glitchless_set_group(kind, [id], [attrs])`: `{type: "group", kind, id, attrs?, resumed?}`, `id: null` when the group ends (`id` passed as `undefined`). Kinds `match`, `party`, `run`. IDs are 8 to 64 of `[A-Za-z0-9_.:-]`, else the call is dropped. Match and party IDs go as `h_` + the first 24 hex digits of SHA-1(lowercased service + `:` + id) unless `hash_group_ids: false`, as in every SDK (service `zoomies` and ID `m_8f2c91d04ab7` give `h_d8a6ac978165726ac21a722b`). `glitchless_set_group("run")` makes `r_` + 12 characters and returns it; a passed run ID resumes in install and full mode, and is swapped for a new one in anonymous mode; both send `resumed: true`. Setting the same ID again with no attributes sends nothing |
| `disconnect`, `reconnect` | `glitchless_disconnect([reason])`: `{reason, connected_s, rtt_p95, loss_pct}`, the numbers of the window in progress, else the last window with `net`; `connected_s` from the first sample after the last (re)connect, 0 if there was none. Reasons outside `timeout`, `connection_lost`, `kicked`, `server_closed`, `failed_to_connect` and `other` become `other`; at most 20 a session. `glitchless_reconnect()` after a disconnect: `{after_s}` |
| `bug_report` | `bug_reports` in the options adds the F8 form, drawn in Draw GUI End, which deactivates the game's instances while open (`pause: false` and `on_open`/`on_close` for a game's own pause); `glitchless_report_bug(note)` sends one from the game's own UI. `screenshot` is a **PNG** data URL (GameMaker writes no JPEG) of the application surface, its longer side at most 960 px |

`-glitchless-measure=S` (with `-glitchless-warmup`, `-glitchless-out`) prints `{"glitchless_measure": {…}}` as the other SDKs do, plus `session_id` and `gc_ms`, and writes it to `glitchless/measure.json` in the save area; `-autoplay` and `-glitchless-synthetic` mark the session synthetic. Igor's `Run` starts the game with macOS's `open`, which passes no command line or environment on, so the SDK also reads its flags from the `GLITCHLESS_ARGS` environment variable and, in a build run from the IDE or Igor, from `glitchless/args.txt` in the save area (the runner's, `com.yoyogames.macyoyorunner`).

On the server, findings for a `gamemaker` game name GameMaker's fixes (texture groups and prefetching, light room Create events, GC pacing, instance pooling and particle systems, surface reuse, freeing DS structures). `crash` is a fatal kind that halts its session, as for Unreal.

## 5e. Roblox SDK

`roblox/` (Luau; a ModuleScript `Glitchless` for ReplicatedStorage, by Rojo, by Wally (`glitchless-gg/glitchless`, then `ReplicatedStorage.Packages.Glitchless`), by the Studio installer below in a place that lives only in Studio, or the `.rbxm` model on its GitHub release) sends the same envelope with `"sdk": "glitchless-roblox/0.4.1"` and the same event types. See its [README](../roblox/README.md) and [PRIVACY.md](../roblox/PRIVACY.md). Positions are studs, y up. Only server scripts can make HTTP requests on Roblox, so the server does all the sending: it keeps a session for each player in the experience (PlayerAdded to PlayerRemoving) and one of its own, fed by the game's calls from server scripts (the player first: `Glitchless.track(player, name, attrs)`; the server's own under `Glitchless.server`) and by what each player's client measured and sent it over the module's RemoteEvent (`GlitchlessRemote`). `init` on the server puts the shipped `GlitchlessClient` LocalScript in StarterPlayerScripts, so clients need no code. Differences:

| | |
| --- | --- |
| envelope | `player_id` is never sent: the Roblox SDK has only anonymous mode (§4b), since a stored player ID would have to be kept against the Roblox account. `session_id` is `s_` and 24 random hex characters, made when the player joins, in the server's memory only. `batch_id` on every batch, kept through retries. The server's own session adds `role: "server"` (intake files it under `<service>.server`) |
| names | no Roblox user ID, name or display name is sent. Roblox names a player's scripts and character after them, so the client scrubs the names and user IDs of the players in the server from its error text, and the server scrubs the game's and players' words in every batch of the name, display name and user ID of every player in the server and of those who left in the last 2 minutes, or longer ago while any session still holds something from before those 2 minutes were up (a long `flushInterval`, a full server): an error's `message`, `stack`, `source` and `fn`; `level`, `zone`, a custom event's `name`, a `cause`; `attrs`, `props` and `ctx` (gauges), however deep; a counter's `name`, `attrs` and `sums`; and `recent`. As whole words (`_` and punctuation are word breaks), a name goes as `<player>` and a user ID as `<user>`; a user ID of 7+ digits goes wherever it stands as a number, letters around it or not (`uid<user>`); and a number in `attrs`, `props`, `ctx`, `sums` or a `score` that is a player's user ID (7+ digits) is dropped, a list closing up around it. An entry of `attrs`, `props`, `ctx` or a counter's `attrs` and `sums` whose key has a name or user ID in it (`score_Bob`, `{ [player.Name] = 5 }`) is dropped whole, since two players' keys would become one; the keys the SDK writes itself (`instances`, `friends_in_server`, `joined_with_friend`, the words of `prompt` and `sit`) stay. A text that was cut to its longest length (64 characters; 1000, 2000 or 4000 for a message or stack) and ends in the first 3 or more characters of a name or user ID loses those too. Two players can share a display name: it is scrubbed until 2 minutes after the last of them left. A player whose DisplayName the game changes is scrubbed under the ones they joined with and the latest 5. A session held for a saved choice (off switch, below) counts as holding what it has, so no one it could name is forgotten. A group ID with a name in it (`match`, `party`, `run`, a group's `id`: the game's own with `hashGroupIds = false`, or the server's JobId as its match) goes hashed, `h_` as `hashGroupIds` sends it, since one with `<player>` in it isn't an ID the service takes, and stays hashed for the server's life after the player leaves (the server remembers its last 4096 such IDs, the oldest forgotten first), so it is one group throughout; one sent before the player joined went as it was. Not scrubbed, so the game mustn't send them: a name in another case (`bob` for `Bob`) or inside a longer word, a name under 3 characters (`Al`, `Jö`, `小明`), a user ID under 7 digits inside a word, a user ID under 1,000,000 sent as a number (small numbers are far more often scores and counts), and the names of players the server doesn't know (a friend elsewhere, a player who left over 2 minutes ago). The SDK's own words are never scrubbed, since no name is ever in them and a player called `session` must not turn `session_start` into `<player>_start`: `type`, `kind`, `reason`, `privacy`, `session_type`, `device`, `server`, `net`, a hitch's `causes`, `tick_source`, `fingerprint`, the measurements and the envelope, the counters it counts itself (`prompt`, `sit`: their words are scrubbed) and its own entries in `recent` (the level steps, and `death:` and `error:` before a cause or a message). The game's words are scrubbed even when the match is chance: a level `desert_loop` goes as `<player>_loop` while a player called `desert` is in the server or left it in the last 2 minutes, since the SDK can't tell that from a plot named after its owner (`Bob_house`). Property keys add `userid`, `display_name`, `displayname` and `roblox_id` to the identifying keys |
| what clients send | `{op: "hello", device}` once, `{op: "events", events}` once a frame window (within a second of an error), `{op: "enabled", on}`. An event's type, the option below and the player's budget of the minute are checked before it is read, and reading one costs the server the same however much a client put in it: at most 512 buckets of a sketch, 256 counts, 64 entries of any other table (and of a list in one) are looked at, and no text is gone over twice. The server rebuilds each event from the fields its type has, checked for type and range (a sketch's buckets −2000 to 2000, at most 512, its `n` recounted; strings cut; numbers bounded), and drops the rest: a client can't set a group, end its session, or send events of another type. `enabled` is outside every allowance below: an off counts at once, whatever else the client sends, and a yes at most once a second (the last one waits its turn). Each player gets 10 messages at once and 1 a second after, 64 events a message, 64 KB of the game's words at once and 512 KB a minute (what Glitchless measures itself is numbers and doesn't count), and per minute 30 frame windows, 60 hitches, 60 errors, 600 custom events, 120 of each level event and death. `{type: "level_clear"}` is `Glitchless.clearLevel` from a LocalScript: it clears the session's level and is never an event of its own (one made before the current level began is about the last one, and does nothing). Event `ts` is Roblox's synced server time (`workspace:GetServerTimeNow()`); one more than 2 s ahead or before the session began is the time it arrived, and in a session that began with a yes one from before it is dropped. Level, zone and groups are stamped by the server, from what held at the event's `ts`, so a window the client closed before a level started carries the level before. `clientCalls` says which of the game's calls are taken from a client: `true` (the default) all, `false` none, or a list of `track`, `count`, `levelStart`, `levelComplete`, `levelFail`, `levelAbandon`, `clearLevel`, `death`, `setProperties`, `setZone`, `setContext` (the game's gauges in `ctx`) and `error` (the kind `manual`); one left out is dropped, with one warning a call. What the SDK measures (frame windows, hitches, the load, script errors) and the off switch always pass. A property of a client's that breaks the rules is warned about once on the server, whatever its key, and by key in the client that set it; a server warns about 50 of the game's keys at most |
| `session_start` | `session_type` is `tester` in Studio (`RunService:IsStudio()`), else `user`, unless the game sets `sessionType`; `env` defaults to `dev` in Studio, `prod` elsewhere; `version` to the place's published version (`game.PlaceVersion`). `device`: `browser: "Roblox"`, `browser_version` (the Roblox client's `version()` without its build number, `0.746.0`), `os` the kind of device in Roblox's words, since Roblox gives scripts no OS: `VR` (VRService.VREnabled), `Console` (GuiService:IsTenFootInterface()), `Phone` or `Tablet` (touch with no keyboard, a tablet when the viewport's shorter side is 600 px or more), else `Computer`; `console` on a Console only: `Xbox` or `PlayStation`, from its controller (Roblox gives scripts no way to tell, on purpose, but `UserInputService:GetStringForKeyCode(Enum.KeyCode.ButtonA)` names the buttons of the gamepad last connected, `ButtonCross` on a PlayStation controller, and a console's controller is its own; read only once `GetConnectedGamepads()` has one, since before that the names are Xbox's; a console whose controller connects later says hello again, which reaches `session_start` if it comes before the session's first batch; left out when it can't tell), which makes the session's platform `Xbox` or `PlayStation` (§3b `$platform`, the performance query's `by_platform`); `mobile` (Phone or Tablet), `screen` (the viewport, read once it is larger than 1×1), `quality` (the player's Graphics Quality, `auto` or 1–10, which a board's `$graphics` and the performance query's `by_graphics` read when the game sets no `graphics` property, §3b), `touch`, `keyboard`, `gamepad`; `dpr` null; no GPU, cores or memory. The server's own: `device {browser: "Roblox", browser_version, os: "Roblox"}` and `server {tick_hz: 60, tick_source: "heartbeat", max_players (Players.MaxPlayers), build: "dedicated" or "studio", region (the `region` option), host: {os: "Roblox"}}`. `props` as every SDK |
| `frame_window` | each player's frames, from one `RunService.PreRender` to the next (`os.clock()`), none while the window isn't focused (WindowFocusReleased) and not the first after it is. Adds `render_ms`, `gpu_ms`, `physics_ms` (averages of `Stats.RenderCPUFrameTime`, `RenderGPUFrameTime` and `PhysicsStepTime`, which Stats gives in seconds), `draw_calls` (Scene, Shadows, UI2D and UI3D draw calls), `draw_calls_max`, `triangles` (SceneTriangleCount), `heap_mb` (the client's Luau heap, `gcinfo()`), `memory_mb` (`Stats:GetTotalMemoryUsageMb()`), `instances` (Stats.InstanceCount), `primitives`, `screen`, `quality`; `ctx` holds the game's gauges (`setContext`) and `instances`, each its highest in the window. `hz` and `budget_ms` are measured as Unity's (the fastest fifth of the frames: Roblox caps at 60 unless the player raises the cap). `net` once connected: `rtt` (a 5% sketch of `LocalPlayer:GetNetworkPing()` once a second), `rtt_p50`, `rtt_p95`, `rtt_max`, `jitter_ms` (the mean change between samples), `in_kbps` and `out_kbps` (Stats.DataReceiveKbps and DataSendKbps, kilobytes a second, ×8), `samples`, `transport: "roblox"`, `host: false`; `loss_pct` and `link` are null. A window never spans two levels, zones or groups: the server tells the client (`{op: "ctx"}`) when it changes them |
| `hitch` | `causes` from what the frame measured: `asset_load` (ContentProvider.RequestQueueSize above 0), `object_spawn` (500+ instances more than the frame before), `physics` (the physics step at 40% of the frame), `render` (render CPU or GPU time at 40%), `script` (none of those, and render, GPU and physics add up to under max(16 ms, 40% of the frame): Luau or the engine's other main-thread work), `frozen`. Adds `render_ms`, `gpu_ms`, `physics_ms`, `draw_calls`, `triangles`, `instances_added`, `assets_queued`; `recent` is filled by the server (the session's event names in the 1.5 s before); `loaf` is empty |
| `load` | `ts` is the client's first frame after `game:IsLoaded()`; `ttff_ms` counts from the player joining the server (PlayerAdded): the loading screen. No `first_launch` |
| `error` | `kind`: `script` (ScriptContext.Error in a player's client: Roblox stops that thread, so it is unhandled, like `js`), `server_script` (the same in a server Script: it stops the thread, never the server, and a server often closes right after one, its last players gone or a save failing at shutdown, so it isn't read as a crash; a Roblox server that really crashes can't tell its scripts) or `manual` (`Glitchless.error`). The message loses Roblox's `<script path>:<line>: ` prefix, which goes to `source` and `line`; `fn` is the top frame's script name and function (`Race.onTouched`, `Race` at a script's top level), the first frame outside the Glitchless module, read from any of Roblox's three stack forms (`X, line N - function f`, `Script 'X', Line N`, `X:N function f`). An error raised inside the Glitchless module isn't sent. A client's errors go in its player's session, a server Script's in the server's. 25 a session per fingerprint; `recent` (the last 6 event names) |
| `death` | `Humanoid.Died` of each player's character sends one with no cause, a second later, unless the game reports that death itself within the second; the game's first `death` call turns the automatic ones off (`deaths = false` too). `x`, `y`, `z` from the character's root part only with `positions` |
| `pos` | with `positions = true`, the server samples each character's root part at `positionHz` (4) and sends a window's samples as one `pos` |
| `level_abandon` | sent by the server, with `reason` `quit`, when a player leaves with a level open (or `close` when the server closes); a server's own map is never abandoned |
| `session_end` | a player's `reason`: `quit` (PlayerRemoving, once every handler of it has run up to its first wait, so what the game records there comes before it), `kicked` (its `PlayerExitReason` is `CreatorKick` or `PlatformKick`), `close` (BindToClose); the server's: `close`, or `max_duration` every 6 hours (a new session follows with the same level, zone, properties and groups) |
| groups | `Glitchless.setGroup(player, kind, id, attrs)`, `endGroup(player, kind)` and `Glitchless.server.setGroup`, hashed as every SDK hashes them; server only (a client can't set one). Until the game sets a match of its own (`serverAsMatch`, on by default), every player session in a server and the server's own carry one match: the server instance (`game.JobId`, hashed; a random ID in Studio, which has none). A run passed back by the game becomes a new run with `resumed: true` (anonymous mode) |
| `counts`, `props`, `zone`, `custom` | as every SDK. A client's counters add up on the device and go as one `counts` event a window; the server's (for a player or itself) add up there. `props` set from a client go to the server, which applies the property rules |
| off switch | `Glitchless.setEnabled(player, on)` on the server, `Glitchless.setEnabled(on)` from a LocalScript, `isEnabled`, and `optIn` (§4d). The choice is saved in the game's own DataStore (`Glitchless`, key `u<UserId>`, `on` or `off`; `saveChoice = false` leaves it to the game) and read when the player joins, before anything of theirs is sent: until the choice is known (read, or made by the player meanwhile) the server holds the player's session, at most its queue, and cuts and sends none of it, not for `Glitchless.flush()`, the player leaving or the server closing. "Off" then drops it, also after the player left; "on" sends all of it, from the join. With `optIn`, a yes that comes before the read answers starts a new session, so nothing from before the yes goes. A read that fails is tried again after 1, 2, 4, 8, 16, 30, 30 and 30 s; a choice still unknown then, or after 5 minutes of a DataStore that doesn't answer, is off for this visit, and not saved as off, since an "off" that can't be read must not be ignored. Studio is the exception: one failed read (a place that isn't published, or no API access, has no saved choices) leaves the default, with one warning. A choice still unknown 25 s into `BindToClose` sends nothing. One thread at a time writes a player's choice: the latest, at most every 6 s, at once when they leave or the server closes, tried again as reads are, and not at all when it is what is saved; once the player has left, a yes is tried once more and then let go and an off for the same 2 minutes, since they may have chosen again in another server. An off also drops an earlier visit of theirs to the same server that was still waiting for the read, and counts while the server closes. While off, the level, zone, groups and properties the game goes on saying are kept in memory, unsent, for the session a yes starts. Turning off drops the batches of the session that wait or are on their way: one already sent can't be called back, but it is never sent again |
| sending | one session's batch a request (`Content-Type: application/json`, `HttpService:RequestAsync` with `Compress = Gzip` over 1 KB). Every session is cut on its own turn: every `flushInterval` (15 s), staggered, or longer when `requestsPerMinute` (100 by default, of the 500 a Roblox server may make) has to go round more sessions; a token bucket holds every request to it, `GET /v1/health` and retries included. 2xx clears a batch; 401 or 403 stops all sending; 400, 413 and 422 drop the batch; 429 waits `Retry-After`; anything else retries at 2, 4, 8… s up to 5 minutes, 12 tries. A batch over 900 KB goes as two, each with its own `batch_id`, and a single event that large is dropped; a request HttpService finds too large is dropped too, and holds no other back. At most 300 batches wait (any number once the server closes, when each session has its last). HTTP requests turned off (the experience's Allow HTTP Requests) is said once and retried every 30 s. At most 6 batches are on their way at once. `BindToClose` ends every session and sends everything, waiting up to 25 s: past the budget, since there is no later, but keeping to the 6, to `Retry-After` and to the waits after a failure (a batch waiting one out gets one try at once), and letting the server go as soon as nothing left could go in time. The server's session waits for `/v1/health` to list `server_mode` (asked at start, every 15 s until it answers) and is dropped by one that doesn't; counters are left out for one that doesn't list `counts` |
| `server_window` | every 5 s: a tick is one of the server's frames, a Heartbeat to the next (Roblox runs a server at 60 frames a second and gives scripts no tick time of their own). `tick` (2% sketch), `tick_p50`, `tick_p95`, `tick_max`, `tick_hz` (reached), `late` (frames over `budget_ms`, 25: one and a half of the 1/60 s slot, as a frame window's slow frames), `tick_source: "heartbeat"`, `heartbeat_ms` and `physics_ms` (averages of Stats.HeartbeatTime and PhysicsStepTime: the frame's work), `players`, `players_max`, `mem_mb` (`Stats:GetTotalMemoryUsageMb()`), `in_kbps`, `out_kbps` (Stats' data rates ×8), `rtt_p95` (the players' `GetNetworkPing()` as the server sees them), `ctx` (`Glitchless.setContext` on the server); `cpu_pct` and `net_objects` null |
| the client | `init` puts the `GlitchlessClient` LocalScript in StarterPlayerScripts, which Roblox copies to each player as they join (`client = false` leaves it to the game). A player who was in the server when `init` ran has no copy: 5 s later, if their client hasn't said hello, the server puts one in their PlayerGui, in a ScreenGui with nothing to show and `ResetOnSpawn = false`. A second start in one client does nothing |
| levels | as every SDK (§1): `Glitchless.clearLevel(player)`, or `levelStart` with `nil` or `""`, leaves the level; `setZone` clears one that has had its own outcome, not one still going (after another level's outcome, or an off and on in the middle of it); an outcome with no level named and none going isn't sent |
| text | a string is cut between characters, and one that isn't UTF-8 goes with U+FFFD for what is broken in it |
| before it starts | a call made before Glitchless has started (a LocalScript before `GlitchlessClient`, a server Script before the one that calls `init`) or, on the server, for a player it hasn't seen join yet (the game's `PlayerAdded` handler ran first) waits in the module and is made when it starts, or when the player's join reaches it (dropped if the player leaves first). At most 128 wait; only the latest `setZone`, properties (merged by key, a cleared one as removed), `setContext` gauges, `setEnabled` and group of each kind for each session are kept. A client's are made with the `ts` they were made at; a server's at the start (every session starts then). The client is still started only by its own script, since on Roblox the connections a call makes belong to the calling script, and a LocalScript that is destroyed (at a respawn) would take the measuring with it. `isEnabled()` before the start says whether a call made now is kept: `true` unless `setEnabled(false)` was called. `setEnabled` before the client finds its RemoteEvent is told to the server once it does, and a choice the player makes while the saved one is still being read stands. Uncaught errors don't wait: `ScriptContext.Error` is listened to from the client's start and from `init` on the server, and one raised before that isn't reported (it is in Studio's Output). An error the game caught and gave to `Glitchless.error` waits like any other call |
| extras | each off until `init` turns it on, counts and booleans only. `prompts`: `ProximityPromptService.PromptTriggered` on the server counts `prompt` in the player's counters (`counts`), by `action` (`ActionText`) and `object` (`ObjectText`), each through `Words.name` and scrubbed of players' names before it is counted, so they group. `seats`: `Humanoid.Seated` (active, a `Seat` or `VehicleSeat`) counts `sit` by `seat` (the seat's name, or its parent's when it is still `Seat` or `VehicleSeat`) and `vehicle` (boolean). `joinedWithFriend`: the session property `joined_with_friend`, `Player.FollowUserId ~= 0`, set at the join (and again on a session started by `setEnabled(true)`); the ID is never sent. `friendsInServer`: `ctx.friends_in_server` on each frame window as the server takes it, the player's friends in the server then, not counting players who turned Glitchless off or whose saved choice isn't known yet; each pair is asked once (`Player:IsFriendsWith`, which yields: one pair at a time in one thread, never in a frame, twice more after a failure, then left out) and forgotten when either leaves. Findings don't read a `friend` gauge as a leak |
| `map` | `Glitchless.captureMap(options)` on the server draws the place top-down (a Roblox script can't render or read a screen in a server: CaptureService captures only a player's own screen, when they choose, and reading pixels needs EditableImage, which needs an ID-verified owner): one `workspace:Raycast` straight down per pixel over the bounds' x and z (`axis: "xz"`, row 0 at the smallest z, column 0 at the smallest x), from `top` (default the bounds' highest part) to their lowest; through parts at least 0.95 transparent; players' characters, the camera and `exclude` left out. A pixel is its part's `Color` (terrain: `GetMaterialColor`, water `WaterColor`) × (0.6 + 0.4 × the slope's light) × (0.85 + 0.15 × its height), and × 0.6 where a neighbour is 1.5 studs or more lower; a miss is `rgb(24, 27, 33)`. `bounds` from `area` (every part in it) or the place's parts at least partly visible, or given. `size` 256 px on the longer side (16–512). A baseline JPEG in Luau (`Jpeg.luau`: no chroma subsampling, quality 80, then 65, 50, 35, then half the size) within 60,000 characters as a data URL. Sent as `{type: "map", ts, level?, zone?, axis, bounds: {min: [x, z], max: [x, z]}, size: [w, h], image}` (`level` or `zone` from the options, neither for the whole place) in a batch of its own: the game's `service`, no `role`, a fresh `session_id` used for nothing else, no `session_start`. At most 3 ms of a frame. Before `init` on a running server it waits up to a minute; on a client it warns; in Studio's Edit mode it draws and prints without sending. `Glitchless.mapBounds(area?, exclude?)` returns and prints (`[glitchless] map bounds: {JSON}`) the bounds, `top` and `bottom` anywhere, for an agent taking the picture with Studio's MCP `screen_capture` |

Not in 0.4.1: install and full mode, bug reports (a Roblox script can't capture the screen, and a typed note would be a player's free text off the platform), `netSample`/`disconnect` for other netcode, and measure runs. `roblox/test` runs the core under Lune with a fake of Roblox's services (`lune run roblox/test/run`), checks the sketch, fingerprints, property rules and match hashes against the JavaScript SDK (`js-fixture.json`), and plays a race over real HTTP against `server/src/local.js` (`node --test roblox/test/e2e.mjs`, whose batches are `server/test/fixtures/sdk-payloads/roblox.json`). `node --test roblox/test/studio.mjs` plays the demo place in real Roblox Studio through Studio's MCP server (`execute_luau`, `start_stop_play`, `get_console_output`), against a local server of its own.

**The Studio installer** (`roblox/studio-install.luau`), for a place that lives only in Studio, runs one of two ways. Over
Studio's MCP server an agent makes one `execute_luau` call (the instrument skill gives it): Studio fetches the installer
from the public repo at the kit's commit, and the installer fetches each file of `roblox/src` from the same address, so
the SDK's 227 KB never pass through the agent. It stops, changing nothing but Allow HTTP Requests, when a fetch fails
or a module lacks its last line (`return <name>`: cut short), and refuses a secret key. In a published game Studio lets
an agent's code reach only the domains on that game's HTTP domain allow list (MCP Permissions → Connect to the
internet), which only the person can change, so the skill has the agent ask for `raw.githubusercontent.com`; writing
the files one call each is what's left if they say no.

When Studio's MCP server can't be used (Explorer's
Insert from File is gone from newer Studios): the person makes one Folder in ServerStorage and syncs it with Script Sync
to a folder the agent names. `node roblox/studio-install.mjs <folder> --service <name> --token <client token>
[--intake <url>]` writes each file of `roblox/src` there under its instance name as a plain `.luau` file
(`GlitchlessFiles/`, which Script Sync makes ModuleScripts of the same text) and `GlitchlessInstall.luau`
(`roblox/studio-install.luau` with the version, the settings and each file's name, class and size in bytes), and
prints the line the person runs once in the command bar:
`local i = game:GetService("ServerStorage"):FindFirstChild("GlitchlessInstall", true) assert(i, "[glitchless] Not installed: no GlitchlessInstall in ServerStorage yet. Wait for Script Sync, then run the line again.") loadstring(i.Source)()(i)`.
The installer refuses, changing nothing, when a file is missing, isn't its size (line ends counted as `\n`) or doesn't
compile, or when ReplicatedStorage holds another `Glitchless`. Otherwise it builds `ReplicatedStorage.Glitchless`
(`init` as the module, `GlitchlessClient` a LocalScript, the rest ModuleScripts), swaps it in for an older copy of the
SDK, makes `ServerScriptService.Glitchless` calling `init` with the settings unless a Script there already calls
`init` with a `clientToken`, sets `HttpService.HttpEnabled`, and prints each step with `[glitchless]`. The generator
refuses a secret key (`gl_*_` other than `gl_pub_`). `roblox/test/install.test.luau` runs both ways under Lune, and
`roblox/test/studio.mjs` runs the agent's call in real Studio.

On Glitchless Cloud a Roblox game can also be connected to Roblox itself (Settings → Integrations → Roblox, §3k): its
players now, thumbs up, favorites and visits, from its address alone. Roblox's daily active and new users, Robux,
D1/D7/D30 retention (the only retention an anonymous game has) and the Roblox app's crash rate and frame rate by place
version, the version this SDK sends, come with "Connect with Roblox" (offered to every workspace since Roblox approved the
application, 19 December 2026). An agent can also read them through Roblox Studio's MCP server (§3k).

On the server, findings for a `roblox` game name Roblox's fixes (StreamingEnabled and preloading for the loading screen and assets, pooling instead of Clone and Destroy, anchoring and collision fidelity for physics, draw calls and shadows for rendering, the MicroProfiler and the Developer Console), and its error advice reads Luau's messages (`attempt to index nil`, `is not a valid member`). A `script` error the player leaves right after is a crash, as Godot's is; a `server_script` error never is.

## 5f. Measuring a build, and playtests

A Unity, Godot, Unreal or GameMaker build started with `--glitchless-measure=SECONDS` (`-glitchless-measure` in Unreal
and GameMaker; their SDKs take either) waits `--glitchless-warmup` seconds (Unreal: after its first map), measures for
SECONDS, prints one line `{"glitchless_measure": {…}}` (Unreal after its log category; a Unity player on macOS only to
its log), writes the line to `--glitchless-out=PATH` when given, and quits. The fields every engine sends: `seconds`,
`frames`, `fps`, `frame_budget_ms`, `frame_ms` (`p50`, `p95`, `p99`, `worst`), `pct_frames_over_budget`,
`render_cpu_ms` (`p50`, `p95`, `share_of_budget_pct`), `gpu_ms`, `hitches` (the first 10), `hitch_count`, `draw_calls`
(`avg`, `max`), `triangles_avg`, `peak_context`, `memory`, `memory_delta`, `new_errors`, `errors` (the first 5:
`message`, `kind`, `location`, `count`), `level_start`, `level_end`, `sdk`; null where the engine doesn't report one.
The game's update time is `update_cpu_ms` in Unity and Unreal, `process_ms` in Godot and GameMaker. Unity adds
`physics_ms` and `gc_collections`; Unreal `rhi_cpu_ms`, `gc_collections` and `session_id`; Godot `refresh_hz`,
`renderer` and `headless`; GameMaker `refresh_hz`, `gc_ms`, `renderer`, `headless` and `session_id`. With Glitchless
off, or no frames drawn, the object is `{"error": "…"}` alone; Unreal also answers with an `error` when the game stops
first, and Godot, Unity and GameMaker print nothing then.

**Playtests.** `glitchless-playtest` (and the MCP tool `glitchless_playtest`) runs a build instead of a web game when
`glitchless.playtest.json` (or `--command`, or the tool's `command`) gives the `command` that starts it: an exported
build (a macOS `.app` runs its executable) or the engine with the project path. The engine is told from the command
and the files beside an export (`.pck`, `UnityPlayer`, `game.ios`, a `.uproject`), or `engine`. Each scenario, one at
a time, starts it with its `params` as the game's own flags (`true` a bare flag, `false` and null left out; `--` in
Godot and Unity, `-` in Unreal and GameMaker; in Godot after a `--`), its `args`, and `--glitchless-measure=seconds`
(default 10), `--glitchless-warmup=warmup` (default 0, Unity 1, whose memory counters read nothing on the first frames)
and a `--glitchless-out` file. The default scenarios are `--autoplay --seed=7` and `--autoplay --seed=21`. The line
comes from the output, the out file, or `measure_file` (a build whose file sandbox keeps it from writing elsewhere).
A run killed at `max_s` (default warmup + seconds + 120) or ending with a signal or a non-zero exit code without a
line is a crashed run, kept with its last 15 lines of output; a build that quits cleanly without one, or answers an
`error`, stops the playtest with what to change; so does a build that starts no level in any run with the default
scenarios (no autoplay mode).

A playtest or a game check stops part-way when its `signal` (an AbortSignal) fires: the browser closes, the build is
killed with everything it started, a launcher's children too (SIGTERM, then SIGKILL after 5 s, to every
descendant; `taskkill /T /F` on Windows), or Studio's play test stops and its attributes and device go back, nothing
is saved (no run file; a game check makes no report, dashboard, banner or share link), and it ends with the signal's reason. The
MCP tool's task (§3g) passes it, so cancelling the task stops the run.

The run's summary has the shape `GET /v1/query/playtest` answers for a web run's sessions, made from the lines instead: per-frame numbers averaged
over the runs by frames, `hitches_per_min` over the seconds measured, `errors_per_session`, `crashes`, `errors`
matched across builds by kind, message with digits as `#` and location without line numbers, `memory_growth` (each
`memory_delta` key averaged over the runs), `headless`, and `by_scenario` (each run's numbers and `level_end`). The
comparison adds `frame_p99` (warn), `gpu_ms`, `rhi_cpu_ms` and `physics_ms` (fail, as render CPU), `gc_ms` and
`gc_collections` (warn), each `memory_growth` key (warn, by 100 for a count, 16 for MB) and, with two or more runs, the
per-level checks run by run; a run that ends on another level warns. When either run was headless, frame-time checks
(slow frames, p95, p99, hitches) warn instead of failing, and so do slow frames when the runs had different frame
budgets.

**Roblox playtests.** With `engine` `roblox`, a scenario is a play test in the open Roblox Studio, driven over Studio's
MCP server (StudioMCP: `list_roblox_studios`, `execute_luau`, `start_stop_play`, `get_studio_state`,
`get_console_output`). The Studio is the one whose name holds `studio` (its ID also works), or the only one open; it
must be in Edit, and the place must have a `Glitchless` ModuleScript in ReplicatedStorage and HttpService.HttpEnabled.
The service is `service`, else the `service` in the first `Glitchless.init({…})` found in ServerScriptService,
ServerStorage, ReplicatedStorage or ReplicatedFirst outside the module. Each scenario sets its `params` (booleans,
numbers or strings; names of letters, digits and `_`) as Workspace attributes and clears `GlitchlessPlaytestDone`,
puts the Device Simulator on its `device` if it has one (StudioDeviceSimulatorService: a device's ID or name, or
`default` for none; an unknown one is an error before the first play test), runs `luau` in Edit, starts the play test,
evaluates `done_when` on the Server data model each second until it is true (default
`workspace:GetAttribute("GlitchlessPlaytestDone") == true`) or `max_s` (default 90) passes, stops it, and sets the
attributes back, and the simulator's device, orientation, size, pixel density and scaling as they were before the
scenario, whether or not it has a `device`. The run is then read from the server: `GET /v1/query/sessions` of the
service and of `<service>.server`, the `synthetic` and `tester` sessions that started during a play test (a second and
a half early counts if the session lasted into it), then `GET /v1/query/playtest` for the players' sessions, with the server
sessions' `errors` (marked `server`) and `crashes` added. With the default scenarios, no level started in any play test
is an error (no autoplay mode); more than one server session in a play test is a note.

**Reading a run back.** A web or Roblox run (and a game check) reads its sessions from the Glitchless server at
`server` (`--server`, `$GLITCHLESS_URL`, default `http://localhost:7777`) with the key `api_key` (`--api-key`,
`$GLITCHLESS_API_KEY`), else the workspace key `glitchless-mcp login` saved, when it was saved for that server's
origin (§3g). An open server and a game's own key read by `service` as always. A workspace key (`gl_ws_…`) names the
game in `x-glitchless-project` on every read: the game in `GET /v1/agent/games` whose `services` include the run's
service (a Roblox server's `<service>.server` is its players' game), listed once a run; when two do, the one
`$GLITCHLESS_GAME` names (its name or id), which never picks a game that doesn't send as the service. A server without
those routes (404, the open-source one) is read by service alone, and a keyed read never follows a redirect. A service shows up with the game's first event, which a run sends well before it is read
back, so the list is asked again for up to 20 s; when no game has the service by then, or two do, the run stops naming
the workspace's games and what to set. With a workspace key the playtest waits up to 7 minutes for the sessions to arrive and end (Glitchless Cloud
answers up to its lake's watermark, 3 to 5 minutes behind), asking every 3 s; on an open server, 20 s (web) or 30 s (Roblox's sessions), every 1 to 1.5 s. Once a Roblox run's player sessions are in, the server's own (`<service>.server`, its script errors) gets up to 60 s more on Glitchless Cloud and 5 s on an open server; a run without it says so in its report.

## 5g. Games in a Reddit post (Devvit Web)

Reddit's Developer Platform runs a game inside a post. A Devvit Web app has a client (a web game, or a Unity or Godot
web build) shown in a webview, and a server (Node; Hono in Reddit's templates) that runs on Reddit's servers. The
webview may fetch only its own origin's `/api/` paths: its Content-Security-Policy's `connect-src` is `'self'`. Reddit's
script on every page of it (`webview.devvit.net/scripts/devvit.v1.min.js`) sets `globalThis.devvit` and adds the
app's token (`Authorization: Bearer …`) to the page's same-origin fetches; the token carries the request's context
(app, subreddit, post, user), which Reddit's server SDK reads from `devvit-*` request headers. So a game in a post
sends to a path on its own page, `/api/glitchless`, and the app's server relays it to the intake.

**The relay**, `glitchless/devvit` (`packages/sdk/src/devvit.js`, no dependencies, nothing from `@devvit`):
`glitchlessRelay({ intake = 'https://api.glitchless.gg', clientToken, context })` returns `fetch(request)` (a Fetch
API handler: Hono's `api.all('/glitchless/*', (c) => relay.fetch(c.req.raw))`) and `node(req, res)` (Node's own
server, as Reddit's hello-world template has it, and Express's `app.use('/api/glitchless', relay.node)`). `context`
is Devvit's server `context` (from `@devvit/web/server`, a proxy over the request) or a function returning it.

| | |
| --- | --- |
| paths | a path ending `/v1/intake` (POST) or `/v1/health` (GET, HEAD), wherever the relay is mounted; `OPTIONS` 204; any other path 404, another method 405. Forwarded to `<intake>/v1/intake?token=…` and `<intake>/v1/health` only |
| token | with `clientToken`, every batch goes with it and a request naming another token is refused (403); without, the request's own, if it's a public token (`gl_pub_…`), else 401: a secret key is never forwarded |
| size | 1 MB a request (413) and 8 MB unpacked for a gzipped batch, the intake's own limits. Not JSON with an `events` array: 400 |
| batch | `player_id` null. `session_start.privacy` `install` becomes `anonymous`; `full` keeps its device fields and positions, without the ID. `session_start.props` gains `subreddit` (`context.subredditName`, `[A-Za-z0-9_]{2,21}`) and `post` (`context.postId`, `t3_…`), unless the game set those keys or has 12 already. In every string of every event, the playing redditor's username (3 or more characters), user ID (`t2_…`, and without its prefix when that's 6 or more characters) and logged-out ID (`loid`), as whole words (letters, digits, `_` and `-` are word characters), become `<redditor>`; a `data:` URL (a bug report's screenshot) is left as it is, and so is the envelope, the game's own settings and IDs |
| sent | JSON, `content-type: text/plain`, `x-glitchless-relay: devvit`, and none of the request's headers (Devvit's say who the redditor is) |
| answer | the intake's status, body and `Retry-After`. An intake that can't be reached, or doesn't answer in 10 s, is 502, which the SDKs send again. `/v1/health` is kept 5 minutes |

**The SDKs in a post.** The browser SDK, Unity's web build and Godot's web export take `/api/glitchless` as their
intake. They know they're in a post by `globalThis.devvit` (an object with a `token` string):

- What goes as the page is hidden or leaves (`session_end`, `level_abandon`, the batch waiting) is sent by the page's
  `fetch` with `keepalive: true`, uncompressed, instead of `navigator.sendBeacon`. A beacon carries no header, so it
  would reach `/api/` without the app's token; a keepalive fetch, like a beacon, is finished by the browser after the
  page has gone.
- The browser SDK leaves out the webmcp.dev widget, whose socket to the agent's machine is outside `connect-src`,
  unless the game passes `webmcp: { bridge: true }`; the browser's own WebMCP still registers the tools.
- Everywhere, not only in a post: the browser SDK's overlay and bug report form style their shadow roots with
  constructed stylesheets (`adoptedStyleSheets`), which a CSP without `'unsafe-inline'` styles takes, and Godot reads
  the page through `JavaScriptBridge.get_interface`, never `eval`, which a CSP without `'unsafe-eval'` refuses (Godot's
  engine evals nothing else).
- Godot puts a path intake on the page's origin (its HTTPRequest takes whole addresses only); Unity's
  `UnityWebRequest` takes the path as it is.
- GameMaker can't send from a post yet: its HTML5 runner's `http_request` is an XMLHttpRequest, which Reddit's script
  doesn't give the token (Reddit's own GameMaker demo adds `Authorization: Bearer` to each request itself), and the
  GameMaker SDK has no way to add a header. Unreal's web builds aren't tested in a post.

`session_start.page.url` is the webview's address (`https://…devvit.net/<entry>.html`), which is how a board can tell a
Reddit play from another host's. Browser storage clears with each app version (the webview's address changes), so a
game that has the player's off switch keeps the choice itself (Redis, through its own `/api/` route) and passes it to
`setEnabled` at start.

**Anonymous only.** Devvit's rules ("Privacy and data rules") ask apps to minimize data, never profile redditors or
try to re-identify, de-anonymize or reverse-hash data about them, get consent before processing it, and send no data
of anyone under 13. A hash of the Reddit user ID salted per game would count returning players, but it is derived from
the redditor's account and kept off Reddit, and a hash of a known ID is a lookup away from the ID. So a Reddit game
has only anonymous mode, as a Roblox game has (§5e): the relay drops `player_id`, and the install-mode ID wouldn't
last anyway (storage clears with each app version). Returning players are Reddit's own numbers: the app's Analytics
tab and Devvit Journeys (starts, completions, sessions per user per day, a CSV of 30 days). Reddit publishes no API for
them, so there is nothing to sync, as there is for Roblox (§3k). A game can fire Journeys events where it calls
Glitchless, with `@devvit/analytics/client/reddit`'s `telemetry`: `appReady()` at the first frame, `startJourney()` at
`levelStart` on the player's Play, `progress({ progress })` at a checkpoint, `endJourney({ complete, game: { win,
score } })` at `levelComplete` or `levelFail`. The SDKs don't depend on `@devvit`.

**Limits per player.** Through the relay every player of a game reaches the intake from Reddit's servers. Intake
limits are per client token (the key's `rps`, §6), in the open-source server and Glitchless Cloud alike, never per
address, so relaying changes nothing: a game's players share its rate, as on any other host. Each batch still carries
its anonymous `session_id`, which a per-session limit would key on if one is ever needed, and `x-glitchless-relay`
marks relayed requests in logs. The relay keeps no state: Devvit's server may run each request in a fresh process.

**Reddit's review.** The app's `devvit.json` asks for `api.glitchless.gg` (`"permissions": {"http": {"enable": true,
"domains": ["api.glitchless.gg"]}}`), which Reddit reviews when the app is next playtested or uploaded, usually in 1 to
2 business days; until then the relay's fetch fails (502). Reddit's fetch policy approves documented APIs and refuses
personal domains, so an open-source Glitchless server on the developer's own domain will most likely be refused:
Reddit games send to Glitchless Cloud. Reddit also asks for a README with a "Fetch Domains" section and links to the
app's own Terms and Privacy Policy; the instrument skill's `references/reddit.md` has the README text, and the game's
privacy policy links Glitchless's (https://www.glitchless.gg/privacy.html).

**Tests.** `packages/sdk/test/devvit.test.js` (the relay), `devvit-page.test.js` (the browser SDK's last send),
`devvit-webview.mjs` (`npm run test:devvit`: in Chromium, a Devvit-shaped webview from `devvit-harness.js`, with
`connect-src 'self'`, no inline scripts or styles, Reddit's fetch wrapper and `/api/` only with the token, framed by a
page of another origin, through the relay to `server/src/local.js`), and step 7 of `godot/test/web.mjs` (Godot's web
export in the same webview, with no `'unsafe-eval'`). A real post (`devvit playtest`) needs a Reddit login.

## 5h. Game checks

A game check (`packages/playtest/src/check.js`) shows a game's maker what Glitchless would do for their game before
they install anything: Glitchless's bots play any web game someone posted, with nothing in it, and make a report, a
dashboard made for that game and an unlisted link to it. It runs on a computer with a GPU (`glitchless-playtest
--check URL`, or `glitchless_playtest` with `check_url`), never in the hosted service.

1. **The game.** An itch.io page (`https://<maker>.itch.io/<game>`) is read for its HTML5 frame on
   `html(-classic).itch.zone`: the page's `<iframe>`, a "Run game" button's `data-iframe`, or the address in its script;
   the frame is played on its own at the page's frame size (`data-width`, `data-height`). A password page or a game
   that is only a download stops the check with that reason. Any other address is played as it is; a page whose game is
   one large `<iframe>` from another site has that frame played instead.
2. **Asking first.** The site's `robots.txt` is read before anything else, for the agent `GlitchlessCheck` (else `*`;
   longest rule wins, `Allow` on a tie): a path it disallows stops the check. The browser's User-Agent ends with
   `GlitchlessCheck/1.0 (+https://www.glitchless.gg)`. A 401, 403 or 429, a Cloudflare challenge (`cf-mitigated:
   challenge`) or a page asking the visitor to prove they're human stops it on the spot, with no second visit; nothing
   tries to get past one. Popups are closed, a click that leaves the game's site is undone, and the game's own
   Glitchless sends (`/v1/intake?token=` with any other token than the check's) are held back, so a game that already
   has Glitchless never counts the bots as its players.
3. **Glitchless in the page.** Before any of the page's scripts run (Playwright's `addInitScript`; the page's CSP is
   bypassed so the SDK can send), the browser SDK's `<script>` build (`/sdk/glitchless.js` from the server the check
   sends to, else a local build) starts with `sessionType: 'synthetic'`, `env: 'check'`, `version: 'check-<date>'`,
   anonymous privacy, no overlay or WebMCP, and the session property `profile` (`desktop` or `phone`). The page's
   engine is named from what it leaves behind: Three.js (`__THREE__`, and the renderer and scene it announces to
   `__THREE_DEVTOOLS__`), Phaser (`window.Phaser`, whose `Game` constructor is wrapped as it arrives), Babylon.js,
   PlayCanvas, Unity (`createUnityInstance`, its loader), Godot (`GODOT_CONFIG`), GameMaker, Construct, GDevelop,
   Defold, PixiJS, PICO-8, KAPLAY, RPG Maker, Ruffle, else Emscripten or the canvas kind (WebGL 2, WebGL, 2D,
   WebGPU). Three.js, Phaser, Babylon.js and PlayCanvas are handed to their adapters as installing Glitchless with its
   defaults would (so Phaser's scenes arrive as levels). Draw calls on any WebGL context, frame times and late frames
   on the check's own clock, JavaScript memory, and words on the page (`Level 3`, `Wave 2`; buttons such as Endless)
   are kept for the bot's timeline.
4. **Playing.** Two profiles in real Chrome, one after the other: `desktop` on the computer's own GPU at 1280 × 720
   (an itch.io frame's own size), for 90 s by default (`seconds`, at most 240); then `phone`, the same computer with
   CPU throttling 4× (`Emulation.setCPUThrottlingRate`), a 390 × 844 touch screen (844 × 390 for a game wider than it
   is tall), a mobile User-Agent and a 4G-like connection (9 Mbps down, 1.5 Mbps up, 60 ms), for two thirds as long.
   Loading lasts until the load event and 2 s without requests (at most 60 s, 120 s on the phone): its seconds,
   bytes and requests, and files that answer 4xx, are the report's. The explorer clicks a button that says Play
   (Start, Continue, Retry…), clicks or taps the game, presses Enter and Space, waits 3 s with no input (how much the
   screen changes by itself), then tries the arrow keys, WASD, the mouse, click and drag and the usual action keys (on
   the phone: taps, holds on either side, swipes, drags), then mostly the inputs that changed the screen most.
   Screen change is the share of pixels that clearly changed (by more than 12 of 255 levels of gray) between 192 px
   wide PNG screenshots (decoded with zlib) before and after a step; two still steps in a row (under 0.1%) count as a
   game over or a menu, and the bot starts again. With `ai`, a
   Claude model (`claude-haiku-5-5`, structured output, thinking off, effort low) picks up to six inputs from a JPEG
   of the game every step, at most 40 times a profile. On the desktop an input can be a key (arrows, Space, Enter,
   Escape, Shift, Backspace, a letter or digit), held or pressed, or text to type (letters in any language, digits,
   spaces and `.,'!?-`, at most 40 characters, typed 50 ms a key; a letter that isn't on a US keyboard arrives as an
   `input` event with no keydown; text with `@`, `://` or `www.` is dropped, so it never types an email or a link,
   and the prompt rules out chats, comment boxes, name fields and leaderboards); on the phone, taps and swipes only.
   With `ANTHROPIC_API_KEY` set it asks the API, else the Claude Code CLI when `claude` runs (`GLITCHLESS_CLAUDE` names
   another path): one `claude -p` a screenshot with stream-json input (the JPEG), `--json-schema`, `--tools ""`,
   `--strict-mcp-config`, `--setting-sources ""`, `--disable-slash-commands` and `--no-session-persistence`, in an
   empty temporary folder, 60 s at most, on the account the CLI is signed in to. With neither, it tries the API with
   an `ant auth login` profile. `@anthropic-ai/sdk` is an optional peer dependency. Each step is a `glitchless_check` custom event (`profile`, `step`,
   `input`, `screen`: still, moving or new screen, `label`) on the check's own board.
5. **Glitchless's side.** With a workspace key on Glitchless Cloud, the check finds the game by its name in the
   workspace or makes it (`POST /v1/agent/games`); on an open server, any service name with the development token. It
   reads back `/v1/query/playtest` for its sessions (waiting until each has ended, up to 7 minutes on Glitchless
   Cloud) and `/v1/query/findings`, saves the dashboard below (`PUT /v1/dashboard`), sets a screenshot of the game as
   the board's banner (`PUT /v1/brand/banner`) and, on Glitchless Cloud, makes a link to its check page with `bots:
   true`, pinned to the check's window, for 30 days (§3c). A server that answers without `bots` gets its link revoked,
   since it would show an empty board. A game on a public site checked against a server on the checker's own computer
   or network sends nothing (Chrome's Local Network Access keeps public pages from local addresses): the report says
   so and gives the bots' own numbers, and public games are checked against Glitchless Cloud.
6. **The dashboard.** Its first page, `check` ("Game check"), is the one the link shows: frames a second, the slowest
   1 in 20 frames, freezes a minute and errors; a `versions` panel by `$profile` (desktop and phone side by side);
   frame time; findings when there are any; the errors; what the bots did (a `table` of `glitchless_check`); and a
   levels panel. Then "Players · with Glitchless installed" and "How they play · with Glitchless" (players, session
   length, crash-free sessions, quits, retention, deaths, levels, the game's own events, modes by `$mode`, bug
   reports), whose notes name what the bots saw (its waves, its modes, the inputs it answered to), and the
   Performance, Errors and Sessions views.
7. **The report.** Markdown with players as the unit and the normal next to the number: a headline or three (an
   error, a phone that can't keep up, a long load, freezes with when they came, memory that climbs, missing files,
   else that it ran well), what the bots did, loading and play by profile, errors, what Glitchless installed would
   add, and the fine print: the numbers come from Glitchless's test machine (named), not the game's players, the
   phone is not a real phone, the check is private and its sessions are bots. Agent-facing numbers (sessions,
   findings' ids) come last. With it, three sentences for the game's maker with the link (`message.txt`), and
   `check.json`; all in `.glitchless/checks/<game>-<time>/` with the screenshots.

A check is private by default: its game, board and link are in the checker's workspace, and nothing ranks games.

## 6. Projects, keys and storage

A **project** is the tenancy boundary. The server resolves every request to one project through two
hooks passed to `createApp({ auth })` ([`server/src/auth.js`](../server/src/auth.js)):

| hook | called for | returns | refuses with |
| --- | --- | --- | --- |
| `resolveIngest(token, req)` | `POST /v1/intake?token=` | `{ projectId, keyId?, rps? }` | `AuthError(403)` |
| `intakeLimited(writer)` (optional) | the authenticated game's intake request hits its rate limit | records a recent limit for readers | a failure still returns HTTP 429 and `Retry-After` |
| `resolveReader(req)` | every other `/v1/` route but `/v1/health`, jam rooms' (§3j) and the `PUT` to an upload link (§3b, whose token is its credential) | `{ projectId, scopes, keyId?, rps?, share? }` (`read`: queries and live tail; `delete`: `DELETE /v1/data` and `DELETE /v1/report`; `dashboard`: save or reset a dashboard, its branding and backgrounds, and make upload links; `sourcemaps`: upload source maps). `rps` rate-limits the reader per `keyId`; `share: { service, page }` limits it to one board (§3c) | `AuthError(401 \| 403)` |
| `openLive(req, reader)` (optional) | `GET /v1/live`, once the reader is known | `null` (nothing held), `{ release(), maxMs? }` (release is called when the stream ends; with `maxMs` the stream ends itself then, and the browser opens the next), or `{ refused: { status, error, retryAfter?, reason? } }`: answered as `{ error, busy: true, reason? }` with `Retry-After` (`reason`: `yours`, this person or key has its share open already; `busy`, the server has no room). Glitchless Cloud holds a few streams a person and an instance on its intake instances; a dashboard tries a busy or dropped stream again by itself, and stops on a 401 or 403 | — |

Client tokens ship inside game builds, so they are write-only: a reader hook never accepts one. Intake
stamps `project_id` on every event and stores it under that project; queries, the live tail, the agent
activity feed and the query cache are all per project.

- **Open-source default** (`envAuth`): one project, `default`. `GLITCHLESS_CLIENT_TOKENS` (comma-separated,
  default `gl_pub_dev`) may write; `GLITCHLESS_API_KEY`, if set, is needed for everything else (header
  `x-glitchless-api-key` or `?api_key=`), and must differ from every client token. No API key means open reads.
- **Hosted**: a control plane implements the same hooks with hashed per-project keys and Auth0 sessions (directly, or through Cognito).
- **Rate limit**: a token bucket per ingest key, per server process, of `rps` requests/s with bursts of 2 s
  worth; 429 with `Retry-After` past it. A host's own batches sent in process (`handle.intake(token, payloads)`, the
  app `createApp` returns: Glitchless Cloud's own analytics, several sessions in one store write) have no rate limit
  and no batch claim, since nothing resends them over a network; it throws only when nothing was stored, so a caller
  that tries again never stores them twice. `GLITCHLESS_INGEST_RPS` sets the default (1000; 0 turns it off). The
  payload caps still apply: 1 MB per request, 500 events, 4000-character strings.

**Storage.** Every store method takes the `projectId`: `put`, `query`, `rollups`, `getMaps`, `reports`,
`getReport`, `deleteReport`, `putSourcemap`, `getSourcemap`, `sourcemaps`, `deleteSourcemaps`, `services`, `clear`
([`server/src/stores/file.js`](../server/src/stores/file.js) lists them), and optionally `cohorts` (the players first
seen on each day of a range, for retention): the file store keeps that first-seen index in memory over everything it
holds; a store without one counts players as new on their first day in the range (`first_seen: 'range'`). Optionally
`versionsFirstSeen(projectId, service)`: a Map of version → the `ts` of its earliest event (intake keeps a device's
clock within 7 days), the release order (§4) every version comparison uses. The file store keeps it in memory over
every line it has on disk; Glitchless Cloud keeps it per game in DynamoDB from the moment its index began (the
versions the game had then have no sighting). A store without it orders versions by number, or by the range. Optionally
`claimBatch(projectId, service, id)` and `releaseBatch(...)` keep repeats of a batch out (§2 `batch_id`): `claimBatch`
is true the first time an ID comes within 7 days and false after, across every server process the store serves (the
file store keeps the IDs in `batches.jsonl`; Glitchless Cloud makes one conditional write per batch), and intake
releases an ID whose events it failed to store, so the game's retry is taken. So a store's `put` throws only when
storing the batch again is harmless: what it can write twice first (Glitchless Cloud: maps and bug reports, keyed by
what they are), what keeps every copy last (Firehose), and nothing after that fails it (the services index is tried
again with the next batch). Glitchless Cloud can still keep a batch twice when Firehose takes part of it and fails, or
takes it and answers too late. A store without them keeps every copy.
Optionally `getBrand(projectId, service)`, `putBrand(…, brand)`, `getBrandImage(…, kind)` and `putBrandImage(…, kind,
bytes)` keep a game's branding (§3b): what it is in one item and each image's bytes in one of their own (the file
store: `brands.json` and `brand/<project>/<service>.<kind>`; Glitchless Cloud: items under `P#<project>#BRAND`, an
image at most 300 KB of a 400 KB item). A store without them answers `/v1/brand` with 501. Optionally `putMap(projectId,
map)` and `deleteMap(projectId, service, key)` keep uploaded backgrounds (§3b), next to the `map` events `put` keeps:
every map is stored under the sort key `places.js` `mapSortKey` gives (`<level>#<version>` as before, a zone's
`~zone~<zone>#<version>`, the whole game's `~all~#<version>`, an upload `#~upload` with no TTL), so a capture and an
upload of one place never replace each other. A store without them answers `PUT /v1/maps` with 501. Optionally
`legacyServices(projectId)` lists the names with capitals the project's dashboards, branding or uploaded backgrounds are
saved under (§2): the server moves each to its lowercase name the first time it reads the project, once a process, and
after a failure tries again no sooner than five minutes later (`server/src/legacy-services.js`). The file store lists
all three; Glitchless Cloud lists dashboards and branding, and finds backgrounds saved under a name nothing else is
under with a one-off scan of its table. The move's copy passes `{ onlyNew: true }` as the last argument of
`putDashboard`, `putBrand`, `putBrandImage` and `putMap`: the store writes nothing and answers `false` where the item is
there already, so a save that lands between the move's look and its copy is kept and the old one stays. DynamoDB and
the lake check it in the write (`attribute_not_exists`); the file store checks its own maps in one step, and writes a
brand image anyway (on a filesystem that ignores case, two spellings' images are one file). A store without it writes
as usual, and a save in that moment can be overwritten.

**Jam rooms** (§3j) have stores of their own, not the events store's: `rooms.store` keeps rooms (`claimRoom`, `getRoom`,
`putRoom`, `deleteRoom`, `rooms(owner)`, `allRooms`), their games (`games`, `getGame`, `putGame(code, game, {create})`,
`deleteGame`), votes (`putVote`, `votes`), survey answers (`putAnswers`, `answers`) and snapshots (`putSnapshot`,
`getSnapshot`, `snapshots(owner)`, `allSnapshots`, `deleteSnapshot`); the open-source server's is
`server/src/stores/rooms-file.js` (`<data>/rooms/`). `rooms.files` keeps games' files (§3j). Two optional auth hooks
go with them, `resolveOrganiser(req)` and `resolveVoter(req)`, and a reader may name its `person`.

Data written before projects existed (JSONL lines without `project_id`) is read as the `default` project, so no
migration is needed.

**Companion services** (A9). A game's servers are kept under `<service>.server`: intake files every `role: "server"` batch
there, and every store keys it like any service, so nothing new is stored or indexed. `services` lists it under its
game, and the queries that read servers (`overview`, `findings`, `board`, `servers`, `matches`) read it next to the game
with the same filters (never the players' property filters). Players now counts it apart (`servers_now`); Glitchless
Cloud's `auth.serversNow(projectId, companion)` hook counts it across every server instance, with each server's latest
players.

**Rollups.** Intake also folds every event into per-minute cells per (project, service, env, version, level, and zone
where the game sets one):
a merged frame-time sketch, event counts by type, frames, seconds, hitches, frozen frames, frame-budget
counts, and sums, counts and maxima of draw calls, render ms, triangles, geometries, heap and context gauges
([`server/src/rollups.js`](../server/src/rollups.js)). For custom events a cell keeps: `ev` (per name), `evv` (per
name, attribute and value, 400), `evs` and `evx` (sums per name, attribute and currency, and per other string or
boolean value, 400 each), `evb` (`[trues, events]` per name and boolean attribute, and per other string or boolean
value, 400), `evl`, `evlb` and `evlx` (counts, rates and sums per list element, 1,000 each) and `evq` (per name and
numeric attribute, a sketch of its values: log buckets at 5% relative accuracy for positive and negative values, a
zero count, the count, a fixed-point sum, the smallest and largest, and whether every value was whole; 32 a cell, the
rest counted in `evqc` per name, and that event's distribution says `partial`). `sv` (A9, a companion's cells): server windows, seconds, ticks, late ticks, windows over budget, a tick sketch at 2%,
players `[sum, windows]` and the most, CPU, memory (and its highest), round trips, networked objects (and the most),
windows per `budget_ms`. `net` (A8, only cells with network data): a round-trip sketch at 5%, seconds connected and with samples, seconds over
150 ms, loss and jitter `[sum, samples]`, throughput, windows per link and host windows, disconnects by reason and
reconnects. A counter (§2 `counts`) folds into
`ev`, `evv`, `evs`, `evx` and `evb` as its `n` events would, and `evk` counts the events that came from counters per
name. Each merges exactly in any order. `overview`, `performance`, `versions` and
`findings` take their frame-time and count sections from the stored minutes that lie fully inside the range,
and fold raw events for the partial minutes at each end. Without stored rollups (filters by session type or
ids, or ranges before `since`) they fold every raw event the same way. Sums are fixed-point, so both paths
give identical numbers in any arrival order. On the file store, session-level numbers (crash-free, rage quits,
players), device breakdowns, hitch context and findings evidence are folded from the raw range, into mergeable
forms (session states, §7) that a store can also keep precomputed.

The file store rebuilds rollups from its event files at startup.

Every answer carries `meta`: the range answered (`from`, `to`, `bucket_ms`), the filters, and from a store that
keeps day rollups (§7) `resolution: 'day'` for ranges of more than 31 days, `approximate` (the parts estimated
from sketches or samples), `note` (a view answered over less of the range), `cut` (a read of raw events that
stopped at the store's limit, §3), `partial` (drill-downs left out: they failed, or got no turn at a heavy read in
time, §3) and `retention_days` (the reader's plan, when the host has plans). An answer that ends more than a minute
before its window does (Glitchless Cloud adds events to its reads a few minutes after they arrive, §3) has `pending`:
`{from, minutes, players_now?}`, where it ends, how many minutes of the window aren't in it yet, and the game's players
now (not on a share link), and `note` says so in words. The file store answers to the window's end. An `events` answer
for a game with servers (A9) has `companion`, the service its servers' own events are read under.

## 6b. Deleting a game (Glitchless Cloud)

An Owner or Admin deletes a game in Settings → Game after typing its name again, or an agent does with
`glitchless_create_game`'s `delete` and the name repeated back (a workspace key with `delete_games`, §3g, whose person
is an Owner or Admin). It can't be undone. It's gone from Glitchless within the hour; backups, including old copies of
its files, keep it up to 30 more days.

An agent whose client can show a form (elicitation, §3g) asks the person too, before anything goes: "Delete <game> for
good?", with what goes, and a box to tick, "Yes, delete <game> and all its data" (`{ delete: boolean }`, unticked). Only
an accepted form with the box ticked deletes; a no, an unticked form or a closed question deletes nothing, and the
tool says which. It's asked every time the client can show forms, unless the key is known not to have `delete_games`
(Glitchless refuses that at once): a wrong name, or one two games share, is asked about and then refused by Glitchless.
The game's name in it comes from a fresh read of the workspace's games. The question's `requestState` is sealed (§3g)
for this game and the name as Glitchless compares it (any case, runs of spaces as one), and an answer counts once,
within 10 minutes. It's a step on top of
`delete_games`, never in its place. A client that answers every question with `cancel` (Claude Code run headless)
can't delete a game this way: the answer says nothing was deleted and tells the agent to send the person to Settings →
Game, linked (`<the game's dashboard>#/settings?tab=game`) on Glitchless Cloud, where they delete it themselves.

| Route | What |
| --- | --- |
| `DELETE /api/projects/{p}` | `{name}`, the game's name again (any case, spaces as typed) → `{deleted: {id, name}, done, me}`: `done` when everything was gone before the answer, `me` as `/api/me` answers it, on another game. 400 `CONFIRM_NAME` when the name is missing or another game's (the answer never says the game's name), 403 `FORBIDDEN` for a Developer or Viewer, 404 for a game the person can't reach or that is being deleted, 409 `CHANGED` when it was claimed or changed at that moment |
| `DELETE /v1/agent/games/{game}` | the same with a workspace key with `delete_games` (§3g) → `{deleted, done}`. 403 `SCOPE` for a key without it (the answer says where its person turns it on), 403 `FORBIDDEN` when its person is a Developer or Viewer. Two games can share a name, and an agent finds a game by name, so when another game in the workspace has this one's name it's 409 `SAME_NAME`, nothing deleted, with `games: [{id, name, created_at, has_data, last_seen}]` for each and the same in `error`; the agent asks the person which, and sends `{ name, id }` with that game's id (400 `CONFIRM_ID` for another id). Settings names the game it shows by its id, so it's never asked |

**At once**, in one transaction, conditional on the game being where it was: it leaves its workspace, so the plan has
room for another (Free's one game included); it is no longer found, so no session, workspace key, upload link or
agent route reaches it (404, or 403 on `/v1/`); every live key's lookup becomes a tombstone and every share and claim
link's lookup goes; the scheduled jobs stop visiting it (the alerts check, the store syncs). The server that deleted it
stops honouring its keys and links at once, the others within their caches (a minute for a client token, 15 s for the
rest). From then on intake answers its client token with 401 `this client token's game was deleted from Glitchless
Cloud on <date>, so nothing it sends is kept: …`, and a secret key with 401 too, for 90 days; then as any unknown token.
Every SDK drops a batch refused with 401, and the Roblox SDK stops sending.

**Then** everything stored for the game goes, in steps that stop when their time runs out and go on from where they
stopped: the request runs the first 10 seconds, and the alerts function's schedule (every 15 minutes) the rest, so a
game of any size finishes and an interrupted delete carries on. A pass deletes, in order:

1. which services the game has anything under (its registry, dashboards, branding, clear marks, source maps, bug
   report screenshots, links and store connections), kept with the delete, since the passes delete what names them;
2. its games in jam rooms (§3j), files and entries; an organiser's take-down record stays with its room, which goes a
   day after the jam;
3. its control-plane items: keys, links and when they were last used, exporters, alert settings, their state and log,
   known, resolved and tester marks, store connections with their sealed credentials, sync state and synced data,
   upload-link counts, players now, room plays and Glitchless's own once-only marks;
4. its events and everything built from them: summaries, daily rollups, the session index, first-seen indexes,
   versions, maps and backgrounds, bug reports and their screenshots, source maps, Parquet and session files,
   dashboards and branding. First every service is marked cleared for good (an arrival time past any, kept 17 days),
   so the compactor drops whatever raw data of the game arrives from then on.

A second pass, 20 minutes after the first one ends, catches what other servers had in flight (a batch taken before
their cache let the token go, a compactor run, a store sync); then the game's last record goes. So it's gone from
Glitchless within the hour. The alerts check and the deletes run side by side in the alerts function, each unable to
hold the other up; the deletes stop two minutes before its timeout, and the game touched longest ago goes first. A run
that stops part way (an S3 delete it was refused, a timeout) logs `[deletions] failed <game> …`, keeps the reason on
the delete, and the next run carries on.

**What stays.** The workspace's usage counters, the game's play sessions among them: billing history, and the
month's allowance, which deleting and making a game again mustn't reset (invoices are Stripe's). Glitchless's own
counts of what happened, which name no person, game or key. What expires by itself and can't be listed by game: the
per-session marks that keep a session from counting twice (3 days), batch IDs (7 days), upload links (minutes), the
keys' tombstones (90 days) and the clear marks (17 days), which hold hashes and the game's id, no player data. Raw
files, which the compactor skips, until their lifecycle ends them (3 days, and 14 for the few Firehose couldn't file by
game). Backups: the control table's point-in-time recovery and the lake table's (30 days), and the lake bucket's old
versions of its files (7 days: a file deleted there is hidden behind a marker until then). A dashboard session that last showed the game remembers its
id until it ends, and opens on another game.

Deleting a whole workspace on its own isn't offered yet; one goes with its account when no one else is in it (§6c).

## 6c. Closing an account (Glitchless Cloud)

A person closes their own account in Settings → Account, after typing its email again. Support does the same for a
request that comes by email, running the same code, with a dry run first. It can't be undone. The privacy policy
promises it within 30 days of asking; done here, it's at once, and its games' data is gone within the hour.

| Route | What |
| --- | --- |
| `GET /api/me/account` | what closing would do, changing nothing → `{email, name, createdAt, workspaces: [{id, name, role, fate, others, games: [{id, name, demo}], plan, paid, periodEnd, pays}], blocked: [{workspaceId, name, code, tab, message}], backupDays}`. `fate` is `delete` for a workspace no one else is in and `leave` for one with other members (`others`); `paid` when it has a live subscription, which the close cancels at once instead of at `periodEnd` when the workspace goes; `pays` (a paid workspace they'd leave) whether its Stripe Customer's email is theirs, null where the server has no Stripe; a blocker's `tab` is the workspace's Settings tab that fixes it (`members`, `billing`) |
| `DELETE /api/me/account` | `{email}`, the account's email again (any case) → `{deleted: {workspaces: [{name, games}], left, keys, cancelled: [{workspace, plan}], signIn, auth0}, backupDays, authenticated: false, logoutUrl?}`, and the session asking ends with it (its cookie cleared; `logoutUrl` ends the sign-in provider's too). `keys` counts the ones that still worked. `signIn` is `deleted` or `gone` for the Cognito users; `auth0` is one word for the Auth0 users (one for each Google or GitHub account the account signs in with or once added, §6d), the first of these that holds for any: `removing` when Auth0 couldn't delete one and the operator is doing it by hand, `deleted`, `gone`, `kept` when another of their accounts signs in with it; null with no Auth0 user to delete, or where the server has no Management API credentials (then Auth0 keeps them). 400 `CONFIRM_EMAIL` when the email is missing or another; 409 with a blocker's code (below) and nothing changed; 409 `CHANGED` when a team changed since the survey (someone joined, left or changed roles), a game was added at that moment, or the account's ways to sign in kept changing as the close began (look again, then try again: it carries on); 503 `SIGNIN_UNAVAILABLE` when Cognito can't be reached (nothing changed), or when Auth0 couldn't delete its user and the operator couldn't be told (everything else deleted; try again), both below; 404 `ACCOUNT_NOT_FOUND` |

**What stops it**, before anything changes, each a blocker in the answer: `LAST_OWNER`, the only Owner of a workspace
that has other members (they make someone else an Owner in its Members, or remove them); `PAYS_FOR_TEAM`, a paid
workspace they'd leave whose Stripe Customer's email is theirs, so their card pays its plan and once they're gone no
one could sign in as them to change it (another Owner changes its billing in Plan & billing first;
`BILLING_UNAVAILABLE` when Stripe can't be asked); and `PAID_PLAN`, where the server can't cancel it, a paid plan on a
workspace that would go (support's run has no Stripe keys, so support cancels the subscription in Stripe first, and
checks itself who pays for a team the person leaves). Their user in Cognito, when the account has a Cognito identity, is
looked up first too, so when it can't be reached the close answers 503 `SIGNIN_UNAVAILABLE` with nothing changed.

**What goes**, in steps that can each run again, so a close that stops part way leaves the person signed in to try
again (or support to finish it). The first two are taken under each team's lock, on the condition that the team is as
the survey read it, and run before anything of the person's own goes: someone who joined, left or changed roles since
stops the close there with 409 `CHANGED`.

1. each workspace that goes is locked: its pending invitations' links stop, so no one can join it while it goes;
2. each workspace they leave keeps everything but their membership (deleted, not marked removed: it holds their name
   and email), their name on a promo code they applied there, and the Roblox sign-ins they gave its games, which end
   (§3k);
3. every workspace key of a workspace that goes, and the person's own in the workspaces they left, with their lookups
   and when they were last used. An app's OAuth connection ends with its key, since every request checks the key;
4. a live subscription of a workspace that goes is cancelled in Stripe at once, with Stripe's defaults: no credit for
   the rest of the period (there'd be no invoice to take it from), no final invoice for overage not yet invoiced. One
   that started since the survey (Checkout finished in another tab) is cancelled as its workspace goes;
5. each game of a workspace that goes, through the game delete (§6b): it ends at once and its data goes within the hour;
6. each workspace that goes: everything under it but its usage counts, with its invitations' and keys' lookups, its
   Stripe customer's lookup and its place in the paid index; its profile and the person's membership last, together,
   on the condition that no one joined meanwhile (an invitation made after the lock), so a team that gained a member
   keeps its Owner;
7. a jam survey answer of theirs, which keeps their email when they said yes to being emailed about it, and the
   feedback their agents sent the Glitchless team (§3g): each report, found by its index under their user, then the
   index, before their sign-in goes (a close that runs out of time here leaves them signed in to run it again);
8. their queued emails, the token behind product news's unsubscribe link, their promo-code tries, every session (each
   is listed per person when it starts), their user at Auth0 (the sign-in, directly or behind Cognito, which keeps the
   Google, GitHub or password sign-in's email, name and account ID), then their user in Cognito, every sign-in identity
   naming them (the same Auth0 user seen through Cognito and directly is two, linked to one account), the row that finds
   them by a hash of their email (§6d), everything kept
   for them (what they told us about their game, email settings, the star card's state) and, last, their profile. The
   Auth0 users (one for each Google or GitHub account they sign in with, a removed way's too: §6d), each named by their
   Auth0 identity or by a Cognito user found before step 1, go through Auth0's Management API
   (an application allowed to delete users and nothing else), within 8 seconds, token included. When Auth0 can't be
   reached or refuses, the close still finishes, its answer says the sign-in record is being removed (`removing`), and
   the operator is emailed the Auth0 user to delete by hand; one Auth0 already has no record of is fine. When the
   operator can't be told either, the close stops just before the Cognito user, which may be the only place the Auth0
   user's ID is kept, and answers 503 `SIGNIN_UNAVAILABLE` with everything else deleted: trying again tries Auth0 again. Deleting the
   Auth0 user also ends that person's sign-in to any other application on the same Auth0 tenant (Glitchless's alone).
   An Auth0 user or Cognito user that another of their accounts signs in with (one made through Cognito, one through
   Auth0 directly; or a way they removed and then signed up with) is kept (`kept`), so that account can still sign in.

A subscription whose workspace has gone that is still live (Checkout finished after the close, in a tab left open) is
cancelled when its next event arrives, and the operator is emailed to see whether a refund is due; its events never
bring a billing record back.

A session whose account has gone is refused and deleted the next time it comes in, so a browser still signed in
can't bring any of it back. Servers stop honouring what's deleted within their caches (seconds; a minute for a game's
client token).

**What stays, and why.** The usage counts of the workspaces that go (play sessions by day and by game id, and what was
reported to Stripe's meter): billing history with no name in it, which expires after 400 days. While the server has no
Management API credentials, Auth0's user for the sign-in (its email, name and Google, GitHub or password account ID),
which support then deletes by hand. Stripe's Customer and its
invoices, which tax law keeps. Glitchless's own count of what developers do, sent under a code made from the user id
that names no one. A jam's snapshot (§3j), kept a year: the games published to it, by their titles and the maker names given with
them, though not who voted for which and no user ids. A jam room's entry for a game keeps the user ids of the people
who published it until the room goes (a day after the jam, 7 days for an online room); rooms and survey templates
belong to the organisers' workspaces, which are allow-listed (the Glitchless team's). In a workspace they leave, what they did there is the team's: games, keys and links they made, notes on findings,
an invitation the team sent them, with the name the team saw on them. What can't be found from the person and expires
by itself: their apps' OAuth tokens and codes (dead at once, gone within 30 days), sessions from before sessions were
listed per person (refused at once, gone within 30 days), the game delete's own tombstones and billing's per-session
marks (§6b). Support's run reads the whole table and removes those it finds, and anything else naming them is listed
for a person to decide on; a feedback report someone else's agent sent from a workspace that went is that person's, and
neither. That's its last step, after the account is gone, so before it closes anything it notes the IDs the step goes by
(the account's, its workspaces', keys' and games', and a hash of the email; no email or name). A run that was stopped is
finished by the same command, with a dry run first as ever; the note goes when the step ends, or by itself after 30 days.
It's never finished on an account that's open again, nor on a workspace that gained a member meanwhile. Backups: the control table's point-in-time recovery, the lake's and its bucket's old file
versions keep a copy up to 30 days (§6b).

**Never an agent's.** No workspace key, OAuth connection or MCP tool reaches it, and the dashboard registers no WebMCP
tool for it. Closing an account is a step for its person: an agent reads what players and strangers write (bug reports,
store reviews), which could talk it into deleting, and an account holds every workspace and the sign-in itself. Deleting
a game is an agent's only with its own `delete_games` scope (§3g); there is no such scope for an account.

## 6d. Ways to sign in (Glitchless Cloud)

An account can have more than one way to sign in, so someone whose account was made with Claude alone still gets in
when Claude sign-in is down or they lose that account (Anthropic's docs ask apps to plan for lost access). A way is one
Google, GitHub or Claude account (an allowed password account, or development's pretend accounts); the same Google
account seen through Cognito and through Auth0 directly is one way with two identities. An email never joins accounts
by itself: a way is added only by its person, signed in, through a fresh sign-in at its provider that their own session
started; or, for a new Claude sign-in, as they sign in to the account that has its email (below).

| Route | What |
| --- | --- |
| `GET /api/me/sign-ins` | → `{signIns: [{id, provider, email, addedAt, usable, current}], add: {googleOrGithub, claude, dev}}`. `id` is opaque (`first` for the way the account was made with, `si_…` for one added), never a subject; `provider` is `google`, `github`, `claude`, `password` or null (an old Cognito identity, shown as Google or GitHub); `email` is the one it had when added (the first way's, when the first other was added); `usable` whether a sign-in on this server can come back through it now (Claude's only once Claude sign-in is `on` for everyone, not in testing; a password only while this deploy allows it); `current` whether this session came in through it. `add.claude` is Claude sign-in's mode, and the dashboard offers it as it offers the sign-in button (`test`: only on a page opened with `?claude=1`) |
| `POST /api/me/sign-ins` | `{via: 'provider'}` (Google or GitHub, through the sign-in button's flow; Auth0 gets `prompt=login`, so the person picks the account) or `{via: 'claude'}` → `{url}`, the provider's page, and a login cookie. The attempt is single use, 10 minutes, and holds `{userId, session}`: the account and the hash of the session that asked. It comes back to the usual callbacks (`/api/auth/callback`, `/api/auth/claude/callback`, the addresses the providers know), which then add the way to that account and make no session, and send the browser to `#/settings?tab=account&signin=<outcome>` (with `?claude=1` while Claude is in testing, when Claude is what was added or the account already has it). Outcomes: `added`; `already` (it opens this account already); `taken` (it opens another account: nothing changes, nothing is moved or merged); `changed` (this browser is signed in to another account or session now: nothing added; signed out, it goes to the sign-in page instead); `cancelled`; `unavailable` (before the Auth0 link script's clean run, an Auth0 identity no row knows is no more added than it's made into an account); `limit` (8 ways, 40 identities kept); `failed` (also while the account is being closed). Development only: `{via: 'dev', email, provider}` adds a pretend account at once → `{outcome, signIns, add}`, or 409 `SIGNIN_TAKEN`. 503 `SIGNIN_UNAVAILABLE` where the provider isn't offered |
| `DELETE /api/me/sign-ins/:id` | → `{removed, ended, signIns, add}`. Its rows go, so it no longer opens the account (signing in with it later makes an account of its own, through Cognito too, though a Cognito account's ID comes from its first identity), and the person's other sessions that came in through it end (`ended`); the one asking stays. 409 `LAST_SIGNIN` unless another way that's `usable` stays; 409 `CHANGED` when the ways changed meanwhile (look again); 404 `SIGNIN_NOT_FOUND` |

**Kept.** Each identity's row names its way (`method`; none for the first), and a row written from another of the same
sign-in's rows (Cognito's from Auth0's, or the link script's) joins that row's way. The profile keeps each way's
provider, email and when it was added (`ways`), and in `links` every identity with a user at Auth0 or Cognito it has
had, removed ones too: removing a way leaves those users, and closing the account deletes them (§6c), unless another
account signs in with one by then. A removed Claude or development way has no user anywhere else, so nothing of it is
kept (when it was the one the account was made with, a staying way's identity becomes the profile's own). The profile's
`updatedAt` is its lock from its first write on (a new profile has none yet, and the lock is then that it still has
none). A way is added under the conditions that none of its rows exist yet and the profile is as read; removed in one
transaction with a check that a usable way's row stays, on the profile's lock, so two removals at once never leave
none. A sign-in's own write to the profile (its email and name, linked identities) is on the same condition, read again
when another write came first. Closing the account first marks the profile (`closing`), on its lock: no way is added
for the next 15 minutes, and the close reads the account's sign-ins from the marked profile, so a way added just before
is one it deletes too.

**A Claude sign-in whose email an account has.** Someone who signs in with Claude for the first time, with the verified
email of an account here, is offered that account before a new one is made (Anthropic's docs ask for this, so nobody
ends up with two). The sign-up page (`#/signup`; `GET /api/auth/claude/signup` → `{email, name, request, existing}`)
says the account is there, never which provider it uses, and offers **Sign in to add Claude** or a separate account.
It says the sign-up ran out only when that answers 404 `SIGNUP_EXPIRED`; when it can't be read for another reason (the
server, the connection), it says the page couldn't load and offers to try again, since the sign-up may still be there.

`POST /api/auth/claude/link` `{email}` (the one the page showed; 409 `SIGNUP_CHANGED` when another tab changed it, 404
`SIGNUP_EXPIRED`) → `{url}`: Google or GitHub's page, through the sign-in button's flow, with the attempt bound to the
Claude sign-in this browser holds. Back from it:

- Claude is added only when that sign-in's own verified email is the Claude one's: A to Z compared without case, no
  dots or `+tags` dropped, and never an email only wider lowercasing would make the same. The person is then signed in
  to their account, and goes on to the app's connect request (`#/connect?request=…&signin=<outcome>`), to the
  invitation they came for, or to `#/settings?tab=account&signin=<outcome>`. A connect request only the browser holds
  (an agent's `code`, or an app that sent no hint) is gone on to from there, with the outcome, whether or not they have
  a game.
- The held Claude sign-in is used once, by the sign-in that takes it, after its session is made: one that had run out,
  was replaced, or went to another tab first adds nothing.
- Outcomes: `added`, `already`, `taken` and `limit` as above; `other-email` (they chose an account with another email:
  signed in to it, nothing added); `expired` (the held Claude sign-in wasn't there to use: the same); `not-added` (it
  was, and couldn't be added: the same).
- No account is made on this path, nor one made again that closed meanwhile. A sign-in that opens none, a cancelled one
  or one that failed goes back to the sign-up page (`#/signup?link=no-account`, `cancelled` or `failed`), which still
  holds the Claude sign-in.

Accounts are found by a row under a hash of their email, written at each sign-in with a twin under the account (both or
neither, and only while the account has that email and isn't closing), moved when the email changes and deleted with the
account. It decides only whether the offer is shown, and is read against the account each time.

**The account's email** stays the last sign-in's, whichever way it came through, as before: invitations are matched
against it, and closing the account asks for it.

**Signing out** also ends that browser's Auth0 session (`logoutUrl`, which the dashboard goes to), whichever way it
signed in: someone in with Claude may have been to Google or GitHub through Auth0 earlier, and Auth0 would sign the next
person at the computer straight in as them. With no session there it comes straight back.

**Never an agent's**, like closing the account: no workspace key, OAuth connection, MCP or WebMCP tool reaches these
routes.

## 7. Other stores

`createApp({ store })` takes any store with the methods in §6, so a server can keep its events somewhere other than
files (a database, object storage). To check one, run the server's tests on it:
`GLITCHLESS_TEST_STORES=./my-stores.js npm test -w glitchless-server`
([`server/test/helpers/stores.js`](../server/test/helpers/stores.js) says what that module exports).

A store may keep precomputed state instead of raw events: session states and facts merge exactly, so a store that
keeps them per minute or hour answers as the raw events of the range would. One that keeps them per session type, and
each session's type as its whole life gives it (its latest `session_start`'s), answers a type filter the same way. For long ranges it may keep **daily
rollups** ([`server/src/daily.js`](../server/src/daily.js)), and then answers ranges of more than 31 days by day
(`meta.resolution: 'day'`), from the first day's midnight (`meta.from`) and to the range's end, a last day part way
through from its hours. A range the reader's plan cuts (from the oldest moment it keeps) starts at that day's
midnight too, so its first day can hold a few hours more than the plan keeps; a pinned share link's start isn't
rounded down (its first day is read from its hours), though links are at most 30 days:

- **Exact**: everything from cells and facts, session counts, rates, sums and averages, the level funnel's
  counts, custom events' sessions and values, the latest sessions and rage quits; rates and averages of events by
  attribute, list element, version and level, hours played and everything per hour played, distributions (within
  their sketches' 5%). A session counts on the day it started, with all its events.
- **From the day's sample of sessions** (named in `meta.approximate` as `event_occurrences` once sampled or
  weighted): what reads occurrences (§3b), such as a list that contains all of several values or a distribution by
  an attribute. Splits by a session split or a Steam fact say they need 31 days or less.
- **Exact while small, then estimated** (named in `meta.approximate`): distinct players (overall, per level, per
  event, per error) and error sessions (HyperLogLog past 128–512 per day), returning players and retention past
  31 days (a uniform sample of 512 players a day), medians of per-session values, levels' clear times and time in each zone (3 then 2
  significant digits past 512 values), ordered funnels (256 sessions a day, weighted), GPUs past the top 30 a day, difficulty hotspots past
  100 deaths per level a day.
- **Over the last 31 days of the range** (`meta.note`): heatmaps, which read raw rows, and recent hitches; a
  session-type filter too, when a day of the range was summed without types apart.

Glitchless Cloud runs its own store of this kind, with retention set by each workspace's plan; it is not part of
this repo.
