/**
 * Splitting the formulas of a question into the summaries that the source makes and the final
 * calculation, which the server always makes (ADR 0228, point 3): `(SUM(a) - SUM(b)) / SUM(a)` asks for
 * two sums per group.
 *
 * A summary is asked for once for each grouping where it is needed, even if it is named twenty times.
 * There are three kinds of grouping: that of the question; the same one in the comparison period
 * (`COMPARED`, `CHANGE`); and that of each `TOTAL`, which keeps only the cuts it names.
 *
 * It works on checked and already expanded formulas. A measure that remains unexpanded is a total
 * computed by someone else (in a model, a measure that puts together a column): it is asked for whole,
 * like a summary.
 */
import { AppError } from "../errors";
import { FORMULA_FUNCTIONS, type FormulaSettings, type FormulaValue } from "./catalog";
import type { FormulaKind } from "./check";
import { compileFormula } from "./evaluate";
import type { FormulaCallNode, FormulaColumnNode, FormulaMeasureNode, FormulaNode } from "./nodes";
import { printFormula } from "./print";

/** The caps of a question, with all its formulas together. */
export const FORMULA_MAX_SUMMARIES = 100;
export const FORMULA_MAX_TOTAL_GROUPINGS = 10;

export interface FormulaGrouping {
  /** The cuts of the question it keeps, by their position and in order. */
  readonly cuts: readonly number[];
  /** In the comparison period, and not in that of the question. */
  readonly compared: boolean;
  /** The ones that have to be asked for there, each one once. */
  readonly summaries: readonly FormulaCallNode[];
  /** The measures computed by someone else, each one once. */
  readonly measures: readonly FormulaMeasureNode[];
}
export interface FormulaPlan {
  /** Only the ones needed. */
  readonly groupings: readonly FormulaGrouping[];
}
export type PlannedFormulas =
  | { readonly ok: true; readonly plan: FormulaPlan }
  | {
      readonly ok: false;
      readonly reason: "too_large";
      readonly what: "summaries" | "groupings";
      readonly maximum: number;
    };

interface Place {
  readonly cuts: readonly number[];
  readonly compared: boolean;
}
const placeKey = ({ cuts, compared }: Place) => `${compared ? "c" : "p"}${cuts.join(",")}`;
const isSameColumn = (a: FormulaColumnNode, b: FormulaNode) =>
  b.kind === "column" && a.name === b.name && a.table === b.table;

/**
 * Where what is inside a context function is computed. A cut that names `TOTAL` and that the question
 * does not have changes nothing: there the answer no longer distinguishes by that column.
 */
function placeInside(
  node: FormulaCallNode,
  place: Place,
  cuts: readonly FormulaColumnNode[],
): Place {
  if (node.fn !== "total") return { ...place, compared: true };
  const kept = place.cuts.filter((at) => {
    const cut = cuts[at];
    return cut !== undefined && node.args.slice(1).some((arg) => isSameColumn(cut, arg));
  });
  return { ...place, cuts: kept };
}
const inside = (node: FormulaCallNode): FormulaNode => {
  const [first] = node.args;
  if (!first) throw new AppError("internal", "The formula was not checked before planning it");
  return first;
};

/** `cuts`: what the question is cut by. */
export function planFormulas(
  formulas: readonly FormulaNode[],
  cuts: readonly FormulaColumnNode[],
): PlannedFormulas {
  const own: Place = { cuts: cuts.map((_, at) => at), compared: false };
  const found = new Map<
    string,
    Place & {
      readonly summaries: Map<string, FormulaCallNode>;
      readonly measures: Map<string, FormulaMeasureNode>;
    }
  >();
  const at = (place: Place) => {
    const key = placeKey(place);
    const grouping = found.get(key) ?? { ...place, summaries: new Map(), measures: new Map() };
    found.set(key, grouping);
    return grouping;
  };

  const visit = (node: FormulaNode, place: Place): void => {
    if (node.kind === "measure") at(place).measures.set(node.name, node);
    if (node.kind !== "call") return;
    const use = FORMULA_FUNCTIONS.get(node.fn)?.use;
    if (use === "summary") {
      at(place).summaries.set(printFormula(node), node);
      return;
    }
    if (use !== "context" || node.fn === "running") {
      for (const arg of node.args) visit(arg, place);
      return;
    }
    if (node.fn === "change") visit(inside(node), place);
    visit(inside(node), placeInside(node, place, cuts));
  };
  for (const formula of formulas) visit(formula, own);

  const groupings = [...found.values()].map((one) => ({
    ...one,
    summaries: [...one.summaries.values()],
    measures: [...one.measures.values()],
  }));
  const tooLarge = (what: "summaries" | "groupings", maximum: number): PlannedFormulas => ({
    ok: false,
    reason: "too_large",
    what,
    maximum,
  });
  const all = groupings.reduce((sum, one) => sum + one.summaries.length + one.measures.length, 0);
  if (all > FORMULA_MAX_SUMMARIES) return tooLarge("summaries", FORMULA_MAX_SUMMARIES);
  const totals = groupings.filter((one) => one.cuts.length < cuts.length).length;
  if (totals > FORMULA_MAX_TOTAL_GROUPINGS) {
    return tooLarge("groupings", FORMULA_MAX_TOTAL_GROUPINGS);
  }
  return { ok: true, plan: { groupings } };
}

