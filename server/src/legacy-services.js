// What was saved under a service name with capitals ("Zoomies") before every route matched a service as intake
// stores it (SPEC §2): a dashboard, branding or uploaded backgrounds, kept apart from the game's data ("zoomies") and
// out of reach of routes that now look under "zoomies". The server moves each to the lowercase name, so every route
// finds it, a save replaces it and a reset deletes it, but only where nothing can be lost: one name with capitals has it
// and the lowercase name has none. Anything else is a clash, left as it is (the lowercase one shows, as it did): only
// someone who has looked at the clashes settles them, keeping the newer (moveLegacy's settle).
//
// The server looks at a project the first time a request reads it (legacyMover, app.js), for the names its store
// lists (store.legacyServices, optional: a store without it moves nothing). Nothing new is ever saved under such a
// name, so each project is looked at once a process.
import { serviceKey } from './ingest.js';
import { BRAND_IMAGES } from './brand.js';
import { mapSortKey } from './places.js';

const KINDS = Object.keys(BRAND_IMAGES);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameBytes = (a, b) => Boolean(a && b) && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
// When it was saved: a dashboard's or branding's updated_at, a background's ts. null when it doesn't say.
const savedAt = (what, item) => {
  const t = what === 'background' ? item?.ts : item?.updated_at;
  return Number.isFinite(t) ? t : null;
};

// The one kept when a clash is settled: the newest. The lowercase name's own stays unless one with capitals is newer
// and both say when they were saved. Between names with capitals, one that says beats one that doesn't, and on a tie the
// first name in code-point order stays. found: [{ name, item }] in that order.
export function newest(what, own, found) {
  let best = own ? { name: null, item: own } : null;
  for (const c of found) {
    const a = best && savedAt(what, best.item);
    const b = savedAt(what, c.item);
    if (!best) best = c;
    else if (best.name === null ? a != null && b != null && b > a : b != null && (a == null || b > a)) best = c;
  }
  return best;
}

// One thing (a dashboard, the branding, one background) saved under `found`, names with capitals, and maybe under the
// lowercase name (own). → { act: 'move' | 'finish' | 'clash' | 'settle', from?, keep? }
function decide(what, own, found, { settle, equal = same }) {
  if (!own && found.length === 1) return { act: 'move', from: found[0] };
  // A copy made by a move stopped before it deleted the old one: deleting the old one now loses nothing.
  if (own && found.length === 1 && equal(own, found[0].item)) return { act: 'finish', from: found[0] };
  if (!settle) return { act: 'clash' };
  return { act: 'settle', keep: newest(what, own, found) };
}

const entry = (what, d, n) => (d.act === 'settle' ? { what, did: 'clash', kept: d.keep.name === null ? 'lowercase' : 'capitals', deleted: n - 1 } : { what, did: d.act === 'clash' ? 'clash' : 'moved' });

