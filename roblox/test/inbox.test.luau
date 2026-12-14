--!nocheck
-- What a client can make the server do (SPEC §5e): every message is rebuilt from what its type has, however odd, at a
-- cost that doesn't grow with what the client put in it; and `clientCalls` says which of the game's calls count.
local t = require("./lib/t")
local I = require("./lib/intake")
local Roblox = require("./lib/roblox")
local M = Roblox.modules()
local Inbox, Words, Errors, Json = M.Inbox, M.Words, M.Errors, M.Json

-- A table of `n` entries made by `at(i)` (key, value) that counts how many were looked at.
local function counted(n, at)
	local seen = { n = 0 }
	return setmetatable({}, {
		__iter = function()
			local i = 0
			return function()
				i += 1
				if i > n then
					return nil
				end
				seen.n += 1
				return at(i)
			end
		end,
	}), seen
end

local function size(tbl)
	local n = 0
	for _ in tbl or {} do
		n += 1
	end
	return n
end

-- ───────────────────────────── junk ─────────────────────────────

t.test("junk of every shape is nil or a plain event, never an error", function()
	local junk = { 0, -1, 0 / 0, math.huge, true, false, "", "x", "\xff\xfe", {}, { {} }, { a = { b = {} } }, newproxy() }
	local types = { "frame_window", "hitch", "counts", "load", "error", "custom", "level_start", "level_complete", "level_fail", "level_abandon", "level_clear", "death", "props", "zone", "group", "session_end", "nope" }
	local fields = { "ts", "ft", "frames", "screen", "ctx", "net", "duration_ms", "causes", "counts", "dropped", "message", "stack", "attrs", "kind", "name", "level", "score", "cause", "props", "remove", "zone", "quality" }
	for _, v in junk do
		Inbox.event(v)
		Inbox.device(v)
		for _, ty in types do
			local e = { type = ty }
			for _, f in fields do
				e[f] = v
			end
			local out = Inbox.event(e)
			if out then
				t.ok(type(out) == "table" and type(out.type) == "string", ty)
				Json.encode(out) -- it can be sent
			end
		end
	end
	t.eq(Inbox.event({ type = "group", kind = "match", id = "stolen-match-id" }), nil, "a group")
	t.eq(Inbox.event({ type = "session_end", reason = "fake" }), nil, "an end")
end)

-- ───────────────────────────── the work one event can cause ─────────────────────────────

t.test("however much a client puts in an event, the server looks at a fixed number of entries", function()
	local N = 100000
	local cases = {
		{ "a sketch's buckets", 513, function(x)
			return { type = "frame_window", frames = 5, ft = { a = 0.02, b = x } }
		end, function(i)
			return "x" .. i, 1
		end },
		{ "gauges", 64, function(x)
			return { type = "hitch", duration_ms = 100, ctx = x }
		end, function(i)
			return "not a key " .. i, 1
		end },
		{ "a hitch's causes", 16, function(x)
			return { type = "hitch", duration_ms = 100, causes = x }
		end, function(i)
			return i, "nothing"
		end },
		{ "counts", 256, function(x)
			return { type = "counts", counts = x }
		end, function(i)
			return i, "nothing"
		end },
		{ "a count's words", 64, function(x)
			return { type = "counts", counts = { { name = "shot", n = 1, attrs = x } } }
		end, function(i)
			return "k" .. i, {}
		end },
		{ "a count's sums", 64, function(x)
			return { type = "counts", counts = { { name = "shot", n = 1, sums = x } } }
		end, function(i)
			return "k" .. i, {}
		end },
		{ "attributes", 64, function(x)
			return { type = "custom", name = "shot", attrs = x }
		end, function(i)
			return "k" .. i, i
		end },
		{ "a list in the attributes", 64, function(x)
			return { type = "custom", name = "shot", attrs = { list = x } }
		end, function(i)
			return i, {}
		end },
		{ "properties", 64, function(x)
			return { type = "props", props = x }
		end, function(i)
			return i, i
		end },
		{ "properties to remove", 64, function(x)
			return { type = "props", remove = x }
		end, function(i)
			return i, i
		end },
	}
	for _, c in cases do
		local x, seen = counted(N, c[4])
		Inbox.event(c[3](x))
		t.ok(seen.n <= c[2] + 1, c[1] .. ": looked at " .. seen.n .. " of " .. N)
	end
end)

