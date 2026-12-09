extends RefCounted
## What Glitchless says about the device in session_start.
##
## Anonymous mode sends only coarse facts that many thousands of phones share:
## the OS name, a low / mid / high tier, the renderer, the screen size and
## refresh rate. Full mode adds the model, OS version, GPU name, core count and
## memory. PRIVACY.md beside this file lists every field; keep the two in step.
## A web export describes the device as the browser SDK does (web_info).

# Fields that are a number or null (JSON's "not measured") are written `value if known else null`: Godot warns that
# the two branches differ in type, which is the point, so that warning is off for this file.
@warning_ignore_start("incompatible_ternary")

const WebPage := preload("web_page.gd")


static func info(full: bool) -> Dictionary:
	if WebPage.in_page():
		return web_info(full, WebPage.facts())
	var os_name := OS.get_name()
	var mobile := OS.has_feature("mobile")
	var cores := OS.get_processor_count()
	var mem := float(OS.get_memory_info().get("physical", -1))
	var mem_gb := mem / 1073741824.0 if mem > 0 else -1.0
	var adapter := RenderingServer.get_video_adapter_name()
	var tier := device_tier(cores, mem_gb)
	var deck := steam_deck()
	var d := {
		"browser": "Godot",  # the runtime, in the field the dashboard groups by
		"browser_version": "%d.%d.%d" % [Engine.get_version_info().major, Engine.get_version_info().minor, Engine.get_version_info().patch],
		"os": "SteamOS" if steam_os() else os_name,
		"mobile": mobile,
		"device_tier": tier,
		# Every phone GPU is "low" next to a desktop one, so on phones the GPU tier is the device tier. A Steam
		# Deck's is "low" too, as the Unreal plugin has it.
		"gpu_tier": tier if mobile else "low" if deck else gpu_tier(adapter),
		"renderer": RenderingServer.get_current_rendering_method(),
		"driver": RenderingServer.get_current_rendering_driver_name(),
		"screen": screen_size(),
		"dpr": snappedf(DisplayServer.screen_get_scale(), 0.01),
		"refresh_hz": refresh_rate(),
		"steam_deck": deck,
	}
	var where := distribution()
	if where != "":
		d["distribution"] = where
	if full:
		d["model"] = OS.get_model_name()
		d["os_version"] = OS.get_version()
		d["gpu"] = adapter
		d["gpu_vendor"] = RenderingServer.get_video_adapter_vendor()
		d["cores"] = cores
		d["memory_gb"] = roundi(mem_gb) if mem_gb > 0 else null
	return d


## A web export's device, from its page (web_page.gd), in the browser SDK's
## words: the browser and its major version, the OS and whether it is a phone
## from the user agent, the page's pixel ratio and screen in CSS pixels, and the
## GPU tier from the GPU the page names (Godot's own name for it is "WebKit
## WebGL"). The tier comes from the cores and the memory the browser gives
## (Chromium only: elsewhere it is unknown), not Godot's core count, which stops
## at 2 on the web. Godot's renderer and driver stay.
static func web_info(full: bool, page: Dictionary) -> Dictionary:
	var p := WebPage.device(page)
	var cores: int = p.cores if p.cores != null else OS.get_processor_count()
	var d := {
		"browser": p.browser,
		"browser_version": p.browser_version,
		"os": p.os,
		"mobile": p.mobile,
		"device_tier": device_tier(cores, float(p.memory_gb) if p.memory_gb != null else -1.0),
		"gpu_tier": "low" if p.steam_deck else gpu_tier(p.gpu, p.mobile),
		"renderer": RenderingServer.get_current_rendering_method(),
		"driver": RenderingServer.get_current_rendering_driver_name(),
		"screen": p.screen,
		"dpr": p.dpr,
		"refresh_hz": refresh_rate(),
		"steam_deck": p.steam_deck,
	}
	if full:
		d["model"] = null  # the browser doesn't say
		d["os_version"] = null
		d["gpu"] = p.gpu
		d["gpu_vendor"] = p.gpu_vendor
		d["cores"] = cores
		d["memory_gb"] = p.memory_gb
	return d


## A dedicated server's own machine, for session_start's server.host (SPEC §5,
## server mode): its OS, cores and memory, never its address or host name.
static func server_host() -> Dictionary:
	var mem := float(OS.get_memory_info().get("physical", -1))
	return {"os": OS.get_name(), "cores": OS.get_processor_count(), "memory_gb": roundi(mem / 1073741824.0) if mem > 0 else null}


