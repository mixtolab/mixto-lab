/**
 * What is worth saying of a calculated column over the rows that were read: how many were left empty and why, and how
 * many are under zero.
 */
import type { DatasetColumnType } from "@mixto/core";
import {
  type CalculationSettings,
  checkOver,
  compileFormula,
  type FormulaNode,
  type FormulaValue,
  formulaSettingsOf,
  readValue,
} from "@mixto/core/formula";
import { type Cells, cellsOf, type TableRows } from "@/lib/dataset-table/table-rows";

/** Why a row has no value. */
export type EmptyReason =
  /** A column it uses brings nothing there. */
  | { readonly is: "column"; readonly name: string }
  /** It is divided by something that is zero there. */
  | { readonly is: "zero"; readonly name: string | null }
  /** No condition holds, and nothing was said for that. */
  | { readonly is: "unmatched" }
  | { readonly is: "other" };

export interface ColumnFacts {
  readonly rows: number;
  /** The place of each row without a value. */
  readonly empty: Uint32Array;
  /** How many numbers are under zero. */
  readonly below: number;
  /** Why most of the empty ones are so; `all`: it is the only reason. */
  readonly why: { readonly reason: EmptyReason; readonly all: boolean } | null;
}

const OTHER: EmptyReason = { is: "other" };
const UNMATCHED: EmptyReason = { is: "unmatched" };

const isNumber = (type: DatasetColumnType) => ["integer", "decimal", "float"].includes(type);
/** How many rows are looked at before the screen can have its turn. */
const STRETCH = 256;

/** Looks at every row, leaving a place to stop after each stretch: there can be a hundred thousand. */
export function* lookForFacts(
  table: TableRows,
  at: number,
  formula: FormulaNode,
  settings: CalculationSettings,
): Generator<void, ColumnFacts> {
  const cells = cellsOf(table, at);
  const numeric = isNumber(table.columns[at]?.type ?? "text");
  const rows = table.rows.length;
  const empty = new Uint32Array(rows);
  let left = 0;
  let below = 0;
  const counts = new Map<EmptyReason, number>();
  const why = whyEmpty(table, formula, settings);
  for (let row = 0; row < rows; row += 1) {
    if (row % STRETCH === STRETCH - 1) yield;
    const value = cells(row);
    if (value !== null && value !== undefined) {
      if (numeric && Number(value) < 0) below += 1;
      continue;
    }
    empty[left] = row;
    left += 1;
    const reason = why(row);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  // The same column may be in two places of the formula: it is one reason.
  const reasons = new Map<string, { reason: EmptyReason; count: number }>();
  for (const [reason, count] of counts) {
    const key = JSON.stringify(reason);
    reasons.set(key, { reason, count: count + (reasons.get(key)?.count ?? 0) });
  }
  const [most] = [...reasons.values()].sort((a, b) => b.count - a.count);
  return {
    rows,
    empty: empty.subarray(0, left),
    below,
    why: most === undefined ? null : { reason: most.reason, all: reasons.size === 1 },
  };
}

/**
 * Follows the formula down to what left a row without a value, by the same path its calculation takes. The calculated
 * columns it names are left as they are called: that is what whoever reads it knows.
 */
function whyEmpty(
  table: TableRows,
  formula: FormulaNode,
  settings: CalculationSettings,
): (row: number) => EmptyReason {
  const places = new Map<string, { cells: Cells; type: DatasetColumnType }>();
  table.columns.forEach(({ name, type }, at) => {
    places.set(name, { cells: cellsOf(table, at), type });
  });
  const checked = checkOver(formula, (name) => places.get(name)?.type ?? null);
  if (!checked.ok) return () => OTHER;
  const values = formulaSettingsOf(settings);
  const compiled = new Map<FormulaNode, (row: number) => FormulaValue>();
  const workedOut = (node: FormulaNode, row: number): FormulaValue => {
    let calculate = compiled.get(node);
    if (calculate === undefined) {
      calculate = compileFormula<number>(node, {
        kinds: checked.kinds,
        settings: values,
        division: "float",
        leaf: (leaf) => {
          if (leaf.kind !== "column") return null;
          const place = places.get(leaf.name);
          return place === undefined
            ? () => null
            : (input) => readValue(place.cells(input) ?? null, place.type);
        },
      });
      compiled.set(node, calculate);
    }
    return calculate(row);
  };
  /** One for each place of the formula: a hundred thousand rows share it. */
  const said = new Map<FormulaNode, EmptyReason>();
  const reason = (node: FormulaNode, of: () => EmptyReason): EmptyReason => {
    const known = said.get(node) ?? of();
    said.set(node, known);
    return known;
  };
  const follow = (node: FormulaNode, row: number): EmptyReason => {
    if (node.kind === "column") return reason(node, () => ({ is: "column", name: node.name }));
    if (node.kind !== "call") return OTHER;
    const { fn, args } = node;
    if (fn === "if" || fn === "case") {
      // Pairs of a condition and its value, and what is left over at the end is for none of them.
      for (let at = 0; at + 1 < args.length; at += 2) {
        const [condition, value] = [args[at], args[at + 1]];
        if (condition === undefined || value === undefined) break;
        if (workedOut(condition, row) === true) return follow(value, row);
      }
      const rest = args.length % 2 === 1 ? args.at(-1) : undefined;
      if (rest !== undefined) return follow(rest, row);
      // A condition over nothing is not met either: what is missing is the value.
      const unknown = args.find((one, at) => at % 2 === 0 && workedOut(one, row) === null);
      return unknown === undefined ? UNMATCHED : follow(unknown, row);
    }
    if (fn === "ifempty") {
      const last = args.at(-1);
      return last === undefined ? OTHER : follow(last, row);
    }
    const missing = args.find((one) => workedOut(one, row) === null);
    if (missing !== undefined) return follow(missing, row);
    const below = fn === "divide" ? args[1] : undefined;
    if (below === undefined) return OTHER;
    return reason(node, () => ({ is: "zero", name: below.kind === "column" ? below.name : null }));
  };
  return (row) => follow(formula, row);
}
