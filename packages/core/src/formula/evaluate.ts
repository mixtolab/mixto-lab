/**
 * The computation of a formula on the server (ADR 0228, points 3 to 5). `compileFormula` turns it
 * once into a function and that function is called per row or per group.
 *
 * It does not know where the data comes from: the caller says how each leaf is read (a column, a
 * summary already done by the source, a `TOTAL`). It is pure and also runs in the browser.
 */
import { AppError } from "../errors";
import {
  FORMULA_FUNCTIONS,
  type FormulaSettings,
  type FormulaType,
  type FormulaValue,
} from "./catalog";
import type { FormulaKind } from "./check";
import type { FormulaNode } from "./nodes";
import {
  decimalValue,
  exactOf,
  exactOfFloat,
  finite,
  integerValue,
  isExact,
  toFloat,
} from "./numbers";

export interface FormulaCalculation<Input> {
  /**
   * How a node that is not computed here is read, or `null` if it is not a leaf. It is asked of
   * every node except written values. A leaf without a reader is a failure of the caller.
   */
  readonly leaf: (node: FormulaNode) => ((input: Input) => FormulaValue) | null;
  /** What `checkFormula` delivered on this same formula: the type of each node. */
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly settings: FormulaSettings;
  /**
   * A per-row division gives an approximate, as in every source: both sides are turned into
   * approximates and divided, and that way it gives the same up to the last digit. Between totals it
   * stays exact to the end.
   */
  readonly division: "float" | "exact";
}

const wrongValue = (type: FormulaType) =>
  // It does not carry the value: it is customer data.
  new AppError("internal", `A value in the formula does not match its type (${type})`);

/**
 * The function that computes the formula, already checked with `checkFormula`. It cannot be called
 * inside itself: it keeps the current row.
 */
export function compileFormula<Input>(
  formula: FormulaNode,
  calculation: FormulaCalculation<Input>,
): (input: Input) => FormulaValue {
  let current: { readonly input: Input } | null = null;
  const repeated = repeatedNodes(formula);
  const built = new Map<FormulaNode, () => FormulaValue>();

  /**
   * A node that appears in several parts is computed once per row: the notice of the empties repeats.
   */
  const build = (node: FormulaNode): (() => FormulaValue) => {
    if (!repeated.has(node)) return buildOne(node);
    const before = built.get(node);
    if (before) return before;
    const calculateOne = buildOne(node);
    let last: { readonly row: object | null; readonly value: FormulaValue } | null = null;
    const once = () => {
      if (last === null || last.row !== current) last = { row: current, value: calculateOne() };
      return last.value;
    };
    built.set(node, once);
    return once;
  };
  const buildOne = (node: FormulaNode): (() => FormulaValue) => {
    if (node.kind === "value") {
      const value = typeof node.value === "boolean" ? node.value : readValue(node.value, node.type);
      return () => value;
    }
    const read = calculation.leaf(node);
    if (read) {
      return () => {
        if (current === null) throw wrongValue("json");
        return read(current.input);
      };
    }
    const fn = node.kind === "call" ? FORMULA_FUNCTIONS.get(node.fn) : undefined;
    if (node.kind !== "call" || fn?.use !== "scalar") {
      throw new AppError("internal", "A part of the formula has no value here");
    }
    const args = node.args.map(build);
    const { run } = fn;
    const { settings, kinds } = calculation;
    const [first] = node.args;
    // A function without arguments compares nothing.
    const type = first ? kinds.get(first)?.type : "json";
    if (type === undefined) {
      throw new AppError("internal", "The formula was not checked before calculating it");
    }
    if (calculation.division === "exact" || kinds.get(node)?.type !== "float") {
      return () => run(args, settings, type);
    }
    // Per row, the type of each step is fixed, as in a source: an `IF` with an approximate path
    // always delivers an approximate, whichever path it takes.
    const operands = fn.id === "divide" ? args.map(asFloat) : args;
    return asFloat(() => run(operands, settings, type));
  };

  const calculate = build(formula);
  return (input) => {
    current = { input };
    try {
      return calculate();
    } finally {
      current = null;
    }
  };
}

const asFloat = (calculate: () => FormulaValue) => (): FormulaValue => {
  const value = calculate();
  return typeof value === "object" && value !== null ? toFloat(value) : value;
};

/** The operations and columns that are the same object in more than one place of the formula. */
function repeatedNodes(formula: FormulaNode): ReadonlySet<FormulaNode> {
  const seen = new Set<FormulaNode>();
  const repeated = new Set<FormulaNode>();
  const visit = (node: FormulaNode): void => {
    if (node.kind === "value") return;
    if (seen.has(node)) {
      repeated.add(node);
      return;
    }
    seen.add(node);
    if (node.kind === "call") node.args.forEach(visit);
  };
  visit(formula);
  return repeated;
}

/** A value as it travels (`packages/connectors`, `values.ts`), to compute with it. */
export function readValue(value: unknown, type: FormulaType): FormulaValue {
  if (value === null) return null;
  switch (type) {
    case "integer":
    case "decimal": {
      const exact = exactOf(value);
      if (exact === null || (type === "integer" && exact.scale > 0)) throw wrongValue(type);
      return exact;
    }
    case "float":
      if (typeof value !== "number") throw wrongValue(type);
      return finite(value);
    case "boolean":
      if (typeof value !== "boolean") throw wrongValue(type);
      return value;
    case "json":
      // Of a JSON a formula only looks at whether it is empty.
      return "";
    default:
      if (typeof value !== "string") throw wrongValue(type);
      return value;
  }
}

/**
 * What was computed, as it travels, with the type that the check gave. Here it is rounded, only
 * once.
 */
export function writeValue(
  value: FormulaValue,
  type: FormulaType,
): string | number | boolean | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (type === "float") return toFloat(value);
  const exact = isExact(value) ? value : exactOfFloat(value);
  return type === "integer" ? integerValue(exact) : decimalValue(exact);
}
