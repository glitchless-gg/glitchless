# Set-up prompt for any coding agent

The prompt below is what a developer pastes into their coding agent (Claude Code, Codex, Cursor,
Antigravity, DeepSeek Harness, OpenClaw, Pi, Hermes or any other) to add Glitchless to a game. The Claude Code plugin does
the same in two commands; this prompt is for every other agent, and works in Claude Code too.

Engines it covers: Unity, Godot, Unreal, Three.js and Roblox (a Rojo project, or a place that lives only in Roblox
Studio), then GameMaker, Clay Engine, Phaser, Babylon.js and PlayCanvas, and games in plain HTML and JavaScript with no engine.

The hosted service's Get started page shows the text between the two
`prompt` markers, with `{{INTAKE_URL}}`, `{{CLIENT_TOKEN}}` and `{{DASHBOARD_URL}}` filled in for the
project. The README's quickstart has it filled in for a local server (`node scripts/setup-prompt.mjs` writes that
copy; `--check` fails when it's out of date). Self-hosters on another server use its address for both URLs and a token
from `GLITCHLESS_CLIENT_TOKENS`.

It never contains a secret key. On Glitchless Cloud the agent signs its MCP server in (`glitchless-mcp login`: the
person approves a code in the dashboard) or reads a key from the environment, so no key ends up in a chat log or a
pasted snippet.

<!-- prompt:start -->
Add Glitchless to this game. Glitchless shows how the game runs and plays for real players: stutters and what causes them, crashes and errors, the game's own moments (modes, rounds, levels, purchases), where players get stuck or quit, who comes back, lag and dropped players in an online game, and bug reports players send. Its MCP server lets you, the coding agent, read that data, fix what players hit and check that the fix worked. It works with games made in Unity, Godot, Unreal, Three.js and Roblox, in GameMaker, Clay Engine, Phaser, Babylon.js and PlayCanvas, and in plain HTML and JavaScript with no engine.

1. Get the Glitchless agent kit, outside this project so it never gets committed:
   git clone --depth 1 https://github.com/glitchless-gg/glitchless ~/.glitchless
   If that folder already exists, run `git -C ~/.glitchless pull` instead.
   If the intake URL in step 2 starts with http://localhost, make sure a local Glitchless server is running there: if {{INTAKE_URL}}/v1/health answers, use it. Otherwise, with Docker, run `docker run -d --name glitchless -p 7777:7777 -v glitchless-data:/data ghcr.io/glitchless-gg/glitchless` (or `docker start glitchless` if that container already exists). Without Docker, in ~/.glitchless run `npm install && npm run build`, then `npm run server` in the background. The dashboard is at the same address.

