import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createLiveStreams } from './live-stream.js';

export const API_BASE = (import.meta.env.VITE_GLITCHLESS_API || '').replace(/\/$/, '');

// Set by a hosting shell (see shell.js): extra headers and query parameters for every request (such as
// the selected project), what to do on a 401 instead of asking for a read key, and the API URL to show
// in setup instructions when it isn't the dashboard's own origin.
let context = { headers: {}, params: {}, onUnauthorized: null, publicUrl: null };
export function setApiContext(next) {
  context = { ...context, ...next };
}

export function publicApiUrl() {
  return context.publicUrl || API_BASE || window.location.origin;
}

function apiKey() {
  try {
    return localStorage.getItem('glitchless.apiKey') || '';
  } catch {
    return '';
  }
}

export async function api(name, params = {}) {
  const onResponse = context.onResponse; // a different project may be selected before the answer arrives
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''));
  const res = await fetch(`${API_BASE}/v1/query/${name}?${qs}`, {
    headers: { 'x-glitchless-client': 'dashboard', ...(apiKey() ? { 'x-glitchless-api-key': apiKey() } : {}), ...context.headers },
  });
  if (res.status === 401 && context.onUnauthorized) {
    context.onUnauthorized();
    throw new Error(`${name}: HTTP 401`);
  }
  if (res.status === 401 && askForKey()) return api(name, params);
  if (!res.ok) {
    // A read the server refused (busy with other large reads, a 429; too long to read, a 503; or too large, a 422: SPEC
    // §3) says what to do in its own words: try again shortly, or pick a shorter range.
    const refused = res.status === 503 || res.status === 429 || res.status === 422 ? await res.json().catch(() => null) : null;
    throw Object.assign(new Error(refused?.reason && refused.error ? refused.error : `${name}: HTTP ${res.status}`), { status: res.status, refused: !!(refused?.reason && refused.error) });
  }
  const data = await res.json();
  onResponse?.(name, res.headers);
  return data;
}

// After a 401: the host's own sign-in when it has one, else ask for the server's key and keep it in this browser. True
// when there's a key to try again with.
export function askForKey() {
  if (context.onUnauthorized) {
    context.onUnauthorized();
    return false;
  }
  const key = window.prompt('This Glitchless API needs a read key (x-glitchless-api-key):');
  if (!key) return false;
  try {
    localStorage.setItem('glitchless.apiKey', key);
  } catch {}
  return true;
}

// Told the meta of every answer a page on screen gets (useQuery): how a range was answered (by day past 31 days, or a
// shorter one too large to read minute by minute; estimated parts; a view that covers less of it). Told with the
// query's own id (one per useQuery on screen), and with a null meta once its answer is gone from the screen: the query
// left it, or a different question's read failed. So what the header says follows the page's queries, not its route.
const metaListeners = new Set();
export function onMeta(fn) {
  metaListeners.add(fn);
  return () => metaListeners.delete(fn);
}

// Told when the answer a page shows is older than its latest ask, which failed (a Live poll refused, or the server
// busy), with the query's id (as above) and the error; and with a null error once it is answered again, or gone.
const staleListeners = new Set();
export function onStale(fn) {
  staleListeners.add(fn);
  return () => staleListeners.delete(fn);
}

// A change, such as saving a game's board: JSON in and out, with the same headers as queries. Throws with
// the server's message (a board that doesn't validate says what to fix).
export async function apiSend(method, path, body = null) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-glitchless-client': 'dashboard', ...(apiKey() ? { 'x-glitchless-api-key': apiKey() } : {}), ...context.headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// A request with the dashboard's own headers, answered as it comes: a game's brand, its images, an upload.
export function apiFetch(path, init = {}) {
  return fetch(`${API_BASE}${path}`, { ...init, headers: { 'x-glitchless-client': 'dashboard', ...(apiKey() ? { 'x-glitchless-api-key': apiKey() } : {}), ...context.headers, ...init.headers } });
}

export async function health() {
  const res = await fetch(`${API_BASE}/v1/health`);
  return res.json();
}

// How often Live asks again: events land about a minute after play, so asking more often only repeats the answer.
export const LIVE_MS = 60_000;

// Whether the page is in view. A tab left open in the background asks the server nothing: polls wait until it's
// back, then ask at once if their answer is older than they poll.
const onVisibility = (cb) => {
  document.addEventListener('visibilitychange', cb);
  return () => document.removeEventListener('visibilitychange', cb);
};
export const usePageVisible = () => useSyncExternalStore(onVisibility, () => document.visibilityState !== 'hidden', () => true);

