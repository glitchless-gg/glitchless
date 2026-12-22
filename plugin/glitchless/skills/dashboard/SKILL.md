---
name: dashboard
description: Build a game's own Glitchless dashboard. Work out what this game's developer wants to know, add the collectors for it (custom events with track(), levels, gauges, positions, game tools agents can call), check the data arrives, then design the game's dashboard (its pages, which are boards of panels and the built-in views it needs) with the glitchless_set_dashboard MCP tool. Use when the user asks for a dashboard, metrics, KPIs or analytics for their game, wants to track or count something, asks "how many players…", "which mode…", "does the paywall convert", or wants a different view of their game in Glitchless.
---

# Build a game's own dashboard

Every game needs different numbers. A mobile game cares whether players come back, which mode they pick and
whether the paywall turns into purchases; a puzzle game, how long a puzzle takes and how often hints are used; a
platformer or shooter, where players die and whether frames hold up in a fight. Glitchless doesn't guess: you
add the collectors this game needs, and design its dashboard from them: its own pages, in its own words. The
developer then sees it in Glitchless, and you can read the same data back over MCP to debug.

Before this skill, the game should already send data (the `instrument` skill). If it doesn't, do that first. The
Glitchless MCP server serves the `instrument`, `dashboard` and `triage` skills itself (each where the connection has
its tools), to an agent whose client loads skills from MCP servers (in Claude Code, `/glitchless:instrument` for a
server added as `glitchless`); without that, `glitchless_create_game` with the game's `engine` returns the instrument
skill's steps for it.

## 1. Find out what they want to know

Write down three to eight questions in the developer's words; ask if they haven't said, and read the game to suggest
some. Good questions are about decisions: "Which stage is too hard?", "Does the paywall convert?", "Does it stutter on
phones?", "Do new players finish their first round?". Leave out what nobody would act on.

## 2. Pick a collector for each question

| The question is about | Collector | Panel |
| --- | --- | --- |
| how often something happens, which option players choose | `track(name, attrs)` | `stat`, `series`, `breakdown` |
| the core loop: do players finish a round, run or delivery, and how often | one `track` each time a loop ends (`round_end`, `run_end`) | `stat` with `per: "$hours"` (loops per hour played), `first` (how long to the first) and `never` (sessions that never finished one) |
| how much: revenue, coins, seconds | a number in `track`'s attributes | `stat` or `breakdown` with `sum` |
| how many do it at all (conversion) | `track(name)` | `stat` with `per`: another event, or `"$players"` / `"$sessions"` |
| a sequence: the first-time experience (FTUE: tutorial → first win), shop → purchase | one `track` per step | `funnel` |
| difficulty through levels, stages, waves | `levelStart` / `levelComplete` / `levelFail` | `levels` |
| dying, and where | `death` (and `setPosition` for places) | `deaths`, `positions` |
| smoothness | automatic frame times, `setContext` gauges | `frame_time` (`by: "$level"` for a row per level), `stat: frame_p95` |
| crashes and errors | automatic, plus `error()` | `errors`, `stat: crash_free_pct` |
| who wins, match length | one event at each match's end, `won: true`, `duration_s` | `breakdown` with `rate: "won"`, `distribution` |
| whether players come back | install mode (ask the user first) | `retention` |
| who is playing: rank, class, mode | `setProperties` | `by: "$rank"` on most panels |
| an A/B test: two tutorials, two prices | the variant, picked once per player and saved with their settings, in `setProperties({ variant: 'b' })` | `breakdown` of the step's event `by: "$variant"` with `rate` (a flag such as `bought`: each variant's rate with its interval); `retention` `by: "$variant"` |
| lag and dedicated servers | the SDK's netcode and server mode | `net`, `servers` |

The calls, per engine:

