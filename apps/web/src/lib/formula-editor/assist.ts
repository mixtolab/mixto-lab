/**
 * What the formula editor knows of the text while it is typed (F3 task 27): what is being typed where the
 * cursor is, what can be put there, inside which function it is and in which part of it, and where what is
 * not understood is. It shows nothing: that belongs to the component. It reads the text with the same
 * writing as `parseFormula`, but without giving up: half-written text is the normal thing here.
 */
import {
  FORMULA_NAMES,
  type FormulaFunction,
  type FormulaNaming,
  type FormulaNode,
  type FormulaProblemReason,
  isCut,
  type ParsedFormula,
  parseFormula,
} from "@mixto/core/formula";

/** Something with a name the formula can use, written as the formula writes it. */
export interface FormulaName {
  /** What is typed: `[venta]`, `[ventas].[monto]`, `@meta`, `COUNTROWS([ventas])`. */
  readonly insert: string;
  /** What the person calls it. */
  readonly label: string;
  readonly kind: "measure" | "column" | "variable" | "table";
  /** Where something else is asked for, what is typed there: a column where a figure goes, added up. */
  readonly as?: Partial<Readonly<Record<Asks, string>>>;
}

/** What is asked for where something is about to be written. */
export type Asks =
  /** One figure: a measure, or a column already added up. */
  | "figure"
  /** The value of each row: a column as it is. */
  | "row"
  | "table"
  /** What the answer is cut by. */
  | "cut";

/** How it is written where that is asked for. */
export const writtenAs = (name: FormulaName, asks: Asks): string => name.as?.[asks] ?? name.insert;

/** A piece of the text. Those not closed (`[ven`, `"tex`) arrive too, with `open`. */
export interface FormulaPiece {
  readonly kind: "number" | "text" | "name" | "variable" | "word" | "sign" | "space" | "unknown";
  readonly from: number;
  readonly to: number;
  readonly open?: boolean;
}

/** Cuts the text into pieces, to the end, without ever failing. */
export function piecesOf(text: string): FormulaPiece[] {
  const pieces: FormulaPiece[] = [];
  let at = 0;
  const add = (kind: FormulaPiece["kind"], to: number, open = false) => {
    pieces.push({ kind, from: at, to, ...(open ? { open } : {}) });
    at = to;
  };
  while (at < text.length) {
    const char = text.charAt(at);
    const rest = text.slice(at);
    if (/\s/.test(char)) add("space", at + (/^\s+/.exec(rest)?.[0].length ?? 1));
    else if (char === '"') {
      const closed = /^"(?:[^"]|"")*"/.exec(rest);
      add("text", closed ? at + closed[0].length : text.length, closed === null);
    } else if (char === "[") {
      const closed = /^\[(?:[^\]]|\]\])*\]/.exec(rest);
      add("name", closed ? at + closed[0].length : text.length, closed === null);
    } else if (char === "@") add("variable", at + (/^@[A-Za-z0-9_]*/.exec(rest)?.[0].length ?? 1));
    else if (/\d/.test(char)) add("number", at + (/^\d+(?:\.\d*)?/.exec(rest)?.[0].length ?? 1));
    // A word goes with its accents and eñes: the formula does not accept them outside a bracket, but what
    // is typed is the whole word, and a suggestion replaces it whole.
    else if (/\p{L}/u.test(char))
      add("word", at + (/^\p{L}[\p{L}\p{N}_]*/u.exec(rest)?.[0].length ?? 1));
    else if (/^(?:<>|<=|>=)/.test(rest)) add("sign", at + 2);
    else if (/[-+*/&=<>(),.]/.test(char)) add("sign", at + 1);
    else add("unknown", at + 1);
  }
  return pieces;
}

/** What is being typed where the cursor is, and what is offered in its place. */
export interface FormulaSuggestions {
  readonly from: number;
  readonly to: number;
  readonly functions: readonly FormulaFunction[];
  readonly names: readonly FormulaName[];
}

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** The functions that are written with their name, in the catalog order. */
export const WRITTEN_FUNCTIONS: readonly FormulaFunction[] = [...FORMULA_NAMES.values()];

/**
 * What can be typed at `at`. Inside a name in brackets, the names; after an `@`, the variables; in a
 * word, the functions that start that way and the names that contain it. Inside a text in quotes,
 * nothing. `explicit` is when the person asked for it (Ctrl+Space): with nothing typed, everything is
 * offered.
 */
export function suggestionsAt(
  text: string,
  at: number,
  names: readonly FormulaName[],
  explicit = false,
): FormulaSuggestions | null {
  const pieces = piecesOf(text);
  // The piece that ends at the cursor, or contains it.
  const index = pieces.findIndex((one) => one.from < at && at <= one.to);
  const piece = index === -1 ? undefined : pieces[index];
  const none = { from: at, to: at };
  if (piece?.kind === "text" && (piece.open || at < piece.to)) return null;
  if (piece?.kind === "name" && (piece.open || at < piece.to)) {
    // `[ventas].[mon`: what is typed is the table and the column, and it is changed whole.
    const dot = pieces[index - 1];
    const table = pieces[index - 2];
    const start =
      dot?.kind === "sign" && text.charAt(dot.from) === "." && table?.kind === "name"
        ? table.from
        : piece.from;
    const typed = fold(text.slice(start, at));
    const inside = fold(text.slice(piece.from + 1, at));
    const found = names.filter(
      (one) =>
        one.kind !== "variable" &&
        (fold(one.insert).startsWith(typed) ||
          fold(one.label).includes(inside) ||
          fold(one.insert).includes(inside)),
    );
    return { from: start, to: piece.to, functions: [], names: found };
  }
  if (piece?.kind === "variable") {
    const typed = fold(text.slice(piece.from, at));
    return {
      from: piece.from,
      to: piece.to,
      functions: [],
      names: names.filter((one) => one.kind === "variable" && fold(one.insert).startsWith(typed)),
    };
  }
  if (piece?.kind === "word") {
    const typed = fold(text.slice(piece.from, at));
    return {
      from: piece.from,
      to: piece.to,
      functions: WRITTEN_FUNCTIONS.filter((fn) => fold(fn.text).startsWith(typed)),
      names: names.filter(
        (one) => fold(one.label).includes(typed) || fold(one.insert).includes(typed),
      ),
    };
  }
  if (!explicit) return null;
  return { ...none, functions: WRITTEN_FUNCTIONS, names };
}

