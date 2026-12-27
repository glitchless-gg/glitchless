# What Glitchless for Clay sends

By default, a new game session has a random ID that lasts for that session. No player ID connects it to another session. The server can tell how many sessions reached a level but cannot count returning players across sessions.

| `privacy` | What changes |
| --- | --- |
| `"anonymous"` (default) | Sends a null player ID. Removes any previous install ID when collection starts. |
| `"install"` | Creates a random player ID in Clay storage under `glitchless.player_id`. The game sends this ID on each launch to count returning players. |
| `"full"` | Uses the same install ID. Also sends the game world coordinates supplied to `death`. |

The SDK sends the game's service, environment, version, SDK version, random session and batch IDs, player ID as above, timestamps and current level. Session starts include the Clay engine name, privacy mode and session type. Frame windows summarize update intervals, slow frames, hitches, render CPU time, triangles and draw calls. Up to five hitches per window include individual timings and render counters.

The game chooses which level names, results, durations, scores, causes, custom events and numeric values to report. A call to `captureError` sends the message, optional stack and a grouping key derived from the message. Keep player names, chat text, account details, private file paths and credentials out of those fields. A call to `endSession` reports the session duration and the end of an unfinished attempt.

## Player controls

- Pass `optIn: true` to wait for a choice on a new installation. Use `setEnabled(true)` to start sharing. Clay saves the choice under `glitchless.enabled`.
- `setEnabled(false)` stops measurement and sending, discards waiting events and removes the install ID. An HTTP request already in flight can still arrive. Previously received records remain on the server.
- `resetInstallId()` removes the saved ID. The current session keeps its ID until it ends.
- Clay stores the choice and ID with the game's saves. If the saved choice cannot be read, collection stays off. If storage cannot be written, a change may only last until the game closes.
- With `enabled: false` or the game argument `--glitchless-off`, initialization is disabled even if the player previously opted in.

The SDK keeps waiting batches in memory only. The configured intake receives requests directly from the game. As with any HTTP connection, the receiving host can see the network address.
