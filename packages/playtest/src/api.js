// Reading from a Glitchless server, for every kind of run that reads its sessions back (web games, Roblox, game checks):
// the key a read sends and the game it names. An open server (the open-source one) and a game's own key answer for the
// game by its service. A workspace key (gl_ws_…, from `npx -y glitchless-mcp login`) reaches every game in its
// workspace, so Glitchless Cloud wants each read to name the game in x-glitchless-project: a playtest finds it by the
// service its run sent as, in the workspace's game list (GET /v1/agent/games), once per run.
//
// Without a key given (--api-key, GLITCHLESS_API_KEY or "api_key"), the playtest uses the workspace key
// `glitchless-mcp login` saved, as glitchless-mcp itself does, and only for the server it was saved for: pointing
// --server at someone else's server never hands it a Glitchless Cloud key. A read with a key never follows a redirect
// (redirect: 'error'), so the key can't be carried to another address.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const isWorkspaceKey = (key) => typeof key === 'string' && key.startsWith('gl_ws_');

// Where `glitchless-mcp login` saves its sign-in: { url, token, workspace: { id, name }, scopes }.
export const credentialsFile = (env = process.env) => path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'glitchless', 'credentials.json');

const originOf = (u) => {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/** The address the saved sign-in is for, or null. */
function savedOrigin(env = process.env) {
  try {
    return originOf(JSON.parse(fs.readFileSync(credentialsFile(env), 'utf8'))?.url);
  } catch {
    return null;
  }
}

/** The workspace key `glitchless-mcp login` saved, when it was saved for `server`'s address; else null. */
export function savedKey(server, env = process.env) {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(credentialsFile(env), 'utf8'));
  } catch {
    return null;
  }
  const at = originOf(saved?.url);
  return typeof saved?.token === 'string' && saved.token && at && at === originOf(server) ? saved.token : null;
}

/** The headers of a read: the key, and with a workspace key the game it reads (its id). */
export function readHeaders(apiKey, project, client = 'playtest') {
  return { 'x-glitchless-client': client, ...(apiKey ? { 'x-glitchless-api-key': apiKey } : {}), ...(isWorkspaceKey(apiKey) && project ? { 'x-glitchless-project': project } : {}) };
}

/** A workspace key's own routes on Glitchless Cloud (/v1/agent/…): → (method, path, body) => the answer's JSON. */
export function agentApi(base, apiKey, { fetchImpl = fetch } = {}) {
  return async (method, p, body) => {
    const res = await fetchImpl(`${base}/v1/agent${p}`, { method, redirect: 'error', headers: { 'x-glitchless-api-key': apiKey, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`Glitchless ${method} /v1/agent${p}: ${data.error || `HTTP ${res.status}`}`), { status: res.status });
    return data;
  };
}

// How long a run waits for a game in the workspace to have its service. The intake registers a service with its first
// event, and a run's first batch goes out long before it is read back, so a game still missing after this is one the
// run doesn't send to (another service name, token or server), which shouldn't wait for the sessions' minutes.
export const FIND_GAME_MS = 20_000;

// How long a run waits, once it has played, for Glitchless Cloud to have all its sessions. The Cloud answers up to its
// lake's watermark, which runs 3 to 5 minutes behind (measured 2026-12-23), so a shorter wait gives up on a good run.
export const CLOUD_WAIT_MS = 7 * 60_000;

// The game found for each run's service: a run's reads all go to the same game.
const found = new WeakMap();
// A Roblox game's servers send as <service>.server: the same game as its players.
// In lower case, as intake stores it (SPEC §2): a game whose init sends "Zoomies" is the one --service Zoomies finds.
const gameService = (service) => String(service).toLowerCase().replace(/\.server$/, '');

/**
 * The game a workspace key reads `service` from, by id: the workspace's game that has the service (a service shows up in
 * the list with its first event); when several have it, the one GLITCHLESS_GAME names (its name or id, as glitchless-mcp
 * takes it). GLITCHLESS_GAME never picks a game that doesn't send as the service, since reading another game's sessions
 * would find none and could pass a playtest that measured nothing. Throws an error with code "NO_GAME" when no game has
 * it yet: the run's sessions may not have arrived, so callers that wait for them ask again. A server with no workspace
 * routes (the open-source one answers 404) gets null: its reads go by the service alone, as before.
 */
export async function gameFor(cfg, service, { log = () => {}, fetchImpl = fetch } = {}) {
  const want = gameService(service);
  if (found.get(cfg)?.has(want)) return found.get(cfg).get(want);
  const base = cfg.server.replace(/\/$/, '');
  const remember = (id) => {
    if (!found.has(cfg)) found.set(cfg, new Map());
    found.get(cfg).set(want, id);
    return id;
  };
  let games;
  try {
    ({ games = [] } = await agentApi(base, cfg.api_key, { fetchImpl })('GET', '/games'));
  } catch (err) {
    if (err.status === 404) return remember(null);
    throw err;
  }
  const named = process.env.GLITCHLESS_GAME;
  const sending = games.filter((g) => (g.services || []).some((s) => s.service === want));
  const isNamed = (g) => g.id === named || g.name.toLowerCase() === named.toLowerCase();
  const matches = named && sending.length > 1 ? sending.filter(isNamed) : sending;
  const list = games.length ? games.map((g) => `"${g.name}"${g.services?.length ? ` (${g.services.map((s) => s.service).join(', ')})` : ' (nothing sent yet)'}`).join(', ') : 'none';
  if (named && sending.length > 1 && !matches.length) throw new Error(`GLITCHLESS_GAME is "${named}", which isn't one of the ${sending.length} games in your Glitchless Cloud workspace that send as "${want}": ${sending.map((g) => `"${g.name}"`).join(', ')}.`);
  if (matches.length > 1) throw new Error(`${matches.length} games in your Glitchless Cloud workspace send as "${want}": ${matches.map((g) => `"${g.name}"`).join(', ')}. Name the one this is with GLITCHLESS_GAME (its name or id).`);
  if (!matches.length) {
    const why = `No game in your Glitchless Cloud workspace has sent as "${want}" to ${base}. Games: ${list}. The game sends where its Glitchless.init intake says, with its own game's client token: check the service name (--service, or "service" in glitchless.playtest.json) and that the game sends to ${base}.`;
    throw Object.assign(new Error(why), { code: 'NO_GAME' });
  }
  const game = matches[0];
  log(`  reading the game "${game.name}" in your Glitchless Cloud workspace`);
  return remember(game.id);
}

/** The error for a read the server refused: a 401 without a key says how to give the playtest one. */
export async function readRefused(cfg, res) {
  const base = cfg.server.replace(/\/$/, '');
  const elsewhere = savedOrigin();
  const signedIn = elsewhere && elsewhere !== originOf(base) ? ` This computer's saved sign-in is for ${elsewhere}: pass --server ${elsewhere} to read from there, or sign in to ${base} with \`npx -y glitchless-mcp login\`.` : '';
  const hint = res.status === 401 && !cfg.api_key ? signedIn || ' This server needs a key: on Glitchless Cloud, sign this computer in once with `npx -y glitchless-mcp login` (the playtest reads with the workspace key it saves), or pass --api-key.' : '';
  return new Error(`Glitchless server ${base} answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}${hint}`);
}

/** The headers for reading `service`: with a workspace key, its game is found first (gameFor). */
export async function headersFor(cfg, service, opts = {}) {
  return readHeaders(cfg.api_key, isWorkspaceKey(cfg.api_key) ? await gameFor(cfg, service, opts) : null, opts.client);
}
