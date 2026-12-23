// Events: MCP's io.modelcontextprotocol/events extension (SEP-3415, in beta), so an agent can subscribe to something
// happening in a game and be started when it does. Experimental: only the stdio server serves it, and only with
// GLITCHLESS_EVENTS=1 in its environment (eventsOn), while the extension and Claude Code's support for it settle.
// Nothing changes for anyone who hasn't set it, and the hosted server never offers it. It is listed to a client on any
// protocol version (one that connected with initialize too), since every events/* request comes from the client.
//
// Two event types, each about one game (the `game` argument):
//   game.first_play  a game that has sent no play gets its first session. Each check reads the workspace's game list
//                    (GET /v1/agent/games), which says which games have sent play. Cursor fp1:waiting, then fp1:done
//                    once it has fired, after which nothing is read. A game that has already played is refused at
//                    once, saying so, rather than waiting for an event that can't come.
//   alert.fired      one of the game's alerts is sent (to its webhook or email): each check reads the game's last 20
//                    sends (GET /v1/agent/games/:game/alerts). Its cursor holds the game's ID and the time of the
//                    newest send it has seen, with those sends' keys hashed, so a send logged later is new. It starts
//                    at the moment the subscription was asked for (less CLOCK_SKEW_MS), not at the newest send a read
//                    finds, so an alert sent while it starts (an agent subscribing, then sending a test) still fires.
//                    A full log whose oldest send is newer than the cursor may have lost some: truncated.
// Two ways to receive them, as the extension defines them: poll (events/poll, one answer per request) and push
// (events/stream, a request held open that this process answers with notifications, checking Glitchless every
// checkMs). What a subscription has seen is in its cursor, which the client keeps, so this process holds nothing
// between polls. Claude Code 2.1.347 subscribes by push.
//
// An event carries only what Glitchless writes itself (the game's ID, the alert's rule, an ID-like finding, the time,
// the tools to call next), never text a game or its players sent (an alert's title names levels and versions), since
// the agent reads it as it would a tool's result.
//
// GLITCHLESS_EVENTS_LOG=<file> appends, one JSON line each: the server starting, each handshake (the protocol version
// and the client's name, when the server lists its capabilities), every events/* request with its envelope, its
// answer and every notification sent. So a log with a handshake and no events/* line says the client never asked.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';

// context.js imports this file, so it's loaded when first needed: importing it here too made a loop, and the plugin's
// bundle never got past it (check-repo.mjs starts the bundle).
const agent = async (...args) => (await import('./context.js')).agent(...args);

export const EVENTS = 'io.modelcontextprotocol/events';

// checkMs: how often a subscription reads Glitchless, by event (poll's nextPollMs, push's own loop); a number sets it
// for every event (the tests). heartbeatMs: push's keepalive when nothing happens, which also says where the
// subscription is (its cursor).
export const EVENT_LIMITS = { checkMs: { 'game.first_play': 30_000, 'alert.fired': 60_000 }, heartbeatMs: 30_000 };

export const eventsOn = (env = process.env) => env.GLITCHLESS_EVENTS === '1';

const NOT_FOUND = -32023; // SEP-3415: an unknown event name.
const SUBSCRIPTION = 'io.modelcontextprotocol/subscriptionId';
const ALERT_LOG = 20; // the sends Glitchless Cloud keeps for a game, which the alerts route answers with
// How far this computer's clock may be ahead of Glitchless Cloud's, whose clock dates the sends: a subscription starts
// this long before it was asked for, so a send in the moment it starts isn't taken for one before it.
const CLOCK_SKEW_MS = 2000;

const GAME_ARG = { game: { type: 'string', description: 'The game, by name or id (glitchless_list_games lists them).' } };
const GAME_ID = { type: 'string', description: "The game's id in Glitchless: pass it as game to the tools." };
const NEXT = { type: 'string', description: 'What to do now, in a sentence.' };

function note(entry) {
  const file = process.env.GLITCHLESS_EVENTS_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch {}
}

// Who is asking, as the connection says: its protocol version and the client's name and version.
const who = (server) => ({ protocol: server.getNegotiatedProtocolVersion?.() ?? null, client: server.getClientVersion?.() ?? null });

