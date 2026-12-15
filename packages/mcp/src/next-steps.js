// What an agent is told when there's nothing to read yet: a workspace with no games, or a game that hasn't sent data.
// glitchless_list_games says it (tools/core.js), and so does every read that lands there (context.js projectFor and
// resolveService), as a normal answer: it's where a new developer's first call lands, and an MCP client counts a tool
// error as a failed call. This file only shapes text, and imports nothing of the server's: the callers look up the
// games, the connection and its scopes.

// How to add Glitchless to a game, in any engine: the setup steps a coding agent follows (docs/agent-setup-prompt.md),
// for a connection without glitchless_create_game, which hands over the steps for the game's engine itself.
export const SETUP_URL = 'https://raw.githubusercontent.com/glitchless-gg/glitchless/main/docs/agent-setup-prompt.md';

// The sentence a person pastes into a coding agent in their game's folder: the setup prompt, with where the game sends
// filled in (the claim page's form). engine: its name ("Roblox"); reddit: it runs in a Reddit post.
export function setupSentence({ engine = null, reddit = false, game = null, intake, token = null }) {
  const name = game ? ` "${game}"` : '';
  const what = reddit ? `my game${name}, which runs in a Reddit post,` : `my ${engine ? `${engine} ` : ''}game${name}`;
  return `Add Glitchless to ${what} by following ${SETUP_URL}, with the intake URL ${intake}${token ? ` and the client token ${token}` : ''}.`;
}

// An agent that can't edit the game's code (an app in a browser, such as claude.ai or ChatGPT) gives the person the
// setup prompt's sentence for Claude Code or another coding agent in the game's folder, which does it all there.
// sendsTo: where the game sends (the workspace's intake, else the server the MCP server reads).
export const cantEdit = (game, sendsTo) =>
  `If you can't edit the game's code (in claude.ai or ChatGPT, say), don't walk the person through the setup by hand: give them this sentence to paste into Claude Code or another coding agent opened in the game's folder, which does it all there: "${setupSentence({ game: game?.name, intake: sendsTo, token: game?.client_token })}"`;

// The demo game answers its week of sample play from the moment it's made: Glitchless Cloud holds one week that every
// demo game reads, so a demo always lists its service. A server that lists one with none (an older one, which wrote a
// demo's week and took it in a few minutes later) gets this, never the setup steps: the demo has no code to change.
export const DEMO_NOT_READABLE = "This is the demo game, and its sample play can't be read just now. Ask again in a few minutes: nothing is wrong with the demo, and it has no code to set up.";

// A game that has sent no play but is connected to a store already has that store's numbers: which stores, and the tools
// that answer from them. Said first, since what comes after is how to measure its play, and an agent asked about the
// game's revenue or reviews needn't wait for that. stores: [{ store: 'roblox', name: 'Roblox' }], as the server lists them.
export function connectedStores(stores) {
  const names = stores.map((s) => s.name);
  const all = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `it's connected to ${all}. glitchless_store (reviews, vitals, sales), glitchless_revenue and glitchless_dashboard have what ${names.length > 1 ? 'those stores have' : 'that store has'} given so far.`;
}

// What to do about a game that hasn't sent anything yet: the demo game (above) has nothing to set up; any other game
// needs the SDK in its code. An agent that can edit the code adds it from the steps glitchless_create_game returns for
// the game's engine (the setup prompt's, on a connection that may only read and so has no such tool), and one that
// can't hands the person the sentence above. A game with a connected store (its `stores`) says so first. intake: the
// workspace's intake, when the game list gave it; manage: whether the connection has glitchless_create_game.
export function nextStep(game, { intake, sendsTo, manage }) {
  if (game.demo) return DEMO_NOT_READABLE;
  const sends = `client_token ${game.client_token}${intake ? ` and intake ${intake}` : ''}`;
  const how = manage
    ? `call glitchless_create_game with game: "${game.name}" and engine (or files: what's in its folder), which returns the steps for its engine with ${sends} in them`
    : `follow the setup steps at ${SETUP_URL} with ${sends}`;
  const none = game.stores?.length
    ? `No play yet: ${game.name} hasn't sent a session, but ${connectedStores(game.stores)} Measuring its play means changing the game's code.`
    : `No data yet: ${game.name} hasn't sent a session. Adding Glitchless means changing the game's code.`;
  return `${none} If you can edit ${game.name}'s code, ${how}, then play a level: data shows a few minutes later. ${cantEdit(game, sendsTo)}`;
}

// A workspace with no games at all (one from before every workspace started with the demo game): how to make one, and
// what this connection may do about it. who: the key's GET /v1/agent/whoami (its scopes and dashboard), or null.
export function noGames(who, sendsTo) {
  const make = who?.scopes?.includes('manage')
    ? 'Make one with glitchless_create_game (name: the game\'s name; with its engine, or files, it also returns the steps that add Glitchless to the game\'s code), or try every tool first on the demo game: glitchless_create_game with demo: true adds Zoomies with a week of sample play.'
    : `Make one in Glitchless (${who?.dashboard ?? 'the dashboard'}): this connection may only read, so it can't create games. To let it, connect again and tick "Create games and share links". Then add Glitchless to the game's code with its client token: the setup steps are at ${SETUP_URL}.`;
  return `No games in this workspace yet. ${make} ${cantEdit(null, sendsTo)}`;
}