| | Three.js or Phaser | Godot | Unity | Unreal (C++; the Blueprint nodes match) |
| --- | --- | --- | --- | --- |
| a game event | `glitchless.track('play', { mode: 'endless' })` | `Glitchless.track("play", "endless")` | `Glitchless.Track("play", "endless");` | `FGlitchless::Track(TEXT("play"), TEXT("endless"));` (Track Event (What)) |
| several attributes | `glitchless.track('buy', { step: 'done', item: 'full_game' })` | `Glitchless.track("buy", {"step": "done"})` | `Glitchless.Track("buy", new Dictionary<string, object> { ["step"] = "done" });` | `FGlitchless::Track(TEXT("buy"), TMap<FString, FString>{{TEXT("step"), TEXT("done")}});` (Track Event) |
| a purchase | `glitchless.track('purchase', { amount: 4.99, currency: 'USD', item: 'gems_500' })` | `Glitchless.track("purchase", {"amount": 4.99, "currency": "USD", "item": "gems_500"})` | `Glitchless.Track("purchase", new Dictionary<string, object> { ["amount"] = 4.99, ["currency"] = "USD", ["item"] = "gems_500" });` | `FGlitchless::Track(TEXT("purchase"), {{TEXT("currency"), TEXT("USD")}, {TEXT("item"), TEXT("gems_500")}}, {{TEXT("amount"), 4.99}});` (Track Event, `amount` in Numbers) |
| a level | `levelStart(id)`, `levelComplete(id, { score })`, `levelFail(id, { cause })`, `levelAbandon(id)` (left, not lost) | `level_start`, `level_complete`, `level_fail`, `level_abandon` | `LevelStart`, `LevelComplete`, `LevelFail`, `LevelAbandon` | `LevelStart`, `LevelComplete`, `LevelFail`, `LevelAbandon` (maps are levels on their own) |
| a gauge | `glitchless.setContext({ enemies })` | `Glitchless.set_context({"enemies": n})` | `Glitchless.SetContext("enemies", n)` | `FGlitchless::SetContext(TEXT("enemies"), N)` |

Rules that keep the numbers useful:

- One event name per moment, in the game's own words (`open`, `play`, `paywall`, `buy`), and keep names stable:
  renaming an event splits its history.
- Put the choice in an attribute, not the name: `play` with `mode: 'endless'`, not `play_endless`. Godot, Unity
  and Unreal turn one word into the attribute `what`.
- Attributes are strings, numbers, booleans or lists of them, at most 12 per event; strings are cut to 64
  characters. Keep their values to a small set (modes, places, outcomes): a value per player or per run makes a
  useless breakdown.
- Outcomes as booleans (`won: true`), amounts as numbers (`duration_s: 184`), what a match or run used as a list
  (`deck: [...]`, its first 16 count), and one event at the end of each match or run carrying all of them, not one
  per hit. What describes the player goes in bands (`level_band: '30-39'`), never exact levels or amounts.
