# Changelog

## 0.7.6

- A Windows, Mac or Linux user name with a space in it leaves error text whole. `C:\Users\Sam Smith\save.json` went out as `C:\Users\~ Smith\save.json`, with the surname still in it, and is now `C:\Users\~\save.json`. When nothing marks where the name ends ("C:\Users\Sam Smith is full"), up to 20 characters and the rest of the word they end in go, so a little more of the sentence can be cut than the name.

## 0.7.5

- WebGL builds in Safari on a Mac no longer count as low-tier GPUs. Safari names every Mac's GPU "Apple GPU", which says nothing about the chip, and the package read it as `low`, so Glitchless could blame weak hardware for a Mac that was simply paced at 30 fps. A GPU name that names no GPU, like "Apple GPU", is now `unknown`. Real names (an Intel UHD, a Mali, an Adreno) keep their tiers, and native builds are unchanged.
- A WebGL build opened from a file on disk sends `file:` as its page, not the file's path, which can hold the computer's user name. Pages served over http and https send their origin and path as before.

## 0.7.4

- WebGL builds say where they were played. `session_start.page` used to be null, so a Unity web game on itch.io counted under `(none)` in a board's `$site` and not as a browser play in the itch.io funnel. The jslib now reads the page's address as the browser SDK does, and `session_start.page` is `{url, referrer}`: the page's origin and path (`https://html-classic.itch.zone/html/15550123/index.html`) and the origin of the page that led there (`https://maker.itch.io`), or null when none did. Never the query string, a fragment or the whole referrer. Native builds still send `page: null`.

## 0.7.3

- WebGL builds work in a Reddit post (Devvit Web). There a game may fetch only its own app's `/api/` routes, so it sends to its app's server, which relays to Glitchless with the `glitchless/devvit` relay: `Intake = "/api/glitchless"`. The last batch as the page is hidden or goes is then sent by the page's own `fetch` with keepalive instead of `navigator.sendBeacon`, since only the page's fetches carry the app's token that Reddit's `/api/` routes need. Elsewhere nothing changes. See the docs' SPEC §5g.
- A bug report no longer waits for ever for its screenshot. The screenshot is read at the end of the frame, and in the Editor the end of a frame comes only while the Game view is drawn: in batch mode with a graphics device (PlayMode tests without `-nographics`) it never came, so `ReportBug` never answered, and the form stayed open and empty without pausing the game until it was closed. When the end of the frame doesn't come within 5 frames, the report goes, and the form opens, without a screenshot. Players' builds, and the Editor with its Game view showing, take it as before.

## 0.7.2

- Runs on Unity 6.0 LTS (6000.0) and later: the package's `unity` is `6000.0`, down from `6000.3`, so Package Manager installs it in a Unity 6.0 project. Nothing in it needed 6.1 or later, so the code is unchanged. On Unity 6.0 LTS (6000.0.85f2), as on 6.3 LTS, the EditMode and PlayMode tests pass, the Fetch! sample runs as a macOS player against a local server, and `CaptureMap` renders in the built-in pipeline, in URP 17.0's 2D and Universal renderers and in a WebGL build in Chromium.

## 0.7.1

- The package declares Unity's built-in UI module, which `CaptureMap` uses (`MapOptions.Exclude` turns off a world-space `Canvas` for its one render). Every new project has the module on, so 0.7.0 compiled there, but in a project with **Package Manager → Built-in → UI** off it failed with `CS1069: The type name 'Canvas' could not be found`. Installing 0.7.1 turns the module on. Nothing else changes.

## 0.7.0

- Heatmaps get a picture of the level under them. `Glitchless.CaptureMap(level, new Rect(0, 0, width, height))` for a 2D game or a side view, or `CaptureMap(level, bounds)` for a 3D level seen from above, takes the level's map as the browser SDK's `captureMap` does: an orthographic camera of its own renders exactly that area, and it goes as the same `map` event (`axis`, `bounds`, `size`, a JPEG of up to 60,000 characters), so the dashboard draws deaths and paths where they were. The work is spread over frames (the render, reading it back the next frame, then the JPEG), so no frame stalls, in WebGL builds too, and those frames stay out of the frame stats. Built-in pipeline and URP (2D and Universal renderers). `MapOptions.Exclude` leaves the player or a backdrop out. A level's map goes once per version from a device, only with positions on.

## 0.6.4

