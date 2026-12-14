--!strict
-- Glitchless: the game's words, checked before they leave (SPEC §1 setProperties, §2 custom, props, group). A port of
-- packages/sdk/src/props.js and groups.js, with the same rules as every other Glitchless SDK:
--   - session properties: what holds for the session in the game's words (a mode, a rank tier, a car class), never who
--     the player is. Keys that name a person or a device are dropped by name, values that look like an email address,
--     a link, a phone number or an ID by shape;
--   - attributes of custom events and level starts: 12 of them, strings cut to 64 characters, lists of up to 16;
--   - group IDs: 8 to 64 of [A-Za-z0-9_.:-], match and party IDs hashed as "h_" + 24 hex characters of SHA-1.
-- And one rule only Roblox needs: names. A Roblox error names the script it came from by its path, and a player's
-- scripts and character are named after the player (Players.<name>.PlayerGui…, Workspace.<name>.Animate), so every
-- error, and every word the game put in an event, is scrubbed of the names and user IDs of the players in the server
-- (Words.scrub, Words.scrubEvent). The SDK's own words (an event's type, kind, reason…) never are.

local sha1 = require(script.Parent.Sha1)
local Json = require(script.Parent.Json)

local Words = {}

Words.MAX_PROPS = 12
Words.BAD_VALUE = " is dropped: its value is not a word, a flag or a whole number, or it looks like it says who the player is"
Words.MAX_WARNED_KEYS = 50 -- the warnings about one key of the game's (prop:<key>) a server or client makes, and remembers
local PROP_NUMBER = 1000000

local RESERVED = {}
for _, k in
	{
		"version", "level", "env", "platform", "browser", "device_tier", "session_type", "privacy", "role", "link", "type",
		"players", "sessions", "hours", "zone", "match", "party", "run",
		"steam_build", "steam_branch", "steam_hardware", "steam_deck", "steam_controller", "steam_language", "proton",
		"big_picture", "family_shared", "timed_trial",
	}
do
	RESERVED[k] = true
end

local IDENTIFYING = {}
for _, k in
	{
		"name", "username", "user", "email", "phone", "user_id", "account", "account_id", "player_id", "steam_id", "epic_id",
		"psn_id", "xbox_id", "ip", "address", "device_id", "idfa", "gaid", "ad_id", "location", "lat", "lon", "city",
		"birthday", "age", "gender",
		-- Roblox's own words for who a player is.
		"userid", "display_name", "displayname", "roblox_id",
	}
do
	IDENTIFYING[k] = true
end

-- A string cut to `n` characters (UTF-8 code points, so a character is never split in half).
function Words.cut(s: string, n: number): string
	if #s <= n then
		return s
	end
	local ok, at = pcall(utf8.offset, s, n + 1)
	if not ok then
		return string.sub(s, 1, n) -- it begins in the middle of a character: not UTF-8
	end
	return if at then string.sub(s, 1, at - 1) else s -- more bytes than `n`, and fewer characters: all of it
end

-- A string without the spaces round it. Each look is one pass, however long the string: "^%s*(.-)%s*$" tries the
-- spaces inside it again from every one of them, which a client's 20 KB of spaces turned into seconds.
function Words.trim(s: string): string
	local from = string.find(s, "%S")
	return if from then string.match(s, "^.*%S", from) :: string else ""
end

-- What a value looks like when it would say who someone is: an email address, a link, a run of 7 digits, a phone
-- number, a UUID, 16 hex characters, or 16 characters of random-looking base64.
local SHAPES = {
	"[^%s@]+@[^%s@]+%.[^%s@]+", -- an email address
	"%a[%w+%.%-]*://", -- a link
	"%f[%w_]www%.", -- www.
	"%d%d%d%d%d%d%d", -- a run of 7 or more digits
	"%+%d[%d%s%(%)%.%-][%d%s%(%)%.%-][%d%s%(%)%.%-][%d%s%(%)%.%-][%d%s%(%)%.%-][%d%s%(%)%.%-][%d%s%(%)%.%-]*%d", -- +44 20 7946 0958
	"%(%d%d%d%)%s?%d%d%d[%s%.%-]?%d%d%d%d", -- (555) 123-4567
	"%f[%w_]%d%d%d[%s%.%-]%d%d%d[%s%.%-]%d%d%d%d%f[^%w_]", -- 555-123-4567
	"%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x", -- a UUID
	"%x%x%x%x%x%x%x%x%x%x%x%x%x%x%x%x", -- 16 hex characters
}

