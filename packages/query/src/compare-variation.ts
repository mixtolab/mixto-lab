/**
 * El valor, el valor de comparación y la variación (ADR 0162). La variación son dos números, la
 * diferencia y la razón, y un estado que dice qué se puede mostrar. Nunca sale `Infinity` ni
 * `NaN`: lo que no se puede calcular es `null`, y el estado dice por qué.
 */
import type { CommonType, CommonValue } from "@mixto/connectors";
import {
  addExact,
  type Exact,
  finite,
  floatOf,
  formatExact,
  integerValue,
  parseExact,
  quotientExact,
} from "./shape-values";

export type VariationStatus =
  /** Hay diferencia y razón. */
  | "ok"
  /** La comparación es cero: hay diferencia, y la razón es `null` (no hay sobre qué dividir). */
  | "zero_base"
  /** No hay dato en el período de comparación (un hueco, o llegó nulo). */
  | "no_comparison"
  /** No hay dato actual y sí de comparación. */
  | "no_value"
  /** Esa fecha no tiene con qué compararse: el 31 de marzo contra febrero. */
  | "no_counterpart"
  /** El número de comparación de esa fila no se puede calcular (una participación en el resto). */
  | "not_comparable"
  /** Una de las dos columnas llega vacía por los permisos de quien mira. */
  | "masked"
  /** La diferencia o la razón no caben en un número. */
  | "too_large";

export interface Variation {
  /** `valor - comparación`, en el tipo de la columna. */
  readonly delta: CommonValue;
  /** `(valor - comparación) / |comparación|`: 0.25 es 25 % más. */
  readonly ratio: number | null;
  readonly status: VariationStatus;
}

export interface ComparedValue {
  readonly value: CommonValue;
  readonly comparison: CommonValue;
  readonly variation: Variation;
}

export interface Side {
  readonly type: CommonType;
  readonly value: CommonValue;
}

const blank = (status: VariationStatus): Variation => ({ delta: null, ratio: null, status });

/** Una comparación que no se calcula: lleva el valor actual y la razón. */
export const uncompared = (value: CommonValue, status: VariationStatus): ComparedValue => ({
  value,
  comparison: null,
  variation: blank(status),
});

const negate = ({ coefficient, scale }: Exact): Exact => ({ coefficient: -coefficient, scale });
const magnitude = (n: Exact): Exact => (n.coefficient < 0n ? negate(n) : n);

const numberOf = ({ type, value }: Side): number =>
  type === "float" ? floatOf(value) : Number(formatExact(parseExact(type, value)));

function exactVariation(current: Side, base: Side): Variation {
  const a = parseExact(current.type, current.value);
  const b = parseExact(base.type, base.value);
  const difference = addExact(a, negate(b));
  const integers = current.type === "integer" && base.type === "integer";
  const delta = integers ? integerValue(difference.coefficient) : formatExact(difference);
  if (b.coefficient === 0n) return { delta, ratio: null, status: "zero_base" };
  const ratio = quotientExact(difference, magnitude(b));
  return { delta, ratio, status: ratio === null ? "too_large" : "ok" };
}

function floatVariation(current: Side, base: Side): Variation {
  const a = numberOf(current);
  const b = numberOf(base);
  const delta = finite(a - b);
  if (delta === null) return blank("too_large");
  if (b === 0) return { delta, ratio: null, status: "zero_base" };
  const ratio = finite(delta / Math.abs(b));
  return { delta, ratio, status: ratio === null ? "too_large" : "ok" };
}

/**
 * Compara dos números. Sobre una base negativa la razón se divide por su valor absoluto, así el
 * signo de la razón es el de la diferencia: de -100 a -50 es +0,5 (subió).
 */
export function compareValues(current: Side, base: Side): ComparedValue {
  const make = (variation: Variation): ComparedValue => ({
    value: current.value,
    comparison: base.value,
    variation,
  });
  if (base.value === null) return make(blank("no_comparison"));
  if (current.value === null) return make(blank("no_value"));
  const float = current.type === "float" || base.type === "float";
  return make((float ? floatVariation : exactVariation)(current, base));
}
