/**
 * La cuenta final de una fórmula, fila por fila de la respuesta (ADR 0228, punto 3): la usan las medidas de un
 * modelo y los campos de un widget. De dónde sale cada total lo sabe quien llama.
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

/** Lo que da la fórmula en una fila de la respuesta. */
export interface FormulaCell {
  readonly value: FormulaValue;
  /** Si a la cuenta entre totales le faltaba una parte y otra no. */
  readonly missing: boolean;
}

export interface FormulaCellsInput {
  readonly formula: FormulaNode;
  /** Cuándo avisar (`emptyOperands`), o `null` si nunca. */
  readonly flag: FormulaNode | null;
  readonly plan: FormulaPlan;
  readonly cuts: readonly FormulaColumnNode[];
  /** De la fórmula y del aviso. */
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly settings: FormulaSettings;
  readonly variable?: ((name: string) => FormulaValue) | undefined;
}

/**
 * Empieza la cuenta de una columna. Se llama una vez por fila y en el orden de la respuesta: los
 * acumulados parten vacíos y suman lo que se les va dando.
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
  /** Los acumulados, de adentro hacia afuera: uno puede sumar a otro. */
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
