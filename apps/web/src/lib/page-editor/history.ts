/**
 * What can be undone in the editor (ADR 0329): the texts the document had, whoever changed it (the
 * panel, the gallery, the code or an earlier version). It is plain data: each step gives another one.
 */

export interface EditHistory {
  readonly past: readonly string[];
  readonly future: readonly string[];
  /** What the last step was about, and when it was last touched. */
  readonly last: { readonly about: string; readonly at: number } | null;
}

export const NO_HISTORY: EditHistory = { past: [], future: [], last: null };

/** Writing a word is one step, not one per letter: up to this pause, what is typed goes together. */
export const TYPING_PAUSE_MS = 1000;
const MAX_STEPS = 100;
/** A document may weigh a megabyte: the history is also cut by what it takes up. */
const MAX_CHARS = 20_000_000;

function trimmed(past: readonly string[]): readonly string[] {
  let size = 0;
  let from = past.length;
  while (from > 0 && past.length - from < MAX_STEPS) {
    size += past[from - 1]?.length ?? 0;
    // The last step always stays, however large it is.
    if (size > MAX_CHARS && from < past.length) break;
    from -= 1;
  }
  return from === 0 ? past : past.slice(from);
}

/**
 * The document stops being `before`. `about` says what was changed: the same one again, without a
 * pause, is the same step. Without it, each change is one of its own.
 */
export function record(
  history: EditHistory,
  before: string,
  about: string | null,
  at: number,
): EditHistory {
  const goesOn =
    about !== null &&
    history.last?.about === about &&
    at - history.last.at < TYPING_PAUSE_MS &&
    history.past.length > 0;
  return {
    past: goesOn ? history.past : trimmed([...history.past, before]),
    future: [],
    last: about === null ? null : { about, at },
  };
}

export interface HistoryStep {
  readonly text: string;
  readonly history: EditHistory;
}

/** The document before the last change, or `null` if there is none. */
export function undo(history: EditHistory, current: string): HistoryStep | null {
  const text = history.past.at(-1);
  if (text === undefined) return null;
  return {
    text,
    history: { past: history.past.slice(0, -1), future: [current, ...history.future], last: null },
  };
}

/** What was undone, again. */
export function redo(history: EditHistory, current: string): HistoryStep | null {
  const [text, ...future] = history.future;
  if (text === undefined) return null;
  return { text, history: { past: [...history.past, current], future, last: null } };
}