// Moves what `store` keeps under `names` (spellings of one name with capitals; a string for one) to their lowercase
// name. Pass every spelling known together (byLowercase): given one at a time, the first would move as if it were the
// only one. A move copies, with a write the store refuses where the lowercase name has one by then (onlyNew), then deletes
// the old copy, so a move stopped half way loses nothing and the next one finishes it. A clash is left alone unless
// `settle`, which keeps the newest (newest()) and deletes the rest. dryRun: only says what it would do.
// → [{ what: 'dashboard' | 'brand' | 'background', did: 'moved' | 'clash', kept?, deleted? }] (kept, deleted: settled)
export async function moveLegacy(store, projectId, names, { dryRun = false, settle = false } = {}) {
  const spellings = [...new Set([names].flat())].sort();
  const to = serviceKey(spellings[0] ?? '');
  const mine = spellings.filter((n) => n !== to && serviceKey(n) === to);
  const out = [];
  if (!mine.length) return out;

  const dashboards = (await Promise.all(mine.map(async (name) => ({ name, item: await store.getDashboard(projectId, name) })))).filter((c) => c.item);
  if (dashboards.length) {
    const own = await store.getDashboard(projectId, to);
    const d = decide('dashboard', own, dashboards, { settle });
    const e = entry('dashboard', d, dashboards.length + (own ? 1 : 0));
    out.push(e);
    if (!dryRun && d.act !== 'clash') {
      let done = true;
      // Refused where the lowercase name has one by then: fine only if it is the same (another server's copy).
      if (d.act === 'move' && (await store.putDashboard(projectId, to, d.from.item, { onlyNew: true })) === false) done = same(await store.getDashboard(projectId, to), d.from.item);
      else if (d.act === 'settle' && d.keep.name !== null) await store.putDashboard(projectId, to, d.keep.item);
      if (done) for (const c of dashboards) await store.putDashboard(projectId, c.name, null);
      else e.did = 'clash';
    }
  }

  const brands = store.getBrand ? (await Promise.all(mine.map(async (name) => ({ name, item: await store.getBrand(projectId, name) })))).filter((c) => c.item) : [];
  if (brands.length) {
    const own = await store.getBrand(projectId, to);
    const d = decide('brand', own, brands, { settle });
    const e = entry('brand', d, brands.length + (own ? 1 : 0));
    out.push(e);
    if (!dryRun && d.act !== 'clash') {
      const keep = d.act === 'settle' ? d.keep : d.from;
      // The images the lowercase name ends with: the kept branding's, read before anything is deleted.
      const images = {};
      for (const kind of KINDS.filter((k) => keep.item[k])) images[kind] = await store.getBrandImage(projectId, keep.name ?? to, kind);
      let done = true;
      if (keep.name !== null) {
        for (const [kind, bytes] of Object.entries(images)) {
          if (!bytes) continue;
          if (d.act === 'settle') await store.putBrandImage(projectId, to, kind, bytes);
          // Refused where the lowercase name has that image by then; the same bytes are this move's own earlier copy.
          else if ((await store.putBrandImage(projectId, to, kind, bytes, { onlyNew: true })) === false && !sameBytes(bytes, await store.getBrandImage(projectId, to, kind))) done = false;
          if (!done) break;
        }
        if (d.act === 'settle') {
          for (const kind of KINDS.filter((k) => own?.[k] && !keep.item[k])) await store.putBrandImage(projectId, to, kind, null);
          await store.putBrand(projectId, to, keep.item);
        } else if (done && d.act === 'move' && (await store.putBrand(projectId, to, keep.item, { onlyNew: true })) === false) done = same(await store.getBrand(projectId, to), keep.item);
      }
      if (done) {
        for (const c of brands) {
          for (const kind of KINDS.filter((k) => c.item[k])) await store.putBrandImage(projectId, c.name, kind, null);
          await store.putBrand(projectId, c.name, null);
        }
        // Where two names are one file (the file store on a filesystem that ignores case), that just deleted it.
        for (const [kind, bytes] of Object.entries(images)) if (bytes && !(await store.getBrandImage(projectId, to, kind))) await store.putBrandImage(projectId, to, kind, bytes);
      } else e.did = 'clash';
    }
  }

  if (store.putMap && store.deleteMap) {
    const byKey = new Map(); // a place's sort key → [{ name, item }]
    for (const name of mine) {
      for (const m of (await store.getMaps(projectId, name)).filter((x) => x.uploaded)) {
        const key = mapSortKey(m);
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push({ name, item: m });
      }
    }
    const own = byKey.size ? new Map((await store.getMaps(projectId, to)).filter((m) => m.uploaded).map((m) => [mapSortKey(m), m])) : null;
    for (const [key, found] of byKey) {
      const d = decide('background', own.get(key), found, { settle, equal: (o, c) => same(o, { ...c, service: to }) });
      const e = entry('background', d, found.length + (own.has(key) ? 1 : 0));
      out.push(e);
      if (dryRun || d.act === 'clash') continue;
      let done = true;
      const copy = { ...d.from?.item, service: to };
      if (d.act === 'move' && (await store.putMap(projectId, copy, { onlyNew: true })) === false) done = same((await store.getMaps(projectId, to)).find((m) => m.uploaded && mapSortKey(m) === key), copy);
      else if (d.act === 'settle' && d.keep.name !== null) await store.putMap(projectId, { ...d.keep.item, service: to });
      if (done) for (const c of found) await store.deleteMap(projectId, c.name, key);
      else e.did = 'clash';
    }
  }
  return out;
}

// names → [[spellings of one lowercase name], …]
export function byLowercase(names) {
  const groups = new Map();
  for (const name of names) {
    const to = serviceKey(name);
    if (!groups.has(to)) groups.set(to, []);
    groups.get(to).push(name);
  }
  return [...groups.values()];
}

// → mover(projectId): a promise that settles once the project's names with capitals have been looked at (at once after
// the first time). A clash is logged once a process, by project and kind, never by name. A look that fails is logged
// and tried again on a request at least retryMs later; requests go on meanwhile. onMoved(projectId) is called when
// something moved, to drop cached answers.
export function legacyMover(store, { logger = console, onMoved = () => {}, max = 10_000, retryMs = 5 * 60_000, now = Date.now } = {}) {
  const looked = new Map(); // projectId → { move, failed, failedAt }
  const told = new Set(); // clashes logged: `${projectId} ${what}`
  return (projectId) => {
    if (!store.legacyServices || !projectId) return null;
    const seen = looked.get(projectId);
    if (seen && !(seen.failed && now() - seen.failedAt >= retryMs)) return seen.move;
    if (looked.size >= max) looked.clear();
    if (told.size >= max) told.clear();
    const look = { failed: false, failedAt: 0 };
    look.move = (async () => {
      let moved = 0;
      try {
        for (const names of byLowercase(await store.legacyServices(projectId))) {
          for (const r of await moveLegacy(store, projectId, names)) {
            if (r.did === 'moved') moved++;
            else if (!told.has(`${projectId} ${r.what}`)) {
              told.add(`${projectId} ${r.what}`);
              logger.warn(`[legacy services] project ${projectId}: a ${r.what} saved under more than one spelling of a game's name is left as it is (the lowercase one shows)`);
            }
          }
        }
      } finally {
        if (moved) onMoved(projectId);
      }
    })().catch((err) => {
      Object.assign(look, { failed: true, failedAt: now() });
      logger.warn(`[legacy services] project ${projectId}: ${err.message}`);
    });
    looked.set(projectId, look);
    return look.move;
  };
}
