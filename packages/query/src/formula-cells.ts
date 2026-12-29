/**
 * The final calculation of a formula, row by row of the response (ADR 0228, point 3): it is used by the
 * measures of a model and the fields of a widget. Where each total comes from is known by the caller.
 */
import { AppError } from "@mixto/core";
import {
  compileFinal,
  type FormulaCallNode,
  type FormulaColumnNode,
  type FormulaKind,
  type FormulaNode,
  type FormulaPlan,
  type FormulaSettings,
  type FormulaSummaryReader,
  type FormulaValue,
  printFormula,
  runningTotal,
} from "@mixto/core/formula";

/** What the formula gives in a row of the response. */
export interface FormulaCell {
  readonly value: FormulaValue;
  /** Whether the calculation between totals was missing one part and not another. */
  readonly missing: boolean;
}

export interface FormulaCellsInput {
  readonly formula: FormulaNode;
  /** When to warn (`emptyOperands`), or `null` if never. */
  readonly flag: FormulaNode | null;
  readonly plan: FormulaPlan;
  readonly cuts: readonly FormulaColumnNode[];
  /** Of the formula and of the warning. */
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly settings: FormulaSettings;
  readonly variable?: ((name: string) => FormulaValue) | undefined;
}

/**
 * Starts the calculation of a column. It is called once per row and in the order of the response:
 * the running ones start empty and add what they are given.
 */
export function startFormulaCells({
  formula,
  flag,
  plan,
  cuts,
  kinds,
  settings,
  variable,
}: FormulaCellsInput): (read: FormulaSummaryReader) => FormulaCell {
  /** The running ones, from the inside out: one can add another. */
  const sums = new Map<string, { step: (read: FormulaSummaryReader) => void; so: FormulaValue }>();
  const compile = (node: FormulaNode) => {
    const running = (at: FormulaCallNode) => {
      const key = printFormula(at);
      const known = sums.get(key);
      if (known !== undefined) return () => known.so;
      const [first] = at.args;
      if (first === undefined) {
        throw new AppError("internal", "The formula was not checked before calculating it");
      }
      const inner = compile(first);
      const add = runningTotal();
      const sum = {
        so: null as FormulaValue,
        step: (read: FormulaSummaryReader) => {
          sum.so = add(inner(read));
        },
      };
      sums.set(key, sum);
      return () => sum.so;
    };
    return compileFinal(node, {
      plan,
      cuts,
      kinds,
      settings,
      running,
      ...(variable ? { variable } : {}),
    });
  };
  const value = compile(formula);
  const missing = flag === null ? null : compile(flag);
  return (read) => {
    for (const { step } of sums.values()) step(read);
    return { value: value(read), missing: missing !== null && missing(read) === true };
  };
}
