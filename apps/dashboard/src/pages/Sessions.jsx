import { useEffect, useMemo, useState } from 'react';
import { useFilters } from '../filters.js';
import { useQuery, LIVE_MS } from '../api.js';
import { Widget, Status, TimeSeries, Icon, Segmented, Pending } from '../components.jsx';
import { LevelMap } from '../heatmap.jsx';
import { fmtNum, fmtMs, fmtDuration, fmtTime, timeAgo, frameStatus } from '../format.js';
import { NoGame } from './Overview.jsx';
import { CsvButton, sessionsCsv } from '../csv.jsx';
import { GroupChips, PropChips, countsLine, reasonWords, fmtTick } from '../genre.jsx';
import { macSafariTier } from '../../../../server/src/gpu-tier.js';

export function Sessions() {
  const f = useFilters();
  const [filter, setFilter] = useState('all');
  const [sent, setSent] = useState('');
  const { data, error } = useQuery('sessions', f.params, { refreshMs: f.live ? LIVE_MS : 0, enabled: !!f.service });
  if (!f.service) return <NoGame />;
  if (!data) return <Pending error={error} />;
  const all = data.sessions || [];
  // Filters only for what this game reports.
  const has = {
    frames: all.some((s) => s.p95 != null),
    rage: all.some((s) => s.rage_quit),
    bots: all.some((s) => s.session_type === 'synthetic'),
    testers: all.some((s) => s.session_type === 'tester'),
  };
  const eventNames = [...new Set(all.flatMap((s) => Object.keys(s.events || {})))].sort();
  const rows = all.filter((s) => {
    if (sent && !s.events?.[sent]) return false;
    if (filter === 'crashed') return s.crashed;
    if (filter === 'rage') return s.rage_quit;
    if (filter === 'errors') return s.errors > 0;
    if (filter === 'slow') return s.p95 > 33.3;
    if (filter === 'synthetic') return s.session_type === 'synthetic';
    if (filter === 'tester') return s.session_type === 'tester';
    return true;
  });
  return (
    <div className="grid">
      <Widget
        span={12}
        title={`${fmtNum(rows.length)} sessions`}
        sub="click a session to replay it"
        flush
        actions={
          <>
            {eventNames.length > 0 && (
              <select className="btn" value={sent} onChange={(e) => setSent(e.target.value)} title="Only sessions that sent this event">
                <option value="">Any event</option>
                {eventNames.map((n) => (
                  <option key={n} value={n}>
                    sent {n}
                  </option>
                ))}
              </select>
            )}
            <Segmented
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'All' },
                { value: 'errors', label: 'With errors' },
                ...(has.frames ? [{ value: 'slow', label: 'Slow (p95 > 33ms)' }] : []),
                ...(has.rage ? [{ value: 'rage', label: 'Rage quits' }] : []),
                { value: 'crashed', label: 'Crashed' },
                ...(has.bots ? [{ value: 'synthetic', label: 'Bots' }] : []),
                ...(has.testers ? [{ value: 'tester', label: 'Testers' }] : []),
              ]}
            />
            {rows.length > 0 && <CsvButton name="sessions" rows={() => sessionsCsv(rows, all)} />}
          </>
        }
      >
        <SessionsTable rows={rows} all={all} maxHeight="calc(100vh - 190px)" />
      </Widget>
    </div>
  );
}

// Sessions as rows, one click from their replay. Columns only for what this game reports (`all`: every
// session in the range, so filtering doesn't make columns come and go).
// A bot's or a tester's session (TestFlight and other test builds), next to its time or player.
function TypeTag({ s }) {
  if (s.session_type === 'synthetic') return <Status kind="brand">bot</Status>;
  if (s.session_type === 'tester') return <Status>tester</Status>;
  return null;
}

