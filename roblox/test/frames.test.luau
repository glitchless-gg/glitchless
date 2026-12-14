--!nocheck
-- A player's frames (Frames.luau): what it costs the player's device to measure them, and what it says they were.
local t = require("./lib/t")
local M = require("./lib/roblox").modules()
local Frames = M.Frames

local function new()
	local clock = { ms = 0 }
	local f = Frames.new(function()
		return clock.ms
	end)
	return f, function(dt, cost)
		clock.ms += dt
		f:frame(dt, cost)
	end
end

t.test("a frame leaves no garbage behind it", function()
	local _, frame = new()
	local cost = { render_ms = 4, gpu_ms = 5, physics_ms = 1, draw_calls = 900, triangles = 100000, instances = 5000, assets = 0 }
	for i = 1, 5000 do
		frame(16 + i % 3, cost) -- past the first looks at the screen's rate, and every sketch bucket met
	end
	-- Every third run of 160 frames has the look at the screen's rate (16 KB), and a collection may run in any: the
	-- least that isn't negative is what the frames themselves leave.
	local least = math.huge
	for _ = 1, 12 do
		local before = gcinfo()
		for i = 1, 160 do
			frame(16 + i % 3, cost)
		end
		local grew = gcinfo() - before
		if grew >= 0 then
			least = math.min(least, grew)
		end
	end
	t.ok(least <= 4, "KB in 160 frames: " .. least) -- 25 to 41 when each look at the median made its tables
end)

t.test("a cost table used again for the next frame doesn't change the long frame that waits for it", function()
	local f, frame = new()
	local cost = { render_ms = 4, gpu_ms = 5, physics_ms = 1, draw_calls = 900, triangles = 1000, instances = 5000, assets = 0 }
	for _ = 1, 60 do
		frame(16.7, cost)
	end
	cost.assets, cost.draw_calls = 40, 12
	frame(900, cost) -- a freeze waits for the frame after it: a run of them is a throttled game
	cost.assets, cost.draw_calls = 0, 900
	frame(16.7, cost)
	local _, hitches = f:close()
	t.eq(#hitches, 1, "one hitch")
	t.eq(hitches[1].assets_queued, 40, "its own assets")
	t.eq(hitches[1].draw_calls, 12, "its own draw calls")
	t.ok(table.find(hitches[1].causes, "asset_load"), "its own cause")
end)

t.test("a hitch is measured against the device's usual frame, whatever order the frames came in", function()
	local f, frame = new()
	for i = 1, 64 do
		frame(if i % 2 == 0 then 30 else 20, {})
	end
	frame(58, {}) -- under twice the median of 30
	local _, none = f:close()
	t.eq(#none, 0, "not a hitch on a device this slow")
	frame(61, {})
	local _, one = f:close()
	t.eq(#one, 1, "over twice")
	for _ = 1, 200 do
		frame(16.7, {})
	end
	frame(58, {})
	local _, later = f:close()
	t.eq(#later, 1, "a hitch once the device is fast again")
end)