function Words.looksIdentifying(text: string): boolean
	local lower = string.lower(text)
	for _, p in SHAPES do
		if string.find(lower, p) then
			return true
		end
	end
	for run in string.gmatch(text, "[%w+/=_%-]+") do
		if #run >= 16 and string.find(run, "%u") and string.find(run, "%l") and string.find(run, "%d") then
			return true
		end
	end
	return false
end

-- Why a property key can't be used, or nil when it can.
function Words.propKeyProblem(key: any): string?
	if type(key) ~= "string" or not string.find(key, "^%l[%l%d_]*$") or #key > 32 then
		return "keys are lower-case words of up to 32 characters (a-z, 0-9, _)"
	end
	if RESERVED[key] then
		return "it is a built-in split"
	end
	if IDENTIFYING[key] then
		return "it would say who the player is"
	end
	return nil
end

-- A property value as it is sent, or nil when it is dropped: a string (trimmed, cut to 64 characters, not shaped like
-- an ID), a boolean, or a whole number from -1,000,000 to 1,000,000. An EnumItem goes as its name.
function Words.propValue(value: any): any
	local t = typeof(value)
	if t == "boolean" then
		return value
	elseif t == "number" then
		if value == math.floor(value) and math.abs(value) <= PROP_NUMBER then
			return value
		end
		return nil
	elseif t == "EnumItem" then
		value = value.Name
	elseif t ~= "string" then
		return nil
	end
	local text = Words.cut(Words.trim(value), 64)
	if text == "" or Words.looksIdentifying(text) then
		return nil
	end
	return text
end

local function attrValue(v: any): any
	local t = typeof(v)
	if t == "string" then
		return Words.cut(v, 64)
	elseif t == "boolean" then
		return v
	elseif t == "number" then
		if v ~= v or v == math.huge or v == -math.huge then
			return nil
		end
		return v
	elseif t == "EnumItem" then
		return v.Name
	end
	return nil
end

local function listValue(list: { any }): { any }
	local out = Json.array({})
	local seen = {}
	for _, item in list do
		local v = attrValue(item)
		if v ~= nil and not seen[v] then
			seen[v] = true
			table.insert(out, v)
			if #out == 16 then
				break
			end
		end
	end
	return out
end

-- Attributes as a custom event keeps them (SPEC §2 custom): 12 of them by key, strings cut to 64 characters, finite
-- numbers, booleans, and lists of up to 16 distinct strings, numbers or booleans. Anything else (an Instance, a
-- Vector3, a table of tables) is left out. Nil when none is left.
function Words.attrs(attrs: any): { [string]: any }?
	if type(attrs) ~= "table" then
		return nil
	end
	local keys = {}
	for k in attrs do
		if type(k) == "string" then
			table.insert(keys, k)
		end
	end
	table.sort(keys)
	local out = {}
	local n = 0
	for _, k in keys do
		if n >= 12 then
			break
		end
		local v = attrs[k]
		local value
		if type(v) == "table" then
			if #v > 0 then
				value = listValue(v)
			end
		else
			value = attrValue(v)
		end
		if value ~= nil then
			out[Words.cut(k, 64)] = value
			n += 1
		end
	end
	return if n > 0 then out else nil
end

-- An event or counter name: a string of up to 64 characters, or nil.
function Words.name(name: any): string?
	if typeof(name) == "EnumItem" then
		name = name.Name
	end
	if type(name) ~= "string" then
		return nil
	end
	local s = Words.cut(Words.trim(name), 64)
	return if s ~= "" then s else nil
end

-- ───────────────────────────── groups ─────────────────────────────

Words.GROUP_KINDS = { match = true, party = true, run = true }

function Words.validGroupId(id: any): boolean
	return type(id) == "string" and #id >= 8 and #id <= 64 and string.find(id, "^[%w_%.:%-]+$") ~= nil
end

-- The salt is the game's own service even on its server (filed under "<service>.server"), so both sides agree.
function Words.hashGroupId(service: string, id: string): string
	return "h_" .. string.sub(sha1(string.lower(service) .. ":" .. id), 1, 24)
end

-- ───────────────────────────── names ─────────────────────────────

local function escape(s: string): string
	return (string.gsub(s, "[%^%$%(%)%%%.%[%]%*%+%-%?]", "%%%0"))
