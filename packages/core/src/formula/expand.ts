/**
 * Desplegar una fórmula: poner en el lugar de cada medida, o de cada columna calculada, la fórmula
 * que la define (ADR 0228, punto 1). El tamaño se calcula antes de armar nada: diez medidas cortas
 * que se nombran varias veces darían millones de nodos.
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
  /** Distingue una definición de otra: dos tablas pueden tener una columna con el mismo nombre. */
  readonly key: string;
  /** El nombre para mostrar en un problema. */
  readonly name: string;
  readonly formula: FormulaNode;
}
export type ExpandedFormula =
  | {
      readonly ok: true;
      readonly formula: FormulaNode;
      /**
       * Todo lo que usa, para decidir el acceso. Un corte por una columna calculada va aquí con las
       * columnas de su definición, que en la fórmula no aparecen.
       */
      readonly names: FormulaNames;
    }
  | { readonly ok: false; readonly problem: FormulaProblem };

interface Expanded {
  readonly node: FormulaNode;
  readonly nodes: number;
  readonly height: number;
  /** Cuántas definiciones hay una dentro de otra. */
  readonly nesting: number;
}
class ExpandError extends Error {
  constructor(readonly problem: FormulaProblem) {
    super(problem.reason);
  }
}

/**
 * `definition` da la fórmula de una medida o columna, o `null` si no se despliega.
 *
 * Un corte de `TOTAL` no se reemplaza: `TOTAL([venta], [tramo])` nombra la columna `tramo` por la que
 * está cortada la respuesta, no pide su valor. Su definición se recorre igual, por si tiene un ciclo y
 * por las columnas que usa.
 */
export function expandFormula(
  formula: FormulaNode,
  definition: (node: FormulaNode) => FormulaDefinition | null,
): ExpandedFormula {
  const done = new Map<string, Expanded>();
  /** Las que están abiertas, en orden: si una vuelve a aparecer, hay un ciclo. */
  const open = new Map<string, string>();
  /** Las definiciones de las columnas calculadas que son un corte. */
  const cuts = new Map<string, FormulaNode>();

  /** `path` es siempre un lugar de la fórmula de partida, que es la que alguien está editando. */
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
    // Una ya desplegada pudo entrar por un camino más corto que este.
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
