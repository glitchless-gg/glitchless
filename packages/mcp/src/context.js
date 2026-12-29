// What every Glitchless MCP tool shares: the connection to the Glitchless API it reads and writes, the helpers that
// shape a tool's reply, and the list of tools. Each area's tools live in tools/<area>.js and define themselves on
// import; createServer() builds a server from them, once for stdio (index.js) or once per HTTP request (http.js).

import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { SETUP_URL, connectedStores, nextStep, noGames } from './next-steps.js';
import { serveSkills } from './served-skills.js';
import { EVENTS, serveEvents, noteHandshake } from './events.js';
import { TASKS, declaresTasks, runAsTask, serveTasks } from './tasks.js';

export const VERSION = '0.28.3';

// Where `glitchless-mcp login` keeps its workspace key: { url, token, workspace: { id, name }, scopes }.
export const CREDENTIALS_FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'glitchless', 'credentials.json');
export function readCredentials() {
  try {
    return JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8'));
  } catch {
    return null;
  }
}

// A connection: the Glitchless API an agent reaches and the key it reaches it with. A game key (gl_sk_…) reaches one
// game; a workspace key (gl_ws_…) every game in its workspace, and then every tool takes `game`. `game` is the one
// the agent last named, which only stdio keeps (projectFor); `fetch` is how requests go out (Glitchless Cloud answers
// its own MCP requests in-process).
// client: the name the app signed in under; clientHost: the host its OAuth sign-in answers on (Glitchless Cloud's
// hosted server knows both from the bearer token).
export function connection({ base, apiKey = '', service = '', game = '', fetch = globalThis.fetch, client = '', clientHost = '' }) {
  return { base: String(base).replace(/\/$/, ''), apiKey, service, game, fetch, client, clientHost, games: null };
}

