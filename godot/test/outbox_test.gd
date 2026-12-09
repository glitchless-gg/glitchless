extends SceneTree
## A session cut in two by the outbox (SPEC §2 session_start.continued), in
## glitchless.gd without a server. In anonymous mode the outbox is saved
## without the session ID, so the next launch sends an earlier session's
## batches under a new one. When that session's first batch, with its
## session_start, went out before the game closed, the rest arrived with no
## session_start: the server took them for a player's session with no device
## (Starlift 1.1.3's Google Play test phones). The outbox now keeps each
## session's session_start, which holds no ID, and the next launch sends it
## first, marked continued. In the scene tree the file is written on a worker
## thread, so no frame waits on the disk; that's checked last. test/e2e.mjs runs it.
##   godot --headless --path godot --script res://test/outbox_test.gd

const Glitchless := preload("res://addons/glitchless/glitchless.gd")
const ErrorLogger := preload("res://addons/glitchless/logger.gd")

var _failed := 0


func _init() -> void:
	_run()


func _run() -> void:
	_clean()
	_first_batch_sent()
	_cut_again()
	_nothing_sent()
	_install_mode()
	_proxy_addresses()
	await _on_a_worker()
	await _loaded_on_a_worker()
	_clean()
	print("outbox tests: %d failed" % _failed)
	quit(1 if _failed else 0)


# The first batch went out; the game closed with the rest waiting.
func _first_batch_sent() -> void:
	_clean()
	var g := _game({"session_type": "synthetic"})
	g.level_start("endless_normal")
	g._frame(16.7)
	g.flush()
	_check("the first batch starts with session_start", not g._outbox.is_empty() and g._outbox[0].events[0].type == "session_start")
	var sid: String = g.session_id
	g._outbox.pop_front()  # the server took it
	g._save_outbox()
	g.error("active uniforms exceed GL_MAX_FRAGMENT_UNIFORM_VECTORS (261)")
	for i in 10:
		g._frame(16.7)
	g.flush()
	var text := FileAccess.get_file_as_string(Glitchless.OUTBOX_PATH)
	var saved: Dictionary = JSON.parse_string(text)
	_check("the rest is saved, without its session_start", not saved.batches.is_empty() and saved.batches.all(func(b: Dictionary) -> bool: return not b.events.any(func(e: Dictionary) -> bool: return e.type == "session_start")))
	_check("its session_start is saved beside it", saved.get("starts", []).size() == 1 and saved.starts[0].event.type == "session_start" and saved.starts[0].event.session_type == "synthetic")
	_check("no session or player ID is written", not text.contains(sid) and not text.contains("\"sid\"") and not text.contains("\"pid\""))
	g.free()

	var next := _game()
	var b0: Dictionary = next._outbox[0]
	var start: Dictionary = b0.events[0]
	_check("the next launch sends it first, at the head of the session's first batch: stored with it or not at all", start.type == "session_start" and b0.events.size() > 1)
	_check("marked continued, with the session's own type and device", start.get("continued") == true and start.session_type == "synthetic" and start.device is Dictionary and start.device.has("os"))
	_check("under a new ID, the same for every batch of the session", b0.sid != sid and next._outbox.all(func(b: Dictionary) -> bool: return b.sid == b0.sid))
	_check("the rest follows: the error", next._outbox.any(func(b: Dictionary) -> bool: return b.events.any(func(e: Dictionary) -> bool: return e.type == "error")))
	next.free()


