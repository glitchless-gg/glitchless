--!nocheck
-- The Studio installer (roblox/studio-install.mjs and .luau), for a place that lives only in Studio and has no Studio
-- MCP server: the generator writes into a folder as an agent would, the folder is loaded into a Roblox DataModel
-- (Lune's @lune/roblox) as Script Sync loads one, and the command-bar line it prints runs against that DataModel.
-- Then the module it built and the server Script it made run in the fake Roblox and send a session.
-- The other way in, one execute_luau call that fetches the files from GitHub, runs here too, as the instrument skill
-- gives it: the test takes the call from the skill's own text and answers GetAsync from this checkout.
local fs = require("@lune/fs")
local luau = require("@lune/luau")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local serde = require("@lune/serde")
local t = require("./lib/t")
local Roblox = require("./lib/roblox")

local SRC = "roblox/src"
local TMP = "roblox/.build/install-test"
local SERVICE = 'Studio "Install" Test'
local TOKEN = "gl_pub_install"

-- The SDK as it is today, so the test follows roblox/src through edits and version bumps.
local VERSION = assert(string.match(fs.readFile(SRC .. "/init.luau"), 'Glitchless%.VERSION%s*=%s*"([^"]+)"'))
local SKILL = "plugin/glitchless/skills/instrument/references/roblox.md"
local COUNT = 0
for _, file in fs.readDir(SRC) do
	if string.match(file, "%.luau$") then
		COUNT += 1
	end
end
local SERVER_BYTES = #fs.readFile(SRC .. "/Server.luau")

local runs = 0
-- Runs the generator into a new empty folder (the one Script Sync keeps in step with Studio). Returns the folder, the
-- command-bar line it printed, and the process result.
local function generate(args)
	runs += 1
	local dir = TMP .. "/sync" .. runs
	if fs.isDir(dir) then
		fs.removeDir(dir)
	end
	fs.writeDir(dir)
	local params = { (args and args.script) or "roblox/studio-install.mjs", dir }
	for _, a in (args and #args > 0 and args) or { "--service", SERVICE, "--token", TOKEN, "--intake", "http://glitchless.test" } do
		table.insert(params, a)
	end
	local result = process.exec("node", params)
	local line = string.match(result.stdout, "\n(local i = [^\n]+)\n")
	return dir, line, result
end

-- Script Sync's rules (https://create.roblox.com/docs/scripting/sync): a folder is a Folder, name.luau a ModuleScript
-- with the file as its Source. The generator only writes names those two rules cover: none is init.*, *.server.luau,
-- *.client.luau, *.local.luau, *.legacy.luau or *.plugin.luau, which would make another kind of script.
local function sync(dir, into)
	for _, entry in fs.readDir(dir) do
		local path = dir .. "/" .. entry
		t.ok(not string.match(entry, "^init%.") and not string.match(entry, "%.%a+%.luau$"), entry .. " is a plain name for Script Sync")
		if fs.isDir(path) then
			local folder = roblox.Instance.new("Folder")
			folder.Name = entry
			sync(path, folder)
			folder.Parent = into
		else
			t.ok(string.match(entry, "%.luau$"), entry .. " is a .luau file")
			local m = roblox.Instance.new("ModuleScript")
			m.Name = string.sub(entry, 1, -6)
			m.Source = fs.readFile(path)
			m.Parent = into
		end
	end
end

-- A place in Studio with an empty Folder in ServerStorage synced to `dir`.
local function studio(dir)
	local game = roblox.Instance.new("DataModel")
	local folder = roblox.Instance.new("Folder")
	folder.Parent = game:GetService("ServerStorage")
	sync(dir, folder)
	return game, folder
end

-- The command bar: the line runs with the place as `game`, and loadstring compiles Luau. Returns what it printed and
-- whether it ran (with its error).
local function commandBar(game, line)
	local printed = {}
	local env
	env = {
		game = game,
		workspace = game:GetService("Workspace"),
		Instance = roblox.Instance,
		print = function(...)
			local parts = {}
			for _, v in { ... } do
				table.insert(parts, tostring(v))
			end
			table.insert(printed, table.concat(parts, " "))
		end,
		loadstring = function(src, name)
			local ok, fn = pcall(luau.load, src, { debugName = name or "=loadstring", environment = env })
			if ok then
				return fn
			end
			return nil, fn
		end,
	}
	local ok, err = pcall(luau.load(line, { debugName = "=CommandBar", environment = env }))
	return printed, ok, err
end

-- The SDK as Studio should end up holding it: name → { class, source }, from roblox/src (init.luau is the module).
local function expected()
	local out = {}
	for _, file in fs.readDir(SRC) do
		local name, class = string.match(file, "^(.-)%.luau$"), "ModuleScript"
		if string.match(file, "%.client%.luau$") then
			name, class = string.match(file, "^(.-)%.client%.luau$"), "LocalScript"
		end
		if name then
			out[if name == "init" then "Glitchless" else name] = { class = class, source = fs.readFile(SRC .. "/" .. file) }
		end
	end
	return out
end

local function installed(game)
	local module = game:GetService("ReplicatedStorage"):FindFirstChild("Glitchless")
	if not module then
		return nil
	end
	local out = { Glitchless = { class = module.ClassName, source = module.Source } }
	for _, c in module:GetChildren() do
		out[c.Name] = { class = c.ClassName, source = c.Source }
	end
	return out
end

-- The installed module is roblox/src: the same scripts, of the same classes, byte for byte.
local function isTheSdk(game, what)
	local want, got = expected(), installed(game)
	t.ok(got, what .. ": ReplicatedStorage.Glitchless is there")
	local names = {}
	for name, w in want do
		names[name] = w.class
		t.ok(got[name], what .. ": " .. name .. " is there")
		t.eq(got[name].class, w.class, what .. ": " .. name .. "'s class")
		if got[name].source ~= w.source then
			error(string.format("%s: %s is %d bytes, not roblox/src's %d", what, name, #got[name].source, #w.source), 2)
		end
	end
	for name in got do
		t.ok(names[name], what .. ": nothing else in it (" .. name .. ")")
	end
end

local function has(lines, text)
	for _, l in lines do
		if string.find(l, text, 1, true) then
			return true
		end
	end
	return false
end

t.test("the line installs the SDK whole, makes the server Script and turns on Allow HTTP Requests", function()
	local dir, line, result = generate()
	t.eq(result.code, 0, "the generator ran: " .. result.stderr)
	t.eq(
		line,
		'local i = game:GetService("ServerStorage"):FindFirstChild("GlitchlessInstall", true) assert(i, "[glitchless] Not installed: no GlitchlessInstall in ServerStorage yet. Wait for Script Sync, then run the line again.") loadstring(i.Source)()(i)',
		"the line it printed"
	)
	local game = studio(dir)
	-- Studio may hand a file back with Windows line ends, or without its last one: both still install as written.
	local server = game:GetService("ServerStorage"):FindFirstChild("Server", true)
	server.Source = string.gsub(string.sub(server.Source, 1, -2), "\n", "\r\n")
	t.eq(game:GetService("HttpService").HttpEnabled, false, "Allow HTTP Requests starts off")

	local printed, ok, err = commandBar(game, line)
	t.ok(ok, "the line ran: " .. tostring(err))
	isTheSdk(game, "installed")
	local starters = {}
	for _, d in game:GetService("ServerScriptService"):GetChildren() do
		table.insert(starters, d)
	end
	t.eq(#starters, 1, "one server Script")
	t.eq({ starters[1].Name, starters[1].ClassName }, { "Glitchless", "Script" }, "ServerScriptService.Glitchless")
	t.eq(game:GetService("HttpService").HttpEnabled, true, "Allow HTTP Requests is on")
	t.ok(has(printed, string.format("[glitchless] Installed Glitchless %s in ReplicatedStorage (%d scripts, all whole).", VERSION, COUNT)), "it says what it installed: " .. t.show(printed))
	t.ok(has(printed, "Allow HTTP Requests is on."), "and that HTTP is on")
	t.ok(has(printed, "Save the place"), "and to save the place")

	-- Run the line again (an update): the module is replaced, the server Script kept.
	local again, ok2 = commandBar(game, line)
	t.ok(ok2, "it runs again")
	t.eq(#game:GetService("ReplicatedStorage"):GetChildren(), 1, "one Glitchless in ReplicatedStorage")
	t.eq(#game:GetService("ServerScriptService"):GetChildren(), 1, "still one server Script")
	t.ok(has(again, "Kept ServerScriptService.Glitchless, which already starts Glitchless."), t.show(again))
end)

-- The call the skill gives, filled in as an agent would: the commit, the game, its client token and its intake.
local COMMIT = "0123456789abcdef0123456789abcdef01234567"
local function skillCall(token)
	local block
	for b in string.gmatch(fs.readFile(SKILL), "```lua\n(.-)```") do
		if string.find(b, "studio-install.luau", 1, true) then
			t.eq(block, nil, "the skill gives the call once")
			block = b
		end
	end
	t.ok(block, "the skill gives the call")
	for key, value in
		{
			["<commit>"] = COMMIT,
			["<the game's name in Glitchless>"] = "Kart Racer",
			["<client token>"] = token or TOKEN,
			["<intake URL>"] = "http://glitchless.test",
		}
	do
		local from, to = string.find(block, key, 1, true)
		t.ok(from, "the call has " .. key)
		block = string.sub(block, 1, from - 1) .. value .. string.sub(block, to + 1)
	end
	return block
end

-- Studio's HttpService answering from this checkout, as GitHub would at that commit. `answer(path)` can change one.
local asked = {}
local answer
roblox.implementMethod("HttpService", "GetAsync", function(_, url)
	table.insert(asked, url)
	local path = string.match(url, "^https://raw%.githubusercontent%.com/glitchless%-gg/glitchless/" .. COMMIT .. "/(roblox/.+)$")
	if not path then
		error("HTTP 404 (Not Found)", 0)
	end
	local changed = answer and answer(path)
	return changed or fs.readFile(path)
end)

t.test("one call over Studio's MCP server fetches the SDK and installs it", function()
	table.clear(asked)
	answer = nil
	local game = roblox.Instance.new("DataModel")
	local printed, ok, err = commandBar(game, skillCall())
	t.ok(ok, "the call ran: " .. tostring(err))
	isTheSdk(game, "fetched")
	t.eq(#asked, COUNT + 1, "the installer and each file, once")
	t.eq(game:GetService("HttpService").HttpEnabled, true, "Allow HTTP Requests is on")
	t.ok(has(printed, string.format("[glitchless] Installed Glitchless %s in ReplicatedStorage (%d scripts, all whole).", VERSION, COUNT)), t.show(printed))
	local starter = game:GetService("ServerScriptService"):FindFirstChild("Glitchless")
	t.ok(starter and starter.ClassName == "Script", "the server Script")
	for _, want in { 'service = "Kart Racer"', 'clientToken = "' .. TOKEN .. '"', 'intake = "http://glitchless.test"' } do
		t.ok(string.find(starter.Source, want, 1, true), want .. " in " .. starter.Source)
	end
	t.eq(#game:GetService("ServerStorage"):GetChildren(), 0, "nothing left in ServerStorage")

	-- The same call again (an update) replaces the module and keeps the server Script.
	local again, ok2 = commandBar(game, skillCall())
	t.ok(ok2, "it runs again")
	t.eq(#game:GetService("ReplicatedStorage"):GetChildren(), 1, "one Glitchless")
	t.ok(has(again, "Kept ServerScriptService.Glitchless"), t.show(again))
end)

t.test("a fetch that's refused, cut short or not Glitchless installs nothing and says why", function()
	local function fails(what, call, change, says)
		answer = change
		local game = roblox.Instance.new("DataModel")
		local _, ok, err = commandBar(game, call)
		answer = nil
		t.eq(ok, false, what .. ": refused")
		t.ok(string.find(tostring(err), says, 1, true), what .. ": " .. tostring(err))
		t.eq(#game:GetService("ReplicatedStorage"):GetChildren(), 0, what .. ": no module")
		t.eq(#game:GetService("ServerScriptService"):GetChildren(), 0, what .. ": no server Script")
	end
	local DENIED = "HttpService request denied: domain raw.githubusercontent.com is not in the Assistant HTTP allowlist"
	fails("refused at once", skillCall(), function()
		error(DENIED, 0)
	end, DENIED)
	t.ok(string.find(fs.readFile(SKILL), string.match(DENIED, "domain .+"), 1, true), "the skill names Roblox's refusal")
	fails("refused part-way", skillCall(), function(path)
		return if path == "roblox/src/Server.luau" then error("HTTP 429", 0) else nil
	end, "Not installed: couldn't fetch src/Server.luau: HTTP 429")
	fails("cut short", skillCall(), function(path)
		return if path == "roblox/src/Server.luau" then string.sub(fs.readFile(path), 1, 1000) else nil
	end, "Not installed: src/Server.luau arrived cut short (1000 bytes)")
	fails("not Luau", skillCall(), function(path)
		return if path == "roblox/src/Server.luau" then "<html>\nreturn Server\n" else nil
	end, "Not installed: Server doesn't compile")
	fails("another file", skillCall(), function(path)
		return if path == "roblox/src/init.luau" then "local G = {}\nreturn G\n" else nil
	end, "isn't Glitchless")
	fails("a secret key", skillCall("gl_sk_0123456789abcdef"), nil, "secret key")
end)

t.test("an older SDK is updated, and the game's own server Script that starts it is kept", function()
	local dir, line = generate()
	local game = studio(dir)
	local old = roblox.Instance.new("ModuleScript")
	old.Name = "Glitchless"
	old.Source = 'local Glitchless = {}\nGlitchless.VERSION = "0.2.0"\nreturn Glitchless\n'
	for _, name in { "Server", "GlitchlessClient", "Gone" } do
		local c = roblox.Instance.new(if name == "GlitchlessClient" then "LocalScript" else "ModuleScript")
		c.Name = name
		c.Parent = old
	end
	old.Parent = game:GetService("ReplicatedStorage")
	local own = roblox.Instance.new("Script")
	own.Name = "Boot"
	own.Source = 'local G = require(game.ReplicatedStorage.Glitchless)\nG.init({ service = "kart", clientToken = "gl_pub_x" })\n'
	local folder = roblox.Instance.new("Folder")
	folder.Name = "Systems"
	folder.Parent = game:GetService("ServerScriptService")
	own.Parent = folder

	local printed, ok, err = commandBar(game, line)
	t.ok(ok, "the line ran: " .. tostring(err))
	t.ok(has(printed, "Updated Glitchless from 0.2.0 to " .. VERSION), t.show(printed))
	isTheSdk(game, "updated")
	t.ok(has(printed, "Kept ServerScriptService.Systems.Boot"), "the game's own starter is kept")
	t.eq(#game:GetService("ServerScriptService"):GetChildren(), 1, "no second server Script")
end)

t.test("it changes nothing when it can't install, and says why", function()
	local dir, line = generate()

	-- something else named Glitchless
	local game = studio(dir)
	local other = roblox.Instance.new("Folder")
	other.Name = "Glitchless"
	other.Parent = game:GetService("ReplicatedStorage")
	local _, ok, err = commandBar(game, line)
	t.eq(ok, false, "refused")
	t.ok(string.find(err, "a Folder named Glitchless that isn't Glitchless", 1, true), tostring(err))
	t.eq(game:GetService("ReplicatedStorage").Glitchless.ClassName, "Folder", "left alone")
	t.eq(#game:GetService("ServerScriptService"):GetChildren(), 0, "no server Script")
	t.eq(game:GetService("HttpService").HttpEnabled, false, "HTTP untouched")

	-- a file Script Sync hasn't finished bringing in
	game = studio(dir)
	local server = game:GetService("ServerStorage"):FindFirstChild("Server", true)
	server.Source = string.sub(server.Source, 1, 1000)
	_, ok, err = commandBar(game, line)
	t.eq(ok, false, "refused")
	t.ok(string.find(err, "Server has 1000 bytes, not " .. SERVER_BYTES, 1, true), tostring(err))
	t.eq(game:GetService("ReplicatedStorage"):FindFirstChild("Glitchless"), nil, "nothing installed")

	-- a file missing
	game = studio(dir)
	game:GetService("ServerStorage"):FindFirstChild("Jpeg", true):Destroy()
	_, ok, err = commandBar(game, line)
	t.eq(ok, false, "refused")
	t.ok(string.find(err, "Jpeg is missing", 1, true), tostring(err))

	-- the Folder synced, but Script Sync hasn't brought the installer in (or the Folder isn't in ServerStorage)
	game = roblox.Instance.new("DataModel")
	roblox.Instance.new("Folder").Parent = game:GetService("ServerStorage")
	_, ok, err = commandBar(game, line)
	t.eq(ok, false, "refused")
	t.ok(string.find(tostring(err), "[glitchless] Not installed: no GlitchlessInstall in ServerStorage yet.", 1, true), tostring(err))
end)

t.test("the generator runs through a symlinked kit, and refuses a secret key and a folder that isn't there", function()
	local link = TMP .. "/kit"
	if fs.isFile(link) or fs.isDir(link) then
		fs.removeFile(link)
	end
	process.exec("ln", { "-s", process.cwd .. "/roblox", link })
	local dir, line, linked = generate({ script = link .. "/studio-install.mjs" })
	t.eq(linked.code, 0, "ran: " .. linked.stderr)
	t.ok(line, "printed the line")
	t.ok(fs.isFile(dir .. "/GlitchlessInstall.luau"), "wrote the installer")

	local _, _, result = generate({ "--service", "kart", "--token", "gl_sk_0123456789abcdef" })
	t.eq(result.code, 1, "refused")
	t.ok(string.find(result.stderr, "secret key", 1, true), result.stderr)
	local missing = process.exec("node", { "roblox/studio-install.mjs", TMP .. "/nowhere", "--service", "kart", "--token", TOKEN })
	t.eq(missing.code, 1, "refused")
	t.ok(string.find(missing.stderr, "isn't a folder", 1, true), missing.stderr)
end)

t.test("the module and server Script it made start Glitchless and send a session", function()
	local dir, line = generate()
	local game = studio(dir)
	local _, ok, err = commandBar(game, line)
	t.ok(ok, "the line ran: " .. tostring(err))

	-- The installed module, laid out as Rojo would, is what the fake Roblox loads.
	local out = TMP .. "/installed"
	if fs.isDir(out) then
		fs.removeDir(out)
	end
	fs.writeDir(out)
	for name, s in installed(game) do
		local file = if name == "Glitchless" then "init.luau" elseif s.class == "LocalScript" then name .. ".client.luau" else name .. ".luau"
		fs.writeFile(out .. "/" .. file, s.source)
	end
	local batches = {}
	local world = Roblox.world({
		src = out,
		http = function(req)
			if string.find(req.Url, "/v1/health", 1, true) then
				return { StatusCode = 200, Body = '{"ok":true,"features":["counts","props","groups","zones","net","server_mode"]}', Headers = {} }
			end
			local body = serde.decode("json", req.Body)
			body._url = req.Url
			table.insert(batches, body)
			return { StatusCode = 202, Body = '{"accepted":1}', Headers = {} }
		end,
	})
	-- Run the server Script the installer made, as the server does when it starts.
	local starter = game:GetService("ServerScriptService").Glitchless
	world.currentDm = world.server
	luau.load(starter.Source, {
		debugName = "=ServerScriptService.Glitchless",
		environment = {
			game = world.server,
			require = function(m)
				return world:require(world.server, m)
			end,
		},
	})()
	local c = world:join("Tester")
	world:startClient(c)
	world:run(12)
	world:leave(c)
	world:run(2)

	t.ok(#batches > 0, "batches were sent")
	local player
	for _, b in batches do
		t.eq(b.service, SERVICE, "the service the agent gave, quotes and all")
		t.ok(string.find(b._url, "glitchless.test/v1/intake", 1, true), "to the intake it gave: " .. b._url)
		t.ok(string.find(b._url, "token=" .. TOKEN, 1, true), "with the client token")
		if b.role == nil then
			player = b
		end
	end
	t.ok(player, "a player's session arrived")
end)