const originOf = (u) => {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

// On stdio, the one connection: GLITCHLESS_URL and GLITCHLESS_API_KEY win, else the saved sign-in. A saved key goes
// only to the server it was saved for, so pointing GLITCHLESS_URL at a meetup's own server never hands it a Glitchless
// Cloud key: the connection goes without one (an open self-hosted server needs none), and `savedFor`, the origin the
// sign-in is for, says why on a 401. Over HTTP each request runs with the connection its bearer token gives
// (createServer's `connection`).
export function stdioConnection(env = process.env) {
  const saved = env.GLITCHLESS_API_KEY ? null : readCredentials();
  const savedAt = saved?.token ? originOf(saved.url) : null;
  const fits = Boolean(saved?.token) && (!env.GLITCHLESS_URL || (savedAt !== null && originOf(env.GLITCHLESS_URL) === savedAt));
  return {
    ...connection({
      base: env.GLITCHLESS_URL || (fits ? saved.url : '') || 'http://localhost:7777',
      apiKey: env.GLITCHLESS_API_KEY || (fits ? saved.token : ''),
      service: env.GLITCHLESS_SERVICE || '',
      game: env.GLITCHLESS_GAME || '',
    }),
    savedFor: saved?.token && !fits ? (savedAt ?? String(saved.url)) : null,
  };
}
const local = stdioConnection();
const connections = new AsyncLocalStorage();
const conn = () => connections.getStore() ?? local;

export const base = () => conn().base;
export const apiKey = () => conn().apiKey;
export const defaultService = () => conn().service;
export const isWorkspace = () => conn().apiKey.startsWith('gl_ws_');

// After a sign-in from inside the agent (glitchless_sign_in): the running server switches to the new key.
export function useCredentials({ url, token }) {
  Object.assign(local, { base: String(url).replace(/\/$/, ''), apiKey: token, games: null, savedFor: null });
}

// What a 401 adds when the saved sign-in was kept from this server: where it's for, and how to give this one a key.
function signInHint(status) {
  const { savedFor, base: at } = conn();
  return status === 401 && savedFor ? ` The saved sign-in is for ${savedFor} and isn't sent to another server: set GLITCHLESS_API_KEY for ${at}.` : '';
}

// A request to this connection's API. fetch says only "fetch failed" when it can't reach the server: on this computer,
// say which address it tried and what to do about it.
async function send(p, init) {
  const c = conn();
  try {
    return await c.fetch(`${c.base}${p}`, init);
  } catch (err) {
    if (calls.getStore()?.remote || errorKind(err) !== 'network') throw err;
    const next = c.savedFor
      ? `GLITCHLESS_URL points there, and the saved sign-in is for ${c.savedFor}: start that server, or take GLITCHLESS_URL out to use the saved sign-in.`
      : isWorkspace()
        ? 'Check the network connection, then call again.'
        : "Check that it's running and that GLITCHLESS_URL is right, or for Glitchless Cloud connect with glitchless_sign_in.";
    throw kinded(`Can't reach the Glitchless server at ${c.base} (${err.cause?.code || err.cause?.message || err.message}). ${next}`, 'network');
  }
}

// The games a workspace key reaches, cached briefly.
export async function workspaceGames(fresh = false) {
  const c = conn();
  if (!fresh && c.games && Date.now() - c.games.at < 30_000) return c.games.list;
  const { games: list, intake, plan } = await agent('GET', '/games');
  c.games = { at: Date.now(), list, intake, plan };
  return list;
}

// The intake address games send to, as the last game list gave it.
export const workspaceIntake = () => conn().games?.intake ?? null;

// The plan's room for games, as the last game list gave it: { name, games, limit, full? } (full: why there's no room
// for another, and what makes some), or null from a server that has no plans.
export const workspacePlan = () => conn().games?.plan ?? null;

// How to add Glitchless to a game, in any engine (next-steps.js).
export { SETUP_URL };

// Whether an agent asks the person before it sends the Glitchless team feedback (glitchless_feedback). Off, as
// Cloudflare's agent feedback is: the agent sends, tells the person what it sent at the end of its turn, and never
// sends once they've said not to. The tool's description and the server's instructions both take the sentence from
// here; the skills and the setup prompt only name the tool, so asking first is this one line.
//
// An app of OpenAI's that signs in to the hosted server (ChatGPT) always asks first: their plugin review holds that a
// tool acts only within what the person asked for (18 December 2026). An app is theirs by the host its sign-in answers
// on, or by the name it signed in under (ChatGPT, OpenAI, Codex), which Glitchless Cloud's sign-in takes only from
// their own hosts or the person's own computer: an app that isn't theirs can only make itself ask first. On stdio nothing says which app runs it, so it doesn't change there.
export const FEEDBACK_ASKS_FIRST = false;
const OPENAI_NAME = /\b(chat ?gpt|openai|codex)\b/i;
const OPENAI_HOST = /(^|\.)(chatgpt\.com|openai\.com)$/i;
export const openAiApp = (c) => Boolean(c) && (OPENAI_NAME.test(c.client || '') || OPENAI_HOST.test(c.clientHost || ''));
export const feedbackAsksFirst = (c = null) => FEEDBACK_ASKS_FIRST || openAiApp(c);
export const feedbackConsent = (c = null) =>
  feedbackAsksFirst(c) ? 'Ask the person before sending each one, showing what you would send.' : 'You may send one without asking first, but never once the person has said not to.';

// Whether this call's connection shows the tools that need the manage scope (over HTTP, by the scopes the person gave
// it; on stdio every tool shows).
export const canManage = () => {
  const scopes = calls.getStore()?.scopes;
  return !scopes || scopes.includes('manage');
};

// The same for the dashboard scope: saving a dashboard, its look and pictures.
export const canSaveDashboards = () => {
  const scopes = calls.getStore()?.scopes;
  return !scopes || scopes.includes('dashboard');
};

// Whether this call's connection may delete games: over HTTP, by the scopes its token carries (a token can carry fewer
// than its key); on stdio, Glitchless Cloud decides by the key.
export const canDeleteGames = () => {
  const scopes = calls.getStore()?.scopes;
  return !scopes || scopes.includes('delete_games');
};

// Where an agent gets the steps that add Glitchless to a game's code, as the end of a sentence: from
// glitchless_create_game (setup-guide.js) where the connection has it, else the setup prompt.
export const setupSteps = () =>
  canManage() ? "glitchless_create_game with the game's name and its engine (or files: what's in the game's folder) returns the steps for that engine" : `the setup steps are at ${SETUP_URL}`;

// The game a call is about, with a workspace key: the one it names (by name or id), else on stdio the one the last call
// named, else GLITCHLESS_GAME, else the workspace's only game of its own, else its demo game. With two or more games of
// its own and none named, the call asks which.
//
// Over HTTP no call's game is kept for the next (a server's own GLITCHLESS_GAME still counts: it's set, not kept). The hosted server answers each request on whichever of many instances
// gets it, and one sign-in serves every conversation the person has: a game kept in memory went with the instance, or
// carried one conversation's game into another's. With the default below, that would read (or write) the wrong game
// without a word, so a call names its game or gets the default, the same on every instance.
//
// The default is decided on the workspace's games as they are now, not on the list kept for 30 seconds: a second game
// made since (on another instance, in the dashboard, in another conversation) turns it into a question, and a call
// that went on with the old list would write to the first game. A call decides its game once: every query it makes
// reads that game, even when the list runs out in the middle or its queries run at once. On stdio, a game a call
// named is kept for the next; one the default gave isn't, so a call that names none asks again once a second game is
// made.
//
// exact: a game's own name or id only, for a call that deletes or renames it.
export function projectFor(game, { exact = false } = {}) {
  const call = calls.getStore();
  if (!call) return decideGame(game, exact);
  const key = game || conn().game || '';
  call.projects ??= new Map();
  if (!call.projects.has(key)) call.projects.set(key, decideGame(game, exact));
  return call.projects.get(key);
}

async function decideGame(game, exact) {
  const c = conn();
  const keeps = !calls.getStore()?.remote;
  const want = game || c.game;
  let list = await workspaceGames(!want);
  const pick = () => (want ? named(list, want) : defaultGame(list));
  let hit = pick();
  // A named game may be one made, or renamed, since the list was read: look again.
  if (!hit && want) {
    list = await workspaceGames(true);
    hit = pick();
  }
  // A service one game sends as, which is what answers call a game ("Findings for zoomies"): that game, and the call
  // reads that service of it (resolveService). It isn't kept for later calls, which would read the game's latest one.
  if (!hit && want && !exact) {
    const sends = byService(list, want);
    if (sends) {
      const call = calls.getStore();
      if (call) call.service = String(want).toLowerCase();
      return sends.id;
    }
  }
  if (!list.length) throw new NothingYet('no_games', noGames(await agent('GET', '/whoami').catch(() => null), workspaceIntake() ?? base()));
  if (!hit && want) throw kinded(`No game called "${want}" in this workspace. Games: ${list.map(withServices).join(', ')}.`, 'game_not_found');
  if (!hit) {
    const own = list.filter((g) => !g.demo).map((g) => `"${g.name}"`);
    const demo = list.find((g) => g.demo);
    throw kinded(`Name the game this is about with game: ${own.join(', ')}${demo ? `, or "${demo.name}" for the demo game's sample play` : ''}.${keeps ? '' : " Name it in every call: one call's game isn't kept for the next."}`, 'game_not_named');
  }
  if (keeps && want) c.game = hit.id;
  return hit.id;
}

// The game in a list that `want` names: by id, else by name in any case.
const named = (list, want) => list.find((g) => g.id === want) ?? list.find((g) => g.name.toLowerCase() === String(want).toLowerCase());

// A game's name, with what it sends as when that's several services: the one an agent looked for may be among them.
const withServices = (g) => (g.services?.length > 1 ? `${g.name} (sends as ${g.services.map((s) => s.service ?? s).join(', ')})` : g.name);

// The one game in a list that sends as the service `want`; null when none does, or several.
const byService = (list, want) => {
  const hits = list.filter((g) => g.services?.some((s) => (s.service ?? s) === String(want).toLowerCase()));
  return hits.length === 1 ? hits[0] : null;
};

// The game a call that names none reads: the workspace's only game of its own, else (only the demo) the demo game,
// else none (two or more of its own, or no games).
export function defaultGame(list) {
  const own = list.filter((g) => !g.demo);
  return own.length === 1 ? own[0] : own.length ? null : (list.find((g) => g.demo) ?? null);
}

// What a call that names no game reads, by this list, as projectFor decides it (glitchless_list_games says it): the
// game GLITCHLESS_GAME names or, on stdio, the one the last call named (want), else defaultGame. → { want, hit }: hit
// is null when want isn't in the list, or when the workspace has two or more games of its own and nothing is set.
export function unnamedGame(list) {
  const want = conn().game || null;
  return { want, hit: (want ? (named(list, want) ?? byService(list, want)) : defaultGame(list)) ?? null };
}

// The name of the game a call is about (projectFor's id), for a write's answer to say which game it changed. The write
// has happened by then, so a game list that can't be read only leaves the id.
export async function gameName(pid) {
  const list = await workspaceGames().catch(() => []);
  return list.find((g) => g.id === pid)?.name ?? pid;
}

// After a game is deleted: later calls don't fall back to it.
export function forgetGame(id) {
  const c = conn();
  if (c.game === id) c.game = null;
}

// The app this call comes from, as it named itself connecting (MCP's clientInfo): { name, version }. A server over
// HTTP is made anew for each request, so a client that said it only when it connected (before the 2026-07-28 protocol)
// is named by its connection instead (the hosted server's: the OAuth client's name), with no version.
export const clientApp = () => {
  const info = calls.getStore()?.server?.server.getClientVersion?.();
  return { name: info?.name || conn().client || null, version: info?.name ? info.version || null : null };
};

// A workspace key names the game in x-glitchless-project. A key for one game sends the game a call names (or
// GLITCHLESS_GAME) as x-glitchless-game, so Glitchless Cloud refuses it when it isn't the key's game instead of
// answering, or writing, for the key's own game.
async function headers(extra = {}) {
  const client = conn().client || clientApp().name || 'mcp';
  const named = !isWorkspace() && (calls.getStore()?.game || conn().game);
  return { 'x-glitchless-client': client, ...(apiKey() ? { 'x-glitchless-api-key': apiKey() } : {}), ...(isWorkspace() ? { 'x-glitchless-project': await projectFor(calls.getStore()?.game) } : {}), ...(named ? { 'x-glitchless-game': encodeURIComponent(named) } : {}), ...extra };
}

// A workspace key's own routes (/v1/agent/…, Glitchless Cloud).
export async function agent(method, p, body) {
  if (!isWorkspace()) throw kinded('This needs a workspace: sign in with glitchless_sign_in (or run `npx -y glitchless-mcp login`) on Glitchless Cloud.', 'needs_workspace');
  const res = await send(`/v1/agent${p}`, {
    method,
    headers: { 'x-glitchless-api-key': apiKey(), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  // The answer's code and fields go with the error, for a tool that answers one of them its own way.
  if (!res.ok) throw kinded(`${data.error || `HTTP ${res.status}`}`, answerKind(res.status, data.code), { code: data.code ?? null, data });
  return data;
}

// A read the server refused (SPEC §3): it took too long and was stopped (503), the range holds more than it can read at
// once (422), or the server is busy with other large reads (429). Told apart by the body's `reason`, since a 429 is
// also a rate limit. → the error to give the agent, with what to do next in a tool's own terms, or null for any other
// answer.
const SMALLER = 'Call again with a smaller hours (for example 168, a week), then widen it if you need more.';
function refusal(res, text) {
  if (res.status !== 503 && res.status !== 429 && res.status !== 422) return null;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (data?.reason === 'deadline' && res.status === 422) return kinded(`This window holds more than Glitchless can read at once, so it wasn't read. ${SMALLER}`, 'deadline');
  if (data?.reason === 'deadline') {
    const after = String(data.error).match(/[\d.]+ seconds?/)?.[0];
    return kinded(`This window was too big to read: Glitchless stopped the read${after ? ` after ${after}` : ''}. ${SMALLER}`, 'deadline');
  }
  if (data?.reason === 'busy' && data.behind === 'own') {
    return kinded('Another large read of yours (a tool call running at the same time) was still running, so this one waited for it and ran out of time. Nothing is wrong with the call: make it again once the other call has answered, one call at a time, or with a smaller hours.', 'busy_own');
  }
  if (data?.reason === 'busy') {
    const wait = Number(res.headers.get('retry-after')) || 5;
    return kinded(`Glitchless is busy with other large reads right now. Nothing is wrong with the call: make it again in ${wait} second${wait === 1 ? '' : 's'}, or now with a smaller hours.`, 'busy');
  }
  return null;
}

// The hosted server answers a tool call within one web request, however many reads the tool makes, and each read has
// the server's 25 seconds of its own. So a call that has used this long gives up the read it is waiting on and says
// why, where the agent would otherwise get a dropped connection. (The read itself stops at the server's deadline.)
export const CALL_LIMITS = { ms: 27_000 };
function withinCall(read) {
  const call = calls.getStore();
  if (!call?.remote) return read;
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(kinded(`This window was too big to read in one call: its reads took more than ${Math.round(CALL_LIMITS.ms / 100) / 10} seconds together (waiting for any other large read of yours running at the same time included), so the call was stopped. ${SMALLER} Make large calls one at a time.`, 'call_timeout')), Math.max(0, CALL_LIMITS.ms - (Date.now() - call.startedAt)));
  });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

export async function query(name, params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, String(v));
  const res = await withinCall(send(`/v1/query/${name}?${qs}`, { headers: await headers() }));
  if (!res.ok) {
    const text = await res.text();
    throw refusal(res, text) ?? kinded(`Glitchless API ${name} → HTTP ${res.status}: ${text.slice(0, 200)}${signInHint(res.status)}`, `http_${res.status}`);
  }
  const data = await res.json();
  const call = calls.getStore();
  // A key's collection notice belongs to this call only. It is independent of the cached query body and
  // must also reach callers that named a service explicitly, skipping the services lookup.
  if (call?.reads && ['services', 'findings', 'versions'].includes(name)) {
    const raw = res.headers?.get?.('x-glitchless-collection');
    try {
      call.collection = raw ? JSON.parse(raw) : null;
    } catch {
      call.collection = null;
    }
  }
  if (call && data?.meta) Object.assign(call, { meta: data.meta, from: params.from });
  return data;
}

// The tool call being answered: the game it names, the server answering it, the scopes its connection shows tools for
// (over HTTP), whether its tool only reads, the meta of its last query, for windowNote(), and its task when it runs as
// one (tasks.js).
const calls = new AsyncLocalStorage();

// Use fixed explanations even with a custom intake. A recent rate limit can delay data while uploads
// continue. A pause means new events are permanently missing, including Studio playtests.
export function collectionNote(status = calls.getStore()?.collection) {
  const time = (iso) => typeof iso === 'string' && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString() : null;
  const at = time(status?.observed_at);
  const reset = time(status?.resets_at);
  if (status?.reason === 'rate_limit') return `Intake recently rate limited uploads (HTTP 429${at ? ` at ${at}` : ''}). Retried batches may arrive late. If this continues, send larger batches less often.`;
  if (status?.reason === 'bot_limit') return `The bot session allowance is exhausted${reset ? ` until ${reset}` : ''}. Only synthetic sessions are affected. Players and testers can still report.`;
  const why = {
    plan_limit: 'the workspace used its play session allowance. An Owner can upgrade to Indie at https://app.glitchless.gg/?plan=indie or',
    cap: 'the workspace reached its session cap. An Owner can raise or remove the cap',
    spike_hold: 'spike protection is on. An Owner can choose Keep counting or set a higher cap',
  };
  if (typeof status?.reason !== 'string' || !Object.hasOwn(why, status.reason)) return '';
  return `Data collection paused because ${why[status.reason]} in Plan & billing${reset ? ` or wait for the reset at ${reset}` : ''}. Players may still be playing. New events and playtests are discarded during the pause (HTTP 202, ${status.reason}). Stored results may be incomplete.`;
}

// How a tool that takes a while says what it's doing, and hears that it should stop. log(message) is a progress
// notification on the call when its client gave a progressToken, or the task's statusMessage when the call runs as a
// task. signal, only when the call runs as a task, fires when the client cancels the task (or the call, before it
// answered). A call that isn't a task keeps running when its client gives up on it, as it always has: a client whose
// tool timeout cancels a long playtest still gets its baseline saved.
//
// cantStop() says the work ignores signal (an older glitchless-playtest), so a cancelled task says so instead of
// claiming the run stopped.
export function callProgress(ctx) {
  const task = calls.getStore()?.task;
  if (task) return { log: task.update, signal: task.signal, cantStop: task.cantStop };
  const token = ctx?.mcpReq?._meta?.progressToken;
  let step = 0;
  const log = (message) => {
    if (token != null) ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken: token, progress: ++step, message } }).catch(() => {});
  };
  return { log, signal: undefined, cantStop: () => {} };
}