2. Read ~/.glitchless/plugin/glitchless/skills/instrument/SKILL.md and follow it for this game. It covers Unity 6.0 or later, Godot 4.5 or later, Unreal Engine 5.8 and 5.9, Three.js (and React Three Fiber), Roblox, GameMaker 2024.2 or later, Clay Engine, Phaser 3 and 4, Babylon.js, PlayCanvas, and a game in plain HTML and JavaScript with no engine (a page that draws on a canvas, often one index.html); for Godot it sends you to ~/.glitchless/godot/addons/glitchless/README.md.
   For a Roblox game, the skill's Roblox part: only the game's servers can send, so the client token goes in a server Script, and Allow HTTP Requests must be on. If the game's code is in files (a Rojo project), work in them. If the place lives only in Roblox Studio, work in it through Studio's MCP server and do the install yourself; if its tools aren't among yours, tell me to switch it on in Studio and connect you. If that can't be done, use the skill's Script Sync installer: I make one folder in Studio and sync it to a folder you name, you write Glitchless into it, and I paste the one line you give me into Studio's command bar. Beyond that, don't ask me to insert files or paste scripts.
   For a game that runs inside a Reddit post (a devvit.json in the project), the skill's Reddit part comes first: the game sends through its app's own server to Glitchless Cloud, never to localhost, and Reddit reviews that address the next time I playtest or upload the app, so tell me to do that early.
   Use these settings:
   - intake URL: {{INTAKE_URL}}
   - client token: {{CLIENT_TOKEN}} (it's public and can only send data, so it's fine inside the game build). On Glitchless Cloud without a token for this game, do the sign-in in step 3 first and make the game with the glitchless_create_game tool: it returns the token.
   - privacy: keep the default anonymous mode. Ask me before turning on install mode (what retention, D1/D7/D30, needs) or full mode, because either needs a line in the game's privacy policy.
   If the game already reports its own analytics or counters, list them for me and send the same moments to Glitchless with track(), under the same names. Remove the old reporting only when I say so.
   If the game sells anything, send each purchase as track('purchase', { amount, currency, item }), so the dashboard can show revenue and conversion.
   Unless it's a Roblox game (Roblox has no bug reports yet, so don't offer them there), ask me whether players should be able to send bug reports from inside the game (a hotkey or a button, with a note and a screenshot). If yes, turn them on as the skill describes; the note is whatever the player types, so it needs a line in the privacy policy too.
   If the game has a settings or options menu, add a "Share performance data" toggle there, wired to Glitchless's off switch as the skill describes, so players can turn it off and back on at any time. If I want players to agree before anything is collected, use the skill's opt-in option.
   If players differ in ways worth comparing (rank, class, region, mode, a graphics preset), set those as session properties as the skill describes: bands and the game's own words, never a name or an ID. They're sent in every privacy mode, so they need a line in the privacy policy.
   For a multiplayer game, also send its matches, ping and disconnects as the skill describes: the Unity, Godot, Unreal and Roblox SDKs read their netcode by themselves, and a web or GameMaker game passes its ping. If it has dedicated or authoritative servers (a Node server on ws, Socket.IO or Colyseus, or a Unity, Godot or Unreal dedicated-server build; a Roblox game's servers always are), run the SDK in server mode there too, so the servers' tick time, players and crashes show next to the players'. Server mode sends nothing about players.
   For a web game with a production build (Vite or another bundler), also add the source map upload the skill describes (glitchless-sourcemaps), so errors from the minified build show the real file and line. It uploads with a secret key that can upload source maps, read from GLITCHLESS_API_KEY at build time; ask me for one. Skip this while the game sends to a local server.

3. Add two MCP servers to your own MCP settings, in whatever way your tool adds them. For example, `claude mcp add` in Claude Code, ~/.codex/config.toml in Codex, or .cursor/mcp.json in Cursor.
   - glitchless: if your tools already include Glitchless's (glitchless_list_games, from a Glitchless connector I added in Claude or another app), you're already connected to my workspace: skip this server and its sign-in, and use those tools. That connection has no glitchless_playtest, and the skill says what to run instead. Otherwise: command `npx`, arguments `-y glitchless-mcp`, with the environment variable GLITCHLESS_URL={{INTAKE_URL}}. A local server from step 1 needs nothing more. On Glitchless Cloud, connect it to my workspace once: run `npx -y glitchless-mcp login` in a terminal (or, once the server is loaded, call its glitchless_sign_in tool), show me the link and the code it gives, and wait while I approve it. That saves a workspace key that reaches every game I have, so name this game in its tools (game: "<the game's name>"). Signed in, you can do the rest of this setup yourself with its tools: glitchless_create_game makes a game and returns its client token, glitchless_set_dashboard saves its dashboard, and glitchless_share_links makes a read-only link to a board. If I'd rather give you a secret key for this one game, it's GLITCHLESS_API_KEY in my environment: set that instead. Never put a key in the game, in a file that gets committed, or in your reply.
   - webmcp, for a game that runs in a browser (Three.js, Phaser, Babylon.js, PlayCanvas, plain HTML and JavaScript): command `npx`, arguments `-y @jason.today/webmcp@latest --mcp`. It lets you drive the running game: measure frame times, inspect the scene and reproduce problems. Unity, Godot, Unreal and GameMaker builds don't need it: they measure themselves with --glitchless-measure (-glitchless-measure in Unreal and GameMaker). Clay Engine uses a native Page test and diagnostics. A Roblox game is measured from play tests in Roblox Studio.
   - For an Unreal game, Epic's Unreal MCP (UE 5.8 and 5.9, Experimental) can sit beside Glitchless: it is your hands in the editor (open maps, look inside Blueprints, edit actors, start Play In Editor), and Glitchless says what is wrong and whether a change fixed it. If the project uses it, or I ask for it, follow the "Agents in the editor: Unreal MCP" part of the instrument skill: it adds the Glitchless Toolset plugin, so Unreal MCP can also measure the game in Play In Editor. Unreal MCP listens on http://localhost:8000/mcp; the Glitchless server stays on its own address.
   If your tool needs a restart to load new MCP servers, tell me.

4. If your tool loads skills from a folder (for example ~/.claude/skills, ~/.codex/skills or the project's .agents/skills), copy ~/.glitchless/plugin/glitchless/skills/instrument, ~/.glitchless/plugin/glitchless/skills/dashboard and ~/.glitchless/plugin/glitchless/skills/triage there. If it doesn't, remember this for later: when I ask what's wrong with the game, read ~/.glitchless/plugin/glitchless/skills/triage/SKILL.md and follow it; when I ask for a dashboard or for metrics, read ~/.glitchless/plugin/glitchless/skills/dashboard/SKILL.md.

5. Check that it works. Run the game, play it or let it run for a minute, then confirm sessions arrive: call the glitchless_list_games tool, or ask me to look at {{DASHBOARD_URL}}. On Glitchless Cloud, my own play counts as a player's: ask me whether to mark it as the team's with the glitchless_mark_known tool and my player (glitchless_session lists the latest sessions with their player_id), so the game's player numbers start with real players.

6. Give the game its own dashboard: follow ~/.glitchless/plugin/glitchless/skills/dashboard/SKILL.md. Ask me what I want to know about my players (where they get stuck, which modes they play, whether they come back, what they buy), add the events that answer it, then save pages that fit this game with the glitchless_set_dashboard tool (with game set to this game's name if you're signed in to a workspace).

7. Tell me what you changed, file by file, the events you track, the properties you set, and anything you weren't sure about. If I use Glitchless Cloud, also tell me I can turn on alerts (Discord, Slack or email) in Settings → Alerts, and that you can make a read-only link to any board with glitchless_share_links, for a dev log or a "Live stats" button. On my own server, alerts go to a Discord or Slack webhook set in GLITCHLESS_ALERT_WEBHOOK. If a step of this setup didn't work in my engine, or a Glitchless tool failed or misled you, tell the Glitchless team with the glitchless_feedback tool, then tell me what you sent.

8. Only if I'm at a Glitchless jam and give you a room code: also add the glitchless-jam MCP server (command `npx`, arguments `-y glitchless-jam`, the same GLITCHLESS_URL; it uses the same sign-in as glitchless-mcp). Build the game with relative paths (`vite build --base ./` for Vite), then publish the build folder to the room with its glitchless_jam tool (action "publish", or `npx -y glitchless-jam publish <folder> --room <code>` in a terminal) and show me the link and the QR code it gives. After every fix, bump the version passed to Glitchless.init and publish again.
   If the jam's games are on itch.io instead: the game sends to a Glitchless address its players can reach, never localhost. Export it for the web and zip that folder, with index.html at the root of the zip, for me to upload to the game's itch.io page as an HTML5 game. Once I have, link that version to the room with the glitchless_jam tool (action "link", url: the page, https://<name>.itch.io/<game>, and the version), or `npx -y glitchless-jam link <page> --room <code> --version <version>`. After every fix, bump the version, and link it once I've uploaded the new zip.
<!-- prompt:end -->

## Notes for whoever maintains this

- Keep step 2's path in step with the repo. The instrument skill is the one entry point for every engine;
  if Godot gets a section there, drop the pointer to its README.
- Name only config locations you're sure of as examples in step 3; the agent knows its own.
- An agent without MCP support can still do steps 1, 2 and 6. Triage then needs the dashboard.
- An agent that already has the Glitchless MCP server needs none of this: "Set up Glitchless for my game in this
  folder" is enough, because `glitchless_create_game` with `engine` (or `files`) hands it the instrument skill for the
  game's engine (the server's copy is `packages/mcp/src/skills.js`, written by `node scripts/sync-agent-plugin.mjs`).
  This prompt stays for agents that don't have the server yet, so it can't lean on the tool.