// Fetch a query, re-run when params change, optionally poll while the page is in view. Keeps the previous data while
// reloading so charts don't flash empty on every refresh.
// A poll waits for the answer still on its way: asking the same question again (a refresh, or Live sliding the window
// forward, which keeps its length) while a slow read is out would only start another one on top of it on the server.
// The newest is asked once that answer is in, or once it has been out POLL_WAIT_MS (a little over the server's 25 s
// for a query, so one that never comes back doesn't stop the polls). A different question (another range, filter or
// page) starts at once, and so does reload() (after a change is saved, the answer on its way may be from before it).
// A different question that fails (refused as too large, or the server busy) drops the answer to the one before: a
// page shows why there are no numbers (Pending), never the last range's as this one's. The same question asked again
// (a Live poll) keeps its answer, a minute older.
const POLL_WAIT_MS = 30_000;
let queries = 0; // each useQuery's id, for what it tells (metaListeners, staleListeners)
// `quiet`: a read of the shell's own (its pages, its properties) whose answer says nothing about the picked range, so
// neither its meta nor its failures are told.
export function useQuery(name, params, { refreshMs = 0, enabled = true, quiet = false } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const answers = useRef(null); // the question the data on screen answers
  const failed = useRef(null); // the question the error on screen is about
  const key = JSON.stringify([name, params]);
  const question = JSON.stringify([name, { ...params, from: undefined, to: undefined }, (params?.to ?? 0) - (params?.from ?? 0)]);
  const seq = useRef(0);
  const out = useRef(null); // the request on its way, if any: { question, at }
  const asked = useRef(false); // a poll came while it was
  const latest = useRef(null);
  const askedAt = useRef(0); // when the last request went out
  const visible = usePageVisible();
  const self = useRef(null);
  if (self.current === null) self.current = ++queries;
  const tell = (meta, error) => {
    if (meta !== undefined) for (const fn of metaListeners) fn(self.current, meta);
    if (error !== undefined) for (const fn of staleListeners) fn(self.current, error);
  };
  // Gone from the screen, an answer still on its way is no longer this page's to tell (it still lands, for a remount),
  // and what it told goes.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!quiet) tell(null, null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const load = useCallback((now = false) => {
    if (!enabled) return;
    if (now !== true && out.current?.question === question && Date.now() - out.current.at < POLL_WAIT_MS) {
      asked.current = true;
      return;
    }
    const id = ++seq.current;
    askedAt.current = Date.now();
    out.current = { question, at: askedAt.current };
    asked.current = false;
    // Another question's error isn't this one's (another game, another range): it goes while this one is asked.
    setState((s) => ({ ...s, loading: true, ...(failed.current !== null && failed.current !== question ? { error: null } : {}) }));
    const asking = question;
    api(name, params)
      .then((data) => {
        if (id !== seq.current) return;
        answers.current = asking;
        failed.current = null;
        setState({ data, error: null, loading: false });
        if (quiet || !mounted.current) return;
        tell(data?.meta ?? null, null);
      })
      .catch((error) => {
        if (id !== seq.current) return;
        const keep = answers.current === asking;
        if (!keep) answers.current = null;
        failed.current = asking;
        setState((s) => ({ ...s, ...(keep ? {} : { data: null }), error, loading: false }));
        // The same question: its answer stays, older than this ask. Another: its answer is gone, and what it said.
        if (!quiet && mounted.current) tell(keep ? undefined : null, keep ? error : null);
      })
      .finally(() => {
        if (id !== seq.current) return;
        out.current = null;
        if (asked.current) latest.current?.();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  latest.current = load;
  useEffect(() => load(), [load]);
  useEffect(() => {
    if (!refreshMs || !visible) return;
    if (Date.now() - askedAt.current >= refreshMs) load();
    const t = setInterval(load, refreshMs);
    return () => clearInterval(t);
  }, [load, refreshMs, visible]);
  // The newest question's: a save that ends after another game was picked mustn't read the first game's answer again.
  const reload = useCallback(() => latest.current(true), []);
  // `current`: the data answers this question, not the one before it (kept on screen while this one is read).
  return { ...state, current: answers.current === question, reload };
}

// One live tail stream per game for the whole page, shared by every live panel, tried again by itself when the server
// is busy (live-stream.js). Answers the stream's state: 'connecting', 'live', 'busy', 'yours' (this person's share is
// open elsewhere), 'offline' or 'refused' (signed out: the page's own handling takes over).
const liveStreams = typeof fetch === 'undefined' ? null : createLiveStreams({ onUnauthorized: () => context.onUnauthorized?.() });

export function useLive(service, onEvents) {
  const cb = useRef(onEvents);
  cb.current = onEvents;
  const [state, setState] = useState('connecting');
  useEffect(() => {
    if (!service || !liveStreams) return;
    const extra = new URLSearchParams(context.params).toString();
    const url = `${API_BASE}/v1/live?service=${encodeURIComponent(service)}${apiKey() ? `&api_key=${apiKey()}` : ''}${extra ? `&${extra}` : ''}`;
    return liveStreams.subscribe(url, { onEvents: (batch) => cb.current(batch), onState: setState });
  }, [service]);
  return state;
}
