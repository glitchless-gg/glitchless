// A game's dashboard (server/src/board.js): its pages, each a board of panels or a built-in view. These change
// it; every change sends the whole dashboard, and the automatic one becomes a saved one the first time.
import { useEffect } from 'react';
import { apiSend } from './api.js';

export { VIEWS } from './views.js';

// `f` is the filters context (its dashboard: { spec, reload }). `service` is the game the change was made on: an editor
// passes the one it opened for, never the one picked now, because a save replaces the whole dashboard with no undo.
export async function saveDashboard(f, service, spec) {
  await apiSend('PUT', `/v1/dashboard?service=${encodeURIComponent(service)}`, spec);
  f.dashboard.reload();
}

export async function resetDashboard(f, service) {
  await apiSend('DELETE', `/v1/dashboard?service=${encodeURIComponent(service)}`);
  f.dashboard.reload();
}

// The editors on screen with changes not saved yet, for the game picker to ask before they go.
const unsaved = new Set();
export function useUnsaved(changed) {
  useEffect(() => {
    if (!changed) return undefined;
    const editor = {};
    unsaved.add(editor);
    return () => unsaved.delete(editor);
  }, [changed]);
}
export const mayLeaveEdits = (service) => !unsaved.size || window.confirm(`Your changes to ${service}'s dashboard aren't saved. Switch games and lose them?`);

// The dashboard with one page changed (its currency kept).
export function withPage(spec, id, change) {
  return { ...spec, pages: spec.pages.map((p) => (p.id === id ? { ...p, ...change } : p)) };
}

// Adds a panel to a board (`id`, or the first board; a new "Board" page when the dashboard has none) and
// returns that page's id.
export async function addToBoard(f, panel, id = null) {
  const pages = f.dashboard.spec.pages;
  const target = pages.find((p) => p.id === id && p.panels) || pages.find((p) => p.panels);
  const next = target ? pages.map((p) => (p === target ? { ...p, panels: [...p.panels, panel] } : p)) : [{ id: 'board', title: 'Board', panels: [panel] }, ...pages];
  await saveDashboard(f, f.service, { ...f.dashboard.spec, pages: next });
  return target?.id || 'board';
}
