import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sketch } from '../../packages/sdk/src/sketch.js';
import { buildContext } from '../src/analytics.js';
import { findings } from '../src/findings.js';

test('slow Clay laps point to native recordings even though the game imports three', () => {
  const from = 1760000000000;
  const events = [];
  for (let i = 0; i < 4; i++) {
    const base = { service: 'relay', env: 'dev', version: '1', session_id: 's_' + i, player_id: null, sdk: 'glitchless-clay/0.1.0' };
    events.push({ ...base, type: 'session_start', ts: from, privacy: 'anonymous', device: { browser: 'Clay' } });
    for (const level of ['practice', 'lap']) {
      const ft = new Sketch();
      for (let j = 0; j < 400; j++) ft.add(level === 'lap' && j % 5 === 0 ? 80 : 16);
      events.push({ ...base, type: 'frame_window', ts: from + (level === 'lap' ? 15000 : 5000),
        level, frames: 400, budget_ms: 16.67, ft: ft.toJSON(), hitches: level === 'lap' ? 80 : 0 });
    }
  }
  const ctx = buildContext(events, { service: 'relay', from, to: from + 3600000, type: 'all' });
  assert.match(findings(ctx).find(f => f.id === 'perf-level-lap')?.suggestion, /clay run --diagnostics-record/);
});