end

-- A name's length in characters (in bytes when it isn't valid UTF-8): Jö and 小明 are 2, like Al.
local function chars(s: string): number
	return utf8.len(s) or #s
end

-- Replaces each name in `names` (a player's name, display name and user ID) where it stands as a whole word (letters
-- and digits; "_" and punctuation around it are word breaks), with "<player>" (a user ID with "<user>"). A user ID of
-- 7 digits or more goes wherever it stands as a number, letters around it or not (uid<user>). Names shorter than 3
-- characters are left alone: they would wreck the message and say nothing on their own.
function Words.scrub(text: string, names: { string }): string
	-- Each name goes as a mark with no letters or digits until the end, so no later name matches inside one, nor
	-- inside a <player> or <user> an earlier scrub left (a player called "user" or "player").
	text = string.gsub(text, "[\1\2]", "")
	text = string.gsub(text, "<player>", "\1")
	text = string.gsub(text, "<user>", "\2")
	for _, name in names do
		if chars(name) >= 3 then
			local id = string.find(name, "^%d+$") ~= nil
			local mark = if id then "\2" else "\1"
			local before: string, after: string
			if id and #name >= 7 then
				before, after = "%f[%d]", "%f[^%d]"
			else
				-- "_" separates words here, so a name inside an identifier goes too (Player_<user>, <player>_house)
				before = if string.find(name, "^%w") then "%f[%w]" else ""
				after = if string.find(name, "%w$") then "%f[^%w]" else ""
			end
			text = string.gsub(text, before .. escape(name) .. after, mark)
		end
	end
	text = string.gsub(text, "\1", "<player>")
	text = string.gsub(text, "\2", "<user>")
	return text
end

-- The names to scrub, ready to be looked for. A client can send thousands of strings a minute and a server can hold
-- hundreds of names, so no text is compared with every name: each name is filed under one of its words (runs of letters
-- and digits), the one the fewest names share, and a text's own words say which names to try.
--   - `list`: the names, longest first; `rank`: each name's place in it;
--   - `by`: a word → the names filed under it; `plain`: the names with no letter or digit Lua knows (小明明), looked for
--     whole;
--   - `set`: the names themselves (a number that is a user ID is found here);
--   - `starts`: the first characters of every name, 3 or more: what is left of a name at the end of a text that was cut.
export type Names = {
	set: { [string]: boolean },
	list: { string },
	rank: { [string]: number },
	by: { [string]: { string } },
	plain: { string },
	starts: { [string]: boolean },
}

