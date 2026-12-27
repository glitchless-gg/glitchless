--!strict
-- Glitchless on a Roblox game server (SPEC §5e): it keeps every session in the experience and sends them all.
--
-- Only server scripts can make HTTP requests on Roblox, so the server does what an engine SDK does on a device, for
-- each player at once and for itself:
--   - a session per player, from PlayerAdded to PlayerRemoving (its end says why: they left, they were kicked, the
--     server closed), fed by the game's calls from server scripts and by what the player's client measured and sent
--     over the RemoteEvent (Inbox.luau checks every message, and each player gets 10 messages at once, then 1 a
--     second);
--   - the server's own session (role "server", filed under "<service>.server"): a server_window every 5 s with the
--     server's frames, players, memory and data, and the errors its scripts raise;
--   - sending: one session's batch a request, each session on its own turn, within a budget of requests a minute
--     (Sender.luau), and everything at once when the server closes (BindToClose).
-- Players are anonymous: their sessions carry random IDs, never a user ID, name or display name, and every error and
-- every word the game put in an event is scrubbed of the names and user IDs of the players in the server (PRIVACY.md).
-- Extras the game turns on, each off by default, counts and true/false only: ProximityPrompts triggered (`prompts`),
-- seats sat in (`seats`), whether the player followed a friend in (`joinedWithFriend`), and how many of their friends
-- are in the server (`friendsInServer`). And a top-down map of the place for heatmaps (`captureMap`, Map.luau).

local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local HttpService = game:GetService("HttpService")
local ScriptContext = game:GetService("ScriptContext")
local Stats = game:GetService("Stats")

local Json = require(script.Parent.Json)
local Words = require(script.Parent.Words)
local Errors = require(script.Parent.Errors)
local Session = require(script.Parent.Session)
local Ticks = require(script.Parent.Ticks)
local Sender = require(script.Parent.Sender)
local Inbox = require(script.Parent.Inbox)
local Map = require(script.Parent.Map)

local Server = {}
Server.__index = Server

