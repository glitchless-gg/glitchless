# Demo video for OpenAI's review

OpenAI asks the walkthrough to "demonstrate the test cases and plugin functionality" (the submission page, read 3
December 2026). The video is the 26 October cut with a scene added on 3 December for the requests Glitchless should
stay out of: https://youtu.be/5X8yCbAGfuE (Unlisted). It runs 2:19, with a voiceover and captions, all on the review
account:

| Part | Recorded | What it shows |
| --- | --- | --- |
| Title, setup | | What Glitchless is; ChatGPT's custom MCP server form with `https://api.glitchless.gg/mcp` and OAuth |
| ChatGPT | 26 October, chatgpt.com | What Glitchless can do, which games the workspace has, Zoomies' week (the vacuum on level 2, the error, the stutter 1.1.0 fixed), and a stats view ChatGPT builds in the chat |
| ChatGPT, unrelated requests | 3 December, ChatGPT's desktop app | The three negative test cases in `submission.json`, word for word, with Glitchless picked: "Write a Python function that sorts a list.", "What's the weather in New York?" and "We don't need Glitchless for that, correct?", each answered with no Glitchless tool call (ChatGPT says it used a weather lookup, not Glitchless) |
| Codex | 26 October | The same questions, then an HTML report Codex writes from the same numbers |
| Dashboard, end card | | Zoomies' dashboard in Glitchless; the server URL and glitchless.gg |

The ChatGPT questions aren't the five positive prompts in `submission.json` word for word. If review asks for them,
record them on the review account (its data is fresh every morning), in ChatGPT and in Codex, and add them to the cut:

1. What's wrong with Zoomies this week?
2. Where do players die most on level 2 of Zoomies, and what kills them?
3. Which error hits the most Zoomies sessions, and what happened right before it?
4. Show me Zoomies' dashboard.
5. Compare Zoomies 1.0.0 and 1.1.0 over the past week. Did 1.1.0 fix the level 2 stutter?

## After a new cut

1. Upload it to YouTube as **Unlisted**, or anywhere a reviewer can open without an account.
2. Put the URL in `submission.json` as `review.demo_recording_url` and run `node docs/release/chatgpt-plugin/build.mjs`.
3. Upload the zip in the portal, then the portal-only fields in [README.md](README.md).