- The bug report form keeps what players type in a web build. A web build says the on-screen keyboard is supported on a desktop too, so the form opened it, and every frame copied its text, which stayed empty, over the note: letters typed on the real keyboard showed for a frame and vanished, and nobody could type a report. The on-screen keyboard now opens only on phones and tablets (`Application.isMobilePlatform`), and only what changes on it reaches the note, so a key from a real keyboard isn't undone. Nothing new is sent.
- WebGL builds say which browser players use. Every Unity web player used to be browser "Unity", OS "Web", so splitting a web game's players by browser showed one row. The package now has a small `.jslib` that asks the page, and `session_start.device` names the browser, its major version and the OS the way the browser SDK does (`Chrome`, `141`, `macOS`), with `mobile`, `dpr` and the screen from the page. A Unity web game and a Three.js game now split the same way. The Unity version moves to `session_start.engine` (`{name: "unity", version, renderer}`) in web builds. The user agent string is read in the browser and never sent. Each browser is read from its own name there, with its own version, though Edge and Opera also name Chrome and every browser on iPhone and iPad names Safari: Edge (on Android and iOS too), Opera and Firefox on iOS count as themselves, not as Chrome or Safari (the browser SDK used to read the first name and counted them wrong; it changed with this). Samsung Internet and other Chromium browsers are `Chrome`.
- WebGL builds send their last batch as the page goes. They used to send nothing then: other platforms wait up to 1.5 s for their last request, which can't work on the web's single thread, so the wait was skipped and the last batch was lost with the page (and Unity sends no quit as a tab closes). Now, when the page is hidden, what is waiting goes at once with `navigator.sendBeacon`, and the session goes on. When the page goes away, the session ends with reason `pagehide` (and a level in progress is abandoned with that reason), and the last batch goes the same way, as the browser SDK does. `ITransport` has a `Beacon` method with a default body, so a game's own transport still compiles; without one of its own, a web build's last batch is lost as before.

## 0.6.3

- Saving the offline outbox no longer holds up a frame. Every save ran on the main thread: 0.2 to 0.7 ms after each flush, and 3 to 4 ms with a full offline outbox (4,000 events), half of it turning the whole outbox into JSON again. Each batch is now turned into JSON once, and a thread-pool thread writes the file, one write at a time with the newest waiting. A flush now takes about 50 to 130 µs of the frame, and about 0.13 to 0.3 ms with 4,000 events waiting. Quitting and going to the background still write at once, since the OS may stop the game before the thread finishes, and a write still on its way can't undo turning Glitchless off. Nothing new is sent.
- The README has a "What it costs" section: what the SDK takes from each frame, measured with `unity/test/overhead.mjs`.

## 0.6.2

- A session cut in two by the outbox keeps its device and session type. In anonymous mode the next launch sends an earlier session's saved batches under a new session ID; when the session's first batch, with its `session_start`, had already gone, the rest arrived with none, and the server took it for a player's session with no device (Google Play's test phones counted as players). The outbox now also saves each waiting session's `session_start` (it holds no ID) and the next launch sends it first, marked `continued: true`, so it isn't counted again. Install and full mode save the session ID, so nothing changes there.

## 0.6.1

