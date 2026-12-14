--!nocheck
-- The player's off switch (SPEC §4d) on a Roblox that is slow or failing: nothing of a player's is sent before their
-- saved choice is known, what they chose last is what is saved, and what was waiting is dropped, batches on their way
-- included.
local t = require("./lib/t")
local I = require("./lib/intake")
local Enum = require("./lib/roblox").Enum

local function types(batches)
	local out = {}
	for _, id in I.playerSessions(batches) do
		for _, e in I.eventsOf(batches, id) do
			out[e.type] = (out[e.type] or 0) + 1
		end
	end
	return out
end

local function setOff(world, id)
	world.datastore["Glitchless/u" .. id] = "off"
end

-- ───────────────────────────── before the choice is known ─────────────────────────────

t.test("a saved off that takes 30 s to read: nothing goes meanwhile, by its turn, flush(), or the window", function()
	local world, G, batches = I.game({ world = { readDelay = 30 } })
	setOff(world, 5550001)
	local c = world:join("Slow", { userId = 5550001 })
	world:startClient(c)
	world:run(10)
	G.track(c.serverPlayer, "opened_shop")
	G.flush()
	world:run(19)
	t.eq(#I.playerSessions(batches), 0, "nothing while the choice is being read")
	world:run(20)
	world:leave(c)
	world:run(2)
	t.eq(#I.playerSessions(batches), 0, "nor once it says off")
	t.eq(G.isEnabled(c.serverPlayer), false, "off")
end)

t.test("a saved on that takes 30 s to read: everything from the join goes once it is known", function()
	local world, G, batches = I.game({ world = { readDelay = 30 } })
	world.datastore["Glitchless/u5550002"] = "on"
	local c = world:join("Patient", { userId = 5550002 })
	world:startClient(c)
	world:run(1)
	G.track(c.serverPlayer, "opened_shop")
	world:run(50)
	world:leave(c)
	world:run(2)
	local ids = I.playerSessions(batches)
	t.eq(#ids, 1, "one session")
	local events = I.eventsOf(batches, ids[1])
	t.eq(events[1].type, "session_start", "its start first")
	t.ok(I.find(events, function(e)
		return e.name == "opened_shop"
	end), "what came before the answer")
	t.near(events[#events].duration_s, 51, 1, "its whole length")
end)

t.test("the player leaves before their saved choice is read: off sends nothing, on sends the whole session", function()
	for _, saved in { "off", "on", "none" } do
		local world, G, batches = I.game({ world = { readDelay = 20 } })
		if saved ~= "none" then
			world.datastore["Glitchless/u5550003"] = saved
		end
		local c = world:join("Brief", { userId = 5550003 })
		world:startClient(c)
		world:run(8)
		G.track(c.serverPlayer, "looked_around")
		world:leave(c, Enum.PlayerExitReason.CreatorKick)
		world:run(5)
		t.eq(#I.playerSessions(batches), 0, saved .. ": nothing before the answer")
		world:run(10)
		local ids = I.playerSessions(batches)
		t.eq(#ids, if saved == "off" then 0 else 1, saved .. ": after it")
		if saved ~= "off" then
			local events = I.eventsOf(batches, ids[1])
			t.eq(events[#events].reason, "kicked", "its end too")
		end
	end
end)

t.test("the server closes before the choice is read: an answer in time counts, an unknown choice sends nothing", function()
	for _, case in { { delay = 12, saved = "on", sent = 1 }, { delay = 12, saved = "off", sent = 0 }, { delay = 60, saved = "on", sent = 0 } } do
		local world, G, batches = I.game({ world = { readDelay = case.delay } })
		world.datastore["Glitchless/u5550004"] = case.saved
		local c = world:join("Last", { userId = 5550004 })
		world:startClient(c)
		world:run(3)
		t.ok(world:shutdown(30), "BindToClose finished in its 30 s")
		t.eq(#I.playerSessions(batches), case.sent, case.saved .. " read after " .. case.delay .. " s")
		t.ok(I.serverSession(batches), "the server's own session went")
	end
end)

t.test("a read that fails on a live server is tried again, and nothing goes until it answers", function()
	local world, G, batches = I.game({ world = { datastoreBroken = 3 } })
	setOff(world, 5550005)
	local off = world:join("Off", { userId = 5550005 })
	world:startClient(off)
	world:run(40)
	world:leave(off)
	world:run(2)
	t.eq(#world.reads, 4, "three that failed, then the answer")
	t.eq(#I.playerSessions(batches), 0, "off all the same")

	local w2, G2, b2 = I.game({ world = { datastoreBroken = 3 } })
	local on = w2:join("On", { userId = 5550006 })
	w2:startClient(on)
	w2:run(5)
	t.eq(#I.playerSessions(b2), 0, "nothing yet")
	w2:run(40)
	t.eq(#I.playerSessions(b2), 1, "no saved choice: on, as by default")
end)

t.test("a choice that can't be read at all on a live server: off for this visit, nothing saved, until they say yes", function()
	local world, G, batches = I.game({ world = { datastoreBroken = true } })
	local c = world:join("Unknown", { userId = 5550007 })
	local CG = world:startClient(c)
	world:run(200, 1 / 20)
	t.eq(#I.playerSessions(batches), 0, "nothing sent")
	t.ok(#world.reads <= 10, "a handful of tries: " .. #world.reads)
	t.eq(G.isEnabled(c.serverPlayer), false, "off on the server")
	t.eq(CG.isEnabled(), false, "and on the client")
	t.eq(#world.saves, 0, "their choice isn't touched")
	G.setEnabled(c.serverPlayer, true)
	world:run(20)
	t.eq(#I.playerSessions(batches), 1, "they said yes")
	t.eq(world.datastore["Glitchless/u5550007"], "on", "and it is saved")
end)

t.test("in Studio a place with no DataStore still sends by default, after one try", function()
	local world, G, batches = I.game({ studio = true, world = { datastoreBroken = true } })
	local c = world:join("Dev")
	world:startClient(c)
	world:run(20)
	t.eq(#I.playerSessions(batches), 1, "the tester's session")
	t.eq(#world.reads, 1, "one read")
	local said = 0
	for _, m in world.warnings do
		said += if string.find(m, "DataStore", 1, true) then 1 else 0
	end
	t.eq(said, 1, "said once")
end)

t.test("the player chooses while the saved choice is being read: theirs stands", function()
	local world, G, batches = I.game({ world = { readDelay = 10 } })
	setOff(world, 5550008)
	local c = world:join("Decided", { userId = 5550008 })
	world:startClient(c)
	world:run(2)
	G.setEnabled(c.serverPlayer, true)
	world:run(30)
	t.eq(#I.playerSessions(batches), 1, "on, whatever was saved")
	t.eq(world.datastore["Glitchless/u5550008"], "on", "saved")
	-- and the old answer, come late, isn't taken for what is saved now
	G.setEnabled(c.serverPlayer, false)
	world:run(10)
	t.eq(world.datastore["Glitchless/u5550008"], "off", "off saved after it")

	local w2, G2, b2 = I.game({ world = { readDelay = 10 } })
	w2.datastore["Glitchless/u5550009"] = "on"
	local d = w2:join("Nope", { userId = 5550009 })
	w2:startClient(d)
	w2:run(2)
	G2.setEnabled(d.serverPlayer, false)
	w2:run(30)
	t.eq(#I.playerSessions(b2), 0, "off, whatever was saved")
	t.eq(w2.datastore["Glitchless/u5550009"], "off", "saved")
end)

t.test("optIn, a yes while the saved choice is being read: nothing from before the yes is sent", function()
	local world, G, batches = I.game({ options = { optIn = true }, world = { readDelay = 10 } })
	local c = world:join("Asked", { userId = 5550010 })
	local CG = world:startClient(c)
	world:run(1)
	G.track(c.serverPlayer, "before_yes")
	world.currentDm = c.dm
	CG.track("before_yes_client")
	world.currentDm = world.server
	world:run(3)
	local yesAt = world:nowMs()
	G.setEnabled(c.serverPlayer, true)
	world:run(1)
	G.track(c.serverPlayer, "after_yes")
	world:run(30)
	world:leave(c)
	world:run(2)
	local ids = I.playerSessions(batches)
	t.eq(#ids, 1, "one session")
	local events = I.eventsOf(batches, ids[1])
	for _, e in events do
		t.ok(e.ts >= yesAt - 1, e.type .. " from before the yes")
		t.ok(e.name ~= "before_yes" and e.name ~= "before_yes_client", "an event from before the yes")
	end
	t.ok(I.find(events, function(e)
		return e.name == "after_yes"
	end), "what came after it went")
end)

-- ───────────────────────────── saving ─────────────────────────────

t.test("a choice flipped again and again is saved as it ended, in a write or two", function()
	local world, G, batches = I.game({ world = { saveDelay = 0.5 } })
	local c = world:join("Fickle", { userId = 5550011 })
	world:startClient(c)
	world:run(2)
	for i = 1, 41 do
		G.setEnabled(c.serverPlayer, i % 2 == 0)
	end
	world:run(20)
	t.eq(world.datastore["Glitchless/u5550011"], "off", "the last one")
	t.ok(#world.saves <= 2, "writes: " .. #world.saves)
	for _ = 1, 10 do
		G.setEnabled(c.serverPlayer, false)
		world:run(1)
	end
	t.ok(#world.saves <= 2, "the same choice again isn't written: " .. #world.saves)
end)

t.test("a client can't make the server write more than once every 6 seconds", function()
	local world, G, batches = I.game()
	local c = world:join("Spam", { userId = 5550012 })
	world:startClient(c)
	world:run(1)
	local remote = c.dm.ReplicatedStorage.Glitchless.GlitchlessRemote
	local last
	world:run(60, 1 / 60, function(i)
		if i % 30 == 0 then
			last = i % 60 == 0
			world.currentDm = c.dm
			remote:FireServer({ op = "enabled", on = last })
			world.currentDm = world.server
		end
	end)
	t.ok(#world.saves <= 11, "writes in a minute: " .. #world.saves)
end)

t.test("a save that fails is tried again, also after the player left", function()
	local world, G, batches = I.game({ world = { savesBroken = 3 } })
	local c = world:join("Gone", { userId = 5550013 })
	world:startClient(c)
	world:run(2)
	G.setEnabled(c.serverPlayer, false)
	world:run(0.5)
	world:leave(c)
	world:run(30)
	t.eq(world.datastore["Glitchless/u5550013"], "off", "saved in the end")
	t.eq(#world.saves, 4, "three that failed and the one that held")
end)

t.test("off then on again within the wait, then they leave: the last choice is saved at once", function()
	local world, G, batches = I.game()
	local c = world:join("Quick", { userId = 5550014 })
	world:startClient(c)
	world:run(2)
	G.setEnabled(c.serverPlayer, true)
	world:run(0.5)
	G.setEnabled(c.serverPlayer, false)
	world:run(0.5)
	t.eq(world.datastore["Glitchless/u5550014"], "on", "the second write waits its turn")
	world:leave(c)
	world:run(1)
	t.eq(world.datastore["Glitchless/u5550014"], "off", "not once they leave: their next server reads it")
end)

t.test("back in the same server while their off is still being saved: it stands, without asking the DataStore", function()
	local world, G, batches = I.game({ world = { savesBroken = 4 } })
	local c = world:join("Back", { userId = 5550015 })
	world:startClient(c)
	world:run(2)
	G.setEnabled(c.serverPlayer, false)
	world:run(1)
	world:leave(c)
	world:run(1)
	local c2 = world:join("Back", { userId = 5550015 })
	world:startClient(c2)
	world:run(30)
	t.eq(#I.playerSessions(batches), 0, "nothing sent on their second visit")
	t.eq(world.datastore["Glitchless/u5550015"], "off", "and it was saved")
	G.setEnabled(c2.serverPlayer, true)
	world:run(8)
	t.eq(world.datastore["Glitchless/u5550015"], "on", "a later choice is written over it")
end)

t.test("the server closes with a choice unsaved: it is written before the server goes", function()
	local world, G, batches = I.game({ world = { savesBroken = 2 } })
	local c = world:join("Closing", { userId = 5550016 })
	world:startClient(c)
	world:run(2)
	G.setEnabled(c.serverPlayer, false)
	t.ok(world:shutdown(30), "BindToClose finished")
	t.eq(world.datastore["Glitchless/u5550016"], "off", "saved")
end)

t.test("a DataStore that never answers doesn't keep a closing server past its 30 s", function()
	local world, G, batches = I.game({ world = { savesBroken = true } })
	local c = world:join("Stuck", { userId = 5550017 })
	world:startClient(c)
	world:run(2)
	G.setEnabled(c.serverPlayer, false)
	t.ok(world:shutdown(30), "BindToClose finished")
	t.ok(#world.saves < 100, "without hammering it: " .. #world.saves)
end)

-- ───────────────────────────── batches on their way ─────────────────────────────

t.test("off while a batch is on its way: intake's failure isn't tried again", function()
	local tries = {}
	local world, G, batches = I.game({
		world = { httpDelay = 2 },
		answer = function(body)
			if body.role == nil then
				tries[body.batch_id] = (tries[body.batch_id] or 0) + 1
				return { StatusCode = 500, Body = "{}", Headers = {} }
			end
			return nil
		end,
	})
	local c = world:join("Midway")
	world:startClient(c)
	for _ = 1, 400 do
		world:step(1 / 20)
		if next(tries) then
			break
		end
	end
	t.ok(next(tries), "a batch is on its way")
	G.setEnabled(c.serverPlayer, false)
	world:run(120, 1 / 20)
	local n = 0
	for _, k in tries do
		n += k
	end
	t.eq(n, 1, "the one try that had already left")
end)
