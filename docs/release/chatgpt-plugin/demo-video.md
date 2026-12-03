# Demo video for OpenAI's review: what to record

OpenAI asks the walkthrough to "demonstrate the test cases and plugin functionality" (the submission page, read 3
December 2026), and the test cases must pass in both ChatGPT and Codex. So the video asks the five positive prompts
in `submission.json` word for word, shows the three negative ones not calling Glitchless, and shows sign-in, a write
that needs confirming, and the skills. The first cut (26 October, https://youtu.be/HXlTWgm3foA) asked other
questions, so it's being replaced.

The owner records two screen recordings on the review account; the cut, voiceover and captions are made afterwards
in the private edit project. Record at normal speed and don't worry about pauses or slow answers: the edit speeds
them up. No narration is needed.

## Before recording

1. **Fresh data.** The 25 October seed is gone from the 7-day window. Start a later round of the review workspace's
   seed: clear Zoomies' data with a delete key, revoke it, then run the seed script with `--round 2 --send` and a
   workspace key from the review workspace. Record within about five days of the seed, and submit within that time
   too: test case 5 needs version 1.0.0's sessions, which then leave the window.
2. **A clean slate.** Signed in to app.glitchless.gg as the review account, open Agents & MCP and disconnect any old
   ChatGPT or Codex connections. In ChatGPT, remove any earlier Glitchless plugin from Plugins.
3. **A clean screen.** A browser profile with nothing else signed in, bookmarks bar hidden, ChatGPT's sidebar
   collapsed, page zoom about 125%, 1920 × 1080, notifications off.
4. **The password stays off camera.** Pause the recording while you type it, or let the browser fill it.

## Recording 1: ChatGPT (browser)

| # | Where | Do | Must be on screen |
| --- | --- | --- | --- |
| 1 | chatgpt.com → Plugins | **+** → Add custom MCP server. Name `Glitchless`, description `Find what's wrong in your game`, URL `https://api.glitchless.gg/mcp`, Authentication OAuth. Tick the risk notice, Create as a plugin | The URL and OAuth |
| 2 | The plugin's page | Scroll the tools it found | Names such as `glitchless_triage` |
| 3 | Glitchless sign-in | Install; sign in as the review account (pause for the password) | The Glitchless sign-in page |
| 4 | Glitchless approval page | Hold a second on the app's name and where it returns to. Keep workspace Glitchless Review, tick **Design and save dashboards** and **Create games and share links**, Connect | The three choices |
| 5 | New chat | Type `@`, choose Glitchless, ask **What's wrong with Zoomies this week?** Expand the tool call | `glitchless_triage` and the ranked findings |
| 6 | Same chat | **Where do players die most on level 2 of Zoomies, and what kills them?** | `glitchless_player_funnel` |
| 7 | Same chat | **Which error hits the most Zoomies sessions, and what happened right before it?** | `glitchless_get_error` |
| 8 | Same chat | **Show me Zoomies' dashboard.** | `glitchless_dashboard` |
| 9 | Same chat | **Compare Zoomies 1.0.0 and 1.1.0 over the past week. Did 1.1.0 fix the level 2 stutter?** | `glitchless_compare_versions` |
| 10 | Same chat, then a private window | **Make a share link to Zoomies' Zoomies board.** Confirm if asked. Open the link in a private window | `glitchless_share_links`; the board, signed out |
| 11 | Back in the chat | **Revoke that share link.** Confirm. Reload the private window | The link no longer opens |
| 12 | New chat | `@` Glitchless, then **Write a Python function that sorts a list.** | An answer, no Glitchless call |
| 13 | Same chat | **What's the weather in Seattle tomorrow?** | No Glitchless call |
| 14 | Same chat | **Recommend a good platformer to play this weekend.** | No Glitchless call |

If ChatGPT shows an error under an answer, ask the same prompt again and carry on; the edit keeps the good take.
If a negative prompt does call Glitchless, keep recording and say so afterwards: that's a fix before submitting.

## Recording 2: Codex (app or terminal)

| # | Do | Must be on screen |
| --- | --- | --- |
| 1 | `codex plugin marketplace add glitchless-gg/glitchless`, then `codex plugin add glitchless@glitchless` (or the same from the Codex app's Plugins) | The plugin installed |
| 2 | Start Codex; sign in to Glitchless the same way (scenes 3 and 4). If no sign-in opens, `codex mcp login glitchless` | The approval page naming Codex |
| 3 | Show the plugin's skills | instrument, dashboard and triage |
| 4 | The five prompts from scenes 5 to 9, word for word, in one thread | Each tool call and answer |
| 5 | **Use the Glitchless triage skill: what's the most important problem in Zoomies this week, and what should I check first?** | The triage skill loading, then its tool calls |

## After recording

1. Put both files somewhere the session can read (for example `~/Downloads/chatgpt_glitchless_2.mov` and
   `codex_glitchless_2.mov`). The answers are checked against `expected_behavior` in `submission.json`, and any
   wording that doesn't match the fresh data is changed there before the zip is built.
2. The cut is made in the private edit project and uploaded to YouTube as **Unlisted** by the owner.
3. The URL goes in `submission.json` as `review.demo_recording_url`; then `node docs/release/chatgpt-plugin/build.mjs`
   and upload the zip with the portal-only fields in [README.md](README.md).
