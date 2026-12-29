/**
 * Lo que el editor de fórmulas sabe del texto mientras se escribe (F3 tarea 27): qué se está escribiendo
 * donde está el cursor, qué se puede poner ahí, dentro de qué función está y en qué parte de ella, y dónde
 * está lo que no se entiende. No muestra nada: eso es del componente. Lee el texto con la misma escritura
 * de `parseFormula`, pero sin rendirse: el texto a medio escribir es lo normal aquí.
 */
import {
  FORMULA_NAMES,
  type FormulaFunction,
  type FormulaNaming,
  type FormulaNode,
  type FormulaProblemReason,
  parseFormula,
} from "@mixto/core/formula";

/** Algo con nombre que la fórmula puede usar, escrito como ella lo escribe. */
export interface FormulaName {
  /** Lo que se escribe: `[venta]`, `[ventas].[monto]`, `@meta`, `COUNTROWS([ventas])`. */
  readonly insert: string;
  /** Cómo lo llama la persona. */
  readonly label: string;
  readonly kind: "measure" | "column" | "variable" | "table";
}

/** Una pieza del texto. Las que no se cerraron (`[ven`, `"tex`) llegan igual, con `open`. */
export interface FormulaPiece {
  readonly kind: "number" | "text" | "name" | "variable" | "word" | "sign" | "space" | "unknown";
  readonly from: number;
  readonly to: number;
  readonly open?: boolean;
}

/** Corta el texto en piezas, hasta el final, sin fallar nunca. */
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
    // Una palabra va con sus tildes y eñes: la fórmula no las acepta fuera de un corchete, pero lo que se
    // escribe es la palabra entera, y una sugerencia la reemplaza entera.
    else if (/\p{L}/u.test(char))
      add("word", at + (/^\p{L}[\p{L}\p{N}_]*/u.exec(rest)?.[0].length ?? 1));
    else if (/^(?:<>|<=|>=)/.test(rest)) add("sign", at + 2);
    else if (/[-+*/&=<>(),.]/.test(char)) add("sign", at + 1);
    else add("unknown", at + 1);
  }
  return pieces;
}

/** Lo que se está escribiendo donde está el cursor, y lo que se ofrece en su lugar. */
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

/** Las funciones que se escriben con su nombre, en el orden del catálogo. */
export const WRITTEN_FUNCTIONS: readonly FormulaFunction[] = [...FORMULA_NAMES.values()];

/**
 * Qué se puede escribir en `at`. Dentro de un nombre entre corchetes, los nombres; tras una `@`, las
 * variables; en una palabra, las funciones que empiezan así y los nombres que la contienen. Dentro de un
 * texto entre comillas, nada. `explicit` es cuando la persona lo pidió (Ctrl+Espacio): sin nada escrito,
 * se ofrece todo.
 */
export function suggestionsAt(
  text: string,
  at: number,
  names: readonly FormulaName[],
  explicit = false,
): FormulaSuggestions | null {
  const pieces = piecesOf(text);
  // La pieza que termina en el cursor, o lo contiene.
  const index = pieces.findIndex((one) => one.from < at && at <= one.to);
  const piece = index === -1 ? undefined : pieces[index];
  const none = { from: at, to: at };
  if (piece?.kind === "text" && (piece.open || at < piece.to)) return null;
  if (piece?.kind === "name" && (piece.open || at < piece.to)) {
    // `[ventas].[mon`: lo escrito es la tabla y la columna, y se cambia entero.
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

/** La función dentro de la que está el cursor y en cuál de sus partes, contadas desde 0. */
export interface FormulaCallAt {
  readonly fn: FormulaFunction;
  readonly argument: number;
  /** Dónde está su nombre. */
  readonly from: number;
  readonly to: number;
}

/**
 * La función más adentro que contiene `at`: entre su paréntesis o sobre su nombre. Sin cerrar también
 * vale, porque es lo que se está escribiendo.
 */
export function callAt(text: string, at: number): FormulaCallAt | null {
  const pieces = piecesOf(text).filter((one) => one.kind !== "space");
  const open: { word: FormulaPiece | null; commas: number }[] = [];
  let previous: FormulaPiece | undefined;
  for (const piece of pieces) {
    if (piece.from >= at) {
      // El cursor sobre el nombre de una función, antes de abrirla.
      if (piece.kind === "word" && piece.from === at) return known(text, piece, 0);
      break;
    }
    if (piece.kind === "word" && piece.from < at && at <= piece.to) {
      const call = known(text, piece, 0);
      if (call !== null) return call;
    }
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
  for (let i = open.length - 1; i >= 0; i -= 1) {
    const frame = open[i];
    if (frame?.word) {
      const call = known(text, frame.word, frame.commas);
      if (call !== null) return call;
    }
  }
  return null;
}

function known(text: string, word: FormulaPiece, argument: number): FormulaCallAt | null {
  const fn = FORMULA_NAMES.get(text.slice(word.from, word.to).toUpperCase());
  return fn ? { fn, argument, from: word.from, to: word.to } : null;
}

/** Un problema de la fórmula y dónde está en el texto. Sin lugar, es de la fórmula entera. */
export interface FormulaTextProblem {
  readonly reason: FormulaProblemReason | (string & {});
  readonly params: Readonly<Record<string, unknown>>;
  readonly from: number;
  readonly to: number;
}

/** Lo que tiene mal una fórmula ya leída, cada problema con su ruta dentro de ella (`/args/0`). */
export type FormulaCheck = (formula: FormulaNode) => readonly {
  readonly path: string;
  readonly reason: string;
  readonly params: Readonly<Record<string, unknown>>;
}[];

/**
 * Revisa el texto: primero que se entienda, y después lo que diga `check` de la fórmula leída, con su
 * ruta (`/args/0/args/1`) puesta en el lugar donde se escribió. Un texto vacío no tiene problema: todavía
 * no se ha escrito nada.
 */
export function problemOf(
  text: string,
  naming: FormulaNaming,
  check?: FormulaCheck,
): FormulaTextProblem | null {
  if (text.trim() === "") return null;
  const parsed = parseFormula(text, naming);
  if (!parsed.ok) {
    const { reason, params } = parsed.problem;
    const from = Math.min(parsed.at, text.length);
    return { reason, params, from, to: Math.min(from + 1, text.length) };
  }
  const found = check?.(parsed.formula) ?? [];
  // El primero que tenga lugar en el texto; si ninguno lo tiene, el primero, sobre todo el texto.
  const placed = found.find((one) => parsed.spans.has(one.path)) ?? found[0];
  if (placed === undefined) return null;
  const span = parsed.spans.get(placed.path) ?? [0, text.length];
  return { reason: placed.reason, params: placed.params, from: span[0], to: span[1] };
}
