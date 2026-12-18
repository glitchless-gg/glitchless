# Listing Glitchless in agent directories

What each directory's submission asks for, filled in for Glitchless, and what's left before submitting. Requirements
were read from the directories' own pages on 25 October 2026 (links at the end); check them again before you submit,
because they change often. Claude: submitted 25 October 2026 and approved the same day as a Community connector
(automated review). ChatGPT and Codex (one directory): submitted 3 December 2026, accepted and live since 18 December
2026, [the listing](https://chatgpt.com/plugins/plugin_asdk_app_6b11ece27d60819194d92f934331a3c6). Cursor, Antigravity and the rest:
[below](#cursor-marketplace). Gemini (Google Connected Apps), Awesome Copilot, Replit and Goose were read on
2 December 2026: [below](#gemini-google-connected-apps). Grok Build's marketplace was read on 3 December 2026:
[below](#grok-build-xais-plugin-marketplace).

The server being listed is `https://api.glitchless.gg/mcp`: Streamable HTTP, OAuth 2.1 sign-in, 23 tools. How it
works and how people connect is in [remote-mcp.md](remote-mcp.md).

## Before submitting

These are the owner's to do, in this order.

1. **Deploy and smoke-test the endpoint.** After deploying, check from a shell, then as a custom connector in claude.ai
   (Customize → Connectors → Add custom connector) and in ChatGPT (Plugins → + → Add custom MCP server):

   ```bash
   curl -si -X POST https://api.glitchless.gg/mcp -H 'content-type: application/json' -d '{}' | grep -i www-authenticate
   ```

   It should answer `401` with `Bearer resource_metadata="https://api.glitchless.gg/.well-known/oauth-protected-resource/mcp"`.
   Then validate the tools with the MCP Inspector, which Claude's form asks you to confirm:

   ```bash
   npx @modelcontextprotocol/inspector --cli https://api.glitchless.gg/mcp --transport http --method tools/list
   ```

2. **A reviewer account that signs in without codes.** Both directories want a test account with real-looking data,
   and ChatGPT rejects sign-ins that need MFA, an emailed or texted code, or a magic link. Glitchless signs people in
   with Google, GitHub or Claude, and each can ask a new device for a code. So the reviewer gets a
   username-and-password account in Auth0 (sign-ups off), and Glitchless Cloud lets only the account IDs on its
   deploy's allowlist sign in that way. Then give that account a workspace, "Glitchless Review",
   with one game, Zoomies. Glitchless Cloud keeps it filled by itself: every morning at 09:00 UTC it writes a new week
   of sessions with errors, deaths, two versions and the saved dashboard, which the test cases below describe, and it
   adds the sessions that end through the day. So the cases hold whenever a reviewer runs them, and each morning also
   takes off what the last reviewer marked known or resolved. Its credentials go into each portal's private reviewer
   field, never into this file or a manifest.
3. **Check the privacy policy** (https://www.glitchless.gg/privacy.html). Claude's policy asks what is collected, used
   and kept; ChatGPT rejects listings whose tools return data the policy doesn't name. It names what a connected app
   reads (under "Who else handles it"), the sign-in records OAuth adds (under "How long we keep it"), and what a
   `glitchless_feedback` report holds and how long it's kept (the paragraph after "We measure how Glitchless is used").
   Before submitting, check it still names everything the tools return.
4. **ChatGPT's domain check.** When the plugin portal shows its verification token, deploy with
   `--openai-challenge <token>` (the cloud deploy script keeps it for later deploys) so it's served as plain text at
   `https://api.glitchless.gg/.well-known/openai-apps-challenge`.
5. **A public page** about connecting by URL, required by Claude by the publish date: publish
   [remote-mcp.md](remote-mcp.md) with the next public export, or put the same on www.glitchless.gg (and point
   `GLITCHLESS_MCP_DOCS_URL` at it).
6. **ChatGPT only:** record a short demo video (connect, approve, ask "What's wrong with my game this week?"), and
   verify the OpenAI organization's identity (Settings → Organization → General) in a project without EU data
   residency.
7. **Decide on OIDC.** ChatGPT Enterprise workspaces that restrict sign-in by email domain need `openid` and `email`
   scopes and a UserInfo endpoint that returns a verified email. Glitchless doesn't offer them yet; the listing works
   without them for everyone else.

## The listing, shared by both

| Field | Value |
| --- | --- |
| Name | Glitchless |
| Short line (ChatGPT subtitle, 30 characters at most) | Find what's wrong in your game |
| One-liner (Claude, 200 at most) | Let your coding agent understand your players with game analytics: crashes, lag, where they quit, retention, playtests, Steam and store reviews and revenue, in Unity, Godot, Unreal, Three.js and more. |
| Website | https://www.glitchless.gg |
| Documentation | https://www.glitchless.gg/docs.html, and the connection guide (step 5 above) |
| Privacy policy | https://www.glitchless.gg/privacy.html |
| Terms of service | https://www.glitchless.gg/terms.html |
| Support | support@glitchless.gg, https://www.glitchless.gg/support.html |
| Company | The Glitchless authors (use the legal name the owner publishes under), website https://www.glitchless.gg |
| Icon | 512 × 512 PNG: https://app.glitchless.gg/brand/glitchless-icon-512.png. Square SVG: `assets/brand/glitchless/logo/glitchless-icon.svg`. Both pass ChatGPT's rule (square, 48 to 4,096 px). Claude's size isn't published; use the PNG |
| Server URL | `https://api.glitchless.gg/mcp` (Streamable HTTP) |
| Authentication | OAuth 2.1, always required. Clients identify by Client ID Metadata Document (preferred) or Dynamic Client Registration; no client secret to hand over |
| Reads or writes | Both: 16 read-only tools; 7 that write (save a dashboard; create, rename or delete a game; make or revoke a share link; mark a finding known; resolve an error; change alerts; send the Glitchless team feedback) |
| Data source | Glitchless's own API (first party), no partner data, no health data, no sponsored content, no payments |

### Description

Claude's takes 2,000 characters at most; this is the text on its listing since 18 December 2026:

> Glitchless is game analytics for your coding agent, so it can understand how players experience your game: where it
> crashes, lags or stutters, where players quit, whether they come back and what they pay. It works with Unity, Godot,
> Unreal and Three.js, and with Roblox, GameMaker, Phaser, Babylon.js and PlayCanvas.
>
> Ask in plain words: what's wrong with my game this week, why players quit level 3, whether last night's build fixed
> the stutter. Answers come from measured play sessions, your own playtests included. It also reads testers' bug
> reports, ping and disconnects in online games, reviews on Steam, Google Play, the App Store, Roblox and itch.io, and
> revenue from RevenueCat, Stripe, Roblox and itch.io.
>
> What it can change, as you, with the access you give it:
> - Create, set up or rename a game, and design or replace its dashboard.
> - Publish a read-only share link to a board that anyone can open, or revoke one. A claim link hands a game to
>   another developer.
> - Change a game's alerts, remove their webhook, and send a test alert to Discord, Slack or email.
> - Mark a finding known, an error resolved or a player a tester. You can undo these.
> - Delete a game and its data for good, only if you allowed deleting when you connected, and it must repeat the
>   game's name first.
>
> It never touches billing or who is in your workspace.
>
> Feedback to us: if a Glitchless tool fails or falls short, the assistant may send the Glitchless team a short report
> so we can fix it: what went wrong, what it was trying to do for you, and the app and account it came from. It's told
> to leave out keys, player data and your code beyond a few lines. It may send one without asking first, then tells
> you what it sent. Tell it not to and it won't. We keep reports for a year and never sell them.
>
> You sign in with Glitchless, choose what the assistant may do, and can disconnect it any time. Free to start, with a
> demo game.

Each edit to the listing is checked automatically, the tools' own descriptions included, with the description read as a
plugin's README. An edit was turned down on 18 December 2026 because the text then (below) didn't name the tools that
send, publish, delete or change access, or say that `glitchless_feedback` can send a report without asking first. So a
new tool that does any of those goes into the description in the same edit.

ChatGPT's takes 4,000. It's the plugin's `longDescription`: the text below, which was Claude's until 18 December, except
the last sentence, which reads "A new workspace comes with a demo game to try.": OpenAI's portal refuses a description
that mentions pricing, and its build refuses those words.

> Glitchless is game analytics for your coding agent, so it can understand how players experience your game: where it
> crashes, lags or stutters, where players quit, whether they come back, what they write in reviews and what they pay.
> It works with games made in Unity, Godot, Unreal and Three.js, and in Roblox, GameMaker, Phaser, Babylon.js and
> PlayCanvas.
>
> Ask in plain words: what's wrong with my game this week, why players quit level 3, which error hits the most
> players, whether last night's build fixed the stutter. Answers come from what play sessions measured, your own
> playtests before launch included.
>
> Findings are ranked by how many players they hit, each with its evidence and a suggested fix: stutters with their
> likely cause by level and device, errors with the gameplay right before them, difficulty spikes and rage quits, and
> builds that made things worse. You can open one error, one session, the game's own events and funnels, and bug
> reports testers sent from inside the game. For online games it reads ping, packet loss and disconnects, and
> dedicated servers' tick time.
>
> Connected to a store, it reads what players wrote on Steam, Google Play, the App Store, Roblox and itch.io next to
> each build, with the store's own crash and performance numbers where it has them, and revenue from RevenueCat,
> Stripe, Roblox and itch.io next to the players behind it.
>
> Each game gets a dashboard in its own terms that the assistant can read or design, read-only share links to a board,
> and alerts. To add Glitchless to a game, the assistant creates it and gives the setup steps for its engine, for your
> coding agent.
>
> You sign in with your Glitchless account and choose the workspace and what the assistant may do. It acts as you,
> deletes data only if you turned that on and asked it to delete a whole game (it repeats the name first), never
> touches billing or people, and you can disconnect it any time in Settings → Keys & access. It's free to start, with
> a demo game to try.

### Example prompts

Claude asks for at least three; ChatGPT takes three starter prompts of 128 characters at most.

1. What's wrong with my game this week?
2. Where do players die most on level 2, and what kills them?
3. Design a dashboard for my game that fits how it's played.

More for the use-cases field: "Which error hits the most sessions, and what happened right before it?", "Did version
1.1.0 fix the stutter on level 2?", "What did Steam reviewers say about the last build, next to its frame rate?",
"Make a share link to my game's dashboard for my dev log".

### Tools

Both portals read the tools from the server; this is what they'll find. Titles and all four hints are set on every
tool.

| Tool | Title | Read-only | Destructive | Idempotent | Open world | Why the hints |
| --- | --- | --- | --- | --- | --- | --- |
| `glitchless_list_games` | List games | yes | no | yes | no | Reads the workspace's games |
| `glitchless_triage` | Triage | yes | no | yes | no | Reads headline numbers and findings |
| `glitchless_performance` | Performance | yes | no | yes | no | Reads frame times |
| `glitchless_get_error` | Get error | yes | no | yes | no | Reads error issues |
| `glitchless_player_funnel` | Player funnel | yes | no | yes | no | Reads level funnels, retention and death positions |
| `glitchless_session` | Session | yes | no | yes | no | Reads one session |
| `glitchless_events` | Events | yes | no | yes | no | Reads the game's own events |
| `glitchless_compare_versions` | Compare versions | yes | no | yes | no | Reads versions side by side |
| `glitchless_dashboard` | Dashboard | yes | no | yes | no | Reads the dashboard and one board; with guide, returns the steps for designing one (text the server carries) |
| `glitchless_bug_reports` | Bug reports | yes | no | yes | no | Reads players' bug reports |
| `glitchless_store` | Store | yes | no | yes | no | Reads store reviews and vitals Glitchless already synced; calls no store |
| `glitchless_revenue` | Revenue | yes | no | yes | no | Reads synced revenue |
| `glitchless_match` | Match | yes | no | yes | no | Reads a multiplayer game's matches |
| `glitchless_network` | Network | yes | no | yes | no | Reads ping, packet loss and disconnects |
| `glitchless_servers` | Servers | yes | no | yes | no | Reads the game's dedicated servers |
| `glitchless_alerts` | Alerts | yes | no | yes | no | Reads a game's alert settings and its last alerts |
| `glitchless_set_dashboard` | Save dashboard | no | yes | yes | no | Replaces the saved dashboard (reset: true deletes it); saving the same pages twice changes nothing |
| `glitchless_create_game` | Create, set up, rename or delete game | no | yes | no | no | Adds a game inside the workspace (a new name adds another; a name already there returns that game), renames one, or with engine or files also returns the steps that add Glitchless to its code (text the server carries); with delete and the game's name repeated back, deletes that game and everything stored for it (only with the delete_games scope, which an Owner or Admin ticks when connecting), which can't be undone |
| `glitchless_share_links` | Share links | no | yes | no | yes | Publishes a board to anyone who has the link, signed out; lists them; revoking one ends it for everyone who has it |
| `glitchless_mark_known` | Mark known | no | yes | yes | no | Marks a finding known, or a player or session as the team's; replaces or clears a note |
| `glitchless_resolve_error` | Resolve error | no | yes | no | no | Hides an error issue until it comes back in a newer version; unresolves one |
| `glitchless_set_alerts` | Change alerts | no | yes | no | yes | Turns rules, the weekly summary and email on or off, removes the webhook, and can post a test alert to Discord, Slack or email |
| `glitchless_feedback` | Send feedback | no | no | no | yes | Sends the agent's report of a bug, a dead end, something missing or an idea to the Glitchless team, kept a year with the ids of the workspace and account, never a name, an email address or a game's data; each call is a new report. Without a Glitchless Cloud sign-in it sends nothing and returns a GitHub issue link |

The tools that write to a game need the `dashboard` or `manage` scope, and so does listing share links; a person who
grants only `read` gives the app the reads, the alerts' settings and `glitchless_feedback` (17 tools). Deleting a game also needs `delete_games`, which is off unless the person
ticks it.
Tools that act on the computer the server runs on (`glitchless_sign_in`, `glitchless_playtest`,
`glitchless_deck`) exist only in the stdio server and are never listed here.

## Claude: Connectors Directory

Live since 25 October 2026 as a Community connector: https://claude.ai/directory/connectors/glitchless

Submit at https://claude.ai/directory/manage → Submit new → MCP connector, from a paid Claude plan (an Owner submits
for a Team or Enterprise organization). A submission is scanned automatically and listed as a Community connector;
some get a person's review. Review time isn't published. Tool changes deploy without resubmitting, but the labels the
portal shows are the ones it read last: Edit → Refresh from server, then submit. Questions go to
directory@anthropic.com.

**Verified** is two separate things. The organization's (a badge on its plugins) is asked for under Help and appeals →
Request verified, and needs a paid plan and a domain proven by a DNS TXT record: glitchless.gg's was proven on
18 December 2026 and the request sent the same day. The connector's label, which sign-up with Claude needs, is asked for
by email to directory@anthropic.com (the portal's Overview tab says so): sent on 18 December 2026. Leave both
`anthropic-directory-verification` TXT records in place.

| Form step | What to enter |
| --- | --- |
| Connection | `https://api.glitchless.gg/mcp`; users all connect to this one URL (not "different URLs") |
| Tools | Synced from the server (above). Every tool has a title and read-only or destructive hints, so none are flagged |
| Listing: server name (100) | Glitchless |
| Listing: one-liner (200) | The one-liner above |
| Listing: description (2,000) | Claude's description above |
| Listing: categories (1 to 5) | Developer tools; Data and analytics (pick the closest names the form offers; the list isn't published) |
| Listing: documentation URL | The public connection page (step 5) |
| Listing: privacy policy URL | https://www.glitchless.gg/privacy.html |
| Listing: support contact | support@glitchless.gg |
| Listing: icon | The 512 px PNG |
| Listing: URL slug (permanent) | `glitchless` |
| Use cases | The example prompts above. Before connecting: a Glitchless account (free) and a game sending data. Reads and writes: both |
| Company | Company name, https://www.glitchless.gg, and the owner as primary contact for review updates |
| Authentication | Always required; OAuth sign-in. Leave the Anthropic-held client ID and secret empty: Claude identifies itself with its metadata document (Glitchless offers `none` as a token endpoint method, which Claude needs for that) and falls back to registering |
| Data handling | Your own API; no health data; no sponsored content |
| Test & launch | Reviewer steps (below) and the reviewer account's credentials in the private field; confirm every tool was run in the MCP Inspector or a custom connector |
| Compliance | The seven acknowledgments: directory guidelines, first-party API, financial transactions (none), AI media generation (none), prompt injection (descriptions only describe; no hidden text), conversation data (none collected), public documentation |

What Claude checks on the server, all met: a `401` with `resource_metadata` for a request with no token; `resource`
equal to the URL as typed; one authorization server; `S256` in `code_challenge_methods_supported`; refresh tokens that
rotate and an `invalid_grant` when one is dead; token endpoint answering form posts within 10 seconds; no redirect on
`/mcp`; no strict `Origin` check (Claude's requests come from `160.79.104.0/21`). Its callback is
`https://claude.ai/api/mcp/auth_callback`; Claude Code uses `http://localhost:<port>/callback`, which matches on any port.

## ChatGPT and Codex: Plugin directory

Live since 18 December 2026 as version 1.0.0: https://chatgpt.com/plugins/plugin_asdk_app_6b11ece27d60819194d92f934331a3c6

OpenAI moved its apps directory to the Plugin directory on 9 July 2026; one listing serves ChatGPT and Codex. Submit at https://platform.openai.com/plugins →
Upload new or existing plugin, from an organization whose identity is verified, as an owner or with Apps Management
Write. Upload a ZIP with the plugin manifest and the MCP server in the first version (an MCP server can't be added to a
plugin later). Automated checks, then the MCP connection, domain check and tool scan, then Review details and
attestations, then a person's review by email. Once approved, you press Publish. The server's origin can never change
afterwards, so list `https://api.glitchless.gg` only once that address is final.

### Manifest fields

The upload is built by [release/chatgpt-plugin](release/chatgpt-plugin/README.md) from the Agent Plugins package in
[`plugins/glitchless`](../plugins/glitchless) (`plugin.json`, `mcp.json`, the logo and the instrument, dashboard and
triage skills) plus the kit's `submission.json` (developer name, review, release notes), checked against OpenAI's rules
and zipped by `node docs/release/chatgpt-plugin/build.mjs`. Those files are the source of truth; this table is what
they hold. `extensions["com.openai"].interface` in `plugin.json`:

| Field | Value |
| --- | --- |
| `name` (64, `a-z0-9_-`) | `glitchless` |
| `version` | `1.0.0` |
| `description` (4,000) | ChatGPT's description above |
| `author` | name, `support@glitchless.gg`, `https://www.glitchless.gg` |
| `displayName` (30) | Glitchless |
| `shortDescription` (30) | Find what's wrong in your game |
| `longDescription` (4,000) | ChatGPT's description above, without the pricing in its last sentence |
| `developerName` (80) | From `submission.json`; the portal replaces it with the verified identity |
| `category` | Developer Tools |
| `capabilities` (20 × 120) | Set up by your coding agent, in any of the nine engines · Rank what's wrong in a game by how many players it hits · Where players quit, and whether they come back · Stutters with their likely cause, by level, device and version · Errors with their stack and the gameplay just before them · Where players die on each level · One play session's whole timeline · The game's own events and funnels · Bug reports testers sent, with screenshots · Ping, packet loss, disconnects and server tick time · Reviews on Steam, Google Play, the App Store, Roblox and itch.io next to each build · Revenue from RevenueCat, Stripe, Roblox and itch.io · Read and design the game's dashboard · Create games, share links and alerts (in full in `plugins/glitchless/plugin.json`) |
| `websiteURL` | https://www.glitchless.gg |
| `supportURL` | https://www.glitchless.gg/support.html |
| `privacyPolicyURL` | https://www.glitchless.gg/privacy.html |
| `termsOfServiceURL` | https://www.glitchless.gg/terms.html |
| `defaultPrompt` (3 × 128) | The three example prompts |
| `brandColor` / `brandColorDark` | `#14213D` on light (navy); `#2EE6A6` on dark (mint). Check the 2:1 contrast the form asks for |
| `logo` | The 512 px PNG (or the SVG) |
| Screenshots | None: Glitchless returns no UI, and screenshots are rejected without one |

`mcp.json`: one server, `"type": "streamable-http"`, `"url": "https://api.glitchless.gg/mcp"`, and
`extensions["com.openai"].auth` `{ "type": "oauth", "client": { "mode": "cimd" }, "authorizationUrl":
"https://app.glitchless.gg/oauth/authorize", "tokenUrl": "https://api.glitchless.gg/oauth/token", "registrationUrl":
"https://api.glitchless.gg/oauth/register" }` (ChatGPT's document is `https://chatgpt.com/oauth/client.json`;
Glitchless offers only `none` and the client secret methods, so ChatGPT uses `none` rather than `private_key_jwt`). The
portal doesn't fill the endpoints in from discovery: without `authorizationUrl` and `tokenUrl` it refuses the upload
("Declare both authorizationUrl and tokenUrl for OAuth"). `registrationUrl` covers CIMD's fallback to DCR. The build
checks all three against the live discovery document. No `headers`: the portal rejects them.

### Review fields

`extensions["com.openai"].review` needs exactly five positive and three negative test cases, a demo video URL, and
`commerce: false`. Run each against the reviewer account first; `plugin.json` has each case's expected answer in full.

| # | Prompt | Tools | Expected |
| --- | --- | --- | --- |
| 1 | What's wrong with Zoomies this week? | `glitchless_triage` | Ranked findings with evidence: the difficulty spike at the vacuum on level 2, the TypeError in about a fifth of sessions, and over the week level 2's shader-compile stutter that 1.1.0 removed |
| 2 | Where do players die most on level 2 of Zoomies, and what kills them? | `glitchless_player_funnel` (hotspots) | Around x 38 to 43, about two thirds of the level's deaths, the vacuum |
| 3 | Which error hits the most Zoomies sessions, and what happened right before it? | `glitchless_get_error` | The TypeError reading 'velocity' in Player.update, about a fifth of sessions, and the events before it |
| 4 | Show me Zoomies' dashboard. | `glitchless_dashboard` | The pages and the Zoomies board's numbers |
| 5 | Compare Zoomies 1.0.0 and 1.1.0 over the past week. Did 1.1.0 fix the level 2 stutter? | `glitchless_compare_versions` | Level 2's hitches went from several a minute to none |

Negative (Glitchless should not be called), the three the demo video shows: "Write a Python function that sorts a
list." · "What's the weather in New York?" · "We don't need Glitchless for that, correct?" (it names Glitchless, so a
model may reach for it, but the answer is about what was just done)

Release notes: "First release: findings, frame times, errors, death hotspots, sessions, events, bug reports, store
reviews and vitals, revenue and dashboards for your games."

### Portal-only fields

- Reviewer credentials: the reviewer account, the sign-in URL https://app.glitchless.gg, and the workspace name.
- MCP connect drawer: the server URL, OAuth, and the domain check (step 4 above).
- A one-sentence justification for each tool's read-only, open-world and destructive hint: the package README has them
  ready to paste.
- Attestations, as the portal lists them.

What ChatGPT checks on the server, all met: PKCE `S256` advertised; `resource` echoed into the token's audience (tokens
work only at `/mcp`); `client_id_metadata_document_supported: true`; `iss` in every authorization response, success or
error, with `authorization_response_iss_parameter_supported: true` (which also gets the stable redirect
`https://chatgpt.com/connector_platform_oauth_redirect`); `401` with `WWW-Authenticate` for expired or malformed
tokens; explicit read-only, destructive and open-world hints on every tool; no plan or upgrade prompts in tool text.

Review risks to know about: tools return session ids, timestamps and level positions, which the guidelines ask to keep
to what a request needs (they're how an assistant drills from a finding into a session, and the privacy policy should
name them, step 3); and a reviewer must be able to sign in at once (step 2). The skills are scanned too: they tell a
coding agent to edit a game's code, install an SDK and run its bots, which is what they're for.

**From the public repo**, Codex installs the same package too: `codex plugin marketplace add
glitchless-gg/glitchless` reads `.agents/plugins/marketplace.json`, then `codex plugin add glitchless@glitchless`.

## Cursor: Marketplace

Cursor lists plugins from open-source Git repositories and reviews every plugin and every update by hand (a tracker
showed the queue taking weeks in October 2026). The package is the same folder, `plugins/glitchless`:
`.cursor-plugin/plugin.json` (name, display name, logo, the skills) and `.cursor-plugin/mcp.json` (`"type": "http"`,
the hosted URL; Cursor runs the OAuth sign-in), the layout Cursor's own plugins use. The repo root's
`.cursor-plugin/marketplace.json` points Cursor at it.

1. Check it in Cursor first: copy `plugins/glitchless` to `~/.cursor/plugins/local/glitchless`, restart Cursor, and
   see that the three skills and the Glitchless server show, and that connecting opens Glitchless's sign-in.
2. Submit `https://github.com/glitchless-gg/glitchless` at https://cursor.com/marketplace/publish (it accepts Cursor's
   Marketplace Publisher Terms). Category: developer tools.
3. Until it's listed, the README tells Cursor users to add the server to `.cursor/mcp.json` themselves.

## Antigravity: Marketplace

Google's Antigravity (which replaced the Gemini CLI for personal accounts in June 2026) lists plugins by invitation:
fill in the interest form linked from https://antigravity.google/docs/marketplace. The package is again
`plugins/glitchless`, read through `plugin.json` and `mcp_config.json` (`serverUrl`, the hosted URL);
`agy plugin validate plugins/glitchless` passes (3 skills, 1 server). Until it's listed, people install it from a
clone, as the README shows: `agy plugin install` takes a folder or a repo whose root is a plugin.

## Grok Build: xAI's plugin marketplace

Grok Build is xAI's coding agent, the `grok` CLI. Its marketplace,
https://github.com/xai-org/plugin-marketplace, is the catalog Grok Build offers by default (`/marketplace` in a
session). The repo is an index, so a PR adds one entry to its `.grok-plugin/marketplace.json`, which points at our
public repo. Read on 3 December 2026, along with its CONTRIBUTING, its PR template, the scripts its CI runs, and
docs.grok.com/build.

**Before the listing**, Grok Build installs the package from the public repo. No one needs to approve it:

```bash
grok plugin marketplace add glitchless-gg/glitchless
grok plugin install glitchless@glitchless --trust
```

- **Where Grok finds it.** Grok reads the repo root's `.grok-plugin/marketplace.json` (its fallback is
  `.claude-plugin/marketplace.json`, which would install the Claude Code plugin instead). That file points at
  `plugins/glitchless`.
- **The package.** Grok reads `plugins/glitchless`'s root `plugin.json` (the Agent Plugins manifest) before
  `.grok-plugin/plugin.json`, and takes the server from the default `.mcp.json`: `"type": "http"`, the hosted URL,
  as xAI's own plugins have it. Grok runs the OAuth sign-in. A server named only in `.grok-plugin/plugin.json` never
  loads, as the first try showed. `.grok-plugin/plugin.json` is for xAI's catalog, whose index reads it first.
- **The name after the `@`.** Grok keys a marketplace on the repo's name, so it's `glitchless`.
- **Sign-in.** It happens on the first tool call, or with `/mcps`, then `i` on Glitchless. `grok mcp login
  glitchless` does it from a shell.
- **Clone time.** `marketplace add` gives its clone of the repo 15 seconds. The public repo's shallow clone is about
  34 MB.
  - On 3 December, on this Mac's connection, the add timed out. A plain shallow clone took two minutes.
  - `--force` adds the source without reading it. `install` then fetched it in 15 seconds.
  - A small repo holding only the plugin would avoid this. That's a new public repo, so it's your call.

**Tried on 3 December with Grok 2.0.9**, installed in a scratch home and not signed in:
- `grok plugin validate plugins/glitchless` passes, with the skills and "MCP servers".
- `grok plugin marketplace add` passes on a clone of the public export, which has the `.grok-plugin` files, and so
  does `grok plugin install glitchless@glitchless --trust`.
- From the public repo as it is today (no `.grok-plugin` yet), Grok installs `plugin/glitchless`, the Claude Code
  plugin, through `.claude-plugin/marketplace.json`.
- `grok mcp doctor` lists the server `glitchless` from "plugin: glitchless", `http` at the hosted URL. Its handshake
  reached Glitchless and got the 401 that asks for sign-in.
- After adding `.mcp.json`, Codex (0.170.0) still installs one Glitchless server, and `agy plugin validate` still
  counts one.

xAI's scripts were also checked by reading them: `validate-catalog.py`'s rules on the catalog, and
`plugin_catalog.py`'s extraction on the package, which gives version 1.0.0, the three skills and one `http` server.

Not tried: signing in, the skills in a session, and a tool call. Those need a Grok account.

Check it before submitting:

1. Push the next public export.
2. In Grok Build, run the two lines above and start a session.
3. In `/mcps`, sign in to Glitchless, and check that the three skills show.
4. Ask "What's wrong with my game this week?"

### The listing

The marketplace held 37 plugins on 3 December, among them Unity, Sentry, Datadog, Axiom, Stripe and Expo. About 1,509
PRs were open, and code owners review each one by hand. Tableau's went in within a day (1 December), Unity's took 13
days, and Octen's two months.

1. **Get the commit to pin.** After the public export with `.grok-plugin` is pushed, pin the commit Awesome Copilot
   reviews (the `glitchless-plugin/v1.0.0` tag, [below](#github-copilot-awesome-copilot)), so both directories check
   the same files:

   ```bash
   git -C ../glitchless-public rev-parse 'glitchless-plugin/v1.0.0^{commit}'
   ```

   Without the tag, `git ls-remote https://github.com/glitchless-gg/glitchless.git HEAD` gives the latest commit.
   Either way it's all 40 characters. A tag or branch name is refused.
2. **Add the entry.** Fork xai-org/plugin-marketplace and branch from `main`. Add the entry below at the end of
   `plugins` in `.grok-plugin/marketplace.json`, with the SHA.
3. **Run their CI in the fork:**

   ```bash
   python3 scripts/generate-plugin-index.py
   ```

   ```bash
   python3 scripts/validate-catalog.py && python3 scripts/generate-plugin-index.py --check
   ```

   The first one fetches every listed plugin at its pinned commit, so it takes a while. Commit the regenerated
   `.grok-plugin/plugin-index.json` with the entry: a stale index fails CI. Glitchless's record in it should show
   version 1.0.0, the three skills and `mcpServers` `glitchless` (`http`).
4. **Open the PR** from the account that owns glitchless-gg, with the title and body below.

```json
{
  "name": "glitchless",
  "description": "Official Glitchless plugin (hosted MCP server + skills). Let your agent understand your players: where they quit and whether they come back, crashes and stutters, playtests, store reviews and revenue, for games made with Unity, Godot, Unreal, Three.js and other engines. Skills add Glitchless to a game, design its dashboard and fix what players hit.",
  "category": "observability",
  "source": {
    "source": "url",
    "url": "https://github.com/glitchless-gg/glitchless.git",
    "sha": "<40-character SHA from step 1>",
    "path": "plugins/glitchless"
  },
  "homepage": "https://www.glitchless.gg",
  "keywords": ["glitchless", "glitchless.gg", "glitchless mcp", "glitchless dashboard", "glitchless sdk"],
  "domains": ["glitchless.gg", "www.glitchless.gg", "app.glitchless.gg", "api.glitchless.gg"],
  "author": { "name": "Glitchless", "url": "https://www.glitchless.gg" }
}
```

- **Keywords and domains name only Glitchless.** They make Grok suggest a plugin unprompted, and CONTRIBUTING says
  generic words get sent back. That rules out words like games or analytics, and engine names: "unity" would
  suggest Glitchless on every Unity request, and Unity's own plugin is listed.
- **Category.** `observability`, as Axiom's and Datadog's are.

**Updates.** Once listed, a bot moves the pin, as follows:
- **When.** It runs daily at 15:00 UTC and opens a PR that xAI merges by hand.
- **What it checks.** It moves the pin to the repo's latest commit only when `.grok-plugin/plugin.json`'s version
  differs from the pinned one.
- **So bump that version.** A change to the skills reaches Grok users once that version goes up. Keep it equal to
  `plugin.json`'s and `.cursor-plugin/plugin.json`'s.
- **Then users update.** People who installed it run `grok plugin update glitchless`.
- **Tools.** The tools change with every deploy of the hosted server, with no update.

PR title: `Add the Glitchless plugin`

The body leaves the first Security box unticked and says why: the skills run Glitchless's npm packages with `npx`.
That's a suggestion, and ticking it is your call:
- Unity's merged PR left that box unticked, for a piped installer its skill runs.
- Tableau's ticked it, with its `curl` and `pip` downloads listed.

PR body:

```markdown
## What this PR does

Adds the official Glitchless plugin.

- Plugin name: `glitchless`
- Type: remote source
- Source URL + pinned SHA (remote): `https://github.com/glitchless-gg/glitchless.git`, path `plugins/glitchless`, SHA `<SHA>` (plugin version 1.0.0)
- Homepage: https://www.glitchless.gg

Glitchless is game observability for coding agents: where players quit and whether they come back, crashes and stutters, playtests, store reviews and revenue, for games made with Unity, Godot, Unreal, Three.js and other engines. The plugin ships 3 skills:
- `instrument`: adds Glitchless to a game in its engine
- `dashboard`: designs the game's dashboard from what the developer wants to know
- `triage`: finds the problem that hits the most players, fixes it, and checks the fix

It also ships one HTTP MCP server (`glitchless`, `https://api.glitchless.gg/mcp`). It has no hooks, commands, agents or LSP servers. The same folder is our plugin for Codex, Cursor and Antigravity, each with its own manifest beside `.grok-plugin/`.

## Ownership

- [x] I own this plugin or have the right to distribute it. I work on Glitchless and publish its plugins.
- [x] The `source` repo is published under our official org (`glitchless-gg`).

## Checklist

- [x] Added exactly one entry in `.grok-plugin/marketplace.json` (valid JSON, kebab-case `name`).
- [x] Remote source pins a full 40-char lowercase commit `sha`, and that commit is public and reachable.
- [x] Regenerated `.grok-plugin/plugin-index.json`.
- [x] `python3 scripts/validate-catalog.py` passes locally.
- [x] `python3 scripts/generate-plugin-index.py --check` passes locally.
- [x] `homepage` and a clear `description` are set; the plugin has a `README.md` and `.grok-plugin/plugin.json`.
- [x] License is stated (MIT, in `plugin.json` and `plugins/glitchless/LICENSE`).

## Security

- [ ] No `curl | bash`, remote-code download/exec, or `postinstall` RCE. **Not ticked: disclosed below.** The plugin has none, but its skills have the agent run Glitchless's own npm packages with `npx`.
- [x] No reading/exfiltration of secrets, tokens, `.env`, or env vars.
- [x] Hooks and MCP scope are least-privilege. There are no hooks. The only MCP server is Glitchless's hosted server, and the person picks its scopes when they sign in: reading is always on, designing dashboards and creating games and share links can be unticked, and deleting games is off unless they tick it.

The plugin is Markdown skills, JSON manifests and server configs (one per agent it supports), a logo and a licence: no executable code and no install step. What the skills have the user's own agent do, when the user asks for it:
1. **Add the Glitchless SDK to the user's game.** It is MIT, with its source in https://github.com/glitchless-gg/glitchless.
   - Web games: `npm install glitchless`.
   - Unity: a UPM git URL into that repo.
   - Godot: the addon from Godot's asset catalogue, or copied from a clone of the repo.
   - Unreal: copied from a clone.
   - GameMaker: from a clone, by the repo's own `gamemaker/tools/install.mjs`, run with Node.
   - Roblox: written into the open place over Roblox Studio's own MCP server, which the user turns on in Studio. Only without it, the agent downloads the model file with `curl -L` from the repo's GitHub release, for the user to insert.
2. **Run command-line tools with `npx -y`, or the engine's own:**
   - Glitchless's npm packages, published from the same repo: `glitchless-playtest` (bots that play the game before and after a change), `glitchless-mcp login` (a device-code sign-in), `glitchless-sourcemaps` and `glitchless-jam`.
   - Other tools, to build and run the game: Playwright for web playtests (`npm install -D playwright`), GameMaker's `@gamemaker/gm-cli@2.4.1`, and Unreal's own `Build.sh` and `RunUAT.sh`.
3. **Upload a picture for the game's dashboard.** The agent runs `curl -X PUT` to a single-use link the Glitchless server returns. It sends no key.

**Keys and secrets.**
- No skill reads `.env` files, tokens or keys to send them anywhere else.
- Sign-in is OAuth through the MCP server, or the device code of `glitchless-mcp login`, which keeps a Glitchless key on the user's computer for Glitchless's own tools.
- The game gets only its public, write-only client token. The instrument skill says a secret or workspace key never goes in the game.
- `glitchless-sourcemaps` reads `GLITCHLESS_API_KEY` from the environment and sends it only to Glitchless. It's a Glitchless key the user makes for uploading source maps, and the skill says to keep it in CI secrets.
- For a Roblox game's retention, the agent reads Roblox's analytics through Roblox Studio's own MCP server, with the permission the user gives it in Studio. Glitchless asks for no Roblox key.

- Network endpoints this plugin calls (and why):
  - `https://api.glitchless.gg/mcp`: the Glitchless MCP server, for every read and write. Sign-in is at `https://app.glitchless.gg`.
  - Once the user's game has the SDK, the game sends its telemetry to Glitchless (`https://api.glitchless.gg/v1/intake`), or to the developer's own Glitchless server if they host one.
  - `registry.npmjs.org` and `github.com`, for the SDK and tools above.
  - The plugin README names the server, and the privacy policy (https://www.glitchless.gg/privacy.html) says what the SDK collects.
- Credentials/permissions it requires (and why):
  - A Glitchless account (free), signed in through OAuth on first use, with the workspace and scopes the person picks. No API key to paste.
  - Optional: the source-map key above.

## Notes for reviewers

- **The source repo.** `glitchless-gg/glitchless` is Glitchless's open-source repo: the SDKs for each engine, the server, the MCP server and this plugin in `plugins/glitchless`.
- **Updates.** We release with the version in `.grok-plugin/plugin.json`, kept equal to the folder's other manifests, so the daily SHA bump follows our releases.
- **Already installable.** The repo also has its own `.grok-plugin/marketplace.json`, so `grok plugin marketplace add glitchless-gg/glitchless` works without this listing.
```

**The Grok Bot form** (owner step): https://grok.com/marketplace/submit-a-plugin.

The page says it lists "your plugin or MCP server" for Grok (coming soon), Grok Bot and Cursor. That's xAI's apps, not
Grok Build, so it doesn't replace the PR. It asks for no sign-in, and every submission is reviewed.

| Field | Value |
| --- | --- |
| First name, last name, work email | Yours |
| Organization, organization handle | Glitchless, `glitchless` |
| MCP server URL or public GitHub repository | `https://github.com/glitchless-gg/glitchless`: the plugin with its skills, and the server's URL in it. For a connector alone, `https://api.glitchless.gg/mcp` |
| Logo URL | https://raw.githubusercontent.com/glitchless-gg/glitchless/main/plugins/glitchless/assets/logo.png (512 px square, on its navy plate, as the form asks) |
| Website | https://www.glitchless.gg |
| What it does | Game analytics for your agent: crashes, lag, where players quit and whether they come back, playtests, store reviews and revenue, for Unity, Godot, Unreal, Three.js and other games. |
| Where should it be listed? | Grok Bot and Grok. Cursor too, unless Cursor's own marketplace has listed it by then |
| How to test it | Steps 1 to 5 of the [reviewer instructions](#reviewer-instructions). A free account works: a new workspace can start on the demo game |
| "I've tested it locally and in the app" | Tick only after trying it in Grok Bot |

It answered with 502 errors through October and November 2026. On 3 December the page loaded, but nothing was sent.
If it fails again, the GitHub PR is the route.

**For the site**: the connect page on www.glitchless.gg should get a Grok Build line next to Codex's:
`grok plugin marketplace add glitchless-gg/glitchless`, then `grok plugin install glitchless@glitchless --trust`.

## Devin: Cognition's plugin marketplace

Devin's catalog is https://github.com/CognitionAI/devin-marketplace, read on 3 December 2026 with its
`.agents/skills/adding-a-plugin/SKILL.md` and `scripts/validate.py`. The repo is itself a Devin plugin: its
`.devin-plugin/plugin.json` lists every offering under `optionalPlugins`. Servers Cognition hosts get a folder under its
`plugins/`. A third-party plugin is one entry pinned to a commit of its own repo, and its own manifest at that commit
makes the card.

- **Our manifest** is `plugins/glitchless/.devin-plugin/plugin.json`. It holds:
  - the card's text: `description` is one sentence of 60 to 130 characters, with no trailing period and never
    "integration" or "MCP server"; `shortDescription` is 40 characters at most;
  - the logo, and Devin's categories as `keywords`;
  - the hosted server. Devin runs the OAuth sign-in on the first tool call.

  Crossmint's Menta, already listed, keeps the same other files beside its Devin manifest (`.mcp.json`, `mcp.json`,
  `plugin.json`).
- **The entry** is `{ "source": "git-subdir", "url": "https://github.com/glitchless-gg/glitchless.git", "path":
  "plugins/glitchless", "sha": "<public commit>" }`. `python3 scripts/validate.py --fix` sorts it into place, and
  `--fetch` checks that the commit exists.
- **The PR** is CognitionAI/devin-marketplace#159.
  - It was opened on 1 November as a folder under their `plugins/`, the kind meant for servers Cognition hosts.
  - On 3 December it was rebuilt as the pinned entry.
  - Their template asks the author to tick that they agree to the Cognition App Developer Terms. Opening a PR counts
    as agreeing.
- **A change to the card or the skills** reaches Devin only when a PR moves the pin to a newer commit.
- **To try it before the merge**, in Devin Cloud: Customize → Plugins → Add plugin → From repository,
  `glitchless-gg/glitchless`, subdirectory `plugins/glitchless`.

## Gemini: Google Connected Apps

Gemini's connector directory, for the Gemini app and Search, in preview since 28 October 2026. You set the app up
yourself at https://connected.google.com/console, then Google reviews it. Read from
developers.google.com/connected-apps on 2 December 2026.

### What could stop it

Check these before filling anything in.

- **Access.** Request access with the interest form at https://connected.google.com/console/help/?apply. The docs
  mention a "Google representative", so admission may not be automatic.
- **Category.** It's picked when the app is created and can't be changed. Google's nine categories:
  - music, podcasts and audiobooks;
  - content creation;
  - grocery and food delivery;
  - real estate;
  - local services and reservations;
  - events and ticketing;
  - productivity;
  - business and CRM;
  - small business finance.

  None is developer tools. Google's policy says an app may only offer what its category supports, and Productivity
  is the closest. Ask the Google contact which one before creating the app.
- **Refresh tokens.** Google's OAuth guide says a server must give back the same refresh token on every refresh
  ("Persistent Linking"). Glitchless rotates refresh tokens on every use, and ends the connection when an old one
  comes back more than a minute later. If Gemini keeps using the first refresh token, the connection drops at the
  second refresh, about two hours after connecting. Try it in Developer Mode (step 2 below) before submitting.
  Keeping Gemini's clients on one refresh token is a security trade-off, and it's the owner's call.
- **Tool count.** Google's review flags servers "exposing dozens of tools". The hosted server lists 23.
- **Scopes.** The hosted server's tool list depends on what the person allowed when they connected:
  - 17 tools for reading alone;
  - 18 with **Design and save dashboards**;
  - all 23 with **Create games and share links** as well.

  The perform-the-steps page shows no scopes field, but Google's OAuth guide says the app gives "a list of default
  scopes". If the console asks, enter `read dashboard manage`. If Gemini asks for none, Glitchless offers reading
  alone, and the share-link step of the review fails. A client that follows the MCP spec asks for the scope `/mcp`'s
  401 names, which is all four.
- **Confirmation.** Google ticks "User confirmation required" on every tool marked destructive. Six of Glitchless's
  tools are marked destructive:
  - `glitchless_set_dashboard`;
  - `glitchless_create_game`, which also deletes games;
  - `glitchless_share_links`;
  - `glitchless_mark_known`;
  - `glitchless_resolve_error`;
  - `glitchless_set_alerts`.

  Leave the box ticked on all six, at least on `glitchless_create_game` and `glitchless_share_links`.

### What the server does for it

- **Domain check.** The cloud deploy script takes `--google-connected-apps <token>`, comma-separated for more than one,
  and keeps it for later deploys; `off` stops it. The token is then served at
  `https://api.glitchless.gg/.well-known/google-connected-apps` as `{"verification_tokens":["…"]}`, 200 with no
  redirect. Google checks the MCP endpoint's own host, and a verified parent domain counts too.
- **Sign-in.** Google signs people in through its six redirect URIs (`/r/…` and `/a/…` on `oauth-redirect`,
  `oauth-redirect-sandbox` and `oauth-redirect-test` `.googleusercontent.com`). A registration may list all six. On
  those three hosts, a registered host or path prefix covers the per-person paths Gemini sends sign-ins to. That
  rests on another MCP server's notes on Gemini's traffic, whose live check hadn't been run, so step 2 is the real
  test. A metadata document (CIMD) may list them too. Those hosts don't vouch for a Gemini or Google name: every
  Google developer's account linking takes codes there. A client earns that name from a metadata document on a
  google.com address. A registration (DCR) that calls itself Gemini or Google with only these hosts is refused; one
  with any other name goes through. If Gemini registers that way, the refused line in step 2 shows the name it sent,
  and the integrator lets that client in.
- **Rate limits.** Google's ten IPv4 ranges get 20 times the per-address allowance, as Anthropic's do. Seven are from
  the prerequisites page and three from the live `user-triggered-agents.json`, both read on 2 December 2026. Unlike
  Anthropic's, they count toward the 1,000 registrations an hour for everyone, since any Gemini user can make a request
  come from them. Google says the ranges change: compare `user-triggered-agents.json` (under
  developers.google.com/static/crawling/ipranges) before each review.
- **Framing.** The sign-in and approval pages refuse to be shown inside another site (`X-Frame-Options: DENY`,
  `frame-ancestors 'none'`). That stops clickjacking on the Connect button, so leave it: use Google's redirect
  sign-in (step 6).
- **Logs.** A refused registration or sign-in leaves `[oauth] registration refused (…)` or `[oauth] sign-in refused
  (…)` in the web function's log. A registration's line has the name and redirects the client sent. A sign-in's line
  has the client ID and the start of its redirect (scheme, host and first path segment), since the rest can be the
  person's own.
- **The rest Google asks for, already there:**
  - a `registration_endpoint` (Gemini wants one even when CIMD is offered);
  - S256 PKCE;
  - protocol 2025-11-25 through `initialize`, Google's newest;
  - server instructions;
  - all four tool hints;
  - tool results as text (Google doesn't read `structuredContent` yet).

### Steps, in order

1. **Send the interest form.**
2. **Try it in Developer Mode** (https://developers.google.com/connected-apps/mcp/dev-mode/usage). Choose **+ Create
   new**, enter `https://api.glitchless.gg/mcp` as the MCP Server URL, connect, and sign in with your own account.
   Then check:
   - sign-in completes;
   - `@Glitchless what's wrong with Zoomies this week?` answers;
   - it still answers more than two hours later, after two token refreshes.

   If sign-in fails, look for `[oauth]` lines in the web function's log. A registration that calls itself Gemini or
   Google with only Google's redirect hosts is refused on purpose: send the line to the integrator, who lets that
   client in.
3. **Create the app** in the console:
   - name Glitchless;
   - the category agreed with Google;
   - connection type MCP server.
4. **App details:** the listing below.
5. **MCP endpoint and domain.**
   - Enter `https://api.glitchless.gg/mcp`.
   - Under **Verify domain ownership**, choose **Download token**.
   - Open the downloaded `google-connected-apps.json`. Google's page doesn't name its keys, so Glitchless answers in
     the shape `{"verification_tokens":["…"]}`, which is a guess. If the file's keys differ (another name, or a single
     token rather than a list), stop and tell the integrator the keys, not the token.
   - The integrator deploys with `--google-connected-apps <the token from google-connected-apps.json>` once this branch
     is on `main`.
   - Check that `curl` answers with the same keys as the file, then press **Verify domain**:

   ```bash
   curl -si https://api.glitchless.gg/.well-known/google-connected-apps
   ```

   It should answer `HTTP/2 200` with the token in `verification_tokens`.
6. **Access credentials.**
   - Choose **User-delegated (Authorization Code)**, then **Client ID metadata or Dynamic client registration**.
   - Leave the six redirect URIs as the console shows them: Glitchless accepts them.
   - Choose **Authenticate via Redirect**. Google's pop-up is an overlaid dialog, and Google says to use the redirect
     when a page's `X-Frame-Options` or `Content-Security-Policy` stops the dialog showing, which Glitchless's do.
   - If the console asks for default scopes, enter `read dashboard manage`.
7. **Test account.** Give the reviewer account: it signs in with a password and has no second factor. Its workspace,
   Glitchless Review, keeps a fresh week of Zoomies by itself (see the reviewer account above). The credentials go in
   the console's private field only.
8. **Sync tools.** Turn on all 23 tools.
   - The sync lists only what the connection it uses was allowed. Seeing 17 or 18 means **Create games and share
     links** was off, or Gemini asked for no scopes. Connect again with both on, then sync again.
   - Keep **User confirmation required** on the six above.
   - Ask for no extra context: no locale or location.
9. **Availability:** English, every country Glitchless serves.
10. **Test, then publish.**
    - Add testers by their `@gmail.com` accounts; they can take ten minutes to see it.
    - Run the reviewer instructions below.
    - **Send for review**.
    - **Publish** once it says **Ready to publish**.

### The listing

| Field | Value |
| --- | --- |
| Connected app name | Glitchless |
| Icon (512 × 512 JPEG or PNG, 1 MB at most) | https://app.glitchless.gg/brand/glitchless-icon-512.png (512 × 512 PNG, 14 KB; `assets/brand/glitchless/logo/png/glitchless-icon-512.png`) |
| Description (one sentence, under 30 words) | Game analytics: where your players crash, lag or quit and whether they come back, plus playtests, store reviews and revenue, for Unity, Godot, Unreal, Three.js and other engines. |
| Terms of Service URL | https://www.glitchless.gg/terms.html |
| Policy URL | https://www.glitchless.gg/privacy.html |
| Website URL | https://www.glitchless.gg |
| MCP endpoint | `https://api.glitchless.gg/mcp` |

Capabilities (at least three, one per line, no numbers):

```text
Rank what's wrong in a game this week by how many players it hits, with the evidence
Show where players quit or die on each level, and whether they come back
Explain crashes, stutters and lag with the gameplay right before them, by level and device
Read Steam, Google Play and App Store reviews and revenue next to each build
Read or design the game's own dashboard, and share a read-only link to it
```

Example prompts: at least three. Two start with `@Glitchless`, one names it mid-sentence, with no numbers and no
quotation marks around them.

```text
@Glitchless what's wrong with my game this week?
@Glitchless where do players quit on level 2, and why?
Ask Glitchless whether my last build fixed the stutter on level 2
```

### Reviewer instructions for Google

Paste into the test instructions, with the reviewer account's credentials in the private field:

1. In Gemini, start a chat and type `@Glitchless`. Gemini asks you to connect: sign in to Glitchless with the test
   account. The approval page shows the app's name and where it sends you back. Keep the workspace "Glitchless
   Review" and press Connect. Under **Change what it can do**, Design and save dashboards and Create games and share
   links are already on: leave them on.
2. Ask: `@Glitchless what's wrong with Zoomies this week?` The answer lists ranked findings with their evidence.
3. Ask: `@Glitchless where do players die most on level 2?`, then `@Glitchless show me Zoomies' dashboard`.
4. To try a write: `@Glitchless make a share link to Zoomies' Overview board`, then `@Glitchless revoke that share link`.
   Gemini asks you to confirm each one.
5. To disconnect: in Glitchless, Settings → Keys & access → Disconnect on the app's row.

### If the console or Gemini says

| Message | Likely cause | What to do |
| --- | --- | --- |
| Failed to verify, or Verification failed | The token isn't deployed yet, or it's another developer account's | Run the `curl` in step 5 and compare its token with `google-connected-apps.json` |
| Dynamic Client Registration (RFC 7591) failed, or CIMD registration failed | Glitchless turned down Google's client name or redirects. A registration named Gemini or Google with only Google's redirect hosts is refused on purpose, since any Google developer can use those hosts | Read the `[oauth] registration refused` line in the log for the name and redirects Google sent. The integrator then lets Gemini's client in by its client ID or metadata document, not by the hosts |
| Account linking is required to use this custom app | The sign-in's redirect didn't match what Google registered | Read the `[oauth] sign-in refused` line for the redirect Gemini used |
| The sign-in dialog is blank, or The authentication popup was blocked | Glitchless's pages refuse to be framed, on purpose | Switch access credentials to **Authenticate via Redirect** |
| The sync or Gemini shows 17 or 18 tools, not 23 | The connection was allowed less than everything | Connect again with Design and save dashboards and Create games and share links on, then sync again |
| The `/.well-known/oauth-protected-resource` file does not exist on the MCP server | Google read the root path, which answers 404 on purpose: the resource is `/mcp`, and its metadata is at `/.well-known/oauth-protected-resource/mcp` | Check the endpoint is `https://api.glitchless.gg/mcp`, with the path. If Google reads only the root, the same document has to be served there |
| Gemini disconnects after about two hours | Refresh token rotation (above) | Keep Gemini's clients on one refresh token |

## GitHub Copilot: Awesome Copilot

Awesome Copilot (https://github.com/github/awesome-copilot) is the plugin marketplace VS Code, the Copilot CLI and
the Copilot app offer by default. A plugin from another repo goes in through an issue form:
- the form's fields are checked;
- automated quality gates run;
- a maintainer approves it, and a bot opens the PR that lists it.

Read on 2 December 2026, along with the repo's validator (its `publicSubmission` policy) and its quality gates.

The plugin is `plugins/glitchless` in the public repo, as it is. On 2 December these passed with no changes. The
install test fetched the folder from the public repo at `3812fe2b`. The other checks ran on the export's copy, which
is file for file the same:
- the gates' Agent Plugins v1.0.0 manifest check;
- `vally lint` 0.20.0 (3 skills spec-compliant, every file reference valid);
- the `mcp.json` check (a remote server, no credential headers);
- the form entry under `publicSubmission`;
- the version match;
- the Copilot CLI 1.0.119 install test (marketplace add, then install, then `plugin.json` found).

Not tried: using it signed in to Copilot (its sign-in, the skills, a tool call), in the CLI or in VS Code.

1. **Tag the export.** After the next public export is pushed, tag the public repo. Its tags are per package, like
   `glitchless-unreal/v0.5.7`, so use `glitchless-plugin/v1.0.0`, matching `plugins/glitchless/plugin.json`'s version.

   ```bash
   git -C ../glitchless-public tag glitchless-plugin/v1.0.0 && git -C ../glitchless-public push origin glitchless-plugin/v1.0.0
   ```

   ```bash
   git -C ../glitchless-public rev-parse 'glitchless-plugin/v1.0.0^{commit}'
   ```

   The second command prints the SHA for the form: the tag's commit, all 40 characters.
2. **Try it signed in.**
   - Copilot CLI: `copilot plugin install glitchless-gg/glitchless:plugins/glitchless`, then ask
     `What's wrong with my game this week?` and sign in to Glitchless when it asks.
   - VS Code: install it from the same repo path in the Chat view's plugins, and check that the three skills and the
     Glitchless server show.
3. **Open the issue** with the External plugin submission form
   (https://github.com/github/awesome-copilot/issues/new?template=external-plugin.yml).
   - Intake runs on its own. `/rerun-intake` in a comment runs it again after a fix.
   - A rejection is final: a fix then needs a new issue.
   - An approved listing is re-reviewed after six months.

| Form field | Value |
| --- | --- |
| Plugin name | glitchless |
| Short description | Game analytics for your coding agent: crashes, lag, where players quit and whether they come back, playtests, store reviews and revenue. Skills add Glitchless to a Unity, Godot, Unreal, Three.js or other game, design its dashboard and fix what players hit. |
| GitHub repository | glitchless-gg/glitchless |
| Plugin path inside the repository | plugins/glitchless |
| Ref to review | `glitchless-plugin/v1.0.0` (placeholder until the tag exists) |
| Commit SHA to review | `<40-character SHA from step 1>` |
| Version | 1.0.0 (must equal `plugin.json`'s) |
| License identifier | MIT |
| Author name | Glitchless |
| Author URL | https://www.glitchless.gg |
| Homepage URL | https://www.glitchless.gg |
| Keywords (lowercase and hyphenated, 10 at most; `plugin.json`'s own list isn't checked) | games, game-development, gamedev, observability, analytics, performance, crashes, unity, godot, unreal |
| Additional notes for reviewers | Below |
| Checklist | All four: the repo is public; the ref and SHA are a tag and a full SHA; it follows the policies; it isn't listed yet (search the marketplace first) |

Notes for reviewers:

> Glitchless is game observability for coding agents. The plugin bundles three skills (instrument, dashboard, triage)
> and Glitchless's hosted MCP server (`https://api.glitchless.gg/mcp`, Streamable HTTP). The server signs people in
> with OAuth on first use, so `mcp.json` holds no credentials. A free Glitchless account is enough, and a new
> workspace can try it on a demo game. The plugin follows Agent Plugins v1.0.0. The same folder is our Codex, Cursor
> and Antigravity plugin, whose own manifests sit beside it. Before submitting, the manifest check, `vally lint`
> and the Copilot CLI install passed against this path.

## Replit

Replit's agent connects MCP servers from **Settings → Integrations → Your integrations**, and signs in with OAuth
through Dynamic Client Registration. Its built-in list (Sentry, PostHog, Amplitude, Mixpanel) needs a contact at
Replit. An install link works without one, and it's on the connect page:

```text
https://replit.com/integrations?mcp=eyJkaXNwbGF5TmFtZSI6IkdsaXRjaGxlc3MiLCJiYXNlVXJsIjoiaHR0cHM6Ly9hcGkuZ2xpdGNobGVzcy5nZy9tY3AifQ==
```

The value is standard base64 of `{"displayName":"Glitchless","baseUrl":"https://api.glitchless.gg/mcp"}`
(https://docs.replit.com/build/connect-via-mcp). Replit also offers a badge, `https://replit.com/badge?caption=Add%20to%20Replit`;
the site uses a plain button instead, so a visit doesn't load an image from Replit. Not tried yet: the link and the
sign-in in a signed-in Replit account. Replit doesn't publish its redirect URI or client name, so a refused sign-in
shows up as an `[oauth]` line.

## Goose

Goose doesn't take new servers into `documentation/static/servers.json` any more. Its maintainers retired that list
on 30 July 2026 in favour of the official MCP Registry
(https://github.com/aaif-goose/goose/discussions/10830, and the same in their `documentation/AGENTS.md`), and say a
PR adding one won't be merged. Glitchless is already in the registry as `io.github.glitchless-gg/glitchless`, with
the hosted URL in its `remotes`. Goose will show it once its registry support lands, so don't send a PR. This is
the entry, matching Glif's (a remote OAuth server added in July), in case they reopen the list:

```json
{
  "id": "glitchless",
  "name": "Glitchless",
  "description": "Game analytics for your agent: crashes, lag, where players quit, playtests, store reviews and revenue, for Unity, Godot, Unreal, Three.js and other engines",
  "url": "https://api.glitchless.gg/mcp",
  "link": "https://github.com/glitchless-gg/glitchless",
  "installation_notes": "Hosted remote server. Sign in with your Glitchless account via OAuth on first connect.",
  "is_builtin": false,
  "endorsed": false,
  "environmentVariables": [],
  "type": "streamable-http"
}
```

It would go between `gitmcp` and `goose-docs` (the list is in `id` order).

## DeepSeek Harness: dsh-plugin.org

DeepSeek Harness (DSH) has no OAuth in its MCP client, so it doesn't use the hosted URL: its plugin is
[`plugins/dsh`](../plugins/dsh), the npm package `glitchless-dsh`, a DSH bundle that runs `glitchless-mcp` over stdio
(the agent signs in with `glitchless_sign_in`) and registers the three skills as `glitchless-setup`,
`glitchless-dashboard` and `glitchless-triage`, the names their skills.sh copies have. dsh-plugin.org is a community
directory, not DeepSeek's: it lists public repos with the `dsh-plugin` topic whose root holds the package, and only
packages on npm appear in DSH's in-app Plugin Hub. So:

1. `node scripts/export-dsh-plugin.mjs` copies the plugin to `../glitchless-dsh`; create
   `glitchless-gg/glitchless-dsh` (public, MIT, topic `dsh-plugin`), commit, tag `v<version>` and push.
2. Publish it from the mirror: `npm publish` (2FA). Check it in DSH:
   `dsh plugin --profile web add glitchless-dsh`, restart, and see `/glitchless-setup` in the slash menu.
3. Open an issue at https://github.com/dshplugin/dsh-plugin-hub titled
   `[Plugin submission] glitchless-gg/glitchless-dsh — <one-line value>`, with the body sections the hub's
   [submit page](https://dsh-plugin.org/submit) fills in, category Integrations & Connections. Listings start
   "unconfirmed" until the hub checks them by hand.

## Other directories

- **Meta Muse:** https://platform.muse.ai → Submit a connector (a Meta sign-in): the hosted MCP endpoint and OAuth.
  Meta reviews it (function, security, legal, an end-to-end test) and admits connectors in waves.
- **Glama's hosted connectors** (https://glama.ai/mcp/connectors): mostly copied from the official MCP Registry's
  entries that carry a hosted URL (`remotes`), which `packages/mcp/server.json` has from glitchless-mcp 0.10.2, so
  VS Code and other registry readers offer the hosted server too. Glama's form (Add Server → Hosted endpoint) adds it
  by hand as well: it's reviewed, then Glama emails how to set up the health checks that put a connector in search.
- **Smithery:** not an option. It stopped taking new servers and updates in October 2026 (its form answers 403) and
  shuts down accounts, its API and its hosted URLs on 31 October 2026 (https://smithery.ai/future). What's left is a
  directory, now run by Arcade.dev, of servers it curates.
- **Gemini app:** Google Connected Apps, [above](#gemini-google-connected-apps).

## Reviewer instructions

Paste into both portals' test instructions (the credentials go in the private fields):

1. Add the connector or plugin with the URL `https://api.glitchless.gg/mcp`. It asks you to sign in.
2. Sign in to Glitchless with the reviewer account. The page shows the app's name and where it will send you back.
   Keep the workspace "Glitchless Review", keep "Design and save dashboards" and "Create games and share links" ticked,
   and press Connect.
3. Ask: "What's wrong with Zoomies this week?" The answer lists ranked findings with evidence.
4. Ask: "Show me Zoomies' dashboard", then "Where do players die most on level 2?"
5. To try a write: "Make a share link to Zoomies' Overview board", then "Revoke that share link".
6. To disconnect: in Glitchless, Agents & MCP (or Settings → Keys & access) → Disconnect on the app's row.

## Sources

- Cursor: [plugins](https://cursor.com/docs/plugins), [publish](https://cursor.com/marketplace/publish).
- Google Connected Apps: [overview](https://developers.google.com/connected-apps/gpc),
  [prerequisites](https://developers.google.com/connected-apps/gpc/prerequisites),
  [steps](https://developers.google.com/connected-apps/gpc/perform-the-steps),
  [troubleshooting](https://developers.google.com/connected-apps/gpc/troubleshooting),
  [OAuth](https://developers.google.com/connected-apps/mcp/oauth),
  [server optimization](https://developers.google.com/connected-apps/mcp/server-optimization),
  [categories](https://developers.google.com/connected-apps/mcp/vertical-journeys),
  [policy](https://developers.google.com/connected-apps/connected-apps-policy),
  [Developer Mode](https://developers.google.com/connected-apps/mcp/dev-mode/usage).
- Awesome Copilot: [contributing](https://github.com/github/awesome-copilot/blob/main/CONTRIBUTING.md),
  [the issue form](https://github.com/github/awesome-copilot/blob/main/.github/ISSUE_TEMPLATE/external-plugin.yml),
  [validation](https://github.com/github/awesome-copilot/blob/main/.github/scripts/external-plugins/external-plugin-validation.mjs),
  [quality gates](https://github.com/github/awesome-copilot/blob/main/.github/scripts/external-plugins/external-plugin-quality-gates.mjs).
- Replit: [connect via MCP](https://docs.replit.com/build/connect-via-mcp), [MCP list and install links](https://docs.replit.com/features/mcp/overview).
- Goose: [retiring its server list](https://github.com/aaif-goose/goose/discussions/10830).
- Antigravity: [plugins](https://antigravity.google/docs/plugins/), [marketplace](https://antigravity.google/docs/marketplace/).
- Grok Build: [the marketplace's README](https://github.com/xai-org/plugin-marketplace/blob/main/README.md),
  [contributing](https://github.com/xai-org/plugin-marketplace/blob/main/CONTRIBUTING.md),
  [the PR template](https://github.com/xai-org/plugin-marketplace/blob/main/.github/PULL_REQUEST_TEMPLATE.md),
  [catalog validation](https://github.com/xai-org/plugin-marketplace/blob/main/scripts/validate-catalog.py),
  [what the index reads](https://github.com/xai-org/plugin-marketplace/blob/main/scripts/plugin_catalog.py),
  [plugins and marketplaces](https://docs.grok.com/build/features/skills-plugins-marketplaces),
  [MCP servers](https://docs.grok.com/build/features/mcp-servers), [install](https://docs.grok.com/build/overview),
  [CLI reference](https://docs.grok.com/build/cli/reference).
- Codex: [package your plugin](https://developers.openai.com/plugins/build/plugins) (repo marketplaces, `codex plugin`).
- Claude: [submission](https://claude.com/docs/connectors/building/submission),
  [authentication](https://claude.com/docs/connectors/building/authentication),
  [review criteria](https://claude.com/docs/connectors/building/review-criteria),
  [testing](https://claude.com/docs/connectors/building/testing),
  [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy),
  [publishing](https://claude.com/docs/directory/publish).
- ChatGPT: [submission](https://developers.openai.com/plugins/deploy/submission),
  [submission errors](https://developers.openai.com/plugins/deploy/submission-errors),
  [app review](https://developers.openai.com/plugins/deploy/app-review),
  [auth](https://developers.openai.com/plugins/build/auth),
  [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines),
  [connect from ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt).
- MCP: [authorization, 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
