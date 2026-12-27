// Clay 0.5.10: a Page test drives the game and reports a complete, offscreen recording.
// Keep only the counters we compare. A long route easily outlives the JSON summary's
// rolling window, and a single JSONL frame may include hundreds of render passes.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { checkStop } from './stop.js';

export const isClay = (bin) => /^clay(\.exe)?$/i.test(path.basename(bin || ''));

export function clayArgs(base, game, out) {
  const test = base.indexOf('test');
  if (test < 1 || !base[test + 1] || base[test + 1].startsWith('-')) {
    throw new Error('Clay needs a Page test. Set "command" to ["clay", "test", "race.test.ts"] with the path of your test.');
  }
  if (base.some((a) => ['--', '--out', '--update-snapshots'].includes(a))) {
    throw new Error('Glitchless sets Clay’s --out and -- flags. Put game arguments in the scenario’s "args" and update snapshots separately.');
  }
  const size = base.indexOf('--size');
  if (size !== -1 && base[size + 1]?.includes(',')) throw new Error('Choose one --size for each Clay playtest.');
  return [...(base.includes('--diagnostics') ? [] : ['--diagnostics']), '--out', out, '--', ...game, '--glitchless-off'];
}

const valid = (n) => Number.isFinite(n) && n >= 0;
function percentiles(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const at = (q) => values[Math.ceil(q * values.length) - 1];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), worst: values.at(-1) };
}

// Unhandled promise rejections print a script error but Clay keeps running and exits 0.
function scriptErrors(output) {
  const errors = new Map();
  for (const [, location, message] of output.matchAll(/^Game script error: (.+?:\d+): (.+)$/gm)) {
    const key = location + ':' + message;
    if (!errors.has(key)) errors.set(key, { kind: 'script', location, message, count: 0 });
    errors.get(key).count++;
  }
  return [...errors.values()];
}

export async function clayMeasure(out, { seconds, warmup = 0 }, signal, output = '') {
  const file = path.join(out, 'diagnostics.jsonl');
  if (!fs.existsSync(file)) throw new Error('Clay finished without diagnostics.jsonl. Run the Page test with clay test PATH --diagnostics and check the recording.');
  const host = [], render = [], update = [], physics = [], gpu = [];
  const measured = new Set();
  const markers = [];
  let capture, end, fps, readyAt, firstMemory, lastMemory;
  let count = 0, elapsed = 0, startup = 0, draws = 0, drawFrames = 0;
  const input = fs.createReadStream(file, 'utf8');
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      checkStop(signal);
      const row = JSON.parse(line);
      if (row.type === 'capture') {
        capture = row;
        fps = capture.run?.fixed_fps;
        if (!capture.run?.headless || !valid(fps) || fps === 0) throw new Error('expected a headless capture with fixed_fps');
      } else if (row.type === 'frame') {
        const f = row.record;
        const ms = f.wall_ms?.host_frame;
        count++;
        if (!capture || !valid(ms) || !valid(f.simulation_frame) || f.frame_id !== count) throw new Error('missing frame or unsupported frame timing');
        // Like clay report, include the first frame with both the scene and UI ready.
        if (readyAt == null) {
          if (!f.scene_ready || !f.ui_ready) {
            startup += ms;
            continue;
          }
          readyAt = f.simulation_frame;
        }
        const t = (f.simulation_frame - readyAt) / fps;
        if (t < warmup || (seconds != null && t >= warmup + seconds)) continue;
        measured.add(f.frame_id);
        elapsed += ms;
        host.push(ms);
        if (valid(f.wall_ms.render_worker)) render.push(f.wall_ms.render_worker);
        if (valid(f.wall_ms.scene_update)) update.push(f.wall_ms.scene_update);
        if (valid(f.lifecycle_ms?.physics)) physics.push(f.lifecycle_ms.physics);
        if (valid(f.work?.draws)) {
          draws += f.work.draws;
          drawFrames++;
        }
        firstMemory ??= f.memory;
        lastMemory = f.memory;
        for (const marker of f.annotations?.markers || []) {
          if (markers.length < 128) markers.push({ frame: f.simulation_frame, marker });
        }
      } else if (row.type === 'gpu_sample') {
        // GPU results can arrive several frames late, even after the measured section.
        if (measured.has(row.record.frame_id) && valid(row.record.passes_ms)) gpu.push(row.record.passes_ms);
      } else if (row.type === 'end') {
        end = row;
      }
    }
  } catch (err) {
    checkStop(signal);
    throw new Error(`Could not read Clay diagnostics.jsonl: ${err.message}`);
  } finally {
    input.destroy();
  }
  if (end?.reason !== 'exit' || end.dropped_total || end.written_frames !== count || end.last_frame !== count) throw new Error('Clay diagnostics.jsonl is incomplete or dropped frames. Rerun the test.');
  if (!host.length) throw new Error('Clay recorded no frames after the scene and UI were ready. Check the Page test and lower "warmup".');
  const memory = {};
  for (const field of ['rss_bytes', 'script_heap_bytes']) {
    if (valid(firstMemory?.[field]) && valid(lastMemory?.[field])) memory[field.replace('_bytes', '_mb')] = (lastMemory[field] - firstMemory[field]) / 1048576;
  }
  const budget = 1000 / fps;
  const errors = scriptErrors(output);
  return {
    sdk: capture.build?.version, gpu_name: capture.adapter?.name, framebuffer_px: capture.run.framebuffer_px,
    errors, new_errors: errors.reduce((n, e) => n + e.count, 0),
    headless: true, frames: host.length, seconds: elapsed / 1000, startup_ms: startup, markers,
    frame_ms: percentiles(host), frame_budget_ms: budget,
    pct_frames_over_budget: 100 * host.filter((ms) => ms > budget * 1.15).length / host.length,
    hitch_count: host.filter((ms) => ms > 50).length,
    update_cpu_ms: percentiles(update), render_cpu_ms: percentiles(render), physics_ms: percentiles(physics),
    gpu_ms: percentiles(gpu), draw_calls: drawFrames ? draws / drawFrames : null, memory_delta: memory,
  };
}
