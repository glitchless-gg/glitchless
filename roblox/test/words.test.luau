--!nocheck
-- Property, attribute and group rules against packages/sdk/src/props.js and groups.js, and the name scrub.
local fs = require("@lune/fs")
local serde = require("@lune/serde")
local t = require("./lib/t")
local Roblox = require("./lib/roblox")
local M = Roblox.modules()
local Words, Json = M.Words, M.Json

local fx = serde.decode("json", fs.readFile("roblox/test/fixtures/js-fixture.json"))

t.test("property values pass and drop as in the JavaScript SDK", function()
	for _, p in fx.props do
		t.eq(Words.propValue(p.value), p.sent, "value " .. p.value)
	end
end)

t.test("property keys pass and drop as in the JavaScript SDK", function()
	for _, k in fx.keys do
		t.eq(Words.propKeyProblem(k.key) == nil, k.ok, "key " .. k.key)
	end
	t.ok(Words.propKeyProblem("userid"), "Roblox's own words for a player's ID are refused too")
	t.ok(Words.propKeyProblem("display_name"), "display_name")
end)

t.test("match IDs hash as every Glitchless SDK hashes them", function()
	for _, g in fx.groups do
		t.eq(Words.hashGroupId(g.service, g.id), g.hashed, g.service .. ":" .. g.id)
	end
	t.eq(Words.validGroupId("short"), false, "too short")
	t.eq(Words.validGroupId("race 42 here"), false, "spaces")
	t.eq(Words.validGroupId("8f2c91d0-4ab7-4c1e-9a51-1b2c3d4e5f60"), true, "a JobId")
end)

t.test("numbers: whole within a million pass, fractions and big ones don't", function()
	t.eq(Words.propValue(3), 3, "3")
	t.eq(Words.propValue(-1000000), -1000000, "-1e6")
	t.eq(Words.propValue(1.5), nil, "1.5")
	t.eq(Words.propValue(1000001), nil, "1e6+1")
	t.eq(Words.propValue(true), true, "true")
	t.eq(Words.propValue(Roblox.Enum.HttpCompression.Gzip), "Gzip", "an EnumItem goes as its name")
	t.eq(Words.propValue({}), nil, "a table")
end)