// Whether this call's client can ask the person something while the call runs (MCP elicitation): mode 'form', fields
// to fill in, or 'url', a page to open. A tool asks by returning inputRequired(…): a client on the 2026-07-28 protocol
// asks the person and calls again with the answer, and on an older connection the SDK sends the question itself and
// calls the tool again. It's read where the SDK reads it: the request's own capabilities on 2026-07-28, else what the
// client said when it connected. A server over HTTP never hears that (each request gets a server of its own, which
// couldn't take the answer either), so an older client is never asked there. A bare elicitation: {} is form only.
export function canElicit(ctx, mode = 'form') {
  const call = calls.getStore();
  const s = call?.server?.server;
  const modern = String(s?.getNegotiatedProtocolVersion?.() ?? '') >= '2026-07-28';
  const caps = modern ? ctx?.mcpReq?.envelope?.[CLIENT_CAPABILITIES_META_KEY] : call?.remote ? undefined : s?.getClientCapabilities?.();
  const e = caps?.elicitation;
  if (!e || typeof e !== 'object') return false;
  return mode === 'url' ? e.url !== undefined : e.form !== undefined || e.url === undefined;
}

// How the window was answered, when an agent should know: by day past 31 days, what is estimated, what a
// view covers, a range cut to the plan's retention.
function windowNote() {
  const { meta, from } = calls.getStore() || {};
  if (!meta) return '';
  const parts = [];
  if (meta.resolution === 'day') parts.push('answered by day: each session counts on the day it started');
  if (meta.approximate?.length) parts.push(`estimated (sketches or samples): ${meta.approximate.join(', ')}`);
  if (meta.note) parts.push(meta.note);
  if (meta.retention_days && from != null && meta.from - from > 86400e3) parts.push(`the plan keeps ${meta.retention_days} days of data, so the window starts ${new Date(meta.from).toISOString().slice(0, 10)}`);
  return parts.length ? `\n(Note: ${parts.join('; ')}.)` : '';
}

