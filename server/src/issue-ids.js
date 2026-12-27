// One bug, one issue, when the C# compiler renames its function. A coroutine's or iterator's code, a lambda's and a
// local function's run in methods the compiler names after the one they are written in and numbers by where that one
// stands in its class: `EnemyAI+<Attack>d__7.MoveNext`. A field or a method added above it makes that d__8, so the SDK,
// which hashes the name into the error's ID (SPEC §2), gives the same bug another ID in the next build.
//
// So the server puts them together when it reads errors (analytics.js errorList): an issue whose function has such a
// number goes by one ID, worked out as the SDK's with N for the number. What is stored keeps the ID it came with, so
// this holds for the errors already stored and for every SDK already in a game, and taking it out changes no data.
//
// What was saved under an ID from before (a resolved error, a known finding, an alert already sent) must go on
// covering its issue. The IDs an issue can have had are the same hash with each number in place of N, so earlierIds()
// finds the saved ones from the issue alone: the build that had the number needn't be in the range being read.
import { mergeErrors } from './facts.js';
import { fnv, hash, normalizeMessage } from './fingerprint.js';

// The numbers that say where the method stands, as Unity 6.0 and 6.6 print them (server/test/fixtures/
// unity-numbered-frames.json): `<Attack>d__7`, `<Start>b__3_0`, `<Start>g__Aim|3_0`, `<>c__DisplayClass3_0` and
// `<>c__3`1`. The second number of a pair, and a lone one (`<>c__DisplayClass3_0.<Start>b__0`), count the lambdas and
// local functions inside the one method: they tell two of them apart, so they stay.
const NUMBER = /(?<=>d__|<>c__)\d+(?![\d_])|(?<=>b__|<>c__DisplayClass|>g__[^|<>]+\|)\d+(?=_\d)/g;
// The numbers earlierIds tries. A number counts the class's members, fields included; an issue's own IDs in the range
// count whatever their numbers.
const NUMBERS = 500;
const DIGITS = Array.from({ length: NUMBERS }, (_, n) => String(n));

// What every SDK hashes into an error's ID (packages/sdk/src/fingerprint.js), before its function's name.
const start = (kind, message) => `${kind}|${normalizeMessage(message)}|`;

// The ID the issue in these error facts (facts.js addError) goes by, or null for the one it came with: its function has
// no such number, or its sender didn't work the ID out as the SDKs do, and so groups its errors itself.
function issueId({ fp, first: { kind, message, fn } }) {
  if (typeof fn !== 'string' || !fn.includes('>')) return null;
  const name = fn.replace(NUMBER, 'N');
  if (name === fn) return null;
  const s = start(kind, message);
  return fp === hash(s + fn) ? hash(s + name) : null;
}

// Error facts by the ID they came with ({ key: facts }) → by issue. One put together has `ids`: the facts it was put
// together from, by the ID they came with.
export function byIssue(er) {
  let out = er;
  for (const [key, x] of Object.entries(er)) {
    const id = issueId(x);
    if (!id) continue;
    if (out === er) out = { ...er };
    delete out[key];
    const to = JSON.stringify(id);
    const ids = { ...out[to]?.ids, [x.fp]: x };
    // mergeErrors copies the first and adds the rest to that copy: `er` stays as it was.
    mergeErrors(out, { [to]: { ...x, fp: id } });
    out[to].ids = ids;
  }
  return out;
}

// On an issue put together (analytics.js errorList): its facts by the ID they came with. A symbol, so no answer has it.
export const BUILDS = Symbol('error facts by build ID');

// IDs that something is saved under → the look-up earlierIds takes, by the hash's number. `low` marks the last 16 bits
// of each: nearly every hash tried is told from it alone, without a look-up in the map.
export function savedIds(ids) {
  const saved = new Map([...ids].filter((id) => /^[0-9a-f]{8}$/.test(id)).map((id) => [parseInt(id, 16), id]));
  const low = new Uint8Array(saved.size ? 65536 : 0);
  for (const h of saved.keys()) low[h & 65535] = 1;
  return Object.assign(saved, { low });
}

// Which of the `saved` IDs (savedIds) errors of this issue can have come with, its own ID left out. None for an issue
// that isn't put together. Each number's hash goes on from that of the text before it, so 500 cost about what hashing
// one stack does, and none is worked out when nothing is saved.
export function earlierIds(issue, saved) {
  const out = new Set();
  if (!issue[BUILDS] || !saved.size) return out;
  for (const id of issue.fingerprints) if (saved.get(parseInt(id, 16)) === id) out.add(id);
  // As they were sent: the issue's own message is worded for reading when it came with none.
  const { kind, message, fn } = Object.values(issue[BUILDS])[0].first;
  const [head, ...rest] = fn.split(NUMBER);
  const from = fnv(start(kind, message) + head);
  for (let n = 0; n < NUMBERS; n++) {
    let h = from;
    for (const part of rest) h = fnv(part, fnv(DIGITS[n], h));
    if (saved.low[h & 65535] && saved.has(h)) out.add(saved.get(h));
  }
  out.delete(issue.fingerprint);
  return out;
}

// On a finding about an issue put together, for known.js: the issue, how the finding's ID starts, and `measured`, what
// the finding would measure of one build's facts ({ severity, impact }).
export const EARLIER = Symbol('the issue of a finding');
export const earlierFindings = (issue, start, measured) => (issue[BUILDS] ? { [EARLIER]: { issue, start, measured } } : {});
