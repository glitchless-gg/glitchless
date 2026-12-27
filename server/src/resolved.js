// Resolved errors: issues a game's owner has dealt with or accepts, as in Sentry, such as a GPU driver's error on
// test phones or one fixed in the newest build. Lists of issues (the errors query, a board's errors panel) keep them,
// marked `resolved`, after the rest, and the dashboard hides them unless asked; triage, the overview's top errors
// and the weekly summary leave them out. One that fires again after it was resolved, in a version later in release
// order than the newest it had been seen in then, is back: first in the list, marked `came_back`, with a finding
// again, and new to the new_error alert. Stragglers on the old builds don't bring it back, and neither do test
// sessions: only players' sessions (session type user, on the game's prod env when it has one, as findings read them)
// bring one back, unless it was resolved for every session. Google Play runs each upload on its test phones before
// any player has it, so an error resolved as theirs would otherwise come back with every upload. Glitchless Cloud keeps
// each game's list with its alert settings, beside its known findings (known.js, SPEC §3e); the matching is the
// core's, and analytics.js errorList applies it when a context carries `resolved`: { entries, share }.
//
// An entry: { fingerprint, note, by, at (ISO), version, any?, all_sessions?, ids? }
//   version       the newest version players had hit the issue in when it was resolved (with all_sessions, any session
//                 had); null if none had, and then the first time one does after `at` brings it back
//   any           true: back if it fires again at all after `at`, in any version
//   all_sessions  true: any session brings it back, test phones, bots, testers and dev builds too
//   ids           for an issue whose function a compiler numbers (issue-ids.js), the IDs its errors had come with by
//                 then. Another one in `version` itself is another build that kept the version's name (Unity's default
//                 is 0.1 until someone changes it), so it brings the issue back
// A share link's reader sees that an issue is resolved or came back, never the note or who.
import { versionNewer } from './analytics.js';
import { earlierIds, savedIds } from './issue-ids.js';

export const RESOLVED_LIMITS = {
  max: 200, // entries a game keeps
  fingerprintMin: 4,
  fingerprintMax: 80,
  noteMax: 200,
};

// An issue's mark, from x (facts.js mergeErrors: versions { version: first time in the range }, last) and its entry
// e: { resolved } while it stays resolved, { came_back } once it's back, or {} without an entry.
// seen: the store's first sighting of each version (analytics.js versionNewer).
// players: the issue's facts among players' sessions, null when no player hit it, or undefined when x is already
// players' (or they weren't read), and then x is judged.
// ids: for an issue put together from several IDs, those the owner had resolved.
export function resolvedMark(x, e, { seen = null, share = false, players = undefined, ids = null } = {}) {
  if (!e) return {};
  const at = Date.parse(e.at);
  const who = share ? {} : { note: e.note ?? null, by: e.by ?? null };
  const was = { at: e.at, version: e.version ?? null, ...(e.any ? { any_version: true } : {}), ...(e.all_sessions ? { all_sessions: true } : {}), ...who };
  if (!e.all_sessions && players !== undefined) x = players;
  if (!x || !(x.last > at)) return { resolved: was };
  // The versions that bring it back, with when the range first saw it in each: with `any`, every version it fired in
  // after `at` (or, when each of them was seen before, the newest of them); else those later than e.version.
  // When versions can't be ordered (names), a version it first fired in after `at` counts as later.
  const firsts = Object.entries(x.versions ?? {});
  const later = (v, first) => e.version == null || (versionNewer(v, e.version, seen) ?? (v !== e.version && first > at));
  let back = firsts.filter(([v, first]) => (e.any ? first > at : later(v, first)));
  if (e.any && !back.length) back = firsts;
  if (ids && !back.length) for (const [id, b] of Object.entries(x.ids ?? {})) if (!ids.has(id) && b.last > at && Object.hasOwn(b.versions, e.version)) back.push([e.version, b.versions[e.version]]);
  if (!back.length) return { resolved: was };
  const [version, first] = back.reduce((a, b) => (versionNewer(b[0], a[0], seen) ? b : a));
  return { came_back: { version, since: first > at ? first : x.last, resolved: was } };
}

// The mark of a listed issue (errorList's; x its facts). One whose function a compiler numbers may have been resolved
// under an ID from before it had this one, or under several (issue-ids.js): it stays resolved while any of those
// entries says so. Else it's back, by the entry any session brings back before one only players do (the alerts read
// the two apart), then by the latest. The mark then has `fingerprints`, those of every entry about it.
export function resolvedMarks(x, issue, index, options) {
  const own = index.get(issue.fingerprint);
  const entries = [...(own ? [own] : []), ...[...earlierIds(issue, index.saved)].map((id) => index.get(id))];
  if (!entries.length) return {};
  const ids = issue.fingerprints ? new Set(entries.flatMap((e) => [e.fingerprint, ...(e.ids ?? [])])) : null;
  const marks = entries.map((e) => {
    const mark = resolvedMark(x, e, { ...options, ids });
    return { mark, was: mark.resolved ?? mark.came_back.resolved };
  });
  const yes = (v) => (v ? 1 : 0);
  marks.sort((a, b) => yes(b.mark.resolved) - yes(a.mark.resolved) || yes(b.was.all_sessions) - yes(a.was.all_sessions) || Date.parse(b.was.at) - Date.parse(a.was.at));
  const [{ mark, was }] = marks;
  if (entries.length > 1 || entries[0] !== own) was.fingerprints = entries.map((e) => e.fingerprint).sort();
  return mark;
}

// The entries by fingerprint, for errorList; `saved`, for earlierIds: those that aren't a listed issue's own (`listed`,
// error facts by issue).
export function resolvedIndex(entries = [], listed = {}) {
  const index = new Map(entries.filter((e) => e?.fingerprint).map((e) => [e.fingerprint, e]));
  return Object.assign(index, { saved: savedIds([...index.keys()].filter((id) => !Object.hasOwn(listed, JSON.stringify(id)))) });
}

// Issues in their order → the ones that came back first, then the open ones, then the resolved, each part in order.
export function resolvedOrder(list) {
  const rank = (i) => (i.came_back ? 0 : i.resolved ? 2 : 1);
  return list.map((i, n) => [i, n]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([i]) => i);
}

// "came back in 1.1.3 on Nov 2, after it was resolved in 1.1.2": for findings, alerts and agents.
export function cameBackLine(c) {
  const day = new Date(c.since).toISOString().slice(0, 10);
  const was = c.resolved.version ? ` in ${c.resolved.version}` : '';
  return `came back in ${c.version ?? 'an unknown version'} on ${day}, after it was resolved${was} on ${String(c.resolved.at).slice(0, 10)}`;
}
