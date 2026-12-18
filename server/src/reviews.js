// Store reviews and store vitals: what players write about a game on its store pages, and what each store measures of
// it (Google Play's slow rendering, crashes and ANRs; the App Store's hangs, launch time and animation hitches; Roblox's
// crash rate and frame rate by place version and by platform; the Microsoft Store's crash and hang rates by package
// version), joined to what Glitchless measures, by build and
// version. "The reviews say it stutters since the update" becomes which build, which devices, and the frame times and
// crashes measured on that build's version; "Play says 1.4.2 crashes for 3% of users" sits next to the crash-free
// sessions Glitchless saw on 1.4.2, with a line where the two disagree. Store-neutral: a store adapter (steam.js,
// app-store.js here; Google Play, the App Store Connect API, Roblox and the Microsoft Store in Glitchless Cloud) turns its
// answers into the
// shapes below; storage, the join, the board panels, the finding and the queries are here, once, for every store.
// SPEC §3f, §3k, §3m.
//
// A review, as every store gives it:
//   { store, id, ts, up, rating, lang, text, topics, version, device: { os, cpu, gpu, ram_mb, model } | null,
//     <store>: { …what only that store has } }
// `up` is the store's thumbs-up (a star rating of 4 or 5 where the store has stars, then `rating` is 1–5); `version`
// is the game's version when the store says which one was reviewed (Google Play, the App Store; null on Steam, where
// the join finds it); text is cut to 500 characters after its topics are found.
//
// A vital, as every store gives it: { metric, value, version, build, day, period: 'day' | 'version', users,
// percentile, device } — a rate in percent, a time in ms or a rate per hour, as VITALS says. Google Play's come per day
// and version code (`build`); the App Store's per version, over the versions Apple keeps (`period: 'version'`); Roblox's
// per day and place version (`version`: the number game.PlaceVersion gives, which the Roblox SDK sends as its version);
// the Microsoft Store's per day and package version (`build` 1.4.2.0, `version` 1.4.2).
//
// A host hands the core every store a game is connected to (createApp({ stores })), as ctx.stores:
//   { <store>: { store, app_id, synced_at, keys, summary: { desc, positive, negative, total } | null,
//                hours: [[hour, up, down, down_perf, up_deck, down_deck, down_perf_deck]],   counts per hour
//                reviews: [Review], reviews_from, capped,                                       newest first
//                releases: [Mark], notes: [Mark],      the store's release history; notes (patch notes) when it has none
//                vitals: [Vital], snapshots: { devices?, hangs? },
//                players: [[ts, n]] | null, sales: [{ day, units, returns }] | null,
//                wishlists: [{ day, adds, deletes, purchases, gifts }] | null,
//                traffic: [{ day, views, downloads, purchases, earnings: { <currency>: amount }, from?, since?,
//                            removed? }] | null } }   itch.io's page by UTC day (below)
//   Mark: { source, build_id?, version?, from, title?, url?, approx? }
// A revenue source (RevenueCat, Stripe) comes in the same way, under its name, with revenue instead of reviews: it is
// stored and read here with the stores' data, and its panel, page and query are revenue.js's. Roblox is both: a store
// with no written reviews (players' thumbs up and down, favorites, visits and players now; its vitals) and a revenue
// source (Robux, daily active and new users, retention). itch.io is both too: a store with no reviews (it has no API for
// comments or ratings) whose own numbers are page views, downloads and purchases a day, its funnel next to the browser
// plays Glitchless measured on itch.io (sites.js), and a revenue source (its earnings). SPEC §3l. The Microsoft Store has
// reviews by package version, its own ratings by day (snapshots.rating.days), acquisitions of the game and its add-ons by
// day (sales, with `kinds`, `xbox`, `addons`, `addons_by` and dollars where Microsoft says), and crash and hang rates
// with the newest version's heaviest failures (snapshots.failures). SPEC §3m.
import { versions, pct, round, platformOf, hasPlayerId, playersAreSessions } from './analytics.js';
import { siteOf, ITCH } from './sites.js';
import { REVENUE_SOURCES, REVENUE_PANEL, REVENUE_BATCHES, revenuePanelFields, revenuePage, revenuePanel, writeRevenue, readRevenue, storeRetention, bringsRevenue, stillReads, notRead } from './revenue.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;
// What a store has beyond reviews: players online, sales, a segment of reviewers counted apart (Steam Deck), the
// session fact that names a session's build when the game's SDK sends it (SPEC §4c), whether its reviews name their
// version, and the vitals it reports. `reviews: false`: players write none there (Roblox: a thumbs up or down).
export const STORES = {
  __proto__: null,
  steam: { name: 'Steam', players: true, sales: true, segment: 'Steam Deck', buildFact: 'steam_build', versioned: false, vitals: [] },
  google_play: { name: 'Google Play', players: false, sales: false, segment: null, buildFact: null, versioned: true, vitals: ['slow_rendering_20fps', 'slow_rendering_30fps', 'crash_rate', 'anr_rate'] },
  app_store: { name: 'App Store', players: false, sales: false, segment: null, buildFact: null, versioned: true, vitals: ['hang_rate', 'launch_time', 'animation_hitch_rate'] },
  roblox: { name: 'Roblox', players: true, sales: false, segment: null, buildFact: null, versioned: true, reviews: false, vitals: ['client_crash_rate', 'client_crashes', 'fps_p50', 'fps_p10'] },
  itch: { name: 'itch.io', players: false, sales: true, segment: null, buildFact: null, versioned: false, reviews: false, vitals: [] },
  microsoft_store: { name: 'Microsoft Store', players: false, sales: true, segment: null, buildFact: null, versioned: true, vitals: ['crash_rate', 'unresponsive_rate', 'crash_reports'] },
};
const storeName = (store) => STORES[store]?.name ?? store;
const NOT_CONNECTED = 'This game has no store connected (Glitchless Cloud: Settings → Integrations).';

// What a store measures of a game, and what of Glitchless's own measures it compares with (`vs`).
//   slow_rendering_*  Google Play: users in a day with slow rendering (frames slower than 20 or 30 fps) — Glitchless:
//                     sessions with over a quarter of their frames that slow
//   crash_rate        Google Play: users in a day with a crash — Glitchless: sessions that crashed
//   anr_rate          Google Play: users in a day whose game stopped answering for 5 seconds (no Glitchless match)
//   hang_rate         the App Store: seconds the game hung, per hour of use — Glitchless: hitches a minute
//   launch_time       the App Store: launch to first frame — Glitchless: time to first frame
//   animation_hitch_rate  the App Store: ms of hitches per second of animation — Glitchless: hitches a minute
//   client_crash_rate Roblox: sessions in which the Roblox app crashed, of the sessions that ended — Glitchless:
//                     sessions that crashed
//   client_crashes    Roblox: how many times the Roblox app crashed (to read when the rate is noisy); a count, summed
//   fps_p50, fps_p10  Roblox: the frame rate of the median player's client, and of the slowest tenth — Glitchless: the
//                     same over its sessions, each session's median frame rate
//   crash_rate        (also) the Microsoft Store: devices that used a version that day with a crash — Glitchless:
//                     sessions that crashed
//   unresponsive_rate the Microsoft Store: devices that used a version that day on which Windows reported the game
//                     not responding (a hang; no Glitchless match)
//   crash_reports     the Microsoft Store: the crashes it counted (scaled from a sample); a count, summed
export const VITALS = {
  __proto__: null,
  slow_rendering_20fps: { label: 'Slow rendering (under 20 fps)', unit: '%', vs: 'slow20_pct' },
  slow_rendering_30fps: { label: 'Slow rendering (under 30 fps)', unit: '%', vs: 'slow30_pct' },
  crash_rate: { label: 'Crash rate', unit: '%', vs: 'crashed_pct' },
  anr_rate: { label: 'ANR rate', unit: '%', vs: null },
  hang_rate: { label: 'Hang rate', unit: 's/h', vs: 'hitches_per_min' },
  launch_time: { label: 'Launch time', unit: 'ms', vs: 'ttff_p50' },
  animation_hitch_rate: { label: 'Animation hitches', unit: 'ms/s', vs: 'hitches_per_min' },
  client_crash_rate: { label: 'Crash rate', unit: '%', vs: 'crashed_pct' },
  client_crashes: { label: 'Crashes', unit: '', vs: null, sum: true },
  fps_p50: { label: 'Frame rate, median player', unit: 'fps', vs: 'fps_p50' },
  fps_p10: { label: 'Frame rate, slowest 10%', unit: 'fps', vs: 'fps_p10' },
  unresponsive_rate: { label: 'Stopped responding', unit: '%', vs: null },
  crash_reports: { label: 'Crash reports', unit: '', vs: null, sum: true },
};

// Stored items live this long past their day or month (the longest plan's retention).
const KEEP_DAYS = 400;
// A day's reviews are one stored item, under DynamoDB's 400 KB: past this many bytes a review is counted, its text
// not kept.
const DAY_BYTES = 300_000;
// What a read hands the join: reviews newest first, at most this many, and counts per hour over at least 30 days
// (a finding compares the latest build with the time before it).
const READ_REVIEWS = 3000;
const LOOKBACK = 30 * DAY;
const RECORD_DAYS = 62;
// health: Google Play's 28-day user-perceived crash and ANR rates over every version (the alerts' store rule). public:
// Roblox's public stats (thumbs up and down, favorites, visits, players now), or itch.io's page (title, price, tags);
// platforms: Roblox's vitals by platform; failures: the Microsoft Store's heaviest failures in the newest version.
const SNAPSHOTS = ['devices', 'hangs', 'rating', 'overview', 'charts', 'health', 'public', 'platforms', 'failures'];

// ───────────────────────────── topics ─────────────────────────────

