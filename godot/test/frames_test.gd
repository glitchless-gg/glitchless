extends SceneTree
## Frame timing pieces of glitchless.gd without a running game: the refresh
## rate read off the fast frames, the causes a hitch gets, engine errors that
## aren't the game's, and the frames not timed (a web page that lost focus,
## pause_timing). test/e2e.mjs runs it.
##   godot --headless --path godot --script res://test/frames_test.gd

const Glitchless := preload("res://addons/glitchless/glitchless.gd")
const WebPage := preload("res://addons/glitchless/web_page.gd")

var _failed := 0


func _init() -> void:
	# A 120 Hz phone: the first window is judged at 120 Hz once 30 frames are in, not at a made-up 60.
	var g := _fresh()
	for i in 29:
		g._frame(8.33)
	_check("the rate is 60 until 30 frames are in", g._hz == 60)
	g._frame(8.33)
	_check("after 30 frames at 8.3 ms: 120 Hz, an 8.3 ms budget", g._hz == 120 and is_equal_approx(g._budget_ms, 1000.0 / 120.0))
	g.free()

	# A busy start (shader compiles at 30 fps) between fast frames doesn't set a 33 ms budget.
	g = _fresh()
	for i in 120:
		g._frame(33.3 if i % 3 == 0 else 16.7)
	_check("a third of the frames slow: still 60 Hz", g._hz == 60)
	g.free()

	# A game the GPU holds to 40 fps on a 60 Hz screen alternates 16.7 and 33.3 ms frames: 60 Hz, the frames are slow.
	g = _fresh()
	for i in 600:
		g._frame(16.7 if i % 2 == 0 else 33.3)
	_check("40 fps on a 60 Hz screen is judged at 60 Hz", g._hz == 60)
	g.free()

	# Later looks only ever go faster: a game that settles at 120 after starting at 60 is judged at 120.
	g = _fresh()
	for i in 120:
		g._frame(16.7)
	for i in 480:
		g._frame(8.33)
	_check("60 Hz at first, 120 Hz from frame 600", g._hz == 120)
	g.free()

	# Causes. A 66.7 ms frame with 0.1 ms of scripts, 0.3 of render CPU and no GPU time, as Starlift's iPhones sent.
	g = _fresh()
	var f := {"dt": 66.7, "process": 0.1, "physics": 0.0, "render": 0.3, "gpu": 0.0, "pipelines": 0, "nodes_added": 0, "scene_changed": false}
	_check("time outside the game's measured code is gpu_or_os, not nothing", g._causes(f) == ["gpu_or_os"])
	f.process = 40.0
	_check("scripts that took the frame are script, not gpu_or_os", g._causes(f) == ["script"])
	f.process = 0.1
	f.pipelines = 2
	_check("a shader compile is the cause, not gpu_or_os", g._causes(f) == ["shader_compile"])
	f.pipelines = 0
	f.gpu = 50.0
	_check("GPU time measured (Vulkan) is render", g._causes(f) == ["render"])
	f.gpu = 0.0
	f.dt = 1610.0
	_check("a frozen frame nothing explains: gpu_or_os and frozen", g._causes(f) == ["gpu_or_os", "frozen"])
	g.free()

	# Errors. Each IPv6 address tried before IPv4 connects logs this from the engine: not the game's error.
	g = _fresh()
	g._report_error({"function": "connect_to_host", "file": "core/io/stream_peer_tcp.cpp", "line": 90, "code": "", "rationale": "Connection to remote host failed!", "type": 0, "frames": []})
	_check("a failed connection to one of a host's addresses is not reported", g._queue.is_empty() and g.stats.errors == 0)
	g._report_error({"function": "get_node", "file": "scene/main/node.cpp", "line": 1868, "code": "", "rationale": "Node not found: \"Player\".", "type": 0, "frames": []})
	_check("another engine error is", g._queue.size() == 1 and g._queue[0].kind == "engine" and g.stats.errors == 1)
	g.free()

	# A web export's page behind other windows (an outside developer's report, 28 Nov 2026): Chrome drew it every
	# 500 ms, then every 1033 ms with a quick frame between, for minutes, and still called it visible. Each was a hitch.
	g = _fresh()
	var t := _play(g, 1000000, 16700, 120)
	var before: int = g.stats.hitches
	t = _throttled(g, t)
	_check("with focus, those frames count as hitches (what 0.7.0 did with a page behind other windows)", g.stats.hitches > before + 20)
	g.free()

	g = _fresh()
	t = _play(g, 1000000, 16700, 120)
	before = g.stats.hitches
	g._on_page(WebPage.BLURRED)
	t = _throttled(g, t)
	_check("frames drawn while the page has lost focus aren't timed", g.stats.hitches == before and g._win.frames == 0)
	g._on_page(WebPage.FOCUSED)
	t = _play(g, t + 3000000, 16700, 2)
	_check("with focus back, the clock starts at the next frame: the time away is no frame", g._win.frames == 1 and g.stats.hitches == before)
	g._on_page(WebPage.BLURRED)
	var key := InputEventKey.new()
	key.pressed = true
	key.physical_keycode = KEY_SPACE
	g._input(key)
	t = _play(g, t, 16700, 2)
	_check("a press in the page times frames again, even if the page never said it has focus", not g._page_blurred and g._win.frames == 1)
	g._on_page(WebPage.BLURRED)
	var wheel := InputEventMouseButton.new()
	wheel.pressed = true
	wheel.button_index = MOUSE_BUTTON_WHEEL_DOWN
	g._input(wheel)
	_check("a wheel turn doesn't (desktops send it to windows behind others)", g._page_blurred)
	g.free()

	# pause_timing: a screen the game draws slowly on purpose (low_processor_usage_mode) is no stutter.
	g = _fresh()
	t = _play(g, 1000000, 16700, 120)
	before = g.stats.hitches
	g.pause_timing(true)
	t = _throttled(g, t)
	_check("pause_timing(true): frames aren't timed", g.stats.hitches == before and g._win.frames == 0)
	g._on_page(WebPage.BLURRED)
	g._on_page(WebPage.FOCUSED)
	t = _play(g, t, 16700, 3)
	_check("focus coming back doesn't undo pause_timing(true)", g._win.frames == 0)
	g.pause_timing(false)
	t = _play(g, t, 16700, 3)
	_check("pause_timing(false) times them again from the next frame", g._win.frames == 2 and g.stats.hitches == before)
	g.pause_timing(true)
	g.pause_timing(true)
	g.pause_timing(false)
	_check("pause_timing is on or off, not counted: the last call wins", not g._timing_paused)
	g.free()

	# Another autoload may call it before Glitchless's _ready: there's no window yet, and nothing breaks.
	g = Glitchless.new()
	g.pause_timing(true)
	_check("pause_timing before the autoload is ready only says so", g._timing_paused and g._win.is_empty())
	g.pause_timing(false)
	g.free()

	print("frames tests: %d failed" % _failed)
	quit(1 if _failed else 0)


# n frames step_us apart through _time_frame, as _process times them; returns the time after the last.
func _play(g: Node, t: int, step_us: int, n: int) -> int:
	for i in n:
		t += step_us
		g._time_frame(t)
	return t


# What the throttled page drew: 30 frames 500 ms apart, then 30 alternating 1033 ms and 16.7 ms.
func _throttled(g: Node, t: int) -> int:
	t = _play(g, t, 500000, 30)
	for i in 15:
		t = _play(g, t, 1033000, 1)
		t = _play(g, t, 16700, 1)
	return t


# The autoload's script, not in the tree: just what _frame needs.
func _fresh() -> Node:
	var g: Node = Glitchless.new()
	g._win = g._new_window()
	g._ring.resize(Glitchless.RING_SIZE)
	return g


func _check(name: String, ok: bool) -> void:
	print("%s %s" % ["ok" if ok else "FAIL", name])
	if not ok:
		_failed += 1
