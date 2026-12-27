# Glitchless for Clay Engine

Tested with Clay 0.5.10 on macOS. Copy [glitchless.ts](glitchless.ts) into the client project to measure real sessions.
For build comparisons alone, skip to [Playtest](#playtest). Each works independently.

## Install

Copy the file next to the client entry, outside the generated `.clay` folder. Clay compiles a subset of TypeScript
and provides its own `three` module. This SDK needs no npm packages in the game.

Merge the intake host and port into `clay.json`, keeping any hosts the game already uses.
For the local server started by `npm run server` from the Glitchless checkout, use the following setting.

```json
{
  "network": { "httpHosts": [{ "host": "localhost", "ports": [7777] }] }
}
```

Initialize once at module scope in the client entry. For a hosted game use the project's HTTPS intake URL,
host and port (usually 443), public client token, release version and environment. Never ship a secret or workspace key.

```ts
import * as glitchless from "./glitchless";

glitchless.init({
    service: "ring-relay", version: "1.0.0", env: "dev",
    intake: "http://localhost:7777", clientToken: "gl_pub_dev",
    privacy: "anonymous", targetFps: 60
});
glitchless.levelStart("relay");
```

Clay calls the imported module's update automatically. Do not call it yourself.
Run `clay check --json` and `clay run`. Development sessions default to `tester`, release sessions to `user`.
For an automated test of delivery set `sessionType: "synthetic"`. Include that session type when querying the server.

## What to record

| When | Call |
| --- | --- |
| The player starts or retries a lap | `glitchless.levelStart("relay")` |
| They pass a gate | `glitchless.track("gate", 3)` with an optional number in `attrs.value` |
| They die | `glitchless.death(x, y, z, "fall")` |
| The lap ends | `glitchless.levelComplete(score)`, `levelFail("timeout")` or `levelAbandon()` |
| They return to a menu | `glitchless.clearLevel()` after the outcome |
| A caught error triggers a fallback | `glitchless.captureError("save failed")` with an optional stack string |
| The game deliberately throttles a pause screen | `glitchless.pauseTiming(true)`, then `pauseTiming(false)` |
| They finish a short run | `glitchless.flush()` while the game is still running |

Timing uses wall time between update callbacks, even if the game changes its simulation speed.
The SDK skips startup and intervals of five seconds or more. It groups frames into five-second windows
and reports frame-time distributions, draw calls, triangles, render CPU time and hitches over 50 ms.
The default frame budget is 16.67 ms. Set `targetFps` to the game's target.

The SDK sends the session start immediately and normally batches for 15 seconds. A flush closes the current
window. At a known final screen call `glitchless.endSession()` once and keep stepping frames while
`glitchless.pending()` is true, with a timeout. This only tells you whether work remains.
Check the server for delivery. The bounded retry queue lives in memory. A sudden quit can lose unsent events.
An uncaught throw stops Clay callbacks, so automatic crash reporting is unavailable.

See [privacy and opt-out](PRIVACY.md) for storage, payloads and controls.

## Playtest

Write a Clay Page test that imports the game, drives inputs with `page.keyboard` and `page.step`, and
throws if it fails to finish the route. Add `diagnostics.mark("gate-1")` at milestones to locate them in the run.
In the game folder save `glitchless.playtest.json` with the path to that test.

```json
{
  "engine": "clay",
  "command": ["clay", "test", "race.test.ts", "--fixed-fps", "60", "--size", "640x360"],
  "scenarios": [{ "name": "lap", "warmup": 0.5 }]
}
```

Run `npx glitchless-playtest --save baseline` before a change and `npx glitchless-playtest` after it
with glitchless-playtest 0.7.0 or later. From source use
`node /path/to/glitchless/packages/playtest/bin/glitchless-playtest.js` in place of the npx command.
The local MCP tool `glitchless_playtest` accepts `save_as: "baseline"` and reads the same file.

The runner sets the output path and diagnostics flags and passes `--glitchless-off` to suppress SDK uploads.
It separates startup, then skips the requested warmup in simulation seconds. Compare the same route at the same
resolution on the same machine. Clay renders offscreen. Host times warn because display presentation is missing.
Script, render, physics, GPU and draw-call regressions can fail the comparison. See the
[playtest guide](../packages/playtest/README.md) for thresholds and scenario options.

## Test the SDK

From a Glitchless source checkout run `node --test clay/test/sdk.test.mjs` for deterministic tests.
With the Clay CLI installed, `npm run test:clay` creates a temporary game and local server, plays a Page test
and verifies the stored session. Set `CLAY` to select a particular CLI executable.
