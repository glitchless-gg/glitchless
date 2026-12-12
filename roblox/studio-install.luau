-- Glitchless's installer for a place that lives only in Roblox Studio. It runs one of two ways:
--
-- From an agent on Studio's MCP server: one execute_luau call fetches this file from the public repo, at a commit, and
-- calls it with that address and the settings. It fetches the SDK's files from the same place, so nobody pastes them:
--
--   local http = game:GetService("HttpService")
--   http.HttpEnabled = true
--   local kit = "https://raw.githubusercontent.com/glitchless-gg/glitchless/<commit>/roblox/"
--   return loadstring(http:GetAsync(kit .. "studio-install.luau"))()(kit, { service = "…", clientToken = "gl_pub_…" })
--
-- From the command bar, when Studio's MCP server can't be used: roblox/studio-install.mjs writes it, after VERSION,
-- SETTINGS and FILES, into a folder that Studio's Script Sync keeps in step with a Folder in ServerStorage, next to a
-- GlitchlessFiles folder holding each SDK file as a ModuleScript of the same text. The person runs it once:
--
--   local i = game:GetService("ServerStorage"):FindFirstChild("GlitchlessInstall", true) assert(i, "[glitchless] Not installed: no GlitchlessInstall in ServerStorage yet. Wait for Script Sync, then run the line again.") loadstring(i.Source)()(i)
--
-- It checks that every file arrived whole, builds the Glitchless module in ReplicatedStorage from them (an older copy
-- of the SDK is replaced; anything else of that name is left alone), makes the server Script that starts it unless the
-- game already has one, and turns on Allow HTTP Requests. It says what it did in the Output window, and returns it.