## This process's resident memory (mem_mb) and the CPU seconds it has used
## (cpu_s), for server windows: from /proc/self on Linux, where dedicated
## servers run. Elsewhere only mem_mb, from the engine's static memory, which
## debug builds alone count.
static func process_usage() -> Dictionary:
	if OS.get_name() == "Linux":
		return parse_proc(_read_small("/proc/self/status"), _read_small("/proc/self/stat"))
	var static_mem := OS.get_static_memory_usage()
	return {"mem_mb": snappedf(static_mem / 1048576.0, 0.1)} if static_mem > 0 else {}


## VmRSS from /proc/self/status, and utime plus stime from /proc/self/stat
## (fields 14 and 15, in clock ticks of 1/100 s), counted after the ")" that
## ends the process name, since the name itself can hold spaces.
static func parse_proc(status: String, stat: String) -> Dictionary:
	var out := {}
	for line in status.split("\n"):
		if line.begins_with("VmRSS:"):
			out.mem_mb = snappedf(float(line.substr(6).strip_edges().split(" ")[0]) / 1024.0, 0.1)
	var close := stat.rfind(")")
	if close > 0:
		var fields := stat.substr(close + 1).strip_edges().split(" ")
		if fields.size() > 12:
			out.cpu_s = (float(fields[11]) + float(fields[12])) / 100.0
	return out


static var _facts: Variant = null  # read once a launch


static func steam_deck() -> bool:
	return is_steam_deck(_steam_deck_facts())


## A Deck running SteamOS, or one Steam started (a Windows build under Proton
## runs on SteamOS too): "SteamOS" in place of Linux or Windows, as Unreal says.
static func steam_os() -> bool:
	return is_steam_os(_steam_deck_facts())


static func is_steam_os(facts: Dictionary) -> bool:
	return is_steam_deck(facts) and (_os_release_id(str(facts.get("os_release", ""))) == "steamos" or str(facts.get("env", "")) != "")


static func _steam_deck_facts() -> Dictionary:
	if _facts == null:
		_facts = steam_deck_facts()
	return _facts


## What says a game runs on a Steam Deck: Steam's SteamDeck=1, the board's
## maker and name, and the OS. A Linux build reads /sys and /etc; a Windows
## build under Proton reads the same files through Wine's Z: drive.
static func steam_deck_facts() -> Dictionary:
	var root := "Z:" if OS.get_name() == "Windows" else ""
	if OS.get_name() not in ["Linux", "Windows", "FreeBSD"]:
		return {"env": OS.get_environment("SteamDeck")}
	return {
		"env": OS.get_environment("SteamDeck"),
		"board_vendor": _read_small(root + "/sys/class/dmi/id/board_vendor"),
		"board_name": _read_small(root + "/sys/class/dmi/id/board_name"),
		"os_release": _read_small(root + "/etc/os-release"),
	}


## A Steam Deck: Steam says so (SteamDeck=1, under Steam and Proton), the board
## is Valve's Jupiter (LCD) or Galileo (OLED), or the OS is SteamOS
## (ID=steamos in os-release). The same rule as the browser SDK's, Unity's and
## Unreal's.
static func is_steam_deck(facts: Dictionary) -> bool:
	if str(facts.get("env", "")).strip_edges() == "1":
		return true
	var vendor := str(facts.get("board_vendor", "")).strip_edges().to_lower()
	var board := str(facts.get("board_name", "")).strip_edges().to_lower()
	if vendor == "valve" and board in ["jupiter", "galileo"]:
		return true
	return _os_release_id(str(facts.get("os_release", ""))) == "steamos"


static func _os_release_id(os_release: String) -> String:
	for line in os_release.split("\n"):
		if line.strip_edges().begins_with("ID="):
			return line.strip_edges().substr(3).trim_prefix("\"").trim_suffix("\"").to_lower()
	return ""


static func _read_small(path: String) -> String:
	if not FileAccess.file_exists(path):
		return ""
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		return ""
	var out := ""
	while not f.eof_reached() and out.length() < 4096:
		out += f.get_line() + "\n"
	return out


## low / mid / high from cores and memory: coarse enough that it cannot tell
## one phone from another of its kind.
static func device_tier(cores: int, mem_gb: float) -> String:
	if mem_gb <= 0:
		return "unknown"
	if mem_gb < 3.0 or cores <= 4:
		return "low"
	if mem_gb >= 6.0 and cores >= 6:
		return "high"
	return "mid"


