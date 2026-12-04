-- Glitchless's installer for a place that lives only in Roblox Studio, for when Studio's MCP server can't be used.
-- roblox/studio-install.mjs writes it, after VERSION, SETTINGS and FILES, into a folder that Studio's Script Sync
-- keeps in step with a Folder in ServerStorage, next to a GlitchlessFiles folder holding each SDK file as a
-- ModuleScript of the same text. The person runs it once from Studio's command bar:
--
--   local i = game:GetService("ServerStorage"):FindFirstChild("GlitchlessInstall", true) assert(i, "[glitchless] Not installed: no GlitchlessInstall in ServerStorage yet. Wait for Script Sync, then run the line again.") loadstring(i.Source)()(i)
--
-- It checks that every file arrived whole, builds the Glitchless module in ReplicatedStorage from them (an older copy
-- of the SDK is replaced; anything else of that name is left alone), makes the server Script that starts it unless the
-- game already has one, and turns on Allow HTTP Requests. It says what it did in the Output window, and returns it.

return function(installer)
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

	local files = installer and installer.Parent and installer.Parent:FindFirstChild("GlitchlessFiles")
	if not files then
		stop("there's no GlitchlessFiles folder next to GlitchlessInstall yet. Wait a few seconds for Script Sync, then run the line again.")
	end

	-- 1. Every file Script Sync brought in, whole: the right size and Luau that compiles.
	local sources, problems = {}, {}
	for _, f in FILES do
		local copy = files:FindFirstChild(f.name)
		if not copy or not copy:IsA("LuaSourceContainer") then
			table.insert(problems, f.name .. " is missing")
			continue
		end
		local src = string.gsub(copy.Source, "\r\n", "\n")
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
		stop(table.concat(problems, "; ") .. ". Wait a few seconds for Script Sync and run the line again; if it says the same, ask your agent to write the files again.")
	end

	-- 2. The module, in ReplicatedStorage. Built aside and checked, then swapped in for an older copy.
	local old = ReplicatedStorage:FindFirstChild("Glitchless")
	if old and not (old:IsA("ModuleScript") and old:FindFirstChild("Server") and old:FindFirstChild("GlitchlessClient")) then
		stop("ReplicatedStorage already has a " .. old.ClassName .. " named Glitchless that isn't Glitchless. Rename it, then run the line again.")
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
