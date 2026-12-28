// A workspace's games, for an agent signed in with a workspace key (glitchless_sign_in, `glitchless-mcp login`, or
// OAuth over HTTP): sign in, create, set up, rename or delete a game, make, list and revoke share links and claim links, mark findings known
// and the team's own play as testers, resolve errors, and read and change a game's alerts. Listing games, reading any
// of them and saving their dashboards are the other tools, with `game`.
import { z } from 'zod';
import { inputRequired, inputResponse } from '@modelcontextprotocol/server';
import { define, base, isWorkspace, agent, workspaceGames, workspaceIntake, workspacePlan, projectFor, gameName, forgetGame, canDeleteGames, canElicit, isRemote, resolveService, reply, useCredentials, readCredentials, kinded, errorKind, noteFailure } from '../context.js';
import { startSignIn, lasts, CLOUD_URL } from '../login.js';
import { sealState, openState, spend } from '../request-state.js';
import { ENGINES, pickEngine, instrumentGuide, findEngine } from '../setup-guide.js';

// A tool that needs the manage scope. opts: { title, annotations, scope, local }.
const act = (name, description, inputSchema, handler, { title, annotations, ...opts } = {}) => define(name, { title, description, inputSchema, annotations }, handler, { scope: 'manage', ...opts });

// The sign-in under way, for glitchless_sign_in's next call: { starting } while its code is asked for, then
// { verification_url, user_code, expiresAt, settled, done?, error? }.
let signingIn = null;

// After the person opened the approve page, how long a call waits for them to approve before it says it's still
// waiting (under the 2 minutes after which Claude Code moves a call into the background).
export const SIGN_IN_WAIT = { ms: 100_000 };

act(
  'glitchless_sign_in',
  "Connect this agent to a Glitchless Cloud workspace, so it can create games, read any of them, design their dashboards and make share links. Returns a link and a code: show both to the person and ask them to approve it in the browser. Then call this tool again (or any other) — once it's approved, this server uses the workspace key right away, and keeps it for later sessions. A client that can open a link for the person (MCP URL elicitation) opens the approve page itself, and the call waits up to 100 seconds for them to approve it: then it answers signed in, or that it's still waiting (call again).",
  { url: z.string().optional().describe(`The Glitchless API (default ${CLOUD_URL})`) },
  async ({ url }, ctx) => {
    // A sign-in another call is starting right now: wait for it, so two calls at once share one code and one page.
    if (signingIn?.starting) await signingIn.starting.catch(() => {});
    if (isWorkspace()) {
      // A sign-in approved while no call waited for it switched this server over already.
      signingIn = null;
      const c = readCredentials();
      return reply(`Already signed in to ${c?.workspace?.name ?? 'a workspace'} on ${base()}.`, { games: (await workspaceGames(true)).map((g) => g.name) });
    }
    // The person's answer to opening the page (the call again, with it), for this sign-in only.
    const opened = canElicit(ctx, 'url') && signingIn?.user_code && ctx?.mcpReq?.requestState?.() === signingIn.user_code ? inputResponse(ctx.mcpReq.inputResponses, 'approve') : { kind: 'missing' };
    if (opened.kind === 'elicit' && opened.action === 'accept' && !signingIn.done && !signingIn.error) await waitForApproval(ctx?.mcpReq?.signal);
    if (signingIn?.done) {
      const c = signingIn.done;
      signingIn = null;
      useCredentials(c);
      return reply(`Signed in to ${c.workspace?.name ?? 'the workspace'} (${c.scopes.join(', ')}).`, { games: (await workspaceGames(true)).map((g) => g.name) });
    }
    if (signingIn?.error) {
      const err = signingIn.error;
      signingIn = null;
      throw err;
    }
    const left = () => lasts(Math.max(0, (signingIn.expiresAt - Date.now()) / 1000));
    if (opened.kind === 'elicit' && opened.action !== 'accept') return reply(`The person didn't open the sign-in page. If they still want to connect, ask them to open ${signingIn.verification_url} and approve the code ${signingIn.user_code} (it works for another ${left()}), then call this tool again.`, {});
    if (opened.kind === 'elicit') return reply(`Still waiting: the person has the sign-in page open but hasn't approved the code ${signingIn.user_code} yet. Call this tool again once they have (the code works for another ${left()}); if the page didn't open, the link is ${signingIn.verification_url}.`, {});
    if (signingIn) return reply(`Still waiting for approval. Ask the person to open ${signingIn.verification_url} and approve the code ${signingIn.user_code}.`, {});
    const starting = startSignIn({ url: url || (base().includes('localhost') ? CLOUD_URL : base()) });
    signingIn = { starting };
    let started;
    try {
      started = await starting;
    } catch (err) {
      signingIn = null;
      throw err;
    }
    const settled = started.wait().then(
      (c) => {
        if (signingIn?.user_code === started.user_code) signingIn.done = c;
        useCredentials(c);
      },
      (err) => {
        if (signingIn?.user_code === started.user_code) signingIn.error = err;
      },
    );
    Object.assign(signingIn, { verification_url: started.verification_url, user_code: started.user_code, expiresAt: Date.now() + started.expires_in * 1000, settled });
    // A client that can open a page for the person: the approve page, with the code to check on it (first, as Claude
    // Code shows one line of the message). The answer comes back as a call again (above), tied to this sign-in by its
    // code.
    if (canElicit(ctx, 'url')) {
      return inputRequired({
        inputRequests: { approve: inputRequired.elicitUrl({ message: `Code ${started.user_code}: approve it on the page that opens to connect this agent to your Glitchless workspace (check the page shows the same code; it works for ${lasts(started.expires_in)}).`, url: started.verification_url }) },
        requestState: started.user_code,
      });
    }
    return reply(`Ask the person to open this link and approve the code ${started.user_code}:\n${started.verification_url}\nThe code works for ${lasts(started.expires_in)}. This server switches to the workspace as soon as it's approved.`, {});
  },
  // Over HTTP the person signs in with OAuth before any tool runs, so this one is for stdio only.
  { title: 'Sign in', annotations: { openWorldHint: true }, scope: 'read', local: true },
);

