// Which Unreal Engine the scripts in unreal/ use (unreal/scripts/engine.mjs), with made-up engine folders.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findEngine } from '../../unreal/scripts/engine.mjs';
import { tempDir } from '../temp-dir.mjs';

function engine(root, version, { source = false, platforms } = {}) {
  const [MajorVersion, MinorVersion, PatchVersion] = version.split('.').map(Number);
  fs.mkdirSync(path.join(root, 'Engine/Build'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Engine/Build/Build.version'), JSON.stringify({ MajorVersion, MinorVersion, PatchVersion, Changelist: 1 }));
  if (!source) fs.writeFileSync(path.join(root, 'Engine/Build/InstalledBuild.txt'), '');
  if (platforms) {
    fs.mkdirSync(path.join(root, 'Engine/Config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'Engine/Config/BaseEngine.ini'), platforms.map((p) => `+InstalledPlatformConfigurations=(PlatformName="${p}", Configuration="Development", PlatformType="Game", RequiredFile="Engine/Binaries/${p}/UnrealGame.target")\n`).join(''));
  }
  return root;
}

const launcher = tempDir('unreal-engines');
const ue58 = engine(path.join(launcher, 'UE_5.8'), '5.8.4');
const ue59 = engine(path.join(launcher, 'UE_5.9'), '5.9.0', { platforms: ['Mac', 'IOS'] });
engine(path.join(launcher, 'UE_5.7'), '5.7.1');
engine(path.join(launcher, 'UE_5.10'), '5.10.0');
engine(path.join(launcher, 'UE_5.9_mine'), '5.9.2', { source: true });
fs.mkdirSync(path.join(launcher, 'UE_5.9_removed/Engine'), { recursive: true });
const source = engine(path.join(tempDir('unreal-source'), 'UnrealEngine'), '5.9.0', { source: true });
const only58 = tempDir('unreal-58');
engine(path.join(only58, 'UE_5.8'), '5.8.4');

const find = (env = {}, options = {}) => findEngine({ env, folder: launcher, ...options });

test('with no UE_ROOT: the newest supported engine the launcher installed, or the version asked for', () => {
  assert.equal(find().root, ue59);
  assert.equal(find({ UE_ROOT: '' }).root, ue59);
  assert.equal(find({}, { version: '5.8' }).root, ue58);
  assert.throws(() => find({}, { version: '5.9', folder: only58 }), /^Error: No installed Unreal Engine 5\.9 in /);
  assert.throws(() => find({}, { folder: path.join(only58, 'none') }), /No installed Unreal Engine 5\.8 or 5\.9 in .*set UE_ROOT/);
  assert.throws(() => findEngine({ env: {}, platform: 'linux' }), /No installed Unreal Engine 5\.8 or 5\.9\. .*set UE_ROOT/);
});

test('UE_ROOT is used as it is, unless it is no engine or not the version asked for', () => {
  assert.equal(find({ UE_ROOT: ue58 }).root, ue58);
  assert.throws(() => find({ UE_ROOT: only58 }), (e) => /isn't an Unreal Engine folder/.test(e.message) && e.message.includes(`use the installed 5.9 at ${ue59}`));
  assert.throws(() => find({ UE_ROOT: ue58 }, { version: '5.9' }), (e) => /needs Unreal Engine 5\.9, but UE_ROOT is 5\.8/.test(e.message) && e.message.includes(ue59));
});

test('an engine built from source is refused, naming the installed one, unless UE_ALLOW_SOURCE=1 or nothing compiles', () => {
  assert.throws(() => find({ UE_ROOT: source }), (e) => /5\.9 built from source.*compiling the whole engine.*UE_ALLOW_SOURCE=1/.test(e.message) && e.message.includes(`use the installed 5.9 at ${ue59}`));
  assert.throws(() => find({ UE_ROOT: source }, { folder: path.join(only58, 'none') }), /built from source.*Install Unreal Engine/);
  assert.equal(find({ UE_ROOT: source, UE_ALLOW_SOURCE: '1' }).installed, false);
  assert.equal(find({ UE_ROOT: source }, { compiles: false }).root, source);
  assert.throws(() => find({ UE_ROOT: source, UE_ALLOW_SOURCE: '1' }, { version: '5.8' }), /needs Unreal Engine 5\.8/);
});

test('a platform the installed engine lacks is told before the build, and one built from source is let try', () => {
  assert.throws(() => find({}, { target: 'Wasm', version: '5.9' }), /5\.9 at .* can't build for Wasm.*UE_ALLOW_SOURCE=1/);
  assert.throws(() => find({ UE_ROOT: source }, { target: 'Wasm', version: '5.9' }), (e) => /can't build for Wasm.*UE_ALLOW_SOURCE=1/.test(e.message) && !/Unset/.test(e.message));
  assert.equal(find({ UE_ROOT: source, UE_ALLOW_SOURCE: '1' }, { target: 'Wasm' }).root, source);
  assert.throws(() => find({}, { target: 'IOS', version: '5.9' }), /can't build for IOS/); // listed, but not downloaded
  fs.mkdirSync(path.join(ue59, 'Engine/Binaries/IOS'), { recursive: true });
  fs.writeFileSync(path.join(ue59, 'Engine/Binaries/IOS/UnrealGame.target'), '');
  assert.equal(find({}, { target: 'IOS' }).root, ue59);
});

test('a script refuses the wrong engine before it waits for a turn', { skip: process.platform === 'win32' }, () => {
  const home = tempDir('unreal-home');
  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local/bin/heavy-jobs'), '#!/bin/sh\necho "in the queue"\n', { mode: 0o755 });
  const { HEAVY_JOBS_HELD, CI, UE_ALLOW_SOURCE, ...env } = process.env;
  const script = fileURLToPath(new URL('../../unreal/scripts/package-plugin.mjs', import.meta.url));
  const run = (UE_ROOT) => spawnSync(process.execPath, [script, '--fab', '--engine', '5.9', '--build'], { env: { ...env, HOME: home, UE_ROOT }, encoding: 'utf8' });
  for (const [root, why] of [[source, /built from source/], [ue58, /needs Unreal Engine 5\.9/]]) {
    const r = run(root);
    assert.equal(r.status, 2);
    assert.match(r.stderr, why);
    assert.doesNotMatch(r.stdout, /in the queue/);
  }
  assert.match(run(ue59).stdout, /^Unreal Engine 5\.9\.0-1 at .*\nin the queue/);
});
