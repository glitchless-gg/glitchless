// The Vite plugin: builds with hidden source maps (no sourceMappingURL comment, so players' browsers never ask for
// them), uploads them after the build when a key is set, and can delete them from the output.
//
//   import glitchlessSourcemaps from 'glitchless-sourcemaps/vite';
//   export default defineConfig({ plugins: [glitchlessSourcemaps({ deleteMaps: true })] });

import fs from 'node:fs';
import path from 'node:path';
import { uploadSourcemaps, deleteSourcemaps, serviceFromPackage, DEFAULT_URL } from './index.js';

// Options (each also read from the environment):
//   version     the version the game passes to Glitchless.init ($GLITCHLESS_VERSION, else package.json "version")
//   service     the game's service name ($GLITCHLESS_SERVICE, else package.json "name")
//   url         the Glitchless server ($GLITCHLESS_URL, else http://localhost:7777)
//   apiKey      a secret key with the sourcemaps scope ($GLITCHLESS_API_KEY); without one nothing is uploaded
//   deleteMaps  delete the maps from the output after the upload, whether or not it worked (or right away when there
//               is no key), so they never ship to players
//   strict      fail the build when an upload fails (default: say so and carry on)
export default function glitchlessSourcemaps(options = {}) {
  let outDir = null;
  let root = process.cwd();
  let ssr = false;
  let logger = null;
  return {
    name: 'glitchless-sourcemaps',
    apply: 'build',
    config(user) {
      // Maps for every build, but no comment pointing at them, unless the project asked for something else.
      if (!user.build?.sourcemap) return { build: { sourcemap: 'hidden' } };
    },
    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
      ssr = !!config.build.ssr;
      logger = config.logger;
      if (config.build.sourcemap === true && !options.deleteMaps) config.logger.warn('[glitchless-sourcemaps] build.sourcemap is true: players can read your source. Use "hidden" or deleteMaps: true.');
      if (config.build.sourcemap === 'inline') config.logger.warn('[glitchless-sourcemaps] build.sourcemap is "inline": your source is inside the scripts players download, where it is not uploaded and deleteMaps cannot remove it. Use "hidden".');
    },
    async closeBundle() {
      if (ssr || !outDir || !fs.existsSync(outDir)) return;
      const pkg = readPackage(root);
      const version = options.version || process.env.GLITCHLESS_VERSION || pkg?.version;
      const service = options.service || process.env.GLITCHLESS_SERVICE || serviceFromPackage(root);
      const apiKey = options.apiKey || process.env.GLITCHLESS_API_KEY;
      const url = options.url || process.env.GLITCHLESS_URL || DEFAULT_URL;
      const log = (msg) => console.log(`[glitchless-sourcemaps] ${msg}`);
      if (!apiKey) {
        log('GLITCHLESS_API_KEY is not set: source maps not uploaded.');
        const n = options.deleteMaps ? deleteSourcemaps(outDir).length : 0;
        if (n) log(`deleted ${n} source maps from the build without uploading them. To upload them, build again with the key set.`);
        return;
      }
      let problem = null;
      let uploaded = 0;
      try {
        const res = await uploadSourcemaps(outDir, { version, service, url, apiKey });
        uploaded = res.uploaded.length;
        const total = uploaded + res.failed.length;
        if (!total) log(`no source maps to upload in ${outDir}.`);
        if (res.failed.length) problem = `${uploaded} of ${total} source maps uploaded for ${service} ${version}. ${res.failed.map((f) => `${f.file}: ${f.error}`).join('; ')}`;
      } catch (err) {
        problem = err.message;
      }
      // Outside the try: a map that can't be deleted would ship, so that does fail the build.
      const deleted = options.deleteMaps ? deleteSourcemaps(outDir).length : 0;
      if (!problem) {
        if (uploaded) log(`uploaded ${uploaded} source maps for ${service} ${version} to ${url}${deleted ? ', and deleted them from the build' : ''}.`);
        else if (deleted) log(`deleted ${deleted} source maps that belong to no script in the build.`);
        return;
      }
      const message = `[glitchless-sourcemaps] SOURCE MAP UPLOAD FAILED: ${problem}${/[.!?]$/.test(problem) ? '' : '.'}${deleted ? ` The source maps were deleted from the build all the same, so your source code can't ship. Until they are uploaded, errors from this build show minified code: fix the problem, then build ${version || 'this version'} again from the same code.` : ''}`;
      if (options.strict) throw new Error(message);
      logger.error(message);
    },
  };
}

function readPackage(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}