// A handshake, once per protocol version and client a server sees (the capabilities are read more than once).
const seen = new WeakMap();
export function noteHandshake(server) {
  const w = who(server);
  if (!w.protocol && !w.client) return;
  const key = JSON.stringify(w);
  const keys = seen.get(server) ?? new Set();
  seen.set(server, keys);
  if (keys.has(key)) return;
  keys.add(key);
  note({ method: 'handshake', ...w });
}

const invalid = (message) => new ProtocolError(ProtocolErrorCode.InvalidParams, message);

// The game `want` names (id, else name in any case), from a fresh list.
async function findGame(want) {
  const { games = [] } = await agent('GET', '/games');
  const hit = games.find((g) => g.id === want) ?? games.find((g) => g.name.toLowerCase() === String(want).toLowerCase());
  if (!hit) throw invalid(`No game called "${want}" in this workspace. Games: ${games.map((g) => g.name).join(', ') || 'none yet'}.`);
  return hit;
}

// ── game.first_play ──
const WAITING = 'fp1:waiting';
const DONE = 'fp1:done';
const played = (game) => (game.services ?? []).length > 0;

const FIRST_PLAY = {
  descriptor: {
    name: 'game.first_play',
    description:
      "Fires once, when a game in this workspace that hasn't sent Glitchless any play gets its first session (a player's, a tester's or a bot's). Subscribe after adding Glitchless to a game, then run the game or ship a build. When it fires, check that the play arrived as the game sends it with glitchless_triage, then design the game's dashboard with glitchless_set_dashboard. A game that has already sent play can't fire it: subscribing to one is refused and says so.",
    delivery: ['poll', 'push'],
    inputSchema: { type: 'object', properties: GAME_ARG, required: ['game'], additionalProperties: false },
    payloadSchema: { type: 'object', properties: { game_id: GAME_ID, next: NEXT }, required: ['game_id', 'next'] },
  },
  readCursor: (cursor) => {
    if (cursor !== WAITING && cursor !== DONE) throw invalid('That cursor is not one this server gave: start again with cursor null.');
    return cursor;
  },
  finished: (cursor) => cursor === DONE,
  // A null cursor starts it: no events, as the extension says, and refused if the game has already played. Once its
  // event has gone out it reads nothing more.
  async check({ game: want, cursor }) {
    if (cursor === DONE) return { events: [], cursor: DONE };
    const game = await findGame(want);
    if (cursor === null) {
      if (played(game)) throw invalid(`${game.name} has already sent play, so its first play can't fire: read what it sent with glitchless_triage (game: ${game.id}).`);
      return { events: [], cursor: WAITING };
    }
    if (!played(game)) return { events: [], cursor: WAITING };
    const event = {
      eventId: `first_play:${game.id}`,
      name: 'game.first_play',
      timestamp: new Date().toISOString(),
      data: { game_id: game.id, next: `Check that the play arrived as the game sends it with glitchless_triage (game: ${game.id}), then design its dashboard with glitchless_set_dashboard.` },
      cursor: DONE,
    };
    return { events: [event], cursor: DONE };
  },
};

// ── alert.fired ──
const RULES = ['crashes', 'new_error', 'release', 'quiet', 'quiet_back', 'store', 'plan', 'weekly', 'test'];
// An ID-like token: no spaces, so no sentence a game sent can ride along in a finding (a release's names versions).
const TOKEN = /^[A-Za-z0-9._:-]{1,80}$/;
const hash = (e) => crypto.createHash('sha256').update(`${e.rule ?? ''}\n${e.key ?? ''}`).digest('hex').slice(0, 12);
const alertCursor = (g, at, keys) => `al1.${Buffer.from(JSON.stringify({ g, at, k: [...keys] })).toString('base64url')}`;

