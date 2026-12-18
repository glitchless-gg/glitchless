# Glitchless for OpenAI's plugin directory (ChatGPT and Codex)

The package uploaded to OpenAI's plugin portal (https://platform.openai.com/plugins → Upload new or existing plugin).
One listing serves ChatGPT and Codex. Version 1.0.0 was submitted on 3 December 2026 and has been live since
18 December 2026: https://chatgpt.com/plugins/plugin_asdk_app_6b11ece27d60819194d92f934331a3c6

The build takes the Agent Plugins package in
[`plugins/glitchless`](../../../plugins/glitchless) (the same one Codex, Cursor and Antigravity install from this repo:
`plugin.json` with the listing, `mcp.json` with the server at `https://api.glitchless.gg/mcp` and OAuth with
ChatGPT's Client ID Metadata Document, the 512 × 512 logo, and the instrument, dashboard and triage skills) and adds
this folder's `submission.json`: the verified developer name, the review test cases and the release notes. What each
field is for, and what the portal asks besides, is in [directory-submissions.md](../../directory-submissions.md).

```bash
node docs/release/chatgpt-plugin/build.mjs
```

It checks every field against the rules OpenAI publishes for a remote MCP submission (lengths, one-line fields, the
category, URLs, the brand colours' 2:1 contrast, a square logo, exactly 5 positive and 3 negative test cases, one
streamable-http server with no headers or secrets, each skill's name and description, nothing in a skill that looks
like a key), then zips the files into `dist/chatgpt-plugin/` at the repo root
(git-ignored). It never uploads anything.

## Before uploading a version

Nothing in `submission.json` is marked `OWNER-TODO` any more, so the build names the zip `glitchless-1.0.0.zip`. The
demo video is https://youtu.be/5X8yCbAGfuE (Unlisted, 2:19): the 26 October cut with the requests Glitchless stays out
of added on 3 December ([demo-video.md](demo-video.md)).

`developerName` is "Glitchless", the business the organization verified on 3 December 2026: choose that identity as
the Developer identity when uploading. The portal shows the verified identity's name either way.

Also decide `publication.countries` (left out: no restriction) and check the test cases against the review
workspace; their expected answers describe its data, which Glitchless Cloud writes afresh every morning at 09:00 UTC
(for a few minutes after, Zoomies answers with less while the new week is read in).

If the portal refuses the zip over `$schema` (one developer reported that for `mcp.json` in October 2026, though
OpenAI's own examples carry it), delete that line from the zip's `mcp.json` and upload again.

## What goes in the portal, not the package

- **Reviewer sign-in**: the review account's email and password, the sign-in page `https://app.glitchless.gg`, and the
  workspace "Glitchless Review". The account must sign in without MFA, emailed codes or magic links.
- **Domain verification**: the portal shows a token; it's served at
  `https://api.glitchless.gg/.well-known/openai-apps-challenge` once deployed with it.
- **Annotation justifications**: one sentence for each tool's read-only, open-world and destructive hint (below).
- **Policy attestations**, as the portal lists them.

### Annotation justifications

| Tool | Read-only | Open world | Destructive |
| --- | --- | --- | --- |
| `glitchless_list_games` | true: lists the games in the person's workspace | false: reaches only the person's own Glitchless workspace | false: changes nothing |
| `glitchless_triage` | true: reads the game's headline numbers and findings | false: reads only the person's own game data | false: changes nothing |
| `glitchless_performance` | true: reads frame-time measurements | false: reads only the person's own game data | false: changes nothing |
| `glitchless_get_error` | true: reads error reports the game sent | false: reads only the person's own game data | false: changes nothing |
| `glitchless_player_funnel` | true: reads level progress, retention and where players died | false: reads only the person's own game data | false: changes nothing |
| `glitchless_session` | true: reads one play session | false: reads only the person's own game data | false: changes nothing |
| `glitchless_events` | true: reads the game's own events | false: reads only the person's own game data | false: changes nothing |
| `glitchless_compare_versions` | true: reads two versions' numbers | false: reads only the person's own game data | false: changes nothing |
| `glitchless_dashboard` | true: reads the game's dashboard and its numbers | false: reads only the person's own workspace | false: changes nothing |
| `glitchless_bug_reports` | true: reads bug reports players sent | false: reads only the person's own game data | false: changes nothing |
| `glitchless_store` | true: reads store reviews and vitals already synced into Glitchless | false: calls no store; reads what the workspace already holds | false: changes nothing |
| `glitchless_revenue` | true: reads revenue already synced into Glitchless | false: calls no payment provider; reads what the workspace already holds | false: changes nothing |
| `glitchless_match` | true: reads a multiplayer game's matches | false: reads only the person's own game data | false: changes nothing |
| `glitchless_network` | true: reads ping, packet loss and disconnects | false: reads only the person's own game data | false: changes nothing |
| `glitchless_servers` | true: reads the game's dedicated servers | false: reads only the person's own game data | false: changes nothing |
| `glitchless_alerts` | true: reads the game's alert settings | false: reads only the person's own workspace | false: changes nothing |
| `glitchless_set_dashboard` | false: saves the game's dashboard | false: the dashboard stays in the person's workspace | true: it replaces the saved pages, and `reset` deletes them |
| `glitchless_create_game` | false: adds a game to the workspace, or renames one; with engine or files it also returns setup steps | false: the game stays in the person's workspace, and the steps are text the server carries | true: with `delete` (a connection with delete_games, the game's name repeated back, and the person's yes where the app can ask) it deletes a game and everything stored for it |
| `glitchless_share_links` | false: creates, lists and revokes share links | true: anyone with a link can see that board, signed out | true: a revoked link stops working for everyone who has it, and can't be restored |
| `glitchless_mark_known` | false: marks a finding known, or a player or session as the team's | false: stays in the person's workspace | true: it replaces or clears a note, and unmarks a tester |
| `glitchless_resolve_error` | false: resolves an error issue | false: stays in the person's workspace | true: it hides an issue until it comes back, and unresolves one |
| `glitchless_set_alerts` | false: changes the game's alert settings | true: a test alert posts to the person's Discord, Slack or email | true: it replaces settings and removes a webhook |
| `glitchless_feedback` | false: sends a report to the Glitchless team | true: the report leaves the workspace, to the Glitchless team | false: each call adds a report and changes nothing in the workspace |
