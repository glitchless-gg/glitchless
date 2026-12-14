--!nocheck
-- What an adversarial review of 0.4.0 found (13 December 2026), each as the player, the game or the hostile client that
-- would have met it: an off that holds whatever else happens, names that never leave, one client or one batch that
-- can't hold up the rest, and levels that stay what they are (SPEC §4d, §5e).
local serde = require("@lune/serde")
local t = require("./lib/t")
local I = require("./lib/intake")
local M = require("./lib/roblox").modules()

local function playerEvents(batches)
	local out = {}
	for _, id in I.playerSessions(batches) do
		for _, e in I.eventsOf(batches, id) do
			table.insert(out, e)
		end
	end
	return out
end

local function named(events, name)
	return I.find(events, function(e)
		return e.name == name
	end)
end

local function last(batches)
	local ids = I.playerSessions(batches)
	return I.eventsOf(batches, ids[#ids])
end

local function fire(world, c, message)
	world.currentDm = c.dm
	c.dm.ReplicatedStorage.Glitchless.GlitchlessRemote:FireServer(message)
	world.currentDm = world.server
end

local function choose(world, c, CG, on)
	world.currentDm = c.dm
	CG.setEnabled(on)
	world.currentDm = world.server
end

-- ───────────────────────────── an off always counts ─────────────────────────────

t.test("an off counts when the client has used up its messages", function()
	local world, G, batches = I.game()
	local c = world:join("Toggler", { userId = 7770001 })
	local CG = world:startClient(c)
	world:run(5)
	for _ = 1, 30 do
		fire(world, c, { op = "events", events = {} })
	end
	choose(world, c, CG, false)
	G.track(c.serverPlayer, "after_off")
	world:run(40)
	t.eq(G.isEnabled(c.serverPlayer), false, "off on the server")
	t.eq(world.datastore["Glitchless/u7770001"], "off", "and saved")
	t.eq(named(playerEvents(batches), "after_off"), nil, "nothing sent since")
end)

t.test("a toggle flipped many times a second ends where the player left it, with a session a second at most", function()
	for _, ends in { false, true } do
		local world, G, batches = I.game()
		local c = world:join("Flip", { userId = 7770002 })
		local CG = world:startClient(c)
		world:run(20)
		local before = #I.playerSessions(batches)
		for i = 1, 40 do
			choose(world, c, CG, (i % 2 == 0) == ends)
			world:run(0.05)
		end
		G.track(c.serverPlayer, "said")
		world:run(30)
		t.eq(G.isEnabled(c.serverPlayer), ends, "the server's")
		t.eq(world.datastore["Glitchless/u7770002"], if ends then "on" else "off", "saved")
		t.ok(#I.playerSessions(batches) - before <= 3, "sessions: " .. #I.playerSessions(batches) - before)
	end
end)

t.test("saying where the player is all the time costs no messages when it doesn't change", function()
	local world, G = I.game()
	local c = world:join("Walker")
	world:startClient(c)
	world:run(2)
	G.setZone(c.serverPlayer, "plaza")
	local told = 0
	c.dm.ReplicatedStorage.Glitchless.GlitchlessRemote.OnClientEvent:Connect(function(m)
		told += if m.op == "ctx" then 1 else 0
	end)
	for _ = 1, 60 do
		G.setZone(c.serverPlayer, "plaza")
		world:run(0.1)
	end
	t.eq(told, 0, "the same zone")
	G.setZone(c.serverPlayer, "tower")
	world:run(0.1)
	t.eq(told, 1, "another one")
end)

t.test("an off counts while the server closes, and drops what is held", function()
	local world, G, batches = I.game({ world = { httpDelay = 3 } })
	local c = world:join("Late", { userId = 7770003 })
	world:startClient(c)
	world:run(8)
	world:delay(0.5, function()
		G.setEnabled(c.serverPlayer, false)
	end)
	t.ok(world:shutdown(30), "in time")
	t.eq(world.datastore["Glitchless/u7770003"], "off", "saved")

	local w2, G2, b2 = I.game({ world = { readDelay = 8 } })
	w2.datastore["Glitchless/u7770004"] = "on"
	local d = w2:join("Later", { userId = 7770004 })
	local CG = w2:startClient(d)
	w2:run(3)
	w2:delay(0.5, function()
		choose(w2, d, CG, false)
	end)
	t.ok(w2:shutdown(30), "in time")
	t.eq(#I.playerSessions(b2), 0, "the saved yes that was read after the off sends nothing")
	t.eq(w2.datastore["Glitchless/u7770004"], "off", "the off is saved")
end)

t.test("an off answers for the visit before it too, when that one's choice was never read", function()
	local world, G, batches = I.game({ world = { readDelay = 20 } })
	local c = world:join("Back", { userId = 7770005 })
	world:startClient(c)
	world:run(5)
	world:leave(c)
	world:run(2)
	local again = world:join("Back", { userId = 7770005 })
	world:startClient(again)
	world:run(2)
	G.setEnabled(again.serverPlayer, false)
	world:run(60)
	t.eq(#I.playerSessions(batches), 0, "neither visit is sent")
end)

t.test("an off said before Glitchless starts is kept however many calls wait", function()
	local world, G, batches, start = I.game({ start = false })
	local c = world:join("Early", { userId = 7770007 })
	for i = 1, 200 do
		G.track(c.serverPlayer, "t" .. i)
	end
	G.setEnabled(c.serverPlayer, false)
	t.eq(G.isEnabled(c.serverPlayer), false, "heard")
	start()
	world:run(40)
	t.eq(#I.playerSessions(batches), 0, "nothing sent")
	t.eq(world.datastore["Glitchless/u7770007"], "off", "saved")
end)

t.test("a yes that couldn't be saved isn't written over what they chose in another server since", function()
	local world, G = I.game({ world = { savesBroken = 5 } })
	world.datastore["Glitchless/u7770020"] = "off"
	local c = world:join("Mover", { userId = 7770020 })
	world:run(2)
	G.setEnabled(c.serverPlayer, true)
	world:run(1)
	world:leave(c)
	world:run(120)
	t.eq(world.datastore["Glitchless/u7770020"], "off", "a yes is let go")

	local w2, G2 = I.game({ world = { savesBroken = 5 } })
	w2.datastore["Glitchless/u7770021"] = "on"
	local d = w2:join("Mover", { userId = 7770021 })
	w2:run(2)
	G2.setEnabled(d.serverPlayer, false)
	w2:run(1)
	w2:leave(d)
	w2:run(120)
	t.eq(w2.datastore["Glitchless/u7770021"], "off", "an off goes on being tried")
end)

t.test("a yes whose save hangs while they leave: the next visit reads what is saved, and nothing is written over it", function()
	for _, saved in { "off", "none" } do
		local world, G, batches = I.game({ options = { optIn = true }, world = { saveDelay = 40 } })
		world.datastore["Glitchless/u7770022"] = if saved == "off" then "off" else nil
		local c = world:join("Mover", { userId = 7770022 })
		world:run(2)
		G.setEnabled(c.serverPlayer, true)
		world:run(1)
		world:leave(c)
		world:run(15)
		local again = world:join("Mover", { userId = 7770022 })
		world:run(2)
		t.eq(G.isEnabled(again.serverPlayer), false, "what was saved then: " .. saved)
		world:run(120)
		t.eq(#world.saves, 1, "the yes is the only write, saved before: " .. saved)
		-- and a choice made now is saved as any other
		G.setEnabled(again.serverPlayer, false)
		world:run(60)
		t.eq(world.datastore["Glitchless/u7770022"], "off", "the off after it, saved before: " .. saved)
	end
end)

t.test("with optIn, what a client says from before the yes isn't taken", function()
	local world, G, batches = I.game({ options = { optIn = true } })
	local c = world:join("Asked", { userId = 7770006 })
	world:startClient(c)
	world:run(6)
	local yes = world:nowMs()
	G.setEnabled(c.serverPlayer, true)
	world:run(0.05)
	fire(world, c, { op = "events", events = { { type = "custom", name = "before", ts = yes - 3000 }, { type = "custom", name = "after", ts = yes + 20 } } })
	world:run(40)
	t.eq(named(playerEvents(batches), "before"), nil, "before")
	t.ok(named(playerEvents(batches), "after"), "after")
end)

t.test("a DataStore that never answers: the visit counts as off after 5 minutes, and lets the names go", function()
	local world, G, batches = I.game({ world = { readDelay = 100000 } })
	local c = world:join("Hanging", { userId = 7770030 })
	world:startClient(c)
	world:run(290, 1 / 10)
	t.eq(G.isEnabled(c.serverPlayer), true, "still waiting")
	world:run(20, 1 / 10)
	t.eq(G.isEnabled(c.serverPlayer), false, "off")
	t.eq(#I.playerSessions(batches), 0, "nothing sent")
	t.eq(world.datastore["Glitchless/u7770030"], nil, "and nothing saved")
end)

-- ───────────────────────────── off and on again ─────────────────────────────

t.test("on again: the new session has the properties, zone, party and level the game said, before the off and since", function()
	local world, G, batches = I.game()
	local c = world:join("Again")
	world:startClient(c)
	world:run(2)
	G.setProperties(c.serverPlayer, { car = "s", band = "gold" })
	G.setZone(c.serverPlayer, "plaza")
	G.setGroup(c.serverPlayer, "party", "party-12345678")
	G.levelStart(c.serverPlayer, "forest")
	world:run(20)
	G.setEnabled(c.serverPlayer, false)
	world:run(1)
	G.setProperties(c.serverPlayer, { car = "t" })
	G.track(c.serverPlayer, "while_off")
	world:run(1)
	G.setEnabled(c.serverPlayer, true)
	G.track(c.serverPlayer, "again")
	G.levelComplete(c.serverPlayer, "forest") -- it began in the other session
	world:run(30)
	local events = last(batches)
	local again = named(events, "again")
	t.eq(events[1].props, { car = "t", band = "gold" }, "properties")
	t.eq({ again.zone, again.level, again.party ~= nil, again.match ~= nil }, { "plaza", "forest", true, true }, "where they are")
	t.eq(#I.ofType(events, "group"), 2, "its match and party said again")
	t.eq(#I.ofType(events, "level_complete"), 0, "no outcome without its start")
	t.eq(named(playerEvents(batches), "while_off"), nil, "what happened while off")
end)

t.test("a level left while Glitchless was off isn't there when it is on again; with optIn, one begun before the yes is", function()
	local world, G, batches = I.game()
	local c = world:join("Again")
	world:run(2)
	G.levelStart(c.serverPlayer, "a")
	world:run(2)
	G.setEnabled(c.serverPlayer, false)
	G.clearLevel(c.serverPlayer)
	world:run(1)
	G.setEnabled(c.serverPlayer, true)
	G.track(c.serverPlayer, "lobby")
	world:run(30)
	t.eq(named(last(batches), "lobby").level, nil, "left")

	local w2, G2, b2 = I.game({ options = { optIn = true } })
	local d = w2:join("Asked")
	w2:run(2)
	G2.levelStart(d.serverPlayer, "forest")
	w2:run(2)
	G2.setEnabled(d.serverPlayer, true)
	G2.track(d.serverPlayer, "yes")
	w2:run(30)
	t.eq(named(last(b2), "yes").level, "forest", "begun before the yes")
	t.eq(#I.ofType(last(b2), "level_start"), 0, "its start isn't sent")
end)

-- ───────────────────────────── levels ─────────────────────────────

t.test("a zone clears only a level that has had its own outcome", function()
	local world, G, batches = I.game()
	local c = world:join("Runner")
	world:run(1)
	G.levelStart(c.serverPlayer, "main")
	world:run(1)
	G.levelComplete(c.serverPlayer, "side_quest")
	G.setZone(c.serverPlayer, "cave")
	G.track(c.serverPlayer, "after_side_quest")
	G.setEnabled(c.serverPlayer, false)
	world:run(1)
	G.setEnabled(c.serverPlayer, true)
	G.setZone(c.serverPlayer, "boss_room")
	G.track(c.serverPlayer, "after_off_and_on")
	world:run(30)
	t.eq(named(last(batches), "after_off_and_on").level, "main", "off and on in the middle of it")

	local w2, G2, b2 = I.game()
	local d = w2:join("Runner")
	w2:run(1)
	G2.levelStart(d.serverPlayer, "main")
	w2:run(1)
	G2.levelComplete(d.serverPlayer, "side_quest")
	G2.setZone(d.serverPlayer, "cave")
	G2.track(d.serverPlayer, "after_side_quest")
	w2:run(20)
	w2:leave(d)
	w2:run(2)
	t.eq(named(last(b2), "after_side_quest").level, "main", "another level's outcome")
	t.eq(I.ofType(last(b2), "level_abandon")[1].level, "main", "and it is abandoned when they leave")
end)

t.test("a client's clearLevel that arrives late doesn't end the round that began meanwhile", function()
	local world, G, batches = I.game()
	local c = world:join("Runner")
	local CG = world:startClient(c)
	world:run(1)
	G.levelStart(c.serverPlayer, "round_1")
	world:run(6)
	G.levelComplete(c.serverPlayer, "round_1")
	world:run(0.1)
	world.currentDm = c.dm
	CG.clearLevel()
	world.currentDm = world.server
	world:run(2)
	G.levelStart(c.serverPlayer, "round_2")
	world:run(6)
	G.track(c.serverPlayer, "in_round_2")
	world:run(20)
	t.eq(named(playerEvents(batches), "in_round_2").level, "round_2", "its level")
end)

t.test("the server's session keeps its map, zone and properties when it is cut at 6 hours", function()
	local world, G, batches = I.game()
	world:run(1)
	G.server.levelStart("map_a")
	G.server.setZone("north")
	G.server.setProperties({ shard = "eu" })
	world:run(6 * 3600 + 30, 1)
	G.server.track("late")
	G.server.levelComplete("map_a")
	world:run(30, 1)
	local late, start, done
	for _, b in batches do
		for _, e in b.events do
			if e.name == "late" then
				late, start = e, I.eventsOf(batches, b.session_id)[1]
			elseif e.type == "level_complete" then
				done = e
			end
		end
	end
	t.eq({ late.level, late.zone }, { "map_a", "north" }, "where it is")
	t.eq(start.props, { shard = "eu" }, "properties")
	t.ok(done, "the map's outcome is sent")
	t.ok(done.duration_s > 6 * 3600, "timed from its start: " .. done.duration_s)
end)

-- ───────────────────────────── names ─────────────────────────────

t.test("a name goes from events that wait long after its owner left", function()
	local world, G, batches = I.game({ options = { flushInterval = 300 } })
	local c = world:join("Stay")
	local bob = world:join("BobbyTables", { userId = 5551230001 })
	world:run(1)
	G.track(c.serverPlayer, "hit_by", { who = "BobbyTables", id = "5551230001" })
	world:run(1)
	world:leave(bob)
	world:run(310, 1 / 10)
	t.eq(named(playerEvents(batches), "hit_by").attrs, { who = "<player>", id = "<user>" }, "one batch in 5 minutes")
end)

t.test("a name at the end of a text that was cut goes, whole or not; one that was not cut stays", function()
	local world, G, batches = I.game()
	local c = world:join("Runner")
	world:join("SuperLongPlayerName", { userId = 987654321012, displayName = "小明明明" })
	world:run(1)
	G.track(c.serverPlayer, "gift", {
		a = string.rep("x", 45) .. " SuperLongPlayerName",
		b = string.rep("y", 53) .. " 987654321012",
		c = string.rep("z", 60) .. " 小明明明",
		d = "a SuperLong way", -- whole: nobody's name
	})
	world:run(20)
	t.eq(named(playerEvents(batches), "gift").attrs, {
		a = string.rep("x", 45) .. " <player>",
		b = string.rep("y", 53) .. " <user>",
		c = string.rep("z", 60) .. " <player>",
		d = "a SuperLong way",
	}, "attributes")
end)

t.test("looking for names by their words finds what trying every name does", function()
	local Words = M.Words
	local parts = { "Bob", "bob", "Bob_2", "Mr_X", "Zoë", "小明明", "Jo Li", "player", "user", "Display Name 1", "Display", "Name", "5550001", "2840198822", "156", "x", "_", " ", ".", "é", "(a.b)", "%d", "77", "Player1x", "Player1", "<player>", "<user>", "Bobby" }
	local pool = { "Bob", "Bob_2", "Mr_X", "Zoë", "小明明", "Jo Li", "player", "user", "Display Name 1", "Display Name 2", "5550001", "2840198822", "156", "(a.b)", "Player1x", "Player1", "x_Bob", "Bob_5550001", "Name", "Al", "_Bob_", "é日x" }
	math.randomseed(20261213)
	for _ = 1, 20000 do
		local list, text = {}, {}
		for _ = 1, math.random(0, 8) do
			table.insert(list, pool[math.random(#pool)])
		end
		for _ = 1, math.random(1, 6) do
			table.insert(text, parts[math.random(#parts)])
		end
		local s = table.concat(text)
		local names = Words.names(list)
		if utf8.len(s) ~= 64 then
			t.eq(Words.clean(s, names), Words.scrub(s, names.list), s .. " / " .. table.concat(list, ", "))
		end
	end
end)

t.test("a client can't say someone's user ID as its version", function()
	for said, sent in { ["5551234567"] = false, ["0.746.5551234567.1"] = false, ["0.746.0.5551234567"] = "0.746.0", ["0.746.0"] = "0.746.0" } do
		t.eq(M.Inbox.device({ os = "Computer", browser_version = said }).browser_version or false, sent, said)
	end
end)

t.test("a player whose choice isn't known yet isn't counted among anyone's friends", function()
	local world, G, batches = I.game({ options = { friendsInServer = true }, world = { readDelay = 30 } })
	world.datastore["Glitchless/u7770010"] = "off"
	world.datastore["Glitchless/u7770011"] = "on"
	local off = world:join("OffGuy", { userId = 7770010 })
	local on = world:join("OnGuy", { userId = 7770011 })
	world:befriend(off, on)
	world:startClient(off)
	world:startClient(on)
	world:run(60)
	for _, w in I.ofType(playerEvents(batches), "frame_window") do
		t.eq(w.ctx.friends_in_server, 0, "friends")
	end
end)

-- ───────────────────────────── one client, one batch ─────────────────────────────

-- Custom events full of words: 12 lists of 16 strings each, every one saying `word`.
local told = 0
local function wordy(n, word)
	local events = {}
	for i = 1, n do
		local attrs = {}
		for a = 1, 12 do
			local list = {}
			for k = 1, 16 do
				told += 1
				list[k] = word .. " " .. told .. string.rep("z", 40)
			end
			attrs["k" .. a] = list
		end
		events[i] = { type = "custom", name = "e", attrs = attrs }
	end
	return events
end

t.test("a client that sends as many words as it can doesn't hold up the server", function()
	local world, G, batches = I.game()
	local list = {}
	for i = 1, 40 do
		list[i] = world:join("Player" .. i .. "x", { displayName = "Display Name " .. i })
	end
	world:run(1)
	local worst = 0
	for _ = 1, 20 do
		local began = os.clock()
		for _ = 1, 3 do
			fire(world, list[40], { op = "events", events = wordy(64, "Player1x Display Name 7") })
		end
		worst = math.max(worst, os.clock() - began)
		for _ = 1, 30 do
			began = os.clock()
			world:step(1 / 30)
			worst = math.max(worst, os.clock() - began)
		end
	end
	t.ok(worst < 0.25, "the longest the server stood still, in seconds (33 before): " .. worst)
	local text = serde.encode("json", batches)
	t.ok(not string.find(text, "Player1x", 1, true) and not string.find(text, "Display Name 7", 1, true), "and no name went")
end)

t.test("ordinary play is nowhere near the allowance of words", function()
	local world, G, batches = I.game()
	local c = world:join("Busy")
	local CG = world:startClient(c)
	world:run(1)
	for i = 1, 240 do -- 8 a second
		world.currentDm = c.dm
		CG.track("shot", { weapon = "bow", target = "goblin_archer", distance = i, crit = i % 5 == 0 })
		world.currentDm = world.server
		world:run(0.125)
	end
	world:run(20)
	local n = 0
	for _, e in playerEvents(batches) do
		n += if e.name == "shot" then 1 else 0
	end
	t.eq(n, 240, "all of them")
end)

t.test("nor are 10 events a second of 20 attributes each, all the messages allow", function()
	local world, G, batches = I.game()
	local c = world:join("Busy")
	local CG = world:startClient(c)
	world:run(1)
	for i = 1, 900 do -- a minute and a half
		local attrs = {}
		for a = 1, 10 do
			attrs["some_word_" .. a] = "legendary_" .. (i + a) % 7
			attrs["a_number_" .. a] = i * a
		end
		world.currentDm = c.dm
		CG.track("shot", attrs)
		world.currentDm = world.server
		world:run(0.1)
	end
	world:run(20)
	local n = 0
	for _, e in playerEvents(batches) do
		n += if e.name == "shot" then 1 else 0
	end
	t.ok(n >= 880, "kept, of 900: " .. n)
end)

t.test("a batch too big to send goes in halves, each event once", function()
	local tooBig = 0
	local world, G, batches
	world, G, batches = I.game({ options = { flushInterval = 60 }, answer = function(_, req)
		if #req.Body > 1000000 then
			tooBig += 1
			return { StatusCode = 413, Body = "{}", Headers = {} }
		end
		return nil
	end })
	local c = world:join("Chatty")
	world:run(1)
	for i = 1, 1500 do
		G.track(c.serverPlayer, "e" .. i, { a = string.rep("a", 64), l = { string.rep("b", 64) .. i, string.rep("c", 60) .. i, string.rep("d", 60) .. i, string.rep("f", 60) .. i, string.rep("g", 60) .. i, string.rep("h", 60) .. i, string.rep("i", 60) .. i, string.rep("j", 60) .. i, string.rep("k", 60) .. i, string.rep("m", 60) .. i, string.rep("n", 60) .. i } })
	end
	world:run(70)
	t.eq(tooBig, 0, "none over intake's limit")
	local seen, n, ids = {}, 0, {}
	for _, b in batches do
		t.eq(ids[b.batch_id], nil, "its own batch_id")
		ids[b.batch_id] = true
		for _, e in b.events do
			if e.type == "custom" then
				n += 1
				seen[e.name] = true
			end
		end
	end
	local different = 0
	for _ in seen do
		different += 1
	end
	t.eq({ n, different }, { 1500, 1500 }, "every event, once")
end)

t.test("a request HttpService finds too large is dropped, and holds nobody else up", function()
	local refused = 0
	local world, G, batches
	world, G, batches = I.game({ answer = function(_, req)
		if string.find(req.Body, "unsendable", 1, true) then
			refused += 1
			return { __error = "HttpError: Post data too large. Limit: 1024 KB. Post size: 1100 KB" }
		end
		return nil
	end })
	local a, b = world:join("Big"), world:join("Small")
	world:run(1)
	G.track(a.serverPlayer, "unsendable")
	G.track(b.serverPlayer, "fine")
	world:run(20)
	t.eq(refused, 1, "tried once")
	t.ok(named(playerEvents(batches), "fine"), "the other player's")
end)

t.test("closing with 350 players sends every session", function()
	local world, G, batches = I.game({ world = { httpDelay = 0.1 } })
	for i = 1, 350 do
		world:join("P" .. i .. "x")
	end
	world:run(2, 1 / 10)
	t.ok(world:shutdown(30), "in time")
	t.eq(#I.playerSessions(batches), 350, "sessions")
end)

t.test("a slow device's usual frame is known by its 32nd frame, not guessed as 0", function()
	local ms = 0
	local f = M.Frames.new(function()
		return ms
	end)
	for _ = 1, 32 do
		ms += 60
		f:frame(60, {})
	end
	f:close()
	for _ = 1, 48 do
		ms += 60
		f:frame(60, {})
	end
	local _, hitches = f:close()
	t.eq(#hitches, 0, "hitches of a steady 60 ms")
end)
