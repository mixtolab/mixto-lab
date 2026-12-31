/**
 * What the editor has written and how it is undone (ADR 0329), in the language of the changes of a
 * page (ADR 0257). The panel, the gallery, the code and an earlier version all come in through
 * `change`: it takes the operations that lead from one page to the other, and what is kept to undo
 * is their inverse. So undoing touches only what was changed.
 *
 * What is being written in the code may not be a page yet. That has no operations and is kept as
 * text; the server does not save it, so it never leaves this editor.
 *
 * The operations are taken when a change ends, and not with each letter: reading a page whole takes
 * its time in a large one.
 */
import {
  applyPageChange,
  diffPages,
  type Page,
  type PageChange,
  sameJson,
  serializePage,
  validatePage,
} from "@mixto/core";
import { parseDocument, writeDocument } from "./document";
import type { DocumentObject } from "./model";

/** A text of the editor and the document it says, or `null` if it is not a JSON object. */
export interface Written {
  readonly text: string;
  readonly document: DocumentObject | null;
}

/** `size`: what it takes up, in characters. */
export type HistoryStep = { readonly size: number } & (
  | { readonly kind: "change"; readonly change: PageChange }
  | { readonly kind: "text"; readonly text: string }
);

export interface EditHistory {
  readonly past: readonly HistoryStep[];
  readonly future: readonly HistoryStep[];
  /** The last change, which may still go on: from what it started and what it is about. */
  readonly open: {
    readonly about: string | null;
    readonly at: number;
    readonly from: Written;
  } | null;
}

/** What is written, with its history: they only change together, so that the steps always fit. */
export interface Edited {
  readonly written: Written;
  readonly history: EditHistory;
}

/** Writing a word is one step, not one per letter: up to this pause, what is typed goes together. */
export const TYPING_PAUSE_MS = 1000;
const MAX_STEPS = 100;
/** A document may weigh a megabyte: the history is also cut by what it takes up. */
const MAX_CHARS = 20_000_000;

const readWritten = (text: string): Written => ({ text, document: parseDocument(text) });

const pages = new WeakMap<Written, Page | null>();
/** The page it says, in today's version, or `null` if it is not a valid one. */
export function pageOf(written: Written): Page | null {
  const known = pages.get(written);
  if (known !== undefined) return known;
  const checked = written.document === null ? null : validatePage(written.document);
  const page = checked?.ok ? checked.page : null;
  pages.set(written, page);
  return page;
}

/** Whether they say the same, however it is written. */
export function sameWritten(a: Written, b: Written): boolean {
  if (a.document === null || b.document === null) return a.text === b.text;
  if (a.document.schemaVersion === b.document.schemaVersion) {
    return sameJson(a.document, b.document);
  }
  // One may be in an earlier version of the format, pasted in the code: it is the page that counts.
  const page = pageOf(a);
  return page !== null && sameJson(page, pageOf(b));
}

/** Starts from that text, with nothing to undo. */
export const startEditing = (text: string): Edited => ({
  written: readWritten(text),
  history: { past: [], future: [], open: null },
});

const changeStep = (change: PageChange): HistoryStep => ({
  kind: "change",
  change,
  size: JSON.stringify(change).length,
});
const textStep = (text: string): HistoryStep => ({ kind: "text", text, size: text.length });

/** The step that, on `after`, gives back `before`. */
function stepBack(before: Written, after: Written): HistoryStep {
  const from = pageOf(before);
  const to = pageOf(after);
  if (from !== null && to !== null) {
    const applied = applyPageChange(from, { operations: diffPages(from, to) });
    if (applied.ok) return changeStep(applied.inverse);
  }
  return textStep(before.text);
}

function trimmed(past: readonly HistoryStep[]): readonly HistoryStep[] {
  let size = 0;
  let from = past.length;
  while (from > 0 && past.length - from < MAX_STEPS) {
    size += past[from - 1]?.size ?? 0;
    // The last step always stays, however large it is.
    if (size > MAX_CHARS && from < past.length) break;
    from -= 1;
  }
  return from === 0 ? past : past.slice(from);
}

/** Whether the last change left something: spaces, or a word written and erased, do not. */
const leftSomething = ({ written, history }: Edited): boolean =>
  history.open !== null && !sameWritten(history.open.from, written);

/** What can be undone, once the last change has ended. */
function ended(now: Edited): readonly HistoryStep[] {
  const { past, open } = now.history;
  return open === null || !leftSomething(now)
    ? past
    : trimmed([...past, stepBack(open.from, now.written)]);
}

/**
 * Another text takes the place of what is written. `about` says what is being typed: the same one
 * again, without a pause, is the same step. Without it, each change is one of its own.
 */
export function change(now: Edited, text: string, about: string | null, at: number): Edited {
  const { written, history } = now;
  if (text === written.text) return now;
  const next = readWritten(text);
  const { open } = history;
  const goesOn =
    open !== null && about !== null && open.about === about && at - open.at < TYPING_PAUSE_MS;
  const from = goesOn ? open.from : written;
  return {
    written: next,
    history: {
      past: goesOn ? history.past : ended(now),
      // What was undone still fits if the page is the same.
      future: sameWritten(from, next) ? history.future : [],
      open: { about, at, from },
    },
  };
}

export const canUndo = (now: Edited): boolean => now.history.past.length > 0 || leftSomething(now);
export const canRedo = (now: Edited): boolean => now.history.future.length > 0;

/** Applies a step to what is written: what it leaves, and the step that goes back. */
function apply(written: Written, step: HistoryStep): [Written, HistoryStep] | null {
  if (step.kind === "text") return [readWritten(step.text), textStep(written.text)];
  const page = pageOf(written);
  const applied = page === null ? null : applyPageChange(page, step.change);
  if (!applied?.ok) return null;
  const document = serializePage(applied.page) as DocumentObject;
  return [{ text: writeDocument(document), document }, changeStep(applied.inverse)];
}

/** Without the last change, or `null` if there is none. */
export function undo(now: Edited): Edited | null {
  const past = ended(now);
  const step = past.at(-1);
  const done = step === undefined ? null : apply(now.written, step);
  if (done === null) return null;
  const [before, again] = done;
  const future = [again, ...now.history.future];
  return { written: before, history: { past: past.slice(0, -1), future, open: null } };
}

/** What was undone, again. */
export function redo(now: Edited): Edited | null {
  const [step, ...future] = now.history.future;
  const done = step === undefined ? null : apply(now.written, step);
  if (done === null) return null;
  const [after, back] = done;
  return { written: after, history: { past: [...ended(now), back], future, open: null } };
}
