import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../../scripts/temp-dir.mjs';
import { clayMeasure } from '../src/clay.js';
import { scenarioArgs } from '../src/engine.js';
import { detectEngine, loadConfig, playtest } from '../src/index.js';

// Trimmed to the fields read from Clay 0.5.10. Host time and the simulation clock
// intentionally differ. The first frame hasn't finished starting the UI.
function recording() {
  const capture = { type: 'capture', build: { version: '0.5.10' }, run: { headless: true, fixed_fps: 60, framebuffer_px: [800, 450] }, adapter: { name: 'test gpu' } };
  const frame = (id, ms) => ({
    type: 'frame',
    record: {
      frame_id: id, simulation_frame: id, scene_ready: true, ui_ready: id > 1,
      wall_ms: { host_frame: ms, scene_update: 1, render_worker: 2 }, lifecycle_ms: { physics: 0.5 },
      memory: { script_heap_bytes: id * 1048576 }, work: { draws: id * 10 },
      annotations: { markers: id === 3 ? ['gate-1'] : [] },
    },
  });
  const sample = (frame_id, passes_ms) => ({ type: 'gpu_sample', record: { frame_id, passes_ms } });
  const end = { type: 'end', reason: 'exit', written_frames: 4, dropped_total: 0, last_frame: 4 };
  return [capture, frame(1, 5000), frame(2, 8), frame(3, 55), frame(4, 5), sample(1, 100), sample(3, 4), end];
}
const write = (dir, rows) => fs.writeFileSync(path.join(dir, 'diagnostics.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));

test('a Clay Page test is itself the bot and has one run by default', () => {
  const dir = tempDir('clay-config');
  const command = ['~/.clay/bin/clay', 'test', 'race.test.ts'];
  assert.equal(detectEngine(command), 'clay');
  const cfg = loadConfig(dir, { command });
  assert.equal(cfg.engine, 'clay');
  assert.equal(cfg.scenarios.length, 1);
  assert.deepEqual(scenarioArgs('clay', command, { params: { seed: 7 }, args: ['lap'] }, { out: dir }), ['--diagnostics', '--out', dir, '--', '--seed=7', 'lap', '--glitchless-off']);
  assert.throws(() => loadConfig(dir, { engine: 'clay' }), /Page test/);
  assert.throws(() => scenarioArgs('clay', ['clay', 'run'], {}), /Page test/);
  assert.throws(() => scenarioArgs('clay', [...command, '--out', '.'], {}), /--out/);
});

test('Clay excludes startup and selects simulated seconds while timing real host work', async () => {
  const dir = tempDir('clay-timings');
  write(dir, recording());
  const m = await clayMeasure(dir, { warmup: 0 });
  assert.equal(m.startup_ms, 5000);
  assert.equal(m.frames, 3);
  assert.equal(m.seconds, .068);
  assert.equal(m.frame_ms.p50, 8);
  assert.equal(m.frame_ms.p95, 55);
  assert.equal(m.hitch_count, 1);
  assert.equal(m.pct_frames_over_budget, 100 / 3);
  assert.equal(m.draw_calls, 30);
  assert.equal(m.memory_delta.script_heap_mb, 2);
  assert.equal(m.gpu_ms.p50, 4);
  assert.deepEqual(m.markers, [{ frame: 3, marker: 'gate-1' }]);
  const mid = await clayMeasure(dir, { warmup: 1 / 60, seconds: 1 / 60 });
  assert.equal(mid.frames, 1);
  assert.equal(mid.frame_ms.p50, 55);
  assert.equal(mid.gpu_ms.p50, 4);
  assert.equal((await clayMeasure(dir, { warmup: 0, seconds: 1 / 60 })).gpu_ms, null);
  await assert.rejects(clayMeasure(dir, { warmup: 1 }), /no frames/);
});

test('missing, partial, damaged or dropped Clay recordings never produce a passing run', async () => {
  const dir = tempDir('clay-invalid');
  await assert.rejects(clayMeasure(dir, {}), /without diagnostics/);
  write(dir, recording().slice(0, -1));
  await assert.rejects(clayMeasure(dir, {}), /incomplete/);
  const rows = recording();
  rows.at(-1).dropped_total = 1;
  write(dir, rows);
  await assert.rejects(clayMeasure(dir, {}), /dropped frames/);
  delete rows[2].record.wall_ms;
  write(dir, rows);
  await assert.rejects(clayMeasure(dir, {}), /frame timing/);
});

test('playtest uses fresh Clay diagnostics, compares runs and rejects a failed Page assertion even with valid data', async () => {
  const cwd = tempDir('clay-playtest');
  const script = path.join(cwd, 'stand-in.mjs');
  const config = { engine: 'clay', command: [process.execPath, script, 'test', 'race.test.ts'] };
  fs.writeFileSync(script, `
    import fs from 'node:fs';
    import path from 'node:path';
    const dir = process.argv[process.argv.indexOf('--out') + 1];
    fs.mkdirSync(dir);
    fs.copyFileSync('diagnostics.jsonl', path.join(dir, 'diagnostics.jsonl'));
    console.log('{"glitchless_measure":{"frames":999}}');
    if (process.argv.includes('--reject')) console.error('Game script error: main.ts:3: unhandled rejection: runtime error: Test exception 15');
    if (process.argv.includes('--fail')) {
      console.error('Expected one gate');
      process.exitCode = 3;
    }
  `);
  const rows = recording();
  write(cwd, rows);
  const first = await playtest({ cwd, config, saveAs: 'baseline' });
  assert.equal(first.candidate.summary.frames, 3);
  assert.equal(first.candidate.machine.gpu, 'test gpu');
  assert.equal(first.candidate.summary.physics_ms, 0.5);
  assert.match(first.report, /offscreen/);
  assert.doesNotMatch(first.report, /no run started a level/i);
  for (const { record, type } of rows) {
    if (type !== 'frame') continue;
    record.wall_ms.scene_update = 5;
    record.wall_ms.host_frame = 40;
  }
  write(cwd, rows);
  const changed = await playtest({ cwd, config });
  assert.equal(changed.verdict, 'fail');
  assert.deepEqual(changed.comparison.regressions.map((c) => c.id), ['update_cpu_ms']);
  assert.ok(changed.comparison.warnings.some((c) => c.id === 'pct_frames_over_budget'));
  const rejection = await playtest({ cwd, config: { ...config, scenarios: [{ args: ['--reject'] }] } });
  assert.equal(rejection.comparison.new_errors[0].location, 'main.ts:3');
  assert.equal(rejection.candidate.summary.errors_per_session, 1);
  assert.match(rejection.report, /unhandled rejection/);
  await assert.rejects(playtest({ cwd, config: { ...config, scenarios: [{ args: ['--fail'] }] } }), /Expected one gate/);
});