export function SessionsTable({ rows, all = rows, maxHeight }) {
  const f = useFilters();
  const has = {
    levels: all.some((s) => s.levels.length),
    frames: all.some((s) => s.p95 != null),
    deaths: all.some((s) => s.deaths > 0),
    // A shared board's sessions come without ids and devices (server/src/board.js).
    ids: all.some((s) => 'session_id' in s),
    devices: all.some((s) => 'browser' in s),
    props: all.some((s) => s.props && Object.keys(s.props).length),
  };
  const open = has.ids && !f.readOnly;
  const eventNames = [...new Set(all.flatMap((s) => Object.keys(s.events || {})))];
  return (
    <div className="tablewrap" style={maxHeight ? { maxHeight } : undefined}>
      <table className="dt">
        <thead>
          <tr>
            <th>Started</th>
            {has.ids && <th>Player</th>}
            <th>Version</th>
            {has.devices && <th>Device</th>}
            {has.props && <th>Properties</th>}
            {eventNames.length > 0 && <th>Events</th>}
            {has.levels && <th>Levels</th>}
            <th className="num">Duration</th>
            {has.frames && <th className="num">p95 frame</th>}
            {has.deaths && <th className="num">Deaths</th>}
            <th className="num">Errors</th>
            <th>Outcome</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s, i) => (
            <tr key={s.session_id ?? i} className={open ? 'click' : undefined} onClick={open ? () => f.go(`sessions/${s.session_id}`) : undefined}>
              <td className="muted">
                {timeAgo(s.start)} {!has.ids && <TypeTag s={s} />}
              </td>
              {has.ids && (
                <td className="mono" style={{ fontSize: 11.5 }}>
                  {s.player_id.slice(0, 10)} <TypeTag s={s} />
                </td>
              )}
              <td>
                <span className="tag">{s.version}</span>
              </td>
              {has.devices && (
                <td style={{ fontSize: 12 }}>
                  {[s.browser, s.os, s.gpu].filter(Boolean).join(' · ') || '–'} {s.gpu_tier && <span className="tag">{s.gpu_tier}</span>}
                </td>
              )}
              {has.props && (
                <td>
                  <PropChips props={s.props} />
                </td>
              )}
              {eventNames.length > 0 && (
                <td>
                  {Object.entries(s.events || {}).map(([n, k]) => (
                    <span key={n} className="tag">
                      {n}
                      {k > 1 ? ` ×${k}` : ''}
                    </span>
                  ))}
                </td>
              )}
              {has.levels && (
                <td>
                  {s.levels.map((l) => (
                    <span key={l} className="tag" style={s.completed.includes(l) ? { background: 'var(--done-bg)', color: 'var(--done)' } : undefined}>
                      {l}
                    </span>
                  ))}
                </td>
              )}
              <td className="num">{fmtDuration(s.duration_s)}</td>
              {has.frames && (
                <td className="num">
                  <Status kind={frameStatus(s.pct_over_budget, s.p95)}>{fmtMs(s.p95)}</Status>
                </td>
              )}
              {has.deaths && <td className="num">{s.deaths}</td>}
              <td className="num">{s.errors ? <span className="alert-t">{s.errors}</span> : 0}</td>
              <td>
                {s.crashed && <Status kind="alert">crashed</Status>} {s.rage_quit && <Status kind="warn">rage quit · {s.rage?.level}</Status>}{' '}
                {!s.crashed && !s.rage_quit && (s.completed.length ? <Status kind="ok">cleared {s.completed.length}</Status> : <Status kind="neutral">{s.ended ? 'left' : 'playing'}</Status>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function describe(e) {
  switch (e.type) {
    case 'session_start':
      if (e.server) return ['Server started', [e.server.build, e.server.region, e.server.tick_hz && `${e.server.tick_hz} Hz`, e.device?.os].filter(Boolean).join(' · ')];
      return [`Session started`, `${e.device?.browser ?? ''} ${e.device?.browser_version ?? ''} · ${e.device?.os ?? ''} · ${e.device?.gpu ?? ''} (${macSafariTier(e.device)?.gpu_tier ?? '?'})`];
    case 'level_start':
      return [`▶ ${e.level} started`, ''];
    case 'level_complete':
      return [`✓ ${e.level} completed`, `${e.duration_s}s · score ${e.score ?? '–'}`];
    case 'level_fail':
      return [`✗ ${e.level} failed`, e.cause || ''];
    case 'death':
      return [`Died: ${e.cause}`, `x=${e.x} y=${e.y}`];
    case 'error':
      return [e.message, `${e.kind} · ${e.fn || ''} ${e.source ? `(${e.source}:${e.line})` : ''}`];
    case 'hitch':
      return [`Hitch ${fmtMs(e.duration_ms, 0)}`, `${(e.causes || []).join(', ')} · ${Object.entries(e.ctx || {}).map(([k, v]) => `${k} ${fmtNum(v)}`).join(' · ')}`];
    case 'custom':
      return e.name === 'annotation' ? [`Agent: ${e.attrs?.note}`, 'agent annotation'] : [e.name, Object.entries(e.attrs || {}).map(([k, v]) => `${k}=${v}`).join(' ')];
    case 'load':
      return e.ttff_ms != null ? [`First frame`, `${e.ttff_ms}ms after navigation`] : [`First input`, `${e.ttp_ms}ms`];
    case 'session_end':
      return [`Session ended`, [e.reason, e.duration_s != null && `after ${fmtDuration(e.duration_s)}`].filter(Boolean).join(' ')];
    case 'bug_report':
      return [`Bug report: ${e.note ? `"${e.note}"` : '(no note)'}`, e.has_screenshot ? 'with a screenshot' : ''];
    case 'level_abandon':
      return [`${e.level} abandoned`, e.reason === 'disconnect' ? 'the connection dropped' : e.reason || ''];
    case 'counts':
      return [`Counted: ${countsLine(e.counts)}`, `over ${e.duration_s}s${e.dropped ? ` · ${fmtNum(e.dropped)} left out` : ''}`];
    case 'group':
      return e.id ? [`Joined a ${e.kind}`, `${e.id}${e.attrs ? ` · ${Object.entries(e.attrs).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''}`] : [`Left the ${e.kind}`, ''];
    case 'props':
      return ['Properties set', Object.entries(e.props || {}).map(([k, v]) => `${k}=${v ?? '(cleared)'}`).join(' ')];
    case 'disconnect':
      return [`Disconnected: ${reasonWords(e.reason).toLowerCase()}`, [e.connected_s != null && `after ${fmtDuration(e.connected_s)} connected`, e.rtt_p95 != null && `slowest 5% ping ${fmtNum(e.rtt_p95)} ms`, e.loss_pct != null && `${fmtNum(e.loss_pct, 1)}% lost`].filter(Boolean).join(' · ')];
    case 'reconnect':
      return ['Reconnected', e.after_s != null ? `after ${fmtDuration(e.after_s)}` : ''];
    case 'server_window':
      return [`Ticks: slowest 5% ${fmtTick(e.tick_p95)}`, [e.players != null && `${fmtNum(e.players)} players`, e.late && `${fmtNum(e.late)} late`, e.cpu_pct != null && `CPU ${fmtNum(e.cpu_pct, 0)}%`, e.mem_mb != null && `${fmtNum(e.mem_mb)} MB`].filter(Boolean).join(' · ')];
    default:
      return [e.type, ''];
  }
}

function cls(e) {
  if (e.type === 'error') return 'error';
  if (e.type === 'death' || e.type === 'level_fail') return 'death';
  if (e.type === 'hitch') return 'hitch';
  if (e.type.startsWith('level')) return 'level';
  if (e.type === 'custom' && e.name === 'annotation') return 'annotation';
  if (e.type === 'bug_report') return 'bug';
  if (e.type === 'disconnect') return 'hitch';
  if (e.type === 'group') return 'level';
  return '';
}

// Events a session can send by the hundred (pickups, counter windows, a server's tick windows): folded away unless asked.
function noisyKey(e) {
  if (e.type === 'custom') return e.name;
  return { counts: 'counters', server_window: 'server windows' }[e.type] ?? null;
}

// A tester's build, where the SDK could tell where it came from (device.distribution, SPEC §4b).
const TESTER_BUILDS = { testflight: 'TestFlight tester', development: 'development build', sideloaded: 'sideloaded build' };

export function SessionDetail({ route }) {
  const f = useFilters();
  const id = route.arg;
  // A server's session lives under the game's companion service (?service=<game>.server, from the Servers view).
  const service = route.query.get('service') || f.service;
  // Changing replays starts with its own cursor, play state and response, even if the next read fails.
  return <Replay key={JSON.stringify([service, id])} service={service} id={id} route={route} />;
}

function Replay({ service, id, route }) {
  // The server defaults to seven days. A new timestamp on each render makes each reply start another read.
  const { data, loading, error, reload } = useQuery('session', { service, id }, { enabled: !!service });
  const [t, setT] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const [showNoisy, setShowNoisy] = useState(false);
  // Samples taken outside a level are drawn over the whole game's map or their zone's (a hub, a lobby); without
  // either they have no picture to draw on, and are kept only in a game that never sets a level.
  const positions = useMemo(() => {
    const all = data?.positions || [];
    const loose = data?.place_map || Object.keys(data?.zone_maps || {}).length || !all.some((p) => p[1] != null);
    return loose ? all : all.filter((p) => p[1] != null);
  }, [data]);
  const t0 = positions[0]?.[0] ?? data?.session?.start;
  const t1 = positions.at(-1)?.[0] ?? t0;

  // #/sessions/<id>?t=<ts> (a bug report's link) opens the replay at that moment.
  const at = Number(route.query.get('t')) || null;
  useEffect(() => {
    if (data && t == null) setT(at ? Math.max(t0, Math.min(t1, at)) : t0);
  }, [data, t, t0, t1, at]);
  useEffect(() => {
    if (!playing) return;
    const iv = setInterval(() => {
      setT((cur) => {
        const next = (cur ?? t0) + 100 * speed;
        if (next >= t1) {
          setPlaying(false);
          return t1;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(iv);
  }, [playing, speed, t0, t1]);

  const state = useMemo(() => {
    if (!positions.length || t == null) return null;
    let i = 0;
    while (i < positions.length - 1 && positions[i + 1][0] <= t) i++;
    const level = positions[i][1];
    const zone = level == null ? positions[i][5] ?? null : null;
    const levelPts = positions.filter((p) => p[1] === level && p[0] <= t).map((p) => [p[2], p[3], p[4]]);
    return { level, zone, cursor: [positions[i][2], positions[i][3], positions[i][4]], path: levelPts };
  }, [positions, t]);

  if (!loading && error) {
    return (
      <div className="empty" role="alert">
        <p>This replay couldn’t load. Try again in a moment.</p>
        <button className="btn" onClick={reload}>Try again</button>
      </div>
    );
  }
  if (!data) return <div className="loading-bar" />;
  if (data.error) return <div className="empty">Session not found in the last 7 days.</div>;
  const s = data.session;
  // High-frequency custom events (pickups) drown out the story; collapse them unless asked.
  const counts = {};
  for (const e of data.timeline) if (noisyKey(e)) counts[noisyKey(e)] = (counts[noisyKey(e)] || 0) + 1;
  const noisy = new Set(Object.entries(counts).filter(([, n]) => n > 12).map(([k]) => k));
  const timeline = showNoisy ? data.timeline : data.timeline.filter((e) => !noisy.has(noisyKey(e)));
  // A dedicated server (A9): what it said about itself, and its ticks in place of frames.
  const server = data.timeline.find((e) => e.type === 'session_start')?.server;
  const ticks = data.timeline.filter((e) => e.type === 'server_window');
  const map = state && (state.level != null ? data.maps?.[state.level] : data.place_map || data.zone_maps?.[state.zone]);
  const where = state && (state.level ?? state.zone ?? 'no level');
  const deathsHere = data.timeline.filter((e) => e.type === 'death' && e.level === state?.level && e.ts <= (t ?? 0));
  const frames = data.frames || [];
  const currentIdx = timeline.reduce((acc, e, i) => (e.ts <= (t ?? 0) ? i : acc), -1);
  const markers = [
    ...(t ? [{ ts: t, label: '▶', color: 'var(--ink)' }] : []),
    ...data.timeline.filter((e) => e.type === 'error').slice(0, 5).map((e) => ({ ts: e.ts, label: 'error', color: '#ff6b57' })),
    ...(s.annotations || []).map((a) => ({ ts: a.ts, label: 'agent', color: '#3d8cf5' })),
    ...data.timeline.filter((e) => e.type === 'bug_report').map((e) => ({ ts: e.ts, label: 'report', color: '#8a5cf6' })),
  ];

  return (
    <div className="grid">
      <Widget span={12}>
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'center', paddingTop: 8 }}>
          <div>
            <div className="muted" style={{ fontSize: 11 }}>
              SESSION
            </div>
            <div className="mono" style={{ fontWeight: 600 }}>
              {s.session_id}
            </div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 11 }}>
              STARTED
            </div>
            {fmtTime(s.start, true)}
          </div>
          <div>
            <div className="muted" style={{ fontSize: 11 }}>
              DURATION
            </div>
            {fmtDuration(s.duration_s)}
          </div>
          {server ? (
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                SERVER
              </div>
              {[server.build, server.region, server.tick_hz && `${server.tick_hz} Hz`, server.max_players && `room for ${server.max_players}`, server.host?.cores && `${server.host.cores} cores`].filter(Boolean).join(' · ')}
            </div>
          ) : (
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                DEVICE
              </div>
              {[s.browser, s.os, s.gpu].filter(Boolean).join(' · ') || '–'} {s.gpu_tier && <span className="tag">{s.gpu_tier}</span>}
            </div>
          )}
          <div>
            <div className="muted" style={{ fontSize: 11 }}>
              VERSION
            </div>
            <span className="tag">{s.version}</span> {s.session_type === 'synthetic' && <Status kind="brand">synthetic</Status>}
            {s.session_type === 'tester' && <Status>{TESTER_BUILDS[s.device?.distribution] ?? 'tester'}</Status>}
          </div>
          {s.p95 != null && (
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                P95 FRAME
              </div>
              <Status kind={frameStatus(s.pct_over_budget, s.p95)}>{fmtMs(s.p95)}</Status>
            </div>
          )}
          {s.props && Object.keys(s.props).length > 0 && (
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                PROPERTIES
              </div>
              <PropChips props={s.props} />
            </div>
          )}
          {s.groups?.length > 0 && (
            <div>
              <div className="muted" style={{ fontSize: 11 }}>
                {s.groups.some((g) => g.kind === 'match') ? 'MATCHES' : 'GROUPS'}
              </div>
              <GroupChips groups={s.groups} start={s.start} />
            </div>
          )}
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            {s.crashed && <Status kind="alert">crashed</Status>}
            {s.rage_quit && <Status kind="warn">rage quit on {s.rage?.level}</Status>}
            <Status kind="neutral">{s.deaths} deaths</Status>
            <Status kind={s.errors ? 'alert' : 'ok'}>{s.errors} errors</Status>
          </div>
        </div>
      </Widget>
      {/* A server has no player on a map to replay. */}
      {!(server && !positions.length) && (
      <Widget
        span={8}
        title={`Game replay${state ? ` — ${where}` : ''}`}
        sub="reconstructed from 4 Hz position telemetry — no video recorded"
        actions={
          <>
            <button className="btn primary" onClick={() => (t >= t1 ? (setT(t0), setPlaying(true)) : setPlaying(!playing))}>
              <Icon name={playing ? 'pause' : 'play'} /> {playing ? 'Pause' : 'Play'}
            </button>
            <Segmented value={speed} onChange={setSpeed} options={[{ value: 1, label: '1×' }, { value: 4, label: '4×' }, { value: 16, label: '16×' }]} />
          </>
        }
      >
        {state ? (
          <>
            <LevelMap map={map ? { image: map.image } : null} bounds={map?.bounds || autoBounds(positions.filter((p) => p[1] === state.level))} axis={map?.axis || 'xy'} path={state.path} cursor={state.cursor} deaths={deathsHere.map((d) => ({ ...d }))} />
            <input type="range" min={t0} max={t1} value={t ?? t0} onChange={(e) => setT(Number(e.target.value))} style={{ width: '100%', marginTop: 10, accentColor: 'var(--ink)' }} />
            <div className="muted mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
              <span>{fmtTime(t0)}</span>
              <span>
                +{fmtDuration(((t ?? t0) - t0) / 1000)} · {where}
              </span>
              <span>{fmtTime(t1)}</span>
            </div>
          </>
        ) : (
          <div className="empty">No position data recorded for this session.</div>
        )}
      </Widget>
      )}
      <Widget
        span={server && !positions.length ? 12 : 4}
        title="Timeline"
        sub="click to seek"
        flush
        actions={
          noisy.size > 0 && (
            <label className="muted" style={{ fontSize: 11.5, display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={showNoisy} onChange={(e) => setShowNoisy(e.target.checked)} /> show {[...noisy].join(', ')} ({[...noisy].reduce((a, k) => a + counts[k], 0)})
            </label>
          )
        }
      >
        <div className="timeline" style={{ maxHeight: 460, overflowY: 'auto', padding: '0 12px 8px' }}>
          {timeline.map((e, i) => {
            const [title, detail] = describe(e);
            return (
              <div
                key={i}
                className={`tl ${cls(e)} ${i === currentIdx ? 'cur' : ''}`}
                style={{ cursor: 'pointer' }}
                onClick={() => {
                  setPlaying(false);
                  setT(Math.max(t0, Math.min(t1, e.ts)));
                }}
              >
                <span className="tt">+{fmtDuration((e.ts - (s.start ?? t0)) / 1000)}</span>
                <span className="ti" />
                <span>
                  <b>{title}</b>
                  {detail && (
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {detail}
                    </div>
                  )}
                  {e.type === 'bug_report' && (
                    <a href={`#/reports/${e.id}`} onClick={(ev) => ev.stopPropagation()} style={{ fontSize: 11.5 }}>
                      Open the report →
                    </a>
                  )}
                  {e.type === 'group' && e.kind === 'match' && e.id && (
                    <a href={`#/matches/${encodeURIComponent(e.id)}`} onClick={(ev) => ev.stopPropagation()} style={{ fontSize: 11.5 }}>
                      Open the match →
                    </a>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </Widget>
      {ticks.length > 0 && !frames.length ? (
        <Widget span={12} title="Ticks during this session" sub="the slowest 5% of ticks and the slowest one, per 5s window">
          <TimeSeries
            ts={ticks.map((w) => w.ts)}
            height={180}
            format={fmtTick}
            series={[
              { label: 'slowest 5% tick', values: ticks.map((w) => w.tick_p95), color: 'var(--ink)', width: 2 },
              { label: 'slowest tick', values: ticks.map((w) => w.tick_max), color: '#ff6b57', dash: [3, 3] },
            ]}
            thresholds={server?.tick_hz ? [{ value: 1000 / server.tick_hz, color: '#1fae84', label: 'budget' }] : []}
          />
        </Widget>
      ) : (
      <Widget span={12} title="Frame time during this session" sub="p95 per 5s window, with draw calls">
        <TimeSeries
          ts={frames.map((fr) => fr.ts)}
          height={180}
          unit="ms"
          series={[
            { label: 'p95 frame (ms)', values: frames.map((fr) => fr.p95), color: 'var(--ink)', width: 2 },
            { label: 'worst frame (ms)', values: frames.map((fr) => fr.max), color: '#ff6b57', dash: [3, 3] },
          ]}
          thresholds={[{ value: s.budget_ms ?? 16.7, color: '#1fae84', label: s.budget_ms ? `${Math.round(1000 / s.budget_ms)} Hz budget` : 'budget' }]}
          markers={markers}
          onPick={(i) => !playing && frames[i] && setT(Math.max(t0, Math.min(t1, frames[i].ts)))}
        />
      </Widget>
      )}
    </div>
  );
}

function autoBounds(pts) {
  if (!pts.length) return null;
  const xs = pts.map((p) => p[2]);
  const ys = pts.map((p) => p[3]);
  return { min: [Math.min(...xs) - 2, Math.min(...ys) - 2], max: [Math.max(...xs) + 2, Math.max(...ys) + 4] };
}
