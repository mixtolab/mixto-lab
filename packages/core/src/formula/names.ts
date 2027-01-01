/**
 * What a formula names. Its access class comes from here, which is the strictest of the columns it
 * uses, also in its conditions (ADR 0228, point 10): the ones to look at are those that
 * `expandFormula` delivers, with measures and calculated columns in between.
 */
import type {
  FormulaColumnNode,
  FormulaMeasureNode,
  FormulaNode,
  FormulaTableNode,
  FormulaVariableNode,
} from "./nodes";

export interface FormulaNames {
  readonly columns: readonly FormulaColumnNode[];
  readonly measures: readonly FormulaMeasureNode[];
  readonly tables: readonly FormulaTableNode[];
  readonly variables: readonly FormulaVariableNode[];
}

/** The formula with each measure it names called what that answers; the rest stays as it was. */
export function withMeasureNames(
  formula: FormulaNode,
  nameOf: (name: string) => string,
): FormulaNode {
  if (formula.kind === "measure") return { ...formula, name: nameOf(formula.name) };
  if (formula.kind !== "call") return formula;
  return { ...formula, args: formula.args.map((arg) => withMeasureNames(arg, nameOf)) };
}

/** Each name only once, in the order it appears. */
export function namesIn(...formulas: readonly FormulaNode[]): FormulaNames {
  const columns = new Map<string, FormulaColumnNode>();
  const measures = new Map<string, FormulaMeasureNode>();
  const tables = new Map<string, FormulaTableNode>();
  const variables = new Map<string, FormulaVariableNode>();
  const visit = (node: FormulaNode): void => {
    switch (node.kind) {
      case "column": {
        const key = JSON.stringify([node.table ?? null, node.name]);
        if (!columns.has(key)) columns.set(key, node);
        break;
      }
      case "measure":
        if (!measures.has(node.name)) measures.set(node.name, node);
        break;
      case "table":
        if (!tables.has(node.name)) tables.set(node.name, node);
        break;
      case "variable":
        if (!variables.has(node.name)) variables.set(node.name, node);
        break;
      case "call":
        node.args.forEach(visit);
        break;
      case "value":
        break;
    }
  };
  formulas.forEach(visit);
  return {
    columns: [...columns.values()],
    measures: [...measures.values()],
    tables: [...tables.values()],
    variables: [...variables.values()],
  };
}
