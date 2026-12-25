// Which Unreal Engine the scripts here build with: UE_ROOT if it's set (the folder with Engine in it), otherwise the
// newest supported engine the Epic Games Launcher installed in its usual folder.
//
// An installed engine comes compiled (it has Engine/Build/InstalledBuild.txt). One built from source doesn't count as
// that: the first build with it can compile the whole engine, so it is used only with UE_ALLOW_SOURCE=1. A web build
// needs one where the installed engine has no Wasm platform.
import fs from 'node:fs';
import path from 'node:path';

export const SUPPORTED = ['5.8', '5.9'];
const LAUNCHER = { win32: 'C:/Program Files/Epic Games', darwin: '/Users/Shared/Epic Games' };

// → { root, version: '5.9', build: '5.9.0-60351404', installed }, or null when there's no engine at `root`
function engineAt(root) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(root, 'Engine/Build/Build.version'), 'utf8'));
    return {
      root,
      version: `${v.MajorVersion}.${v.MinorVersion}`,
      build: `${v.MajorVersion}.${v.MinorVersion}.${v.PatchVersion}-${v.Changelist}`,
      order: [v.MajorVersion, v.MinorVersion, v.PatchVersion, v.Changelist],
      installed: fs.existsSync(path.join(root, 'Engine/Build/InstalledBuild.txt')),
    };
  } catch {
    return null;
  }
}

// The launcher's engines, newest first.
function installedIn(folder) {
  if (!folder || !fs.existsSync(folder)) return [];
  const newest = (a, b) => b.order.map((n, i) => n - a.order[i]).find((d) => d) || 0;
  return fs.readdirSync(folder).map((name) => engineAt(path.join(folder, name))).filter((e) => e?.installed).sort(newest);
}

// Whether an engine can build a game for `target`. An installed one lists its platforms, each with a file that is there
// once that platform is (UnrealBuildTool's InstalledPlatformInfo.cs reads the same lines).
function buildsFor(engine, target) {
  if (!target || !engine.installed) return true;
  const ini = path.join(engine.root, 'Engine/Config/BaseEngine.ini');
  const lines = fs.existsSync(ini) ? fs.readFileSync(ini, 'utf8').split('\n').filter((l) => l.startsWith('+InstalledPlatformConfigurations=')) : [];
  if (!lines.length) return true; // it doesn't say
  return lines.some((l) => {
    if (!l.includes(`PlatformName="${target}"`) || !l.includes('PlatformType="Game"')) return false;
    const file = /RequiredFile="([^"]+)"/.exec(l)?.[1];
    return !file || fs.existsSync(path.join(engine.root, file));
  });
}

// The engine to use, or an error that says what to do.
//   version   the one it must be ('5.9'), rather than any supported one
//   target    a platform it must build games for, as Unreal names it ('Wasm', 'IOS')
//   compiles  false when nothing is built with it, so one built from source will do
export function findEngine({ version, target, compiles = true, env = process.env, platform = process.platform, folder = LAUNCHER[platform] } = {}) {
  const wanted = version ? [version] : SUPPORTED;
  const installed = installedIn(folder).filter((e) => wanted.includes(e.version));
  const best = installed.find((e) => buildsFor(e, target)) || installed[0];
  const named = `Unreal Engine ${wanted.join(' or ')}`;
  let instead = `Install ${named} with the Epic Games Launcher, or set UE_ROOT to one.`;
  if (best) instead = buildsFor(best, target) ? `Unset UE_ROOT to use the installed ${best.version} at ${best.root}.` : `The installed ${best.version} at ${best.root} can't build for ${target}.`;

  let engine = best;
  if (env.UE_ROOT) {
    const root = path.resolve(env.UE_ROOT);
    engine = engineAt(root);
    if (!engine) throw new Error(`UE_ROOT is ${root}, which isn't an Unreal Engine folder (no Engine/Build/Build.version in it). ${instead}`);
    if (version && engine.version !== version) throw new Error(`This needs Unreal Engine ${version}, but UE_ROOT is ${engine.version}, at ${root}. ${instead}`);
    if (compiles && !engine.installed && env.UE_ALLOW_SOURCE !== '1') {
      throw new Error(`UE_ROOT is an Unreal Engine ${engine.version} built from source, at ${root}: a build with it can start by compiling the whole engine. ${instead} To use this one anyway, set UE_ALLOW_SOURCE=1.`);
    }
  }
  if (!engine) {
    throw new Error(`No installed ${named}${folder ? ` in ${folder}` : ''}. Install it with the Epic Games Launcher, or set UE_ROOT to the engine's folder (the one with Engine in it).`);
  }
  if (compiles && !buildsFor(engine, target)) {
    throw new Error(`The installed Unreal Engine ${engine.version} at ${engine.root} can't build for ${target}. Add that platform in the Epic Games Launcher (the engine's Options) if it's offered there, or use an engine built from source: set UE_ROOT to its folder, and UE_ALLOW_SOURCE=1.`);
  }
  return engine;
}

// The same for a script: it says which engine it uses, or why it can't and ends. Call it before takeTurn(), so a wrong
// engine is told at once and not after a wait.
export function requireEngine(options) {
  try {
    const engine = findEngine(options);
    console.log(`Unreal Engine ${engine.build}${engine.installed ? '' : ', built from source,'} at ${engine.root}${SUPPORTED.includes(engine.version) ? '' : ` (the plugin is for ${SUPPORTED.join(' and ')})`}`);
    return engine;
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