function Words.names(list: { string }): Names
	local names: Names = { set = {}, list = {}, rank = {}, by = {}, plain = {}, starts = {} }
	local shared: { [string]: number } = {} -- a word → how many names have it
	for _, name in list do
		if chars(name) >= 3 and not names.set[name] then
			names.set[name] = true
			table.insert(names.list, name)
			local seen = {}
			for word in string.gmatch(name, "%w+") do
				if not seen[word] then
					seen[word] = true
					shared[word] = (shared[word] or 0) + 1
				end
			end
		end
	end
	table.sort(names.list, function(a, b)
		if #a ~= #b then
			return #a > #b
		end
		return a < b
	end)
	for i, name in names.list do
		names.rank[name] = i
		local key: string?
		for word in string.gmatch(name, "%w+") do
			if key == nil or shared[word] < shared[key] or (shared[word] == shared[key] and #word > #key) then
				key = word
			end
		end
		if key then
			names.by[key] = names.by[key] or {}
			table.insert(names.by[key], name)
		else
			table.insert(names.plain, name)
		end
		for n = 3, chars(name) - 1 do
			names.starts[Words.cut(name, n)] = true
		end
	end
	return names
end

-- The lengths a text is cut to, in characters (a word of the game's; a message or stack by Inbox and Errors): one of
-- any other length is whole, and its end is nobody's name.
local CUTS = { [64] = true, [1000] = true, [2000] = true, [4000] = true }
local LONGEST = 80 -- bytes at the end of a cut text looked at: a name is 20 characters at most

-- The end of a cut text is the beginning of a name: "…SuperLongPlay" goes as "…<player>".
local function scrubEnd(v: string, names: Names): string
	for p = math.max(1, #v - LONGEST), #v - 2 do
		local byte = string.byte(v, p)
		if byte < 0x80 or byte > 0xBF then -- the first byte of a character
			local here = string.find(v, "^%w", p) ~= nil
			local before = p > 1 and string.find(v, "^%w", p - 1) ~= nil
			local number = string.find(v, "^%d", p) ~= nil and not (p > 1 and string.find(v, "^%d", p - 1) ~= nil)
			if not (here and before) or number then
				local rest = string.sub(v, p)
				if names.starts[rest] then
					return string.sub(v, 1, p - 1) .. (if string.find(rest, "^%d+$") then "<user>" else "<player>")
				end
			end
		end
	end
	return v
end

-- A text scrubbed of the names (Words.scrub has the rules). What isn't a string comes back as it is.
function Words.clean(v: any, names: Names): any
	if type(v) ~= "string" then
		return v
	end
	local found: { string }? = nil
	local tried: { [string]: boolean }? = nil
	local function try(name: string)
		tried = tried or {}
		if not (tried :: any)[name] then
			(tried :: any)[name] = true
			if string.find(v, name, 1, true) then
				found = found or {}
				table.insert(found :: any, name)
			end
		end
	end
	-- A user ID of 7 digits or more goes inside a word too (uid5550001), and what is left of the word on either side can
	-- be a name (Bob5550001).
	local words = string.gsub(v, "%d%d%d%d%d%d%d+", function(run)
		if names.set[run] then
			try(run)
			return " "
		end
		return nil
	end)
	for _, text in if words == v then { v } else { v, words } do
		for word in string.gmatch(text, "%w+") do
			local some = names.by[word]
			if some then
				for _, name in some do
					try(name)
				end
			end
		end
	end
	for _, name in names.plain do
		try(name)
	end
	local out: string = v
	if found then
		table.sort(found, function(a, b)
			return names.rank[a] < names.rank[b]
		end)
		out = Words.scrub(v, found)
	end
	if #v >= 64 and CUTS[chars(v)] then
		out = scrubEnd(out, names)
	end
	return out
end

local scrubText = Words.clean

-- How much of a client's words an event holds, in bytes, every value counting for 8 at least: what it costs to scrub
-- and send.
function Words.weight(v: any): number
	if type(v) == "string" then
		return #v + 8
	elseif type(v) ~= "table" then
		return 8
	end
	local n = 8
	for k, x in v do
		n += (if type(k) == "string" then #k else 0) + Words.weight(x)
	end
	return n
end

-- Every string in a value the game gave scrubbed of the names, and every number that is one of the user IDs (7
-- digits or more) dropped, however deep: an attribute, a property, a gauge, a count's words or sums. A list closes
-- up around a number it dropped. An entry whose key has a name in it (score_Bob, coins by user ID) is dropped whole:
-- scrubbed, two players' keys would be one, and <player> in a key is nothing a board could read. `own`: the keys the
-- SDK wrote itself, which stay whatever the players are called. In place; returns the value, or nil for a dropped
-- number.
function Words.scrubTree(v: any, names: Names, own: { [string]: boolean }?): any
	local t = type(v)
	if t == "string" then
		return scrubText(v, names)
	elseif t == "number" then
		if v >= 1000000 and v == math.floor(v) and names.set[string.format("%d", v)] then
			return nil
		end
		return v
	elseif t == "table" and v ~= Json.null then
		if Json.isArray(v) then
			local kept = {}
			for _, x in ipairs(v) do
				local y = Words.scrubTree(x, names)
				if y ~= nil then
					table.insert(kept, y)
				end
			end
			table.clear(v)
			table.move(kept, 1, #kept, 1, v)
			return v
		end
		for k, x in v do
			if type(k) == "string" and not (own and own[k]) and scrubText(k, names) ~= k then
				v[k] = nil
			else
				v[k] = Words.scrubTree(x, names)
			end
		end
		return v
	end
	return v
end

-- The fields of an event that hold the game's or a player's words, the only ones Words.scrubEvent scrubs. Everything
-- else is the SDK's own, set from its own fixed words and measurements (type, kind, reason, privacy, session_type,
-- device, server, net, causes, tick_source, fingerprint, the timings and counts) and never holds a name, so scrubbing
-- it could only break it: a player called "session" turned session_start into <player>_start.
--   - text: an error's message, stack, source and fn (Roblox names a player's scripts after them); the level and zone,
--     the custom event's name, a death's or a failed level's cause;
--   - the group IDs (the game's own when hashGroupIds is off, the server's JobId when it is the match): one with a name
--     in it goes hashed, as hashGroupIds would send it, since an ID with <player> in it isn't one the service takes,
--     and stays hashed after the player leaves (Words.hashedIds);
--   - trees, deep, with a number that is a player's user ID, or an entry with a name in its key, dropped too:
--     attributes, properties, gauges (ctx), and a count's words and sums;
--   - and a level_complete's score, a number the game gave.
-- Not scrubbed, so the game mustn't send them: a name in another case, or under 3 characters; a user ID under 7 digits
-- inside a word, or sent as a number under 1,000,000 (small numbers are scores and counts far more often).
local TEXT = { "message", "stack", "source", "fn", "level", "zone", "name", "cause" }
local GROUP_IDS = { "match", "party", "run", "id" }
local TREES = { "attrs", "props", "ctx" }
-- The keys the SDK writes itself in the game's places: a window's own gauges, the property `joinedWithFriend` sets, and
-- the words of the counters below.
local OWN_KEYS: { [string]: { [string]: boolean } } = {
	ctx = { instances = true, friends_in_server = true },
	props = { joined_with_friend = true },
}
local OWN_WORDS = { action = true, object = true, seat = true, vehicle = true }
-- What the SDK itself puts in `recent` (Session.remember): the level steps as they are, and a death's cause or an
-- error's message after a prefix of its own. Anything else in it is a custom event's name, the game's.
local OWN_RECENT = { level_start = true, level_complete = true, level_fail = true, level_abandon = true }
local OWN_PREFIX = { "death:", "error:" }
-- The counters the SDK counts itself (Server.promptTriggered, Server.sat): their words are scrubbed, their names not.
local OWN_COUNTS = { prompt = true, sit = true }

local function scrubRecent(r: any, names: Names): any
	if type(r) ~= "string" or OWN_RECENT[r] then
		return r
	end
	for _, prefix in OWN_PREFIX do
		if string.sub(r, 1, #prefix) == prefix then
			return prefix .. scrubText(string.sub(r, #prefix + 1), names)
		end
	end
	return scrubText(r, names)
end

-- The group IDs a server has sent hashed because a name was in them: they stay hashed for the server's life, so a
-- party named after a player who left goes neither raw 2 minutes later nor as two parties. The last `max` are kept
-- (4096 by default, at most 64 characters each: 256 KB), the oldest forgotten first.
export type Hashed = { set: { [string]: boolean }, order: { string }, max: number }

function Words.hashedIds(max: number?): Hashed
	return { set = {}, order = {}, max = max or 4096 }
end

-- An event as it leaves the server: its game's and players' words scrubbed of the names (above), its own left as they
-- are. `service` is the game's, the salt of a hashed group ID; `hashed`, the server's IDs that stay hashed. In place;
-- returns the event.
function Words.scrubEvent(e: any, names: Names, service: string, hashed: Hashed?): any
	if type(e) ~= "table" then
		return e
	end
	for _, k in TEXT do
		e[k] = scrubText(e[k], names)
	end
	for _, k in GROUP_IDS do
		local id = e[k]
		if type(id) == "string" and ((hashed ~= nil and hashed.set[id]) or scrubText(id, names) ~= id) then
			e[k] = Words.hashGroupId(service, id)
			if hashed and not hashed.set[id] then
				hashed.set[id] = true
				table.insert(hashed.order, id)
				if #hashed.order > hashed.max then
					hashed.set[table.remove(hashed.order, 1) :: string] = nil
				end
			end
		end
	end
	for _, k in TREES do
		if e[k] ~= nil then
			e[k] = Words.scrubTree(e[k], names, OWN_KEYS[k])
		end
	end
	if type(e.score) == "number" then
		e.score = Words.scrubTree(e.score, names)
	end
	if type(e.recent) == "table" then
		for i, r in e.recent do
			e.recent[i] = scrubRecent(r, names)
		end
	end
	if type(e.counts) == "table" then
		for _, c in e.counts do
			if type(c) == "table" then
				local own = OWN_COUNTS[c.name]
				if not own then
					c.name = scrubText(c.name, names)
				end
				c.attrs = Words.scrubTree(c.attrs, names, if own then OWN_WORDS else nil)
				c.sums = Words.scrubTree(c.sums, names)
			end
		end
	end
	return e
end

return Words
