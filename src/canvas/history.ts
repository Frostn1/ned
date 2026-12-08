/** Undo and redo stacks of whole snapshots. */
export type History<T> = { past: T[]; future: T[] };

export const LIMIT = 100;

export const emptyHistory = <T>(): History<T> => ({ past: [], future: [] });

/** Remember `before`, the state just replaced by an edit. A new edit clears redo. */
export const record = <T>(h: History<T>, before: T): History<T> => ({ past: [...h.past, before].slice(-LIMIT), future: [] });

/** Step back: returns the state to show and the new history, or null when there's nothing to undo. */
export function undo<T>(h: History<T>, current: T): { value: T; history: History<T> } | null {
  if (!h.past.length) return null;
  return { value: h.past[h.past.length - 1], history: { past: h.past.slice(0, -1), future: [current, ...h.future] } };
}

export function redo<T>(h: History<T>, current: T): { value: T; history: History<T> } | null {
  if (!h.future.length) return null;
  return { value: h.future[0], history: { past: [...h.past, current], future: h.future.slice(1) } };
}
