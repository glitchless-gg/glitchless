using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using UnityEngine;
using UnityEngine.Rendering;

namespace GlitchlessSdk
{
    /// <summary>
    /// What Glitchless says about the device in session_start.
    ///
    /// Anonymous mode sends only coarse facts that many thousands of devices share: the OS name, a
    /// low / mid / high tier, the render pipeline and graphics API, the screen size and refresh rate.
    /// Every mode says whether it is a Steam Deck (steam_deck), and a Deck on SteamOS is os "SteamOS".
    /// Full mode adds the model, OS version, GPU name, core count and memory. Never sent in either mode:
    /// SystemInfo.deviceUniqueIdentifier and SystemInfo.deviceName (often the owner's name).
    /// In a WebGL build the page says the browser, OS, whether it is a phone, the pixel ratio and the screen
    /// (WebPage), in the browser SDK's words. PRIVACY.md lists every field; keep the two in step.
    /// </summary>
    public static class DeviceInfo
    {
        public static Dictionary<string, object> Collect(bool full) => Collect(full, WebPage.Read());

        /// <summary>The device with what a WebGL build's page said (WebPage.Read; null anywhere else).</summary>
        public static Dictionary<string, object> Collect(bool full, WebPage.Facts page)
        {
            var mobile = page?.Mobile ?? Application.isMobilePlatform;
            var cores = SystemInfo.processorCount;
            var memGb = SystemInfo.systemMemorySize > 0 ? SystemInfo.systemMemorySize / 1024.0 : -1;
            var tier = DeviceTier(cores, memGb);
            var deck = page?.SteamDeck ?? SteamDeck;
            var d = new Dictionary<string, object>
            {
                // The runtime, in the field the dashboard groups by; in a WebGL build, the browser the page runs in, its
                // major version and the OS under it, as the browser SDK names them (the Unity version goes in
                // session_start.engine there).
                ["browser"] = page != null ? page.Browser : "Unity",
                ["browser_version"] = page != null ? page.BrowserVersion : Application.unityVersion,
                ["os"] = page != null ? page.Os : SteamOs ? "SteamOS" : OsName(),
                ["mobile"] = mobile,
                ["device_tier"] = tier,
                // Every phone GPU is "low" next to a desktop one, so on phones the GPU tier is the device tier. A Steam
                // Deck's is "low" too, as the Unreal plugin has it.
                ["gpu_tier"] = mobile ? tier : deck ? "low" : GpuTier(SystemInfo.graphicsDeviceName),
                ["renderer"] = RenderPipeline(),
                ["driver"] = SystemInfo.graphicsDeviceType.ToString(),
                ["screen"] = page?.Screen ?? ScreenSize(), // a page's in CSS pixels, as the browser SDK's
                ["dpr"] = page?.Dpr,
                ["refresh_hz"] = RefreshRate(),
            };
            d["steam_deck"] = deck;
            if (Distribution != "") d["distribution"] = Distribution;
            if (full)
            {
                d["model"] = SystemInfo.deviceModel;
                d["os_version"] = SystemInfo.operatingSystem;
                d["gpu"] = SystemInfo.graphicsDeviceName;
                d["gpu_vendor"] = SystemInfo.graphicsDeviceVendor;
                d["cores"] = cores;
                d["memory_gb"] = memGb > 0 ? (object)Mathf.RoundToInt((float)memGb) : null;
            }
            return d;
        }

        /// <summary>The kind of connection, for net.link: wifi or cellular on a phone, cellular wherever the OS says
        /// so; null where it can't tell (a desktop's local network may be Wi-Fi or a cable) or there is none. Never the
        /// network's name or address.</summary>
        public static string Link() => LinkFor(Application.internetReachability, IsMobile);

        static bool? isMobile; // read once a launch

        /// <summary>A phone or tablet: in a WebGL build, what the page says (WebPage), as device.mobile does.</summary>
        public static bool IsMobile => isMobile ??= WebPage.Read()?.Mobile ?? Application.isMobilePlatform;

