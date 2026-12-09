// Device + GPU fingerprinting. Game perf is dominated by the GPU, so "Chrome on macOS"
// is not a useful segment — "Intel UHD 620" vs "Apple M3 Pro" is.

// Anonymous (and install) mode: what's common to many players. No GPU model string, core count or memory size.
export function anonymizeDevice(device) {
  if (!device) return null;
  const major = device.browser_version ? String(device.browser_version).split('.')[0] : null;
  return { browser: device.browser, browser_version: major, os: device.os, mobile: device.mobile, gpu_tier: device.gpu_tier, webgl: device.webgl, screen: device.screen, dpr: device.dpr, ...(device.steam_deck ? { steam_deck: true } : {}) };
}

// A Steam Deck, as far as a browser can tell: a user agent that names it, or the GPU, AMD's Van Gogh APU, which was
// made for the Deck ("AMD Custom GPU 0405" in the LCD model, "0932" in the OLED; Chrome adds "vangogh"). Browsers
// that hide the GPU (Firefox, Safari) say nothing, and then neither does this: false means "not known to be one".
export function isSteamDeck({ userAgent = '', gpu = '' } = {}) {
  return /steam ?deck/i.test(userAgent) || /\bvangogh\b|custom gpu 0(405|932)\b/i.test(gpu);
}

export function collectDevice(gl) {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const { browser, browserVersion, os, mobile } = parseUserAgent(nav);
  const gpu = gl ? readGpu(gl) : probeGpu();
  const deck = isSteamDeck({ userAgent: nav.userAgent, gpu: gpu.renderer });
  return {
    browser,
    browser_version: browserVersion,
    os,
    mobile,
    gpu: gpu.renderer,
    gpu_vendor: gpu.vendor,
    gpu_tier: deck ? 'low' : classifyGpu(gpu.renderer, mobile), // a Deck is "low", as the engine SDKs have it
    webgl: gpu.webgl,
    cores: nav.hardwareConcurrency || null,
    memory_gb: nav.deviceMemory || null,
    screen: typeof screen !== 'undefined' ? [screen.width, screen.height] : null,
    dpr: typeof devicePixelRatio !== 'undefined' ? round2(devicePixelRatio) : 1,
    ...(deck ? { steam_deck: true } : {}),
  };
}

// Each browser's own token and its major version, the first rule that matches winning. Order, not position in the
// string, decides: Edge and Opera also say Chrome/ (and before their own token), and every browser on iOS also says
// Safari/. Edge on Android (EdgA) and iOS (EdgiOS) is Edge, Firefox on iOS (FxiOS) is Firefox, Chrome on iOS (CriOS)
// is Chrome. Other Chromium browsers (Samsung Internet, Brave, Vivaldi) and Android's web view are Chrome with
// Chromium's version. No word boundaries: headless Chrome says HeadlessChrome/.
const BROWSERS = [
  [/Edg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
  [/OPR\/(\d+)/, 'Opera'],
  [/(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
  [/(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
  [/Version\/(\d+)/, 'Safari'],
  [/Safari\/(\d+)/, 'Safari'],
];

// The browser, its major version, the OS and whether it is a phone. Exported for the Unity SDK's parity fixture
// (unity/test/make-fixtures.mjs) and the Godot SDK's parity test (godot/test/web.mjs): their web builds read their
// page the same way.
export function parseUserAgent(nav) {
  const ua = nav.userAgent || '';
  const uad = nav.userAgentData;
  let browser = 'Other';
  let browserVersion = '';
  for (const [re, name] of BROWSERS) {
    const m = ua.match(re);
    if (m) {
      browser = name;
      browserVersion = m[1];
      break;
    }
  }
  let os = 'Other';
  if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/.test(ua)) os = 'macOS';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Linux/.test(ua)) os = 'Linux';
  const mobile = uad ? !!uad.mobile : /Mobi|Android|iPhone|iPad/.test(ua);
  return { browser, browserVersion, os, mobile };
}

function readGpu(gl) {
  let renderer = '';
  let vendor = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    vendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
  } catch {
    // Some privacy modes throw here; tier falls back to "unknown".
  }
  const webgl =
    typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext
      ? 'webgl2'
      : 'webgl1';
  return { renderer: cleanGpu(renderer), vendor: cleanVendor(vendor, renderer), webgl };
}

function probeGpu() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { renderer: 'none', vendor: 'none', webgl: 'none' };
    const info = readGpu(gl);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return info;
  } catch {
    return { renderer: 'unknown', vendor: 'unknown', webgl: 'unknown' };
  }
}

