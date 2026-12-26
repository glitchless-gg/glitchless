# What Glitchless for Roblox sends

This file lists every field the Roblox SDK sends, what it keeps, what Roblox's own rules say about sending data out of
an experience, and what a game's privacy notice would need to say. It was written from `src/Server.luau`,
`src/Client.luau`, `src/Session.luau`, `src/Frames.luau`, `src/Ticks.luau`, `src/Inbox.luau`, `src/Words.luau` and
`src/Map.luau`, and
checked against what reached a local Glitchless server from `lune run roblox/test/run`, `node --test
roblox/test/e2e.mjs` and a play test in Roblox Studio (0.746). Keep it in step with those files. The browser, Godot,
Unity, Unreal and GameMaker SDKs have their own lists.

Nothing here is legal advice, and Roblox's rules change: read them again (the links are below) before you ship.

## One mode: anonymous

The other Glitchless SDKs have three privacy modes; the Roblox SDK has only the first, and always sends it
(`privacy: "anonymous"`).

| | |
| --- | --- |
| Session ID | random (`s_` and 24 hex characters), made when the player joins, in the server's memory only |
| Player ID | **none**. No Roblox user ID, name or display name is ever sent, and nothing ties one session to another: a player who comes back tomorrow is a new, unrelated session |
| Device | the kind of device in Roblox's words (`Computer`, `Phone`, `Tablet`, `Console`, `VR`), on a console whether it's an `Xbox` or a `PlayStation` (read from the style of its controller's buttons), the Roblox client's version (without its build number), the screen size, the graphics quality setting, and whether it has touch, a keyboard or a gamepad |
| Positions | **not sent** unless the game sets `positions = true`: then the server samples each player's character position 4 times a second, in studs, and deaths carry where they happened |
| Extras | **not sent** unless the game turns each on (below): ProximityPrompts and seats used, as counts; whether the player followed a friend in, as true or false; how many of their friends are in the server, as a number |
| Kept | nothing on the player's device. On the server, in memory only, until it is sent. The player's on/off choice in the game's own DataStore, once the game asks (below) |

Install and full mode would add a stored random player ID, so returning players could be counted. On Roblox that ID
would have to be kept against the player's account (in a DataStore, keyed by user ID), which makes it a persistent
identifier of a Roblox user sent to a third party: the case Roblox's rules (below) are least clear about. So it isn't
there. Roblox's own analytics (Creator Dashboard) has retention.

## Names and user IDs never leave the server

Roblox names a player's scripts and character after the player: an error in a LocalScript reads
`Players.xX_Racer_Xx.PlayerGui.Hud:31: …`, and one in a character script `Workspace.xX_Racer_Xx.Animate`. So:

- the client scrubs the names and user IDs of everyone in the server out of its error text before it sends it;
- the server scrubs **every error and every word the game put in an event** of the name, display name and user ID of
  every player in the server (and of those who left in the last 2 minutes, or longer ago while something from that time
  still waits to be sent): error messages, stacks and script paths,
  but also a level name, a zone, an event's or a counter's name, a cause, an attribute, a property, a gauge
  (`track(player, "gift", { to = other.Name })` sends `to: "<player>"`). A user ID goes as `<user>` (one of 7 digits
  or more even inside a word, `uid<user>`), and a number the game gave of 7 digits or more that is a player's user ID
  is dropped. A text cut to its longest length that ends in part of a name loses that part. A group ID the game didn't have hashed that has a name in it goes hashed, and stays hashed after that
  player leaves. The SDK's own words (an event's type, kind and reason, the device, the server's build) hold no name
  and are never touched, so a player called `session` can't break `session_start`. A word of the game's that only
  happens to be a player's name goes too (a level `desert_loop` is `<player>_loop` while a player called `desert` is
  there): the SDK can't tell it from a plot named after its owner. An entry with a name or a user ID in its **key**
  (`{ [player.Name] = 5 }`, `score_Bob`) is dropped whole. A display name two players share is scrubbed until 2 minutes
  after the last of them left. What it doesn't scrub: a name in another case (`bob` for `Bob`) or inside a longer word,
  a name under 3 characters, a user ID under 7 digits inside a word or under 1,000,000 as a number, and the players it doesn't know
  (a friend who isn't in the server). Don't put names or IDs in your events;
- property keys that name a person (`name`, `user_id`, `userid`, `display_name`, `email`…) and values shaped like an
  ID (7 or more digits in a row, which every Roblox user ID has) are dropped.

## Field by field

Every event has `type`, `ts` (milliseconds, Roblox's synced server time), `level` (the game's current level or null),
and while set `zone`, `match`, `party` and `run`. The envelope has `service`, `env`, `version`, `session_id`, `sdk`
(`glitchless-roblox/0.4.0`), `batch_id` (random, names the batch, never the player), and `role: "server"` on the
server's own session.

| event | fields | when |
| --- | --- | --- |
| `session_start` | `session_type` (`user`, or `tester` in Studio), `privacy` (`anonymous`), `device` (above), `props`; the server's own adds `server` {`tick_hz`, `max_players`, `build`, `region`, `host: {os: "Roblox"}`} | the session's first batch |
| `session_end` | `reason` (`quit`, `kicked`, `close`, `max_duration` for a server running 6 hours), `duration_s` | the player leaves, the server closes |
| `frame_window` | frame count, fps, the screen's rate, frame-time sketch and percentiles, slow/jank/hitch/frozen counts, render CPU, GPU and physics ms, draw calls, triangles, Luau memory and the client's memory in MB, instance and part counts, `screen`, graphics `quality`, `ctx` (the game's gauges and the instance count), `net`: the round trip to the server as a sketch and percentiles, jitter, data in and out, and `transport: "roblox"` | every 5 s per player |
| `hitch` | duration, likely causes, the frame's render, GPU and physics ms, draw calls, triangles, instances added, assets still loading, `ctx`, `recent` (names of the game's events in the 1.5 s before) | a frame over 50 ms, at most 3 a window |
| `load` | `ttff_ms`: from joining the server to the first frame after the game loaded | once a session |
| `error` | `kind` (`script` from a player's client, `server_script` from a server Script, or `manual`), `message`, `stack`, `source` (the script's path), `line`, `fn`, `fingerprint`, `attrs` (only what the game passes to `error`), `recent` (the last 6 of the game's event names) | each error, at most 25 of one kind a session |
| `level_start` / `level_complete` / `level_fail` / `level_abandon` | `attrs`, `duration_s`, `score`, `cause`, `reason`, as the game passes them | the game calls them; an abandon when a player leaves mid-level |
| `death` | `cause`; with `positions`: `x`, `y`, `z` | the game calls it, or the player's Humanoid dies |
| `custom` | `name`, `attrs`: the game's own words | the game calls `track` |
| `counts` | `duration_s`, `dropped`, `counts`: each name and group the game counted, its `attrs`, `n`, `sums`, `first_ts` | once a window, when the game counted anything |
| `props` | the properties that changed (null for one removed) | at most once a window |
| `group` | `kind`, `id` (hashed, or null when it ends), `attrs` | a match, party or run is set or ends |
| `pos` | with `positions`: `[time, x, y, z]` samples | every 5 s while positions are on |
| `counts` entry `prompt` | with `prompts`: how many times the player triggered ProximityPrompts, by the prompt's `ActionText` and `ObjectText` (the game's words, players' names scrubbed out first) | once a window, when they triggered one |
| `counts` entry `sit` | with `seats`: how many times the player's character sat in a Seat or VehicleSeat, by the seat's name (or its model's) and `vehicle` (true or false) | once a window, when they sat |
| property `joined_with_friend` | with `joinedWithFriend`: `true` or `false`, whether the player followed someone into the server (`Player.FollowUserId` isn't 0). The followed player's ID is read on the server and never sent | in `session_start` |
| gauge `friends_in_server` | with `friendsInServer`: in each frame window's `ctx`, how many of the player's friends are in the same server as the window ends. Never which players | every 5 s |
| `map` | `level` or `zone` (or neither: the whole place), `axis: "xz"`, `bounds` (studs), `size`, `image`: a top-down JPEG of the place the server drew from its parts' colours (`captureMap`). Players' characters are left out; it holds nothing about any player. Sent in a batch of its own, with a session ID used for nothing else | when the game calls `captureMap` |
| `server_window` | the server's frames (ticks as a sketch, rate reached, p50/p95/max, late frames, budget), Stats' Heartbeat and physics ms, players, the server's memory, data in and out, the players' round trips | every 5 s, the server's own session |

What is never read or sent: a user ID, name or display name, the player's account age, locale, country or friends
list, chat, anything a player types, the server's JobId (it is hashed into the server's match ID), IP addresses
(Roblox doesn't give them to scripts, and the requests come from Roblox's servers, not the player's device).

What is read on the server only when the game turns it on, and never sent: with `joinedWithFriend`, the user ID the
player followed in (`FollowUserId`; only whether there is one goes); with `friendsInServer`, whether each pair of
players in the same server are friends (`Player:IsFriendsWith`), kept in the server's memory while both are there,
of which only each player's count goes. A player who turned Glitchless off, or whose saved choice isn't known yet,
isn't counted in anyone's.

## Turned off by the player

`Glitchless.setEnabled(player, false)` from the server, or `Glitchless.setEnabled(false)` from a LocalScript:

- nothing more is measured or sent for that player, from that moment;
- what was waiting for them is dropped, the session ends with no `session_end`. A batch already on its way to Glitchless
  can't be called back, but it is never sent again;
- it counts however much else the player's client is sending, and while the server closes. A visit of theirs to the same
  server a moment before, still waiting for their saved choice, is dropped with it;
- the level, zone, groups and properties the game goes on setting stay in the server's memory, unsent, and are used only
  if the player turns it on again in that visit;
- the choice is saved in the game's DataStore (`Glitchless` store, key `u<UserId>`, value `on` or `off`) and read when
  the player next joins, so they send nothing from the moment they join. It is never sent anywhere. Because it is kept
  against the player's user ID, a right-to-erasure request from Roblox covers it: delete that key with the rest of the
  player's data. `saveChoice = false` leaves keeping it to the game. If Roblox can't save it at once, an off is tried
  again for two minutes, also after the player has left, and a yes is let go once they leave.

The saved choice is read as the player joins. Until it is known, what is measured stays in the server's memory and none
of it is sent, whatever happens: the player leaving, the server closing. If it says off, all of it is dropped. If
Roblox's DataStore fails, it is asked again for about two minutes (and waited for at most five, if it never answers),
and a choice that still can't be read counts as off for that visit. (In Studio, where an unpublished place has no DataStore, the default applies after one try.)

With `optIn = true`, nothing is sent for a player until the game calls `setEnabled(player, true)`, and nothing from
before they said yes.

## Kept on the server

The Glitchless server stores events as they arrive, each with its envelope and the time it arrived. The file store
reads back the last 14 days. A `map` is kept apart from events, the latest for each level, zone and version.

Glitchless Cloud keeps a game's events and sessions for 14 days on Free, 90 on Indie and 400 on Studio; [the pricing
page](https://www.glitchless.gg/pricing.html) has the current numbers. The days count from about when the data
arrived, on the plan the workspace had then, so changing plan later doesn't change them for what is already stored. A
promo, such as a game jam's, can lengthen them while it runs. The workspace's Owner sees its plan, and any promo, in
the dashboard under Settings → Plan & billing. Deleting can take a few days more, and backups keep deleted data for
up to 30 days after that, so a privacy note should give the plan's days (the longest, if the plan or a promo changed)
and mention the backups.

## Calls made before Glitchless starts

Calls a game's scripts make before Glitchless has started (or before it saw a player join) wait in the module's
memory, at most 128, and are made when it starts; nothing is kept between servers. A player's `setEnabled(false)`
made then waits too, however many calls do, and is applied before anything of theirs is sent.

## Roblox's rules on sending data out of an experience

What we read (November 2026), and how the SDK fits:

- **Only server scripts can make HTTP requests**, with Allow HTTP Requests on, at most 500 a minute for everything a
  server does ([HttpService](https://create.roblox.com/docs/reference/engine/classes/HttpService)). The SDK sends from
  the server, keeps to 100 a minute by default (`requestsPerMinute`), and never from a player's device.
- **Roblox identifiers are protected data.** Roblox's reminder on third-party integrations (Developer Forum, 2 June
  2026, ["A Reminder About User Privacy and Third-Party Integrations"](https://devforum.roblox.com/t/a-reminder-about-user-privacy-and-third-party-integrations/4665118))
  counts user IDs, usernames, display names and individual players' behavioral history as protected, and says
  creators may not track users across third-party services, build behavioral profiles outside Roblox, send individual
  user data to social platforms, chat apps or ad networks, or sell it; developer tools and backends are allowed as long
  as they don't track users across experiences or export user data to such platforms. The SDK sends no identifier,
  scrubs names and user IDs from errors and the game's words in every batch, ties no session to another or to a user, and its data stays with the
  experience's developer.
- **The Creator Third Party App Policy** ([help article](https://en.help.roblox.com/hc/en-us/articles/37924211313044-Creator-Third-Party-App-Policy))
  names "Analytics & Insights Tools" as a kind of third-party tool and bars fingerprinting users. The SDK sends only
  coarse device facts (the kind of device, screen size, graphics setting), the same for many players. We couldn't open
  the article itself (it refused automated reading); read it before you ship.
- **Community Standards, Advertising Integrations** ([Community Standards](https://about.roblox.com/community-standards)):
  "Games may not make programmatic calls to third-party advertising and measurement services." It sits in the
  advertising section, next to rules on sharing engagement data with advertisers; Glitchless measures performance and
  errors for the developer, isn't an ad service and shares nothing with advertisers. The wording is broad, though, so
  it is worth confirming with Roblox if your experience is large or under review.
- **Scoped user IDs.** Roblox is moving new players to per-experience user IDs (Developer Forum, 10 June 2026,
  ["Introducing Scoped User Identifiers"](https://devforum.roblox.com/t/update-on-safety-privacy-introducing-scoped-user-identifiers/4677155)).
  The SDK never sends a user ID, so this changes nothing for it; the off switch's DataStore key uses whatever
  `UserId` the server sees.
- **Players under 13.** Roblox's own rules on personal information apply to every player; the SDK collects nothing a
  player types and no identifier, in every session, whatever the player's age.

Third-party analytics SDKs that send from a Roblox server are an established pattern: GameAnalytics publishes an
official one for Roblox (installed with Rojo, Wally or the Toolbox).

## For the privacy notice

If your experience has a privacy notice (on its page, or a settings screen), a paragraph:

> **Performance and error reports**
> So that we can find and fix lag and bugs, the game measures how smoothly it runs on your device and on our servers,
> and notes errors in its scripts. Every few seconds, and when you leave, our game server sends these reports to our
> analytics provider, Glitchless. A report says how long frames took, which level you were on and which of the game's
> events had just happened, along with the game's version and broad facts about your device: whether it's a computer,
> phone, tablet or console, its screen size and graphics setting. Reports from one visit share a random number made
> when you join, which is never saved, so visits can't be linked to each other. Reports carry no Roblox user name,
> display name or ID, nothing you type and no location. They are deleted after *[30 days]*.

If the game turns on `friendsInServer` or `joinedWithFriend`, add:

> The reports also say how many of your Roblox friends are in the same server, and whether you joined by following
> someone, but never who.

If the game has the setting (`setEnabled`):

> You can turn these reports off at any time in the game's settings (*[Settings → Share performance data]*). From then
> on nothing more is sent. The game remembers your choice, and nothing else.

## When this file must change

Read it again when any of these change: the events or fields in `src/Session.luau`, `src/Frames.luau`,
`src/Ticks.luau`, `src/Server.luau` or `src/Map.luau`; what the client sends (`src/Client.luau`) or the server takes from it
(`src/Inbox.luau`); the scrub in `src/Words.luau`; what the Glitchless server stores (`server/src/ingest.js`,
`server/src/stores/`); or Roblox's rules above. Then change your privacy notice before you publish the version that
sends more.
