# Roblox

Part of the `instrument` skill. Apply its settings first (section 0 of [SKILL.md](../SKILL.md): the
intake URL and client token, privacy, bots, testers and the version), and finish with its last two
sections: the game's own metrics and dashboard, and the report.

The Glitchless SDK for Roblox (`roblox/` in the Glitchless repo; `~/.glitchless/roblox` if it's cloned there) is one
Luau ModuleScript, `Glitchless`, with a server half and a client half. Its README (`roblox/README.md`) has the whole
API; this is the order to wire it in.

How it works, because it shapes everything below: only server scripts can make HTTP requests on Roblox. So the
server sends everything: it keeps a session for each player (from joining to leaving) and one for itself, and each
player's client measures frames, stutters, errors and ping and hands them to the server over a RemoteEvent the module
makes. Calls from server scripts take the player first; calls from LocalScripts take no player.

## 1. Read the project

A Roblox game an agent can edit is usually files synced into Studio: a `default.project.json` (Rojo), often a
`wally.toml` (Wally packages in `ReplicatedStorage.Packages`), `aftman.toml` or `rokit.toml`, and `.luau` or `.lua`
files named `*.server.luau` (Scripts) and `*.client.luau` (LocalScripts). Note:

- where server code starts (ServerScriptService), where client code starts (StarterPlayerScripts, StarterGui,
  ReplicatedFirst), and where shared modules live (ReplicatedStorage);
- the game's rounds, races, stages or levels, and where each starts and ends (a round manager, checkpoints in an
  obby, a race finish line). On Roblox these are almost always in server scripts;
- deaths (`Humanoid.Died`, or the game's own health system), respawns, pickups, purchases (`MarketplaceService`
  `ProcessReceipt`, game passes, developer products);
- anything that creates many instances at once (projectiles, effects, map loading, Clone() in loops);
- any analytics the game already sends (`AnalyticsService`, `HttpService` calls, other SDKs).

An experience with several places (a lobby and a match, say) is one game in Glitchless: don't make a second. Install it
in every place with the same `service` and token, `properties = { place = "lobby" }` to tell them apart, and the same
`version`, since each place numbers its own publishes. A teleport starts a new session.

