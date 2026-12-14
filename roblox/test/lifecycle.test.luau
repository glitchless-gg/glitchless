--!nocheck
-- Starting, stopping and the rules a session lives by (SPEC §5e): a closing server keeps to intake's limits, players who
-- were there before Glitchless are measured too, nothing piles up as players come and go, and a level ends.
local serde = require("@lune/serde")
local t = require("./lib/t")
local I = require("./lib/intake")
local Roblox = require("./lib/roblox")
local M = Roblox.modules()

-- ───────────────────────────── a closing server ─────────────────────────────

local function full(opts, players)
	local world, G, batches = I.game(opts)
	local list = {}
	for i = 1, players do
		list[i] = world:join("Player" .. i)
		world:startClient(list[i])
	end
	world:run(opts.seconds or 3)
	return world, G, batches, list
end

t.test("a closing server with 40 players sends every session, 6 requests at a time", function()
	local world, G, batches = full({ world = { httpDelay = 0.4 } }, 40)
	world.maxInFlight = 0
	t.ok(world:shutdown(30), "in time")
	t.eq(#I.playerSessions(batches), 40, "every player's session")
	t.ok(world.maxInFlight <= 7, "at once: " .. world.maxInFlight) -- 6 batches and the health check
end)

t.test("a closing server waits as long as intake says (429), then sends", function()
	local refusedAt, early
	local world, G, batches
	world, G, batches = full({
		seconds = 1,
		answer = function()
			if not refusedAt then
				refusedAt = world.clock
				return { StatusCode = 429, Body = "{}", Headers = { ["Retry-After"] = "8" } }
			elseif world.clock < refusedAt + 8 then
				early = (early or 0) + 1
			end
			return nil
		end,
	}, 4)
	t.ok(world:shutdown(30), "in time")
	t.ok(refusedAt, "intake was asked")
	t.eq(early, nil, "requests before the 8 seconds were over")
	t.eq(#I.playerSessions(batches), 4, "and every session after them")
end)

t.test("told to wait past its time, a closing server lets go at once instead of trying for 25 seconds", function()
	local tries = 0
	local world = full({
		seconds = 1,
		answer = function()
			tries += 1
			return { StatusCode = 429, Body = "{}", Headers = { ["Retry-After"] = "90" } }
		end,
	}, 4)
	local from = world.clock
	t.ok(world:shutdown(30), "in time")
	t.ok(world.clock - from < 5, "seconds it held the server: " .. world.clock - from)
	t.ok(tries <= 5, "tries: " .. tries)
end)

t.test("a batch that fails while the server closes is tried again a few times, not 100", function()
	local tries = {}
	local world = full({
		seconds = 1,
		answer = function(body)
			tries[body.batch_id] = (tries[body.batch_id] or 0) + 1
			return { StatusCode = 500, Body = "{}", Headers = {} }
		end,
	}, 3)
	t.ok(world:shutdown(30), "in time")
	local most = 0
	for _, n in tries do
		most = math.max(most, n)
	end
	t.ok(most >= 2 and most <= 6, "tries of one batch: " .. most)
end)

t.test("a batch waiting out a failure gets one more try the moment the server closes", function()
	local down = true
	local world, G, batches = full({
		seconds = 40,
		answer = function()
			return if down then { StatusCode = 500, Body = "{}", Headers = {} } else nil
		end,
	}, 2)
	down = false
	local from = world.clock
	t.ok(world:shutdown(30), "in time")
	t.eq(#I.playerSessions(batches), 2, "both sessions, their first batches included")
	t.ok(world.clock - from < 3, "seconds: " .. world.clock - from)
end)

-- ───────────────────────────── players who were there first ─────────────────────────────

local function guiOf(c)
	local gui = c.serverPlayer:FindFirstChild("PlayerGui")
	return gui and gui:FindFirstChild("Glitchless")
end

t.test("players already in the server when init runs get the client too", function()
	local world, G, batches, start = I.game({ start = false })
	local before = world:join("Early")
	world:run(2)
	start()
	world:run(2)
	t.eq(guiOf(before), nil, "their own copy may still come")
	world:run(5)
	local gui = guiOf(before)
	t.ok(gui and gui:IsA("ScreenGui"), "a container in their PlayerGui")
	t.eq(gui.ResetOnSpawn, false, "that a respawn leaves alone")
	local boot = gui:FindFirstChildOfClass("LocalScript")
	t.ok(boot, "with the client's script")
	t.eq(boot:FindFirstChild("Module").Value, world.server.ReplicatedStorage.Glitchless, "pointing at the module")
	local after = world:join("Late")
	world:run(20)
	t.eq(guiOf(after), nil, "a player who joins later has it from StarterPlayerScripts")
end)

t.test("a player whose client answers, or a game that starts the client itself, gets no second copy", function()
	local world, G, batches, start = I.game({ start = false })
	local c = world:join("Quick")
	world:run(1)
	start()
	world:startClient(c)
	world:run(20)
	t.eq(guiOf(c), nil, "its client said hello")

	local w2, _, _, start2 = I.game({ start = false, options = { client = false } })
	local d = w2:join("Own")
	w2:run(1)
	start2()
	w2:run(20)
	t.eq(guiOf(d), nil, "client = false")
end)

t.test("a player who leaves before they are given the client is no error", function()
	local world, G, batches, start = I.game({ start = false, studio = true })
	local c = world:join("Gone")
	world:run(1)
	start()
	world:run(1)
	world:leave(c)
	world:run(20)
	t.eq(world.warnings, {}, "nothing said")
end)

-- ───────────────────────────── players come and go ─────────────────────────────

t.test("players come and go, and the server keeps no connection to any who left", function()
	local world, G, batches = I.game()
	local first = world:join("Counter")
	world:run(1)
	local signals = {}
	for i = 1, 50 do
		local c = world:join("Visitor" .. i)
		table.insert(signals, c.serverPlayer.CharacterAdded)
		world:run(0.2)
		world:leave(c)
	end
	world:run(1)
	for i, s in signals do
		t.eq(s:count(), 0, "connections left on visitor " .. i)
	end
	t.eq(first.serverPlayer.CharacterAdded:count(), 1, "the one still here")
	world:shutdown(30)
	t.eq(first.serverPlayer.CharacterAdded:count(), 0, "none once the server closed")
end)

-- ───────────────────────────── text ─────────────────────────────

t.test("cut never splits a character", function()
	local Words = M.Words
	for _, c in {
		{ "日本語の名前", 6, "日本語の名前" }, -- 18 bytes, 6 characters: all of it
		{ "日本語の名前", 5, "日本語の名" },
		{ "日本語の名前", 10, "日本語の名前" },
		{ string.rep("é", 40), 64, string.rep("é", 40) }, -- 80 bytes, under 64 characters
		{ string.rep("😀", 64) .. "x", 64, string.rep("😀", 64) },
		{ "abc", 3, "abc" },
		{ "abcd", 3, "abc" },
	} do
		t.eq(Words.cut(c[1], c[2]), c[3], c[1] .. " to " .. c[2])
	end
end)

t.test("what goes on the wire is always UTF-8: a broken byte is U+FFFD, the rest stays", function()
	local Json = M.Json
	for _, c in {
		{ "plain", "plain" },
		{ "日本語 😀", "日本語 😀" },
		{ "a\xffb", "a\u{FFFD}b" },
		{ "caf\xc3", "caf\u{FFFD}" }, -- a character cut in half
		{ "\xe6\x97", "\u{FFFD}" },
		{ "\x80\x80日", "\u{FFFD}日" },
		{ "ok\xf0\x9f\x98 日", "ok\u{FFFD} 日" },
	} do
		t.eq(serde.decode("json", Json.encode({ [c[1]] = c[1] })), { [c[2]] = c[2] }, "as key and value")
	end
	local long = string.rep("\xe6", 20000)
	local began = os.clock()
	Json.encode(long)
	t.ok(os.clock() - began < 0.1, "20 KB of broken bytes at once")
end)

-- ───────────────────────────── leaving a level ─────────────────────────────

-- The events of the one player session of a game played by `fn(G, player, world)` on the server.
local function play(fn)
	local world, G, batches = I.game()
	local c = world:join("Runner")
	local CG = world:startClient(c)
	world:run(1)
	fn(G, c.serverPlayer, world, CG, c)
	world:run(20)
	world:leave(c)
	world:run(2)
	return I.eventsOf(batches, I.playerSessions(batches)[1]), batches, world
end

local function named(events, name)
	return I.find(events, function(e)
		return e.name == name
	end)
end

t.test("clearLevel: what comes after carries no level, and frames so far keep theirs", function()
	local events = play(function(G, p, world)
		G.levelStart(p, "forest")
		world:run(8)
		G.levelComplete(p, "forest")
		G.track(p, "cheered")
		G.clearLevel(p)
		G.track(p, "back_in_lobby")
		world:run(8)
	end)
	t.eq(named(events, "cheered").level, "forest", "an ended level is still where they are")
	t.eq(named(events, "back_in_lobby").level, nil, "until it is cleared")
	local windows = I.ofType(events, "frame_window")
	local inLevel, after = 0, 0
	for _, w in windows do
		if w.level == "forest" then
			inLevel += 1
		elseif w.ts > named(events, "back_in_lobby").ts - 50 then
			after += 1
		end
	end
	t.ok(inLevel >= 1 and after >= 1, "windows in the level and after it")
	t.eq(#I.ofType(events, "level_abandon"), 0, "clearing isn't abandoning")
end)

t.test("levelStart(nil) and levelStart('') clear it too; clearLevel with no level does nothing", function()
	local events = play(function(G, p, world)
		G.clearLevel(p)
		G.levelStart(p, "one")
		world:run(1)
		G.levelStart(p, nil)
		G.track(p, "after_nil")
		G.levelStart(p, "two")
		world:run(1)
		G.levelStart(p, "")
		G.track(p, "after_empty")
	end)
	t.eq(named(events, "after_nil").level, nil, "nil")
	t.eq(named(events, "after_empty").level, nil, "empty")
	t.eq(#I.ofType(events, "level_start"), 2, "two levels started")
end)

t.test("moving to a zone clears a level that ended, not one that goes on", function()
	local events = play(function(G, p, world)
		G.levelStart(p, "dungeon")
		world:run(1)
		G.setZone(p, "boss_room")
		G.track(p, "in_boss_room")
		world:run(1)
		G.levelComplete(p, "dungeon")
		world:run(1)
		G.setZone(p, "boss_room") -- the same zone: the ended level still goes
		G.track(p, "walking_out")
	end)
	t.eq(named(events, "in_boss_room").level, "dungeon", "still going")
	t.eq(named(events, "walking_out").level, nil, "ended, then moved")
	t.eq(named(events, "walking_out").zone, "boss_room", "the zone")
end)

t.test("an outcome with no level to end isn't sent", function()
	local events = play(function(G, p, world)
		G.levelComplete(p)
		G.levelFail(p, nil, { cause = "fell" })
		G.levelAbandon(p)
		G.levelStart(p, "a")
		world:run(1)
		G.clearLevel(p)
		G.levelComplete(p)
		G.levelComplete(p, "named") -- one that is named is the game's word
	end)
	t.eq(#I.ofType(events, "level_complete"), 1, "only the named one")
	t.eq(#I.ofType(events, "level_fail") + #I.ofType(events, "level_abandon"), 0, "no fail, no abandon")
end)

t.test("clearLevel from a LocalScript, and on the server's own session", function()
	local events, batches = play(function(G, p, world, CG, c)
		G.server.levelStart("map_a")
		world.currentDm = c.dm
		CG.levelStart("cave")
		world.currentDm = world.server
		world:run(6)
		world.currentDm = c.dm
		CG.track("in_cave")
		CG.clearLevel()
		CG.track("in_menu")
		CG.levelStart("hall")
		CG.levelStart(nil)
		CG.track("in_menu_again")
		world.currentDm = world.server
		G.server.clearLevel()
		G.server.track("between_maps")
	end)
	t.eq(named(events, "in_cave").level, "cave", "in it")
	t.eq(named(events, "in_menu").level, nil, "out of it")
	t.eq(named(events, "in_menu_again").level, nil, "levelStart(nil)")
	t.eq(named(I.eventsOf(batches, I.serverSession(batches)), "between_maps").level, nil, "the server's")
end)

t.test("clientCalls names clearLevel too", function()
	local world, G, batches = I.game({ options = { clientCalls = { "track" } } })
	local c = world:join("Cheater")
	local CG = world:startClient(c)
	world:run(1)
	G.levelStart(c.serverPlayer, "ranked")
	world.currentDm = c.dm
	CG.clearLevel()
	CG.track("still_there")
	world.currentDm = world.server
	world:run(20)
	t.eq(named(I.eventsOf(batches, I.playerSessions(batches)[1]), "still_there").level, "ranked", "the client can't end it")
end)
