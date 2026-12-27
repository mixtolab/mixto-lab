/**
 * Fórmulas al azar que pasan la revisión, para las pruebas: ida y vuelta del texto aquí, y después
 * la fuente contra el servidor en la conformidad de cada conector (ADR 0228, punto 9). Con la misma
 * semilla salen siempre las mismas. Los nombres son inventados.
 */
import {
  type ArgumentRule,
  FORMULA_FUNCTIONS,
  type FormulaFunction,
  type FormulaType,
} from "./catalog";
import { FORMULA_PERIODS } from "./dates";
import type { FormulaNode } from "./nodes";

/** Un generador con semilla: entrega un número entre 0 y 1. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface RandomFormulaOptions {
  readonly random: () => number;
  readonly columns: readonly { readonly name: string; readonly type: FormulaType }[];
  readonly depth: number;
  /** Deja fuera las funciones que quien prueba no cubre. */
  readonly allows?: (fn: FormulaFunction) => boolean;
}

const NUMBERS: readonly FormulaType[] = ["integer", "decimal", "float"];
const TEXTS = ["", " ", "a", "A", "ñandú", "Zeta ", 'con "comillas"', "x]y", "😀b"];

/**
 * Una fórmula por fila de uno de esos tipos. Un número puede salir de un tipo más chico que el
 * pedido: un aproximado no se escribe, y en su lugar va un decimal.
 */
export function randomRowFormula(
  types: readonly FormulaType[],
  options: RandomFormulaOptions,
): FormulaNode {
  const { random, columns, allows = () => true } = options;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(random() * items.length)];
    if (item === undefined) throw new Error("No hay de dónde elegir");
    return item;
  };
  const integer = (maximum: number): FormulaNode => ({
    kind: "value",
    type: "integer",
    value: String(Math.floor(random() * (maximum + 1))),
  });

  const literal = (type: FormulaType): FormulaNode => {
    switch (type) {
      case "text":
        return { kind: "value", type: "text", value: pick(TEXTS) };
      case "boolean":
        return { kind: "value", type: "boolean", value: random() < 0.5 };
      case "date":
        return {
          kind: "call",
          fn: "date",
          args: [
            { kind: "value", type: "integer", value: String(1990 + Math.floor(random() * 50)) },
            integer(12),
            integer(31),
          ],
        };
      case "integer":
        return integer(20);
      default:
        return {
          kind: "value",
          type: "decimal",
          value: `${Math.floor(random() * 50)}.${pick(["5", "05", "125", "10"])}`,
        };
    }
  };
  const leaf = (wanted: readonly FormulaType[]): FormulaNode => {
    const fitting = columns.filter((column) => wanted.includes(column.type));
    if (fitting.length > 0 && random() < 0.75) return { kind: "column", name: pick(fitting).name };
    const written = wanted.filter((type) => type !== "datetime" && type !== "time");
    return written.length > 0
      ? literal(pick(written))
      : { kind: "column", name: pick(fitting).name };
  };

  // Una hora no se escribe en una fórmula: sin una columna que la traiga, `HOUR` no va.
  const hasTime = columns.some((column) => column.type === "datetime");
  const scalars = [...FORMULA_FUNCTIONS.values()].filter(
    (fn) => fn.use === "scalar" && allows(fn) && (hasTime || !fn.args.includes("datetime")),
  );
  /** Qué tipos puede entregar una función. */
  const gives = (fn: FormulaFunction): readonly FormulaType[] => {
    if (fn.result === "sum") return NUMBERS;
    if (fn.result === "same" || fn.result === "average") return [];
    return [fn.result];
  };

  const build = (wanted: readonly FormulaType[], depth: number): FormulaNode => {
    if (depth <= 1 || random() < 0.15) return leaf(wanted);
    const fitting = scalars.filter(
      (fn) => fn.result === "same" || gives(fn).some((type) => wanted.includes(type)),
    );
    if (fitting.length === 0) return leaf(wanted);
    const fn = pick(fitting);
    // Si entrega lo que recibe, los números piden exactamente lo pedido.
    const operands =
      fn.result === "sum" ? NUMBERS.filter((type) => wanted.includes(type)) : NUMBERS;
    // Todos los argumentos que van juntos son números, o de un mismo tipo.
    const numeric = wanted.every((type) => NUMBERS.includes(type));
    const comparable: readonly (readonly FormulaType[])[] = [
      NUMBERS,
      ["date"],
      ["text"],
      ["boolean"],
    ];
    const shared =
      fn.result === "same"
        ? numeric
          ? wanted
          : [pick(wanted)]
        : pick(fn.args.includes("ordered") ? comparable.slice(0, 2) : comparable);
    const argument = (rule: ArgumentRule): FormulaNode => {
      switch (rule) {
        case "number":
          return build(operands, depth - 1);
        case "text":
          return build(["text"], depth - 1);
        case "boolean":
          return build(["boolean"], depth - 1);
        case "day":
          return hasTime && random() < 0.3 ? leaf(["datetime"]) : build(["date"], depth - 1);
        case "datetime":
          return leaf(["datetime"]);
        case "same":
        case "ordered":
          return build(shared, depth - 1);
        case "any":
          return build(pick(comparable), depth - 1);
        case "places": {
          const places = integer(4);
          return random() < 0.2 ? { kind: "call", fn: "negate", args: [places] } : places;
        }
        case "period":
          return { kind: "value", type: "text", value: pick(FORMULA_PERIODS) };
        case "table":
        case "cut":
          throw new Error("Esa regla no es de una cuenta por fila");
      }
    };
    const rules: ArgumentRule[] = [...fn.args];
    if (fn.rest && random() < 0.5) rules.push(...fn.rest);
    if (fn.id === "case" && random() < 0.5) rules.push("same");
    return { kind: "call", fn: fn.id, args: rules.map(argument) };
  };
  return build(types, options.depth);
}
