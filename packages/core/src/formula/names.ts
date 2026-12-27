/**
 * Lo que una fórmula nombra. De aquí sale su clase de acceso, que es la más estricta de las
 * columnas que usa, también en sus condiciones (ADR 0228, punto 10): los que hay que mirar son los
 * que entrega `expandFormula`, con las medidas y columnas calculadas de por medio.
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

/** Cada nombre una sola vez, en el orden en que aparece. */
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