/** The function the cursor is inside and in which of its parts, counted from 0. */
export interface FormulaCallAt {
  readonly fn: FormulaFunction;
  readonly argument: number;
  /** Where its name is. */
  readonly from: number;
  readonly to: number;
}

/**
 * The innermost function that contains `at`: between its parentheses or over its name. Unclosed
 * counts too, because it is what is being typed.
 */
export function callAt(text: string, at: number): FormulaCallAt | null {
  // The cursor over the name of a function, also before opening it.
  const over = piecesOf(text).find((one) => one.kind === "word" && one.from <= at && at <= one.to);
  return (over && known(text, over, 0)) ?? callsAround(text, at)[0] ?? null;
}

/** What is asked for at `at`: the innermost function that asks for something says it. */
export function asksAt(text: string, at: number): Asks {
  for (const { fn, argument } of callsAround(text, at)) {
    if (fn.args[argument] === "table") return "table";
    if (isCut(fn, argument)) return "cut";
    if (fn.use === "summary") return "row";
  }
  return "figure";
}

/** The functions whose parentheses contain `at`, from the inside out. */
function callsAround(text: string, at: number): FormulaCallAt[] {
  const open: { word: FormulaPiece | null; commas: number }[] = [];
  let previous: FormulaPiece | undefined;
  for (const piece of piecesOf(text)) {
    if (piece.kind === "space") continue;
    if (piece.from >= at) break;
    if (piece.kind === "sign") {
      const sign = text.charAt(piece.from);
      if (sign === "(") open.push({ word: previous?.kind === "word" ? previous : null, commas: 0 });
      else if (sign === ")") open.pop();
      else if (sign === ",") {
        const last = open.at(-1);
        if (last) last.commas += 1;
      }
    }
    previous = piece;
  }
  return open
    .reverse()
    .flatMap(({ word, commas }) => (word === null ? [] : (known(text, word, commas) ?? [])));
}

/** A stretch of the text. */
export type Stretch = readonly [from: number, to: number];

export interface Placement {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/**
 * Where a name that is touched goes, and how it is written there: in place of what is selected or of
 * the one that was just touched (`last`), because whoever touches another one changes their mind. An
 * operand right after another says nothing, so it does not go there.
 */
export function placementOf(
  text: string,
  [from, to]: Stretch,
  name: FormulaName,
  last: Stretch | null,
): Placement {
  const again = last !== null && from === to && to === last[1];
  const start = again ? last[0] : from;
  return { from: start, to, insert: writtenAs(name, asksAt(text, start)) };
}

function known(text: string, word: FormulaPiece, argument: number): FormulaCallAt | null {
  const fn = FORMULA_NAMES.get(text.slice(word.from, word.to).toUpperCase());
  return fn ? { fn, argument, from: word.from, to: word.to } : null;
}

/**
 * A problem of the formula and where it is in the text. Without a place, it belongs to the whole
 * formula.
 */
export interface FormulaTextProblem {
  readonly reason: FormulaProblemReason | (string & {});
  readonly params: Readonly<Record<string, unknown>>;
  readonly from: number;
  readonly to: number;
}

/** What is wrong with an already read formula, each problem with its path inside it (`/args/0`). */
export type FormulaCheck = (formula: FormulaNode) => readonly {
  readonly path: string;
  readonly reason: string;
  readonly params: Readonly<Record<string, unknown>>;
}[];

/** How the text is read: by what a bare name is, or by whoever knows what each thing is called. */
export type FormulaReading = FormulaNaming | ((text: string) => ParsedFormula);

/**
 * Checks the text: first that it is understood, and then what `check` says of the read formula, with its
 * path (`/args/0/args/1`) put in the place where it was written. An empty text has no problem: nothing
 * has been written yet.
 */
export function problemOf(
  text: string,
  naming: FormulaReading,
  check?: FormulaCheck,
): FormulaTextProblem | null {
  if (text.trim() === "") return null;
  const parsed = typeof naming === "function" ? naming(text) : parseFormula(text, naming);
  if (!parsed.ok) {
    const { reason, params } = parsed.problem;
    const from = Math.min(parsed.at, text.length);
    return { reason, params, from, to: Math.min(from + 1, text.length) };
  }
  const found = check?.(parsed.formula) ?? [];
  // The first one that has a place in the text; if none has one, the first, over the whole text.
  const placed = found.find((one) => parsed.spans.has(one.path)) ?? found[0];
  if (placed === undefined) return null;
  const span = parsed.spans.get(placed.path) ?? [0, text.length];
  return { reason: placed.reason, params: placed.params, from: span[0], to: span[1] };
}