        public static string LinkFor(NetworkReachability reach, bool mobile)
        {
            switch (reach)
            {
                case NetworkReachability.ReachableViaCarrierDataNetwork: return "cellular";
                case NetworkReachability.ReachableViaLocalAreaNetwork: return mobile ? "wifi" : null;
                default: return null;
            }
        }

        /// <summary>A game server's machine, for session_start.server.host: its OS, cores and memory. Never its address or
        /// host name.</summary>
        public static Dictionary<string, object> ServerHost() => new Dictionary<string, object>
        {
            ["os"] = SystemInfo.operatingSystem,
            ["cores"] = SystemInfo.processorCount,
            ["memory_gb"] = SystemInfo.systemMemorySize > 0 ? (object)Mathf.RoundToInt(SystemInfo.systemMemorySize / 1024f) : null,
        };

        public static string OsName()
        {
            switch (Application.platform)
            {
                case RuntimePlatform.IPhonePlayer: return "iOS";
                case RuntimePlatform.Android: return "Android";
                case RuntimePlatform.WebGLPlayer: return "Web";
                case RuntimePlatform.OSXPlayer: case RuntimePlatform.OSXEditor: case RuntimePlatform.OSXServer: return "macOS";
                case RuntimePlatform.WindowsPlayer: case RuntimePlatform.WindowsEditor: case RuntimePlatform.WindowsServer: return "Windows";
                case RuntimePlatform.LinuxPlayer: case RuntimePlatform.LinuxEditor: case RuntimePlatform.LinuxServer: return "Linux";
                case RuntimePlatform.tvOS: return "tvOS";
                case RuntimePlatform.PS4: case RuntimePlatform.PS5: return "PlayStation";
                case RuntimePlatform.Switch: return "Switch";
                case RuntimePlatform.GameCoreXboxOne: case RuntimePlatform.GameCoreXboxSeries: return "Xbox";
                default: return SystemInfo.operatingSystemFamily.ToString();
            }
        }

        static (string env, string vendor, string board, string osRelease)? facts; // read once a launch

        static (string env, string vendor, string board, string osRelease) Facts => facts ??= (Environment.GetEnvironmentVariable("SteamDeck"), Dmi("board_vendor"), Dmi("board_name"), Small(Root + "/etc/os-release"));

        public static bool SteamDeck => IsSteamDeck(Facts.env, Facts.vendor, Facts.board, Facts.osRelease);

        /// <summary>A Deck running SteamOS, or one Steam started (a Windows build under Proton runs on SteamOS too): "SteamOS"
        /// in place of Linux or Windows, as the Unreal plugin says.</summary>
        public static bool SteamOs => IsSteamOs(Facts.env, Facts.vendor, Facts.board, Facts.osRelease);

        public static bool IsSteamOs(string env, string boardVendor, string boardName, string osRelease) =>
            IsSteamDeck(env, boardVendor, boardName, osRelease) && (OsReleaseId(osRelease) == "steamos" || !string.IsNullOrEmpty(env));

        /// <summary>A Steam Deck: Steam says so (SteamDeck=1, under Steam and Proton), the board is Valve's Jupiter (LCD)
        /// or Galileo (OLED), or the OS is SteamOS (ID=steamos in os-release). The same rule as the browser SDK's, Godot's
        /// and Unreal's.</summary>
        public static bool IsSteamDeck(string env, string boardVendor, string boardName, string osRelease)
        {
            if ((env ?? "").Trim() == "1") return true;
            var board = (boardName ?? "").Trim().ToLowerInvariant();
            if ((boardVendor ?? "").Trim().ToLowerInvariant() == "valve" && (board == "jupiter" || board == "galileo")) return true;
            return OsReleaseId(osRelease) == "steamos";
        }

        static string OsReleaseId(string osRelease)
        {
            foreach (var raw in (osRelease ?? "").Split('\n'))
            {
                var line = raw.Trim();
                if (line.StartsWith("ID=", StringComparison.Ordinal)) return line.Substring(3).Trim('"').ToLowerInvariant();
            }
            return "";
        }

