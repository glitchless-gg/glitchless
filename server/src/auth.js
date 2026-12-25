// Who may write to and read from which project.
//
// The server never decides tenancy itself: createApp({ auth }) takes two hooks, so the same code runs
// as the open-source single-project server (envAuth below) and as the hosted service, whose control
// plane resolves hashed per-project keys and Auth0/Cognito sessions.
//
//   resolveIngest(token, req) → { projectId, keyId?, rps? }
//     `token` is the public client token from POST /v1/intake?token=…  It ships inside game builds,
//     so it is write-only: a reader hook must never accept it. `keyId` names the key for rate limiting
//     (defaults to the token itself; pass a hash or database id instead of keeping raw tokens around).
//     `rps` overrides the per-key ingest rate (requests per second, per server process; 0 = unlimited).
//
//   resolveReader(req) → { projectId, scopes, keyId?, rps?, person?, replayRps?, share? }
//     Optional replayRps limits uncached session detail queries per person, project and process.
//     For every other /v1/ route except /v1/health, jam rooms' (their own checks) and the PUT to an upload link
//     (upload-links.js: its token is its credential). Scopes: see SCOPES below. `rps` rate-limits the
//     reader per `keyId`, as for ingest. `share: { service, page, from?, to? }` makes it a share reader: a
//     read-only link to one board page that anyone may hold. It may only GET that board and the `services`
//     query (its service only), over at most SHARE_MAX_DAYS, with session and player ids, devices, stacks,
//     breadcrumbs and live events left out of the board's panels; it is rate limited (DEFAULT_SHARE_RPS) by
//     default. With `from` and `to` (ms) the link is pinned: it always answers that window, whatever the
//     request asks for. Its board counts players' sessions only, unless `bots: true` (a link showing what bots
//     found when they played a game no player has yet, such as Glitchless Cloud's claim links): then every session.
//
// Two optional hooks let a host put limits on intake (the hosted service uses them for its plans):
//
//   admitIntake(writer, events) → { events, dropped?, reason? }
//     After a batch is parsed and before it's stored. Return the events to keep (all, some or none) and,
//     if any were dropped, how many and why. Dropped events are not stored, shown live or exported, and
//     the client still gets 202 with { accepted, dropped, reason }, so it doesn't send them again.
//     It runs for every copy of a batch a game sends again, before the repeat is found: count in recordIntake, not here.
//   recordIntake(writer, events)
//     After the kept events are stored, before the 202 goes out. A failure is logged, not returned.
//
// `writer` is what resolveIngest returned, so it can carry anything those hooks need.
//
// All may be async. To refuse, throw (or reject with) AuthError(status, message): 401 for a missing
// or unknown credential, 403 for a known one that isn't allowed. The resolved projectId is the only
// tenancy boundary: events are stamped with it and stored under it, and queries only ever read it.
// Client-sent fields such as `service` pick data within a project, never across projects.

import crypto from 'node:crypto';

export const DEFAULT_PROJECT = 'default';
// read: queries; delete: clear a game's data; dashboard: save or reset a game's dashboard (board.js);
// sourcemaps: upload a web build's source maps, so its errors show original files and lines.
export const SCOPES = ['read', 'delete', 'dashboard', 'sourcemaps'];
export const DEFAULT_INGEST_RPS = 1000;
// Requests per second for a share reader that names no `rps` of its own (per keyId, per process).
export const DEFAULT_SHARE_RPS = 10;
// The longest window a share reader reads, in days (pinned or not).
export const SHARE_MAX_DAYS = 30;

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Project ids end up inside storage keys, so keep them to a safe alphabet (no '#', '/', '|').
export function isProjectId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
}

// The open-source default: one fixed project, public client tokens for intake, and an optional read
// key for everything else. No read key means reads are open, as they always were for local use.
export function defaultAuth({ clientTokens = ['gl_pub_dev'], apiKey = null, projectId = DEFAULT_PROJECT, ingestRps = DEFAULT_INGEST_RPS } = {}) {
  if (apiKey && clientTokens.includes(apiKey)) throw new Error('GLITCHLESS_API_KEY must not also be a public client token');
  const readKey = apiKey ? digest(apiKey) : null;
  return {
    resolveIngest(token) {
      if (clientTokens.length && !clientTokens.includes(token)) throw new AuthError(403, 'invalid client token');
      return { projectId, rps: ingestRps };
    },
    resolveReader(req) {
      if (readKey) {
        const given = req.headers['x-glitchless-api-key'] || new URL(req.url, 'http://local').searchParams.get('api_key');
        if (!given || !crypto.timingSafeEqual(digest(given), readKey)) throw new AuthError(401, 'missing or invalid x-glitchless-api-key');
      }
      return { projectId, scopes: SCOPES };
    },
  };
}

// defaultAuth configured from GLITCHLESS_CLIENT_TOKENS, GLITCHLESS_API_KEY and GLITCHLESS_INGEST_RPS.
export function envAuth(env = process.env) {
  const rps = Number(env.GLITCHLESS_INGEST_RPS);
  return defaultAuth({
    clientTokens: (env.GLITCHLESS_CLIENT_TOKENS || 'gl_pub_dev').split(',').map((s) => s.trim()).filter(Boolean),
    apiKey: env.GLITCHLESS_API_KEY || null,
    ingestRps: env.GLITCHLESS_INGEST_RPS != null && env.GLITCHLESS_INGEST_RPS !== '' && Number.isFinite(rps) ? rps : DEFAULT_INGEST_RPS,
  });
}

// Token bucket per key, in memory: a brake on a leaked or looping client, not billing. Each server
// process counts on its own. Bursts of up to 2 s worth of requests are allowed.
export class RateLimiter {
  constructor({ maxKeys = 10_000, now = Date.now } = {}) {
    this.buckets = new Map();
    this.maxKeys = maxKeys;
    this.now = now;
  }

  // → 0 when allowed, otherwise the seconds to wait before retrying.
  take(key, rps) {
    if (!(rps > 0) || rps === Infinity) return 0;
    const now = this.now();
    const burst = rps * 2;
    let b = this.buckets.get(key);
    if (b) this.buckets.delete(key);
    else b = { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * rps);
    b.at = now;
    this.buckets.set(key, b); // re-insert: Map order doubles as least-recently-used order
    if (this.buckets.size > this.maxKeys) this.buckets.delete(this.buckets.keys().next().value);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - b.tokens) / rps));
  }
}

function digest(s) {
  return crypto.createHash('sha256').update(String(s)).digest();
}