# The next launch sends the start again, then closes before the rest goes: the launch after still sends it first.
func _cut_again() -> void:
	_clean()
	var g := _game({"session_type": "synthetic"})
	g.flush()
	g._outbox.pop_front()  # the server took the first batch
	g.track("pickup", "coin")
	g.flush()
	g.track("pickup", "gem")
	g.flush()
	g.free()
	var next := _game()
	_check("the next launch sends the start again first, in the session's first batch and no other", next._outbox.size() == 2 and next._outbox[0].events[0].get("continued") == true and next._outbox[1].events.all(func(e: Dictionary) -> bool: return e.type != "session_start"), str(next._outbox.size()))
	var second_sid: String = next._outbox[0].sid
	next._outbox.pop_front()  # the server took it; the rest is still waiting as the game closes
	next._save_outbox()
	var saved: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(Glitchless.OUTBOX_PATH))
	_check("its start is saved again beside the rest", saved.get("starts", []).size() == 1 and saved.starts[0].event.session_type == "synthetic")
	next.free()
	var third := _game()
	var b0: Dictionary = third._outbox[0]
	_check("the launch after sends it first again, continued, at the head of what's left", b0.events[0].type == "session_start" and b0.events[0].get("continued") == true and b0.events[0].session_type == "synthetic" and b0.events.any(func(e: Dictionary) -> bool: return e.type == "custom"))
	_check("…under a third ID", third._outbox.size() == 1 and b0.sid != second_sid)
	third._outbox.clear()  # the server took it all
	third._save_outbox()
	_check("once it has all gone, the outbox and the start it kept go too", not FileAccess.file_exists(Glitchless.OUTBOX_PATH) and third._starts.is_empty())
	third.free()


# Nothing went out: the saved batches have the session_start already, so none is added.
func _nothing_sent() -> void:
	_clean()
	var g := _game()
	g.level_start("orbit_1")
	g._frame(16.7)
	g.flush()
	g.free()
	var next := _game()
	var starts: Array = []
	for b: Dictionary in next._outbox:
		starts.append_array(b.events.filter(func(e: Dictionary) -> bool: return e.type == "session_start"))
	_check("a session saved whole keeps its one session_start, not continued", starts.size() == 1 and not starts[0].has("continued"))
	next.free()


# Install mode saves the session ID, so the rest keeps its session: no start is saved or added.
func _install_mode() -> void:
	_clean()
	var g := _game({"privacy": "install"})
	g.flush()
	g._outbox.pop_front()
	g.track("pickup", "coin")
	g.flush()
	var saved: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(Glitchless.OUTBOX_PATH))
	_check("install mode saves the session ID and no starts", saved.batches[0].has("sid") and not saved.has("starts"))
	g.free()
	var next := _game({"privacy": "install"})
	_check("…and its rest goes under the same session, with nothing added", next._outbox.size() == 1 and next._outbox[0].sid == saved.batches[0].sid)
	next.free()


# In the tree, as a game has it: a save hands the file to a worker thread and the frame goes on. One write at a
# time, the newest text waiting for it; turning Glitchless off waits for a write on its way, so it can't put the file
# back. A batch's events are turned into JSON once, and its body and saved form both carry them.
func _on_a_worker() -> void:
	_clean()
	await process_frame
	var g: Node = Glitchless.new()
	root.add_child(g)  # _ready() runs, as for the autoload
	g._retry_at = 1 << 62
	g.init("starlift", "1.1.3", "prod", "http://127.0.0.1:9", {"network": false, "enabled": true})
	g._next_flush = 1 << 62
	g.track("pickup", "coin")
	g.flush()
	_check("worker: a flush hands the write to a worker and returns", g._writing >= 0)
	g.track("pickup", "gem")
	g.flush()
	_check("worker: a save while one is on its way waits, as the newest text", g._write_next is String and g._write_next.contains("gem"))
	for i in 60:
		await process_frame
		if g._writing < 0 and g._write_next == null:
			break
	var saved: Variant = JSON.parse_string(FileAccess.get_file_as_string(Glitchless.OUTBOX_PATH))
	var bids: Array = g._outbox.map(func(b: Dictionary) -> String: return b.bid)
	_check("worker: the next frames write the newest text, every batch in it", saved is Dictionary and saved.batches.map(func(b: Dictionary) -> String: return b.bid) == bids, str(saved))
	_check("worker: each batch saved with all its events", saved is Dictionary and saved.batches.size() == g._outbox.size() and range(bids.size()).all(func(i: int) -> bool: return saved.batches[i].events.size() == g._outbox[i].events.size()))
	var b: Dictionary = g._outbox.back()
	var body: Variant = JSON.parse_string(g._body(b))
	_check("worker: a batch's body has its events, from the JSON made once", b.has("events_json") and body is Dictionary and body.batch_id == b.bid and body.events.size() == b.events.size() and body.events.back().get("name") == "pickup")
	g.track("pickup", "key")
	g.flush()
	_check("worker: another flush, another write on its way", g._writing >= 0)
	g.set_enabled(false)
	_check("worker: turning it off waits for that write, then removes the file", g._writing < 0 and not FileAccess.file_exists(Glitchless.OUTBOX_PATH))
	for i in 5:
		await process_frame
	_check("worker: and nothing puts it back", not FileAccess.file_exists(Glitchless.OUTBOX_PATH))
	g.queue_free()
	await process_frame


