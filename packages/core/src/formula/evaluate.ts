/**
 * El cálculo de una fórmula en el servidor (ADR 0228, puntos 3 a 5). `compileFormula` la convierte
 * una vez en una función y esa función se llama por fila o por grupo.
 *
 * No sabe de dónde salen los datos: quien llama dice cómo se lee cada hoja (una columna, un resumen
 * ya hecho por la fuente, un `TOTAL`). Es puro y corre también en el navegador.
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
   * Cómo se lee un nodo que no se calcula aquí, o `null` si no es una hoja. Se pregunta por todo
   * nodo menos los valores escritos. Una hoja sin lector es una falla de quien llama.
   */
  readonly leaf: (node: FormulaNode) => ((input: Input) => FormulaValue) | null;
  /** Lo que entregó `checkFormula` sobre esta misma fórmula: el tipo de cada nodo. */
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly settings: FormulaSettings;
  /**
   * Una división por fila da un aproximado, como en toda fuente: los dos lados se pasan a aproximado
   * y se dividen, y así da lo mismo hasta la última cifra. Entre totales sigue exacta hasta el final.
   */
  readonly division: "float" | "exact";
}

const wrongValue = (type: FormulaType) =>
  // No lleva el valor: es un dato del cliente.
  new AppError("internal", `A value in the formula does not match its type (${type})`);

/**
 * La función que calcula la fórmula, ya revisada con `checkFormula`. No sirve para llamarla dentro
 * de sí misma: guarda la fila en curso.
 */
export function compileFormula<Input>(
  formula: FormulaNode,
  calculation: FormulaCalculation<Input>,
): (input: Input) => FormulaValue {
  let current: { readonly input: Input } | null = null;
  const repeated = repeatedNodes(formula);
  const built = new Map<FormulaNode, () => FormulaValue>();

  /** Un nodo que está en varias partes se calcula una vez por fila: el aviso de los vacíos repite. */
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
    // Una función sin argumentos no compara nada.
    const type = first ? kinds.get(first)?.type : "json";
    if (type === undefined) {
      throw new AppError("internal", "The formula was not checked before calculating it");
    }
    if (calculation.division === "exact" || kinds.get(node)?.type !== "float") {
      return () => run(args, settings, type);
    }
    // Por fila, el tipo de cada paso es fijo, como en una fuente: un `IF` con un camino aproximado
    // entrega siempre un aproximado, tome el que tome.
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

/** Las operaciones y columnas que son el mismo objeto en más de un lugar de la fórmula. */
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

/** Un valor como viaja (`packages/connectors`, `values.ts`), para calcular con él. */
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
      // De un JSON una fórmula solo mira si está vacío.
      return "";
    default:
      if (typeof value !== "string") throw wrongValue(type);
      return value;
  }
}

/** Lo calculado, como viaja, con el tipo que dio la revisión. Aquí se redondea, una sola vez. */
export function writeValue(
  value: FormulaValue,
  type: FormulaType,
): string | number | boolean | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (type === "float") return toFloat(value);
  const exact = isExact(value) ? value : exactOfFloat(value);
  return type === "integer" ? integerValue(exact) : decimalValue(exact);
}