// What a negative review about how the game runs mentions, in the languages most reviews are written in. Latin and
// Cyrillic words match from the start of a word (Latin ones whole); CJK and Hangul as written. `optimization` is the
// complaint players make most ("unoptimized", 优化差, 최적화, "optimiser avec les pieds") and the catch-all for a game
// that runs badly in general. A game that won't start or keeps disconnecting counts too: as a crash and as lag.
// Checked on 300 thumbs-down Steam reviews in 18 languages, read by hand where the words and a language model
// disagreed: these find 85 of the 88 that complain about how the game runs (the words before them found 39). On 300
// more from five other games, before tuning on them, they found 30 of the 39 the model called complaints (before: 21).
const NOT_A_LETTER = '(?<![\\p{L}])';
export const TOPICS = {
  stutter: [
    /\b(?:micro-?)?stutter\w*|\bhitch(?:es|ing|y)?\b|\bjudder\w*|\bframe ?drops?\b|\bframe ?pacing\b|\bchoppy\b|\bruckel\w*|\bruckler\b|\bnicht flüssig\b|\bsaccad\w*|\btirones\b|\bengasg\w*|\bprzycina\w*|\bzacina\w*|\bshaders? compil\w*|\bcompil\w* (?:the )?shaders?\b/i,
    new RegExp(`${NOT_A_LETTER}kas(?:ıyor|ma|ıntı)`, 'iu'),
    /(?<![а-яё])(?:статтер|подтормаж)/i,
    /卡顿|掉帧|卡到|卡飞|很卡|太卡|好卡|卡成|カクつ|カクカク|끊김|버벅/,
  ],
  lag: [
    /\blag(?:s|gy|ging|ged|i|uje)?\b|\binput delay\b|\bdisconnect\w*|\bdesync\w*|\brubber ?band\w*|\bhigh ping\b|\bping (?:alto|elevado)\b/i,
    /(?<![а-яё])(?<!не\s)(?:лаг|тормоз)/i,
    /延迟|掉线|断线|连不上|联机[^，。！!]{0,4}(?:不稳|卡)|렉(?:이|걸|심|때)/,
  ],
  // The number, not the genre: "an FPS", "fps games" and "fps游戏" are shooters.
  fps: [/(?<!\ban\s|国产|國產)\bfps\b(?!\s*(?:games?\b|genre\b|shooters?\b|游戏|遊戲|게임|ゲーム))|\bframe ?rates?\b|\bframes per second\b/i, /帧数|帧率|\d+ ?帧|フレームレート|프레임/],
  freeze: [
    /\bfreez(?:e|es|ing)\b|\bfroze(?:n)?\b(?! in place)|\bnot responding\b|\bfriert\b|\beingefroren\b|\bcongel\w*|\bse traba\b|\btrava(?:ndo|mento|m|s|r|ou)?\b|\bbloque(?:a|ando|ándo)se\b|\bse (?:bloquea|cuelga)\b|\bzawies\w*/i,
    new RegExp(`${NOT_A_LETTER}don(?:uyor|ma|du)`, 'iu'),
    /(?<![а-яё])(?:завис(?:а|л[аои]|(?![а-яё]))|висн|фриз)/i,
    /卡死|死机|フリーズ|固ま|멈춤|멈춰/,
  ],
  crash: [
    /\bcrash(?:es|ed|ing|y|uje)?\b|\bctd\b|\bcrashea\w*|\bcrasha\w*|\babst(?:u|ü)rz\w*|\bst(?:u|ü)rzt\b[^.!?]{0,30}\bab\b|\bplant(?:e|ent|age)\b|\bwywala\w*|\bse cierra\b|\bfecha sozinho\b|\bblack screen\b|\bfails? to (?:launch|start)\b|\brefuses? to (?:open|launch|start|run)\b|\b(?:won'?t|will not|can'?t|cannot|could ?n'?t|does ?n'?t|did ?n'?t) (?:even )?(?:launch|start|boot|open|run)\b|\bdoes ?n'?t (?:even )?work (?:at all|on)\b|\bläuft nicht\b(?! flüssig)|\bn(?:ão|ao) (?:inicia\w*|abre)\b|\bn[io] (?:me )?deja abrir\w*|\bno (?:arranca|inicia)\b/i,
    new RegExp(`${NOT_A_LETTER}çök`, 'iu'),
    /(?<![а-яёіїєґ])(?:вылет|вилі|вилет|краш|не запуска)/i,
    /闪退|崩溃|打不开|游戏[^，。！!]{0,4}进不去|进不去游戏|联机进不去|无法启动|启动不了|黑屏|クラッシュ|落ちる|튕(?:김|겨|기)|실행이? 안/,
  ],
  optimization: [
    // Not the bare verb: players also "optimize" a build or a route.
    /\b(?:un)?optimi[sz](?:ed|ation|ations)\b|\boptimi[sz]e (?:it|this|the game|their game|your game|anything)\b|\boptimis(?:er|ation|é)|\boptimiza(?:r|do|da|ción|cion)|\boptimizasyon\w*|\botimiz\w*|\bottimizz\w*|\boptimier\w*|\b(?:nie)?zoptymaliz\w*|\boptymaliz\w*|\boptimaliz\w*/i,
    /\b(?:bad|awful|terrible|horrible|poor|shoddy|abysmal|atrocious|horrendous|dreadful|garbage|trash)\s+performance\b|\bperformance (?:is|was|has been|remains) (?:still |quite |really |very |so |just )?(?:bad|awful|terrible|horrible|poor|shoddy|abysmal|atrocious|horrendous|dreadful|garbage|trash)\b|\bruns? (?:\w+ )?(?:poorly|badly|terribly|horribly|like (?:shit|garbage|crap|ass|trash))\b|\bperformance (?:issues?|problems?)\b|\b(?:killed|kills|tanked|ruined|destroyed) (?:the |my )?performance\b|\bhard to run\b|\bresource[- ]heavy\b|\bloading (?:times?|screens?)\b|\b(?:forever|ages) to load\b|\bwait for it to load\b|\bfunciona (?:muy )?(?:fatal|mal)\b|\btarda\b[^.!?]{0,30}\bcargar\b/i,
    /(?<![а-яёіїєґ])(?:оптимиз|оптиміз)/i,
    /优化|優化|效能|最適化|動作が重|최적화|개적화|발적화/,
  ],
};
const TOPIC_WORDS = { __proto__: null, stutter: 'stutter', lag: 'lag', fps: 'fps', freeze: 'freezes', crash: 'crashes', optimization: 'optimization' };

export function reviewTopics(text) {
  return Object.keys(TOPICS).filter((t) => TOPICS[t].some((re) => re.test(text)));
}

// A review's text as kept: BBCode and control characters out, whitespace to single spaces, topics found in all of
// it, then cut to 500 characters. → { text, topics }
export function reviewText(raw) {
  const text = plain(raw);
  return { topics: reviewTopics(text), text: text.length > 500 ? `${text.slice(0, 499).trimEnd()}…` : text };
}

// Counted apart (Steam Deck on Steam).
const inSegment = (r) => r.steam?.deck === true;

// A stored review with its topics found again in its kept text, so a review stored before a word was added picks it
// up. Only the kept 500 characters are read again; what was found in the whole text when it was stored stays.
function withTopics(r) {
  const now = reviewTopics(r.text ?? '');
  return now.every((t) => r.topics?.includes(t)) ? r : { ...r, topics: [...new Set([...(r.topics ?? []), ...now])] };
}

// ───────────────────────────── stored data ─────────────────────────────

// A game's store data in a pk/sk store: get(pk, sk), put(item), query(pk, prefix), remove(pk, sk) (Glitchless Cloud's
// control table; a JSON file will do). One writer at a time per game and store (the host's sync holds a lease).
//
//   STORE#<projectId>#<store>  R#<YYYY-MM-DD>     { reviews, extra }   that day's reviews (UTC); `extra`: ids counted,
//                                                                      their text not kept, past the item's size
//   STORE#<projectId>#<store>  RH#<YYYY-MM>       { hours: { <hour>: [up, down, down_perf, up_deck, down_deck, down_perf_deck] } }
//   STORE#<projectId>#<store>  PL#<YYYY-MM>       { samples: [[ts, players]] }
//   STORE#<projectId>#<store>  SALES#<YYYY-MM>    { days: { <YYYY-MM-DD>: { units, returns } } }   (the store's days)
//   STORE#<projectId>#<store>  WISH#<YYYY-MM>     { days: { <YYYY-MM-DD>: { adds, deletes, purchases, gifts } } }
//   STORE#<projectId>#<store>  TRAF#<YYYY-MM>     { days: { <YYYY-MM-DD>: { views, downloads, purchases, earnings, … } } }
//                                                 itch.io's page by UTC day: how much its all-time totals grew between
//                                                 hourly reads (cloud's itch.js). `earnings`: { <currency>: amount };
//                                                 `from`: the first day, counted from the first read (ms); `since`: a
//                                                 day that also has the days before it the sync missed; `removed`: what
//                                                 itch.io took off a total that day (fraud, refunds), counted as none
//   STORE#<projectId>#<store>  VIT#<YYYY-MM>      { rows: { <key>: Vital } }   vitals by day (a day sent again replaces)
//   STORE#<projectId>#<store>  VITV               { rows: { <key>: Vital } }   vitals by version, the latest of each
//   STORE#<projectId>#<store>  SNAP#<name>        the latest of a snapshot: devices (the worst devices and GPUs), hangs,
//                                                 rating (the App Store's own: { day, at, average, count, countries:
//                                                 [{ country, average, count, version, current_average,
//                                                 current_count }] }); public (Roblox's: { day, at, up, down,
//                                                 favorites, visits, playing, updated }; itch.io's: { day, at, id,
//                                                 title, price, tags, url }); platforms (Roblox's vitals by
//                                                 platform: { from, to, rows: [{ platform, client_crash_rate,
//                                                 client_crashes, fps_p50, fps_p10 }] }); a revenue source's overview and
//                                                 charts (revenue.js)
//   STORE#<projectId>#<store>  REV#… REVV#…       a revenue source's revenue by day and by version, REVC#… REVS#… by
//                              REVC#… REVS#…      country and store; a payments source's REVP#… by product, and
//                              REVP#… RPAY#…      RPAY#<day> its purchases tied to sessions (revenue.js)
//   STORE#<projectId>#<store>  RELEASES | NOTES   { items: [Mark] }
//   STORE#<projectId>#<store>  META               { summary, synced_at, reviews }
//   STORE#<projectId>#<store>  X#<name>           what the store adapter keeps for itself (Steam: its builds)
//
// Every day or month item has `expiresAt` (seconds), 400 days after its period.
export function createStoreData(kv) {
  const pk = (projectId, store) => `STORE#${projectId}#${store}`;
  const expires = (endMs) => Math.floor((endMs + KEEP_DAYS * DAY) / 1000);
  const monthEnd = (month) => Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1);
  const vitalKey = (v) => [v.period === 'version' ? '' : v.day, v.build ?? v.version, v.metric, v.percentile ?? '', v.device ?? ''].join('|');

  async function addReviews(key, reviews) {
    const byDay = new Map();
    for (const r of reviews) {
      const day = isoDay(r.ts);
      if (!byDay.has(day)) byDay.set(day, new Map());
      byDay.get(day).set(r.id, r);
    }
    const hours = new Map(); // month → { hour: counts } of the reviews that are new
    let added = 0;
    for (const [day, fresh] of byDay) {
      const item = (await kv.get(key, `R#${day}`)) ?? { reviews: [], extra: [] };
      const seen = new Set([...item.reviews.map((r) => r.id), ...(item.extra ?? [])]);
      // Bytes, as DynamoDB counts an item (UTF-8): a CJK character is three of them.
      let bytes = Buffer.byteLength(JSON.stringify(item.reviews));
      const extra = [...(item.extra ?? [])];
      const kept = [...item.reviews];
      for (const r of fresh.values()) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        added++;
        const size = Buffer.byteLength(JSON.stringify(r)) + 1;
        if (bytes + size <= DAY_BYTES) {
          kept.push(r);
          bytes += size;
        } else extra.push(r.id);
        const month = day.slice(0, 7);
        if (!hours.has(month)) hours.set(month, {});
        const h = (hours.get(month)[Math.floor(r.ts / HOUR) * HOUR] ??= [0, 0, 0, 0, 0, 0]);
        const perf = !r.up && r.topics.length > 0;
        h[r.up ? 0 : 1]++;
        if (perf) h[2]++;
        if (inSegment(r)) {
          h[r.up ? 3 : 4]++;
          if (perf) h[5]++;
        }
      }
      if (kept.length === item.reviews.length && extra.length === (item.extra ?? []).length) continue;
      kept.sort((a, b) => b.ts - a.ts);
      await kv.put({ pk: key, sk: `R#${day}`, reviews: kept, extra, expiresAt: expires(Date.parse(`${day}T00:00:00Z`) + DAY) });
    }
    for (const [month, add] of hours) {
      const item = (await kv.get(key, `RH#${month}`)) ?? { hours: {} };
      for (const [hour, c] of Object.entries(add)) item.hours[hour] = (item.hours[hour] ?? [0, 0, 0, 0, 0, 0]).map((v, i) => v + c[i]);
      await kv.put({ pk: key, sk: `RH#${month}`, hours: item.hours, expiresAt: expires(monthEnd(month)) });
    }
    return added;
  }

  async function addDays(key, prefix, rows, pick) {
    const byMonth = new Map();
    for (const row of rows) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.day)) continue;
      const month = row.day.slice(0, 7);
      if (!byMonth.has(month)) byMonth.set(month, []);
      byMonth.get(month).push(row);
    }
    for (const [month, list] of byMonth) {
      const item = (await kv.get(key, `${prefix}#${month}`)) ?? { days: {} };
      // A day the store sends again (late settlements) replaces what was there.
      for (const row of list) item.days[row.day] = pick(row);
      await kv.put({ pk: key, sk: `${prefix}#${month}`, days: item.days, expiresAt: expires(monthEnd(month)) });
    }
  }

  async function addVitals(key, vitals) {
    const byMonth = new Map();
    const byVersion = [];
    for (const v of vitals) {
      if (!VITALS[v.metric] || !Number.isFinite(v.value)) continue;
      if (v.period === 'version') byVersion.push(v);
      else if (/^\d{4}-\d{2}-\d{2}$/.test(v.day ?? '')) {
        const month = v.day.slice(0, 7);
        if (!byMonth.has(month)) byMonth.set(month, []);
        byMonth.get(month).push(v);
      }
    }
    for (const [month, list] of byMonth) {
      const item = (await kv.get(key, `VIT#${month}`)) ?? { rows: {} };
      for (const v of list) item.rows[vitalKey(v)] = v;
      await kv.put({ pk: key, sk: `VIT#${month}`, rows: item.rows, expiresAt: expires(monthEnd(month)) });
    }
    if (byVersion.length) {
      const item = (await kv.get(key, 'VITV')) ?? { rows: {} };
      for (const v of byVersion) item.rows[vitalKey(v)] = v;
      // The latest versions' only: a store keeps a few versions of these.
      const rows = Object.entries(item.rows).sort((a, b) => (b[1].day ?? '').localeCompare(a[1].day ?? '')).slice(0, 400);
      await kv.put({ pk: key, sk: 'VITV', rows: Object.fromEntries(rows) });
    }
  }

  return {
    // What one sync brought: any of { reviews, players: [ts, n] (or a list of them), releases, notes, summary, sales,
    // wishlists, traffic, vitals, snapshots: { devices?, hangs?, rating?, overview?, charts? }, extras: { <name>: object }, and a
    // revenue source's revenue, revenue_versions and splits by country and store (revenue.js) }. → reviews added
    async write(projectId, store, batch) {
      const key = pk(projectId, store);
      const added = batch.reviews?.length ? await addReviews(key, batch.reviews) : 0;
      if (batch.players) {
        const byMonth = new Map();
        for (const [ts, n] of Array.isArray(batch.players[0]) ? batch.players : [batch.players]) {
          const month = isoDay(ts).slice(0, 7);
          if (!byMonth.has(month)) byMonth.set(month, []);
          byMonth.get(month).push([ts, n]);
        }
        for (const [month, list] of byMonth) {
          const item = (await kv.get(key, `PL#${month}`)) ?? { samples: [] };
          const have = new Set(item.samples.map(([t]) => t));
          item.samples.push(...list.filter(([t]) => !have.has(t)));
          await kv.put({ pk: key, sk: `PL#${month}`, samples: item.samples.sort((a, b) => a[0] - b[0]), expiresAt: expires(monthEnd(month)) });
        }
      }
      if (batch.releases) await kv.put({ pk: key, sk: 'RELEASES', items: batch.releases.slice(-100) });
      if (batch.notes) await kv.put({ pk: key, sk: 'NOTES', items: batch.notes.slice(-50) });
      if (batch.vitals?.length) await addVitals(key, batch.vitals);
      for (const [name, value] of Object.entries(batch.snapshots ?? {})) if (SNAPSHOTS.includes(name) && value) await kv.put({ pk: key, sk: `SNAP#${name}`, ...value });
      for (const [name, value] of Object.entries(batch.extras ?? {})) await kv.put({ pk: key, sk: `X#${name}`, ...value });
      if (batch.sales?.length) await addDays(key, 'SALES', batch.sales, salesDay);
      if (batch.wishlists?.length) await addDays(key, 'WISH', batch.wishlists, ({ adds, deletes, purchases, gifts }) => ({ adds, deletes, purchases, gifts }));
      if (batch.traffic?.length) await addDays(key, 'TRAF', batch.traffic, trafficDay);
      if (REVENUE_BATCHES.some((k) => batch[k]?.length)) await writeRevenue(kv, key, batch, (month) => expires(monthEnd(month)));
      const meta = (await kv.get(key, 'META')) ?? {};
      await kv.put({ pk: key, sk: 'META', summary: batch.summary ?? meta.summary ?? null, synced_at: batch.syncedAt ?? Date.now(), reviews: (meta.reviews ?? 0) + added });
      return added;
    },

    // What the store adapter kept for itself under X#<name>, or null.
    async extra(projectId, store, name) {
      const item = await kv.get(pk(projectId, store), `X#${name}`);
      if (!item) return null;
      const { pk: _, sk, ...rest } = item;
      return rest;
    },

    // The data for a range, as ctx.stores takes it (without app_id and keys, which the host adds). Counts per hour
    // from 30 days before `to` at the latest; reviews newest first from `recordsFrom` (default: the same, at most 62
    // days back), at most 3,000 (`capped` says when there were more); vitals by day over the same days, and by version.
    async read(projectId, store, { from, to, recordsFrom = null }) {
      const key = pk(projectId, store);
      const since = Math.min(from, to - LOOKBACK);
      const months = monthsBetween(since, to);
      const [meta, releases, notes, byVersion, ...rest] = await Promise.all([
        kv.get(key, 'META'),
        kv.get(key, 'RELEASES'),
        kv.get(key, 'NOTES'),
        kv.get(key, 'VITV'),
        ...SNAPSHOTS.map((s) => kv.get(key, `SNAP#${s}`)),
        ...months.flatMap((m) => MONTHLY.map((p) => kv.get(key, `${p}#${m}`))),
      ]);
      const snaps = rest.slice(0, SNAPSHOTS.length);
      const monthly = rest.slice(SNAPSHOTS.length);
      const hours = [];
      const players = [];
      const sales = [];
      const wishlists = [];
      const traffic = [];
      const vitals = Object.values(byVersion?.rows ?? {});
      const [lo, hi] = [isoDay(since), isoDay(to)];
      months.forEach((m, i) => {
        const [rh, pl, sa, wi, vi, tr] = monthly.slice(i * MONTHLY.length, (i + 1) * MONTHLY.length);
        for (const [hour, c] of Object.entries(rh?.hours ?? {})) if (+hour >= since - HOUR && +hour <= to) hours.push([+hour, ...c]);
        for (const s of pl?.samples ?? []) if (s[0] >= since && s[0] <= to) players.push(s);
        for (const [day, v] of Object.entries(sa?.days ?? {})) sales.push({ day, ...v });
        for (const [day, v] of Object.entries(wi?.days ?? {})) wishlists.push({ day, ...v });
        for (const [day, v] of Object.entries(tr?.days ?? {})) traffic.push({ day, ...v });
        for (const v of Object.values(vi?.rows ?? {})) if (v.day >= lo && v.day <= hi) vitals.push(v);
      });
      const recLo = recordsFrom ?? Math.max(since, to - RECORD_DAYS * DAY);
      const reviews = [];
      let capped = false;
      for (const prefix of dayPrefixes(recLo, to)) {
        for (const item of (await kv.query(key, prefix)).reverse()) {
          for (const r of item.reviews ?? []) if (r.ts >= recLo && r.ts <= to) reviews.push(withTopics(r));
          if (item.extra?.length) capped = true;
        }
        if (reviews.length >= READ_REVIEWS) {
          capped = true;
          break;
        }
      }
      reviews.sort((a, b) => b.ts - a.ts);
      const strip = (item) => {
        if (!item) return null;
        const { pk: _, sk, ...value } = item;
        return value;
      };
      return {
        store,
        synced_at: meta?.synced_at ?? null,
        summary: meta?.summary ?? null,
        hours: hours.sort((a, b) => a[0] - b[0]),
        reviews: reviews.slice(0, READ_REVIEWS),
        reviews_from: recLo,
        capped,
        releases: releases?.items ?? [],
        notes: notes?.items ?? [],
        vitals,
        snapshots: Object.fromEntries(SNAPSHOTS.map((s, i) => [s, strip(snaps[i])]).filter(([, v]) => v)),
        players: STORES[store]?.players ? players.sort((a, b) => a[0] - b[0]) : null,
        sales: sales.length ? sales.sort((a, b) => (a.day < b.day ? -1 : 1)) : null,
        wishlists: wishlists.length ? wishlists.sort((a, b) => (a.day < b.day ? -1 : 1)) : null,
        traffic: traffic.length ? traffic.sort((a, b) => (a.day < b.day ? -1 : 1)) : null,
        ...(REVENUE_SOURCES[store] ? await readRevenue(kv, key, months, store) : {}),
      };
    },

    // What Settings shows of the data kept (a revenue source: its overview now, instead of reviews).
    async stats(projectId, store) {
      const [meta, overview] = await Promise.all([kv.get(pk(projectId, store), 'META'), REVENUE_SOURCES[store] ? kv.get(pk(projectId, store), 'SNAP#overview') : null]);
      const { pk: _, sk, ...now } = overview ?? {};
      return meta ? { reviews: meta.reviews ?? 0, syncedAt: meta.synced_at ?? null, summary: meta.summary ?? null, ...(overview ? { overview: now } : {}) } : null;
    },

    // Everything synced for a game from one store (a disconnected or changed app), but for the items `keep` names by the
    // start of their sk: ['R#', 'META'] keeps the reviews' days and META. → how many went
    async clear(projectId, store, { keep = [] } = {}) {
      const items = (await kv.query(pk(projectId, store), '')).filter((item) => !keep.some((start) => item.sk.startsWith(start)));
      for (const item of items) await kv.remove(item.pk, item.sk);
      return items.length;
    },
  };
}

