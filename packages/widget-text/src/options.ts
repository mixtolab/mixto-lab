/**
 * The text options, read in the browser without Zod. `options.test.ts` checks that they give the
 * same as the schema of `index.ts` with everything the schema accepts.
 *
 * What does not fit is discarded piece by piece, never interpreted: a text is always text.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** How many blocks, pieces per line, elements per list and characters per piece. */
export const BLOCKS_MAX = 200;
export const RUNS_MAX = 100;
export const ITEMS_MAX = 100;
export const RUN_TEXT_MAX = 2_000;
/** How many fields it can name: those of the `values` slot. */
export const VALUES_MAX = 20;

export type TextRun =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly bold: boolean;
      readonly italic: boolean;
    }
  | { readonly kind: "value"; readonly field: { readonly kind: "field"; readonly field: string } };

export type TextLine = readonly TextRun[];

export type TextBlock =
  | { readonly kind: "paragraph"; readonly content: TextLine }
  | { readonly kind: "heading"; readonly content: TextLine }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly TextLine[] };

export interface TextOptions {
  readonly blocks: readonly TextBlock[];
}

const list = (value: unknown, max: number): readonly unknown[] =>
  Array.isArray(value) ? value.slice(0, max) : [];

function readRun(value: unknown): TextRun | null {
  const kind = option(value, "kind");
  if (kind === "text") {
    const text = option(value, "text");
    if (typeof text !== "string" || text.length === 0) return null;
    return {
      kind,
      text: text.slice(0, RUN_TEXT_MAX),
      bold: flag(option(value, "bold"), false),
      italic: flag(option(value, "italic"), false),
    };
  }
  if (kind === "value") {
    const ref = option(value, "field");
    const name = option(ref, "field");
    if (option(ref, "kind") !== "field" || typeof name !== "string" || name.length === 0) {
      return null;
    }
    return { kind, field: { kind: "field", field: name } };
  }
  return null;
}

function readLine(value: unknown): TextLine | null {
  const runs = list(value, RUNS_MAX)
    .map(readRun)
    .filter((run): run is TextRun => run !== null);
  return runs.length === 0 ? null : runs;
}

function readBlock(value: unknown): TextBlock | null {
  const kind = option(value, "kind");
  if (kind === "paragraph" || kind === "heading") {
    const content = readLine(option(value, "content"));
    return content === null ? null : { kind, content };
  }
  if (kind === "list") {
    const items = list(option(value, "items"), ITEMS_MAX)
      .map(readLine)
      .filter((item): item is TextLine => item !== null);
    return items.length === 0
      ? null
      : { kind, ordered: flag(option(value, "ordered"), false), items };
  }
  return null;
}

export function readOptions(options: unknown): TextOptions {
  return {
    blocks: list(option(options, "blocks"), BLOCKS_MAX)
      .map(readBlock)
      .filter((block): block is TextBlock => block !== null),
  };
}