/**
 * What a summary gave for the current row: `grouping` and `summary` are positions in the plan, with
 * the measures after the summaries. An `AVERAGE` arrives divided exactly, from its sum and its count.
 */
export type FormulaSummaryReader = (grouping: number, summary: number) => FormulaValue;

export interface FormulaFinalOptions {
  readonly plan: FormulaPlan;
  readonly cuts: readonly FormulaColumnNode[];
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly settings: FormulaSettings;
  readonly variable?: (name: string) => FormulaValue;
  /** The running total up to the current row. Whoever has the rows of the answer keeps it. */
  readonly running?: (node: FormulaCallNode) => () => FormulaValue;
}

/** The final calculation of a formula of the plan. Divisions stay exact to the end. */
export function compileFinal(
  formula: FormulaNode,
  { plan, cuts, kinds, settings, variable, running }: FormulaFinalOptions,
): (read: FormulaSummaryReader) => FormulaValue {
  const positions = new Map(
    plan.groupings.map((grouping, at) => [
      placeKey(grouping),
      {
        at,
        summaries: new Map(grouping.summaries.map((node, i) => [printFormula(node), i])),
        measures: new Map(
          grouping.measures.map(({ name }, i) => [name, grouping.summaries.length + i]),
        ),
      },
    ]),
  );
  const run = (fn: string, ...values: FormulaValue[]): FormulaValue => {
    const found = FORMULA_FUNCTIONS.get(fn);
    if (found?.use !== "scalar") throw new AppError("internal", "Not a function of one row");
    return found.run(
      values.map((value) => () => value),
      settings,
      "decimal",
    );
  };

  const compile = (
    node: FormulaNode,
    place: Place,
  ): ((read: FormulaSummaryReader) => FormulaValue) =>
    compileFormula<FormulaSummaryReader>(node, {
      kinds,
      settings,
      division: "exact",
      leaf: (leaf) => {
        if (leaf.kind === "variable") {
          const value = variable?.(leaf.name) ?? null;
          return () => value;
        }
        if (leaf.kind !== "call" && leaf.kind !== "measure") return null;
        const use = leaf.kind === "call" ? FORMULA_FUNCTIONS.get(leaf.fn)?.use : undefined;
        if (leaf.kind === "measure" || use === "summary") {
          const grouping = positions.get(placeKey(place));
          const summary =
            leaf.kind === "measure"
              ? grouping?.measures.get(leaf.name)
              : grouping?.summaries.get(printFormula(leaf));
          if (grouping === undefined || summary === undefined) {
            throw new AppError("internal", "The formula is not part of this plan");
          }
          return (read) => read(grouping.at, summary);
        }
        if (use !== "context") return null;
        if (leaf.fn === "running") return running?.(leaf) ?? null;
        const there = compile(inside(leaf), placeInside(leaf, place, cuts));
        if (leaf.fn !== "change") return there;
        const here = compile(inside(leaf), place);
        return (read) => {
          const before = there(read);
          // The calculation of ADR 0162: empty if the comparison is zero or one of the two is
          // missing.
          return run("divide", run("subtract", here(read), before), run("abs", before));
        };
      },
    });
  return compile(formula, { cuts: cuts.map((_, at) => at), compared: false });
}
