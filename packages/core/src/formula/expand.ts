/**
 * Expanding a formula: putting in the place of each measure, or of each calculated column, the
 * formula that defines it (ADR 0228, point 1). The size is computed before building anything: ten
 * short measures named several times would give millions of nodes.
 */
import { FORMULA_FUNCTIONS, isCut } from "./catalog";
import { type FormulaNames, namesIn } from "./names";
import {
  FORMULA_MAX_DEPTH,
  FORMULA_MAX_EXPANDED_NODES,
  FORMULA_MAX_MEASURE_DEPTH,
  type FormulaNode,
  type FormulaPath,
  type FormulaProblem,
  formulaProblem,
} from "./nodes";

export interface FormulaDefinition {
  /** Tells one definition apart from another: two tables can have a column with the same name. */
  readonly key: string;
  /** The name to show in a problem. */
  readonly name: string;
  readonly formula: FormulaNode;
}
export type ExpandedFormula =
  | {
      readonly ok: true;
      readonly formula: FormulaNode;
      /**
       * Everything it uses, to decide access. A cut by a calculated column goes here with the
       * columns of its definition, which do not appear in the formula.
       */
      readonly names: FormulaNames;
    }
  | { readonly ok: false; readonly problem: FormulaProblem };

interface Expanded {
  readonly node: FormulaNode;
  readonly nodes: number;
  readonly height: number;
  /** How many definitions there are one inside another. */
  readonly nesting: number;
}
class ExpandError extends Error {
  constructor(readonly problem: FormulaProblem) {
    super(problem.reason);
  }
}

/**
 * `definition` gives the formula of a measure or column, or `null` if it is not expanded.
 *
 * A `TOTAL` cut is not replaced: `TOTAL([venta], [tramo])` names the `tramo` column the answer is cut
 * by, it does not ask for its value. Its definition is walked all the same, in case it has a cycle and
 * for the columns it uses.
 */
export function expandFormula(
  formula: FormulaNode,
  definition: (node: FormulaNode) => FormulaDefinition | null,
): ExpandedFormula {
  const done = new Map<string, Expanded>();
  /** The ones that are open, in order: if one appears again, there is a cycle. */
  const open = new Map<string, string>();
  /** The definitions of the calculated columns that are a cut. */
  const cuts = new Map<string, FormulaNode>();

  /** `path` is always a place in the starting formula, which is the one someone is editing. */
  const visit = (node: FormulaNode, path: FormulaPath): Expanded => {
    const defined = node.kind === "value" ? null : definition(node);
    if (defined) return define(defined, path);
    if (node.kind !== "call") return { node, nodes: 1, height: 1, nesting: 0 };
    const fn = FORMULA_FUNCTIONS.get(node.fn);
    let [nodes, height, nesting] = [1, 1, 0];
    const args = node.args.map((arg, i) => {
      const at = open.size === 0 ? [...path, i] : path;
      const isName = fn !== undefined && isCut(fn, i) && arg.kind === "column";
      const inside = isName ? cut(arg, at) : visit(arg, at);
      nodes += inside.nodes;
      height = Math.max(height, inside.height + 1);
      nesting = Math.max(nesting, inside.nesting);
      limit(nodes, FORMULA_MAX_EXPANDED_NODES, "nodes", path);
      limit(height, FORMULA_MAX_DEPTH, "depth", path);
      return inside.node;
    });
    return { node: { ...node, args }, nodes, height, nesting };
  };
  const cut = (node: FormulaNode, path: FormulaPath): Expanded => {
    const defined = definition(node);
    if (!defined) return { node, nodes: 1, height: 1, nesting: 0 };
    const inside = define(defined, path);
    cuts.set(defined.key, inside.node);
    return { node, nodes: 1, height: 1, nesting: inside.nesting };
  };
  const define = ({ key, name, formula: inside }: FormulaDefinition, path: FormulaPath) => {
    if (open.has(key)) {
      const names = [...open.values(), name];
      throw new ExpandError(
        formulaProblem(path, "cycle", { path: names.slice([...open.keys()].indexOf(key)) }),
      );
    }
    let result = done.get(key);
    if (!result) {
      limit(open.size + 1, FORMULA_MAX_MEASURE_DEPTH, "measures", path);
      open.set(key, name);
      result = visit(inside, path);
      open.delete(key);
      result = { ...result, nesting: result.nesting + 1 };
      done.set(key, result);
    }
    // One already expanded may have come in through a shorter path than this one.
    limit(result.nesting, FORMULA_MAX_MEASURE_DEPTH, "measures", path);
    return result;
  };
  const limit = (value: number, maximum: number, what: string, path: FormulaPath) => {
    if (value > maximum) {
      throw new ExpandError(formulaProblem(path, "too_large", { what, maximum }));
    }
  };

  try {
    const expanded = visit(formula, []).node;
    const names = namesIn(expanded, ...cuts.values());
    return {
      ok: true,
      formula: expanded,
      names: { ...names, columns: names.columns.filter((column) => definition(column) === null) },
    };
  } catch (error) {
    if (!(error instanceof ExpandError)) throw error;
    return { ok: false, problem: error.problem };
  }
}
