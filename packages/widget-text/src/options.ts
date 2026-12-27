/**
 * Las opciones del texto, leídas en el navegador sin Zod. `options.test.ts` comprueba que dan lo
 * mismo que el esquema de `index.ts` con todo lo que el esquema acepta.
 *
 * Lo que no calza se descarta trozo por trozo, nunca se interpreta: un texto es siempre texto.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** Cuántos bloques, trozos por renglón, elementos por lista y caracteres por trozo. */
export const BLOCKS_MAX = 200;
export const RUNS_MAX = 100;
export const ITEMS_MAX = 100;
export const RUN_TEXT_MAX = 2_000;
/** Cuántos campos puede nombrar: los de la ranura `values`. */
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
