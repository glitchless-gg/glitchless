#!/usr/bin/env node
// Puts Glitchless into a place that lives only in Roblox Studio, when Studio's MCP server can't be used (it's off,
// or the agent can't connect to it) and the Explorer has no Insert from File. The agent runs this; the person does
// two things in Studio.
//
//   1. The person makes an empty Folder in ServerStorage and syncs it, with Script Sync (right-click it → Script Sync →
//      Sync to…, or Sync with Directory…), to an empty folder the agent names.
//   2. The agent runs, with that folder:
//        node roblox/studio-install.mjs <synced folder> --service "<game>" --token <client token> [--intake <url>]
//      It writes every file of roblox/src there as a plain .luau file (Script Sync makes each a ModuleScript of the
//      same text), in GlitchlessFiles/, and the installer, GlitchlessInstall.luau (roblox/studio-install.luau after
//      the settings and the list of files), and prints the line for step 3.
//   3. The person pastes that one line into Studio's command bar (View → Command Bar) and presses Enter. The installer
//      checks each file arrived whole, builds ReplicatedStorage.Glitchless, makes the server Script that starts it,
//      turns on Allow HTTP Requests, and says so in the Output window.
//
// Nothing here talks to Roblox or the network: Script Sync carries the files, and the command bar runs the installer
// with the rights Studio gives it. Run it again after an update: it rewrites the files, and the line replaces the
// module. roblox/test/install.test.luau runs it under Lune.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROBLOX = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROBLOX, 'src');

// One line, so it pastes into the command bar whole; it says what's wrong when Script Sync hasn't brought the installer in.
export const COMMAND_BAR_LINE =
  'local i = game:GetService("ServerStorage"):FindFirstChild("GlitchlessInstall", true) ' +
  'assert(i, "[glitchless] Not installed: no GlitchlessInstall in ServerStorage yet. Wait for Script Sync, then run the line again.") ' +
  'loadstring(i.Source)()(i)';

// A Luau string literal for any text: quotes and backslashes escaped, control characters as \ddd.
function luauString(s) {
  return (
    '"' +
    s
      .replace(/[\\"]/g, '\\$&')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/[\x00-\x1f\x7f]/g, (c) => '\\' + String(c.charCodeAt(0)).padStart(3, '0')) +
    '"'
  );
}

// The SDK's files as Studio will hold them: name, class and text (line ends as \n, which is how Studio keeps them).
// init.luau is the module itself, named Glitchless; GlitchlessClient.client.luau is a LocalScript (Rojo's names).
export function sdkFiles(src = SRC) {
  const files = [];
  for (const file of fs.readdirSync(src).sort()) {
    if (!file.endsWith('.luau')) continue;
    const text = fs.readFileSync(path.join(src, file), 'utf8').replace(/\r\n/g, '\n');
    if (file === 'init.luau') files.unshift({ name: 'Glitchless', class: 'ModuleScript', text });
    else if (file.endsWith('.client.luau')) files.push({ name: file.slice(0, -'.client.luau'.length), class: 'LocalScript', text });
    else if (file.endsWith('.server.luau')) throw new Error(`roblox/src/${file}: the installer has no server scripts to make`);
    else files.push({ name: file.slice(0, -'.luau'.length), class: 'ModuleScript', text });
  }
  if (files[0]?.name !== 'Glitchless') throw new Error(`${src} has no init.luau`);
  return files;
}

export function version(files) {
  const m = files[0].text.match(/Glitchless\.VERSION\s*=\s*"([^"]+)"/);
  if (!m) throw new Error('init.luau has no Glitchless.VERSION');
  return m[1];
}

// The installer: studio-install.luau's header comment, then the settings and the file list, then its code.
export function installer(files, settings) {
  const code = fs.readFileSync(path.join(ROBLOX, 'studio-install.luau'), 'utf8').replace(/\r\n/g, '\n');
  const cut = code.indexOf('\n\n') + 2;
  const s = [];
  if (settings.service) s.push(`service = ${luauString(settings.service)}`);
  if (settings.clientToken) s.push(`clientToken = ${luauString(settings.clientToken)}`);
  if (settings.intake) s.push(`intake = ${luauString(settings.intake)}`);
  const list = files.map(
    (f) => `\t{ name = ${luauString(f.name)}, class = ${luauString(f.class)}, bytes = ${Buffer.byteLength(f.text, 'utf8')} },`,
  );
  return (
    code.slice(0, cut) +
    `local VERSION = ${luauString(version(files))}\n` +
    `local SETTINGS = { ${s.join(', ')} }\n` +
    `local FILES = {\n${list.join('\n')}\n}\n\n` +
    code.slice(cut)
  );
}

// Writes the files into the synced folder: GlitchlessFiles/ first (dropping any an older SDK had), the installer last.
export function write(dir, settings, src = SRC) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`${dir} isn't a folder: make it, and have the person sync a Folder in ServerStorage to it first`);
  }
  const token = settings.clientToken || '';
  if (/^gl_[a-z]+_/.test(token) && !token.startsWith('gl_pub_')) {
    throw new Error("that's a secret key, not a client token: a client token starts gl_pub_, and only one goes in the game");
  }
  const files = sdkFiles(src);
  const out = path.join(dir, 'GlitchlessFiles');
  fs.mkdirSync(out, { recursive: true });
  const names = new Set(files.map((f) => `${f.name}.luau`));
  for (const file of fs.readdirSync(out)) {
    if (file.endsWith('.luau') && !names.has(file)) fs.rmSync(path.join(out, file));
  }
  for (const f of files) fs.writeFileSync(path.join(out, `${f.name}.luau`), f.text);
  fs.writeFileSync(path.join(dir, 'GlitchlessInstall.luau'), installer(files, settings));
  return { files, version: version(files) };
}

function main(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--service' || a === '--token' || a === '--intake') args[a.slice(2)] = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
    else args._.push(a);
  }
  if (args.help || args._.length !== 1 || !args.service || !args.token) {
    console.error(
      'usage: node roblox/studio-install.mjs <folder synced in Studio> --service "<game>" --token <client token> [--intake <url>]\n' +
        'Leave out --intake for Glitchless Cloud. See the top of this file for the steps around it.',
    );
    process.exit(args.help ? 0 : 2);
  }
  try {
    const dir = path.resolve(args._[0]);
    const { files, version: v } = write(dir, { service: args.service, clientToken: args.token, intake: args.intake });
    console.log(`Wrote Glitchless ${v} for Roblox Studio to ${dir}: GlitchlessInstall.luau and ${files.length} files in GlitchlessFiles.`);
    console.log('Once they show in Studio under the synced folder, the person pastes this line into the command bar (View → Command Bar) and presses Enter:');
    console.log('');
    console.log(COMMAND_BAR_LINE);
    console.log('');
    console.log('The Output window then says what was installed, and to save the place.');
  } catch (err) {
    console.error(`studio-install: ${err.message}`);
    process.exit(1);
  }
}

// Run as a command (also through a symlinked kit folder: Node gives this module its real path), not when imported.
if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