// Waits for the sign-in under way to be approved or turned down, at most SIGN_IN_WAIT.ms, or until the call is
// cancelled.
async function waitForApproval(signal) {
  let timer;
  let onAbort;
  await Promise.race([
    signingIn.settled,
    new Promise((resolve) => {
      timer = setTimeout(resolve, SIGN_IN_WAIT.ms);
      onAbort = resolve;
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
  ]);
  clearTimeout(timer);
  signal?.removeEventListener('abort', onAbort);
}

// The game a workspace already has under a name, however it's capitalised.
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const named = (list, name) => list.find((g) => same(g.name, name));

// A game's name as Glitchless Cloud compares it when deleting: any case, spaces as typed, several counting as one.
const nameKey = (name) => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

// Deleting a game, for a client that can ask the person (a form, MCP elicitation): it asks "Delete <game> for good?"
// first, and only deletes on their yes. → null to go ahead (they said yes, or the client can't ask), or the answer to
// give instead: the question, or nothing deleted when they said no. It always asks a client that can, unless the key
// is known not to delete games (Glitchless refuses that before anything goes); a wrong name or a name two games share
// is still asked about, and Glitchless refuses it afterwards. The name in the question is from a fresh read of the
// workspace's games, so a game renamed elsewhere shows as it is now. The question goes back with a sealed state
// (request-state.js) for this game and this name, which expires in 10 minutes: an answer counts once, and only for the
// call that asked.
async function confirmDelete(ctx, { pid, confirm }) {
  if (!canElicit(ctx, 'form')) return null;
  if (!isRemote()) {
    // Over HTTP the token's scopes said so already (canDeleteGames); on stdio the key's are Glitchless Cloud's to say.
    const who = await agent('GET', '/whoami').catch(() => null);
    if (who && !who.scopes?.includes('delete_games')) return null;
  }
  const target = (await workspaceGames(true)).find((g) => g.id === pid) ?? { name: confirm };
  const state = openState('delete', ctx.mcpReq.requestState?.());
  const answer = state && state.game === pid && state.name === nameKey(confirm) ? inputResponse(ctx.mcpReq.inputResponses, 'confirm_delete') : { kind: 'missing' };
  if (answer.kind === 'elicit' && answer.action === 'accept' && answer.content?.delete === true && spend(state)) return null;
  // A client with no one to ask (Claude Code run headless, claude -p) answers cancel at once, so asking again would loop:
  // the way left is the person deleting it themselves, in Settings → Game (linked when Glitchless Cloud gave the game's
  // dashboard).
  if (answer.kind === 'elicit' && answer.action === 'cancel') {
    const settings = target.dashboard ? ` (${target.dashboard}#/settings?tab=game)` : '';
    throw new Error(`Nothing was deleted: the question asking the person to confirm deleting ${target.name} was closed without an answer (this app may not be able to show it, for example when it runs without a person). Tell the person they can delete it themselves in the Glitchless dashboard, Settings → Game${settings}, typing its name again. If they're here and say yes in the chat, you may call again: they're asked once more.`);
  }
  if (answer.kind === 'elicit' && answer.action !== 'accept') throw new Error(`The person said no when asked to confirm deleting ${target.name}, so nothing was deleted. Don't ask again unless they bring it up.`);
  if (answer.kind === 'elicit' && answer.content?.delete !== true) throw new Error(`The person sent the question about deleting ${target.name} back without ticking the box, so nothing was deleted. Don't ask again unless they bring it up.`);
  return inputRequired({
    inputRequests: {
      confirm_delete: inputRequired.elicit({
        message: `Delete ${target.name} for good? Its data, dashboard, bug reports, keys, share links, alerts and store connections all go, and it can't be undone (backups keep it up to 30 more days). Its client token stops working at once.`,
        requestedSchema: { type: 'object', properties: { delete: { type: 'boolean', title: `Yes, delete ${target.name} and all its data`, default: false } }, required: ['delete'] },
      }),
    },
    requestState: sealState('delete', { game: pid, name: nameKey(confirm) }),
  });
}
const text = (t) => ({ content: [{ type: 'text', text: t }] });

// glitchless_create_game with engine or files: the steps that add Glitchless to a game's code for its engine
// (setup-guide.js), with where this connection's game sends. The game is the one the call makes (name), one already
// in the workspace (name or game), or none yet, and then the steps say how to get its client token. Nothing is made
// until the engine is known. Without a workspace (the open-source server), the steps name that server.
async function setUp({ name, engine, files, game }) {
  const picked = pickEngine({ engine, files });
  if (!picked.engine) return text(findEngine(files));
  if (!isWorkspace()) return text(instrumentGuide(picked, /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(base()) ? { local: base() } : { server: base() }));
  const [list, who] = await Promise.all([workspaceGames(true), agent('GET', '/whoami').catch(() => null)]);
  const canMake = !who || who.scopes?.includes('manage');
  let hit = null;
  let lead = '';
  let blocked = null;
  if (name) {
    hit = named(list, name) ?? null;
    if (hit) lead = `${hit.name} is already in this workspace, so nothing was made: these steps use its client token.`;
    else if (canMake) {
      // The Free plan has room for one game, and many people name theirs on the connect page under another name
      // than their agent picks. The steps still come, saying why and which games are here.
      try {
        const made = await agent('POST', '/games', { name });
        await workspaceGames(true);
        hit = { id: made.game.id, name: made.game.name, client_token: made.client_token };
        lead = `Created ${made.game.name}.`;
      } catch (err) {
        blocked = { name, why: err.message };
        noteFailure(err);
      }
    }
  } else if (game) {
    const pid = await projectFor(game);
    hit = list.find((g) => g.id === pid) ?? null;
  } else if (canMake && workspacePlan()?.full) {
    // No game named yet, and none could be made: said before the agent asks for a name.
    blocked = { name: null, why: workspacePlan().full };
  }
  if (hit?.demo) throw new Error(`${hit.name} is the demo game: sample play, with no code to add Glitchless to. Give the person's own game (name for a new one, game for one already here)`);
  // On stdio, later calls keep the game (context.js projectFor).
  if (hit) await projectFor(hit.id);
  const where = {
    cloud: true,
    workspace: who?.workspace?.name ?? null,
    intake: workspaceIntake() ?? who?.intake ?? base(),
    game: hit ? { name: hit.name, client_token: hit.client_token } : null,
    others: list.filter((g) => !g.demo).map((g) => g.name),
    can_make: canMake,
    blocked,
    dashboard: who?.dashboard ?? null,
  };
  return text(`${lead ? `${lead}\n\n` : ''}${instrumentGuide(picked, where)}`);
}

act(
  'glitchless_create_game',
  "Create a game in the signed-in workspace, or set one up: call this first when asked to set up, add or install Glitchless (or performance monitoring, analytics or telemetry with it) in a game, before changing the game's code. Returns the game's client token (gl_pub_…, the public key game builds send with) and the intake URL to put in the game's Glitchless.init. With engine, or with files (what you find in the game's folder, when you don't know the engine), it also returns the steps that add Glitchless to the game's code for that engine, with the intake URL and client token in them: getting the SDK, privacy, levels and events, the game's own metrics, bug reports, the player's off switch, multiplayer, and checking that data arrives. They are the instrument skill of the Glitchless plugin, for an agent without it, up to 50,000 characters. Give name for a new game or game for one already in the workspace; with neither, the steps say how to get a client token, and when files name no engine nothing is made and the answer says what to look for. On a server with no workspace (the open-source server), the steps name that server. A name that's already in the workspace returns that game, not a second one. A plan holds a set number of games (glitchless_list_games says how many more fit): with no room nothing is made, and the answer says what makes room, for the person to choose. Later calls can name it with game. With demo: true it makes the demo game instead: Zoomies with a week of sample play (findings, levels, errors, sessions and a dashboard), for trying every tool before a real game sends data. A workspace has one demo game, and it takes no room from the plan's games. The demo game is read-only: it takes no events and has no client token. With rename (and game naming which one), renames a game instead, as players know it (a jam game renamed before release): the dashboard, share links and emails show the new name, and its client token, its service (what the game sends as service in Glitchless.init) and its data stay as they are, so the game's code needn't change. Later calls name it by its new name. Ask the person before renaming their game. With delete (the game's name, repeated back as the person confirmed it, and game naming which one), deletes the game and everything Glitchless keeps for it: its data, dashboard, bug reports, keys, share links, alerts and store connections. It can't be undone. It needs a connection the person gave \"Delete games and their data, for good\", which is off unless they ticked it (a new key in Settings → Keys & access, or connecting again), and whose person is an Owner or Admin. When two games in the workspace share the name, nothing is deleted and the answer lists them (id, when made, whether they have data): ask the person which one, then call again with game set to its id. The game is gone from the workspace at once and frees its place in the plan; its client token is refused from then on; it's gone from Glitchless within the hour, and backups, including old copies of its files, keep it up to 30 more days. Only delete when the person asked for it in so many words, after telling them all of this. A client that can show the person a form asks them to confirm in it first; when they say no or close it, nothing is deleted and the answer says what to do.",
  {
    name: z.string().optional().describe("The game's name, as players know it (not needed with demo). One already in the workspace is returned, not made again"),
    demo: z.boolean().optional().describe('Make the demo game, with a week of sample play'),
    rename: z.string().optional().describe("Instead of making a game: the new name (60 characters at most) of the game that game names"),
    delete: z.string().optional().describe("Instead of making a game: delete the game that game names (by its id when two games share the name), for good. The game's name again, as the person confirmed it, any case"),
    engine: z.enum(ENGINES.map((e) => e.id)).optional().describe("Also return the steps that add Glitchless to the game's code, for its engine: unity, godot, unreal, threejs (React Three Fiber too), roblox, phaser, babylon, playcanvas, clay or gamemaker; html for a game in plain HTML and JavaScript with no engine (a page drawing on a canvas, often one index.html: in a chat that has it, the steps change it there); reddit for a game in a Reddit post (with files: [\"devvit.json\"] and the engine of the game in it, Reddit's steps and that engine's come together)"),
    files: z.array(z.string()).max(500).optional().describe("Or, when you don't know the engine: what you find in the game's folder, which names it. File names at its root (project.godot, MyGame.uproject, Game.yyp, clay.json, ProjectSettings/ProjectVersion.txt, default.project.json, devvit.json for a game in a Reddit post, package.json, index.html) and package.json dependencies (three, phaser, @babylonjs/core, playcanvas). A page with no engine's sign beside it is a game in plain HTML and JavaScript"),
  },
  async ({ name, demo, rename, delete: confirm, engine, files, game }, ctx) => {
    if (confirm != null) {
      if (name || demo || rename != null || engine || files) throw new Error('delete deletes the game that game names; leave out name, demo, rename, engine and files');
      if (!game) throw new Error("name the game to delete with game, and its name again with delete");
      if (!canDeleteGames()) throw new Error('This connection can\'t delete games: deleting is off unless its person turns it on. They can delete the game themselves in Settings → Game, or connect this app again and tick "Delete games and their data, for good".');
      const pid = await projectFor(game, { exact: true });
      // A client that can ask the person asks them too, before anything goes (an extra step: the key still needs
      // "Delete games and their data, for good").
      const asked = await confirmDelete(ctx, { pid, confirm });
      if (asked) return asked;
      // A game named by its id is the one the person chose, even when another game has its name.
      const gone = await agent('DELETE', `/games/${pid}`, pid === game ? { name: confirm, id: pid } : { name: confirm }).catch((err) => {
        if (err.code !== 'SAME_NAME') throw err;
        const games = err.data.games.map((g) => `${g.id} (made ${g.created_at.slice(0, 10)}, ${g.has_data === null ? "whether it has data isn't known just now" : g.has_data ? `last sent data ${g.last_seen.slice(0, 10)}` : 'no data yet'})`);
        throw kinded(`${games.length} games in this workspace are called "${confirm}": ${games.join('; ')}. Nothing was deleted. Ask the person which one they mean, then call this again with game set to that one's id.`, errorKind(err));
      });
      forgetGame(pid);
      await workspaceGames(true);
      return reply(`Deleted ${gone.deleted.name}. It's gone from the workspace and its client token is refused from now on; it's gone from Glitchless within the hour, and backups, including old copies of its files, keep it up to 30 more days. Take Glitchless out of the game's code, or give it another game's client token.`, gone);
    }
    if (rename != null) {
      if (name || demo || engine || files) throw new Error('rename renames the game that game names; leave out name, demo, engine and files');
      if (!game) throw kinded('name the game to rename with game, and its new name with rename', 'game_not_named');
      const pid = await projectFor(game, { exact: true });
      const before = (await workspaceGames()).find((g) => g.id === pid)?.name ?? pid;
      const { game: renamed } = await agent('PATCH', `/games/${pid}`, { name: rename });
      await workspaceGames(true);
      return reply(`Renamed ${before} to ${renamed.name}. Later calls name it game: "${renamed.name}"; its client token and service are unchanged.`, renamed);
    }
    if (engine || files) {
      if (demo) throw new Error("the demo game is sample play, with no code to add Glitchless to: leave out demo, and give the person's own game (name for a new one, game for one already here)");
      return setUp({ name, engine, files, game });
    }
    if (!demo && !name) throw new Error("give the game's name, or demo: true for the demo game");
    // The game the person named on the connect page is the one to send to: a second game of the same name would
    // take the data and leave theirs empty.
    const here = demo ? null : named(await workspaceGames(true), name);
    if (here) {
      await projectFor(here.id);
      // The demo game takes no events, so it has no client token to give.
      if (here.demo) return reply(`${here.name} is the demo game, already in this workspace, so nothing was made. It's read-only sample play: it takes no events and has no client token. To send data, make the person's own game, with a name of its own:`, { game: { id: here.id, name: here.name, demo: true }, dashboard: here.dashboard });
      return reply(`${here.name} is already in this workspace, so nothing was made. Initialise Glitchless with its client token and intake (engine or files add the steps for the game's engine); a second game needs a name of its own:`, { game: { id: here.id, name: here.name }, client_token: here.client_token, intake: workspaceIntake(), dashboard: here.dashboard });
    }
    const made = await agent('POST', '/games', demo ? { demo: true } : { name }).catch(async (err) => {
      // A plan with no room for another game (Free has one): name the ones here, since the game is often among them.
      const others = demo ? [] : (await workspaceGames().catch(() => [])).filter((g) => !g.demo).map((g) => g.name);
      throw kinded(`${err.message}${others.length ? ` Games already here: ${others.join(', ')}. To add Glitchless to one of them, call this with game set to its name and engine (or files).` : ''}`, errorKind(err));
    });
    await workspaceGames(true);
    await projectFor(made.game.id);
    if (demo) return reply(`Made the demo game, ${made.game.name}: a week of sample play from Zoomies, readable now. Try glitchless_triage on it. It's read-only: it takes no events and has no client token, so the person's own game needs a game of its own here to send data.`, made);
    return reply(`Created ${made.game.name}. Initialise Glitchless with this client token and intake (call again with game: "${made.game.name}" and engine, or files, for the steps for its engine):`, made);
  },
  { title: 'Create, set up, rename or delete game', annotations: { destructiveHint: true, idempotentHint: false } },
);

act(
  'glitchless_share_links',
  "A game's read-only share links to its boards: for a dev log, Discord, a publisher, or a game's own \"Live stats\" link. With page: makes one to that board page, which anyone with it sees, and nothing else, signed out; no expiry unless days is set; sums (revenue, totals) show only with sums: true; the link is shown once. A share link counts players' sessions only, never bots'. With page and claim: true: a claim link instead, for a game the team made for someone else (bots played a game they posted): its creator opens it, sees that board read only (bots' sessions counted, since they're all the game has) and, signed in or signed up, moves the game into a workspace of their own with its data and dashboard. It works once, expires after days (1, 7, 30 or 90; default 30), and at most 5 can be live per game; not for the demo game. Claiming revokes every key and link the game had, this workspace's keys too, and the game leaves this workspace; its creator gets a new client token. engine (the game's) picks the setup sentence the claim page shows them; promo (a running code such as JAM26) goes on their workspace when they sign up. With revoke: that link (share or claim) stops working at once, for everyone who has it. With neither: lists them all, with kind (share or claim), the page each shows, when it expires, when it was last opened (to about ten minutes) and whether it's revoked or claimed. Ask the person before making or revoking one.",
  {
    page: z.string().optional().describe("Make a link to this board page (glitchless_dashboard lists their ids)"),
    service: z.string().optional().describe("With page: the game's service (default: its most recently active one)"),
    name: z.string().optional().describe('With page: what the link is for, e.g. "Dev log"'),
    days: z.number().optional().describe('With page: expire after 1, 7, 30, 90 or 365 days (a claim link: 1, 7, 30 or 90, default 30)'),
    sums: z.boolean().optional().describe('With page: show sums such as revenue (not on a claim link)'),
    claim: z.boolean().optional().describe("With page: make a claim link, which moves the game to its creator's own workspace"),
    // Glitchless Cloud's claim page doesn't offer plain HTML and JavaScript yet: its sentence reaches those steps
    // through the setup prompt's skill.
    engine: z.enum(ENGINES.map((e) => e.id).filter((id) => id !== 'html')).optional().describe("With claim: the game's engine, for the setup sentence its creator is shown"),
    promo: z.string().optional().describe('With claim: a running promo code, e.g. "JAM26", put on the creator\'s workspace when they sign up'),
    revoke: z.string().optional().describe("Revoke the link with this id (from the list)"),
  },
  async ({ page, service, name, days, sums, claim, engine, promo, revoke, game }) => {
    const pid = await projectFor(game);
    if (page && revoke) throw new Error('make a link (page) or revoke one (revoke), not both at once');
    if (revoke) {
      await agent('DELETE', `/games/${pid}/shares/${encodeURIComponent(revoke)}`);
      return reply(`Revoked ${revoke}, ${await gameName(pid)}'s link: it stopped working for everyone who has it.`, {});
    }
    if (!page) {
      if (claim || engine || promo) throw new Error('a claim link needs the board page it shows: pass page (glitchless_dashboard lists their ids)');
      return reply(`${await gameName(pid)}'s share links and claim links:`, (await agent('GET', `/games/${pid}/shares`)).shares);
    }
    const svc = await resolveService(service);
    if (claim) {
      if (sums) throw new Error("a claim link shows no sums: leave sums out");
      const out = await agent('POST', `/games/${pid}/shares`, { kind: 'claim', service: svc, page, name, days, engine, promo });
      return reply(`Claim link to ${svc}'s "${page}" page (shown once, works once, until ${out.share.expiresAt.slice(0, 10)}). Whoever claims it takes the game into their own workspace, and this workspace loses it:\n${out.url}`, out.share);
    }
    if (engine || promo) throw new Error('engine and promo are for a claim link: add claim: true');
    const out = await agent('POST', `/games/${pid}/shares`, { service: svc, page, name, days, sums: sums === true });
    return reply(`Share link to ${svc}'s "${page}" page (shown once):\n${out.url}`, out.share);
  },
  // A link is public, signed out (it publishes beyond the workspace), and revoking one ends it for everyone.
  { title: 'Share links', annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true } },
);

act(
  'glitchless_mark_known',
  "Mark a standing finding as known, so the weekly summary email stops listing it: the game's owner has looked at it and accepts it (a slow first launch they chose, a freeze they can't avoid). glitchless_triage still shows it, after the rest, with `known` and the note. finding is a finding's id from glitchless_triage, or the start of one (\"perf-level-tutorial_1_\" covers those levels). until (YYYY-MM-DD) brings it back the day after; until_worse brings it back if it gets a quarter worse than over the last 7 days (its severity, the share of sessions it hits or its key number), and needs the finding to show now. clear: true removes the mark. Without finding, lists the game's known findings. Only the person's say-so makes a finding known: ask before marking one. Needs an Owner's or Admin's key, as alert settings do. With player or session instead of finding, marks the game's team's own play (the developer's playtest, a friend trying a build), so every read tool counts it as session type tester instead of user, its past sessions too: players' numbers, findings, the weekly summary, alerts and share links leave it out, and session_type \"tester\" finds it. player is the player_id glitchless_session gives (every session that player sent, before and after); session a session_id, for a game in anonymous mode (no player IDs). Ask the person first. With none of them, lists the known findings and the testers.",
  {
    finding: z.string().optional().describe('A finding id from glitchless_triage, e.g. "load-ttff", or the start of one, e.g. "perf-level-tutorial_1_"'),
    player: z.string().optional().describe("Or a player_id, from glitchless_session: that player's play is the team's own (a tester)"),
    session: z.string().optional().describe('Or a session_id (s_…): that one session is the team\'s own'),
    note: z.string().optional().describe('Why it is accepted, or who the tester is, in a few words (200 characters at most), e.g. "First launch compiles shaders; accepted" or "Me, playtesting on my laptop"'),
    until: z.string().optional().describe('YYYY-MM-DD: known through that day, listed again from the day after'),
    until_worse: z.boolean().optional().describe('Known only while it is no worse than it is now'),
    clear: z.boolean().optional().describe('Remove the mark: the weekly summary lists the finding again, or the tester\'s sessions count as they were sent'),
  },
  async ({ finding, player, session, note, until, until_worse, clear, game }) => {
    const pid = await projectFor(game);
    if ([finding, player, session].filter(Boolean).length > 1) throw new Error('mark a finding, a player or a session, one at a time');
    if (player || session) return markTester(pid, { player, session, note, clear });
    if (!finding) {
      const [{ known }, { testers }] = await Promise.all([agent('GET', `/games/${pid}/known`), agent('GET', `/games/${pid}/testers`)]);
      const lines = [
        `${await gameName(pid)}:`,
        known.length ? `${known.length} known finding(s), left out of the weekly summary.` : 'No known findings: the weekly summary lists every finding worth fixing.',
        testers.length ? `${testers.length} tester(s): their sessions read as session type tester in every tool, and players' numbers leave them out.` : "No testers marked: every session counts as its SDK sent it (a player's as user).",
      ];
      return reply(lines.join('\n'), { known, testers });
    }
    if (!clear && !note) throw new Error('say why it is known in note (a few words), or pass clear: true to remove the mark');
    const { known } = await agent('POST', `/games/${pid}/known`, clear ? { finding, clear: true } : { finding, note, until, until_worse });
    const g = await gameName(pid);
    return reply(clear ? `${finding} is no longer known in ${g}: the weekly summary lists it again when it is worth fixing.` : `Marked ${finding} as known in ${g}. The weekly summary leaves it out; glitchless_triage shows it after the rest, with the note. Known findings:`, known);
  },
  // It replaces an entry's note, clear removes one, and a tester changes what every read tool counts as players.
  { title: 'Mark known', annotations: { destructiveHint: true, idempotentHint: true } },
);

// A player or session marked as (or cleared from) the team's own play, for glitchless_mark_known.
async function markTester(pid, { player, session, note, clear }) {
  const who = player ? `player ${player}` : `session ${session}`;
  const { testers } = await agent('POST', `/games/${pid}/testers`, { ...(player ? { player } : { session }), ...(clear ? { clear: true } : { note }) });
  const g = await gameName(pid);
  if (clear) return reply(`Unmarked ${who} in ${g}: its sessions count as they were sent again. Testers:`, testers);
  const e = testers.find((x) => (player ? x.player === player : x.session === session));
  return reply(`Marked ${who} as the team's own play in ${g}: ${e?.sessions ?? 'its'} session(s) over the last 30 days, and any later ones, read as tester; players' numbers leave them out. Testers:`, testers);
}

act(
  'glitchless_resolve_error',
  "Resolve an error issue, as in Sentry: the game's owner has fixed it or accepts it (a GPU driver's error on test phones, one the newest build fixed). The Errors page hides it, glitchless_get_error lists it apart, and glitchless_triage, the overview and the weekly summary leave it out. It comes back by itself if players hit it again in a version later than the newest players had hit it in (any_version: in any version, the old builds included), first in the list and new to the new_error alert. Store test phones (Google Play runs each upload on its own before release), bots, testers and dev builds don't bring it back unless all_sessions is true. fingerprint is the issue's from glitchless_get_error or glitchless_triage (error-<fingerprint>), or the start of one. Resolving one again (one that came back) starts over from now. clear: true unresolves it. Without fingerprint, lists the game's resolved errors. Only the person's say-so resolves an error: ask before resolving one. Needs an Owner's or Admin's key, as alert settings do.",
  {
    fingerprint: z.string().optional().describe('The issue\'s fingerprint, e.g. "9803ec1a", or the start of one'),
    note: z.string().optional().describe('Why, in a few words (200 characters at most), e.g. "Google Play\'s test phones on SwiftShader"'),
    any_version: z.boolean().optional().describe('Come back if it fires again in any version, not only a later one'),
    all_sessions: z.boolean().optional().describe("Come back when any session fires it (store test phones, bots, testers, dev builds), not only a player's"),
    clear: z.boolean().optional().describe('Unresolve it'),
  },
  async ({ fingerprint, note, any_version, all_sessions, clear, game }) => {
    const pid = await projectFor(game);
    if (!fingerprint) {
      const { resolved } = await agent('GET', `/games/${pid}/resolved`);
      const g = await gameName(pid);
      return reply(resolved.length ? `${resolved.length} resolved error(s) in ${g}, hidden on the Errors page and left out of triage until they come back:` : `No resolved errors in ${g}.`, resolved);
    }
    const fp = fingerprint.replace(/^error-/, '');
    const { resolved } = await agent('POST', `/games/${pid}/resolved`, clear ? { fingerprint: fp, clear: true } : { fingerprint: fp, note, any_version, all_sessions });
    const g = await gameName(pid);
    if (clear) return reply(`${fp} is open again in ${g}: the Errors page and glitchless_triage show it.`, resolved);
    const e = resolved.find((x) => x.fingerprint.startsWith(fp));
    const who = e.all_sessions ? 'any session fires it' : 'a player hits it';
    return reply(`Resolved ${e.fingerprint} in ${g}. It comes back if ${who} again ${e.any ? 'in any version' : e.version ? `in a version after ${e.version}` : 'at all'}. Resolved errors:`, resolved);
  },
  // Resolving again starts it over, and clear unresolves one.
  { title: 'Resolve error', annotations: { destructiveHint: true, idempotentHint: false } },
);

// What each alert rule tells the team (server/src/alerts.js ALERT_RULES).
const RULES = {
  crashes: 'more players crash in the last 6 hours than usual for those hours',
  new_error: 'a new error is spreading',
  release: 'the newest version stutters or crashes for more players than the one before',
  quiet: 'the game went quiet (and a note when sessions are back)',
  store: "a store limit that cuts the game's visibility (Google Play's bad-behaviour thresholds)",
  plan: 'the workspace uses 80%, 95% or 100% of its play session allowance, including any promo or lower cap. Owners get the two warnings even with game alerts off.',
};

// A game's alert settings (GET /v1/agent/games/:game/alerts) in a few lines.
function alertLines({ alerts: a, log = [] }) {
  const channels = [a.webhook && `${a.webhook.format} webhook (${a.webhook.host}, ${a.webhook.hint})`, a.email && `email to ${a.emailRecipients} member(s)`].filter(Boolean);
  const rules = Object.keys(RULES).map((r) => `  ${a.rules[r] ? 'on ' : 'off'} ${r}: ${RULES[r]}`);
  const sent = log.slice(0, 5).map((x) => `  ${x.at ? new Date(x.at).toISOString().slice(0, 16).replace('T', ' ') : '?'} ${x.test ? '(test) ' : ''}${x.title} → ${(x.sent ?? []).map((s) => `${s.channel} ${s.ok ? 'ok' : `failed: ${s.error ?? '?'}`}`).join(', ') || 'nowhere'}`);
  return [
    `Alerts are ${a.on ? 'on' : 'off'}${a.on ? '' : channels.length ? ': every rule and the weekly summary are off' : ': nowhere to send yet (a webhook is added in Settings → Alerts; email: glitchless_set_alerts email: true)'}.`,
    `Channels: ${channels.join(' and ') || 'none'}.`,
    `Rules:\n${rules.join('\n')}`,
    `Weekly summary (Mondays, the findings worth fixing): ${a.weekly ? 'on' : 'off'}. Sessions counted: ${a.env ? `env ${a.env}` : 'any env'}. Known findings left out of it: ${a.known?.length ?? 0} (glitchless_mark_known); resolved errors: ${a.resolved?.length ?? 0} (glitchless_resolve_error).`,
    `Last sends:\n${sent.join('\n') || '  none yet'}`,
  ].join('\n');
}

define(
  'glitchless_alerts',
  {
    title: 'Alerts',
    description:
      "A game's alerts: where they go (a Discord or Slack webhook, email to the workspace's members), which rules are on (crashes, new_error, release, quiet, store, plan), the weekly summary of findings worth fixing, the env they count, how many findings are marked known, and the last sends with what each channel answered. glitchless_set_alerts changes them.",
    inputSchema: {},
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  async ({ game }) => {
    const pid = await projectFor(game);
    const view = await agent('GET', `/games/${pid}/alerts`);
    return reply(alertLines(view), view);
  },
);

act(
  'glitchless_set_alerts',
  "Change a game's alerts: turn rules on or off (crashes: more players crash than usual; new_error: a new error spreading; release: the newest version worse than the one before; quiet: the game went quiet; store: a store limit that cuts visibility; plan: the plan's play sessions running out), the weekly summary, email to the workspace's members, the env alerts count (\"\" for any), remove the webhook, or send a test alert to every channel. Only what you pass changes. A webhook URL can't be added here: the person pastes it in Settings → Alerts, as it's a secret. To stop the weekly summary listing one finding, use glitchless_mark_known instead of turning it off. Ask the person before changing their alerts. Needs an Owner's or Admin's key.",
  {
    rules: z
      .object(Object.fromEntries(Object.entries(RULES).map(([r, what]) => [r, z.boolean().optional().describe(what)])))
      .partial()
      .optional()
      .describe('Rules to turn on (true) or off (false); the rest stay as they are'),
    weekly: z.boolean().optional().describe('The weekly summary on Mondays: how the week went and the findings worth fixing'),
    email: z.boolean().optional().describe("Email every active member of the workspace"),
    env: z.string().optional().describe('Count only sessions from this env (as the game passes it to init, e.g. "prod"); "" for any'),
    remove_webhook: z.boolean().optional().describe('Remove the Discord or Slack webhook'),
    test: z.boolean().optional().describe('Then send a test alert to every channel, to check they arrive'),
  },
  async ({ rules, weekly, email, env, remove_webhook, test, game }) => {
    const pid = await projectFor(game);
    const change = { ...(rules && Object.keys(rules).length ? { rules } : {}), ...(weekly !== undefined ? { weekly } : {}), ...(email !== undefined ? { email } : {}), ...(env !== undefined ? { env } : {}), ...(remove_webhook ? { webhook: null } : {}) };
    if (!Object.keys(change).length && !test) throw new Error('pass what to change (rules, weekly, email, env, remove_webhook) or test: true; glitchless_alerts reads the settings');
    const view = Object.keys(change).length ? await agent('POST', `/games/${pid}/alerts`, change) : await agent('GET', `/games/${pid}/alerts`);
    const g = await gameName(pid);
    if (!test) return reply(`Saved ${g}'s alerts.\n${alertLines(view)}`, view);
    const { sent } = await agent('POST', `/games/${pid}/alerts/test`);
    // Read again, so the last sends include the test.
    const after = await agent('GET', `/games/${pid}/alerts`);
    return reply(`${Object.keys(change).length ? `Saved ${g}'s alerts, and sent a test alert` : `Sent a test alert for ${g}`}: ${sent.map((s) => `${s.channel} ${s.ok ? 'ok' : `failed (${s.error ?? '?'})`}`).join(', ')}.\n${alertLines(after)}`, { ...after, sent });
  },
  // It replaces settings, removes a webhook, and a test posts to Discord, Slack or email.
  { title: 'Change alerts', annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true } },
);