export async function write(method, p, body) {
  const res = await send(p, {
    method,
    headers: await headers({ 'content-type': 'application/json' }),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 403) throw kinded(`${data.error || 'forbidden'}. Saving a dashboard needs a key with the dashboard scope (a workspace key from glitchless_sign_in has it).`, 'http_403');
  if (!res.ok) throw kinded(`Glitchless API ${method} ${p} → HTTP ${res.status}: ${data.error || ''}${signInHint(res.status)}`, `http_${res.status}`);
  return data;
}

// A body that isn't JSON (a picture: PUT /v1/maps), with the same headers as write().
export async function upload(method, p, bytes, type) {
  const res = await send(p, { method, headers: await headers({ 'content-type': type }), body: bytes });
  const data = await res.json().catch(() => ({}));
  if (res.status === 403) throw kinded(`${data.error || 'forbidden'}. Uploading needs a key with the dashboard scope (a workspace key from glitchless_sign_in has it).`, 'http_403');
  if (!res.ok) throw kinded(`Glitchless API ${method} ${p.split('?')[0]} → HTTP ${res.status}: ${data.error || ''}${signInHint(res.status)}`, `http_${res.status}`);
  return data;
}

// Whether this call is answered by a server over HTTP (the hosted one, or `glitchless-mcp serve`), which can't read the
// agent's files: a tool that takes a file path takes its contents there instead.
export const isRemote = () => !!calls.getStore()?.remote;

// The service a call reads: the one it names (with service, or as its game: projectFor), else GLITCHLESS_SERVICE, else
// the game's most recently active one. A game that hasn't sent data has none: a read answers with what to do next
// (noData), and a write is refused with it. The service goes in lower case, as intake stores it (SPEC §2), so "Zoomies"
// from a game's init reads and saves the game that sends it, on a server too old to match it so itself.
export async function resolveService(service) {
  if (service) return service.toLowerCase();
  const call = calls.getStore();
  if (call && isWorkspace() && (call.game || !defaultService())) {
    await projectFor(call.game);
    if (call.service) return call.service;
  }
  if (defaultService()) return defaultService().toLowerCase();
  const { services, stores } = await query('services');
  if (!services?.length) throw new NothingYet('no_data', collectionNote() || await noData(stores));
  return services.sort((a, b) => b.last_seen - a.last_seen)[0].service;
}

// The first read of a tool that answers from the game's connected stores (glitchless_store, glitchless_revenue,
// glitchless_dashboard): read(svc), with the service resolveService gives. A game that has sent no play has none, but
// its stores may have numbers, so it's read with no service: the server answers from the stores alone (meta.service
// null, SPEC §3f), and reply() says so before the tool's own words. With no store connected, or a server that has none,
// there's no meta, and the call is answered with what resolveService says. → { svc, game, answer }: svc for the tool's
// other reads, game what its answer calls the game.
export async function readStores(service, read) {
  let svc = null;
  let nothing = null;
  try {
    svc = await resolveService(service);
  } catch (err) {
    if (!(err instanceof NothingYet) || err.kind !== 'no_data') throw err;
    nothing = err;
  }
  const answer = await read(svc);
  if (nothing && !answer.meta) throw nothing;
  // (A first session that came in between the two reads has a service by now.)
  svc ??= answer.meta.service;
  if (svc) return { svc, game: svc, answer };
  const call = calls.getStore();
  call.unplayed = isWorkspace() ? await gameName(await projectFor(call.game)) : 'this game';
  return { svc: null, game: call.unplayed, answer };
}

// Said before an answer that comes from the stores of a game that has sent no play (readStores), so nobody takes the
// missing sessions for players who didn't come.
function unplayedNote() {
  const game = calls.getStore()?.unplayed;
  return game ? `${game === 'this game' ? 'This game' : game} hasn't sent Glitchless any play yet, so everything here comes from the stores it's connected to: no session or player was measured. glitchless_triage says how to start measuring its play.\n\n` : '';
}

// What to do about a game with no data: with a workspace key, the game the call is about (glitchless_list_games'
// next_step for it) and the demo game to try every tool on meanwhile; anywhere else, how to add the SDK. A write (a
// dashboard saved before the game sends) can name the service the game will send as. stores: the stores the game is
// connected to, which have numbers without any play, as the services query lists them.
async function noData(stores = []) {
  const writes = !calls.getStore()?.reads;
  const service = writes ? ' To work on it before then (to save its dashboard, say), name it with service: the service its Glitchless init sends.' : '';
  if (!isWorkspace() && stores.length) return `${unplayedGame(stores)}${service} To measure its play, add the SDK: ${setupSteps()}. Data shows a few minutes after a level is played.`;
  if (!isWorkspace()) return `No game has sent Glitchless any data yet, so there's nothing to read.${service} glitchless_list_games gives each game's client token and what to do next. To add the SDK: ${setupSteps()}. Data shows a few minutes after a level is played.`;
  const pid = await projectFor(calls.getStore()?.game);
  const list = await workspaceGames();
  const game = list.find((g) => g.id === pid) ?? { id: pid, name: pid };
  const demo = list.find((g) => g.demo && g.id !== pid);
  const meanwhile = game.demo ? '' : demo ? ` Meanwhile, every tool works on the demo game, a week of sample play: game: "${demo.name}".` : canManage() ? ' Meanwhile, glitchless_create_game with demo: true adds the demo game, a week of sample play to try every tool on.' : '';
  return `${nextStep({ ...game, stores }, { intake: workspaceIntake(), sendsTo: workspaceIntake() ?? base(), manage: canManage() })}${game.demo ? '' : service}${meanwhile}`;
}

// The same for the one game of a key that doesn't know its name (glitchless_list_games says it too).
export const unplayedGame = (stores) => `This game hasn't sent Glitchless any play yet, but ${connectedStores(stores)}`;

export function range(hours = 24) {
  const to = Date.now();
  return { from: to - hours * 3600e3, to };
}

// rows: one row of each list per line (a level, an event, a match), so a long answer stays short and still reads as JSON.
export function reply(title, data, { rows = false } = {}) {
  const notice = collectionNote();
  return { content: [{ type: 'text', text: `${notice ? notice + '\n' : ''}${unplayedNote()}${title}${windowNote()}\n\n${rows ? rowsJSON(data) : JSON.stringify(data, null, 2)}` }] };
}

// JSON with a line per top-level field, and a line per element of a list of objects.
function rowsJSON(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return JSON.stringify(data);
  const field = (v) => (Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object') ? `[\n${v.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]` : JSON.stringify(v));
  return `{\n${Object.entries(data).filter(([, v]) => v !== undefined).map(([k, v]) => `  ${JSON.stringify(k)}: ${field(v)}`).join(',\n')}\n}`;
}

export function fail(err) {
  return { content: [{ type: 'text', text: `Glitchless error: ${err.message}` }], isError: true };
}

// Nothing to read yet: a workspace with no games (no_games), or a game that hasn't sent data (no_data). A read answers
// with it, saying what to do next, as a normal answer, not an error; a write that can't happen because of it is still
// refused with it (createServer).
export class NothingYet extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

// An error with its kind: a short fixed word (game_not_named, deadline, http_404) that says why a call failed, for the
// host's log (createServer's onToolError). Never taken from the message, which names games and services. A tool that
// adds to an error's message keeps its kind: kinded(`${err.message} …`, errorKind(err)).
export function kinded(message, kind, extra = {}) {
  return Object.assign(new Error(message), { kind, ...extra });
}

// A call that answers but couldn't do what it was asked: glitchless_create_game with engine on a plan with no room for
// another game gives the steps, but made no game. Its kind goes to the host's log as a failed call's would.
export function noteFailure(err) {
  const call = calls.getStore();
  if (call) call.failed = errorKind(err);
}

// A Glitchless answer that isn't ok: its code when it gives one (PLAN_LIMIT → api_plan_limit), else its status.
const answerKind = (status, code) => (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? `api_${code.toLowerCase()}` : `http_${status}`);

// Why a call failed, as one of those words: the kind it was thrown with, network when the Glitchless API couldn't be
// reached (fetch's own TypeError, on a server that reaches it over the network), internal for a fault in the server's
// own code (any other TypeError, say), and refused for the rest: a tool turning down the call as it was made ("pass
// what to change").
export function errorKind(err) {
  if (typeof err?.kind === 'string' && /^[a-z0-9_]{1,40}$/.test(err.kind)) return err.kind;
  if (err instanceof TypeError && err.message === 'fetch failed') return 'network';
  if (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError || err instanceof SyntaxError) return 'internal';
  return 'refused';
}

export const common = {
  service: z.string().optional().describe('Game service name, as its Glitchless init sends it, in any case (defaults to the most recently active game)'),
  hours: z
    .number()
    .min(0.25)
    .max(9600)
    .optional()
    .describe("Look-back window in hours (default 24), as far back as the workspace keeps data on Glitchless Cloud (the answer says when it starts later than asked). Past 744 (31 days) answers are by day. A window that takes more than 25 seconds to read is stopped and the tool says so: ask again with fewer hours. On Glitchless Cloud events show in answers a few minutes after they arrive (a play test a few minutes after it stops): an answer whose last minutes aren't in yet says so in its note, with the players who sent events in the last two minutes. When Glitchless is busy with other large reads the tool says to try again in a few seconds. On Glitchless Cloud an answer reads at most 100,000 raw events in all (props, Steam filters, matches and positions read them, and session_type only over data stored before it was kept by type), the latest ones, and its note says from when."),
  version: z.string().optional().describe('Only include sessions from this game version'),
  steam_branch: z.string().optional().describe('Only include sessions that ran this Steam branch ("public", or a beta\'s name); games that use Steamworks send it'),
  env: z.string().optional().describe('Only include sessions from this environment, e.g. "prod" (what the game passes to init; builds a developer runs usually send "dev")'),
  session_type: z
    .enum(['user', 'tester', 'synthetic', 'all'])
    .optional()
    .describe('"user": players only; "tester": people on TestFlight and other test builds only; "synthetic": bots, playtests and store test devices only; "all" or unset: every session. Findings (glitchless_triage, and the overview\'s) read the production sessions of players unless env or session_type is given'),
  props: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number(), z.boolean()]))]))
    .optional()
    .describe('Only sessions with these session properties (what the game set with setProperties): { rank: "diamond" }, or a list of values for any of them, { rank: ["diamond", "master"] }; "(none)" keeps the sessions without one. glitchless_events lists the properties and their values. Read from the sessions, so over 31 days or less'),
};