t.test("long text of the worst kind is read at once: spaces, dots, digits, broken UTF-8", function()
	local N = 20000 -- small enough that a regression fails in seconds instead of hanging
	local long = {
		spaces = "x" .. string.rep(" ", N) .. "x",
		dots = string.rep("a.", N / 2),
		word = string.rep("a", N) .. ".",
		digits = string.rep("9", N),
		colons = string.rep(":1", N / 2),
		emoji = string.rep("😀", N / 4) .. ".",
		broken = string.rep("\x80", N),
	}
	for name, s in long do
		local began = os.clock()
		Words.trim(s)
		for _, e in {
			{ type = "custom", name = s, attrs = { [s] = s, k = s, l = { s, s } } },
			{ type = "error", message = s, stack = s .. ":1 function " .. s, attrs = { k = s } },
			{ type = "error", message = s .. ":1: boom", stack = "Script '" .. s .. "', Line 1 - function " .. s },
			{ type = "level_fail", level = s, cause = s },
			{ type = "props", props = { [s] = s, mode = s }, remove = { s } },
			{ type = "counts", counts = { { name = s, n = 1, attrs = { [s] = s }, sums = { [s] = 1 } } } },
			{ type = "hitch", duration_ms = 60, ctx = { [s] = 1 } },
			{ type = "zone", zone = s },
		} do
			local out = Inbox.event(e)
			if out and out.type == "error" then
				Errors.fingerprint("script", Errors.read(out.message, out.stack).message, Errors.read(out.message, out.stack).fn)
			elseif out and out.type == "props" then
				Words.propValue(out.props.mode)
			end
		end
		local ms = (os.clock() - began) * 1000
		t.ok(ms < 100, name .. " took " .. math.floor(ms) .. " ms")
	end
end)

t.test("trim and the last name of a path are what they were", function()
	for _, c in { { "  a b  ", "a b" }, { "", "" }, { "   ", "" }, { "a", "a" }, { "\t\na\n", "a" }, { " a", "a" }, { "a ", "a" } } do
		t.eq(Words.trim(c[1]), c[2], "trim '" .. c[1] .. "'")
	end
	for _, c in { { "Workspace.Car.Engine", "Engine" }, { "Engine", "Engine" }, { "Workspace.Car.", "Workspace.Car." }, { ".", "." }, { "A.B C", "B C" } } do
		t.eq(Errors.read("boom", c[1] .. ":1 function f").fn, c[2] .. ".f", c[1])
	end
end)

t.test("an honest event passes as it was", function()
	local e = Inbox.event({ type = "custom", name = "found_item", ts = 5, attrs = { item = "key", n = 2, tags = { "a", "b" }, ok = true } })
	t.eq(e, { type = "custom", name = "found_item", ts = 5, attrs = { item = "key", n = 2, tags = { "a", "b" }, ok = true } }, "custom")
	local b = {}
	for i = 1, 512 do
		b[tostring(i)] = 1
	end
	t.eq(Inbox.event({ type = "frame_window", frames = 512, ft = { a = 0.02, b = b } }).ft.n, 512, "a sketch with 512 buckets")
	local gauges = {}
	for i = 1, 16 do
		gauges["g" .. i] = i
	end
	t.eq(size(Inbox.event({ type = "hitch", duration_ms = 60, ctx = gauges }).ctx), 16, "16 gauges")
	local p = Inbox.event({ type = "props", props = { mode = "duel" }, remove = { "rank" } })
	t.eq(p, { type = "props", props = { mode = "duel" }, remove = { "rank" } }, "props")
end)

-- ───────────────────────────── on the server ─────────────────────────────

local function fire(world, c, events)
	world.currentDm = c.dm
	c.dm.ReplicatedStorage.Glitchless.GlitchlessRemote:FireServer({ op = "events", events = events })
	world.currentDm = world.server
end

-- The same without the copy a RemoteEvent makes, so a counted table arrives as it is.
local function hand(world, c, events)
	world.server.ReplicatedStorage.Glitchless.GlitchlessRemote.OnServerEvent:Fire(c.serverPlayer, { op = "events", events = events })
end

t.test("a minute's budget is spent before an event is read, and a made-up type is never read at all", function()
	local world, G, batches = I.game()
	local c = world:join("Flood")
	world:run(1)
	-- 30 props events are allowed a minute: the ones after aren't looked into
	local function props()
		return counted(50, function(i)
			return "k" .. i, i
		end)
	end
	local looked = {}
	for m = 1, 5 do
		local events = {}
		for i = 1, 8 do
			local x, seen = props()
			table.insert(looked, seen)
			events[i] = { type = "props", props = x }
		end
		hand(world, c, events)
	end
	local read = 0
	for _, s in looked do
		read += if s.n > 0 then 1 else 0
	end
	t.eq(read, 30, "read")
	local x, seen = props()
	hand(world, c, { { type = "made_up", props = x }, { type = 5 }, { type = {} } })
	t.eq(seen.n, 0, "a made-up type")
end)