        // A Linux build reads /sys and /etc; a Windows build under Proton reads the same files through Wine's Z: drive.
        static string Root => Application.platform == RuntimePlatform.WindowsPlayer ? "Z:" : "";

        static string Dmi(string name) => Small(Root + "/sys/class/dmi/id/" + name);

        static string Small(string path)
        {
            var p = Application.platform;
            if (p != RuntimePlatform.LinuxPlayer && p != RuntimePlatform.WindowsPlayer) return null;
            try
            {
                return File.Exists(path) ? File.ReadAllText(path) : null;
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>low / mid / high from cores and memory: coarse enough that it can't tell one device from another of its kind.</summary>
        public static string DeviceTier(int cores, double memGb)
        {
            if (memGb <= 0) return "unknown";
            if (memGb < 3 || cores <= 4) return "low";
            if (memGb >= 6 && cores >= 6) return "high";
            return "mid";
        }

        static readonly (Regex, string)[] Tiers =
        {
            (new Regex("swiftshader|llvmpipe|software|basic render"), "software"),
            (new Regex(@"apple m\d+ (pro|max|ultra)|rtx|radeon rx|radeon pro|quadro|geforce gtx 1[06-9]|arc a7"), "high"),
            (new Regex(@"adreno|mali|powervr|apple a\d+"), "low"),
            (new Regex(@"intel.*(hd|uhd) graphics|intel\(r\) (hd|uhd)"), "low"),
            (new Regex(@"apple m\d+|iris|arc|radeon|geforce|nvidia"), "mid"),
        };

        // Names that name no GPU (the browser SDK's GENERIC_GPUS): Safari's "Apple GPU", which a Mac can give, Apple
        // silicon included, "WebKit WebGL" and Firefox's "Mozilla".
        static readonly string[] GenericGpus = { "apple gpu", "webkit webgl", "mozilla" };

        /// <summary>
        /// The browser SDK's GPU tiers (packages/sdk/src/device.js classifyGpu), for desktops and WebGL builds. A name that
        /// names no GPU is unknown, so a Mac in Safari is never called low; on a phone (mobile) it is low, as every phone
        /// GPU the name tells is.
        /// </summary>
        public static string GpuTier(string name, bool mobile = false)
        {
            var s = (name ?? "").ToLowerInvariant().Trim();
            if (Array.IndexOf(GenericGpus, s) >= 0) return mobile ? "low" : "unknown";
            foreach (var (re, tier) in Tiers)
                if (re.IsMatch(s)) return tier;
            return "unknown";
        }

        public static string RenderPipeline()
        {
            var rp = GraphicsSettings.currentRenderPipeline;
            if (rp == null) return "built-in";
            var type = rp.GetType().Name;
            if (type.Contains("Universal")) return "urp";
            if (type.Contains("HDRender") || type.Contains("HighDefinition")) return "hdrp";
            return type;
        }

        /// <summary>The screen the game is on, in pixels: a folding phone's open and closed states differ.</summary>
        public static int[] ScreenSize()
        {
            var r = Screen.currentResolution;
            return new[] { r.width, r.height };
        }

        public static int[] WindowSize() => new[] { Screen.width, Screen.height };

        /// <summary>The screen's refresh rate as the OS reports it, often the most the panel can do: a 120 Hz phone in Low
        /// Power Mode, or a game capped at 60, still says 120. The rate the game ran at is each frame window's hz.</summary>
        public static object RefreshRate()
        {
            var hz = Screen.currentResolution.refreshRateRatio.value;
            return hz > 0 ? (object)(int)System.Math.Round(hz) : null;
        }

        static string distribution; // read once a launch

        /// <summary>Where an iOS build was installed from: "app_store", "testflight" (TestFlight, and App Review, which
        /// installs the same way), "development" (from Xcode, an ad hoc or enterprise profile, or the Simulator), or ""
        /// when it can't tell and on every other platform. Read from files the app can already see, so no native plugin
        /// is needed; only the answer is sent, never a path.</summary>
        public static string Distribution => distribution ??= Application.platform == RuntimePlatform.IPhonePlayer ? IosInstall() : "";

        /// <summary>TestFlight and development installs buy in Apple's sandbox, for free: their sessions are testers', and
        /// their purchases aren't revenue.</summary>
        public static bool IsSandbox(string where) => where == "testflight" || where == "development";

        /// <summary>The rule, from what the files say (SPEC §4b). Apple writes an App Store receipt, StoreKit/receipt in the
        /// app's data container, with every App Store install; a TestFlight install has none until a sandbox purchase
        /// writes StoreKit/sandboxReceipt; a build signed for development carries its profile, embedded.mobileprovision,
        /// in the bundle. So no receipt on an iPhone or iPad is TestFlight; on a Mac (an iPad app there) it says nothing.
        /// The same rule as Godot's and Unreal's.</summary>
        public static string IosDistribution(string home, bool receipt, bool sandboxReceipt, bool provisioned)
        {
            home = home ?? "";
            if (receipt) return "app_store";
            if (provisioned || home.Contains("/CoreSimulator/")) return "development";
            if (sandboxReceipt) return "testflight";
            if (home.StartsWith("/var/mobile/Containers/Data/Application/", StringComparison.Ordinal) || home.StartsWith("/private/var/mobile/Containers/Data/Application/", StringComparison.Ordinal)) return "testflight";
            return "";
        }

        static string IosInstall()
        {
            try
            {
                // The data container: $HOME on iOS, and persistentDataPath is its Documents folder. dataPath is the
                // bundle's Data folder.
                var home = Environment.GetEnvironmentVariable("HOME");
                if (string.IsNullOrEmpty(home)) home = Path.GetDirectoryName(Application.persistentDataPath);
                var bundle = Path.GetDirectoryName(Application.dataPath);
                bool Has(string name) => File.Exists(Path.Combine(home, "StoreKit", name)) || File.Exists(Path.Combine(bundle, "StoreKit", name));
                return IosDistribution(home, Has("receipt"), Has("sandboxReceipt"), File.Exists(Path.Combine(bundle, "embedded.mobileprovision")));
            }
            catch (Exception)
            {
                return "";
            }
        }

        /// <summary>Google Play's pre-launch report plays each new build on Google's own phones, which are bots: an Android
        /// device is one when its firebase.test.lab setting is "true", or when its GPU draws in software. Google names the
        /// setting for pre-launch runs, but its virtual phones (no Vulkan, SwiftShader's OpenGL) came without it in October
        /// 2026. No phone a player holds draws in software, and an emulator on the computer's GPU doesn't count.</summary>
        public static bool IsStoreTestDevice(bool android, string testLabSetting, string gpuName)
            => android && (testLabSetting == "true" || GpuTier(gpuName) == "software");

        /// <summary>Android's firebase.test.lab system setting: "true" on the Firebase Test Lab devices Google Play's
        /// pre-launch report plays every new build on, so their sessions can be marked synthetic. Read on the device and
        /// never sent. Null anywhere else, and if reading it fails.</summary>
        public static string FirebaseTestLab()
        {
#if UNITY_ANDROID && !UNITY_EDITOR
            try
            {
                using (var player = new AndroidJavaClass("com.unity3d.player.UnityPlayer"))
                using (var activity = player.GetStatic<AndroidJavaObject>("currentActivity"))
                using (var resolver = activity?.Call<AndroidJavaObject>("getContentResolver"))
                using (var settings = new AndroidJavaClass("android.provider.Settings$System"))
                    return resolver == null ? null : settings.CallStatic<string>("getString", resolver, "firebase.test.lab");
            }
            catch (Exception)
            {
                return null;
            }
#else
            return null;
#endif
        }
    }
}
