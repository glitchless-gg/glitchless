# Plain HTML and JavaScript

Part of the `instrument` skill. Apply its settings first (section 0 of [SKILL.md](../SKILL.md): the
intake URL and client token, privacy, bots, testers and the version), and finish with its last two
sections: the game's own metrics and dashboard, and the report.


A game with no engine: a page whose own script draws on a `<canvas>` (or moves the page's elements) and loops on
`requestAnimationFrame`, often a single `index.html`, as an agent writes it when someone asks for a game in a chat. It
uses the same `glitchless` SDK as Three.js and Phaser, loaded by a script tag, with no install and no build. From
`init` it times every frame the browser draws, so the game's loop needs no change, and it catches errors, slow frames
and where each session ended. These steps only change the page, so they work wherever its HTML can be read and
written, a chat included: there, hand back the whole updated file.

## 1. Read the game

Note file:line for: the script that runs the game (inline, or a `.js` file beside the page) and where it starts; the
game loop; a run, round, level or wave starting and restarting; the player losing (game over, a life lost) and
winning; the score; pickups and choices; a settings or pause screen; and the version (a constant, or none yet: add
`const GAME_VERSION = '1.0.0'`).

If the page loads Three.js, Phaser, Babylon.js or PlayCanvas (a script tag, an import map, or an `import` from a CDN
such as `https://unpkg.com/three/…`), it isn't plain: call `glitchless_create_game` again with that engine
(`threejs`, `phaser`, `babylon` or `playcanvas`) and follow its steps instead, which time the engine's own frames and
read its draw calls.

The game reports only from a page players open on the web (itch.io, GitHub Pages, Netlify, Cloudflare Pages or the
developer's own site) or on this computer. A preview inside a chat app, such as an Artifact in claude.ai, may load
scripts from only a few addresses and send nothing to another, so tell the person to publish the file. Once it's
public, the intake URL must be one players reach (Glitchless Cloud's), never `localhost`.

## 2. Load the SDK and initialize

Put the SDK's script build in the page's `<head>`, before the game's own script, at a pinned version:

```html
<script src="https://cdn.jsdelivr.net/npm/glitchless@0.9/dist/glitchless.js"></script>
```

Keep it a plain script tag even when the game's script is a module: an `import` from an address that fails to load
stops the whole module, and the game with it. Then init it at the top of the game's script, before the loop starts:

```js
// Glitchless never breaks the game: if its script didn't load (offline, blocked, a chat's preview), it stays off.
const glitchless = window.Glitchless?.init({
  service: '<game-id>', // the game's name in kebab-case, never changed
  version: GAME_VERSION,
  env: /^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(location.hostname) ? 'dev' : 'prod',
  intake: 'http://localhost:7777',
  clientToken: 'gl_pub_dev',
  sessionType: new URLSearchParams(location.search).has('autoplay') ? 'synthetic' : 'user',
});
```

Call every method through `glitchless?.`, as below, so the game plays on without the script. `env` is `prod` on the
web, which keeps the overlay and WebMCP away from players, and `dev` on this computer or from a file. A game with a
package.json and a bundler (Vite, say) can `npm install glitchless` and `import { Glitchless } from 'glitchless'`
instead; the rest is the same.

In a Reddit post (Devvit Web) the page may run only its app's own bundled scripts, so a script tag from a CDN and an
inline script are refused and nothing is sent: there, `npm install glitchless` in the app and import it in the
client's script, with the intake `/api/glitchless`, as Reddit's step 3 says.

## 3. Wire the game's moments

| Game moment | Call |
| --- | --- |
| a run, round, level or wave starts (a restart too) | `glitchless?.levelStart('wave-1')`. A game with no levels: one run is one level, `levelStart('run')` |
| the player beat it | `glitchless?.levelComplete('wave-1', { durationS, score })` |
| the player lost it (game over) | `glitchless?.levelFail('wave-1', { cause: 'asteroid' })`, with short causes in the game's words |
| the player leaves mid-run (back to the menu, a restart button) | `glitchless?.levelAbandon('wave-1')`: never a fail |
| a life lost while the run goes on | `glitchless?.death({ x, y, cause: 'asteroid' })` (the place is sent only when positions are on) |
| a moment the designer would count (a mode picked, the shop opened, a power-up) | `glitchless?.track('powerup', { kind: 'shield' })` |
| many times a second (shots, coins, hits) | `glitchless?.count('coin', { source: 'asteroid' })`, summed per 5 s |
| what holds for the session (a mode, a difficulty) | `glitchless?.setProperties({ difficulty: 'hard' })` |
| every frame, how much the game is drawing | `glitchless?.setContext({ enemies: enemies.length, particles: particles.length })`, so a slow frame shows what grew |
| a screen drawn slowly on purpose (an idle screen at a few frames a second) | `glitchless?.pauseTiming(true)` while it shows, `pauseTiming(false)` after |
| a caught error | `glitchless?.error(err, { where: 'save' })` |

Uncaught errors are reported on their own, with the moments before them. A multiplayer game (WebSockets or WebRTC)
adds its matches, ping and disconnects as in
[step 4a for Three.js](threejs.md#4a-multiplayer-matches-ping-disconnects-and-the-games-server).

If the game has a settings screen, offer a "share performance data" toggle wired to `glitchless?.setEnabled(on)`
([step 4d](threejs.md#4d-a-share-performance-data-setting-offer-it)). For a playtest or a jam, offer bug reports from
players ([step 4b](threejs.md#4b-bug-reports-from-players-ask-first)); they come without a screenshot here, since only
an engine adapter takes one. With a browser you can drive, register a few game tools for agents
([step 4](threejs.md#4-give-agents-hands-register-game-tools-webmcp)).

Those Three.js steps assume a bundler. On a page with no build, use the script build's names instead:

- each `glitchless.` call there is `glitchless?.` here;
- bug reports: add `bugReports: { hotkey: 'F8', onOpen: () => pauseGame(), onClose: () => resumeGame() }` to the
  `window.Glitchless?.init({…})` above, not a second `Glitchless.init`;
- WebRTC: `window.Glitchless?.instrumentNet(glitchless, { peer })`, not an `import` from `glitchless/net`, which
  only a bundler can resolve. A Node game server still installs `glitchless` and imports `glitchless/server`.

## 4. Bots

Only if the game has an autoplay mode, or the person wants one: as for Phaser ([5](phaser.md#5-bots-and-playtests)),
it reads `?autoplay=1&seed=N`, its sessions are synthetic (the init above marks them) and it sets
`window.__GLITCHLESS_PLAYTEST_DONE__ = true` when a run is over.

## 5. Verify

With a shell and a browser: open the page (from a local server such as `npx -y serve .`, or the file itself), click
into the game (frames are timed only while the page has focus), play a run and lose once, then press `` ` `` for the
overlay (frame times and the gauges) and call `glitchless_list_games` or `glitchless_session`. Block the SDK's address
once (or go offline) and check the game still plays. In a chat, hand back the whole file; once the person has
published it and played a run, read that run with `glitchless_session`.