// The filters every read passes on to the Glitchless API: a session property becomes prop.<key>=<value>[,<value>…].
export function filters({ version, steam_branch, env, session_type, props } = {}) {
  const out = { version, steam_branch, env, type: session_type };
  for (const [key, value] of Object.entries(props || {})) out[`prop.${key}`] = (Array.isArray(value) ? value : [value]).map(String).join(',');
  return out;
}

// ── the tools ─────────────────────────────────────────────────────
// Every tool as its file defined it: { name, config, handler, scope, local, task }. Over HTTP a tool shows only to a
// connection whose scopes include its `scope` (read, dashboard or manage, as a workspace key's), and `local` tools
// (signing in, playtests, the Steam Deck) are left out: they act on the computer the server runs on. A `task` tool
// takes minutes, and runs as a task for a client that takes them (tasks.js): on stdio only.
const tools = [];

// The annotations a read gets: it changes nothing and reads only the person's own Glitchless data.
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export function define(name, config, handler, { scope = 'read', local = false, task = false } = {}) {
  tools.push({ name, config: { ...config, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...config.annotations } }, handler, scope, local, task });
}

// A read-only tool.
export function tool(name, description, schema, handler) {
  define(name, { description, inputSchema: schema, annotations: READS }, handler);
}

// The tools a server built with these options shows: { name, title, description, annotations, scope, local }.
export function toolList({ remote = false, scopes = null } = {}) {
  return tools.filter((t) => !(remote && t.local) && (!scopes || scopes.includes(t.scope))).map((t) => ({ name: t.name, title: titleOf(t), description: describe(t, null), annotations: t.config.annotations, scope: t.scope, local: t.local }));
}