local SDK = "glitchless-roblox/0.4.1"
local MAX_SERVER_SESSION_MS = 6 * 3600 * 1000
local HELLO_S = 5 -- how long a player who was here before Glitchless has to say hello before they are given the client
local NAME_MEMORY_S = 120 -- a player who left is still scrubbed from text this long (their character's errors)
local CLOSE_S = 25 -- what a closing server's last batches and saves may take, of the 30 s Roblox gives it
local SAVE_EVERY_S = 6 -- the shortest time between two writes of one player's choice
local UNREAD_S = 300 -- a saved choice not read by then (a DataStore call that never answers) counts as off
local TEXT_A_MINUTE = 512 * 1024 -- bytes of the game's words a client may send a minute (Words.weight)…
local TEXT_AT_ONCE = 64 * 1024 -- …and at once
local MAX_CALLED = 8 -- the names kept for one player (a server script can change a DisplayName any number of times)
local RETRY_S = { 1, 2, 4, 8, 16, 30, 30, 30 } -- the waits between tries of a DataStore call that fails: 2 minutes

export type Options = {
	service: string,
	clientToken: string,
	intake: string?,
	version: string?,
	env: string?,
	sampleRate: number?,
	requestsPerMinute: number?,
	flushInterval: number?,
	windowSeconds: number?,
	positions: boolean?,
	positionHz: number?,
	deaths: boolean?,
	serverAsMatch: boolean?,
	hashGroupIds: boolean?,
	optIn: boolean?,
	saveChoice: boolean?,
	sessionType: string?,
	properties: { [string]: any }?,
	region: string?,
	client: boolean?,
	clientCalls: (boolean | { string })?,
	debug: boolean?,
	prompts: boolean?,
	seats: boolean?,
	joinedWithFriend: boolean?,
	friendsInServer: boolean?,
	-- for tests: the service objects and clocks to use
	request: ((any) -> (boolean, any))?,
}

-- A warning goes out once a key. A key with a ":" names something of the game's (prop:<key>), so there can be any number
-- of them: the first 50 are said, and only those are remembered.
local function warnOnce(self: any, key: string, message: string)
	if self.warned[key] then
		return
	end
	if string.find(key, ":", 1, true) then
		if self.warnedKeys >= Words.MAX_WARNED_KEYS then
			return
		end
		self.warnedKeys += 1
	end
	self.warned[key] = true
	-- A paused upload can look like an empty game. Surface it once in live server logs too, unless explicitly muted.
	if self.debug or (self.options.debug == nil and string.sub(key, 1, 7) == "intake-") then
		warn("[glitchless] " .. message)
	end
end

local function nowMs(): number
	return math.floor(workspace:GetServerTimeNow() * 1000)
end

local function randomHex(n: number): string
	local hex = string.lower((string.gsub(HttpService:GenerateGUID(false), "-", "")))
	while #hex < n do
		hex ..= string.lower((string.gsub(HttpService:GenerateGUID(false), "-", "")))
	end
	return string.sub(hex, 1, n)
end

-- HttpService:RequestAsync, as Sender wants it: (true, {status, body, headers}) or (false, message).
local function httpRequest(req: any): (boolean, any)
	local ok, res = pcall(function()
		return HttpService:RequestAsync({
			Url = req.url,
			Method = req.method,
			Headers = if req.body then { ["Content-Type"] = "application/json" } else nil,
			Body = req.body,
			Compress = if req.gzip then Enum.HttpCompression.Gzip else nil,
		})
	end)
	if not ok then
		return false, res
	end
	local headers = {}
	for k, v in (res.Headers or {}) do
		headers[string.lower(k)] = v
	end
	return true, { status = res.StatusCode, body = res.Body, headers = headers }
end

function Server.start(module: Instance, options: Options)
	assert(type(options) == "table", "Glitchless.init needs options: { service = ..., clientToken = ... }")
	assert(type(options.service) == "string" and options.service ~= "", "Glitchless.init: service (your game's name in Glitchless) is required")
	assert(type(options.clientToken) == "string" and options.clientToken ~= "", "Glitchless.init: clientToken (from Glitchless) is required")
	local studio = RunService:IsStudio()
	local self = setmetatable({
		module = module,
		options = options,
		service = options.service,
		version = options.version or tostring(game.PlaceVersion),
		env = options.env or (if studio then "dev" else "prod"),
		studio = studio,
		debug = if options.debug ~= nil then options.debug else studio,
		windowS = options.windowSeconds or 5,
		flushS = math.max(options.flushInterval or 15, 5),
		perMinute = options.requestsPerMinute or 100,
		sessionType = options.sessionType or (if studio then "tester" else "user"),
		positions = options.positions == true,
		positionHz = math.clamp(options.positionHz or 4, 0.5, 10),
		hashGroupIds = options.hashGroupIds ~= false,
		warned = {},
		warnedKeys = 0,
		entries = {} :: { [Player]: any },
		names = {} :: { [Player]: { string } }, -- what each player in the server is called (Server.remember)
		known = nil :: Words.Names?, -- all of them ready to be looked for, until one changes (Server.knownNames)
		left = {} :: { [string]: number }, -- what those who left were called → when it may be forgotten
		clientCalls = nil :: { [string]: boolean }?, -- the game's calls taken from clients, nil for all (Server.readClientCalls)
		hashedIds = Words.hashedIds(), -- group IDs sent hashed for a name in them, hashed for the server's life
		gameDeaths = false, -- the game reports deaths itself, so automatic ones are off
		connections = {} :: { RBXScriptConnection },
		closing = false,
		lastWindowAt = os.clock(),
		lastSecondAt = os.clock(),
		lastPosAt = os.clock(),
		lastBeat = nil :: number?,
		datastore = nil :: any,
		unread = {} :: { [any]: boolean }, -- the entries whose saved choice isn't known yet, players who left among them
		saves = {} :: { [number]: any }, -- by user ID: the choice being saved (Server.saveChoice)
		closed = false,
		gone = setmetatable({}, { __mode = "k" }) :: { [Player]: boolean }, -- players who left (their Player lingers)
		leaving = {} :: { [Player]: any }, -- players whose PlayerRemoving is running → why (Server.playerLeaving)
		friendPairs = {} :: { [string]: boolean }, -- "<user ID>:<user ID>", smaller first → friends (friendsInServer)
		friendJobs = {} :: { any },
		friendsBusy = false,
		-- init.luau's: calls made for a player before Glitchless saw them join, made when it does (or dropped)
		onPlayer = nil :: ((Player) -> ())?,
		onPlayerGone = nil :: ((Player) -> ())?,
	}, Server)
	self.warn = function(key: string, message: string)
		warnOnce(self, key, message)
	end
	self:readClientCalls()
	local jobId = if game.JobId ~= "" then game.JobId else HttpService:GenerateGUID(false)
	self.matchId = if options.serverAsMatch ~= false then jobId else nil
	self.sender = Sender.new({
		intake = options.intake or "https://api.glitchless.gg",
		token = options.clientToken,
		perMinute = self.perMinute,
		request = options.request or httpRequest,
		spawn = function(fn)
			task.spawn(fn)
		end,
		now = os.clock,
		warn = self.warn,
	})
	self.ticks = Ticks.new(nowMs)
	self.serverSession = self:newSession("server", nil)
	if self.matchId then
		self.serverSession:setGroup("match", self.matchId, nil)
	end
	self.serverSession.nextFlushAt = os.clock() + self.flushS
	self:setUpRemote()
	self:startClient()
	self:connect()
	for _, player in Players:GetPlayers() do
		self:playerAdded(player)
		-- They joined before StarterPlayerScripts had the client, or just after: theirs says hello if so.
		task.delay(HELLO_S, function()
			self:giveClient(player)
		end)
	end
	return self
end

export type Server = typeof(Server.start(...))

function Server.newSession(self: Server, role: string, device: any): any
	local s = Session.new({
		role = role,
		service = self.service,
		now = nowMs,
		sessionId = "s_" .. randomHex(24),
		sessionType = self.sessionType,
		hashGroupIds = self.hashGroupIds,
		positions = self.positions,
		warn = self.warn,
		device = device or (if role == "server"
			then { browser = "Roblox", browser_version = version(), os = "Roblox", mobile = false }
			else { browser = "Roblox" }),
		server = if role == "server"
			then {
				tick_hz = Ticks.TARGET_HZ,
				tick_source = "heartbeat",
				max_players = Players.MaxPlayers,
				build = if self.studio then "studio" else "dedicated",
				region = self.options.region,
				host = { os = "Roblox" },
			}
			else nil,
		props = self.options.properties,
	})
	s.autoMatch = self.matchId ~= nil
	s.loadSent = false
	s.cutAt = os.clock() -- its last batch: what it holds is no older
	return s
end

-- ───────────────────────────── the client and the RemoteEvent ─────────────────────────────

function Server.setUpRemote(self: Server)
	local remote = self.module:FindFirstChild("GlitchlessRemote")
	if not remote then
		remote = Instance.new("RemoteEvent")
		remote.Name = "GlitchlessRemote"
		remote.Parent = self.module
	end
	self.remote = remote :: RemoteEvent
end

-- A copy of the GlitchlessClient LocalScript (shipped inside the module) that knows where the module is, or nil with
-- `client = false`, which leaves starting it to the game.
function Server.clientScript(self: Server): Instance?
	local boot = self.module:FindFirstChild("GlitchlessClient")
	if not boot or self.options.client == false then
		return nil
	end
	local copy = boot:Clone()
	local ref = Instance.new("ObjectValue")
	ref.Name = "Module"
	ref.Value = self.module
	ref.Parent = copy
	return copy
end

-- Puts the client in StarterPlayerScripts, so every player who joins measures their frames without a line of client
-- code.
function Server.startClient(self: Server)
	local starter = game:GetService("StarterPlayer"):FindFirstChild("StarterPlayerScripts")
	if not starter or starter:FindFirstChild("GlitchlessClient") then
		return
	end
	local copy = self:clientScript()
	if copy then
		copy.Parent = starter
	end
end

-- StarterPlayerScripts is copied to a player as they join, so one who was in the server when `init` ran has no client:
-- theirs goes in their PlayerGui, the one place a server can put a LocalScript that runs, in a ScreenGui (with nothing
-- to show) that a respawn leaves alone. Without it they couldn't turn Glitchless off from a LocalScript either. A
-- second start in one client does nothing (init.luau), so a slow client that had its own copy all along is no harm.
function Server.giveClient(self: Server, player: Player)
	local entry = self.entries[player]
	if not entry or entry.hello or self.closing then
		return
	end
	local gui = player:FindFirstChildOfClass("PlayerGui")
	local copy = if gui then self:clientScript() else nil
	if not copy then
		return
	end
	local holder = Instance.new("ScreenGui")
	holder.Name = "Glitchless"
	holder.ResetOnSpawn = false
	copy.Parent = holder
	holder.Parent = gui
end

function Server.tell(self: Server, player: Player, message: any)
	pcall(function()
		self.remote:FireClient(player, message)
	end)
end

-- ───────────────────────────── players ─────────────────────────────

-- What a player is called, none of which leaves the server: their name, display name and user ID. Kept for each player
-- and not by name, since two players can have the same display name and one of them leaving doesn't free it.
local function called(player: Player): { string }
	local out = {}
	for _, n in { player.Name, player.DisplayName, tostring(player.UserId) } do
		if n ~= "" then
			table.insert(out, n)
		end
	end
	return out
end

function Server.remember(self: Server, player: Player)
	self.names[player] = called(player)
	self.known = nil
end

-- The player left. Their names are still scrubbed from what is said in the next 2 minutes (their character's errors),
-- and so until every session has sent what it held from that time (Server.forgetNames).
function Server.forget(self: Server, player: Player)
	local untilT = os.clock() + NAME_MEMORY_S
	for _, list in { self.names[player] or {}, called(player) } do
		for _, n in list do
			self.left[n] = untilT
		end
	end
	self.names[player] = nil
	self.known = nil
end

-- Lets go of the names of players who left, once nothing that waits can hold them: no session, one held for a choice
-- that isn't known yet included, has anything from before they could be forgotten.
function Server.forgetNames(self: Server, sessions: { any })
	if next(self.left) == nil then
		return
	end
	local oldest = os.clock()
	for _, s in sessions do
		oldest = math.min(oldest, s.cutAt)
	end
	for entry in self.unread do
		if entry.session then
			oldest = math.min(oldest, entry.session.cutAt)
		end
	end
	for n, untilT in self.left do
		if untilT < oldest then
			self.left[n] = nil
			self.known = nil
		end
	end
end

-- Every name and user ID that must not leave the server, ready to be looked for in a text.
function Server.knownNames(self: Server): Words.Names
	for player, list in self.names do
		local shown = player.DisplayName -- a server script can change it
		if shown ~= "" and not table.find(list, shown) then
			if #list >= MAX_CALLED then
				table.remove(list, 4) -- (the first 3 are the ones they joined with)
			end
			table.insert(list, shown)
			self.known = nil
		end
	end
	if not self.known then
		local all = {}
		for _, list in self.names do
			table.move(list, 1, #list, #all + 1, all)
		end
		for n in self.left do
			table.insert(all, n)
		end
		self.known = Words.names(all)
	end
	return self.known :: Words.Names
end

function Server.playerAdded(self: Server, player: Player)
	if self.entries[player] then
		return
	end
	self:remember(player)
	local entry = {
		player = player,
		session = nil :: any,
		sampled = math.random() < (self.options.sampleRate or 1),
		on = true,
		yes = false, -- they turned it on again less than a second after the last time: it waits (Server.choose)
		yesAt = -math.huge,
		off = nil :: any, -- the session they turned off, which keeps what the game says since (Session.drop)
		ready = false, -- the player's choice is known: read, or made in this visit
		gone = false,
		hello = false, -- their client has started
		spawned = nil :: RBXScriptConnection?, -- their CharacterAdded (Server.watchCharacter)
		saved = nil :: string?, -- what the DataStore holds, as far as this server knows
		tokens = 10,
		tokensAt = os.clock(),
		device = { browser = "Roblox" },
		budgets = {},
		budgetAt = os.clock(),
		text = TEXT_AT_ONCE,
		textAt = os.clock(),
		toldCtx = 0, -- the last change of level, zone or group their client was told of
	}
	self.entries[player] = entry
	if self.options.friendsInServer then
		self:queueFriends(player)
	end
	if not entry.sampled then
		entry.ready = true
		self:tell(player, { op = "state", on = false })
		self:added(player)
		return
	end
	entry.session = self:newSession("player", nil)
	entry.session.player = player
	entry.session.held = true -- nothing of it is sent before the player's choice is known (Server.settle)
	-- spread over the flush interval, so a full server's first batches don't all go in the same second
	entry.session.nextFlushAt = os.clock() + self.flushS * (0.5 + 0.5 * math.random())
	if entry.session.autoMatch then
		entry.session:setGroup("match", self.matchId, nil)
	end
	if self.options.joinedWithFriend then
		-- Followed a friend into this server (joined from their profile or a friend's join button): only the yes or no
		-- is kept, never whose ID it was.
		local ok, follow = pcall(function()
			return player.FollowUserId
		end)
		entry.followed = ok and type(follow) == "number" and follow ~= 0
		entry.session:setProperties({ joined_with_friend = entry.followed })
	end
	self:readChoice(entry)
	if self.options.deaths ~= false or self.options.seats then
		self:watchCharacter(entry)
	end
	self:added(player)
end

-- The calls the game made for this player before Glitchless saw them join are made now.
function Server.added(self: Server, player: Player)
	if self.onPlayer then
		self.onPlayer(player)
	end
end

-- A player in the server whose join Glitchless hasn't handled yet (the game's PlayerAdded ran before Glitchless's, or
-- Glitchless.init came after they joined): calls for them wait for it.
function Server.awaiting(self: Server, player: any): boolean
	return typeof(player) == "Instance"
		and player:IsA("Player")
		and self.entries[player] == nil
		and not self.gone[player]
		and player.Parent == Players
end

-- ───────────────────────────── the player's choice ─────────────────────────────
--
-- Whether Glitchless is on for a player (SPEC §4d): their saved choice, kept in the game's DataStore, or the one they
-- make while they play. A DataStore call takes a moment and can fail, so:
--   - until the choice is known the player's session is held: it goes on, and nothing of it is cut or sent. A player
--     who leaves first leaves it finished and held. "off" drops it, "on" sends all of it;
--   - a read that fails is tried again for 2 minutes. A choice still unknown then is taken as off for this visit, and
--     nothing is saved: an off that can't be read must not be ignored. In Studio one failure is enough to go with the
--     default: a place that isn't published has no DataStore, and no saved choices;
--   - one thread at a time saves a player's choice: the latest, at most every 6 s, tried again when it fails, at once
--     when the player leaves or the server closes, and not at all when it is what is already saved. Once they have left,
--     a yes is tried once more and an off for its 2 minutes: they may be choosing again in another server by then, and of
--     the two the one written late must not be the yes.

-- Waits `seconds`, at least half a second, less when the server closes or `job` is in a hurry.
function Server.pause(self: Server, seconds: number, job: any?)
	local untilT = os.clock() + seconds
	repeat
		task.wait(math.min(0.5, seconds))
	until os.clock() >= untilT or self.closing or (job and job.hurry)
end

function Server.readChoice(self: Server, entry: any)
	if self.options.saveChoice == false then
		self:decide(entry, nil)
		return
	end
	local job = self.saves[entry.player.UserId]
	if job and job.want == "on" and job.leftAt and os.clock() - job.leftAt > 10 then
		-- A write that hangs: they may have chosen elsewhere since, so it is read, and nothing more is written for that yes.
		-- It can still land, so what is saved isn't known and the next choice is written whatever was read.
		job.entry, job.want = entry, nil
		entry.unsure = true
		job = nil
	end
	if job then
		-- They left this server moments ago and the choice they made is still being saved: that is the one.
		job.entry, job.hurry, job.leftAt = entry, false, nil
		entry.saved = job.saved
		self:decide(entry, job.want)
		return
	end
	self.unread[entry] = true
	entry.askedAt = os.clock()
	task.spawn(function()
		local failed = 0
		while not self.closed do
			local ok, value = pcall(function()
				return self:store():GetAsync("u" .. entry.player.UserId)
			end)
			if entry.ready or self.closed then
				return -- the player chose while it was being read: theirs stands
			end
			if ok then
				local choice = if value == "on" or value == "off" then value else nil
				entry.saved = if entry.unsure then nil else choice
				self:decide(entry, choice)
				return
			end
			self.warn("datastore", "the player's Glitchless setting couldn't be read from DataStore (in Studio, turn on Enable Studio Access to API Services): " .. tostring(value))
			if self.studio then
				self:decide(entry, nil)
				return
			end
			failed += 1
			if failed > #RETRY_S and not self.closing then
				self:turnOff(entry, false)
				return
			end
			self:pause(RETRY_S[math.min(failed, #RETRY_S)])
			if entry.ready then
				return
			end
		end
	end)
end

-- The saved choice was read: "on", "off", or nil when the player never made one.
function Server.decide(self: Server, entry: any, choice: string?)
	if choice == "off" or (choice == nil and self.options.optIn) then
		self:turnOff(entry, false)
	else
		self:settle(entry)
	end
end

-- The player's choice is known: what was held can go, at once when its turn has passed or they have left.
function Server.settle(self: Server, entry: any)
	entry.ready = true
	local s = entry.session
	if s and s.held then
		s.held = false
		if s.ended or os.clock() >= (s.nextFlushAt or 0) then
			s.nextFlushAt = os.clock() + self.flushS
			self:flushSession(s, s.ended)
		end
	end
	self.unread[entry] = nil -- after the flush: until then no name is forgotten (Server.forgetNames)
	if not entry.gone then
		self:tell(entry.player, { op = "state", on = entry.on and entry.sampled })
	end
end

function Server.store(self: Server): any
	if not self.datastore then
		self.datastore = game:GetService("DataStoreService"):GetDataStore("Glitchless")
	end
	return self.datastore
end

function Server.saveChoice(self: Server, entry: any, on: boolean)
	if self.options.saveChoice == false then
		return
	end
	local id = entry.player.UserId
	local want = if on then "on" else "off"
	local running = self.saves[id]
	if running then
		running.want = want -- its thread writes the latest
		return
	elseif entry.saved == want then
		return
	end
	local job: any = { want = want, saved = entry.saved, entry = entry, hurry = false, leftAt = nil }
	self.saves[id] = job
	task.spawn(function()
		local failed = 0
		while job.want and job.want ~= job.saved and not self.closed do
			local value = job.want
			local after = job.leftAt ~= nil
			local ok, err = pcall(function()
				self:store():SetAsync("u" .. id, value)
			end)
			-- A write that failed may have been made all the same: what is saved isn't known then.
			job.saved = if ok then value else nil
			job.entry.saved = job.saved
			if ok then
				failed = 0
				self:pause(SAVE_EVERY_S, job)
			else
				self.warn("datastore-save", "the player's Glitchless setting couldn't be saved to DataStore: " .. tostring(err))
				failed += 1
				if self.studio or (failed > #RETRY_S and not self.closing) or (after and job.want == "on") then
					break
				end
				self:pause(RETRY_S[math.min(failed, #RETRY_S)], if job.want == "on" then job else nil)
			end
		end
		self.saves[id] = nil
	end)
end

-- Whether a player's choice is still to be written.
function Server.saving(self: Server): boolean
	for _, job in self.saves do
		if job.want and job.want ~= job.saved then
			return true
		end
	end
	return false
end

-- The player turned Glitchless off: nothing more is measured or sent, and what was waiting is dropped. The session stays
-- as `entry.off`, for the level, zone, groups and properties the game goes on saying (SPEC §4d).
function Server.turnOff(self: Server, entry: any, save: boolean)
	entry.yes = false
	if save then
		self:saveChoice(entry, false)
		-- A visit of theirs to this server that ended before their choice was read: this is the answer.
		for other in self.unread do
			if other ~= entry and other.player.UserId == entry.player.UserId then
				self:turnOff(other, false)
			end
		end
	end
	local s = entry.session
	if not s and not entry.on and entry.ready then
		return -- off already
	end
	entry.on = false
	if s then
		local id = s.id
		s:drop()
		self.sender:clear(function(envelope)
			return envelope.session_id == id
		end)
		entry.off = s
		entry.session = nil
	end
	self:settle(entry)
end

function Server.turnOn(self: Server, entry: any)
	entry.yes = false
	self:saveChoice(entry, true)
	if entry.on then
		if entry.ready or not self.options.optIn then
			self:settle(entry)
			return
		end
		-- `optIn`, and the player says yes before their saved choice is read: what came before the yes is not sent.
		self:turnOff(entry, false)
	end
	entry.on = true
	if not entry.sampled or self.closing then
		-- `sampleRate` left them out, or the server is closing: no session starts, and the choice is for their next visit
		self:tell(entry.player, { op = "state", on = false })
		return
	end
	local s = self:newSession("player", entry.device)
	s.player = entry.player
	s.nextFlushAt = os.clock() + self.flushS
	if entry.off then
		s:carry(entry.off)
		s.autoMatch = entry.off.autoMatch
		entry.off = nil
	end
	s.sinceYes = true -- nothing from before it is taken from their client (Server.apply)
	entry.toldCtx = s.ctxChanges
	entry.session = s
	self:settle(entry)
end

-- The player's choice, from their client. An off counts at once, whatever else the client sends; a yes at most once a
-- second, since each starts a session (the last one waits its turn: Server.second).
function Server.choose(self: Server, entry: any, on: any)
	if on == false then
		self:turnOff(entry, true)
	elseif on == true then
		local t = os.clock()
		if t - entry.yesAt >= 1 then
			entry.yesAt = t
			self:turnOn(entry)
		else
			entry.yes = true
		end
	end
end

-- PlayerRemoving fired: the session ends once every handler of it has had its first go. Roblox doesn't promise their
-- order, and the game's own may record what the player leaves with.
function Server.playerLeaving(self: Server, player: Player, reason: any)
	self.leaving[player] = if reason == nil then false else reason
	task.defer(function()
		self:endLeaving(player)
	end)
end

-- Ends it now, unless that's done: a server that closes doesn't wait (Server.close).
function Server.endLeaving(self: Server, player: Player)
	local reason = self.leaving[player]
	if reason ~= nil then
		self.leaving[player] = nil
		self:playerRemoving(player, reason)
	end
end

function Server.playerRemoving(self: Server, player: Player, reason: any)
	local entry = self.entries[player]
	self:forget(player)
	self.gone[player] = true
	if self.onPlayerGone then
		self.onPlayerGone(player)
	end
	if self.options.friendsInServer then
		self:forgetFriends(player)
	end
	if not entry then
		return
	end
	self:release(entry)
	if entry.yes then
		self:saveChoice(entry, true)
	end
	local job = self.saves[player.UserId]
	if job then
		job.hurry, job.leftAt = true, os.clock() -- the next server they join reads it
	end
	local s = entry.session
	if not s then
		return
	end
	local kicked = typeof(reason) == "EnumItem" and (reason.Name == "CreatorKick" or reason.Name == "PlatformKick")
	Server.flushPositions(s)
	s:finish(if kicked then "kicked" else "quit")
	self:flushSession(s, true)
end

-- Each character the player spawns: its Humanoid's deaths (`deaths`) and the seats it sits in (`seats`).
function Server.watchCharacter(self: Server, entry: any)
	local function watch(character: Model)
		local humanoid = character:FindFirstChildOfClass("Humanoid") or character:WaitForChild("Humanoid", 10)
		if not humanoid or not humanoid:IsA("Humanoid") then
			return
		end
		if self.options.seats then
			humanoid.Seated:Connect(function(active, seat)
				if active and seat then
					pcall(self.sat, self, entry, seat)
				end
			end)
		end
		if self.options.deaths == false then
			return
		end
		humanoid.Died:Connect(function()
			if self.gameDeaths or not entry.session then
				return
			end
			local token = {}
			entry.autoDeath = token
			local at = nowMs()
			local pos = self:positionOf(entry.player)
			-- A second for the game to report this death itself (with its cause); then it goes as it is.
			task.delay(1, function()
				if entry.autoDeath ~= token or self.gameDeaths or not entry.session then
					return
				end
				entry.autoDeath = nil
				entry.session:death(pos or {}, at)
			end)
		end)
	end
	if entry.player.Character then
		task.spawn(watch, entry.player.Character)
	end
	entry.spawned = entry.player.CharacterAdded:Connect(watch)
end

local function unwatch(entry: any)
	if entry.spawned then
		entry.spawned:Disconnect()
		entry.spawned = nil
	end
end

-- The player left: their entry is done with.
function Server.release(self: Server, entry: any)
	entry.gone = true
	self.entries[entry.player] = nil
	unwatch(entry)
end

function Server.positionOf(self: Server, player: Player): { x: number, y: number, z: number }?
	local character = player.Character
	local root = character and (character.PrimaryPart or character:FindFirstChild("HumanoidRootPart"))
	if root and root:IsA("BasePart") then
		local p = root.Position
		return { x = p.X, y = p.Y, z = p.Z }
	end
	return nil
end

-- ───────────────────────────── extras the game turns on ─────────────────────────────

-- A ProximityPrompt the player triggered (`prompts`): one more `prompt` in their counters, grouped by the prompt's
-- ActionText and ObjectText, the game's words, scrubbed of players' names first (a prompt on a player's plot can say
-- whose it is).
function Server.promptTriggered(self: Server, prompt: any, player: Player)
	local entry = self.entries[player]
	local s = entry and entry.session
	if not s then
		return
	end
	local names = self:knownNames()
	local what = {}
	local action = Words.name(prompt.ActionText)
	if action then
		what.action = Words.clean(action, names)
	end
	local object = Words.name(prompt.ObjectText)
	if object then
		what.object = Words.clean(object, names)
	end
	s:count("prompt", what)
end

-- The player's character sat in a seat (`seats`): one more `sit`, grouped by the seat's name (its model's when the seat
-- still has its class's name) and whether it drives (`vehicle`, a VehicleSeat).
function Server.sat(self: Server, entry: any, seat: Instance)
	local s = entry.session
	if not s or not (seat:IsA("Seat") or seat:IsA("VehicleSeat")) then
		return
	end
	local name = seat.Name
	local parent = seat.Parent
	if (name == "Seat" or name == "VehicleSeat") and parent and parent ~= workspace then
		name = parent.Name
	end
	local word = Words.name(name)
	s:count("sit", { seat = Words.clean(word, self:knownNames()), vehicle = seat:IsA("VehicleSeat") })
end

local function pairKey(a: Player, b: Player): string
	local x, y = a.UserId, b.UserId
	if x > y then
		x, y = y, x
	end
	return tostring(x) .. ":" .. tostring(y)
end

-- A player joined (`friendsInServer`): whether they are friends with each player already here is asked of Roblox
-- (Player:IsFriendsWith, which waits on a web request), one pair at a time in a thread of its own, never in a frame,
-- and kept while both are in the server.
function Server.queueFriends(self: Server, player: Player)
	for _, other in Players:GetPlayers() do
		if other ~= player then
			table.insert(self.friendJobs, { a = player, b = other, tries = 0 })
		end
	end
	if #self.friendJobs == 0 or self.friendsBusy then
		return
	end
	self.friendsBusy = true
	task.spawn(function()
		while #self.friendJobs > 0 and not self.closing do
			local job = table.remove(self.friendJobs, 1)
			local key = pairKey(job.a, job.b)
			if self.entries[job.a] and self.entries[job.b] and self.friendPairs[key] == nil then
				local ok, yes = pcall(function()
					return job.a:IsFriendsWith(job.b.UserId)
				end)
				if ok then
					self.friendPairs[key] = yes == true
				elseif job.tries < 2 then
					-- Roblox's web request failed: try again in a moment, twice at most
					job.tries += 1
					table.insert(self.friendJobs, job)
					task.wait(2)
				end
			end
		end
		self.friendsBusy = false
	end)
end

function Server.forgetFriends(self: Server, player: Player)
	local id = tostring(player.UserId)
	for key in self.friendPairs do
		local a, b = string.match(key, "^(.-):(.*)$")
		if a == id or b == id then
			self.friendPairs[key] = nil
		end
	end
end

-- How many of the player's friends are in the server now. A player who turned Glitchless off isn't counted in anyone's,
-- nor one whose choice isn't known yet.
function Server.friendsOf(self: Server, player: Player): number
	local n = 0
	for other, entry in self.entries do
		if other ~= player and entry.on and entry.ready and self.friendPairs[pairKey(player, other)] then
			n += 1
		end
	end
	return n
end

-- ───────────────────────────── the map ─────────────────────────────

-- Draws a top-down map of the place (or of `options.area`, within `options.bounds`) and sends it as a `map` event for
-- the level `options.level`, the zone `options.zone`, or the whole place (neither), in a batch of its own: a map is
-- the game's, not a player's, so it goes under the game's service with no session_start (it starts no session).
-- Returns the map ({ axis, bounds, size, image, top, bottom }), or nil and why.
function Server.captureMap(self: Server, options: any): (any, string?)
	local map, why = Map.capture(options)
	if not map then
		self.warn("map:" .. tostring(why), "the map wasn't drawn: " .. tostring(why))
		return nil, why
	end
	local names = self:knownNames()
	local level, zone = Words.name(options.level), Words.name(options.zone)
	local e = {
		type = "map",
		ts = nowMs(),
		level = Words.clean(level, names),
		zone = Words.clean(zone, names),
		axis = map.axis,
		bounds = map.bounds,
		size = map.size,
		image = map.image,
	}
	self.sender:add({
		service = self.service,
		env = self.env,
		version = self.version,
		session_id = "s_" .. randomHex(24),
		sdk = SDK,
		batch_id = "b_" .. randomHex(16),
		events = Json.array({ e }),
	}, false)
	self.sender:pump()
	if self.debug then
		print(string.format("[glitchless] map of %s sent: %d×%d px, %.0f KB, bounds min [%g, %g], max [%g, %g] (x, z)", if level then "level " .. level elseif zone then "zone " .. zone else "the place", map.size[1], map.size[2], #map.image / 1024, map.bounds.min[1], map.bounds.min[2], map.bounds.max[1], map.bounds.max[2]))
	end
	return map, nil
end

-- ───────────────────────────── what clients send ─────────────────────────────

function Server.allow(self: Server, entry: any): boolean
	local t = os.clock()
	entry.tokens = math.min(10, entry.tokens + (t - entry.tokensAt))
	entry.tokensAt = t
	if entry.tokens < 1 then
		return false
	end
	entry.tokens -= 1
	return true
end

-- How many events of a type a player's client may send a minute.
local PER_MINUTE = {
	frame_window = 30, hitch = 60, counts = 30, load = 2, error = 60, props = 30, zone = 60,
	custom = 600, level_start = 120, level_complete = 120, level_fail = 120, level_abandon = 120, level_clear = 120,
	death = 120,
}

-- The events that carry words, which take from the client's allowance of text: scrubbing and sending them costs what they
-- weigh. What Glitchless measures itself is numbers.
local MEASURED = { frame_window = true, hitch = true, load = true }

-- Whether the client has any of its allowance of text left (TEXT_AT_ONCE, filling up again at TEXT_A_MINUTE).
function Server.mayWrite(self: Server, entry: any): boolean
	local t = os.clock()
	entry.text = math.min(TEXT_AT_ONCE, entry.text + (t - entry.textAt) * TEXT_A_MINUTE / 60)
	entry.textAt = t
	if entry.text > 0 then
		return true
	end
	self.warn("client-text", "a client sent more than " .. TEXT_AT_ONCE / 1024 .. " KB of words at once (or " .. TEXT_A_MINUTE / 1024 .. " KB in a minute): what is over isn't taken")
	return false
end

-- The call a LocalScript made for each event that isn't Glitchless's own measuring, as `clientCalls` names them. Two more
-- have no event of their own: "error" (Glitchless.error, an error event of the kind "manual") and "setContext" (gauges,
-- in a frame window's and a hitch's ctx).
local CALLS = {
	custom = "track", counts = "count", level_start = "levelStart", level_complete = "levelComplete",
	level_fail = "levelFail", level_abandon = "levelAbandon", level_clear = "clearLevel", death = "death", props = "setProperties", zone = "setZone",
}

-- `clientCalls`: which of the game's calls are taken from a client. Anyone can fire the RemoteEvent, so a game whose
-- server already reports what counts (prizes, levels, deaths) can refuse a client's word for it: true, the default, takes
-- every call, false none, and a list those it names. What Glitchless measures itself always passes, and so does the
-- player turning it off.
function Server.readClientCalls(self: Server)
	local want = self.options.clientCalls :: any
	if want == nil or want == true then
		return
	end
	local known = { error = true, setContext = true }
	for _, call in CALLS do
		known[call] = true
	end
	local taken = {}
	for _, call in (if type(want) == "table" then want else {}) do
		if known[call] then
			taken[call] = true
		else
			self.warn("client-calls", "clientCalls: \"" .. tostring(call) .. "\" is not a call a LocalScript can make (track, count, levelStart, levelComplete, levelFail, levelAbandon, clearLevel, death, setProperties, setZone, setContext, error)")
		end
	end
	if type(want) ~= "table" and want ~= false then
		self.warn("client-calls", "clientCalls is true, false or a list of calls ({ \"track\", \"count\" }): nothing is taken from clients until it is")
	end
	self.clientCalls = taken
end

-- Whether a client's event is one the game takes from clients (`clientCalls`).
function Server.takes(self: Server, raw: any): boolean
	local taken = self.clientCalls
	if not taken then
		return true
	end
	local call = if raw.type == "error" then (if raw.kind == "manual" then "error" else nil) else CALLS[raw.type]
	if call == nil or taken[call] then
		return true
	end
	self.warn("client-call-" .. call, "a LocalScript's " .. call .. " wasn't taken: clientCalls leaves it out")
	return false
end

function Server.budget(self: Server, entry: any, kind: string): boolean
	local t = os.clock()
	if t - entry.budgetAt >= 60 then
		entry.budgets = {}
		entry.budgetAt = t
	end
	local used = (entry.budgets[kind] or 0) + 1
	entry.budgets[kind] = used
	return used <= (PER_MINUTE[kind] or 0)
end

function Server.onClient(self: Server, player: Player, message: any)
	local entry = self.entries[player]
	if not entry or type(message) ~= "table" then
		return
	end
	local op = message.op
	if op == "enabled" then
		self:choose(entry, message.on)
		return
	end
	if self.closing or not self:allow(entry) then
		return
	end
	if op == "hello" then
		entry.hello = true
		entry.device = Inbox.device(message.device)
		if entry.session then
			entry.session.device = entry.device
		end
		if entry.ready then
			self:tell(player, { op = "state", on = entry.on and entry.sampled })
		end
	elseif op == "events" and type(message.events) == "table" then
		local s = entry.session
		if not s then
			return
		end
		local n = 0
		for _, raw in message.events do
			n += 1
			if n > Inbox.MAX_EVENTS then
				break
			end
			-- What an event costs is settled before it is read: a type there is, one the game takes from a client, one the
			-- player still has some of this minute, and words left to say it in.
			local kind = if type(raw) == "table" then raw.type else nil
			if type(kind) == "string" and PER_MINUTE[kind] and self:takes(raw) and self:budget(entry, kind) and (MEASURED[kind] or self:mayWrite(entry)) then
				local e = Inbox.event(raw)
				if e then
					if not MEASURED[kind] then
						entry.text -= Words.weight(e)
					end
					self:apply(entry, s, e)
				end
			end
		end
	end
end

-- A checked client event, applied to the player's session.
function Server.apply(self: Server, entry: any, s: any, e: any)
	local t = nowMs()
	if s.sinceYes and e.ts and e.ts < s.startedAt then
		return -- from before they turned it on
	end
	if e.ts == nil or e.ts > t + 2000 or e.ts < s.startedAt - 5000 then
		e.ts = t
	end
	local ty = e.type
	if e.ctx and self.clientCalls and not self.clientCalls.setContext then
		e.ctx = { instances = e.ctx.instances } -- Glitchless's own gauge; the rest are the game's, from the client
	end
	if ty == "frame_window" and self.options.friendsInServer then
		e.ctx = e.ctx or {}
		e.ctx.friends_in_server = self:friendsOf(entry.player)
		s:push(e)
	elseif ty == "frame_window" or ty == "counts" then
		s:push(e)
	elseif ty == "hitch" then
		e.recent = s:recentBefore(e.ts, 1500)
		s:push(e)
	elseif ty == "load" then
		if not s.loadSent then
			s.loadSent = true
			-- From the player joining the server to their first frame after the game loaded: the loading screen.
			s:push({ type = "load", ts = e.ts, ttff_ms = math.clamp(e.ts - s.startedAt, 0, 600000) })
		end
	elseif ty == "error" then
		self:reportError(s, e.kind, e.message, e.stack, e.attrs, e.ts)
	elseif ty == "custom" then
		s:track(e.name, e.attrs, e.ts)
	elseif ty == "level_start" then
		s:levelStart(e.level, e.attrs, e.ts)
	elseif ty == "level_complete" then
		s:levelComplete(e.level, { duration_s = e.duration_s, score = e.score }, e.ts)
	elseif ty == "level_fail" then
		s:levelFail(e.level, { cause = e.cause }, e.ts)
	elseif ty == "level_abandon" then
		s:levelAbandon(e.level, nil, e.ts)
	elseif ty == "level_clear" then
		s:clearLevel(e.ts)
	elseif ty == "death" then
		self:death(entry, { cause = e.cause }, e.ts)
	elseif ty == "props" then
		s:setProperties(e.props, e.ts, e.remove, true)
	elseif ty == "zone" then
		s:setZone(e.zone, e.ts)
	end
end

-- An error from a script: scrubbed of players' names, read into an error event and queued on `s`.
function Server.reportError(self: Server, s: any, kind: string, message: string, stack: string?, attrs: any, ts: number?)
	if s.ended then
		return -- turned off, or over
	end
	local names = self:knownNames()
	local report = Errors.read(Words.clean(message, names), Words.clean(stack, names))
	if report.own then
		return
	end
	s:error({
		ts = ts,
		kind = kind,
		message = report.message,
		stack = report.stack,
		source = report.source,
		line = report.line,
		fn = report.fn,
		fingerprint = Errors.fingerprint(kind, report.message, report.fn),
		attrs = Words.attrs(attrs),
	})
end

function Server.death(self: Server, entry: any, info: any, ts: number?)
	if not entry then
		return
	end
	entry.autoDeath = nil
	if not entry.session then
		return
	end
	local d = table.clone(info)
	if self.positions and d.x == nil then
		local p = self:positionOf(entry.player)
		if p then
			d.x, d.y, d.z = p.x, p.y, p.z
		end
	end
	entry.session:death(d, ts)
end

-- ───────────────────────────── the loop ─────────────────────────────

function Server.connect(self: Server)
	local c = self.connections
	table.insert(c, Players.PlayerAdded:Connect(function(player)
		self:playerAdded(player)
	end))
	table.insert(c, Players.PlayerRemoving:Connect(function(player, reason)
		self:playerLeaving(player, reason)
	end))
	if self.options.prompts then
		table.insert(c, game:GetService("ProximityPromptService").PromptTriggered:Connect(function(prompt, player)
			local ok, err = pcall(self.promptTriggered, self, prompt, player)
			if not ok then
				self.warn("prompt", "a ProximityPrompt couldn't be counted: " .. tostring(err))
			end
		end))
	end
	table.insert(c, self.remote.OnServerEvent:Connect(function(player, message)
		local ok, err = pcall(self.onClient, self, player, message)
		if not ok then
			self.warn("client-message", "a client's message couldn't be read: " .. tostring(err))
		end
	end))
	-- A server Script's error stops its thread, never the server, and a server often closes right after one (its
	-- last players left, a save failed at shutdown): `server_script`, which no one reads as a crash.
	table.insert(c, ScriptContext.Error:Connect(function(message, stack)
		pcall(self.reportError, self, self.serverSession, "server_script", tostring(message), tostring(stack), nil, nil)
	end))
	table.insert(c, RunService.Heartbeat:Connect(function(dt)
		local ok, err = pcall(self.beat, self, dt)
		if not ok then
			self.warn("loop", "Glitchless's server loop failed: " .. tostring(err))
		end
	end))
	game:BindToClose(function()
		self:close()
	end)
end

-- A Stats time, in milliseconds (Stats reports them in seconds).
function Server.statMs(key: string): number?
	local ok, v = pcall(function()
		return (Stats :: any)[key]
	end)
	return if ok and type(v) == "number" and v == v then v * 1000 else nil
end

function Server.beat(self: Server, dt: number)
	if self.closing then
		return
	end
	local t = os.clock()
	self.ticks:tick(dt * 1000, Server.statMs("HeartbeatTime"), Server.statMs("PhysicsStepTime"))
	if self.positions and t - self.lastPosAt >= 1 / self.positionHz then
		self.lastPosAt = t
		self:samplePositions()
	end
	if t - self.lastSecondAt >= 1 then
		self.lastSecondAt = t
		self:second()
	end
	if t - self.lastWindowAt >= self.windowS then
		self.lastWindowAt = t
		self:closeWindows()
	end
end

function Server.second(self: Server)
	local players = Players:GetPlayers()
	self.ticks:players(#players)
	for _, p in players do
		local ok, ping = pcall(function()
			return p:GetNetworkPing()
		end)
		if ok and type(ping) == "number" and ping > 0 then
			self.ticks:playerPing(ping * 1000)
		end
	end
	-- A server session lasts the server's life, cut every 6 hours so a day's numbers don't wait for it to close.
	local s = self.serverSession
	if nowMs() - s.startedAt >= MAX_SERVER_SESSION_MS then
		s:finish("max_duration")
		self:flushSession(s, true)
		self.serverSession = self:newSession("server", nil)
		self.serverSession:carry(s)
		self.serverSession.autoMatch = s.autoMatch
		self.serverSession.nextFlushAt = os.clock() + self.flushS
	end
	-- Each session's batch on its turn: every `flushInterval` seconds, longer when the budget has to go round more
	-- sessions (a full server's players each send less often, with more in each batch).
	local sessions = { self.serverSession }
	for _, entry in self.entries do
		if entry.yes then
			self:choose(entry, true)
		end
		if entry.session then
			table.insert(sessions, entry.session)
		end
	end
	for entry in self.unread do
		if os.clock() - entry.askedAt > UNREAD_S then
			self:turnOff(entry, false)
		end
	end
	self:forgetNames(sessions)
	local interval = math.max(self.flushS, #sessions * 60 / (self.perMinute * 0.8))
	local t = os.clock()
	for _, sess in sessions do
		-- (a held session keeps its turn: it goes the moment the player's choice is known, Server.settle)
		if t >= (sess.nextFlushAt or 0) and not sess.held then
			sess.nextFlushAt = t + interval
			self:flushSession(sess, false)
		end
	end
	self.sender:pump()
end

function Server.samplePositions(self: Server)
	local t = nowMs()
	for _, entry in self.entries do
		local s = entry.session
		if s then
			local p = self:positionOf(entry.player)
			if p then
				s.pts = s.pts or Json.array({})
				if #s.pts < 200 then
					local function r(v: number): number
						return math.floor(v * 100 + 0.5) / 100
					end
					table.insert(s.pts, { t, r(p.x), r(p.y), r(p.z) })
				end
			end
		end
	end
end

function Server.closeWindows(self: Server)
	local countsOk = self.sender:has("counts")
	local mem
	pcall(function()
		mem = Stats:GetTotalMemoryUsageMb()
	end)
	local kbIn, kbOut
	pcall(function()
		kbIn, kbOut = Stats.DataReceiveKbps * 8, Stats.DataSendKbps * 8 -- Stats says kilobytes a second; the wire, kilobits
	end)
	local players = #Players:GetPlayers()
	local sw = self.ticks:close({ players = players, mem_mb = mem, in_kbps = kbIn, out_kbps = kbOut })
	self.serverSession:push(sw)
	self.serverSession:closeWindow(nil, countsOk)
	for _, entry in self.entries do
		local s = entry.session
		if s then
			s:closeWindow(nil, countsOk)
			Server.flushPositions(s)
		end
	end
end

-- The positions sampled since the window began, as one pos event.
function Server.flushPositions(s: any)
	if s.pts and #s.pts > 0 then
		s:push({ type = "pos", ts = s.pts[1][1], pts = s.pts })
		s.pts = nil
	end
end

-- Cuts a session's batch and gives it to the sender. `now`: it ended, so it goes on the next pump. A session whose
-- player's choice isn't known yet keeps everything, whoever asks (Server.settle flushes it when it ended meanwhile).
function Server.flushSession(self: Server, s: any, now: boolean)
	if s.held then
		return
	end
	local events = s:take()
	s.cutAt = os.clock()
	if not events or #events == 0 then
		return
	end
	-- No player's name or user ID leaves the server, wherever the game or a client put one in an event's words (its
	-- own fields, such as type or reason, are the SDK's and stay as they are).
	local names = self:knownNames()
	for _, e in events do
		Words.scrubEvent(e, names, self.service, self.hashedIds)
	end
	local envelope: { [string]: any } = {
		service = self.service,
		env = self.env,
		version = self.version,
		session_id = s.id,
		sdk = SDK,
		batch_id = "b_" .. randomHex(16),
		events = Json.array(events),
	}
	if s.role == "server" then
		envelope.role = "server"
	end
	self.sender:add(envelope, s.role == "server")
	if now then
		self.sender:pump()
	end
end

-- The server is closing (BindToClose): every session ends and everything goes now. Roblox gives a closing server 30
-- seconds; this takes up to 25. A player's choice still unknown when they are over sends nothing of theirs.
function Server.close(self: Server)
	if self.closing then
		return
	end
	for player in table.clone(self.leaving) do
		self:endLeaving(player)
	end
	self:closeWindows()
	self.closing = true
	self.sender:hurry()
	-- (the players may still be here: an "off" of theirs is heard until the end)
	for _, entry in self.entries do
		if entry.yes then
			self:saveChoice(entry, true)
		end
		if entry.session then
			Server.flushPositions(entry.session)
			entry.session:finish("close")
			self:flushSession(entry.session, false)
		end
		unwatch(entry)
	end
	self.serverSession:finish("close")
	self:flushSession(self.serverSession, false)
	local deadline = os.clock() + CLOSE_S
	while os.clock() < deadline do
		-- Nothing to wait for: all sent, or intake asked for more time than there is.
		if not self.sender:hopeful(deadline) and next(self.unread) == nil and not self:saving() then
			break
		end
		self.sender:pump(true)
		task.wait(0.25)
	end
	self.closed = true
	for _, c in self.connections do
		c:Disconnect()
	end
end

-- ───────────────────────────── the game's calls ─────────────────────────────

-- The session a call from a server script is for: a player's (the one they turned off, which only remembers where they
-- are), or nil (with one warning) for anything else.
function Server.sessionOf(self: Server, player: any): any
	if typeof(player) ~= "Instance" or not player:IsA("Player") then
		self.warn("player-arg", "on the server, Glitchless's calls take the player first (Glitchless.track(player, name, attrs)); use Glitchless.server for the server's own events")
		return nil
	end
	local entry = self.entries[player]
	return entry and (entry.session or entry.off)
end

function Server.entryOf(self: Server, player: any): any
	if typeof(player) ~= "Instance" or not player:IsA("Player") then
		return nil
	end
	return self.entries[player]
end

-- Tells a player's client its context changed, so its frame window closes there too. Only when it did: a game may say
-- where the player is every frame, and each telling is answered with a window.
function Server.changed(self: Server, player: Player)
	local entry = self.entries[player]
	local s = entry and entry.session
	if s and s.ctxChanges ~= entry.toldCtx then
		entry.toldCtx = s.ctxChanges
		self:tell(player, { op = "ctx" })
	end
end

function Server.newRunId(): string
	return "r_" .. randomHex(12)
end

function Server.setGroup(self: Server, s: any, kind: string, id: any, attrs: any): string?
	if kind == "match" then
		s.autoMatch = false
	end
	if kind == "run" and id == nil then
		id = true
	end
	if kind == "run" and type(id) == "string" then
		-- A saved run carried on: in anonymous mode it becomes a new run, said to be resumed (SPEC §1 groups).
		return s:setGroup("run", true, attrs, nil, Server.newRunId, true)
	end
	return s:setGroup(kind, id, attrs, nil, Server.newRunId)
end

function Server.endGroup(self: Server, s: any, kind: string)
	if kind == "match" then
		s.autoMatch = false
	end
	s:setGroup(kind, nil, nil)
end

return Server
