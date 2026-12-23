# glitchless-mcp

The [Glitchless](https://github.com/glitchless-gg/glitchless) MCP server. Coding agents can build a game. They
don't know how anyone plays it. Glitchless tells them. Any coding agent (Claude Code, Codex, Cursor or another MCP
client) reads how players play your game, from a Glitchless server: where they stop and where they die, the game's
own events (modes, purchases), ranked findings on stutter, errors and crashes, multiplayer lag and version
comparisons, and on Glitchless Cloud what store reviews say and what the game earns. It can also run playtest bots
before and after a change, to check a fix.

It's a stdio server. Run it with `npx`, no install needed:

```bash
npx -y glitchless-mcp
```

Apps that connect to a URL instead of starting a process (claude.ai, ChatGPT, Claude Code's HTTP servers) use
Glitchless Cloud's hosted copy at `https://api.glitchless.gg/mcp` and sign in with OAuth: see
[Glitchless by URL](../../docs/remote-mcp.md). It has the same tools, less the ones that act on your own computer.

## Sign in to a workspace (Glitchless Cloud)

```bash
npx -y glitchless-mcp login
```

It prints a link and a code; you approve the code in the Glitchless dashboard, and it saves a workspace key in
`~/.config/glitchless/credentials.json` (readable only by you). From then on the server reaches every game in that
workspace: `glitchless_list_games` lists them, `glitchless_create_game` makes one and returns its client token, and
every tool takes `game` (a name or id). A call that names none reads the game the last call named, else
`GLITCHLESS_GAME`, else your only game (the demo game when it's the only one); over HTTP (`serve`, or the hosted server) no call's game is kept for the
next, so with two or more games and no `GLITCHLESS_GAME` each call names one. A rename or a delete always names its game. The key acts as you, with your role in the workspace, and never touches
billing or people. It deletes data only if you ticked "Delete games and their data, for good" when approving it, and
then only a whole game, with its name repeated back. `npx -y glitchless-mcp whoami` shows where you're signed in, `logout` deletes the saved
key, and Settings → Keys & access in the dashboard lists and revokes keys. An agent can also sign in from inside a
chat with the `glitchless_sign_in` tool: it shows the link and code, and the running server switches over once you
approve. In an agent that can open links for you (Claude Code does), it opens the approve page itself and waits for
you to approve it. The saved key is only ever sent to the server it was saved for: point `GLITCHLESS_URL` at another one (a
meetup's own box) and the MCP server connects without it, so set `GLITCHLESS_API_KEY` if that server has a key.

## Serve it over HTTP yourself

```bash
npx -y glitchless-mcp serve [--port 3001] [--host 127.0.0.1]
```

The tools that work from a server (all but sign-in, playtests and the Steam Deck) at `http://127.0.0.1:3001/mcp`, over
Streamable HTTP, for clients of the 2026-07-28 protocol and older ones alike. It reads with the same settings as the
stdio server (below), for a self-hosted server or a signed-in workspace. It answers this computer only, and checks
`Host` and `Origin` so web pages can't reach it; to listen on another address, set `GLITCHLESS_MCP_TOKEN` and have
clients send it as `Authorization: Bearer`.

## Settings

| Variable | What |
| --- | --- |
| `GLITCHLESS_URL` | Your Glitchless server. Default: the signed-in workspace's, else `http://localhost:7777`. A saved sign-in goes only to the server it was saved for |
| `GLITCHLESS_API_KEY` | A key, if the server needs one: a workspace key (`gl_ws_…`) for every game, or a secret key (`gl_sk_…`) for one. Overrides a sign-in. Keep it out of git and out of the game |
| `GLITCHLESS_GAME` | With a workspace key, the game to use when a call doesn't name one. Optional |
| `GLITCHLESS_SERVICE` | The service to use when a call doesn't name one. Optional |

## Add it to your agent

Claude Code:

```bash
claude mcp add glitchless -e GLITCHLESS_URL=http://localhost:7777 -e GLITCHLESS_API_KEY=gl_sk_… -- npx -y glitchless-mcp
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.glitchless]
command = "npx"
args = ["-y", "glitchless-mcp"]
env = { GLITCHLESS_URL = "http://localhost:7777", GLITCHLESS_API_KEY = "gl_sk_…" }
```

Cursor, in `.cursor/mcp.json` (add the file to `.gitignore` if it holds the key):

```json
{
  "mcpServers": {
    "glitchless": {
      "command": "npx",
      "args": ["-y", "glitchless-mcp"],
      "env": { "GLITCHLESS_URL": "http://localhost:7777", "GLITCHLESS_API_KEY": "gl_sk_…" }
    }
  }
}
```

Any other MCP client: the command is `npx`, the arguments are `-y glitchless-mcp`, and the settings
above go in its environment.

## Tools

| Tool | What it answers |
| --- | --- |
| `glitchless_list_games` | Which games report to the server, with their versions and environments; signed in to a workspace, every game in it with its client token |
| `glitchless_sign_in` | Connect to a Glitchless Cloud workspace: a link and a code for the person to approve |
| `glitchless_create_game` | A new game in the workspace, with its client token and intake URL (a name already there returns that game); with `engine`, or `files` (what's in the game's folder), also the steps that add Glitchless to the game's code for its engine, for a new game (`name`) or one already there (`game`): the instrument skill, for an agent without it; `demo: true` makes the demo game (a week of read-only sample play, with no client token); `rename` (with `game`) renames one instead, its client token, service and data unchanged; `delete` (with `game`, and the game's name again) deletes it and everything Glitchless keeps for it, for good: a key with `delete_games` (off unless an Owner or Admin ticked it), and when two games share the name, `game` is its id; the client token is refused from then on |
| `glitchless_share_links` | A read-only link to one board page, for a dev log, Discord or a game's "Live stats" link (`page`), or with `claim: true` a claim link that hands a game the team made to its creator, who moves it into their own workspace; lists them, and revokes one (`revoke`) |
| `glitchless_triage` | The headline numbers (sessions, players, crash-free sessions, frame time, rage quits), then ranked findings: stutter per level and what it correlates with, leaks, top errors, difficulty spikes. Start here |
| `glitchless_mark_known` | Mark a finding the game's owner accepts as known, so the weekly summary stops listing it (triage shows it last, with the note); with `player` or `session` instead, the team's own play, read as testers in every tool; `clear: true` removes the mark |
| `glitchless_resolve_error` | Resolve an error issue the game's owner fixed or accepts: hidden from the Errors page, triage and the weekly summary until it fires again in a newer version (`any_version`: any); `clear: true` unresolves it |
| `glitchless_alerts` | A game's alerts: where they go, which rules are on, the weekly summary, the env, and the last sends |
| `glitchless_set_alerts` | Turn alert rules, the weekly summary and email on or off, set the env, remove the webhook and send a test (a webhook URL is added in Settings → Alerts) |
| `glitchless_performance` | Frame time per level, with draw calls, geometry counts and game gauges |
| `glitchless_get_error` | One error issue, with its stack and the gameplay before it |
| `glitchless_player_funnel` | Per level: starts, completions, deaths and their causes, disconnects, rage quits; split by what describes the attempt (tier, party size, class), runs per level, and retention; with `hotspots`, where players die on a level, in a zone or anywhere in the game (a hub with no levels), clustered in world coordinates |
| `glitchless_events` | The game's own events (whatever it sends with `track`, and the streams it counts with `count`): counts, attribute breakdowns, rates, distributions and funnels, and the session properties it sets |
| `glitchless_dashboard` | The game's dashboard: its pages, and one board's panels with their numbers; with `guide: true`, how to design one for the game (the dashboard skill, for an agent without it) |
| `glitchless_set_dashboard` | Save the game's pages: boards of panels in its own words, and the built-in views it keeps; and, each alone if you like, the boards' accent, logo and banner (the header behind each board's title) and a level's, zone's or the whole game's heatmap background (a picture from a file or base64 and its world bounds; over the hosted server a file is answered with a 10-minute, single-use upload link to send it to with one curl). Needs a key with the dashboard scope |
| `glitchless_compare_versions` | Two or more versions side by side, in the game's own stats first, to confirm a fix with real players |
| `glitchless_session` | One play session in detail, with its whole event timeline |
| `glitchless_bug_reports` | Bug reports players sent from inside the game: their notes, levels, positions and sessions, and one report's screenshot when asked |
| `glitchless_store` | For a game connected to a store (Glitchless Cloud: Steam, Google Play, the App Store, Roblox, itch.io, the Microsoft Store): what players wrote there, by store, build or version, sentiment, topic (stutter, lag, fps, freeze, crash), device and, on Steam, Steam Deck, each build with the frame-time p95 and crash-free sessions measured on it; with `show: "vitals"`, what Google Play (slow rendering, crash and ANR rates, the slowest devices and GPUs) or the App Store (hang rate, launch time, animation hitches, hang signatures) or Roblox (when its analytics are connected: crash rate and frame rate by place version and platform, and its retention) or the Microsoft Store (crash and hang rates by package version from Windows error reporting, and the heaviest failures; not Xbox consoles) measured of each version, next to what Glitchless measured, and where the two disagree; with `show: "sales"`, what the store counted by day: Steam's units, returns and wishlists, itch.io's page views, downloads and purchases next to the browser plays Glitchless measured on itch.io, or the Microsoft Store's acquisitions by kind and add-ons |
| `glitchless_revenue` | For a game connected to RevenueCat, its own Stripe account, Roblox or itch.io (Glitchless Cloud; `source` picks one, else each): its real revenue by day and revenue per player measured. RevenueCat's (production purchases only): installs (new customers) and active users, MRR, active subscriptions and trials, and revenue by version where RevenueCat splits it. Stripe's: refunds, disputes, fees and net, new paying customers, revenue by product, and by version and platform for purchases the game tied to a session. Roblox's, when its analytics are connected: Robux earned (and what they'd be worth through DevEx), paying users, daily active and new users, and D1, D7 and D30 retention. itch.io's: its earnings by day, from the first sync (itch.io gives a total only). All next to the sessions, players and new players Glitchless measured and what the game's own purchase events add up to |
| `glitchless_match` | A multiplayer game's matches (the worst by lag or disconnects on request), or one match from every side, 30 seconds at a time: each player's ping, frame time and outcome, the server's ticks, and whether the whole lobby lagged at once (the server) or one player did (their connection) |
| `glitchless_network` | Ping, lag (play over 150 ms), packet loss and disconnects by level, version, platform, kind of connection and region, with the worst matches and the network findings |
| `glitchless_servers` | A game's dedicated servers in server mode: servers running now and their players, tick time against its budget by players connected, map and version, crashes with the matches they ended, and memory that climbs. Every other tool reads them with service `<game>.server` |
| `glitchless_feedback` | Tell the Glitchless team about a bug, a dead end, something missing or an idea while the agent works: a `message`, its `type` (bug, friction, missing, idea) and `impact` (blocked, worked_around, minor), and the `tool`, `task`, `expected`, `actual` and `engine` if it has them. Signed in to a Glitchless Cloud workspace it's sent at once and answers with the report's ID, which the agent tells the person; anywhere else nothing is sent, and it answers with a GitHub issue filled in with the report. 4,000 characters a report, 20 a day from a workspace |
| `glitchless_playtest` | The game's autoplay bot plays it and the run is compared with a saved baseline ([glitchless-playtest](https://www.npmjs.com/package/glitchless-playtest)): a Unity, Godot, Unreal or GameMaker build from its `command`, a Roblox game in the open Roblox Studio (`engine: "roblox"`, over Studio's MCP server), or a web game in Chrome (needs Playwright in the game project). With `check_url`, a game check: bots play any web game someone posted (an itch.io page, github.io, Vercel), with nothing installed in it, on a desktop and a throttled phone, and make a report, a dashboard for that game and, on Glitchless Cloud, an unlisted share link to send its maker |
| `glitchless_deck` | Build the game, send it to the paired Steam Deck, add it to the Deck's library and optionally start it ([glitchless-deck](https://www.npmjs.com/package/glitchless-deck); pair once with `npx glitchless-deck pair`); with `measure: true`, measure a Unity, Godot or Unreal build there and compare it with a saved run |

The reads take `hours`, `version`, `env` (e.g. `prod`), `session_type` (`user` for players only, `tester` for people on TestFlight and other test builds, `synthetic` for bots, playtests and store test devices, `all`) and `props`, the session properties the game sets (`{ rank: "diamond" }`, or a list of values). Unless `env` or `session_type` is given, findings read the production sessions of players and say so; the other numbers count every session in the window.

To let the agent drive the running game as well (measure frame times, inspect the scene, load a
level), add the WebMCP server beside this one: `npx -y @jason.today/webmcp@latest --mcp`.

## Skills

The server serves the Glitchless skills too, over MCP's
[Skills extension](https://modelcontextprotocol.io/extensions/skills/overview), so an agent whose client loads skills
from MCP servers gets them without installing a plugin:

| Skill | What it does |
| --- | --- |
| `instrument` | Adds Glitchless to a game, in its engine |
| `dashboard` | Works out what the game's developer wants to know, and designs the game's dashboard |
| `triage` | Finds the most important problem in a game, fixes it and checks the fix |
| `deck` | Sends a build to a Steam Deck on your network and measures it there (only from this server on your computer, not the hosted one) |

In Claude Code (v2.1.331 or later) they show under the server's name: `/glitchless:triage` for a server added as
`glitchless`. A client without skills over MCP gets the instrument and dashboard skills from the tools instead
(`glitchless_create_game` with `engine`, `glitchless_dashboard` with `guide: true`). `--no-skills` serves none, for a
client that has the skills already: the Glitchless plugin for Claude Code runs its copy of this server that way.

## Background tasks and questions

Two MCP features this server uses when the agent's client says it supports them, on the call itself (protocol
2026-07-28). Any other client gets the same answers as before.

- **Tasks.** A playtest or a game check takes minutes. A client that takes MCP tasks (Claude Code in an interactive
  session) gets a task straight away and the agent keeps working while the bots play; it reads the result when
  the task completes. Stopping the task stops the run: the browser closes, the build (and anything it started) is
  killed or Studio's play test stops, and nothing is saved; that needs glitchless-playtest 0.5.0 or later. In any
  other client, which may give up on a call after a minute, the tool answers within 50 seconds: with the result, or
  that the run is still going, and the agent calls it again with `wait: true` until the result comes. One run at a time in a project: a second call while one runs is refused. Tasks are served on stdio only (`npx glitchless-mcp`), and kept
  for an hour after they finish, in the server's memory.
- **Questions (elicitation).** `glitchless_sign_in` opens the approve page for you, as above. Before
  `glitchless_create_game` deletes a game, it asks you in a form, "Delete <game> for good?", every time, and deletes
  only when you tick the box and accept. That's on top of the key's "Delete games and their data, for good", not instead of it. A
  client that closes every question unanswered (Claude Code run headless, `claude -p`) can't delete a game this way:
  the agent is told to send you to Settings → Game (with a link) to delete it yourself. The hosted server asks too, for clients on protocol 2026-07-28.

## License

MIT