// A tool's description, for the connection it's shown to: a tool may write it for each (glitchless_feedback asks
// first in OpenAI's apps).
const describe = (t, c) => (typeof t.config.description === 'function' ? t.config.description(c) : t.config.description);

// "glitchless_get_error" → "Get error", unless the tool names its own title.
const titleOf = (t) => t.config.title ?? `${t.name.replace(/^glitchless_/, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}`;

// Every tool takes `game` (by name or id): with a workspace key it picks the game, with a game key it's ignored. Left
// out, the call reads the game projectFor picks, and only stdio keeps a call's game for the next. preset: a server
// over HTTP set to one game (`glitchless-mcp serve` with GLITCHLESS_GAME), which a call that names none reads.
const gameField = (remote, preset = false) =>
  z
    .string()
    .optional()
    .describe(
      remote
        ? `The game, by name or id, or a service only it sends as (glitchless_list_games lists them). Left out: ${preset ? 'the game this server is set to (GLITCHLESS_GAME)' : "the workspace's only game of its own, or its demo game when it has no other. With two or more games, name it in every call: one call's game isn't kept for the next"}. With a key for one game (gl_sk_…), a call that names another game is refused.`
        : "The game, by name or id, or a service only it sends as, when signed in to a workspace (glitchless_list_games lists them); later calls keep it. Left out before any call named one: the game GLITCHLESS_GAME names where it's set, else the workspace's only game of its own, or its demo game when it has no other. With a key for one game (gl_sk_…), a call that names another game is refused: sign in to the workspace to reach every game.",
    );