// "ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)" → "Apple M3 Pro". Exported, with
// cleanVendor, for the Godot SDK's parity test (godot/test/web.mjs): a Godot web export reads its page the same way.
export function cleanGpu(s) {
  if (!s) return 'unknown';
  const angle = s.match(/ANGLE \((.+)\)/);
  if (angle) {
    const parts = angle[1].split(',').map((p) => p.trim());
    let name = parts[1] || parts[0];
    name = name.replace(/^ANGLE Metal Renderer:\s*/, '');
    name = name.replace(/\s*Direct3D.*$/, '').replace(/\s*\(0x[0-9A-Fa-f]+\)/g, '');
    name = name.replace(/\s*vs_\d_\d.*$/, '').replace(/\s*OpenGL.*$/, '');
    return name.trim() || s;
  }
  return s.trim();
}

export function cleanVendor(vendor, renderer) {
  const s = `${vendor} ${renderer}`.toLowerCase();
  if (s.includes('apple')) return 'Apple';
  if (s.includes('nvidia') || s.includes('geforce')) return 'NVIDIA';
  if (s.includes('amd') || s.includes('radeon')) return 'AMD';
  if (s.includes('intel')) return 'Intel';
  if (s.includes('qualcomm') || s.includes('adreno')) return 'Qualcomm';
  if (s.includes('arm') || s.includes('mali')) return 'ARM';
  if (s.includes('swiftshader') || s.includes('google')) return 'Google (software)';
  return vendor || 'unknown';
}

// Names that name no GPU: Safari's "Apple GPU" (every browser on an iPhone or iPad gives it too, and Safari on a Mac
// can, Apple silicon included), "WebKit WebGL" (a page's renderer without the unmasked one, and Godot's own name for it on the
// web) and Firefox's "Mozilla" (resistFingerprinting, Tor). Exported for the engine SDKs' parity fixtures.
export const GENERIC_GPUS = ['apple gpu', 'webkit webgl', 'mozilla'];

// low / mid / high / software / unknown from the GPU's name. A name that names no GPU is unknown, so a Mac in Safari
// is never called low; on a phone (`mobile`) it is low, as every phone GPU the name tells (Adreno, Mali, PowerVR,
// Apple A-series) is next to a desktop one. Every engine SDK has a copy (godot/addons/glitchless/device.gd,
// unity DeviceInfo.cs, unreal GlitchlessText.cpp, gamemaker __glitchless_device.gml): keep them in step.
export function classifyGpu(name = '', mobile = false) {
  const s = name.toLowerCase().trim();
  if (GENERIC_GPUS.includes(s)) return mobile ? 'low' : 'unknown';
  if (/swiftshader|llvmpipe|software|basic render/.test(s)) return 'software';
  if (/apple m\d+ (pro|max|ultra)|rtx|radeon rx|radeon pro|quadro|geforce gtx 1[06-9]|arc a7/.test(s))
    return 'high';
  if (/adreno|mali|powervr|apple a\d+/.test(s)) return 'low';
  if (/intel.*(hd|uhd) graphics|intel\(r\) (hd|uhd)/.test(s)) return 'low';
  if (/apple m\d+|iris|arc|radeon|geforce|nvidia/.test(s)) return 'mid';
  return 'unknown';
}

function round2(v) {
  return Math.round(v * 100) / 100;
}
