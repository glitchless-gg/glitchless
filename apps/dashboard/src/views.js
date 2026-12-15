// Which pages a game's dashboard has in the sidebar, and which of them have anything to ask the server for. Apart from
// dashboard.js, which saves them, so a test can read it without the dashboard's build (server/test/dashboard-pages.test.js).

// The built-in views a page can be, as server/src/board.js names them.
export const VIEWS = {
  events: { title: 'Events', icon: 'events', about: 'every event the game sends, breakdowns and funnels' },
  performance: { title: 'Performance', icon: 'perf', about: 'frame time, hitches and their causes' },
  errors: { title: 'Errors', icon: 'errors', about: 'errors grouped into issues' },
  players: { title: 'Players', icon: 'players', about: 'devices, levels and where players stop' },
  heatmaps: { title: 'Heatmaps', icon: 'heatmap', about: 'where players go and die, for games that send positions' },
  sessions: { title: 'Sessions', icon: 'sessions', about: 'every session, with its replay' },
  versions: { title: 'Versions', icon: 'versions', about: 'releases compared on the stats of every board' },
  live: { title: 'Live Tail', icon: 'live', about: 'events as they arrive' },
  reports: { title: 'Bug Reports', icon: 'bug', about: 'what players reported from inside the game, with screenshots' },
  servers: { title: 'Servers', icon: 'perf', about: "the game's servers: ticks, players and crashes" },
  matches: { title: 'Matches', icon: 'players', about: 'every match from every side, slot by slot' },
};

// The pages of a game that has sent nothing yet. Their views (and the Overview, with no panels) say so.
export const EMPTY_PAGES = [{ id: 'overview', title: 'Overview', icon: 'overview', panels: 0 }, ...['errors', 'sessions', 'live'].map((v) => ({ id: v, title: VIEWS[v].title, icon: VIEWS[v].icon, view: v }))];

// The game's pages, from the server's answer to the dashboard query. Asked for no service, a game that has sent nothing
// yet, it answers with the pages of the stores the game is connected to, which have the stores' numbers already: they
// come after the Overview, as they will once the game sends. (An answer that names a service is another question's.)
export function pagesOf(service, answer) {
  const pages = answer?.dashboard?.pages;
  if (service) return pages ?? [];
  return pages && answer.meta?.service == null ? [EMPTY_PAGES[0], ...pages, ...EMPTY_PAGES.slice(1)] : EMPTY_PAGES;
}

// Whether a board page has numbers to ask for: any page of a game that sends, and before that a store's.
export const hasNumbers = (service, page) => !!service || page?.panels > 0;