-- roblox/src, for the first way (the second gets FILES, with each file's size, from studio-install.mjs). init.luau is
-- the module itself; a *.client.luau file is a LocalScript. install.test.luau checks the list against the folder.
local SRC = {
	"init.luau",
	"Client.luau",
	"Errors.luau",
	"Frames.luau",
	"GlitchlessClient.client.luau",
	"Inbox.luau",
	"Jpeg.luau",
	"Json.luau",
	"Map.luau",
	"Sender.luau",
	"Server.luau",
	"Session.luau",
	"Sha1.luau",
	"Sketch.luau",
	"Ticks.luau",
	"Words.luau",
}

-- from: the installer's own ModuleScript (the command bar), or the address of the repo's roblox/ folder (an agent),
-- which also passes the settings: service, clientToken and, unless it's Glitchless Cloud, intake.
return function(from, settings)
	local VERSION, SETTINGS, FILES = VERSION, settings or SETTINGS, FILES
	local ReplicatedStorage = game:GetService("ReplicatedStorage")
	local ServerScriptService = game:GetService("ServerScriptService")
	local HttpService = game:GetService("HttpService")
	local said = {}
	local function say(line)
		table.insert(said, line)
		print("[glitchless] " .. line)
	end
	local function stop(line)
		error("[glitchless] Not installed: " .. line, 0)
	end

	local fetched = if type(from) == "string" then {} else nil
	local files
	if fetched then
		local token = tostring(SETTINGS and SETTINGS.clientToken or "")
		if string.match(token, "^gl_%l+_") and not string.match(token, "^gl_pub_") then
			stop("that's a secret key, not a client token: a client token starts gl_pub_, and only one goes in the game.")
		end
		FILES = {}
		for _, file in SRC do
			local ok, text = pcall(function()
				return HttpService:GetAsync(from .. "src/" .. file)
			end)
			if not ok then
				stop("couldn't fetch src/" .. file .. ": " .. tostring(text))
			end
			text = string.gsub(text, "\r\n", "\n")
			local client = string.match(file, "^(.+)%.client%.luau$")
			local name = if file == "init.luau" then "Glitchless" else client or string.match(file, "^(.+)%.luau$")
			-- Each module's last line returns it, and no other line starts with return: without it the file was cut short.
			if not client and not string.match(text, "\nreturn [%w_]+\n$") then
				stop("src/" .. file .. " arrived cut short (" .. #text .. " bytes). Make the call again.")
			end
			fetched[name] = text
			table.insert(FILES, { name = name, class = if client then "LocalScript" else "ModuleScript", bytes = #text })
		end
		VERSION = string.match(fetched.Glitchless, 'Glitchless%.VERSION%s*=%s*"([^"]+)"')
		if not VERSION then
			stop("src/init.luau at " .. from .. " isn't Glitchless.")
		end
	else
		files = from and from.Parent and from.Parent:FindFirstChild("GlitchlessFiles")
		if not files then
			stop("there's no GlitchlessFiles folder next to GlitchlessInstall yet. Wait a few seconds for Script Sync, then run the line again.")
		end
	end

	-- 1. Every file, whole: the right size (as Script Sync brought it in) and Luau that compiles.
	local sources, problems = {}, {}
	for _, f in FILES do
		local copy = files and files:FindFirstChild(f.name)
		if files and not (copy and copy:IsA("LuaSourceContainer")) then
			table.insert(problems, f.name .. " is missing")
			continue
		end
		local src = if fetched then fetched[f.name] else string.gsub(copy.Source, "\r\n", "\n")
		if #src == f.bytes - 1 and string.sub(src, -1) ~= "\n" then
			src ..= "\n" -- an editor or Studio that drops the last line end
		end
		if #src ~= f.bytes then
			table.insert(problems, string.format("%s has %d bytes, not %d", f.name, #src, f.bytes))
			continue
		end
		local compiled, err = loadstring(src, "=" .. f.name)
		if not compiled then
			table.insert(problems, f.name .. " doesn't compile: " .. tostring(err))
			continue
		end
		sources[f.name] = src
	end
	if #problems > 0 then
		stop(
			table.concat(problems, "; ")
				.. if fetched
					then ". Make the call again."
					else ". Wait a few seconds for Script Sync and run the line again; if it says the same, ask your agent to write the files again."
		)
	end

	-- 2. The module, in ReplicatedStorage. Built aside and checked, then swapped in for an older copy.
	local old = ReplicatedStorage:FindFirstChild("Glitchless")
	if old and not (old:IsA("ModuleScript") and old:FindFirstChild("Server") and old:FindFirstChild("GlitchlessClient")) then
		stop("ReplicatedStorage already has a " .. old.ClassName .. " named Glitchless that isn't Glitchless. Rename it, then run this again.")
	end
	local module
	for _, f in FILES do
		local inst = Instance.new(f.class)
		inst.Name = f.name
		inst.Source = sources[f.name]
		if #inst.Source ~= f.bytes then
			stop(f.name .. " came out at " .. #inst.Source .. " bytes, not " .. f.bytes)
		end
		if f.name == "Glitchless" then
			module = inst
		else
			inst.Parent = module
		end
	end
	local was = old and string.match(old.Source, 'Glitchless%.VERSION%s*=%s*"([^"]+)"')
	if old then
		old:Destroy()
	end
	module.Parent = ReplicatedStorage
	if was and was ~= VERSION then
		say(string.format("Updated Glitchless from %s to %s in ReplicatedStorage (%d scripts, all whole).", was, VERSION, #FILES))
	else
		say(string.format("Installed Glitchless %s in ReplicatedStorage (%d scripts, all whole).", VERSION, #FILES))
	end

	-- 3. The server Script that starts it, unless one of the game's server Scripts already calls init.
	local starter
	for _, d in ServerScriptService:GetDescendants() do
		if d.ClassName == "Script" and string.find(d.Source, "clientToken", 1, true) and string.match(d.Source, "%.init%s*%(") then
			starter = d
			break
		end
	end
	if starter then
		say("Kept " .. starter:GetFullName() .. ", which already starts Glitchless.")
	elseif SETTINGS.service and SETTINGS.clientToken then
		local lines = {
			"-- Starts Glitchless when the server starts (made by Glitchless's Studio installer; edit it freely).",
			'local ReplicatedStorage = game:GetService("ReplicatedStorage")',
			"local Glitchless = require(ReplicatedStorage.Glitchless)",
			"",
			"Glitchless.init({",
			"\tservice = " .. string.format("%q", SETTINGS.service) .. ",",
			"\tclientToken = " .. string.format("%q", SETTINGS.clientToken) .. ",",
		}
		if SETTINGS.intake then
			table.insert(lines, "\tintake = " .. string.format("%q", SETTINGS.intake) .. ",")
		end
		table.insert(lines, "})")
		table.insert(lines, "")
		local made = Instance.new("Script")
		made.Name = "Glitchless"
		made.Source = table.concat(lines, "\n")
		made.Parent = ServerScriptService
		say("Made ServerScriptService.Glitchless, which starts it for " .. SETTINGS.service .. ".")
	else
		say("No server Script made (no service and client token were given): start Glitchless from one yourself.")
	end

	-- 4. Allow HTTP Requests: without it Roblox refuses every request.
	local on = pcall(function()
		HttpService.HttpEnabled = true
	end)
	say(if on then "Allow HTTP Requests is on." else "Couldn't turn on Allow HTTP Requests: turn it on in Game Settings → Security.")

	say("Save the place (File → Save, or publish it) to keep this, then press Play for half a minute and Stop.")
	return table.concat(said, "\n")
end
