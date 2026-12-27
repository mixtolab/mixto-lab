/**
 * Separar las fórmulas de una pregunta en los resúmenes que hace la fuente y la cuenta final, que la
 * hace siempre el servidor (ADR 0228, punto 3): `(SUM(a) - SUM(b)) / SUM(a)` pide dos sumas por grupo.
 *
 * Un resumen se pide una vez por cada agrupación donde hace falta, aunque se nombre veinte. Hay tres
 * clases de agrupación: la de la pregunta; la misma en el período de comparación (`COMPARED`, `CHANGE`);
 * y la de cada `TOTAL`, que conserva solo los cortes que nombra.
 *
 * Trabaja sobre fórmulas revisadas y ya desplegadas. Una medida que quede sin desplegar es un total que
 * calcula otro (en un modelo, una medida que junta una columna): se pide entera, igual que un resumen.
 */
import { AppError } from "../errors";
import { FORMULA_FUNCTIONS, type FormulaSettings, type FormulaValue } from "./catalog";
import type { FormulaKind } from "./check";
import { compileFormula } from "./evaluate";
import type { FormulaCallNode, FormulaColumnNode, FormulaMeasureNode, FormulaNode } from "./nodes";
import { printFormula } from "./print";

/** Los topes de una pregunta, con todas sus fórmulas juntas. */
export const FORMULA_MAX_SUMMARIES = 100;
export const FORMULA_MAX_TOTAL_GROUPINGS = 10;

export interface FormulaGrouping {
  /** Los cortes de la pregunta que conserva, por su posición y en orden. */
  readonly cuts: readonly number[];
  /** En el período de comparación, y no en el de la pregunta. */
  readonly compared: boolean;
  /** Los que hay que pedir ahí, cada uno una vez. */
  readonly summaries: readonly FormulaCallNode[];
  /** Las medidas que calcula otro, cada una una vez. */
  readonly measures: readonly FormulaMeasureNode[];
}
export interface FormulaPlan {
  /** Solo las que hacen falta. */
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
 * Dónde se calcula lo de adentro de una función de contexto. Un corte que nombra `TOTAL` y la pregunta
 * no tiene no cambia nada: ahí la respuesta ya no distingue por esa columna.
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

/** `cuts`: por qué está cortada la pregunta. */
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
 * Lo que dio un resumen para la fila en curso: `grouping` y `summary` son posiciones del plan, con las
 * medidas después de los resúmenes. Un `AVERAGE` llega dividido exacto, desde su suma y su cuenta.
 */
export type FormulaSummaryReader = (grouping: number, summary: number) => FormulaValue;

export interface FormulaFinalOptions {
  readonly plan: FormulaPlan;
  readonly cuts: readonly FormulaColumnNode[];
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly settings: FormulaSettings;
  readonly variable?: (name: string) => FormulaValue;
  /** El acumulado hasta la fila en curso. Lo lleva quien tiene las filas de la respuesta. */
  readonly running?: (node: FormulaCallNode) => () => FormulaValue;
}

/** La cuenta final de una fórmula del plan. Las divisiones van exactas hasta el final. */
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
          // La cuenta del ADR 0162: vacía si la comparación es cero o falta uno de los dos.
          return run("divide", run("subtract", here(read), before), run("abs", before));
        };
      },
    });
  return compile(formula, { cuts: cuts.map((_, at) => at), compared: false });
}