If the game only lives in Studio (a `.rbxl`, or no files at all), you can't edit its scripts as files: work through
Studio's own MCP server (below), which lets you do every step here yourself. If it can't be used (the user can't switch
it on, or you still can't connect), Studio's Script Sync brings the module in instead, with one line the user runs in
the command bar (section 2, "Studio only, without Studio's MCP server"). Beyond that, don't ask the user to insert files
or paste scripts.

### Studio's MCP server

Roblox Studio has an MCP server built in ([docs](https://create.roblox.com/docs/studio/mcp)): the user turns it on in
Assistant → … → Manage MCP Servers → **Enable Studio as MCP server**, and it is the stdio command
`/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP` on a Mac (`cmd.exe /c %LOCALAPPDATA%\Roblox\mcp.bat` on
Windows), or one switch for Claude Code, Codex, Cursor and others under Quick connect. Every tool takes a `studio_id`
from `list_roblox_studios` (it can be empty for a second while the server finds Studio: ask again). With it you can:

- read and write the open place's scripts (`script_read`, `script_grep`, `multi_edit` in Edit), or set any script's
  `Source` with `execute_luau` (`datamodel_type: "Edit"`), so a Studio-only game can be instrumented;
- play it: `start_stop_play` (`is_start: true`, then `false`), `get_studio_state` (the mode), and
  `get_console_output`, which during a play test holds that test's Output only (Glitchless's `[glitchless]` warnings
  are there), and keeps it after Stop;
- look inside a running test: `execute_luau` with `datamodel_type: "Server"` or `"Client"`. Don't send test events
  this way: a command that requires Glitchless gets its own copy of the module, which was never started. There
  `isEnabled()` is `true` and `track` and `flush` raise no error, but the calls only wait and nothing is sent. Put the
  test calls in a temporary `Script` in ServerScriptService, which shares the game's copy, and delete it after.

It reads and changes the user's open places: say what you will do before you do it. If its tools aren't among yours,
ask the user to switch it on (above) and to connect you under Quick connect, or add it to your own MCP settings as the
stdio command above (`claude mcp add roblox-studio -- /Applications/RobloxStudio.app/Contents/MacOS/StudioMCP` in
Claude Code on a Mac), then ask them to restart you if its tools still don't show.

## 2. Install

Put the module in ReplicatedStorage, the way the project manages code. Take the first of these that fits:

- **Wally** (a `wally.toml`): add `Glitchless = "glitchless-gg/glitchless@0.4.0"` under `[dependencies]` and run
  `wally install`: it takes the newest 0.4.x (`wally update` moves a project that has an older one). The module is then
  `ReplicatedStorage.Packages.Glitchless` (where the project maps `Packages`), so require that in the Script below.
  If `rojo serve` is running, stop it before `wally install` and start it again after, then reconnect
  Studio's Rojo plugin: `wally install` replaces the `Packages` folder, which can crash `rojo serve` (7.7.1 does) and
  leave the open place without its packages.
- **Rojo** (a `default.project.json` without a `wally.toml`): copy `~/.glitchless/roblox/src` into the
  project (for example `src/shared/Glitchless`) so it syncs to `ReplicatedStorage.Glitchless`. Keep the files as they
  are: `init.luau` makes the folder the module, and `GlitchlessClient.client.luau` must stay a LocalScript inside it.
- **Studio only, over Studio's MCP server**: one `execute_luau` call (`datamodel_type: "Edit"`). Studio fetches the module
  from Glitchless's public repo and installs it, so don't paste its files (about 227 KB) through your own calls:

  ```lua
  local http = game:GetService("HttpService")
  http.HttpEnabled = true
  local kit = "https://raw.githubusercontent.com/glitchless-gg/glitchless/<commit>/roblox/"
  return loadstring(http:GetAsync(kit .. "studio-install.luau"))()(kit, {
  	service = "<the game's name in Glitchless>",
  	clientToken = "<client token>",
  	intake = "<intake URL>", -- leave out for Glitchless Cloud
  })
  ```

  `<commit>` is the kit's own, all 40 characters: `git -C ~/.glitchless pull`, then `git -C ~/.glitchless rev-parse HEAD`.
  The call builds `ReplicatedStorage.Glitchless` (replacing an older copy), makes the server Script of section 3
  (`ServerScriptService.Glitchless`, unless a server Script there already calls `init`), turns on Allow HTTP Requests,
  and returns what it did; `Not installed: …` says what to fix. To update Glitchless later, make the same call with the
  new commit.
  - **Refused** (`domain raw.githubusercontent.com is not in the Assistant HTTP allowlist`): each published game has a
    list of the domains an agent may reach from Studio, and only the person can change it. Ask them to click **MCP** at
    the bottom right of Studio → **MCP Permissions** → turn on **Connect to the internet** and add
    `raw.githubusercontent.com` to its **HTTP domain allow list**, then make the call again. They can take it off once
    Glitchless is in: the list is for agents, and the game's own servers don't use it. Never change it yourself. If the
    place isn't on Roblox yet, the list can't be edited until they save it there (File → Save to Roblox).
  - **If they'd rather not**, write the module yourself from `~/.glitchless/roblox/src`, one `execute_luau` call a file,
    `init.luau` first: it is the ModuleScript `Glitchless` in ReplicatedStorage; `GlitchlessClient.client.luau` is a
    LocalScript inside it named `GlitchlessClient`; every other file is a ModuleScript inside it, named without `.luau`.
    Each call makes the instance where it's missing and sets its `Source` to the whole file as a Luau long string:
    `[==[`, a line end, the file, `]==]` (more `=` if the file holds `]==]`). Then check each one:
    `#game.ReplicatedStorage.Glitchless.Server.Source` (and the module's own) must be the file's size in bytes, with
    each line end counted as one. Write any that differ once more; if it still differs, go on, and let the play test
    (step 8) say whether the module loads.
- **Studio only, without Studio's MCP server**: Studio's Script Sync keeps a folder in the place in step with a folder
  on this computer (every `.luau` file there is a ModuleScript of the same text), and
  `~/.glitchless/roblox/studio-install.mjs` writes the SDK there with an installer the user runs once. It needs no
  plugin, and nothing from the Explorer's Insert from File, which newer Studios don't have.
  1. Make an empty folder for it on this computer (`glitchless-studio` in the game's folder, or
     `~/glitchless-studio/<game>`). Ask the user to make an empty Folder in ServerStorage (right-click ServerStorage →
     Insert Object → Folder) and sync it to that folder: right-click the Folder → Script Sync → Sync to… (Sync with
     Directory… in some Studios), choose the folder, Save. Wait until they say it's done.
  2. Run `node ~/.glitchless/roblox/studio-install.mjs <that folder> --service "<the game's name in Glitchless>"
     --token <client token>`, with `--intake <intake URL>` unless it's Glitchless Cloud. It writes each SDK file into
     `GlitchlessFiles` and the installer, `GlitchlessInstall.luau`, next to it, and prints one line.
  3. Give the user that line to paste into Studio's command bar (View → Command Bar), then press Enter:
     `local i = game:GetService("ServerStorage"):FindFirstChild("GlitchlessInstall", true) assert(i, "[glitchless] Not installed: no GlitchlessInstall in ServerStorage yet. Wait for Script Sync, then run the line again.") loadstring(i.Source)()(i)`.
     It checks that every file arrived whole, builds `ReplicatedStorage.Glitchless` (replacing an older copy),
     makes the server Script of section 3 (`ServerScriptService.Glitchless`, unless a server Script there already
     calls `init`), turns on Allow HTTP Requests, and says what it did in the Output window. Ask the user what it
     said: `Not installed: …` names what to fix (a file Script Sync hadn't brought in yet, or a Folder that isn't in
     ServerStorage), and the line can run again. Then they save the place (File → Save, or publish it).
  To update Glitchless later, `git -C ~/.glitchless pull`, run step 2 again, and ask for the line again. The synced
  Folder can stay (nothing in ServerStorage reaches players) or go: right-click it → Script Sync → Stop Sync, then
  Delete. Without Studio's MCP server you can't change the game's own scripts (sections 4 to 6) unless they're synced
  too: ask the user to sync the folders that hold them the same way, if those hold only scripts and folders (Roblox
  advises against syncing a folder that also holds models, parts or other instances, or scripts with attributes or
  tags). Otherwise tell the user the lines to add, and where.

Then turn on **Allow HTTP Requests**: without it nothing is sent. With Rojo, in the project file's tree, as the kit's
`roblox/place.project.json` does: `"HttpService": { "$properties": { "HttpEnabled": true } }`. Both Studio installs
above turn it on themselves; if you wrote the module file by file, `execute_luau` (`datamodel_type: "Edit"`) with
`game:GetService("HttpService").HttpEnabled = true`. It's kept once the user saves or publishes the place: tell them to. Only
when you can do none of these, ask them to turn it on (Game Settings → Security). A script in a published game can't.

## 3. Initialize

One server Script that runs when the server starts (ServerScriptService). Both Studio installs make it themselves; if you
wrote the module file by file, make it the same way, a `Script` with this as its `Source`:

```lua
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Glitchless = require(ReplicatedStorage.Glitchless) -- ReplicatedStorage.Packages.Glitchless with Wally

Glitchless.init({
	service = "<the game's name in Glitchless>",
	clientToken = "<client token>",
	intake = "<intake URL>", -- leave out for Glitchless Cloud (https://api.glitchless.gg)
	properties = { mode = "classic" }, -- optional: what holds for every session
})
```

- The client token goes in this server Script only. It never reaches players' devices.
- `http://localhost:7777` works while the user tests in Studio (Studio runs on their computer); a published game's
  servers can't reach it. For a published game use Glitchless Cloud or the user's own server's `https://` address.
- The version defaults to the place's published version (`game.PlaceVersion`), which changes with every publish. Pass
  `version` only if the game has its own version string, or several places.
- No client code is needed: `init` puts the module's `GlitchlessClient` LocalScript in StarterPlayerScripts. If the
  game already has its own client bootstrap and wants it there, pass `client = false` and call
  `require(ReplicatedStorage.Glitchless).init()` from a LocalScript.
- In Studio, sessions are marked `tester` and `env` is `dev`, so test plays stay out of player numbers. Nothing else
  marks bots: Roblox has none.
- Calls made before Glitchless starts wait for it: a LocalScript that runs before `GlitchlessClient`, a server Script
  that runs before the one calling `init`, a `PlayerAdded` handler that runs before Glitchless's. Don't poll
  `isEnabled()` before calling, and don't call `init()` from the game's LocalScripts to hurry it.
- Uncaught errors don't wait: they are reported once `GlitchlessClient` runs on a player's device, and from `init` on
  the server. A LocalScript can run first and fail unreported (a child indexed before it loaded: use `WaitForChild`).
  Where startup code can fail, `pcall` it, `warn` the error and pass it to `Glitchless.error(err)`
  (`Glitchless.server.error(err)` in a server Script), which does wait.
- To record what a player leaves with, make the calls in the game's `PlayerRemoving` handler before anything in it that
  waits (a DataStore save): the player's session ends as they leave, and later calls are dropped without a warning. Up
  to 0.4.0 (`Glitchless.VERSION`), also call `init` before the line that connects the game's handler, and check in a
  play test that the event arrives.

## 4. Levels, deaths and the game's own events

From server scripts, the player first:

```lua
Glitchless.levelStart(player, "desert_loop", { mode = "ranked", laps = 3 })
Glitchless.levelComplete(player, "desert_loop", { score = placement, durationS = raceTime })
Glitchless.levelFail(player, "desert_loop", { cause = "out_of_time" })
Glitchless.track(player, "boost_used", { kind = "nitro" })
Glitchless.count(player, "coin", { source = "track" }, amount) -- a stream: added up, sent once a window
Glitchless.setProperties(player, { car_class = "s", rank_band = "gold" })
```

From a LocalScript (UI, input, client-side effects), the same calls without the player:

```lua
Glitchless.track("settings_opened", { from = "pause" })
Glitchless.setContext({ effects = #workspace.Effects:GetChildren() }) -- gauges on this device's frame windows
```

- **Levels**: an obby's stages, a race, a round, a dungeon floor. Use the game's own names. A player who leaves
  mid-level gets a `level_abandon` by itself; never send a fail for leaving. When a player goes back to a lobby or menu
  after the outcome, call `Glitchless.clearLevel(player)`, so their time there isn't counted as the level's.
- **Deaths** are sent by themselves when a player's Humanoid dies. If the game knows why (lava, fell, an enemy), call
  `Glitchless.death(player, { cause = "lava" })` where it handles the death: the first such call turns the automatic
  ones off, so each death is sent once, with its cause.
- **Purchases**: in `ProcessReceipt`, after granting the item:
  `Glitchless.track(player, "purchase", { item = productName, amount = price, currency = "ROBUX" })`, the price in
  Robux. Boards keep Robux apart from dollars (the dashboard's `currency: "ROBUX"`), and a panel can add an estimate in
  dollars at Roblox's DevEx rate. A purchase that didn't go through can be the same event with `result = "cancelled"`
  (and `result = "done"` on the ones that did); never send the receipt or purchase ID.
- **The server's own session** (the map it runs, its rounds): `Glitchless.server.levelStart(mapName)`,
  `Glitchless.server.track("round_started", { players = #Players:GetPlayers() })`.
- Never put a player's name, display name or user ID in an event, a level name or a property. The server scrubs
  the ones it can see, but a name it doesn't know (a friend who isn't in the server) would go through.

## 5. Multiplayer: matches and the server

Every Roblox game is multiplayer, and Glitchless measures the server (its frame rate, late frames, players, memory,
data rates, errors) and each player's ping by itself. Until the game sets a match of its own, everyone in a server and
the server share one match: the server. A game with rounds or races inside one server sets each as the match, on the
server and on every player in it, with the same ID:

```lua
local roundId = HttpService:GenerateGUID(false)
Glitchless.server.setGroup("match", roundId, { mode = "ranked" })
for _, player in Players:GetPlayers() do
	Glitchless.setGroup(player, "match", roundId)
end
-- when the round ends
Glitchless.server.endGroup("match")
for _, player in Players:GetPlayers() do
	Glitchless.endGroup(player, "match")
end
```

Parties (players who queued together) use `"party"`. IDs are hashed before they're sent.

### Extras for hangouts and hubs

Four more things the server reads by itself once `init` turns them on, each off by default. Ask the user which fit,
and turn on those:

| Option | Turn it on when | What arrives |
| --- | --- | --- |
| `prompts = true` | the game uses ProximityPrompts (doors, shops, NPCs, machines) | `prompt` counts by `action` and `object` (the prompt's ActionText and ObjectText) |
| `seats = true` | players sit (sofas, cars, rides, arcade cabinets) | `sit` counts by `seat` (the seat's or its model's name) and `vehicle` |
| `joinedWithFriend = true` | it's social: do players who follow a friend in stay longer? | the session property `joined_with_friend`, to split anything by |
| `friendsInServer = true` | the same, while they play | the gauge `friends_in_server` on every frame window |

They replace hand-written `count` calls for prompts and seats: don't add both. Name prompts' ActionText and
ObjectText, and seats' models, in words a board can show ("Open", "Starter Pack"; "Sofa", "Kart").

A tampered client can make any call a LocalScript can, for its own session only. If the game reports its levels, deaths
and purchases from server scripts (it should, where the server decides them), add `clientCalls = false` to `init`, or a
list of the calls LocalScripts do make (`clientCalls = { "track", "setZone" }`); frames, stutters and script errors are
still measured.

Glitchless uses up to 100 of a server's 500 HTTP requests a minute (`requestsPerMinute`). If the game makes many
HTTP requests of its own, lower it; with many players, each one's batches simply come less often.

## 6. The player's off switch

If the game has a settings menu, add a "Share performance data" toggle. From the LocalScript that runs the menu:

```lua
toggle.Activated:Connect(function()
	local on = not Glitchless.isEnabled()
	Glitchless.setEnabled(on)
	-- show `on` in the toggle
end)
```

Glitchless keeps the choice in the game's DataStore (`Glitchless` store, key `u<UserId>`) and reads it when the player
joins, so it holds on every server. Tell the user: in Studio this needs Enable Studio Access to API Services and a
published place, and the key is the player's data under Roblox's erasure requests (delete it with the rest). With
`optIn = true` in `init`, nothing is sent for a player until the game calls `Glitchless.setEnabled(player, true)`
(after asking them).

## 7. Privacy

The Roblox SDK is anonymous only: there is no install or full mode, so it can't count returning players. Every session
has a random ID, and no user ID, name or display name is sent: Roblox's rules protect them. `roblox/PRIVACY.md` has what Roblox's policies say, every
field sent, and a paragraph for the game's privacy notice. If the game sets properties, the notice needs the
properties line.

### Roblox's own numbers: retention, Robux, crash rate

Roblox counts players by account, so its retention, daily active and new users, Robux and the Roblox app's crash rate
and frame rate are the ones to use. There are two ways to them.

**On the dashboard (Glitchless Cloud): Connect with Roblox.** The user opens Settings → Integrations → Roblox, clicks
**Connect with Roblox**, signs in on Roblox's own page and picks this experience, along with those of any other games
they've connected: each time, the new picks replace the old ones. Only they can, as an Owner or Admin of the workspace
whose Roblox account can open the experience's analytics. From then on Glitchless reads these numbers once a day, and only
reads: they join the game's Roblox page, with a Revenue page in Robux, and you read them with `glitchless_store`
(`show: "vitals"`, `store: "roblox"`) and `glitchless_revenue` (`source: "roblox"`). Tell the user about it once the game
is published. With the experience's roblox.com address or universe ID instead, and no sign-in, the page keeps only what
anyone can see: players now, thumbs up and down, favorites and visits.

**Right now, or without Glitchless Cloud: Studio's MCP server**, with a published place of the game open in
Studio: `open_cloud_invoke` with `method: "POST"`, `scopes: ["universe.analytics:read"]` and `endpoint:
"/analytics-query-api/v1/universes/<universe ID>/metrics"`. Its body is JSON, with times in UTC and the end not
included:

```json
{ "metric": "ForwardD1Retention", "granularity": "OneDay", "startTime": "2026-12-01T00:00:00Z", "endTime": "2026-12-14T00:00:00Z" }
```

Others are `ForwardD7Retention`, `ForwardD30Retention`, `DailyActiveUsers`, `DailyRevenue` (Robux), `ClientCrashRate15m`
and `ClientFpsP50`; `"breakdown": ["PlaceVersion"]` splits the last two by the place version the Glitchless SDK sends, so
the two can be read side by side (Roblox keeps those 28 days). That breakdown needs the place it's about too, or Roblox
refuses it: `"filter": [{ "dimension": "Place", "values": ["<place ID>"], "operation": "In" }]`. An answer with `done: false` has a `path` to ask for with
`GET` under `/analytics-query-api/`. If Studio says the permission isn't granted, the user clicks **MCP** in
Studio's bottom-right corner and turns on **Look at your game** in the **MCP Permissions** tab (with it on already, they
save it again); only they can. Without Studio, the Creator Dashboard has the same charts. Never ask for an Open Cloud
API key or take one: Roblox's policy is that apps don't request API keys from its users.

### Bug reports and positions

There are no in-game bug reports on Roblox yet: a script can't capture the screen, and a note a player types would be
their own words sent off Roblox. If the setup asks whether players should send bug reports, don't offer them: tell the
user Roblox doesn't have them yet, and that errors still arrive with their script and line.

Positions are off. With `positions = true` in `init`, the server samples each player's character position for
heatmaps and puts deaths on the map; ask the user first. The extras (section 5) are counts and true/false only; with
`friendsInServer` or `joinedWithFriend`, the privacy notice gets the friends line in `roblox/PRIVACY.md`.

### A map under the heatmap

With positions on, give the heatmap a map. The server draws one itself, from the place's parts, one ray down per
pixel; call it once the place is built, from a server Script:

```lua
task.spawn(Glitchless.captureMap)                                                -- the whole place
task.spawn(Glitchless.captureMap, { zone = "hall", area = workspace.Zones.Hall })  -- a zone, by its volume
task.spawn(Glitchless.captureMap, { level = "obby_1", area = workspace.Obby1 })    -- a level, by its folder
```

Its map is the parts' colours, lit and outlined (no textures or decals). For a picture that looks like the game,
take one in Studio with Studio's MCP server: `execute_luau` (`datamodel_type: "Edit"`) with
`return require(game.ReplicatedStorage.Glitchless).mapBounds(workspace.Zones.Hall)` for the rectangle on x and z,
then `screen_capture` with `camera_position` high above its centre and `look_at_position` straight below. The
picture's top edge is the smallest z, its left edge the smallest x. Hand it and the bounds to the game's map upload.

## 8. Check that it works

1. In Studio, press Play (Test → Start Test Session → Test) with the intake set (`http://localhost:7777` for a local
   server), play for half a minute, then Stop. Stop closes the server, which sends everything. With Studio's MCP
   server, do it yourself: `start_stop_play` with `is_start: true`, wait, then `false`. Without it, ask the user to,
   and to tell you any `[glitchless]` lines the Output window shows.
2. The Output window shows `[glitchless]` warnings if something is off (HTTP requests off, a token refused, a
   property dropped). One about DataStore in an unpublished place is expected. Read it for the game's own errors too
   (`get_console_output`): one from before Glitchless started (section 3) shows only there, so no errors in Glitchless
   doesn't prove a clean start.
3. Call `glitchless_list_games`: the game is listed, with its server under it (`<game>.server`). Then
   `glitchless_triage` (game set) shows the sessions, `glitchless_servers` the server's frames, and
   `glitchless_session` one player's frame windows, level and errors. On Glitchless Cloud a play test shows in these
   reads a few minutes after Stop: an answer whose last minutes aren't in yet says so in its note, with the players
   who sent events in the last two minutes. If it does, wait a few minutes and read again rather than changing the
   setup. What the server tracks itself (`Glitchless.server.track`) is the server's: read it with `glitchless_events`
   and service `"<game>.server"`.

## 9. Playtests

`glitchless_playtest` with `engine: "roblox"` plays the place open in Studio before and after a change and compares the
two, over Studio's MCP server (it must be on; with several Studios open, pass `studio`, part of the place's name). The
game needs an autoplay mode it turns on from Workspace attributes, which the playtest sets before each play test and
puts back after (by default `autoplay = true` with `seed = 7`, then `seed = 21`):

```lua
-- In the server Script that calls Glitchless.init:
local autoplay = workspace:GetAttribute("autoplay")
Glitchless.init({
	-- …the options above, and:
	sessionType = if autoplay then "synthetic" else nil, -- a bot's sessions stay out of player numbers
})
if autoplay then
	local rng = Random.new(workspace:GetAttribute("seed") or 1) -- the same seed plays the same way
	-- drive each player's character (Humanoid:MoveTo, the game's own actions), Glitchless.levelStart as it goes,
	-- and when the run is over:
	workspace:SetAttribute("GlitchlessPlaytestDone", true)
end
```

A play test ends when `GlitchlessPlaytestDone` is true, or after 90 seconds (a scenario's `max_s`). The playtest reads
the run back from the Glitchless server the MCP server reads, so the game's intake must be that server. Without
Allow HTTP Requests, or with Studio in a play test already, it stops and says so. `roblox/demo/server.server.luau`
in the Glitchless repo does this.

To play on a phone, tablet or console, give a scenario a `device` from Studio's Device Simulator, by the name Studio
shows, in `glitchless.playtest.json` (glitchless-playtest 0.6.5 on):

```json
{
  "engine": "roblox",
  "scenarios": [
    { "name": "computer", "device": "default", "params": { "autoplay": true, "seed": 7 } },
    { "name": "phone", "device": "iPhone 16", "params": { "autoplay": true, "seed": 7 } }
  ]
}
```

It changes the screen and the input, not the speed: frame times are still this computer's.

Glitchless Cloud has a play test's data 3 to 5 minutes after it played, however short. When the tool answers that the run
is still going, call it again with only `wait: true` until the result comes, and don't start the play test again.

The hosted Glitchless server (api.glitchless.gg) has no `glitchless_playtest`, since it can't drive Studio on this
computer. There, run the playtest's command line in a shell:
`npx -y glitchless-playtest --engine roblox --server https://api.glitchless.gg --save baseline` before the change, and
the same without `--save baseline` after (add `--studio "<part of the place's name>"` with several Studios open). It
exits 1 on a regression, and takes its scenarios from `glitchless.playtest.json` if the project has one. It reads the
play tests back from Glitchless Cloud with the workspace key `npx -y glitchless-mcp login` saves, and finds the game by
the service in its `Glitchless.init`. If `npx -y glitchless-mcp whoami` says this computer isn't signed in, run
`npx -y glitchless-mcp login` first. It prints a link and a code at once and waits for the user to approve them in the
browser, so run it in the background if the shell times out, and give the user the link.

A published game's first sessions arrive once real players join a server running the new version. Each publish is a
new place version (`game.PlaceVersion`), which the SDK sends as the game's version, so `glitchless_compare_versions`
and Roblox's own vitals line up version by version.