# A full outbox from an earlier launch (offline for a long time: 4,000 events, about 900 KB). Making its batches into
# text again took about 25 ms of the first save's frame on a fast laptop, over 100 ms on a slow one (agents'
# feedback, December 2026). A worker makes it now: the save waits for it, every batch still in it.
func _loaded_on_a_worker() -> void:
	_clean()
	_write_full_outbox()
	await process_frame
	var g: Node = Glitchless.new()
	root.add_child(g)
	g._retry_at = 1 << 62
	g.init("starlift", "1.1.3", "prod", "http://127.0.0.1:9", {"network": false, "enabled": true})
	g._next_flush = 1 << 62
	_check("loaded: the earlier launch's batches are back, their text made on a worker", g._outbox.size() == 40 and g._caching >= 0)
	var t := Time.get_ticks_usec()
	g._save_outbox()
	var took := (Time.get_ticks_usec() - t) / 1000.0
	_check("loaded: a save meanwhile waits for it, taking no time on the frame", took < 3.0 and g._save_after_cache, "%.2f ms" % took)
	for i in 120:
		await process_frame
		if g._caching < 0 and g._writing < 0 and g._write_next == null:
			break
	_check("loaded: then every batch has its text", g._outbox.all(func(b: Dictionary) -> bool: return b.has("events_json")))
	var saved: Variant = JSON.parse_string(FileAccess.get_file_as_string(Glitchless.OUTBOX_PATH))
	_check("loaded: and the save it waited for is written, every batch and event in it", saved is Dictionary and saved.batches.size() == 40 and saved.batches.all(func(b: Dictionary) -> bool: return b.events.size() == 100))
	g.queue_free()
	await process_frame

	# Closing while the text is on its way: the last save waits for it, and has everything.
	_write_full_outbox()
	var h: Node = Glitchless.new()
	root.add_child(h)
	h._retry_at = 1 << 62
	h.init("starlift", "1.1.3", "prod", "http://127.0.0.1:9", {"network": false, "enabled": true})
	h._next_flush = 1 << 62
	h.track("pickup", "coin")
	h._shutdown("quit")
	saved = JSON.parse_string(FileAccess.get_file_as_string(Glitchless.OUTBOX_PATH))
	var text := FileAccess.get_file_as_string(Glitchless.OUTBOX_PATH)
	_check("loaded: a quit meanwhile saves every batch it holds, the new one too (the oldest goes, over 4,000 events)", h._caching < 0 and saved is Dictionary and saved.batches.size() == h._outbox.size() and text.contains("\"pickup\"") and text.contains("\"session_end\""), str([h._caching, h._outbox.size(), saved.batches.size() if saved is Dictionary else saved]))
	h.queue_free()
	await process_frame