t.test("keys and types a client makes up don't pile up in the server's memory", function()
	local world, G, batches = I.game({ studio = true })
	local c = world:join("Maker")
	world:startClient(c)
	world:run(1)
	for m = 1, 60 do
		local events = {}
		for i = 1, 10 do
			local props = {}
			for k = 1, 20 do
				props["Bad Key " .. m .. "." .. i .. "." .. k] = 1
				props["fine_" .. m .. "_" .. i .. "_" .. k] = 1.5
			end
			events[i] = { type = "props", props = props }
		end
		fire(world, c, events)
		world:run(1)
	end
	t.ok(#world.warnings <= 10, "warnings: " .. #world.warnings)
end)

t.test("the game's own bad properties are each named, 50 of them at most, and what matters is still said after", function()
	local world, G, batches = I.game({ studio = true })
	local c = world:join("P")
	world:run(1)
	G.setProperties(c.serverPlayer, { ["Bad Key"] = 1, speed = 1.5 })
	local text = ""
	for _, w in world.warnings do
		text ..= w .. "\n"
	end
	t.ok(string.find(text, "Bad Key", 1, true), "the key that breaks the rules, by name")
	t.ok(string.find(text, "speed", 1, true), "the value that does, by its key")
	for i = 1, 300 do
		G.setProperties(c.serverPlayer, { ["Bad Key " .. i] = 1 })
	end
	t.ok(#world.warnings <= 60, "warnings: " .. #world.warnings)
	local before = #world.warnings
	G.track("no player", "x")
	t.eq(#world.warnings, before + 1, "another kind of warning is still made")
end)

-- ───────────────────────────── clientCalls ─────────────────────────────

local function play(options)
	local world, G, batches = I.game({ studio = true, options = options })
	local c = world:join("Caller")
	local CG = world:startClient(c)
	world:run(2)
	world.currentDm = c.dm
	CG.track("claimed_prize", { gold = 1000000 })
	CG.count("shot", { weapon = "bow" })
	CG.levelStart("forest")
	CG.levelComplete("forest", { score = 99 })
	CG.death({ cause = "lava" })
	CG.setProperties({ rank = "gold" })
	CG.setZone("cave")
	CG.setContext({ enemies = 12 })
	CG.error("a caught one")
	c.dm.ScriptContext.Error:Fire("Players.Caller.PlayerGui.Menu:3: attempt to index nil", "Players.Caller.PlayerGui.Menu, line 3")
	world.currentDm = world.server
	world:run(12)
	world:leave(c)
	world:run(2)
	local events = I.eventsOf(batches, I.playerSessions(batches)[1])
	local got = {}
	for _, e in events do
		got[if e.type == "error" then "error:" .. e.kind else e.type] = e
	end
	return got, world, events
end

t.test("clientCalls: every call from a LocalScript counts by default", function()
	for _, options in { {}, { clientCalls = true } } do
		local got, _, events = play(options)
		for _, ty in { "custom", "counts", "level_start", "level_complete", "death", "error:manual", "error:script", "frame_window", "load" } do
			t.ok(got[ty], ty)
		end
		t.ok(I.find(events, function(e)
			return e.zone == "cave"
		end), "the zone")
		t.ok(I.find(events, function(e)
			return e.ctx and e.ctx.enemies == 12
		end), "a gauge")
	end
end)

t.test("clientCalls = false: only what Glitchless measures itself is taken from a client", function()
	local got, world, events = play({ clientCalls = false })
	for _, ty in { "custom", "counts", "level_start", "level_complete", "death", "error:manual" } do
		t.eq(got[ty], nil, ty)
	end
	for _, ty in { "error:script", "frame_window", "load" } do
		t.ok(got[ty], ty .. " still goes")
	end
	for _, e in events do
		t.eq(e.zone, nil, "no zone")
		t.eq(e.ctx and e.ctx.enemies, nil, "no gauge of the game's")
		t.eq(e.props and e.props.rank, nil, "no property")
	end
	t.ok(got.frame_window.ctx.instances, "the gauge that is Glitchless's own")
	local said = {}
	for _, w in world.warnings do
		if string.find(w, "clientCalls", 1, true) then
			table.insert(said, w)
		end
	end
	t.ok(#said >= 8 and #said <= 12, "said once a call: " .. #said)
end)

t.test("clientCalls = a list: those calls and no others; a wrong name is said", function()
	local got, world, events = play({ clientCalls = { "death", "setZone", "fly" } })
	t.ok(got.death, "death")
	t.ok(I.find(events, function(e)
		return e.zone == "cave"
	end), "setZone")
	for _, ty in { "custom", "counts", "level_start", "error:manual" } do
		t.eq(got[ty], nil, ty)
	end
	t.ok(I.find(world.warnings, function(w)
		return string.find(w, '"fly"', 1, true) ~= nil
	end), "fly isn't one")
end)

t.test("clientCalls = false leaves a server's calls and the player's own off switch alone", function()
	local world, G, batches = I.game({ options = { clientCalls = false } })
	local c = world:join("Server")
	local CG = world:startClient(c)
	world:run(2)
	G.track(c.serverPlayer, "prize", { gold = 5 })
	world:run(20)
	t.ok(I.find(I.eventsOf(batches, I.playerSessions(batches)[1]), function(e)
		return e.name == "prize"
	end), "the server's track")
	world.currentDm = c.dm
	CG.setEnabled(false)
	world.currentDm = world.server
	world:run(2)
	t.eq(G.isEnabled(c.serverPlayer), false, "off, from the client")
end)