- Track a moment, count a stream: `count()` for anything that happens many times a second (shots, hits, kills,
  gold); `track()` for a moment worth its own event (a match's end, a purchase).
- A property is what holds for the session (rank tier, class, region, mode, preset), set again each session: bands
  and words, never an ID, a name or an exact number (intake drops keys like `email` or `user_id` and values shaped
  like one). What changes from match to match (hero, deck, map) goes on the event or the level start instead.
- Never send anything that identifies a player: no names, emails, account ids or anything they typed.
- Purchases: one `purchase` event when the store confirms it (not when the button is tapped), with `amount` (a
  number, in the currency's units: 4.99, not 499), `currency` (the ISO code the store charged in) and `item`. A
  Roblox game sells for Robux: `currency: "ROBUX"` and the price in Robux (`amount: 99`); Robux are kept apart and
  never added to dollars. A game that also reports purchases that didn't go through sends them as the same event
  with a `result` (`"done"`, `"cancelled"`) and the amount on each, and its revenue panels read
  `"purchase:result=done"`. A number sent next to `currency` counts as money, so put other numbers (gems granted)
  on an event of their own. Never send receipts, order ids or payment details. Taps are other events (`buy` with
  `step`).

Add the calls where the moment happens in code, then run the game (or let the bots play it) and check with
`glitchless_events` that every event arrives with the attributes you expect.

## 3. Design the dashboard

A dashboard is the game's pages, at most 20, in the order its sidebar shows them; the first opens first. Each page is a
board, panels you choose, or a built-in view the game keeps: `events` (every event, breakdowns, funnels),
`performance` (frame time and hitches), `errors`, `players`, `heatmaps` (positions on a level, in a zone or anywhere), `sessions`
(each with its replay), `versions`, `live` (events as they arrive; `options.events` keeps only some), `reports`
(bug reports players sent, with screenshots), `matches` (a multiplayer game's matches, each opening a page with every
player's ping slot by slot and the server's ticks under it) and `servers` (a game whose dedicated servers run the SDK
in server mode: ticks by map and players connected, crashes, memory). Give the game the pages its developer would open, named in the game's
words, and drop the views it has no data for: no Heatmaps for a puzzle or mobile game, no Performance for a game
that sends no frame times, no reports page for a game that doesn't turn bug reports on.

Start from what is there: `glitchless_dashboard` returns the current pages (`spec`; an automatic dashboard until
someone saves one). Then call `glitchless_set_dashboard` with every page. Name the game with `service`, the service
its Glitchless init sends: without it the tool picks the game that sent data last, and saves nothing while no game
has sent any. A dashboard saved before data arrives lists each panel as "no data yet" until it does. On a board: a
row of stats, then the game's own events and funnels, then levels, then frame time and errors. In anonymous mode a
session is a session, never a player: say so rather than calling them players.
Title each panel with the question it answers. Each panel takes `size`: `s` (a quarter row, for stats), `m` (half) or `l` (full width); and a `note`,
one line on why it matters. People see the note behind the info icon next to the title, so put what they must see
in the title. Panels keep their order and pack under each other, so a short panel can sit next to a tall one.

| type | fields |
| --- | --- |
| `stat` | `metric` (sessions, players, crash_free_pct, frame_p95, avg_fps, errors, deaths, rage_quit_pct, players_now…) or `event`, with `per` (an event: a percentage; `$players`, `$sessions`, `$hours`), `sum`, `rate`, `avg`, or `of` with `quantile`; or `first` (an event: the median seconds from a session's start to it) or `never` (an event: the share of ended sessions that never sent it) |
| `series`, `breakdown` | `event`, `by` (an attribute, `$version`, `$level`, `$platform`, `$browser`, `$device_tier`, a property), `limit`, `sum`, `rate` |
| `distribution` | `event`, `of`, optional `by`, `unit` |
| `funnel` | `steps`: events in order, comma-separated |
| `levels` | `label`: what the game calls a level |
| `frame_time` | optional `by: "$level"` or `"$zone"` |
| `deaths`, `errors`, `events`, `findings` | none (`limit` for errors and findings) |
| `versions` | none: the board's stats, version by version |
| `table` | `event`, `columns`, `group_by`, `sort` |
| `retention`, `net`, `servers`, `positions`, `store_*` | only for a game that sends player IDs, plays online, runs servers, sends positions or has a store connected |

An event is written `name`, `name=value` or `name:key=value` (`purchase:result=done`). A dashboard's `currency` is
an ISO code or `"ROBUX"`.

For a game with heroes, decks or builds to balance, money, player properties, online play, or several platforms
and devices, read [references/genres.md](references/genres.md): the panels each of those asks for.

Every panel and the tables of the Events, Errors, Sessions, Players and Versions views have a CSV button, so a
developer can take any number to a spreadsheet: no export panel is needed.

Whole dashboards to start from, a mobile game, a competitive game, a battle royale, a puzzle game and a platformer,
are in [references/examples.md](references/examples.md). Take the shape, not the words: every page and panel uses
this game's own names.

**A game that reads its own board.** A `positions` panel is only counts per bin (`deaths: [[a, b, n], …]` on the
level's plane, `axis` xy or xz, `bounds`, `bin`, `total`, `truncated`), so it can go on a board shared with a link,
and the game itself can poll that link to draw everyone's deaths without a backend of its own: one board, one
positions panel per level (or zone), a share link, and the game fetches `https://api.glitchless.gg/v1/query/board?share=gl_share_…&days=30`
about once a minute, always the same URL (no `from` or `to`, no header). The answer is cached for a minute, so
every player can poll it. Fix `bin` in the panel so the dead stay where they fell as more arrive.

Saving checks every page and answers with each panel as it looks over the last week; a panel without data says
why ("No "buy" events in this window"), and `glitchless_dashboard` with `page` shows one board's numbers. Show the
developer, then change what they ask for: "split opens by version", "add the shop" is one more `track` call and one
more panel, "a page for the tutorial" one more board. People can rename, reorder, add and remove pages in the
dashboard too (Edit pages), so read the current pages before saving over them.

**A game that came from a game check.** `glitchless_playtest` with `check_url` plays a game with nothing installed
and designs its dashboard from what its bots saw: a "Game check" page first (its numbers come from Glitchless's
test machine, its sessions are bots), then pages titled "… with Glitchless installed" whose notes name the levels,
waves, modes and inputs the bots found. Once the game sends its own data, add the collectors those notes name
(`levelStart` for each wave or level the bots saw, a `mode` property for the modes, `track()` for the actions), drop
"with Glitchless installed" from the titles, rewrite the notes for players, and keep the Game check page last or
remove it: its link shows only the check's bot runs.

## 4. Use it to debug

The Versions view and `glitchless_compare_versions` compare every board's stats version by version, so a release is
judged on the numbers this game cares about. `glitchless_events`, `glitchless_triage` and the WebMCP tools find and
reproduce what looks wrong.

## Report

List the questions, the events and calls you added (file:line), and the dashboard's pages and panels, and say
which panels will fill in only once players or bots send that data.
