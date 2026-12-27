// The SDKs' error grouping key (packages/sdk/src/fingerprint.js), for the errors the server gives an ID of its own:
// source-mapped ones (sourcemaps.js) and C# ones whose function the compiler numbers (issue-ids.js).
export function normalizeMessage(msg = '') {
  return String(msg)
    .replace(/^Uncaught\s+/, '')
    .replace(/\d{3,}/g, 'N')
    .replace(/0x[0-9a-f]+/gi, 'X')
    .slice(0, 200);
}

// 32-bit FNV-1a over UTF-16 code units: of text, or of text that goes on from what `h` is the hash of.
export function fnv(s, h = 0x811c9dc5) {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// …in hex.
export const hash = (s) => fnv(s).toString(16).padStart(8, '0');