- The SDK's own warnings are no longer sent as the game's errors. With `CaptureWarnings` on, a warning the SDK logged itself (they start with `[glitchless]`, such as a `--glitchless-out` file it couldn't write, or a bug report callback that threw) came back through Unity's log and was sent as one of the game's errors. Nothing new is sent.

## 0.6.0

- The player's off switch. `Glitchless.SetEnabled(on)` is for a "Share performance data" toggle in the game's settings. Off saves the choice first, then stops Glitchless at once: nothing more is measured or sent (not even `GET /v1/health`), everything waiting is dropped, the outbox on the device included, and the session ends without a `session_end` or `level_abandon`. The bug report form doesn't open, `ReportBug` answers `(false, "off")`, and measuring says Glitchless is off. On starts a new session in the same launch, with the properties and groups still set; the level attempt that was going gets no outcome. A call that changes nothing does nothing, and every call is safe before `Init`.
- The choice is saved in `persistentDataPath/glitchless/enabled` (WebGL: PlayerPrefs `glitchless.enabled`) as `on` or `off`, in every privacy mode, once the game calls `SetEnabled`. The automatic start reads it before anything else, so a player who turned Glitchless off has nothing measured from the first frame, and an outbox an earlier launch left is deleted unread.
- `GlitchlessOptions.OptIn` (and **Opt In** on the Bootstrap): a device with no choice saved starts off until the game calls `SetEnabled(true)`, for a game that asks first. A saved choice wins over it.
- `Glitchless.Enabled` is false while the player has Glitchless off. `GlitchlessOptions.Enabled = false` and `--glitchless-off` still turn a build off whatever the player chose.

## 0.5.1

- Google Play's pre-launch test phones are `synthetic` again. They no longer set Android's `firebase.test.lab` setting (Starlift's pre-launch runs in October 2026 came without it): they are virtual phones that draw in software, so an Android device whose GPU is a software renderer (SwiftShader, llvmpipe) is a test phone too (`DeviceInfo.IsStoreTestDevice`). No phone a player holds draws in software. Nothing new is sent.

## 0.5.0

For multiplayer games and genres beyond the single-player level loop. Every new event needs a Glitchless server that knows it: an older one keeps the new fields and drops the new events, and the SDK sends counters and a server's sessions only to a server that says it takes them (`GET /v1/health`).

- `Glitchless.Count(name, what, n)` counts a stream (shots, kills, gold picked up) on the device and sends it as one `counts` event a frame window, instead of an event each time. Words and booleans make its group, numbers are added up. In a debug build, a name tracked more than 20 times a second gets a hint to count it instead.
- Properties: `Glitchless.SetProperty(key, value)`, `SetProperties(dict)` and `Properties` in the options say what holds for the session (mode, rank tier, class, server region). They go in `session_start` and, when they change, in one `props` event a window, in every privacy mode. Keys and values that would say who the player is are dropped (PRIVACY.md).
- Groups: `Glitchless.SetGroup("match" | "party", id)`, `SetGroup("run")` and `SetGroup(kind, null)` mark every event and window with the match, party or run. Match and party IDs are hashed with the service as the salt, the same way in every Glitchless SDK (`HashGroupIds = false` sends them as they are). A saved run resumes after a restart only in install and full mode.
- `Glitchless.LevelStart(level, attrs)`: what kind of attempt a level is (difficulty, party size, a build).
- `Glitchless.SetZone(name)`: where the player is in an open world, on every event and window.
- Network quality: with Netcode for GameObjects 2.x (Relay and Lobby included) or Mirror, found at run time with no dependency, frame windows carry `net` (round trip, jitter, whether through Relay, Wi-Fi or mobile data on phones) while connected, and disconnects are `disconnect` events with their reason; a level going ends as an abandon with reason `disconnect`, and a reconnect lets it go on. `Glitchless.NetSample`, `Disconnect` and `Reconnect` for any other library.
- Server mode: a Dedicated Server build, `--glitchless-server` or `Role = GlitchlessRole.Server` reports as the game's companion service (`role: "server"`) with `server_window` events (tick time, ticks late, tick rate reached, players, networked objects, players' ping, CPU, memory) instead of frame windows, and never as a player. `ServerRegion`, `MaxPlayers`, `SessionPerMatch` and `Glitchless.SetPlayers(n)`.
- `ITransport` has a `Get` for `/v1/health`: a game with its own transport adds it.

## 0.4.1

- TestFlight testers are not players. On iOS the SDK tells a TestFlight install from an App Store one, with no native plugin: Apple writes an App Store receipt (`StoreKit/receipt` in the data container) with every App Store install and none with a TestFlight one, and a development build carries `embedded.mobileprovision`. It only checks that the files are there. `session_start.device` says `distribution` (`app_store`, `testflight` or `development`), a TestFlight or development session is `tester` unless `SessionType` is set (findings and share links count `user` sessions only), and `Track()` adds `sandbox: true` to a purchase there (an event named `purchase`, or any with a `currency`), which boards count but never add into revenue.

## 0.4.0

- Needs Unity 6.3 LTS or later: Unity 2022.3 is no longer supported. Tested on Unity 6.3 LTS (6000.3.27f1) and Unity 6.5 (6000.5.9f1).
- Compiles on Unity 6.5, where `Scene.handle` is a `SceneHandle` that no longer converts to an int (0.3.0 didn't build there).
- Every batch carries a random `batch_id` (`b_` and 16 characters), made when the batch is cut and sent with every try of it, and saved with the batch in every privacy mode (it names the batch, not the session or the player). The server stores a batch once however often it arrives: after a timeout, a send cut short by going to the background or quitting (which sends the batch in flight again), or a launch that sends what the last one saved. Sending on the way out saves the outbox after each batch the server takes, and the answer to an aborted send is no longer taken for a later try of the same batch.
- `Glitchless.LevelAbandon(level)`: the player left the level before it ended (the menu, a restart). Never a fail. Going to the background (phones) or quitting with a level started and not yet completed, failed or abandoned sends one by itself, with that `reason`, before `session_end`, and a `LevelFail` or `LevelAbandon` for that level after the session has ended is dropped. Back from the background in the same session, the level carries on.
- A Glitchless call from an `OnDestroy` as the game quits no longer starts Glitchless again.
- Sessions on Firebase Test Lab devices (Google Play's pre-launch report; Android's `firebase.test.lab` setting, read on the device and not sent) are `synthetic` unless `SessionType` is set.
- Hitches that none of the other causes explain, with what the timing points measured adding up to less than max(16 ms, 40% of the frame), get the cause `gpu_or_os`: the GPU, presenting the frame or the OS.
- The `load` event is stamped with the first frame's time, not the first batch's, and says `first_launch` (the first launch of this game version on the device; `persistentDataPath/glitchless/launched` holds the version that last ran).
- The frame budget (`hz`, `budget_ms`) is read from the fast frames, as the browser SDK reads it: the 20th percentile, a first guess after 30 frames (the first windows no longer go out at 60 Hz on every screen), the answer at 120, then a look every 480 frames that only goes faster, and lowered when the OS reports a slower screen. A game at 40 fps on a 60 Hz screen was judged at 30 Hz; now at 60.
- Docs: `refresh_hz` is the screen's rate as the OS reports it, not the rate the game ran at; what each frame window field means (averages, maxima, totals, and counts as the window closed).

## 0.3.0

- `Privacy.Install`: anonymous mode plus the random `p_…` player ID saved on the device (`persistentDataPath/glitchless/player_id`, the one `Privacy.Full` uses; PlayerPrefs in WebGL builds, which now keep it in Full mode too) and sent as `player_id`, so the dashboard can count retention (D1, D7, D30). Device fields and positions are sent as in anonymous mode, and unsent batches keep their IDs. `Glitchless.ResetInstallId()` forgets the ID from the next launch, and Install ID on the Bootstrap turns the mode on. `session_start` says `privacy: "install"`. `Privacy.Full` keeps its value (1); `Install` is 2. The same as the Unreal plugin's install mode.
- `steam_deck` in the device fields (`true` on a Steam Deck: `SteamDeck=1`, Valve's Jupiter or Galileo board, or SteamOS; under Proton through Wine's `Z:` drive), with `gpu_tier` `low` and `os` `SteamOS` on a Deck running it, as the Unreal plugin sends them.
- Steam facts in the device fields when the game uses Steamworks.NET or Facepunch.Steamworks (found by reflection, read only once Steam is initialised): `steam_build`, `steam_branch` (`public` on the default branch), `steam_hardware` (`deck`, `machine`, `frame`, `none`), `proton`, `big_picture`, `steam_controller` (the first Steam Input controller's type), `family_shared`, `timed_trial`, `steam_language`. Never a Steam ID. With `Version` empty, a Steam build reports `steam-<build>` as its version. See PRIVACY.md.

## 0.2.0

- Bug reports from players: `Glitchless.ReportBug(note)`, `Glitchless.OpenBugReport()` and `BugReports = new BugReportOptions()` in the options for an F8 form (IMGUI, no EventSystem needed, Input Manager or Input System). A report carries the note, a screenshot shrunk to fit, where the player was, the last game events and frame windows, and goes on a request of its own with the outbox as fallback. The form pauses the game (`PauseGame`) and has `OnOpen` and `OnClose`.
- The package now depends on the built-in IMGUI, Image Conversion and Screen Capture modules.

## 0.1.0

The first release.

- Frame times from `Time.unscaledDeltaTime`, summed up per 5-second window in the frame-time sketch the browser and Godot SDKs use, with update, physics, render and GPU time per frame.
- Hitches with likely causes: garbage collection, shader compiles, scene loads, object bursts, long script, physics or render work, frozen frames.
- Uncaught exceptions, `Debug.LogError`, assertions and engine errors, grouped by fingerprint, with the game events before each.
- Scenes as levels, deaths, level completes and fails, game events, gauges and positions.
- Draw calls, SetPass calls, batches, triangles and memory from Unity's profiler counters; mesh, material, texture and object counts in development builds.
- Anonymous by default. Gzipped batches with retries, an offline outbox, and a last send when the app goes to the background or quits.
- `--glitchless-measure` for coding agents, and the Fetch! sample with planted bugs.
- Unity 2022.3 LTS and Unity 6.
