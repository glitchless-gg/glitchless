--!nocheck
-- No player's name or user ID leaves the server (SPEC §5e names): in the keys of the game's tables as in its words, and
-- for as long as anyone called that is there.
local serde = require("@lune/serde")
local t = require("./lib/t")
local I = require("./lib/intake")
local M = require("./lib/roblox").modules()
local Words = M.Words

local function sent(batches)
	return serde.encode("json", batches)
end

t.test("an entry with a name or a user ID in its key is dropped, the others stay as they were", function()
	local names = Words.names({ "Bob_2", "Bob", "5550001", "instances", "friend", "action", "seat" })
	local e = Words.scrubEvent({
		type = "custom",
		name = "round_over",
		attrs = { score_Bob = 12, Bob = 1, ["5550001"] = 3, uid5550001 = 4, Bobcat = 5, total = 6, by = "Bob" },
	}, names, "g")
	t.eq(e.attrs, { Bobcat = 5, total = 6, by = "<player>" }, "attributes")
	local w = Words.scrubEvent({ type = "frame_window", ctx = { instances = 900, friends_in_server = 2, hp_Bob = 40, enemies = 3 } }, names, "g")
	t.eq(w.ctx, { instances = 900, friends_in_server = 2, enemies = 3 }, "gauges; Glitchless's own stay, whatever a player is called")
	local p = Words.scrubEvent({ type = "props", props = { joined_with_friend = true, friend_code = "on", mode = "duel" } }, names, "g")
	t.eq(p.props, { joined_with_friend = true, mode = "duel" }, "properties; Glitchless's own stays")
	local c = Words.scrubEvent({ type = "counts", counts = {
		{ name = "hit", n = 3, attrs = { Bob = "head", weapon = "bow" }, sums = { dmg_Bob = 5, dmg = 9 } },
		{ name = "sit", n = 1, attrs = { seat = "Bench", vehicle = false } },
		{ name = "prompt", n = 1, attrs = { action = "Open", object = "Bob's Door" } },
		{ name = "mine", n = 1, attrs = { action = "dig" } },
	} }, names, "g")
	t.eq(c.counts[1].attrs, { weapon = "bow" }, "a count's words")
	t.eq(c.counts[1].sums, { dmg = 9 }, "a count's sums")
	t.eq(c.counts[2].attrs, { seat = "Bench", vehicle = false }, "Glitchless's own counter keeps its words")
	t.eq(c.counts[3].attrs, { action = "Open", object = "<player>'s Door" }, "and their values are scrubbed")
	t.eq(c.counts[4].attrs, {}, "the same word in the game's counter is the game's")
end)

t.test("names in keys from the server's calls and a client's: none is sent", function()
	local world, G, batches = I.game()
	local a = world:join("Zanzibar", { userId = 7771234 })
	local b = world:join("Quill", { displayName = "Captain Quill" })
	local CG = world:startClient(a)
	world:startClient(b)
	world:run(2)
	G.track(a.serverPlayer, "round_over", { Zanzibar = 10, score_Quill = 3, ["7771234"] = 1, round = 2 })
	G.count(a.serverPlayer, "hit", { target = "wall", Quill = true })
	G.setContext({ hp_Zanzibar = 50, enemies = 4 })
	world.currentDm = a.dm
	CG.track("chat_open", { Quill = 1, tab = "all" })
	CG.setContext({ near_Quill = 1, coins = 5 })
	world.currentDm = world.server
	world:run(20)
	world:leave(a)
	world:leave(b)
	world:run(2)
	local text = sent(batches)
	for _, n in { "Zanzibar", "Quill", "7771234" } do
		t.eq(string.find(text, n, 1, true), nil, n)
	end
	local e = I.find(I.eventsOf(batches, I.playerSessions(batches)[1]), function(x)
		return x.name == "round_over"
	end) or I.find(I.eventsOf(batches, I.playerSessions(batches)[2]), function(x)
		return x.name == "round_over"
	end)
	t.eq(e.attrs, { round = 2 }, "the rest of the event is sent")
end)

t.test("two players with one display name: it is scrubbed for as long as either is there, and 2 minutes after", function()
	local world, G, batches = I.game()
	local a = world:join("first_acc", { displayName = "Nightfall" })
	local b = world:join("second_acc", { displayName = "Nightfall" })
	world:startClient(b)
	world:run(2)
	world:leave(a)
	world:run(200, 1 / 10)
	G.track(b.serverPlayer, "won", { by = "Nightfall", who = "first_acc" })
	world:run(20)
	local ids = I.playerSessions(batches)
	local won
	for _, id in ids do
		won = won or I.find(I.eventsOf(batches, id), function(e)
			return e.name == "won"
		end)
	end
	t.eq(won.attrs.by, "<player>", "the one still there is called that too")
	t.eq(won.attrs.who, "first_acc", "the one who left 200 s ago is forgotten")
	world:leave(b)
	world:run(60, 1 / 10)
	G.server.track("after", { by = "Nightfall" })
	world:run(20)
	local after = I.find(I.eventsOf(batches, I.serverSession(batches)), function(e)
		return e.name == "after"
	end)
	t.eq(after.attrs.by, "<player>", "a minute after the last of them left")
end)

t.test("a session held for minutes by a slow DataStore is still scrubbed of everyone in it", function()
	local world, G, batches = I.game({ world = { readDelay = 2, datastoreBroken = 16 } }) -- 8 tries fail for each of them
	local gone = world:join("Vanisher")
	local held = world:join("Waiting")
	world:startClient(held)
	world:run(1)
	G.track(held.serverPlayer, "beaten", { by = "Vanisher" })
	world:leave(gone)
	world:run(0.5)
	world:run(170, 1 / 10)
	world:leave(held)
	world:run(60, 1 / 10)
	t.eq(string.find(sent(batches), "Vanisher", 1, true), nil, "not in any batch")
	t.ok(string.find(sent(batches), "beaten", 1, true), "the event itself went")
end)
