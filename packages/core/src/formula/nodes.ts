/**
 * La estructura de una fórmula (ADR 0228): lo que se guarda. El texto que escribe una persona se
 * lee a esta estructura y se vuelve a armar desde ella; nunca se guarda ni se ejecuta.
 *
 * Aquí van los nodos y los topes de tamaño; el esquema está en `schema.ts`. Qué funciones existen y
 * qué tipos admiten está en `catalog.ts`; que las columnas y medidas existan lo revisa `check.ts`.
 */
import type { DocumentProblem } from "../documents-problems";
import { jsonPointer } from "../documents-problems";

/**
 * Topes de una fórmula (ADR 0228, punto 1). El de letras se mira en lo que escribe `printFormula`:
 * así vale igual para lo escrito a mano y para la estructura que llega por la API. El de niveles es
 * la altura de la estructura; un paréntesis no es un nivel.
 */
export const FORMULA_MAX_TEXT = 4_000;
export const FORMULA_MAX_NODES = 500;
export const FORMULA_MAX_DEPTH = 100;
/** Una medida puede usar otras: hasta estos niveles, y hasta estos nodos ya desplegada. */
export const FORMULA_MAX_MEASURE_DEPTH = 10;
export const FORMULA_MAX_EXPANDED_NODES = 2_000;

/** El nombre de una variable de página (ADR 0151). */
export const FORMULA_VARIABLE_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

export const FORMULA_LITERAL_TYPES = ["integer", "decimal", "text", "boolean"] as const;

export type FormulaValueNode =
  | {
      readonly kind: "value";
      readonly type: "integer" | "decimal" | "text";
      readonly value: string;
    }
  | { readonly kind: "value"; readonly type: "boolean"; readonly value: boolean };

export interface FormulaColumnNode {
  readonly kind: "column";
  /** La tabla del modelo. En un dataset o un widget no va. */
  readonly table?: string | undefined;
  readonly name: string;
}
export interface FormulaMeasureNode {
  readonly kind: "measure";
  readonly name: string;
}
/** Una tabla entera: solo sirve para contar sus filas. */
export interface FormulaTableNode {
  readonly kind: "table";
  readonly name: string;
}
export interface FormulaVariableNode {
  readonly kind: "variable";
  readonly name: string;
}
export interface FormulaCallNode {
  readonly kind: "call";
  readonly fn: string;
  readonly args: readonly FormulaNode[];
}
export type FormulaNode =
  | FormulaValueNode
  | FormulaColumnNode
  | FormulaMeasureNode
  | FormulaTableNode
  | FormulaVariableNode
  | FormulaCallNode;

/**
 * Si algo recibido cabe en los topes, mirado sin recursión: una estructura de cien mil niveles se
 * rechaza aquí y no agota la pila del que la lee después.
 */
export function fitsFormulaLimits(value: unknown): boolean {
  const pending: { readonly value: unknown; readonly depth: number }[] = [{ value, depth: 1 }];
  let nodes = 0;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    nodes += 1;
    if (nodes > FORMULA_MAX_NODES || next.depth > FORMULA_MAX_DEPTH) return false;
    const args = (next.value as { readonly args?: unknown } | null)?.args;
    if (!Array.isArray(args)) continue;
    if (args.length > FORMULA_MAX_NODES) return false;
    for (const arg of args) pending.push({ value: arg, depth: next.depth + 1 });
  }
  return true;
}

// ── Problemas ──────────────────────────────────────────────────────────────────────────

export const FORMULA_PROBLEM_REASONS = [
  /** El texto no se entiende. `params.at`: dónde; `params.expected`: qué se esperaba. */
  "syntax",
  /** Pasa un tope. `params.maximum` y `params.what`. */
  "too_large",
  "unknown_function",
  /** `params.minimum` y `params.maximum`; `null` es sin tope. */
  "wrong_arguments",
  /** `params.expected` y `params.actual`. */
  "wrong_type",
  /** Tiene que ser un valor fijo: los decimales de `ROUND`, la parte de una fecha. */
  "not_constant",
  /** Un valor fijo que no está entre los que valen. `params.allowed`. */
  "not_allowed",
  "unknown_name",
  "ambiguous_field",
  /** Mezcla un valor por fila con uno por grupo. */
  "mixed_levels",
  /**
   * Junta monedas o unidades distintas, o multiplica un monto por otro. `params.name`: la función;
   * `params.expected` y `params.actual`: en qué está cada una; `params.expectedPer` y `params.actualPer`:
   * por qué, si es el resultado de una división. `null` si no lo dice.
   */
  "mixed_units",
  /** Un resumen dentro de otro. */
  "nested_summary",
  /** El nivel no es el que se pide ahí. `params.expected` y `params.actual`. */
  "wrong_level",
  /** Una medida se usa a sí misma. `params.path`: por dónde. */
  "cycle",
] as const;
export type FormulaProblemReason = (typeof FORMULA_PROBLEM_REASONS)[number];
export type FormulaProblem = DocumentProblem<FormulaProblemReason>;

/** La ruta de un nodo dentro de la fórmula: la de sus argumentos, `/args/0/args/1`. */
export type FormulaPath = readonly number[];
export const formulaPointer = (path: FormulaPath): string =>
  jsonPointer(path.flatMap((index) => ["args", index]));

export function formulaProblem(
  path: FormulaPath,
  reason: FormulaProblemReason,
  params: FormulaProblem["params"] = {},
): FormulaProblem {
  return { path: formulaPointer(path), reason, params };
}

export const isCall = (node: FormulaNode): node is FormulaCallNode => node.kind === "call";

/** Cuántos nodos tiene. */
export function countNodes(node: FormulaNode): number {
  return isCall(node) ? node.args.reduce((sum, arg) => sum + countNodes(arg), 1) : 1;
}

/** Cuántas letras tiene un texto: puntos de código, no unidades de JavaScript. Un emoji es una. */
export function letterCount(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}