// A day of sales as kept: units and returns (Steam), and the Microsoft Store's acquisitions by kind, on Xbox consoles,
// its add-ons and what players paid in dollars when Microsoft says.
function salesDay({ units, returns, kinds, xbox, paid_usd, addons, addons_usd, addons_by }) {
  const counts = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => Number.isFinite(v)).slice(0, 20));
  return {
    units,
    returns,
    ...(kinds ? { kinds: counts(kinds), xbox: xbox ?? 0, addons: addons ?? 0, addons_by: counts(addons_by) } : {}),
    ...(Number.isFinite(paid_usd) ? { paid_usd } : {}),
    ...(Number.isFinite(addons_usd) ? { addons_usd } : {}),
  };
}

// The month items a read takes, in this order.
const MONTHLY = ['RH', 'PL', 'SALES', 'WISH', 'VIT', 'TRAF'];

// An itch.io day as kept: its counts, earnings by currency, and what says how it was counted.
function trafficDay(r) {
  const count = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
  const earnings = Object.fromEntries(Object.entries(r.earnings ?? {}).filter(([c, v]) => /^[A-Z]{3}$/.test(c) && Number.isFinite(v)).map(([c, v]) => [c, round(v, 2)]));
  return {
    views: count(r.views),
    downloads: count(r.downloads),
    purchases: count(r.purchases),
    earnings,
    ...(Number.isFinite(r.from) ? { from: r.from } : {}),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(r.since ?? '') ? { since: r.since } : {}),
    ...(r.removed && Object.keys(r.removed).length ? { removed: r.removed } : {}),
    ...(r.incomplete ? { incomplete: true } : {}),
  };
}

// Day-item prefixes from `to` back to `from`, newest first: R#2026-10-3 (the 30th and 31st), R#2026-10-2 (20th–29th),
// R#2026-10-1, R#2026-10-0, then the month before, so a read stops once it has enough.
function dayPrefixes(from, to) {
  const out = [];
  for (const month of monthsBetween(from, to).reverse()) {
    for (const d of ['3', '2', '1', '0']) {
      const first = Date.parse(`${month}-${d === '0' ? '01' : `${d}0`}T00:00:00Z`);
      const last = d === '3' ? Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1) : Date.parse(`${month}-${d === '0' ? '10' : `${Number(d) + 1}0`}T00:00:00Z`);
      if (Number.isNaN(first) || first > to || last <= from) continue;
      out.push(`R#${month}-${d}`);
    }
  }
  return out;
}

function monthsBetween(from, to) {
  const out = [];
  const d = new Date(Math.max(0, from));
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth();
  while (Date.UTC(y, m, 1) <= to) {
    out.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    if (++m === 12) [y, m] = [y + 1, 0];
  }
  return out;
}

const isoDay = (ts) => new Date(ts).toISOString().slice(0, 10);

// ───────────────────────────── the join ─────────────────────────────

// Each release of a game on a store, oldest first: when it went live and which Glitchless version it was. From the
// store's release history (Steam: the builds set live on the default branch, with the publisher key; the App Store:
// its versions), else for a store whose reviews and vitals name their version, the versions they name, else the builds
// the game's sessions name (the SDK's Steam build, SPEC §4c), else the store's patch notes, else the versions
// Glitchless saw first. → [{ key, label, version, build_id, from, to, source, title }]
export function storeReleases(ctx, st) {
  if (!st) return [];
  return (st.releaseCache ??= releasesOf(ctx, st));
}

function releasesOf(ctx, st) {
  const vers = versionsOf(ctx);
  const fact = STORES[st.store]?.buildFact;
  const known = [...new Set([...vers.map((v) => v.version), ...(st.versions ?? [])])].filter(Boolean).sort((a, b) => b.length - a.length);
  const usable = (list) => (list ?? []).filter((m) => Number.isFinite(m.from));
  let marks = usable(st.releases);
  if (!marks.length && STORES[st.store]?.versioned) marks = versionsNamed(st);
  if (!marks.length && fact) marks = buildsSeen(ctx, fact);
  if (!marks.length) marks = usable(st.notes);
  if (!marks.length) marks = versionMarks(vers.filter((v) => v.sessions >= 3));
  marks = [...marks].sort((a, b) => a.from - b.from);
  return marks.map((m, i) => {
    const to = marks[i + 1]?.from ?? Infinity;
    const buildId = m.build_id != null ? String(m.build_id) : null;
    const version = m.version ?? (buildId && fact ? versionOfBuild(ctx, fact, buildId) : null) ?? versionIn(m.title, known) ?? dominantVersion(vers, m.from, to);
    const label = buildId && m.source !== 'store_version' ? `build ${buildId}${version ? ` (${version})` : ''}` : m.source === 'patch_notes' ? (version ?? (m.title?.length > 40 ? `${m.title.slice(0, 39)}…` : (m.title ?? ''))) : version;
    return { key: (m.source === 'store_version' ? version : buildId) ?? version ?? `notes-${m.from}`, label, version, build_id: buildId, from: m.from, to, source: m.source, title: m.title || null, ...(m.approx ? { approx: true } : {}), ...(m.url ? { url: m.url } : {}) };
  });
}

// The versions Glitchless saw, in release order (analytics.js versions()), each from its first sighting: a version the
// store has no sighting of starts no later than the one after it, so a release always ends where the next begins.
function versionMarks(vers) {
  const marks = vers.map((v) => ({ source: 'version', version: v.version, from: seenAt(v) }));
  for (let i = marks.length - 2; i >= 0; i--) marks[i].from = Math.min(marks[i].from, marks[i + 1].from);
  return marks;
}

// When Glitchless first saw a version: the store's first sighting, else its first session in the range.
const seenAt = (v) => v.first_seen_ever ?? v.first_seen;

// The versions a store's reviews and vitals name, each from its first review (or day of vitals).
function versionsNamed(st) {
  const first = new Map();
  const build = new Map();
  for (const r of st.reviews ?? []) if (r.version) first.set(r.version, Math.min(first.get(r.version) ?? Infinity, r.ts));
  for (const v of st.vitals ?? []) {
    if (!v.version) continue;
    if (v.build != null) build.set(v.version, String(v.build));
    if (v.period !== 'version' && v.day) first.set(v.version, Math.min(first.get(v.version) ?? Infinity, Date.parse(`${v.day}T00:00:00Z`)));
    else if (!first.has(v.version)) first.set(v.version, Infinity);
  }
  return [...first].filter(([, from]) => Number.isFinite(from)).map(([version, from]) => ({ source: 'store_version', version, from, ...(build.has(version) ? { build_id: build.get(version) } : {}) }));
}

// Builds the sessions name (session_start's device[fact]) seen in 3 or more sessions: each from its first session.
function buildsSeen(ctx, fact) {
  const builds = new Map();
  for (const s of ctx.sessions?.values() ?? []) {
    const b = s.device?.[fact];
    if (b == null || b === '' || b === 0) continue;
    const at = s.start ?? s.first_ts;
    const g = builds.get(String(b)) ?? { first: Infinity, n: 0 };
    g.first = Math.min(g.first, at);
    g.n++;
    builds.set(String(b), g);
  }
  return [...builds].filter(([, g]) => g.n >= 3).map(([id, g]) => ({ source: 'sessions', build_id: id, from: g.first }));
}

