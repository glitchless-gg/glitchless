# Clay Engine

For a project with `clay.json`, use the native SDK even if its TypeScript imports `three`.
Use the intake URL and public client token from section 0. Run `clay --version` (also check
`~/.clay/bin/clay`). Tested with Clay 0.5.10.

1. Copy `~/.glitchless/clay/glitchless.ts` beside the client entry. Keep it outside the generated
   `.clay` directory. Merge the intake hostname and port into `network.httpHosts` in `clay.json`.
   For example, for a local server at http://localhost:7777 add
   `{ "host": "localhost", "ports": [7777] }`. HTTPS normally uses 443.
2. Import once and initialize in the client entry at module scope. Substitute the game's actual
   values and public client token. Keep workspace keys out of the game.

```ts
import * as glitchless from "./glitchless";
glitchless.init({
    service: "ring-relay", env: "dev", version: "0.1.0",
    intake: "http://localhost:7777", clientToken: "gl_pub_dev",
    privacy: "anonymous"
});
```

3. Clay calls the SDK's update automatically. Use `glitchless.levelStart("relay")` on each attempt,
   `glitchless.track("gate", gateNumber)` for a numeric value, `glitchless.levelComplete()`,
   `glitchless.levelFail("timeout")` or `glitchless.levelAbandon()` on its outcome. Use
   `glitchless.captureError("save failed")` for caught errors. Uncaught throws halt the game.
   The SDK cannot capture them automatically. Omit personal data from names and messages.
4. Use `optIn: true` to wait for consent and `glitchless.setEnabled(on)` to save changes.
   Pass `sessionType: "synthetic"` for bots that test delivery. Development defaults to tester.
   Run `clay check --json`, play through a level, call `glitchless.flush()` and allow subsequent
   frames for HTTP. Verify the session, frame times and event counts on the server with the matching session type.
5. For local regression checks, create a Clay Page test that drives real inputs and asserts the outcome.
   Save a configuration like this in `glitchless.playtest.json`.

```json
{
  "engine": "clay",
  "command": ["clay", "test", "race.test.ts", "--fixed-fps", "60", "--size", "800x450"],
  "scenarios": [{ "name": "lap", "warmup": 0.5 }]
}
```

Use the local `glitchless_playtest` with `save_as: "baseline"` and then again after the change.
With hosted MCP run `npx -y glitchless-playtest --save baseline` and then `npx -y glitchless-playtest`
in the project. Glitchless reads Clay's headless diagnostics and switches the SDK off for these runs.
Compare the same route on the same hardware. Host frame times measure work, not displayed FPS.
