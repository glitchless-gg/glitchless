# Directory listings

The directories and listing sites that AI answers cite for the questions game developers ask (checked 29 October
2026), and what to paste into each. Every text comes from [COPY.md](COPY.md). The owner submits: each needs an
account, and a listing is public the moment it's approved.

The sources AI trusted, by question:

- **"Best game analytics for indie devs"**: list sites (Toolradar, WifiTalents, FitGap, PeerPush).
- **"GameAnalytics alternatives"**: AlternativeTo and StackShare.
- **Godot crash reporting and analytics**: the Godot Asset Library and the Godot forum, where Sentry and Bugnet are.
- **"MCP server for game analytics"**: GameAnalytics' own MCP server, then lobehub, mcp.so and Glama.
- **Rechecked in ChatGPT, claude.ai and Gemini on 7 December 2026**, "GameAnalytics alternatives" was answered from
  review and directory sites: G2, Capterra, WebCatalog, Toolradar, CostBench and AlternativeTo (with blog lists from
  Postback, Game Stats AI and Game Growth Advisor). G2 and Capterra are new here.

Order: mcp.so (minutes), AlternativeTo, Toolradar, then the Godot Asset Library.

| Status | Where | Effort |
| --- | --- | --- |
|  | mcp.so | 2 fields |
|  | AlternativeTo | a form, then mark it as an alternative to 3 apps |
|  | Toolradar | a form, reviewed within 48 hours |
|  | Godot Asset Library | a form (the repo is ready); reviewed in a few days |
|  | LobeHub | check whether it already lists Glitchless from the MCP Registry |
| Done 7 Dec | Bing Webmaster Tools | verified as `glitchless.gg`; the www sitemap submitted and the unindexed pages sent for indexing |
|  | G2 | a request form, checked by G2's research team, then claim the profile |
|  | Capterra | "Get your product listed" at capterra.com/vendors (free; also lists on GetApp and Software Advice) |

## mcp.so

Submit at https://mcp.so/submit. It asks for two fields and indexes in about a day.

- **Repository URL:** `https://github.com/glitchless-gg/glitchless`
- **Name:** `Glitchless`

## AlternativeTo

Sign up, then use **Suggest new application** under the user menu (top right). Their FAQ asks for extra words in the
name when it's shared with another app, and "Glitchless" is also a speedrun term.

- **Name:** `Glitchless (game observability)`
- **Website:** `https://www.glitchless.gg`
- **Short description:** Coding agents build games but don't know how anyone plays them. Glitchless tells them
  where players quit, and what stutters or crashes.
- **Description:**

  > Coding agents can build a game. They don't know how anyone plays it. Glitchless tells them. Your agent adds it
  > to a Unity, Godot, Unreal, Three.js, GameMaker, Roblox or other game, learns where players quit and what lags or
  > crashes, and fixes the next build. Free plan, open source (MIT).
  >
  > Every frame is timed on every player's device, and each hitch comes with its likely cause. Crashes come grouped
  > with what the player did just before. Level funnels, death heatmaps and rage quits show where players give up.
  > Coding agents (Claude Code, Codex, Cursor) read all of it over MCP, and playtest bots check a fix before it ships.
  >
  > On Starlift, a Godot game on iPhone and Android, it showed that 1 in 4 players who skipped the tutorial quit
  > without playing. The agent made a skip start a game, and 36 of the 37 who skipped since then played.

- **License:** Open source, MIT. **Pricing:** Freemium.
- **Platforms:** Online, Self-Hosted.
- **Tags:** game-analytics, game-development, crash-reporting, performance-monitoring, mcp, ai-agents, unity, godot,
  unreal-engine, threejs