// The version most of the sessions that name this build ran.
function versionOfBuild(ctx, fact, buildId) {
  const n = new Map();
  for (const s of ctx.sessions?.values() ?? []) if (String(s.device?.[fact] ?? '') === buildId && s.version) n.set(s.version, (n.get(s.version) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// A known version written in a build description or patch notes title ("Patch 1.4.2", "v1.4.2 hotfix").
function versionIn(title, known) {
  if (!title) return null;
  return known.find((v) => new RegExp(`(^|[^\\w.])v?${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w.])`, 'i').test(title)) ?? null;
}

// The version most sessions ran that Glitchless first saw while this release was live.
function dominantVersion(vers, from, to) {
  const live = vers.filter((v) => seenAt(v) >= from - 6 * HOUR && seenAt(v) < to);
  return live.sort((a, b) => b.sessions - a.sessions)[0]?.version ?? null;
}

function versionsOf(ctx) {
  return (ctx.reviewVersions ??= versions(ctx, { events: 0 }));
}

// The version most sessions ran that Glitchless first saw before a release went live: what players had before it,
// when the store names no release before (a first sync knows only the build on each branch now).
function versionBefore(ctx, ts) {
  return versionsOf(ctx).filter((v) => seenAt(v) < ts - 6 * HOUR).sort((a, b) => b.sessions - a.sessions)[0]?.version ?? null;
}

// The release a review belongs to: the one it names (a store that says which version was reviewed), else the one
// live when it was written.
function releaseOf(rels, r) {
  if (r.version) {
    const named = rels.filter((x) => x.version === r.version);
    if (named.length) return named.at(-1);
  }
  let at = null;
  for (const x of rels) if (x.from <= r.ts) at = x;
  return at;
}

const emptyCounts = () => ({ reviews: 0, up: 0, down: 0, perf: 0, up_deck: 0, down_deck: 0, perf_deck: 0 });

// Review counts over [from, to) from the hourly counts.
function countsIn(hours, from, to) {
  const c = emptyCounts();
  for (const [hour, up, down, perf, upDeck, downDeck, perfDeck] of hours) {
    if (hour < from || hour >= to) continue;
    c.up += up;
    c.down += down;
    c.perf += perf;
    c.up_deck += upDeck;
    c.down_deck += downDeck;
    c.perf_deck += perfDeck;
  }
  c.reviews = c.up + c.down;
  return c;
}

// Review counts of the reviews kept that `keep` takes (a store whose reviews name their version is counted by version,
// from the reviews themselves).
function countsOf(reviews, keep) {
  const c = emptyCounts();
  for (const r of reviews) {
    if (!keep(r)) continue;
    const perf = !r.up && r.topics.length > 0;
    c[r.up ? 'up' : 'down']++;
    if (perf) c.perf++;
    if (inSegment(r)) {
      c[r.up ? 'up_deck' : 'down_deck']++;
      if (perf) c.perf_deck++;
    }
  }
  c.reviews = c.up + c.down;
  return c;
}

// A release's reviews in [from, to]: by the version they name where the store says it, else by when they were written.
function releaseCounts(st, rels, rel, from, to) {
  if (STORES[st.store]?.versioned) return countsOf(st.reviews, (r) => r.ts >= from && r.ts <= to && releaseOf(rels, r) === rel);
  return countsIn(st.hours, Math.max(rel.from, from), Math.min(rel.to, to + 1));
}

// Each release live in [from, to] with its reviews in the window and what Glitchless measured on its version, newest
// first. Reviews from before the first release Glitchless knows of are a row of their own.
function releaseRows(ctx, st, rels, from, to) {
  const vers = new Map(versionsOf(ctx).map((v) => [v.version, v]));
  const segment = Boolean(STORES[st.store]?.segment);
  const versioned = STORES[st.store]?.versioned;
  const row = (r, c) => {
    const v = r.version ? vers.get(r.version) : null;
    return {
      key: r.key,
      label: r.label,
      version: r.version,
      build_id: r.build_id,
      source: r.source,
      from: r.from,
      to: Number.isFinite(r.to) ? r.to : null,
      reviews: c.reviews,
      positive_pct: pct(c.up, c.reviews),
      negative: c.down,
      perf_negative: c.perf,
      perf_pct: pct(c.perf, c.reviews),
      deck_pct: segment ? pct(c.up_deck + c.down_deck, c.reviews) : null,
      sessions: v?.sessions ?? null,
      frame_p95: v?.frame_p95 ?? null,
      crash_free_pct: v ? v.crash_free_pct : null,
    };
  };
  const live = rels.filter((r) => (versioned ? true : r.from <= to && r.to > from));
  const rows = live.map((r) => row(r, releaseCounts(st, rels, r, from, to))).filter((r) => !versioned || r.reviews);
  const first = rels[0];
  if (!first || first.from > from) {
    const c = versioned ? countsOf(st.reviews, (r) => r.ts >= from && r.ts <= to && !releaseOf(rels, r)) : countsIn(st.hours, from, first ? Math.min(first.from, to + 1) : to + 1);
    if (c.reviews) rows.unshift(row({ key: 'before', label: first ? `before ${first.label}` : 'every build', version: first ? versionBefore(ctx, first.from) : null, build_id: null, source: null, from: null, to: first?.from ?? Infinity }, c));
  }
  return rows.reverse();
}

// The store a panel or query names, else the game's first connected one (a store of STORES, not a revenue source).
function pickStore(ctx, store) {
  const all = ctx.stores ?? {};
  if (store) return STORES[store] ? (all[store] ?? null) : null;
  return Object.values(all).find((x) => STORES[x.store]) ?? null;
}

// ── board panels (board.js) ──

// The store panel types: default titles (with the panel's `store`), sizes, and whether a share link shows them (units,
// returns and wishlists are a game's business, so only on a link made to show sums).
export const STORE_PANELS = {
  __proto__: null,
  store_reviews: { title: (p) => `${p.store ? storeName(p.store) : 'Store'} reviews by build`, size: 'l', shared: true },
  store_vitals: { title: (p) => `${p.store ? storeName(p.store) : 'Store'} vitals next to Glitchless`, size: 'l', shared: true },
  store_players: { title: (p) => `On ${p.store ? storeName(p.store) : 'the store'} now vs measured`, size: 'm', shared: true },
  // itch.io's: page views, browser plays (measured), downloads and purchases, a funnel by day; the Microsoft Store's:
  // acquisitions of the game and its add-ons by day.
  store_sales: { title: (p) => (p.store === 'itch' ? 'itch.io: page views to purchases' : p.store === 'microsoft_store' ? 'Acquisitions and add-ons' : 'Units, returns and wishlists'), size: 'm', shared: 'sums', hidden: (p) => (p.store === 'itch' ? "itch.io's views, downloads and purchases are not shown on this shared board." : p.store === 'microsoft_store' ? 'Acquisitions and add-ons are not shown on this shared board.' : 'Units, returns and wishlists are not shown on this shared board.') },
  // Stars: the window's written reviews' average, and the store's own rating (the App Store's, Steam's summary).
  store_score: { title: (p) => `${p.store ? storeName(p.store) : 'Store'} rating`, size: 's', shared: true },
  // A revenue source's revenue, MRR, subscriptions and trials (revenue.js; `measure`): money, so like sales.
  store_revenue: REVENUE_PANEL,
};

// A store panel's own field: `store`, one of STORES (default: the game's first connected store); store_revenue's are
// revenue.js's. → fields or throws.
export function storePanelFields(p, at, BoardError) {
  if (p.type === 'store_revenue') return revenuePanelFields(p, at, BoardError);
  if (p.store == null) return {};
  if (!STORES[p.store]) throw new BoardError(`${at}.store must be one of ${Object.keys(STORES).join(', ')}`);
  return { store: p.store };
}

// A page per connected store on the automatic dashboard: its reviews by build, its vitals next to Glitchless's, its
// players online, frame times (to read next to the reviews), its units, returns and wishlists; then a Revenue page for
// a revenue source (revenue.js). Roblox's page leads with what it has instead of reviews: its rating (thumbs up and
// down), daily active and new users, retention (which the anonymous Roblox SDK can't count), then its vitals. itch.io's
// is its funnel (page views, browser plays, downloads, purchases) and where the game's sessions were played ($site). The
// Microsoft Store's leads with its ratings and acquisitions, which come with every connection.
// For a game that has sent no play (ctx.unplayed, app.js storesAlone) they have only what the stores count: no panel of
// what Glitchless measured (players, revenue per player, where it was played), and no title that sets the store's
// numbers next to Glitchless's.
export function storePages(ctx, { frames = false } = {}) {
  const all = Object.entries(ctx.stores ?? {});
  const played = !ctx.unplayed;
  const revenue = all.filter(([store, st]) => REVENUE_SOURCES[store] && !REVENUE_SOURCES[store].onStorePage && bringsRevenue(st));
  return [...all.filter(([store]) => STORES[store]).map(([store, st]) => storePage(store, { frames, played, sales: Boolean(st.sales || st.wishlists || st.keys?.financial), revenue: bringsRevenue(st) })), ...revenue.map(([store], i) => revenuePage(store, { id: i ? `revenue-${store}` : 'revenue', named: revenue.length > 1, played }))];
}

function storePage(store, { id = store.replace(/_/g, '-'), frames = false, played = true, sales = false, revenue = true } = {}) {
  // What Glitchless measured, and the panels that set the store's numbers next to it, only for a game that has sent play.
  const measured = (...panels) => (played ? panels : []);
  const vitals = { type: 'store_vitals', store, size: 'l', ...(played ? {} : { title: `${storeName(store)} vitals` }) };
  const playersNow = { type: 'store_players', store, size: 'm', ...(played ? {} : { title: `On ${storeName(store)} now` }) };
  if (store === 'itch') {
    return {
      id,
      title: storeName(store),
      icon: 'flag',
      panels: [
        { type: 'store_sales', store, size: 'l' },
        { type: 'store_revenue', store, measure: 'revenue', size: 's' },
        ...measured({ type: 'store_revenue', store, measure: 'per_player', size: 's' }, { type: 'stat', metric: 'players', title: 'Players measured', size: 's' }, { type: 'breakdown', by: '$site', title: 'Where it was played', size: 'm' }),
        { type: 'store_revenue', store, measure: 'by_day', size: 'm' },
        ...(frames ? [{ type: 'frame_time', size: 'm' }] : []),
      ],
    };
  }
  if (store === 'microsoft_store') {
    return {
      id,
      title: storeName(store),
      icon: 'flag',
      panels: [
        { type: 'store_score', store, size: 's' },
        { type: 'store_sales', store, size: 'm' },
        ...measured({ type: 'stat', metric: 'players', title: 'Players measured', size: 's' }),
        { type: 'store_reviews', store, size: 'l' },
        vitals,
        ...(frames ? [{ type: 'frame_time', size: 'm' }] : []),
      ],
    };
  }
  if (store === 'roblox') {
    const source = (measure, size) => ({ type: 'store_revenue', store, measure, size });
    return {
      id,
      title: storeName(store),
      icon: 'flag',
      panels: [
        { type: 'store_score', store, size: 's' },
        ...(revenue ? [source('active_users', 's'), source('installs', 's')] : []),
        ...measured({ type: 'stat', metric: 'players', title: 'Players measured', size: 's' }),
        ...(revenue ? [source('retention', 'm')] : []),
        playersNow,
        ...(revenue ? [vitals] : []),
        ...(frames ? [{ type: 'frame_time', size: 'm' }] : []),
      ],
    };
  }
  return {
    id,
    title: storeName(store),
    icon: 'flag',
    panels: [
      { type: 'store_reviews', store, size: 'l' },
      ...(STORES[store]?.vitals.length ? [vitals] : []),
      ...(STORES[store]?.players ? [playersNow] : []),
      ...(frames ? [{ type: 'frame_time', size: 'm' }] : []),
      ...(sales ? [{ type: 'store_sales', store, size: 'l' }] : []),
    ],
  };
}

// A saved dashboard with the page the automatic one gets for a store just connected, after its first page, so
// connecting a store shows it whoever designed the dashboard (a revenue source: its Revenue page). → the new dashboard,
// or null when there is no saved one (the automatic dashboard has the page already) or a page shows that store (a
// store panel naming it, or naming none; for a revenue source, a store_revenue panel).
export function withStorePage(dashboard, store, { sales = false, revenue = true } = {}) {
  if (!dashboard?.pages) return null;
  // itch.io's money is on its own page.
  if (REVENUE_SOURCES[store]?.onStorePage) return storeOnly(dashboard, store, { sales });
  // Roblox is a store and a revenue source: its page, then its Revenue page after it.
  // (revenue: false when the connection brings no revenue, so no page that would stay empty.)
  if (STORES[store] && REVENUE_SOURCES[store]) {
    if (!revenue) return storeOnly(dashboard, store, { sales, revenue });
    const page = storeOnly(dashboard, store, { sales });
    const next = page ?? dashboard;
    const at = next.pages.findIndex((p) => (p.panels ?? []).some((x) => x.type === 'store_score' && x.store === store));
    const money = withRevenuePage(next, store);
    if (!money) return page;
    if (at < 0) return money;
    // After the store's own page rather than the first.
    const added = money.pages.find((p) => !next.pages.some((q) => q.id === p.id));
    const rest = money.pages.filter((p) => p !== added).map((p) => next.pages.find((q) => q.id === p.id) ?? p);
    return { ...money, pages: [...rest.slice(0, at + 1), added, ...rest.slice(at + 1)] };
  }
  return REVENUE_SOURCES[store] ? withRevenuePage(dashboard, store) : storeOnly(dashboard, store, { sales });
}

// withStorePage, kept to `max` pages (the most a dashboard may have, board.js MAX_PAGES): the pages it adds that fit, in
// order (Roblox's own page before its Revenue page), and the rest left out. → { dashboard: the new one, or null when
// nothing is added; left: the titles of the pages that didn't fit }
export function storePagesThatFit(dashboard, store, opts, max) {
  const next = withStorePage(dashboard, store, opts);
  if (!next) return { dashboard: null, left: [] };
  if (next.pages.length <= max) return { dashboard: next, left: [] };
  const had = new Map(dashboard.pages.map((p) => [p.id, p]));
  const added = next.pages.filter((p) => !had.has(p.id));
  const kept = added.slice(0, Math.max(0, max - dashboard.pages.length));
  const left = added.filter((p) => !kept.includes(p)).map((p) => p.title);
  // (The pages it had stay as they were: only a Revenue page added next to another renames that one, and a Revenue page
  // is the one left out here.)
  const pages = next.pages.filter((p) => had.has(p.id) || kept.includes(p)).map((p) => had.get(p.id) ?? p);
  return { dashboard: kept.length ? { ...next, pages } : null, left };
}

function storeOnly(dashboard, store, { sales = false, revenue = true } = {}) {
  const pages = dashboard.pages;
  if (pages.some((p) => (p.panels ?? []).some((x) => STORE_PANELS[x.type] && x.type !== 'store_revenue' && (x.store ?? store) === store))) return null;
  const ids = new Set(pages.map((p) => p.id));
  const base = store.replace(/_/g, '-');
  let id = base;
  for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
  return { ...dashboard, pages: [...pages.slice(0, 1), storePage(store, { id, sales, revenue }), ...pages.slice(1)] };
}

function withRevenuePage(dashboard, store) {
  const pages = dashboard.pages;
  // (Roblox's page has its users and retention panels, which aren't its Revenue page.)
  const money = (x) => store !== 'roblox' || ['revenue', 'by_day', 'per_player'].includes(x.measure);
  if (pages.some((p) => (p.panels ?? []).some((x) => x.type === 'store_revenue' && (x.store ?? store) === store && money(x)))) return null;
  const ids = new Set(pages.map((p) => p.id));
  const base = 'revenue';
  let id = base;
  for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
  // A game with another revenue source's page already: this one says whose it is, and so does that one if it still has
  // the name it came with.
  const other = (p) => [...new Set((p.panels ?? []).filter((x) => x.type === 'store_revenue' && x.store && x.store !== store).map((x) => x.store))];
  const named = pages.some((p) => other(p).length);
  const kept = named ? pages.map((p) => (p.title === 'Revenue' && other(p).length === 1 ? { ...p, title: `${REVENUE_SOURCES[other(p)[0]]?.name ?? other(p)[0]} revenue` } : p)) : pages;
  return { ...dashboard, pages: [...kept.slice(0, 1), revenuePage(store, { id, named }), ...kept.slice(1)] };
}

// `currency`: the dashboard's (the game's one currency, sums.js), for revenue.
export function storePanel(ctx, p, { currency = null } = {}) {
  if (p.type === 'store_revenue') return revenuePanel(ctx, p, { currency });
  const st = pickStore(ctx, p.store);
  if (!st) return { empty: true, why: p.store && ctx.stores ? `This game has no ${storeName(p.store)} connection (Glitchless Cloud: Settings → Integrations).` : NOT_CONNECTED };
  const named = { store: st.store, store_name: storeName(st.store) };
  if (p.type === 'store_reviews') return { ...named, ...reviewsPanel(ctx, st) };
  if (p.type === 'store_vitals') return { ...named, ...vitalsPanel(ctx, st) };
  if (p.type === 'store_players') return { ...named, ...playersPanel(ctx, st) };
  if (p.type === 'store_sales') return { ...named, ...salesPanel(ctx, st) };
  if (p.type === 'store_score') return { ...named, ...scorePanel(ctx, st) };
  return {};
}

const notSynced = (st) => `${storeName(st.store)} has not been synced yet: the first sync runs within the hour.`;
const NO_REVIEWS = {
  __proto__: null,
  roblox: "Roblox has no written reviews: players give a thumbs up or down, which the Roblox rating panel shows (store_score).",
  itch: "itch.io has no API for a game's comments or ratings, so Glitchless doesn't read them. Its page views, downloads and purchases are on the itch.io panel (store_sales; glitchless_store with show \"sales\").",
};

function reviewsPanel(ctx, st) {
  if (STORES[st.store]?.reviews === false) return { empty: true, why: NO_REVIEWS[st.store] };
  const { from, to } = ctx;
  const total = countsIn(st.hours, from, to + 1);
  if (!total.reviews) return { empty: true, why: st.synced_at ? `No ${storeName(st.store)} reviews were written in this window.` : notSynced(st), summary: st.summary };
  const bucket = to - from > 3 * DAY ? DAY : HOUR;
  const first = Math.floor(from / bucket) * bucket;
  const ts = [];
  for (let t = first; t <= to; t += bucket) ts.push(t);
  const up = ts.map(() => 0);
  const down = ts.map(() => 0);
  const perf = ts.map(() => 0);
  for (const [hour, u, d, dp] of st.hours) {
    if (hour < from || hour > to) continue; // the hours the total counts
    const i = Math.floor((hour - first) / bucket);
    if (i < 0 || i >= ts.length) continue;
    up[i] += u;
    down[i] += d;
    perf[i] += dp;
  }
  const rels = storeReleases(ctx, st);
  return {
    summary: st.summary,
    bucket_ms: bucket,
    ts,
    series: [
      { label: 'Positive', values: up },
      { label: 'Negative', values: down },
      { label: 'Negative about performance', values: perf },
    ],
    markers: rels.filter((r) => r.from >= from && r.from <= to).map((r) => ({ ts: r.from, label: r.label })),
    builds: releaseRows(ctx, st, rels, from, to),
    source: rels[0]?.source ?? null,
    segment: STORES[st.store]?.segment ?? null,
    total: total.reviews,
    positive_pct: pct(total.up, total.reviews),
    perf_negative: total.perf,
  };
}

// A store's score: the average stars of the written reviews Glitchless synced in the window and how many (Steam: the
// share of them that recommend the game), next to the store's own overall number where it gives one: the App Store's
// rating from Apple's public lookup (every rating, with or without a review, in the countries the connection reads),
// Steam's review summary. Google Play has no API for its overall rating, so it has the synced reviews' average only.
// Roblox has no reviews: its rating is the thumbs up and down players give the experience, with its favorites and
// visits, from its public stats once a day.
function scorePanel(ctx, st) {
  const name = storeName(st.store);
  if (st.store === 'roblox') return robloxScore(st);
  if (STORES[st.store]?.reviews === false) return { empty: true, why: NO_REVIEWS[st.store] };
  const from = Math.max(ctx.from, st.reviews_from ?? ctx.from);
  const stars = st.store !== 'steam';
  const rated = stars ? (st.reviews ?? []).filter((r) => r.ts >= from && r.ts <= ctx.to && r.rating != null) : [];
  const c = countsIn(st.hours ?? [], ctx.from, ctx.to + 1);
  const synced = stars
    ? rated.length ? { average: round(rated.reduce((a, r) => a + r.rating, 0) / rated.length, 1), reviews: rated.length, stars: [1, 2, 3, 4, 5].map((n) => rated.filter((r) => r.rating === n).length), since: from > ctx.from ? from : null, capped: Boolean(st.capped) } : null
    : c.reviews ? { positive_pct: pct(c.up, c.reviews), reviews: c.reviews } : null;
  const r = st.snapshots?.rating;
  const overall =
    st.store === 'app_store' && r?.average != null
      ? { average: r.average, count: r.count, countries: (r.countries ?? []).filter((x) => x.count > 0).map((x) => x.country), day: r.day, current: currentRating(r) }
      : st.store === 'steam' && st.summary?.total
        ? { desc: st.summary.desc ?? null, positive_pct: pct(st.summary.positive, st.summary.total), count: st.summary.total }
        : st.store === 'microsoft_store'
          ? msRatings(ctx, r)
          : null;
  if (!synced && !overall) return { empty: true, why: st.synced_at ? (st.store === 'app_store' ? `No ${name} reviews in this window, and no rating from Apple yet: it is read once a day.` : st.store === 'microsoft_store' ? `No ${name} reviews or ratings in this window: Microsoft's ratings are read once a day, a day or more late.` : `No ${name} reviews were written in this window.`) : notSynced(st) };
  const notes = [];
  if (st.store === 'google_play') notes.push("Google Play has no API for its overall rating, so this is the average of the written reviews Glitchless synced (Google Play gives a week of them at a time).");
  if (st.store === 'app_store') notes.push(overall ? `Apple's rating counts every rating in ${overall.countries.map((x) => x.toUpperCase()).join(', ')}, with or without a review, for every version; the reviews' average is of the written reviews Glitchless synced.` : "Apple's own rating is read once a day from its public lookup: none yet.");
  if (st.store === 'microsoft_store') notes.push(overall ? `Microsoft's ratings are every rating players gave in this window, with or without a review, on any version and device${overall.since ? ` (kept from ${overall.since}, the plan's retention)` : ''}; the reviews' average is of the written reviews Glitchless synced.` : "Microsoft's ratings are read once a day: none in this window yet.");
  return { synced, overall, notes };
}

// The Microsoft Store's ratings in the window, from its stars by day (read once a day over the plan's retention):
// { average, count, stars: [1★…5★], since, day } or null when none.
function msRatings(ctx, r) {
  const lo = isoDay(ctx.from);
  const hi = isoDay(ctx.to);
  const stars = [0, 0, 0, 0, 0];
  for (const [day, counts] of Object.entries(r?.days ?? {})) if (day >= lo && day <= hi) counts.forEach((n, i) => (stars[i] += n));
  const count = stars.reduce((a, n) => a + n, 0);
  if (!count) return null;
  return { average: round(stars.reduce((a, n, i) => a + n * (i + 1), 0) / count, 2), count, stars, since: r.from && r.from > lo ? r.from : null, day: r.day ?? null };
}

function robloxScore(st) {
  const r = st.snapshots?.public;
  if (!r) return { empty: true, why: st.synced_at ? "Roblox's thumbs up and down are read once a day: none yet." : notSynced(st) };
  const votes = (r.up ?? 0) + (r.down ?? 0);
  return {
    synced: null,
    overall: { up: r.up ?? null, down: r.down ?? null, votes, positive_pct: votes ? pct(r.up, votes) : null, favorites: r.favorites ?? null, visits: r.visits ?? null, playing: r.playing ?? null, day: r.day ?? null },
    notes: [
      'Roblox has no written reviews: players give the experience a thumbs up or down, all time. Favorites and visits are all time too; a visit is a time someone joined.',
      ...(r.private ? ['The experience is private: Roblox shows the public only its thumbs up and down, so players now, favorites and visits come once it is public.'] : []),
    ],
  };
}

// The current version's rating, summed over the countries that have one.
function currentRating(r) {
  const list = (r.countries ?? []).filter((x) => x.current_average != null && x.current_count > 0);
  const count = list.reduce((a, x) => a + x.current_count, 0);
  return count ? { average: round(list.reduce((a, x) => a + x.current_average * x.current_count, 0) / count, 2), count, version: list.find((x) => x.version)?.version ?? null } : null;
}

// Players online, as the store counts them each sync, next to the sessions Glitchless saw playing in that minute: the
// gap is the players whose build sends no telemetry (an older build, telemetry turned off, a version without the SDK).
function playersPanel(ctx, st) {
  if (!st.players) return { empty: true, why: `${storeName(st.store)} doesn't count players online.` };
  const samples = st.players.filter(([ts]) => ts >= ctx.from && ts <= ctx.to);
  if (!samples.length) return { empty: true, why: st.synced_at ? `No players-online counts in this window: ${storeName(st.store)} is asked once an hour.` : notSynced(st) };
  const counted = samples.map(([, n]) => n);
  const peak = samples.reduce((b, s) => (s[1] > b[1] ? s : b), samples[0]);
  const base = { ts: samples.map(([ts]) => ts), peak: { ts: peak[0], store: peak[1] } };
  const label = `On ${storeName(st.store)}`;
  if (ctx.unplayed) return { ...base, series: [{ label, values: counted }], latest: { ts: samples.at(-1)[0], store: samples.at(-1)[1], glitchless: null }, coverage_pct: null };
  if (ctx.daily) return { ...base, series: [{ label, values: counted }], latest: { ts: samples.at(-1)[0], store: samples.at(-1)[1], glitchless: null }, coverage_pct: null, why_no_coverage: 'Measured players are counted by the minute for ranges of 31 days or less.' };
  const perMinute = new Map();
  for (const s of ctx.sessions.values()) for (const m of s.minutes ?? []) perMinute.set(m, (perMinute.get(m) || 0) + 1);
  const measured = samples.map(([ts]) => {
    const m = Math.floor(ts / 60_000) * 60_000;
    return Math.max(perMinute.get(m) || 0, perMinute.get(m - 60_000) || 0);
  });
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  return {
    ...base,
    series: [
      { label, values: counted },
      { label: 'Measured by Glitchless', values: measured },
    ],
    latest: { ts: samples.at(-1)[0], store: counted.at(-1), glitchless: measured.at(-1) },
    coverage_pct: pct(sum(measured), sum(counted)),
  };
}

function salesPanel(ctx, st) {
  if (st.store === 'itch') return itchFunnel(ctx, st);
  if (st.store === 'microsoft_store') return msAcquisitions(ctx, st);
  if (!st.sales && !st.wishlists) return { empty: true, why: st.keys?.financial ? `No units, returns or wishlists in this window yet: ${storeName(st.store)} reports them once a day.` : st.store === 'steam' ? 'Units, returns and wishlists need a Financial API Group key (Glitchless Cloud: Settings → Integrations → Steam).' : `No units or returns from ${storeName(st.store)}.` };
  const lo = isoDay(ctx.from);
  const hi = isoDay(ctx.to);
  const days = [...new Set([...(st.sales ?? []), ...(st.wishlists ?? [])].map((r) => r.day).filter((d) => d >= lo && d <= hi))].sort();
  if (!days.length) return { empty: true, why: 'No units, returns or wishlists in this window.' };
  const sales = new Map((st.sales ?? []).map((r) => [r.day, r]));
  const wish = new Map((st.wishlists ?? []).map((r) => [r.day, r]));
  const col = (m, k) => days.map((d) => m.get(d)?.[k] ?? (m.size ? 0 : null));
  const sum = (m, k) => days.reduce((a, d) => a + (m.get(d)?.[k] ?? 0), 0);
  const units = sum(sales, 'units');
  const returns = sum(sales, 'returns');
  return {
    ts: days.map((d) => Date.parse(`${d}T00:00:00Z`)),
    ...(st.sales ? { sales_series: [{ label: 'Units sold', values: col(sales, 'units') }, { label: 'Returns', values: col(sales, 'returns') }] } : {}),
    ...(st.wishlists ? { wishlist_series: [{ label: 'Wishlist adds', values: col(wish, 'adds') }, { label: 'Wishlist deletes', values: col(wish, 'deletes') }] } : {}),
    totals: {
      units: st.sales ? units : null,
      returns: st.sales ? returns : null,
      return_pct: st.sales ? pct(returns, units) : null,
      wishlist_adds: st.wishlists ? sum(wish, 'adds') : null,
      wishlist_deletes: st.wishlists ? sum(wish, 'deletes') : null,
      wishlist_purchases: st.wishlists ? sum(wish, 'purchases') : null,
    },
  };
}

// The Microsoft Store's acquisitions of the game and of its add-ons by UTC day (each time someone got it: bought it, got
// it free, a trial, through Xbox Game Pass, a pre-order), with the window's totals by kind, how many were on an Xbox
// console, the add-ons most acquired, and what players paid in US dollars where Microsoft says.
function msAcquisitions(ctx, st) {
  const lo = isoDay(ctx.from);
  const hi = isoDay(ctx.to);
  const rows = (st.sales ?? []).filter((r) => r.day >= lo && r.day <= hi).sort((a, b) => (a.day < b.day ? -1 : 1));
  if (!rows.length) return { empty: true, why: st.synced_at ? 'No acquisitions from the Microsoft Store in this window yet: Microsoft reports them a day or more late, and they are read once a day.' : notSynced(st) };
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const money = (k) => (rows.some((r) => Number.isFinite(r[k])) ? round(sum(k), 2) : null);
  const tally = (k) => {
    const out = {};
    for (const r of rows) for (const [name, n] of Object.entries(r[k] ?? {})) out[name] = (out[name] ?? 0) + n;
    return Object.entries(out).sort((a, b) => b[1] - a[1]);
  };
  const units = sum('units');
  const xbox = sum('xbox');
  const paid = money('paid_usd');
  const addonsPaid = money('addons_usd');
  return {
    ts: rows.map((r) => Date.parse(`${r.day}T00:00:00Z`)),
    sales_series: [
      { label: 'Acquisitions', values: rows.map((r) => r.units ?? 0) },
      { label: 'Add-on acquisitions', values: rows.map((r) => r.addons ?? 0) },
    ],
    totals: {
      units,
      returns: null,
      return_pct: null,
      wishlist_adds: null,
      wishlist_deletes: null,
      wishlist_purchases: null,
      kinds: Object.fromEntries(tally('kinds')),
      xbox,
      addons: sum('addons'),
      top_addons: tally('addons_by').slice(0, 5).map(([name, count]) => ({ name, count })),
      paid_usd: paid,
      addons_usd: addonsPaid,
    },
    notes: [
      "Acquisitions are Microsoft's count of each time someone got the game (bought it, got it free, a trial, through Xbox Game Pass, a pre-order), by UTC day, a day or more late; add-on acquisitions the same for its add-ons.",
      xbox ? `${xbox} of the ${units} acquisitions were on an Xbox console.` : null,
      paid != null || addonsPaid != null ? `What players paid, in US dollars as Microsoft converts it, before Microsoft's share: ${paid ?? 0} for the game, ${addonsPaid ?? 0} for add-ons.` : null,
    ].filter(Boolean),
  };
}

// itch.io's page by UTC day, as a funnel: page views, the browser plays Glitchless measured on itch.io (sessions whose
// page was on itch.io, sites.js; from the sessions themselves, so over 31 days or less), downloads and purchases, with
// the window's earnings by currency. itch.io gives all-time totals only, so its days are how much they grew between
// the hourly reads (cloud's itch.js): what each day says about how it was counted goes in the notes.
function itchFunnel(ctx, st) {
  const lo = isoDay(ctx.from);
  const hi = isoDay(ctx.to);
  const rows = (st.traffic ?? []).filter((r) => r.day >= lo && r.day <= hi);
  const keyed = Boolean(st.keys?.api);
  // None of a game that has sent no play at all (app.js storesAlone): not counted, rather than 0% of its page views.
  const plays = ctx.daily || ctx.q?.service === null ? null : itchPlays(ctx);
  if (!rows.length && !plays?.sessions) {
    if (!st.synced_at) return { empty: true, why: notSynced(st) };
    if (!keyed) return { empty: true, why: "No browser plays on itch.io in this window, and itch.io's page views, downloads and purchases need an itch.io API key (Glitchless Cloud: Settings → Integrations → itch.io)." };
    const first = st.snapshots?.overview?.first_read;
    return { empty: true, why: first && first >= ctx.from ? `itch.io gives all-time totals only: Glitchless counts a day by how much they grew between its hourly reads, from its first read at ${new Date(first).toISOString().slice(11, 16)} UTC on ${isoDay(first)}. The next sync has the first numbers.` : 'No views, plays, downloads or purchases on itch.io in this window.' };
  }
  const days = [];
  for (let t = Date.parse(`${lo}T00:00:00Z`); isoDay(t) <= hi; t += DAY) days.push(isoDay(t));
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const col = (k) => days.map((d) => (byDay.has(d) ? (byDay.get(d)[k] ?? null) : null));
  const sum = (k) => (rows.some((r) => Number.isFinite(r[k])) ? rows.reduce((a, r) => a + (r[k] ?? 0), 0) : null);
  const earnings = {};
  for (const r of rows) for (const [c, v] of Object.entries(r.earnings ?? {})) earnings[c] = round((earnings[c] ?? 0) + v, 2);
  const totals = { views: sum('views'), plays: plays?.sessions ?? null, players: plays?.players ?? null, downloads: sum('downloads'), purchases: sum('purchases'), earnings };
  // Plays are compared with page views over the same time: the days itch.io's numbers cover, the first from its first read.
  const covers = new Map(rows.map((r) => [r.day, r.from ?? Date.parse(`${r.day}T00:00:00Z`)]));
  const compared = plays ? plays.starts.filter((t) => covers.has(isoDay(t)) && t >= covers.get(isoDay(t))).length : null;
  const per = (k, v = totals[k]) => (totals.views && v != null ? pct(v, totals.views) : null);
  const steps = [
    { step: 'views', label: 'Page views', value: totals.views, of_views_pct: null, source: 'itch.io' },
    { step: 'plays', label: 'Browser plays', value: totals.plays, of_views_pct: per('plays', compared), ...(compared !== totals.plays ? { compared } : {}), source: 'Glitchless' },
    { step: 'downloads', label: 'Downloads', value: totals.downloads, of_views_pct: per('downloads'), source: 'itch.io' },
    { step: 'purchases', label: 'Purchases', value: totals.purchases, of_views_pct: per('purchases'), source: 'itch.io' },
  ];
  return {
    ts: days.map((d) => Date.parse(`${d}T00:00:00Z`)),
    days,
    series: [
      { key: 'views', label: 'Page views (itch.io)', values: col('views') },
      { key: 'plays', label: 'Browser plays (Glitchless)', measured: true, values: plays ? days.map((d) => plays.byDay.get(d) ?? 0) : days.map(() => null) },
      { key: 'downloads', label: 'Downloads (itch.io)', values: col('downloads') },
      { key: 'purchases', label: 'Purchases (itch.io)', values: col('purchases') },
    ],
    earnings_by_day: days.map((d) => byDay.get(d)?.earnings ?? null),
    steps,
    totals,
    incomplete_day: byDay.get(hi)?.incomplete ? hi : null,
    page: st.snapshots?.public ?? null,
    notes: itchNotes(ctx, st, rows, plays, keyed, compared),
  };
}

// The window's sessions played on itch.io: how many, their players (with player IDs), how many began each UTC day, and
// when each began.
function itchPlays(ctx) {
  const byDay = new Map();
  const players = new Set();
  const starts = [];
  for (const s of ctx.sessions.values()) {
    if (siteOf(s) !== ITCH) continue;
    const t = s.start ?? s.first_ts;
    starts.push(t);
    if (hasPlayerId(s)) players.add(s.player_id);
    byDay.set(isoDay(t), (byDay.get(isoDay(t)) ?? 0) + 1);
  }
  return { sessions: starts.length, players: playersAreSessions(ctx) ? null : players.size, byDay, starts };
}

function itchNotes(ctx, st, rows, plays, keyed, compared) {
  const time = (ms) => `${new Date(ms).toISOString().slice(11, 16)} UTC`;
  const out = [];
  if (!keyed) out.push("Page views, downloads and purchases need an itch.io API key (Settings → Integrations → itch.io): without one Glitchless reads only the page's title, price and tags.");
  else out.push("itch.io gives all-time totals only: a day's page views, downloads, purchases and earnings are how much they grew between Glitchless's hourly reads (UTC days), so one in the last hour of a day can count on the next.");
  const first = rows.find((r) => r.from);
  if (first) out.push(`${first.day} counts from ${time(first.from)}, when Glitchless first read itch.io.`);
  for (const r of rows.filter((x) => x.since)) out.push(`${r.day} also has what came in since ${r.since}: Glitchless couldn't read itch.io in between.`);
  for (const r of rows.filter((x) => x.removed)) {
    const what = Object.entries(r.removed).filter(([k, v]) => k !== 'earnings' && v > 0).map(([k, v]) => `${v.toLocaleString('en-US')} ${k}`);
    const money = Object.entries(r.removed.earnings ?? {}).map(([c, v]) => `${v} ${c}`);
    out.push(`On ${r.day} itch.io's totals went down (${[...what, ...(money.length ? [`earnings by ${money.join(', ')}`] : [])].join(', ')}): it takes off purchases it finds were fraud, and refunds. That day counts none of them, never less than zero.`);
  }
  if (ctx.daily) out.push('Browser plays come from the sessions themselves: pick a range of 31 days or less to see them.');
  else out.push("Browser plays are the sessions Glitchless measured on itch.io (in its game frame on itch.zone, or from an itch.io page); itch.io's downloads don't include them, and a player who plays twice is two plays. A Godot web export or a Unity WebGL build doesn't send its page, so its plays on itch.io count here only when the game sets the site property to itch.io.");
  if (compared != null && rows.length && compared !== plays.sessions) out.push(`Browser plays' share of page views counts the ${compared.toLocaleString('en-US')} of them from when itch.io's numbers start${first ? ` (${time(first.from)} on ${first.day})` : ''}, so both cover the same time.`);
  if (plays?.players == null && plays?.sessions) out.push('The game sends no player IDs, so plays are sessions and players are not counted.');
  const currencies = [...new Set(rows.flatMap((r) => Object.keys(r.earnings ?? {})))];
  if (currencies.length > 1) out.push(`itch.io reports earnings in ${currencies.join(' and ')}: each is shown in its own currency, never converted or added together.`);
  return out;
}

// The store_sales query (app.js): one store's own counts by day, next to what Glitchless measured (Steam: units,
// returns and wishlists; itch.io: page views, browser plays, downloads and purchases). glitchless_store with show
// "sales".
export function storeSales(ctx, params = new URLSearchParams()) {
  const store = params.get('store')?.trim() || null;
  if (store && !STORES[store]) return { connected: false, why: `store is one of ${Object.keys(STORES).join(', ')}`, stores: Object.keys(ctx.stores ?? {}) };
  const st = store ? pickStore(ctx, store) : (Object.values(ctx.stores ?? {}).find((x) => STORES[x.store]?.sales) ?? pickStore(ctx, null));
  if (!st) return { connected: false, why: store && ctx.stores ? `This game has no ${storeName(store)} connection (Glitchless Cloud: Settings → Integrations).` : NOT_CONNECTED, stores: Object.keys(ctx.stores ?? {}) };
  if (!STORES[st.store]?.sales) return { connected: true, store: st.store, store_name: storeName(st.store), stores: Object.keys(ctx.stores ?? {}), empty: true, why: `${storeName(st.store)} reports no sales to Glitchless: units, returns and wishlists come from Steam, acquisitions from the Microsoft Store, page views, downloads and purchases from itch.io.` };
  const panel = salesPanel(ctx, st);
  return { connected: true, store: st.store, store_name: storeName(st.store), stores: Object.keys(ctx.stores ?? {}), app_id: st.app_id, synced_at: st.synced_at, ...panel };
}

// ── store vitals next to Glitchless ──

// What Glitchless measured of each version, in the terms the stores' vitals compare with: sessions, frame-time p95,
// hitches a minute, crash-free and crashed sessions, sessions with over a quarter of their frames slower than 20 or 30
// fps (from their frame-time sketch), time to first frame, and the frame rate of the median session and of the slowest
// tenth (each session's median frame rate). Sessions-based measures need a range of 31 days or less.
function measuredByVersion(ctx) {
  if (ctx.measuredCache) return ctx.measuredCache;
  const out = new Map();
  for (const v of versionsOf(ctx)) out.set(v.version, { sessions: v.sessions, frame_p95: v.frame_p95, hitches_per_min: v.hitches_per_min, crash_free_pct: v.crash_free_pct, crashed_pct: v.crash_free_pct == null ? null : round(100 - v.crash_free_pct, 1), slow20_pct: null, slow30_pct: null, ttff_p50: null, fps_p50: null, fps_p10: null });
  const per = new Map();
  for (const s of ctx.daily ? [] : (ctx.sessions?.values() ?? [])) {
    const g = per.get(s.version) ?? { framed: 0, slow20: 0, slow30: 0, ttff: [], fps: [] };
    if (typeof s.sketch?.quantile === 'function' && s.sketch.n) {
      g.framed++;
      const q75 = s.sketch.quantile(0.75);
      if (q75 > 50) g.slow20++;
      if (q75 > 1000 / 30) g.slow30++;
      const q50 = s.sketch.quantile(0.5);
      if (q50 > 0) g.fps.push(1000 / q50);
    }
    if (Number.isFinite(s.ttff)) g.ttff.push(s.ttff);
    per.set(s.version, g);
  }
  for (const [version, g] of per) {
    const m = out.get(version);
    if (!m) continue;
    if (g.framed) Object.assign(m, { slow20_pct: pct(g.slow20, g.framed), slow30_pct: pct(g.slow30, g.framed) });
    if (g.ttff.length) m.ttff_p50 = g.ttff.sort((a, b) => a - b)[Math.floor(g.ttff.length / 2)];
    if (g.fps.length) Object.assign(m, fpsOf(g.fps));
  }
  return (ctx.measuredCache = out);
}

// Sessions' median frame rates → the median session's and the slowest tenth's (the 10th percentile), as Roblox reads
// its players' clients.
function fpsOf(list) {
  const sorted = [...list].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { fps_p50: round(at(0.5), 1), fps_p10: round(at(0.1), 1) };
}

// Each version's store vitals over the window (by day: users-weighted where the store says how many users; by version:
// the latest), with what Glitchless measured, newest first. A version is the store's version name, or its build
// (version code) when that is what the game passes to Glitchless.init.
function vitalsByVersion(ctx, st) {
  const lo = isoDay(ctx.from);
  const hi = isoDay(ctx.to);
  const groups = new Map();
  for (const v of st.vitals ?? []) {
    if (v.period !== 'version' && (v.day < lo || v.day > hi)) continue;
    if (v.device) continue;
    // By version code where the store gives one (a day read before the code's name was known has no name).
    const id = v.build != null ? `b:${v.build}` : v.version ? `v:${v.version}` : null;
    if (!id) continue;
    const g = groups.get(id) ?? { version: null, build: v.build ?? null, latest: v.day ?? null, metrics: {} };
    g.version ??= v.version ?? null;
    const key = v.percentile ? `${v.metric}:${v.percentile}` : v.metric;
    (g.metrics[key] ??= []).push(v);
    if (v.day && (!g.latest || v.day > g.latest)) g.latest = v.day;
    groups.set(id, g);
  }
  for (const g of groups.values()) g.version ??= String(g.build);
  const measured = measuredByVersion(ctx);
  const rows = [...groups.values()].map((g) => {
    const store = {};
    for (const [key, list] of Object.entries(g.metrics)) {
      const byVersion = list.filter((v) => v.period === 'version').sort((a, b) => (b.day ?? '').localeCompare(a.day ?? ''));
      if (byVersion.length) store[key] = round(byVersion[0].value, 2);
      else if (VITALS[key.split(':')[0]]?.sum) store[key] = round(list.reduce((a, v) => a + v.value, 0), 2);
      else {
        const weighted = list.every((v) => v.users > 0);
        store[key] = round(weighted ? list.reduce((a, v) => a + v.value * v.users, 0) / list.reduce((a, v) => a + v.users, 0) : list.reduce((a, v) => a + v.value, 0) / list.length, 2);
      }
    }
    const m = measured.get(g.version) ?? (g.build != null ? measured.get(String(g.build)) : null) ?? null;
    return { version: g.version, build: g.build, latest: g.latest, store, glitchless: m, notes: m ? disagreements(st.store, g.version, store, m) : [] };
  });
  return rows.sort((a, b) => compareVersions(b, a));
}

function compareVersions(a, b) {
  if (a.build != null && b.build != null && Number.isFinite(Number(a.build)) && Number.isFinite(Number(b.build))) return Number(a.build) - Number(b.build);
  const pa = String(a.version).split(/[^0-9]+/).map(Number);
  const pb = String(b.version).split(/[^0-9]+/).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return (a.latest ?? '').localeCompare(b.latest ?? '');
}

// Where a store and Glitchless say different things about a version, in a line each, with the likely reason: the
// store counts users in a day, Glitchless counts sessions, and each sees what the other can't.
function disagreements(store, version, s, m) {
  const name = storeName(store);
  const out = [];
  const twice = (a, b, min) => a != null && b != null && a >= b * 2 && a - b >= min;
  for (const [metric, fps] of [['slow_rendering_20fps', 20], ['slow_rendering_30fps', 30]]) {
    const a = s[metric];
    const b = m[VITALS[metric].vs];
    if (twice(a, b, 3)) out.push({ metric, store_value: a, glitchless_value: b, says: `${name} counts ${a}% of users with slow rendering (under ${fps} fps) on ${version}, Glitchless measured ${b}% of sessions: most of the slow play doesn't reach Glitchless (devices or builds without telemetry, or frames before the SDK starts).` });
    else if (twice(b, a, 3)) out.push({ metric, store_value: a, glitchless_value: b, says: `Glitchless measured ${b}% of sessions on ${version} with over a quarter of their frames under ${fps} fps, ${name} counts ${a}% of users: ${name} counts a user once a day, and only on the devices it watches.` });
  }
  const c = s.crash_rate;
  const k = m.crashed_pct;
  // (The Microsoft Store counts devices in a day, Google Play users.)
  const who = store === 'microsoft_store' ? 'devices' : 'users';
  if (twice(c, k, 0.5)) out.push({ metric: 'crash_rate', store_value: c, glitchless_value: k, says: `${name} counts crashes for ${c}% of ${who} on ${version}, Glitchless recorded ${k}% of sessions crashing: native crashes, and crashes before the SDK starts, never reach Glitchless.` });
  else if (twice(k, c, 0.5)) out.push({ metric: 'crash_rate', store_value: c, glitchless_value: k, says: `Glitchless recorded ${k}% of sessions crashing on ${version}, ${name} counts ${c}% of ${who}: Glitchless also counts a stopped game loop or a fatal script error, which the OS doesn't see as a crash.` });
  if (store === 'roblox') out.push(...robloxDisagreements(version, s, m));
  const l = s['launch_time:p50'] ?? s.launch_time;
  const t = m.ttff_p50;
  if (l != null && t != null && Math.max(l, t) >= 2 * Math.min(l, t) && Math.abs(l - t) >= 500) out.push({ metric: 'launch_time', store_value: l, glitchless_value: t, says: `${name} measures a ${Math.round(l)} ms launch on ${version}, Glitchless ${Math.round(t)} ms to the first frame: ${l > t ? 'the launch includes what happens before the SDK starts (the engine, a splash screen)' : 'Glitchless counts until the game draws its first frame, after the launch the OS times'}.` });
  return out;
}

// Roblox's crash rate is per session, as Glitchless counts: they disagree on what a crash is. Its frame rate is read
// from every player's client; Glitchless's from the sessions that send telemetry, while the window is focused.
function robloxDisagreements(version, s, m) {
  const out = [];
  const twice = (a, b, min) => a != null && b != null && a >= b * 2 && a - b >= min;
  const c = s.client_crash_rate;
  const k = m.crashed_pct;
  if (twice(c, k, 0.5)) out.push({ metric: 'client_crash_rate', store_value: c, glitchless_value: k, says: `Roblox counts the Roblox app crashing in ${c}% of sessions on place version ${version}, Glitchless recorded ${k}% of sessions crashing: when the Roblox app itself crashes or runs out of memory, the player's session just ends, and to the game's server that looks like the player leaving.` });
  else if (twice(k, c, 0.5)) out.push({ metric: 'client_crash_rate', store_value: c, glitchless_value: k, says: `Glitchless recorded ${k}% of sessions crashing on place version ${version}, Roblox counts ${c}%: Glitchless counts a script error the player left right after as a crash, while to Roblox the app kept running and the player left.` });
  const a = s.fps_p50;
  const b = m.fps_p50;
  if (a != null && b != null && Math.abs(a - b) >= 5 && Math.max(a, b) >= 1.25 * Math.min(a, b)) out.push({ metric: 'fps_p50', store_value: a, glitchless_value: b, says: `Roblox measures the median player at ${a} fps on place version ${version}, Glitchless ${b} fps: ${a < b ? "Roblox reads every player's client, including those whose frames Glitchless doesn't get (a minimised window, a client that never sent a frame window), so its slow players weigh more" : 'Glitchless counts only the frames of sessions that send telemetry, and its slowest frames (loading, a hitch) pull a session down more than a once-a-minute sample does'}.` });
  return out;
}

// Why a store that reports vitals has none yet.
function vitalsLate(st) {
  if (st.store === 'roblox') {
    const none = st.snapshots?.platforms?.unavailable ? st.snapshots.platforms.day : null;
    if (none) return `on ${none} Roblox said its crash rate and frame rate aren't available for this experience, which a new or private experience can get; they are asked for again each day`;
    return 'Roblox reports them for a place version once enough players have played it, keeps them 28 days, and they are read once a day';
  }
  if (st.store === 'google_play') return 'Google Play reports them a day or two late, and only for a version enough people have played';
  if (st.store === 'microsoft_store') return 'Microsoft reports crashes and daily usage a day or more late and keeps crashes 30 days; they are read once a day';
  if (!st.keys?.api) return 'they need an App Store Connect API key';
  return 'Apple publishes them for a version once enough people have used it, and they are read once a day';
}

function vitalsPanel(ctx, st) {
  if (!STORES[st.store]?.vitals.length) return { empty: true, why: `${storeName(st.store)} reports no vitals.` };
  const rows = vitalsByVersion(ctx, st);
  if (!rows.length && !stillReads(st)) return { empty: true, why: notRead(st) };
  if (!rows.length) return { empty: true, why: st.synced_at ? `No ${storeName(st.store)} vitals in this window yet: ${vitalsLate(st)}.` : notSynced(st) };
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.store)))].sort((a, b) => STORES[st.store].vitals.indexOf(a.split(':')[0]) - STORES[st.store].vitals.indexOf(b.split(':')[0]) || a.localeCompare(b));
  return {
    columns: keys.map((key) => {
      const [metric, percentile] = key.split(':');
      return { key, metric, percentile: percentile ?? null, label: `${VITALS[metric].label}${percentile ? ` ${percentile}` : ''}`, unit: VITALS[metric].unit };
    }),
    rows,
    notes: rows.flatMap((r) => r.notes.map((n) => ({ version: r.version, ...n }))),
    devices: st.snapshots?.devices ?? null,
    hangs: st.snapshots?.hangs ?? null,
    failures: st.snapshots?.failures ?? null,
    ...(st.store === 'roblox' ? { platforms: platformsOf(ctx, st), about: ROBLOX_VITALS } : {}),
    ...(st.store === 'microsoft_store' ? { about: MICROSOFT_VITALS } : {}),
  };
}

const MICROSOFT_VITALS = "The Microsoft Store's numbers are Microsoft's own, from Windows error reporting: of the devices that used a package version that day, the share with a crash and the share where Windows reported the game not responding, and how many crashes it counted (scaled from a sample). Microsoft keeps them 30 days. A version is the package version with a trailing .0 dropped (1.4.2.0 is 1.4.2). Xbox consoles aren't in them: Microsoft retired its analytics API for Xbox.";

const ROBLOX_VITALS = "Roblox's numbers are its own, from every player's client: the crash rate is the sessions in which the Roblox app crashed, of the sessions that ended (the same unit Glitchless counts: a player's time in a server), and the frame rates are of the median player and the slowest tenth. Roblox keeps them 28 days. A version is the place version (game.PlaceVersion), which the Roblox SDK sends as the game's version.";

// Roblox's vitals by platform (Computer, Phone, Tablet, Console, VR) over its last days, next to what Glitchless
// measured on the same platform in the window: the Roblox SDK names a session's platform in Roblox's own words
// (device.os), and a console's Xbox or PlayStation sessions count under Console, as Roblox counts them.
function platformsOf(ctx, st) {
  const snap = st.snapshots?.platforms;
  if (!snap?.rows?.length) return null;
  const by = new Map();
  for (const s of ctx.daily ? [] : (ctx.sessions?.values() ?? [])) {
    const key = s.device?.os === 'Console' ? 'Console' : platformOf(s.device);
    const g = by.get(key) ?? { sessions: 0, crashed: 0, fps: [] };
    g.sessions++;
    if (s.crashed) g.crashed++;
    const q50 = typeof s.sketch?.quantile === 'function' && s.sketch.n ? s.sketch.quantile(0.5) : 0;
    if (q50 > 0) g.fps.push(1000 / q50);
    by.set(key, g);
  }
  return {
    from: snap.from ?? null,
    to: snap.to ?? null,
    measured: !ctx.daily,
    rows: snap.rows.map((r) => {
      const g = by.get(r.platform);
      return { ...r, glitchless: g ? { sessions: g.sessions, crashed_pct: pct(g.crashed, g.sessions), ...(g.fps.length ? fpsOf(g.fps) : { fps_p50: null, fps_p10: null }) } : null };
    }),
  };
}

// The store_vitals query (app.js): one store's vitals by version next to Glitchless's, optionally one `version`.
export function storeVitals(ctx, params = new URLSearchParams()) {
  const store = params.get('store')?.trim() || null;
  if (store && !STORES[store]) return { connected: false, why: `store is one of ${Object.keys(STORES).join(', ')}`, stores: Object.keys(ctx.stores ?? {}) };
  const st = store ? pickStore(ctx, store) : (Object.values(ctx.stores ?? {}).find((x) => STORES[x.store]?.vitals.length) ?? pickStore(ctx, null));
  if (!st) return { connected: false, why: store && ctx.stores ? `This game has no ${storeName(store)} connection (Glitchless Cloud: Settings → Integrations).` : NOT_CONNECTED, stores: Object.keys(ctx.stores ?? {}) };
  const panel = vitalsPanel(ctx, st);
  const version = params.get('version')?.trim();
  const rows = panel.rows ? (version ? panel.rows.filter((r) => r.version === version || String(r.build) === version) : panel.rows) : [];
  // Roblox: its retention too, which the anonymous Roblox SDK can't count (revenue.js).
  const extra = st.store === 'roblox' ? { platforms: panel.platforms ?? null, about: ROBLOX_VITALS, retention: storeRetention(ctx, 'roblox') } : {};
  return { connected: true, store: st.store, store_name: storeName(st.store), stores: Object.keys(ctx.stores ?? {}), app_id: st.app_id, synced_at: st.synced_at, ...(panel.empty ? { empty: true, why: panel.why } : { columns: panel.columns, rows, notes: panel.notes.filter((n) => !version || n.version === version), devices: panel.devices, hangs: panel.hangs, failures: panel.failures, ...(panel.about && st.store !== 'roblox' ? { about: panel.about } : {}) }), ...extra };
}

// ── the finding (findings.js) ──

// For each store: negative reviews about stutter, lag, fps, freezes, crashes or optimization rising after a build. The latest
// release in the last 30 days with 5+ reviews since it went live (on a store whose reviews name their version, 5+
// reviews of it), whose share of such reviews is 10+ points and half again above the 30 days before it, with 3 or more
// of them. With the build's frame-time p95 and crash-free sessions (and the version before's), the store's segment
// (Steam Deck) and the devices reviewers show. `others`: the findings so far, for the performance findings to start with.
export function storeFindings(ctx, others = []) {
  return Object.values(ctx.stores ?? {})
    .filter((st) => STORES[st.store])
    .flatMap((st) => storeFinding(ctx, st, others));
}

function storeFinding(ctx, st, others) {
  if (!st?.hours?.length) return [];
  const rels = storeReleases(ctx, st);
  const versioned = STORES[st.store]?.versioned;
  const to = ctx.to;
  for (let i = rels.length - 1; i >= 0; i--) {
    const rel = rels[i];
    if (rel.from > to || rel.from < to - LOOKBACK) continue;
    const prev = rels[i - 1] ?? null;
    const after = versioned ? countsOf(st.reviews, (r) => r.ts <= to && releaseOf(rels, r) === rel) : countsIn(st.hours, rel.from, Math.min(rel.to, to + 1));
    if (after.reviews < 5) continue;
    const since = Math.max(prev?.from ?? -Infinity, rel.from - LOOKBACK);
    const before = versioned ? countsOf(st.reviews, (r) => r.ts >= rel.from - LOOKBACK && r.ts <= to && releaseOf(rels, r) && releaseOf(rels, r) !== rel && releaseOf(rels, r).from < rel.from) : countsIn(st.hours, since, rel.from);
    const share = after.perf / after.reviews;
    const was = before.reviews ? before.perf / before.reviews : 0;
    const rising = after.perf >= 3 && share - was >= 0.1 && share >= was * 1.5 && (before.reviews >= 5 ? z(after.perf, after.reviews, before.perf, before.reviews) >= 1.64 : share >= 0.25);
    if (!rising) return [];
    return [finding(ctx, st, rel, prev, after, before, others)];
  }
  return [];
}

// Two-proportion z statistic: how sure it is that a/n is above b/m.
function z(a, n, b, m) {
  const p = (a + b) / (n + m);
  const se = Math.sqrt(p * (1 - p) * (1 / n + 1 / m));
  return se ? (a / n - b / m) / se : 0;
}

function finding(ctx, st, rel, prev, after, before, others) {
  const name = storeName(st.store);
  const segment = STORES[st.store]?.segment;
  const vers = new Map(versionsOf(ctx).map((v) => [v.version, v]));
  const cur = rel.version ? vers.get(rel.version) : null;
  const prevVersion = prev?.version ?? versionBefore(ctx, rel.from);
  const old = prevVersion && prevVersion !== rel.version ? vers.get(prevVersion) : null;
  // The texts of the complaints since the release (the latest 3,000 reviews; counts come from the hours).
  const rels = storeReleases(ctx, st);
  const complaints = st.reviews.filter((r) => !r.up && r.topics.length && r.ts <= ctx.to && releaseOf(rels, r) === rel);
  const topics = {};
  for (const r of complaints) for (const t of r.topics) topics[t] = (topics[t] || 0) + 1;
  const named = Object.entries(topics).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const devices = tally(complaints.map((r) => r.device?.gpu || r.device?.model).filter(Boolean)).slice(0, 5);
  const shown = complaints.filter((r) => r.device?.gpu || r.device?.model).length;
  const segShare = after.perf ? after.perf_deck / after.perf : 0;
  const sharePct = pct(after.perf, after.reviews);
  const wasPct = before.reviews ? pct(before.perf, before.reviews) : 0;
  const words = named.length ? joinWords(named.slice(0, 2).map(([t]) => TOPIC_WORDS[t])) : 'how it runs';
  const related = others.filter((f) => f.category === 'performance' && (!rel.version || !f.evidence?.version || f.evidence.version === rel.version)).slice(0, 3);
  const versioned = STORES[st.store]?.versioned;
  const measured = cur
    ? ` Glitchless measured ${rel.version} over ${cur.sessions} ${cur.sessions === 1 ? 'session' : 'sessions'}: frame-time p95 ${cur.frame_p95 ?? '–'}ms${old?.frame_p95 != null ? ` (${old.version}: ${old.frame_p95}ms)` : ''}, crash-free sessions ${cur.crash_free_pct}%${old ? ` (${old.version}: ${old.crash_free_pct}%)` : ''}.`
    : rel.version
      ? ` Glitchless has no sessions of ${rel.version} in this window.`
      : ' Glitchless could not tell which version this build is: send the Steam build from the game (the SDKs do, SPEC §4c), or put the version you pass to Glitchless.init in the build description or the patch notes title.';
  const p95Worse = cur?.frame_p95 != null && old?.frame_p95 ? cur.frame_p95 > old.frame_p95 * 1.15 : false;
  const crashWorse = cur && old ? old.crash_free_pct - cur.crash_free_pct >= 2 : false;
  const segLine = segment && after.perf_deck ? ` ${after.perf_deck} of the ${after.perf} played mostly on ${segment}.` : '';
  const devLine = devices.length ? ` ${st.store === 'steam' ? 'GPUs' : 'Devices'} the reviewers show: ${devices.map((g) => `${g.value} (${g.count})`).join(', ')}${shown < complaints.length ? `; ${complaints.length - shown} show none` : ''}.` : '';
  const tips = [];
  if (rel.version && (old || cur)) tips.push(`Compare ${old ? `${old.version} and ${rel.version}` : rel.version} with glitchless_compare_versions, then read glitchless_performance with version ${rel.version}: its hitch causes are what these players feel.`);
  if (related.length) tips.push(`Start with ${related.map((f) => f.id).join(', ')}.`);
  if (segment === 'Steam Deck' && segShare >= 0.4) tips.push("Most of these players are on a Steam Deck: measure the build there (glitchless_deck with measure: true), at the Deck's resolution and with its GPU tier.");
  if (topics.crash) tips.push('For the crashes, glitchless_get_error lists the errors and crashes of that version.');
  if (STORES[st.store]?.vitals.length) tips.push(`glitchless_store with show "vitals" and store "${st.store}" has what ${name} itself measured of ${rel.version ?? 'it'}.`);
  tips.push(`glitchless_store with store "${st.store}", build "${rel.build_id ?? rel.version ?? rel.key}" and sentiment negative lists what they wrote.`);
  const since = versioned ? `of ${rel.label}` : `since ${rel.label} went live`;
  return {
    id: `store-reviews-${st.store}-${slug(rel.key)}`,
    severity: (sharePct >= 30 && after.perf >= 10) || p95Worse || crashWorse ? 'high' : 'medium',
    category: 'reviews',
    title: `${name} reviews about ${words} rose ${versioned ? `on ${rel.label}` : `after ${rel.label}`}: ${after.perf} of ${after.reviews} ${versioned ? 'reviews of it' : 'since it went live'}${before.reviews ? ` (${wasPct}% before)` : ''}`,
    summary:
      `${after.perf} of the ${after.reviews} ${name} reviews ${since}${versioned ? '' : ` (${isoDay(rel.from)}${rel.approx ? ', or before' : ''})`} are negative and mention ${named.length ? named.map(([t, n]) => `${TOPIC_WORDS[t]} (${n})`).join(', ') : 'how the game runs'}, against ${wasPct}% of the ${before.reviews} reviews ${versioned ? 'of the versions before it' : 'before it'}.` +
      segLine +
      devLine +
      measured,
    evidence: {
      store: st.store,
      release: { key: rel.key, label: rel.label, build_id: rel.build_id, version: rel.version, source: rel.source, from: rel.from, ...(rel.approx ? { approx: true } : {}) },
      previous: prev ? { key: prev.key, label: prev.label, version: prev.version, from: prev.from } : null,
      reviews_after: after.reviews,
      perf_negative_after: after.perf,
      perf_pct_after: sharePct,
      reviews_before: before.reviews,
      perf_negative_before: before.perf,
      perf_pct_before: wasPct,
      topics,
      ...(segment ? { segment: { name: segment, perf_negative: after.perf_deck, pct: pct(after.perf_deck, after.perf), all_reviews_pct: pct(after.up_deck + after.down_deck, after.reviews) } } : {}),
      devices,
      version: cur ? pick(cur) : null,
      previous_version: old ? pick(old) : null,
      related_findings: related.map((f) => f.id),
      examples: complaints.slice(0, 3).map((r) => ({ ts: r.ts, topics: r.topics, ...(segment ? { segment: inSegment(r) } : {}), device: r.device?.gpu ?? r.device?.model ?? null, text: r.text.length > 200 ? `${r.text.slice(0, 199)}…` : r.text })),
    },
    suggestion: tips.join(' '),
    link: { page: st.store.replace(/_/g, '-') },
    impact: after.perf / after.reviews,
  };
}

const pick = (v) => ({ version: v.version, sessions: v.sessions, frame_p95: v.frame_p95, hitches_per_min: v.hitches_per_min, crash_free_pct: v.crash_free_pct, first_seen: v.first_seen });

// ── the reviews query (app.js store_reviews, the glitchless_store MCP tool) ──

// The window's reviews of one store (`store`; default the game's first connected one), filtered: `build` (a build
// ID, a version or a release's label), `sentiment` (positive or negative), `keyword` (a topic: stutter, lag, fps,
// freeze, crash, optimization; or any text), `deck` (Steam: played mostly on Steam Deck), `device` (part of the GPU
// or device name;
// `gpu` is the same), `limit` (default 20, at most 100). With counts by build, topic and device over what matched.
export function storeReviews(ctx, params = new URLSearchParams()) {
  const get = (k) => params.get(k)?.trim() || null;
  const store = get('store');
  if (store && !STORES[store]) return { connected: false, why: `store is one of ${Object.keys(STORES).join(', ')}`, stores: Object.keys(ctx.stores ?? {}), reviews: [] };
  const st = pickStore(ctx, store);
  if (!st) return { connected: false, why: store && ctx.stores ? `This game has no ${storeName(store)} connection (Glitchless Cloud: Settings → Integrations).` : NOT_CONNECTED, stores: Object.keys(ctx.stores ?? {}), reviews: [] };
  if (STORES[st.store].reviews === false) return { connected: true, store: st.store, store_name: storeName(st.store), stores: Object.keys(ctx.stores ?? {}), app_id: st.app_id, empty: true, why: NO_REVIEWS[st.store], reviews: [] };
  const rels = storeReleases(ctx, st);
  const build = get('build')?.toLowerCase();
  const sentiment = get('sentiment');
  const keyword = get('keyword')?.toLowerCase();
  const topic = keyword && Object.keys(TOPICS).find((t) => keyword === t || keyword === `${t}s` || keyword === `${t}es` || keyword === TOPIC_WORDS[t] || (t === 'stutter' && keyword.startsWith('stutter')));
  const deck = ['1', 'true', 'yes'].includes(get('deck')?.toLowerCase());
  const device = (get('device') ?? get('gpu'))?.toLowerCase();
  const limit = Math.min(100, Math.max(1, Number(get('limit')) || 20));
  const release = build ? rels.find((r) => [r.key, r.build_id, r.version, r.label].some((x) => x != null && String(x).toLowerCase() === build)) : null;
  if (build && !release) return { connected: true, store: st.store, app_id: st.app_id, error: `no build or version "${get('build')}" among this game's releases on ${storeName(st.store)}`, releases: rels.map((r) => r.label), reviews: [] };
  const inRange = st.reviews.filter((r) => r.ts >= ctx.from && r.ts <= ctx.to);
  const matched = inRange.filter((r) => {
    if (release && releaseOf(rels, r) !== release) return false;
    if (sentiment === 'positive' && !r.up) return false;
    if (sentiment === 'negative' && r.up) return false;
    if (topic ? !r.topics.includes(topic) : keyword && !r.text.toLowerCase().includes(keyword)) return false;
    if (deck && !inSegment(r)) return false;
    if (device && ![r.device?.gpu, r.device?.model].some((x) => x?.toLowerCase().includes(device))) return false;
    return true;
  });
  const topics = {};
  for (const r of matched) for (const t of r.topics) topics[t] = (topics[t] || 0) + 1;
  const total = countsIn(st.hours, ctx.from, ctx.to + 1);
  const segment = STORES[st.store]?.segment ?? null;
  return {
    connected: true,
    store: st.store,
    store_name: storeName(st.store),
    stores: Object.keys(ctx.stores ?? {}),
    app_id: st.app_id,
    summary: st.summary,
    synced_at: st.synced_at,
    window_reviews: total.reviews,
    texts_from: Math.max(st.reviews_from ?? ctx.from, ctx.from),
    capped: Boolean(st.capped),
    matched: matched.length,
    negative: matched.filter((r) => !r.up).length,
    ...(segment ? { segment: { name: segment, reviews: matched.filter(inSegment).length } } : {}),
    topics,
    devices: tally(matched.map((r) => r.device?.gpu || r.device?.model).filter(Boolean)).slice(0, 8),
    builds: releaseRows(ctx, st, rels, ctx.from, ctx.to),
    reviews: matched.slice(0, limit).map((r) => {
      const rel = releaseOf(rels, r);
      return { ...r, build: rel?.label ?? null, version: r.version ?? rel?.version ?? null };
    }),
  };
}

// ── helpers ──

function tally(values) {
  const m = new Map();
  for (const v of values) m.set(v, (m.get(v) || 0) + 1);
  return [...m].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1));
}

function joinWords(list) {
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
}

function slug(v) {
  return String(v)
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

// BBCode and control characters out, whitespace to single spaces.
export function plain(v) {
  return String(v ?? '')
    .replace(/\[\/?[a-z0-9*]+(?:=[^\]]*)?\]/gi, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