## Names that name no GPU (the browser SDK's GENERIC_GPUS): Safari's "Apple
## GPU", which every browser on an iPhone or iPad gives too, and Safari on a Mac
## can, Apple silicon included; "WebKit WebGL", Godot's own adapter name on the web; and
## Firefox's "Mozilla".
const GENERIC_GPUS := ["apple gpu", "webkit webgl", "mozilla"]


## The browser SDK's GPU tiers (packages/sdk/src/device.js classifyGpu), for
## desktops and web exports. A name that names no GPU is unknown, so a Mac in
## Safari is never called low; on a phone (`mobile`) it is low, as every phone
## GPU the name tells is.
static func gpu_tier(name: String, mobile := false) -> String:
	var s := name.to_lower().strip_edges()
	if s in GENERIC_GPUS:
		return "low" if mobile else "unknown"
	if _has(s, "swiftshader|llvmpipe|software|basic render"):
		return "software"
	if _has(s, "apple m\\d+ (pro|max|ultra)|rtx|radeon rx|radeon pro|quadro|geforce gtx 1[06-9]|arc a7"):
		return "high"
	if _has(s, "adreno|mali|powervr|apple a\\d+"):
		return "low"
	if _has(s, "intel.*(hd|uhd) graphics|intel\\(r\\) (hd|uhd)"):
		return "low"
	if _has(s, "apple m\\d+|iris|arc|radeon|geforce|nvidia"):
		return "mid"
	return "unknown"


## The screen the game is on, in pixels. On the iPhone Duo this changes as the
## phone opens and closes, which is how fold state shows up.
static func screen_size() -> Array:
	var screen := DisplayServer.window_get_current_screen()
	var size := DisplayServer.screen_get_size(screen)
	return [size.x, size.y]


static func window_size() -> Array:
	var size := DisplayServer.window_get_size()
	return [size.x, size.y]


## The screen's refresh rate as the OS reports it: the panel's highest, not the
## rate the game runs at (some 60 Hz iPhones report 120; a ProMotion iPhone in
## Low Power Mode runs at 60). frame_window.hz is the rate measured from frames.
static func refresh_rate() -> Variant:
	var hz := DisplayServer.screen_get_refresh_rate(DisplayServer.window_get_current_screen())
	return roundi(hz) if hz > 0 else null


## Google Play's pre-launch report runs each new build on Google's own phones.
## Those runs are bots, so their sessions are synthetic. Two things tell them:
## Firebase Test Lab's system setting firebase.test.lab is "true", or the GPU
## draws in software. Google names the setting for pre-launch runs, but
## Starlift's (1.1.1, October 2026) came without it, though reading it works:
## they were virtual phones with no Vulkan, drawing through SwiftShader. No phone
## a player holds draws in software; an emulator on the computer's GPU does not
## count. The setting is only read here, never sent.
static func store_test_device() -> bool:
	if OS.get_name() != "Android":
		return false
	return is_store_test_device("Android", _test_lab_setting(), RenderingServer.get_video_adapter_name())


static func is_store_test_device(os_name: String, setting: Variant, adapter: String) -> bool:
	return os_name == "Android" and (is_test_lab(setting) or gpu_tier(adapter) == "software")


static func is_test_lab(setting: Variant) -> bool:
	return setting != null and str(setting).strip_edges() == "true"


## Read through the AndroidRuntime singleton (Godot 4.4 and later), so no Android
## plugin is needed.
static func _test_lab_setting() -> Variant:
	if OS.get_name() != "Android" or not Engine.has_singleton("AndroidRuntime"):
		return null
	var runtime: Variant = Engine.get_singleton("AndroidRuntime")
	var context: Variant = runtime.getApplicationContext()
	var settings: Variant = JavaClassWrapper.wrap("android.provider.Settings$System")
	if context == null or settings == null:
		return null
	return settings.getString(context.getContentResolver(), "firebase.test.lab")


static var _distribution: Variant = null  # read once a launch


## Where a phone build was installed from, or "" when it can't tell and on every
## other OS. On iOS (ios_distribution): "app_store", "testflight" (TestFlight,
## and App Review, which installs the same way) or "development" (from Xcode, an
## ad hoc or enterprise profile, or the Simulator), from files the app can
## already see. On Android (android_distribution): "google_play", "store"
## (another app store), "sideloaded" or "development" (a debug build), from
## whether it's a debug build and which app installed it. No plugin is needed
## either way; only the answer is sent, never a path or a package name.
static func distribution() -> String:
	if _distribution == null:
		if OS.get_name() == "iOS":
			_distribution = ios_distribution(_ios_install_facts())
		elif OS.get_name() == "Android":
			_distribution = android_distribution(OS.is_debug_build(), _android_installer())
		else:
			_distribution = ""
	return _distribution