- **Alternative to (after approval, on each app's page):** GameAnalytics, PostHog, Sentry, and Bugnet if it's listed.
- **Icon:** `assets/brand/glitchless/logo/png/glitchless-icon-256.png`
- **Screenshots:** `docs/screenshots/overview.png`, `docs/screenshots/performance.png`, `docs/screenshots/heatmaps.png`

## Toolradar

Submit at https://toolradar.com/company/submit (free, reviewed within 48 hours). Claim it after with a work email
(support@glitchless.gg) to answer reviews.

- **Name:** `Glitchless`
- **Website:** `https://www.glitchless.gg`
- **Tagline:** Game observability for coding agents.
- **Description:** the AlternativeTo description above.
- **Category:** Game analytics (also Developer tools / Monitoring if it asks for a second).
- **Pricing:** Free plan (5,000 play sessions a month) · Indie $19 a month · Studio $99 a month · open source (MIT) to
  run yourself.
- **Best for:** Games built with coding agents (Claude Code, Codex, Cursor), in Unity, Godot, Unreal, Three.js,
  GameMaker, Roblox, Phaser, Babylon.js or PlayCanvas.

## G2

Free for business software. Check first that no G2 listing exists under another name (duplicates are rejected), then
request one through G2's form (linked from https://documentation.g2.com/help/docs/finding-or-listing-a-product-on-g2).
G2's research team checks it; once it's live, claim the profile to edit it. A free profile takes up to six
screenshots, categories, and pricing.

- **Name, website, tagline, description, pricing:** as for Toolradar above.
- **Categories:** Game analytics; also Application performance monitoring or Error tracking if it offers them.
- **Screenshots:** the three listed for AlternativeTo.
- **Alternatives to name if asked:** GameAnalytics, PostHog, Unity Analytics.

## Capterra

Free. Search Capterra first: it builds some profiles itself. Then "Get your product listed" at
https://www.capterra.com/vendors/. One approved listing also shows on GetApp and Software Advice. Some reports from
October 2026 say the button now opens G2's form; if so, the G2 request above may cover it.

- **Name, website, tagline, description, pricing:** as for Toolradar above.
- **Category:** Game development or Application performance monitoring, whichever is offered.

## Godot Asset Library

The Asset Library links to a Git repository and installs a commit's zip into the project, so the addon has to sit at
`addons/glitchless/` from the repository's root. In this repo it's under `godot/`, so it has a repo of its own:
[glitchless-gg/glitchless-godot](https://github.com/glitchless-gg/glitchless-godot), with the MIT `LICENSE` the library
requires and a `.gitattributes` that keeps everything but `addons/` out of the zip. `node scripts/export-godot-addon.mjs`
refreshes it at each Godot release (then commit, tag `v<version>`, push). The 0.6.0 commit's zip was checked on
29 October 2026: it holds only `addons/glitchless/`, and the addon loads with no errors in a new Godot 4.7.2 project, in
the editor with the plugin on and in a game run.

Submit it signed in at https://godotengine.org/asset-library/asset/submit:

- **Asset name:** `Glitchless: game observability for coding agents`
- **Category:** Tools (Misc if it asks for an add-on category).
- **Godot version:** 4.5 (it works on 4.5 and later).
- **Version:** `0.6.0` (the addon's `plugin.cfg`).
- **Repository host and URL:** GitHub, `https://github.com/glitchless-gg/glitchless-godot`
- **Issues URL:** `https://github.com/glitchless-gg/glitchless/issues`
- **Download commit:** `0f1cc569c5c088541c312a078caaf0afd5fec672` (tag `v0.6.0`).
- **Icon URL:** `https://raw.githubusercontent.com/glitchless-gg/glitchless/main/assets/brand/glitchless/logo/png/glitchless-icon-256.png`
  (square, at least 128 px).
- **License:** MIT.
- **Description:**

  > Coding agents can build a game. They don't know how anyone plays it. Glitchless tells them.
  >
  > Glitchless times every frame on every player's device and names each hitch's likely cause (a shader compile, a
  > scene change, slow `_process` code), groups errors and crashes with what the player did just before, and shows where
  > players quit. Your coding agent (Claude Code, Codex, Cursor) reads it over MCP and fixes the next build. Runs as
  > an autoload, anonymous by default, with an offline outbox and `--glitchless-measure` for agents.
  >
  > Free on Glitchless Cloud (5,000 play sessions a month), or run the open-source server yourself. Setup:
  > https://www.glitchless.gg/godot.html

The newer Godot Asset Store (store.godotengine.org) has its own publisher sign-up; list there too once the library
entry is approved.

## LobeHub

Search https://lobehub.com/mcp for "Glitchless". It may already list servers from the official MCP Registry, where
Glitchless is `io.github.glitchless-gg/glitchless`. If it isn't there, its pages say to let the team know and they
add it; a listing page also offers a "Publish" prompt for an agent.

## Already listed: keep them in the same words

- **GitHub About:** set from COPY.md's medium text (done 29 October 2026).
- **npm and the MCP Registry:** the new descriptions in `packages/sdk`, `packages/mcp` and `packages/mcp/server.json`
  go out with the next publish of each.
- **Claude's connector directory, Glama, Context7 and skills.sh:** Glama and Context7 read the GitHub repo. Claude's
  directory text was written at submission; if it can be edited, use the medium text.

## Later

StackShare and PeerPush showed up for "GameAnalytics alternatives" and "best analytics tools for gamers". Add them
once the four above are live.