const ALERT = {
  descriptor: {
    name: 'alert.fired',
    description:
      "Fires each time one of a game's alerts is sent to its webhook or email: crashes (more players crash than usual), new_error (a new error spreading), release (the newest version worse than the one before), quiet (the game went quiet) and quiet_back (it came back), store (a store limit that cuts its visibility), plan (the plan's limit), weekly (the Monday summary of findings worth fixing), or test (a test alert, from Settings → Alerts or glitchless_set_alerts with test: true, where nothing happened to players). Only alerts that are sent fire it, so the game needs a webhook or alert email and the rule on: glitchless_alerts says which. Glitchless checks alerts every 15 minutes, so one arrives within about 16 minutes of what set it off, and a test alert within a minute. When it fires, read what happened with glitchless_alerts and the finding with glitchless_triage before changing anything.",
    delivery: ['poll', 'push'],
    inputSchema: { type: 'object', properties: GAME_ARG, required: ['game'], additionalProperties: false },
    payloadSchema: {
      type: 'object',
      properties: {
        game_id: GAME_ID,
        rule: { type: 'string', enum: [...RULES, 'other'], description: 'Which alert: its rule in glitchless_alerts.' },
        finding: { type: ['string', 'null'], description: "The finding it is about, as glitchless_triage and glitchless_mark_known name it, or null." },
        test: { type: 'boolean', description: 'A test alert: nothing happened to players.' },
        next: NEXT,
      },
      required: ['game_id', 'rule', 'finding', 'test', 'next'],
    },
  },
  readCursor: (cursor) => {
    try {
      const c = JSON.parse(Buffer.from(String(cursor).replace(/^al1\./, ''), 'base64url').toString());
      if (String(cursor).startsWith('al1.') && typeof c.g === 'string' && Number.isFinite(c.at) && Array.isArray(c.k)) return c;
    } catch {}
    throw invalid('That cursor is not one this server gave: start again with cursor null.');
  },
  finished: () => false,
  // A null cursor starts it when it was asked for (startedAt), with no read of the sends. Then each send logged since is
  // an event, oldest first: at most maxEvents (hasMore says there are more), none older than maxAgeMs (passed over, the
  // cursor still moves on).
  async check({ game: want, cursor, maxAgeMs, maxEvents, startedAt = Date.now() }) {
    const pos = cursor === null ? null : ALERT.readCursor(cursor);
    if (!pos) return { events: [], cursor: alertCursor((await findGame(want)).id, startedAt - CLOCK_SKEW_MS, []) };
    const id = pos.g;
    const { log = [] } = await agent('GET', `/games/${encodeURIComponent(id)}/alerts`);
    const sends = log.filter((e) => Number.isFinite(e?.at)).sort((a, b) => a.at - b.at);
    const had = new Set(pos.k);
    const fresh = sends.filter((e) => e.at > pos.at || (e.at === pos.at && !had.has(hash(e))));
    const truncated = log.length >= ALERT_LOG && sends.length > 0 && sends[0].at > pos.at;
    const floor = maxAgeMs > 0 ? Date.now() - maxAgeMs : -Infinity;
    let at = pos.at;
    let keys = new Set(pos.k);
    const events = [];
    let hasMore = false;
    for (const e of fresh) {
      if (maxEvents > 0 && events.length >= maxEvents) {
        hasMore = true;
        break;
      }
      if (e.at !== at) [at, keys] = [e.at, new Set()];
      keys.add(hash(e));
      if (e.at < floor) continue;
      const rule = RULES.includes(e.rule) ? e.rule : 'other';
      const finding = typeof e.finding === 'string' && TOKEN.test(e.finding) ? e.finding : null;
      const next = e.test
        ? `A test alert: nothing happened to players. glitchless_alerts (game: ${id}) shows whether each channel got it.`
        : `Read what happened with glitchless_alerts (game: ${id})${finding ? `, then finding ${finding} in glitchless_triage (game: ${id})` : ''}, before changing anything.`;
      events.push({
        eventId: `alert:${id}:${e.at}:${hash(e)}`,
        name: 'alert.fired',
        timestamp: new Date(e.at).toISOString(),
        data: { game_id: id, rule, finding, test: Boolean(e.test), next },
        cursor: alertCursor(id, at, keys),
      });
    }
    return { events, cursor: alertCursor(id, at, keys), truncated, hasMore };
  },
};

const TYPES = new Map([FIRST_PLAY, ALERT].map((t) => [t.descriptor.name, t]));
export const EVENT_TYPES = [...TYPES.values()].map((t) => t.descriptor);

// A subscription's params, checked as the extension says (InvalidParams for arguments that don't fit, NotFound for a
// name it doesn't know), its cursor read.
function subscription(p) {
  const type = TYPES.get(p.name);
  if (!type) throw new ProtocolError(NOT_FOUND, `No event called "${p.name}": events/list lists them.`, { kind: 'event' });
  const game = p.arguments?.game;
  if (typeof game !== 'string' || !game.trim()) throw invalid(`${p.name} needs arguments.game: the game, by name or id.`);
  const extra = Object.keys(p.arguments ?? {}).filter((k) => k !== 'game');
  if (extra.length) throw invalid(`${p.name} takes only game, not ${extra.join(', ')}.`);
  if (p.cursor != null) type.readCursor(p.cursor);
  return { type, game: game.trim(), cursor: p.cursor ?? null, maxAgeMs: p.maxAgeMs, maxEvents: p.maxEvents, startedAt: Date.now() };
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });

const params = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.number().optional(),
  maxEvents: z.number().optional(),
});

// events/list, events/poll and events/stream on a server (its low-level Server).
export function serveEvents(server, { limits = EVENT_LIMITS } = {}) {
  const checkMs = (name) => (typeof limits.checkMs === 'number' ? limits.checkMs : limits.checkMs[name]);
  note({ method: 'started', pid: process.pid });
  const logged = (method, handler) => async (p, ctx) => {
    note({ method, id: ctx?.mcpReq?.id ?? null, ...who(server), envelope: ctx?.mcpReq?.envelope ?? null, params: p });
    try {
      const result = await handler(p, ctx);
      note({ method, id: ctx?.mcpReq?.id ?? null, result: method === 'events/list' ? { events: result.events.map((e) => e.name) } : result });
      return result;
    } catch (err) {
      note({ method, id: ctx?.mcpReq?.id ?? null, error: { code: err.code ?? null, message: err.message } });
      throw err;
    }
  };

  server.setRequestHandler('events/list', { params: z.looseObject({ cursor: z.string().optional() }).optional() }, logged('events/list', () => ({ resultType: 'complete', events: EVENT_TYPES })));

  server.setRequestHandler(
    'events/poll',
    { params },
    logged('events/poll', async (p) => {
      const sub = subscription(p);
      const { events, cursor, truncated = false, hasMore = false } = await sub.type.check(sub);
      return { resultType: 'complete', events, cursor, truncated, hasMore, nextPollMs: checkMs(p.name) };
    }),
  );

  // Push: refused at once like a poll would be (no stream opens), else confirmed with notifications/events/active
  // (and, from a client's saved cursor, what came since), then each event as it comes and a heartbeat whenever
  // heartbeatMs passes without one, until the client cancels. A failed read is a notifications/events/error and the
  // stream goes on; a gap (truncated) is a fresh notifications/events/active. A finished subscription only beats.
  server.setRequestHandler(
    'events/stream',
    { params: params.extend({ heartbeatMs: z.number().optional() }) },
    logged('events/stream', async (p, ctx) => {
      const sub = subscription(p);
      const every = checkMs(p.name);
      const first = await sub.type.check({ ...sub, maxEvents: undefined });
      let cursor = first.cursor;
      const signal = ctx.mcpReq.signal;
      const _meta = { [SUBSCRIPTION]: ctx.mcpReq.id };
      const send = (method, payload) => {
        note({ method, id: ctx.mcpReq.id, params: payload });
        return ctx.mcpReq.notify({ method, params: { ...payload, _meta } }).catch(() => {});
      };
      await send('notifications/events/active', { cursor, truncated: Boolean(first.truncated), heartbeatMs: limits.heartbeatMs });
      for (const e of first.events) await send('notifications/events/event', e);
      let nextCheck = Date.now() + every;
      let beatAt = Date.now() + limits.heartbeatMs;
      while (!signal.aborted) {
        const reading = !sub.type.finished(cursor);
        await sleep(Math.max(0, Math.min(reading ? nextCheck : Infinity, beatAt) - Date.now()), signal);
        if (signal.aborted) break;
        if (reading && Date.now() >= nextCheck) {
          try {
            const next = await sub.type.check({ ...sub, cursor, maxEvents: undefined });
            cursor = next.cursor;
            if (next.truncated) await send('notifications/events/active', { cursor, truncated: true, heartbeatMs: limits.heartbeatMs });
            for (const e of next.events) {
              await send('notifications/events/event', e);
              beatAt = Date.now() + limits.heartbeatMs;
            }
          } catch (err) {
            await send('notifications/events/error', { error: { code: -32603, message: 'UpstreamError', data: { reason: String(err.message).slice(0, 300) } } });
          }
          nextCheck = Date.now() + every;
        }
        if (Date.now() >= beatAt) {
          await send('notifications/events/heartbeat', { cursor });
          beatAt = Date.now() + limits.heartbeatMs;
        }
      }
      return { resultType: 'complete', _meta };
    }),
  );
}