# A proxy as HTTPS_PROXY names it, for an agent's run in a sandbox (agents' feedback, December 2026): only what Godot
# can use is used, and anything else sends direct, as before.
func _proxy_addresses() -> void:
	var cases := {
		"http://proxy.internal:3128": {"host": "proxy.internal", "port": 3128},
		"HTTP://proxy.internal:3128/": {"host": "proxy.internal", "port": 3128},
		"proxy.internal:3128": {"host": "proxy.internal", "port": 3128},
		"proxy.internal": {"host": "proxy.internal", "port": 1080},
		"http://[::1]:3128": {"host": "::1", "port": 3128},
		"http://[fd00::5]": {"host": "fd00::5", "port": 1080},
	}
	for value: String in cases:
		var got := Glitchless._proxy_address(value)
		_check("proxy: %s is used" % value, got == cases[value], str(got))
	for value: String in ["socks5://proxy:1080", "https://proxy:3128", "http://user:secret@proxy:3128", "user:secret@http://proxy:3128", "proxy:", "proxy:0", "proxy:+3128", "proxy:70000", "fd00::5:3128", "http://[::1", ""]:
		var got := Glitchless._proxy_address(value)
		_check("proxy: %s sends direct, saying why without the address" % value, got.has("why") and not str(got).contains("secret") and not str(got).contains("proxy:"), str(got))
	_check("proxy: NO_PROXY matches a name and what's under it, an IPv6 address, *, and ignores ports", Glitchless._no_proxy("api.glitchless.gg", "localhost, .glitchless.gg:443") and Glitchless._no_proxy("[fd00::5]", "fd00::5") and Glitchless._no_proxy("[fd00::5]", "[fd00::5]:443") and Glitchless._no_proxy("x.test", "*") and not Glitchless._no_proxy("glitchless.gg.evil.test", "glitchless.gg"))


func _write_full_outbox() -> void:
	var now := Glitchless._now()
	var batches := []
	for b in 40:
		var ev := []
		for i in 100:
			ev.append({"type": "frame_window", "ts": now - 1000 * (b * 100 + i), "level": "menu", "n": 300, "p50": 16.6, "p95": 18.2, "p99": 21.3, "max": 24.0, "hitches": 0})
		batches.append({"bid": "b_%014d" % b, "service": "starlift", "env": "prod", "version": "1.1.3", "group": str(now - 3600000), "events": ev})
	DirAccess.make_dir_recursive_absolute(Glitchless.SAVE_DIR)
	var f := FileAccess.open(Glitchless.OUTBOX_PATH, FileAccess.WRITE)
	f.store_string(JSON.stringify({"v": 1, "batches": batches}))
	f.close()


# The autoload's script, out of the tree, as _ready() leaves it. It has no
# HTTPRequest, so nothing is sent.
func _game(opts: Dictionary = {}) -> Node:
	for p in Glitchless._running_files(true):
		DirAccess.remove_absolute(p)  # the launch before closed as it should (crashes: crash_test.gd)
	var g: Node = Glitchless.new()
	g._win = g._new_window()
	g._ring.resize(Glitchless.RING_SIZE)
	g._logger = ErrorLogger.new()
	g._retry_at = 1 << 62
	var o := {"network": false, "enabled": true}
	o.merge(opts, true)
	g.init("starlift", "1.1.3", "prod", "http://127.0.0.1:9", o)
	g._started_at = Glitchless._now()  # as _ready() starts the session in a game
	return g


func _clean() -> void:
	for p: String in [Glitchless.ENABLED_PATH, Glitchless.OUTBOX_PATH, Glitchless.SERVER_OUTBOX_PATH, Glitchless.PLAYER_PATH, Glitchless.LAUNCHED_PATH] + Glitchless._running_files(true):
		if FileAccess.file_exists(p):
			DirAccess.remove_absolute(p)


func _check(name: String, ok: bool, detail: String = "") -> void:
	print("%s %s" % ["ok" if ok else "FAIL", name])
	if not ok:
		_failed += 1
		if detail != "":
			print("    ", detail)
