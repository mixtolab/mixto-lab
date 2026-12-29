/**
 * The structure of a formula (ADR 0228): what is stored. The text a person writes is read into this
 * structure and rebuilt from it; it is never stored or run.
 *
 * The nodes and size caps go here; the schema is in `schema.ts`. Which functions exist and which
 * types they admit is in `catalog.ts`; that the columns and measures exist is checked by
 * `check.ts`.
 */
import type { DocumentProblem } from "../documents-problems";
import { jsonPointer } from "../documents-problems";

/**
 * Caps of a formula (ADR 0228, point 1). The one on letters is checked on what `printFormula`
 * writes: that way it applies the same to what is written by hand and to the structure that arrives
 * through the API. The one on levels is the height of the structure; a parenthesis is not a level.
 */
export const FORMULA_MAX_TEXT = 4_000;
export const FORMULA_MAX_NODES = 500;
export const FORMULA_MAX_DEPTH = 100;
/** A measure can use others: up to these levels, and up to these nodes once expanded. */
export const FORMULA_MAX_MEASURE_DEPTH = 10;
export const FORMULA_MAX_EXPANDED_NODES = 2_000;

/** The name of a page variable (ADR 0151). */
export const FORMULA_VARIABLE_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

export const FORMULA_LITERAL_TYPES = ["integer", "decimal", "text", "boolean"] as const;

export type FormulaValueNode =
  | {
      readonly kind: "value";
      readonly type: "integer" | "decimal" | "text";
      readonly value: string;
    }
  | { readonly kind: "value"; readonly type: "boolean"; readonly value: boolean };

export interface FormulaColumnNode {
  readonly kind: "column";
  /** The model table. In a dataset or a widget it does not go. */
  readonly table?: string | undefined;
  readonly name: string;
}
export interface FormulaMeasureNode {
  readonly kind: "measure";
  readonly name: string;
}
/** A whole table: it only serves to count its rows. */
export interface FormulaTableNode {
  readonly kind: "table";
  readonly name: string;
}
export interface FormulaVariableNode {
  readonly kind: "variable";
  readonly name: string;
}
export interface FormulaCallNode {
  readonly kind: "call";
  readonly fn: string;
  readonly args: readonly FormulaNode[];
}
export type FormulaNode =
  | FormulaValueNode
  | FormulaColumnNode
  | FormulaMeasureNode
  | FormulaTableNode
  | FormulaVariableNode
  | FormulaCallNode;

/**
 * Whether something received fits within the caps, looked at without recursion: a structure a
 * hundred thousand levels deep is rejected here and does not exhaust the stack of whoever reads it
 * afterwards.
 */
export function fitsFormulaLimits(value: unknown): boolean {
  const pending: { readonly value: unknown; readonly depth: number }[] = [{ value, depth: 1 }];
  let nodes = 0;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    nodes += 1;
    if (nodes > FORMULA_MAX_NODES || next.depth > FORMULA_MAX_DEPTH) return false;
    const args = (next.value as { readonly args?: unknown } | null)?.args;
    if (!Array.isArray(args)) continue;
    if (args.length > FORMULA_MAX_NODES) return false;
    for (const arg of args) pending.push({ value: arg, depth: next.depth + 1 });
  }
  return true;
}

// ── Problems ───────────────────────────────────────────────────────────────────────────

export const FORMULA_PROBLEM_REASONS = [
  /** The text is not understood. `params.at`: where; `params.expected`: what was expected. */
  "syntax",
  /** It goes over a cap. `params.maximum` and `params.what`. */
  "too_large",
  "unknown_function",
  /** `params.minimum` and `params.maximum`; `null` is no cap. */
  "wrong_arguments",
  /** `params.expected` and `params.actual`. */
  "wrong_type",
  /** It has to be a fixed value: the decimals of `ROUND`, the part of a date. */
  "not_constant",
  /** A fixed value that is not among the valid ones. `params.allowed`. */
  "not_allowed",
  "unknown_name",
  "ambiguous_field",
  /** It mixes a per-row value with a per-group one. */
  "mixed_levels",
  /**
   * It joins different currencies or units, or multiplies an amount by another. `params.name`: the
   * function; `params.expected` and `params.actual`: what each one is in; `params.expectedPer` and
   * `params.actualPer`: per what, if it is the result of a division. `null` if it does not say.
   */
  "mixed_units",
  /** A summary inside another. */
  "nested_summary",
  /** The level is not the one asked for there. `params.expected` and `params.actual`. */
  "wrong_level",
  /** A measure uses itself. `params.path`: through where. */
  "cycle",
] as const;
export type FormulaProblemReason = (typeof FORMULA_PROBLEM_REASONS)[number];
export type FormulaProblem = DocumentProblem<FormulaProblemReason>;

/** The path of a node inside the formula: that of its arguments, `/args/0/args/1`. */
export type FormulaPath = readonly number[];
export const formulaPointer = (path: FormulaPath): string =>
  jsonPointer(path.flatMap((index) => ["args", index]));

export function formulaProblem(
  path: FormulaPath,
  reason: FormulaProblemReason,
  params: FormulaProblem["params"] = {},
): FormulaProblem {
  return { path: formulaPointer(path), reason, params };
}

export const isCall = (node: FormulaNode): node is FormulaCallNode => node.kind === "call";

/** How many nodes it has. */
export function countNodes(node: FormulaNode): number {
  return isCall(node) ? node.args.reduce((sum, arg) => sum + countNodes(arg), 1) : 1;
}

/** How many letters a text has: code points, not JavaScript units. An emoji is one. */
export function letterCount(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}