## TestFlight and development installs buy in the store's sandbox (Apple's is
## free; on Android, a debug build's are test purchases): their purchases aren't
## revenue. A sideloaded build's are left as the game sends them.
static func is_sandbox(where: String) -> bool:
	return where == "testflight" or where == "development"


## TestFlight, development and sideloaded installs are a developer's or a
## tester's, so their sessions are testers', not players'. A build from any
## store is a player's.
static func is_test_install(where: String) -> bool:
	return where == "testflight" or where == "development" or where == "sideloaded"


## The rule, from what the files say (SPEC §4b). Apple writes an App Store
## receipt, StoreKit/receipt in the app's data container, with every App Store
## install; a TestFlight install has none until a sandbox purchase writes
## StoreKit/sandboxReceipt; a build signed for development carries its profile,
## embedded.mobileprovision, in the bundle. So no receipt on an iPhone or iPad
## is TestFlight; on a Mac (an iPad app there) it says nothing.
static func ios_distribution(facts: Dictionary) -> String:
	var home := str(facts.get("home", ""))
	if facts.get("receipt", false):
		return "app_store"
	if facts.get("provisioned", false) or home.contains("/CoreSimulator/"):
		return "development"
	if facts.get("sandbox_receipt", false):
		return "testflight"
	if home.begins_with("/var/mobile/Containers/Data/Application/") or home.begins_with("/private/var/mobile/Containers/Data/Application/"):
		return "testflight"
	return ""


static func _ios_install_facts() -> Dictionary:
	# The data container: $HOME on iOS, and user:// is its Documents folder.
	var home := OS.get_environment("HOME")
	if home == "":
		home = OS.get_user_data_dir().get_base_dir()
	var bundle := OS.get_executable_path().get_base_dir()
	return {
		"home": home,
		"receipt": FileAccess.file_exists(home + "/StoreKit/receipt") or FileAccess.file_exists(bundle + "/StoreKit/receipt"),
		"sandbox_receipt": FileAccess.file_exists(home + "/StoreKit/sandboxReceipt") or FileAccess.file_exists(bundle + "/StoreKit/sandboxReceipt"),
		"provisioned": FileAccess.file_exists(bundle + "/embedded.mobileprovision"),
	}


## Google Play, and the package it installs as on some older phones.
const GOOGLE_PLAY := ["com.android.vending", "com.google.android.feedback"]
## Installers that put a build on a phone outside any store: adb (Godot's
## one-click deploy and Android Studio use it), the system installer when an APK
## file is tapped, Files by Google, and Firebase App Distribution.
const SIDELOAD_INSTALLERS := ["com.android.shell", "com.android.packageinstaller", "com.google.android.packageinstaller", "com.google.android.apps.nbu.files", "dev.firebase.appdistribution"]


## The rule on Android (SPEC §4b): a debug build is a development build whatever
## installed it; Google Play's installer is Google Play; no installer recorded,
## or one of the sideload installers above, is sideloaded; any other installer
## is another app store (Amazon Appstore, Galaxy Store, AppGallery), whose
## players stay players. null, when the installer couldn't be read (Godot before
## 4.4), says nothing.
static func android_distribution(debug: bool, installer: Variant) -> String:
	if debug:
		return "development"
	if installer == null:
		return ""
	var by := str(installer).strip_edges()
	if by in GOOGLE_PLAY:
		return "google_play"
	if by == "" or by in SIDELOAD_INSTALLERS:
		return "sideloaded"
	return "store"


## The package that installed this build, from the package manager, through the
## AndroidRuntime singleton (Godot 4.4 and later) as _test_lab_setting() reads;
## "" when none was recorded, null when it can't be read. Only read here: what
## leaves the device is android_distribution's answer.
static func _android_installer() -> Variant:
	if OS.get_name() != "Android" or not Engine.has_singleton("AndroidRuntime"):
		return null
	var runtime: Variant = Engine.get_singleton("AndroidRuntime")
	var context: Variant = runtime.getApplicationContext()
	if context == null:
		return null
	var packages: Variant = context.getPackageManager()
	if packages == null:
		return null
	var installer: Variant = packages.getInstallerPackageName(context.getPackageName())
	return "" if installer == null else str(installer)


static func _has(s: String, pattern: String) -> bool:
	var re := RegEx.create_from_string(pattern)
	return re.search(s) != null