t.test("attributes keep 12 by key, cut strings, keep lists of 16 and drop the rest", function()
	local attrs = { list = { "a", "b", "a", 3, true, {} }, long = string.rep("x", 80), n = 2.5, ok = true, inst = newproxy() }
	for i = 1, 14 do
		attrs["k" .. string.format("%02d", i)] = i
	end
	local out = Words.attrs(attrs)
	local count = 0
	for _ in out do
		count += 1
	end
	t.eq(count, 12, "12 attributes")
	t.eq(out.k01, 1, "first by key")
	t.eq(out.list, nil, "past the 12th by key")
	local small = Words.attrs({ list = { "a", "b", "a", 3, true, {} }, long = string.rep("x", 80) })
	t.eq(small.list, { "a", "b", 3, true }, "distinct, values only")
	t.eq(#small.long, 64, "cut to 64")
	t.eq(Json.encode(Words.attrs({ deck = {} }) or {}), "{}", "an empty list is no attribute")
end)

t.test("strings are cut by characters, never in the middle of one", function()
	local s = string.rep("é", 70)
	local cut = Words.cut(s, 64)
	t.eq(utf8.len(cut), 64, "64 characters")
	t.ok(utf8.len(cut) ~= nil, "valid UTF-8")
end)

t.test("names and user IDs are scrubbed where they stand as words", function()
	local names = { "xX_Racer_Xx", "Speedy Kid", "2840198822", "Bob" }
	local text = "Players.xX_Racer_Xx.PlayerGui.Hud:12: attempt to index nil; Workspace.Bob.Animate; key Player_2840198822; Bobby stays; Speedy Kid said hi"
	local out = Words.scrub(text, names)
	t.eq(out, "Players.<player>.PlayerGui.Hud:12: attempt to index nil; Workspace.<player>.Animate; key Player_<user>; Bobby stays; <player> said hi", "scrubbed")
	t.eq(Words.scrub("key 2840198822 lost", names), "key <user> lost", "a user ID on its own")
	t.eq(Words.scrub("Al went", { "Al" }), "Al went", "names under 3 characters are left alone")
	t.eq(Words.scrub("50% (a.b) done", { "(a.b)" }), "50% <player> done", "pattern characters in a name")
end)

t.test("an event's own words stay when a player is named like one; the game's and players' words are scrubbed", function()
	-- Players named after the SDK's own words (as usernames, display names and a user ID), as on a real server.
	local names = Words.names({ "session", "level", "start", "error", "quit", "script", "physics", "prompt", "death", "Computer", "heartbeat", "anonymous", "user", "2840198822" })
	local function scrubbed(e)
		return Words.scrubEvent(e, names, "kart-racer")
	end
	-- the SDK's own fields, word for word
	t.eq(scrubbed({ type = "session_start", session_type = "user", privacy = "anonymous", device = { browser = "Roblox", os = "Computer" }, server = { tick_source = "heartbeat", build = "dedicated" } }),
		{ type = "session_start", session_type = "user", privacy = "anonymous", device = { browser = "Roblox", os = "Computer" }, server = { tick_source = "heartbeat", build = "dedicated" } }, "session_start")
	t.eq(scrubbed({ type = "session_end", reason = "quit", duration_s = 2840198822 }), { type = "session_end", reason = "quit", duration_s = 2840198822 }, "session_end: its reason, and a number of its own even when it is a user ID")
	t.eq(scrubbed({ type = "level_start", level = "desert_loop" }), { type = "level_start", level = "desert_loop" }, "level_start")
	t.eq(scrubbed({ type = "hitch", causes = { "script", "physics" }, triangles = 2840198822 }), { type = "hitch", causes = { "script", "physics" }, triangles = 2840198822 }, "a hitch's causes and measurements")
	t.eq(scrubbed({ type = "server_window", tick_source = "heartbeat", ctx = { last_buyer = 2840198822, instances = 25000 } }), { type = "server_window", tick_source = "heartbeat", ctx = { instances = 25000 } }, "a server window: its words stay, a gauge that is a user ID goes")

	-- the game's and players' words, scrubbed as before
	t.eq(scrubbed({ type = "error", kind = "script", message = "Players.session.PlayerScripts.Hud:31: start has no kart 2840198822", stack = "Players.session.PlayerScripts.Hud, line 31", source = "Players.session.PlayerScripts.Hud", fn = "Hud.refresh", fingerprint = "0badf00d", recent = { "level_start", "death:start", "error:session has", "boost", "level" } }),
		{ type = "error", kind = "script", message = "Players.<player>.PlayerScripts.Hud:31: <player> has no kart <user>", stack = "Players.<player>.PlayerScripts.Hud, line 31", source = "Players.<player>.PlayerScripts.Hud", fn = "Hud.refresh", fingerprint = "0badf00d", recent = { "level_start", "death:<player>", "error:<player> has", "boost", "<player>" } },
		"an error: its kind and the SDK's steps in recent stay, its text and the game's event names don't")
	t.eq(scrubbed({ type = "custom", name = "gift_for_start", attrs = { to = "level", to_id = 2840198822, list = { "session", "x" }, n = 3 } }),
		{ type = "custom", name = "gift_for_<player>", attrs = { to = "<player>", list = { "<player>", "x" }, n = 3 } }, "a custom event's name and attributes")
	t.eq(scrubbed({ type = "death", cause = "start" }), { type = "death", cause = "<player>" }, "a death's cause")
	t.eq(scrubbed({ type = "level_fail", level = "session_house", cause = "pushed_by_error", zone = "level" }), { type = "level_fail", level = "<player>_house", cause = "pushed_by_<player>", zone = "<player>" }, "a level, its cause and the zone")
	t.eq(scrubbed({ type = "level_complete", level = "desert_loop", score = 2840198822 }), { type = "level_complete", level = "desert_loop" }, "a score that is a user ID")
	t.eq(scrubbed({ type = "props", props = { plot = "level", vip = true } }), { type = "props", props = { plot = "<player>", vip = true } }, "a property's value")
	local hashed = Words.hashGroupId("kart-racer", "party_session_42")
	t.eq(scrubbed({ type = "group", kind = "party", id = "party_session_42", party = "party_session_42", attrs = { leader = "start" } }),
		{ type = "group", kind = "party", id = hashed, party = hashed, attrs = { leader = "<player>" } }, "a group ID the game didn't have hashed, with a name in it, goes hashed; its attributes are scrubbed, its kind stays")
	t.eq(scrubbed({ type = "counts", counts = { { name = "prompt", attrs = { action = "Open", object = "start's House" }, n = 1 }, { name = "gift_to_level", attrs = { to = "session" }, sums = { to_id = 2840198822, coins = 5 }, n = 1 } } }),
		{ type = "counts", counts = { { name = "prompt", attrs = { action = "Open", object = "<player>'s House" }, n = 1 }, { name = "gift_to_<player>", attrs = { to = "<player>" }, sums = { coins = 5 }, n = 1 } } },
		"counters: the SDK's own name stays, the game's names, words and user IDs don't")
end)

t.test("players called \"player\" or \"user\" never break a <player> or <user> already in the text", function()
	local names = { "2840198822", "player", "user" }
	t.eq(Words.scrub("player met user 2840198822", names), "<player> met <player> <user>", "in one scrub")
	t.eq(Words.scrub("Workspace.<player>.Kart: key <user>", names), "Workspace.<player>.Kart: key <user>", "in a scrub after the first")
end)

t.test("Words.validGroupId takes the group IDs the service takes", function()
	for _, g in fx.group_ids do
		t.eq(Words.validGroupId(g.id), g.valid, g.id)
	end
end)

t.test("a group ID with a name in it goes hashed, so the service takes it; one without stays as it is", function()
	local names = Words.names({ "session", "cafe", "Mr_X", "2840198822" })
	-- every field a group ID is sent in: the group event's own and the ones stamped on every event
	for _, k in { "match", "party", "run", "id" } do
		for _, raw in { "race_session_1", "1a2b3c4d-cafe-4e5f-8a9b-0c1d2e3f4a5b", "team_Mr_X_red", "uid2840198822" } do
			local e = Words.scrubEvent({ type = "custom", name = "x", [k] = raw }, names, "kart-racer")
			t.eq(e[k], Words.hashGroupId("kart-racer", raw), k .. " " .. raw)
			t.ok(Words.validGroupId(e[k]), k .. " " .. raw .. " is an ID the service takes")
		end
		local plain = Words.scrubEvent({ type = "custom", name = "x", [k] = "race-2026-11-06-0042" }, names, "kart-racer")
		t.eq(plain[k], "race-2026-11-06-0042", k .. " without a name")
	end
	local ended = Words.scrubEvent({ type = "group", kind = "party", id = Json.null }, names, "kart-racer")
	t.eq(ended.id, Json.null, "an ended group's null ID")
end)

t.test("names with no word of 3 letters or digits are scrubbed from the game's words too", function()
	for _, name in { "Mr_X", "Jo_Li", "AB_CD", "Jo Li", "Zoë", "小明明" } do
		local names = Words.names({ name })
		local e = Words.scrubEvent({
			type = "level_fail",
			level = name .. "_house",
			zone = name,
			cause = "pushed_by " .. name,
			attrs = { to = name, list = Json.array({ name, "x" }) },
			props = { plot = name },
		}, names, "kart-racer")
		t.eq(e.level, "<player>_house", name .. ": level")
		t.eq(e.zone, "<player>", name .. ": zone")
		t.eq(e.cause, "pushed_by <player>", name .. ": cause")
		t.eq(e.attrs, { to = "<player>", list = { "<player>", "x" } }, name .. ": attributes")
		t.eq(e.props, { plot = "<player>" }, name .. ": a property")
		local c = Words.scrubEvent({ type = "counts", counts = { { name = "gift_" .. name, attrs = { to = name }, n = 1 } } }, names, "kart-racer")
		t.eq({ c.counts[1].name, c.counts[1].attrs.to }, { "gift_<player>", "<player>" }, name .. ": a counter")
		t.eq(Words.scrubEvent({ type = "custom", name = "met " .. name }, names, "kart-racer").name, "met <player>", name .. ": a custom event's name")
	end
	-- they stay whole words, as in error text: a longer word with one inside is left alone
	local names = Words.names({ "Mr_X" })
	t.eq(Words.scrubEvent({ type = "custom", name = "Mr_XL_size" }, names, "kart-racer").name, "Mr_XL_size", "Mr_XL is another word")
end)

t.test("a user ID of 7 digits or more goes wherever it stands as a number, letters around it or not", function()
	local names = Words.names({ "2840198822", "156" })
	local e = Words.scrubEvent({ type = "custom", name = "uid2840198822", attrs = { a = "uid2840198822", b = "u_2840198822", c = "28401988221", d = "v156" } }, names, "kart-racer")
	t.eq(e.name, "uid<user>", "a custom event's name")
	t.eq(e.attrs, { a = "uid<user>", b = "u_<user>", c = "28401988221", d = "v156" }, "inside a word; not inside a longer number; a short ID only as a whole word")
	t.eq(Words.scrub("Players.x.Hud:12: key uid2840198822", { "2840198822" }), "Players.x.Hud:12: key uid<user>", "in error text too")
end)

t.test("a list closes up around a user ID it drops", function()
	local names = Words.names({ "2840198822" })
	for _, case in { { { 2840198822, 5, 7 }, { 5, 7 } }, { { 5, 2840198822 }, { 5 } }, { { 2840198822 }, {} } } do
		local e = Words.scrubEvent({ type = "custom", name = "x", attrs = Words.attrs({ ids = case[1] }) }, names, "kart-racer")
		t.eq(Json.encode(e.attrs.ids), Json.encode(Json.array(case[2])), t.show(case[1]))
	end
end)

t.test("a group ID hashed once for a name stays hashed when the name is gone; the oldest past the cap is forgotten", function()
	local hashed = Words.hashedIds(2)
	local bob = Words.names({ "BobLeader" })
	local none = Words.names({})
	local function sent(id, names)
		return Words.scrubEvent({ type = "custom", name = "x", party = id }, names, "kart-racer", hashed).party
	end
	local h = Words.hashGroupId("kart-racer", "party_BobLeader_1")
	t.eq(sent("party_BobLeader_1", bob), h, "hashed while BobLeader is known")
	t.eq(sent("party_BobLeader_1", none), h, "and after he's gone")
	t.eq(sent("party_plain_1", none), "party_plain_1", "an ID never hashed stays as it is")
	t.eq(Words.scrubEvent({ type = "custom", name = "x", party = "party_BobLeader_1" }, none, "kart-racer").party, "party_BobLeader_1", "(without the server's list, nothing is remembered)")
	sent("party_BobLeader_2", bob)
	sent("party_BobLeader_3", bob)
	t.eq(sent("party_BobLeader_1", none), "party_BobLeader_1", "past the cap of 2, the oldest is forgotten")
	t.eq(sent("party_BobLeader_3", none), Words.hashGroupId("kart-racer", "party_BobLeader_3"), "the newest is kept")
end)

t.test("names under 3 characters are counted in characters, so Jö and 小明 are left alone like Al", function()
	t.eq(Words.scrub("Jönköping_go 小明明 Jö", { "Jö", "小明" }), "Jönköping_go 小明明 Jö", "in error text")
	local names = Words.names({ "Jö", "小明", "Zoë" })
	t.eq(names.list, { "Zoë" }, "only Zoë is kept")
	local e = Words.scrubEvent({ type = "level_start", level = "Jönköping_go", zone = "小明明", attrs = { to = "Zoë" } }, names, "kart-racer")
	t.eq({ e.level, e.zone, e.attrs.to }, { "Jönköping_go", "小明明", "<player>" }, "in the game's words")
end)