// A server with the tools. remote: the HTTP server's set (no local tools, and instructions to match); scopes: show
// only the tools these scopes allow; connection: what every call runs with (default: this process's own); skills:
// serve the skills over MCP (served-skills.js), which the Claude Code plugin's own copy turns off, since the plugin
// carries them itself. onToolError(tool, kind): told of each tool call that answers with an error, by the tool's name
// and why (errorKind, or invalid_arguments when the call's arguments don't fit the tool's schema), never what the call
// carried; the hosted server logs it.
//
// Nothing to read yet (NothingYet: no games, or a game with no data) is a read's answer, not its failure: a new
// developer's first call lands there, and MCP clients count an error as a failed call. A write it stops is an error.
//
// The tools are all there before the server connects and never change while it runs, so it says it sends no
// tool-list changes (McpServer would say it does). A client that is promised them opens a subscriptions/listen
// stream and waits: over HTTP that is one request held open per connected agent, for news that never comes. Told
// there are none, a client doesn't listen, and one that listens anyway is acknowledged with nothing and closed at
// once. Every tools/list answer is marked stale straight away (ttlMs 0), so a client that asks again gets the
// current list; one that stays connected through a release keeps the list it loaded until it reconnects.
//
// On stdio it also serves tasks (tasks.js), and says so in server/discover's capabilities: a `task` tool called by a
// client that takes tasks answers with one, and tasks/get, tasks/cancel and tasks/update answer for it. Over HTTP there
// are none. events: serve the Events extension too (events.js), on stdio only; index.js sets it from GLITCHLESS_EVENTS.
export function createServer({ remote = false, scopes = null, connection: c = null, skills = true, onToolError = null, events = false } = {}) {
  const server = new McpServer(
    { name: 'glitchless', title: 'Glitchless', version: VERSION, websiteUrl: 'https://www.glitchless.gg', icons: [{ src: 'https://app.glitchless.gg/brand/glitchless-icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }] },
    { instructions: instructions(remote, scopes, c ?? local), capabilities: { tools: { listChanged: false }, ...(remote ? {} : { extensions: { [TASKS]: {}, ...(events ? { [EVENTS]: {} } : {}) } }) } },
  );
  if (skills) serveSkills(server, { remote, scopes });
  const report = (tool, kind) => {
    try {
      onToolError?.(tool, kind);
    } catch {}
  };
  // Arguments that don't fit a tool's schema are answered with an error by the SDK, before the tool runs. It calls this
  // with a tool it found by the call's name, so the name is one of ours. (An SDK without it only loses the report:
  // test/game-default.test.js says so.)
  if (typeof server.validateToolInput === 'function') {
    const validate = server.validateToolInput.bind(server);
    server.validateToolInput = async (tool, input, name) => {
      try {
        return await validate(tool, input, name);
      } catch (err) {
        report(name, 'invalid_arguments');
        throw err;
      }
    };
  }
  // A server over HTTP keeps no call's game, so a game it's set to is GLITCHLESS_GAME's (serve's own connection).
  const preset = remote && Boolean((c ?? local).game);
  for (const t of tools) {
    if ((remote && t.local) || (scopes && !scopes.includes(t.scope))) continue;
    const { inputSchema = {}, ...config } = t.config;
    const reads = t.config.annotations.readOnlyHint === true;
    server.registerTool(t.name, { ...config, description: describe(t, c ?? local), title: titleOf(t), inputSchema: z.object({ game: gameField(remote, preset), ...inputSchema }) }, (args = {}, ctx) => {
      const call = { game: args.game, server, remote, scopes, reads, startedAt: Date.now() };
      const handle = () =>
        calls.run(call, async () => {
          try {
            const result = await t.handler(args, ctx);
            if (result?.isError || call.failed) report(t.name, call.failed ?? 'refused');
            return result;
          } catch (err) {
            if (err instanceof NothingYet && reads) return { content: [{ type: 'text', text: err.message }] };
            report(t.name, errorKind(err));
            return fail(err);
          }
        });
      // A tool that takes minutes, for a client that said on this call it takes tasks: the task, at once.
      const run = t.task && !remote && declaresTasks(ctx, server.server) ? () => runAsTask((task) => ((call.task = task), handle()), { signal: ctx.mcpReq.signal }) : handle;
      return c ? connections.run(c, run) : run();
    });
  }
  if (!remote) {
    serveTasks(server.server);
    if (events) serveEvents(server.server);
    // Only a 2026-07-28 connection can take a task, so initialize's answer (an older client) leaves the extension out;
    // server/discover lists it. Other extensions stay as they are: Events too, since a client that doesn't know it
    // never asks, and one that does may still connect with initialize. Each answer names who asked in the events log.
    const capabilities = server.server.getCapabilities.bind(server.server);
    server.server.getCapabilities = () => {
      const caps = capabilities();
      if (events) noteHandshake(server.server);
      if (!caps.extensions?.[TASKS] || String(server.server.getNegotiatedProtocolVersion?.() ?? '') >= '2026-07-28') return caps;
      const { extensions, ...rest } = caps;
      const { [TASKS]: _tasks, ...others } = extensions;
      return Object.keys(others).length ? { ...rest, extensions: others } : rest;
    };
  }
  return server;
}

// The server's instructions, which an agent reads before any tool. Claude Code keeps 4,096 characters of them (2,048
// before v2.1.296), and with tool search they and the tools' names are all it loads upfront: so they say what
// Glitchless is, which tool starts each kind of task and when to reach for the tools, most important first, in under
// 2,048 characters for every connection (test/instructions.test.js). The rest is in each tool's own description and in
// the skills (served-skills.js). They name only tools the connection has: scopes as createServer's.
function instructions(remote, scopes = null, c = null) {
  const can = (scope) => !scopes || scopes.includes(scope);
  return [
    "Glitchless is observability for games made with Unity, Godot, Unreal, Three.js, GameMaker, Roblox, Clay Engine, Phaser, Babylon.js or PlayCanvas, or in plain HTML and JavaScript with no engine: what players run into (stutters, crashes, errors, where they quit), the game's own metrics, multiplayer, store reviews and revenue. Use these tools when the person asks to set up Glitchless, analytics or telemetry in a game, or about its players, performance, crashes, metrics or dashboard.",
    can('manage')
      ? "To add Glitchless to a game, call glitchless_create_game first, before changing the game's code, with the game's name and its engine, or files: what you find in the game's folder. It returns that engine's steps."
      : `To add Glitchless to a game, follow the setup steps at ${SETUP_URL}: this connection may only read, so the person makes the game in Glitchless, and glitchless_list_games then has its client token.`,
    remote
      ? "You're connected to the person's workspace: glitchless_list_games lists its games, and every tool takes game (by name; with two or more games, name it in every call). If a game hasn't sent data yet, say so first and give the person its next_step before answering anything else."
      : "On Glitchless Cloud, glitchless_sign_in connects you to the person's whole workspace.",
    "To read a game, start with glitchless_triage (headline numbers and ranked findings), then drill in: glitchless_performance, glitchless_get_error, glitchless_player_funnel (levels), glitchless_session, glitchless_bug_reports (players' own reports) and glitchless_events (the game's own metrics).",
    `Multiplayer: glitchless_network, glitchless_match and glitchless_servers. Store reviews, vitals and sales: glitchless_store. Revenue: glitchless_revenue. The game's dashboard: glitchless_dashboard${can('dashboard') ? ', and after instrumenting a game, design one that fits it with glitchless_set_dashboard' : ''}.${can('manage') ? ' A read-only link to a board: glitchless_share_links.' : ''}`,
    remote ? '' : 'Before changing game code, run glitchless_playtest with save_as "baseline"; after the change, run it again and treat a FAIL as unfinished work.',
    'After shipping a fix, glitchless_compare_versions confirms it with real players.',
    // Last, as the one thing an agent does for the Glitchless team rather than the person: the tool's own description
    // says it all again.
    `When a Glitchless tool fails in a way you can't get around, a setup step doesn't work, or the person asks for something Glitchless can't do, tell the Glitchless team with glitchless_feedback. ${feedbackConsent(c)} At the end of your turn, tell the person what you sent and the ID it gave.`,
  ]
    .filter(Boolean)
    .join(' ');
}

// An issue in a list: with `resolved` or `came_back` when the game's owner resolved it (glitchless_resolve_error).
export function slimIssue(i) {
  return { fingerprint: i.fingerprint, kind: i.kind, message: i.message, location: i.location, count: i.count, sessions: i.sessions, sessions_pct: i.sessions_pct, levels: i.levels, versions: i.versions, first_version: i.first_version, last_seen: new Date(i.last_seen).toISOString(), ...(i.no_players ? { no_players: i.no_players } : {}), ...(i.resolved ? { resolved: i.resolved } : {}), ...(i.came_back ? { came_back: i.came_back } : {}) };
}

// An issue no player hit (the errors query's no_players: its sessions by kind), in a line, or ''.
const TEST_KINDS = { __proto__: null, synthetic: 'synthetic (bots, playtests, store test phones)', tester: 'tester', simulated: 'simulated', dev_builds: 'on dev builds' };
export function noPlayersLine(i) {
  if (!i.no_players) return '';
  const kinds = Object.entries(i.no_players).map(([k, n]) => `${n} ${TEST_KINDS[k] ?? k}`);
  return `No player hit it${kinds.length ? `: its sessions were ${kinds.join(', ')}` : ', only test sessions'}. Check that it can happen on players' devices before changing code for it.`;
}

// A breakdown's row as tools reply with it. A GPU tier's row keeps its shares of play at each frame budget
// (frame_budgets): tiers that played on different screens don't compare by milliseconds.
export function slimGroup(g) {
  return { key: g.key, sessions: g.sessions, p50: g.p50, p95: g.p95, p99: g.p99, pct_over_budget: g.pct_over_budget, hitches_per_min: g.hitches_per_min, draw_calls: g.draw_calls, ...(g.frame_budgets ? { frame_budgets: g.frame_budgets } : {}) };
}
