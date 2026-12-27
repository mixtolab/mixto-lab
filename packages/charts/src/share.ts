/**
 * La parte de un todo, escrita (ADR 0204). Es una sola regla para todo el producto: la usa la capa
 * en la etiqueta de una marca (un rectángulo, un tramo de una pila) y la usan los widgets en lo que
 * escriben fuera del lienzo (la lista de una dona), para que el mismo número se lea igual en los
 * dos lugares.
 */
import { roundAsWritten, type ValueFormat } from "@mixto/core/format";

/** Una parte se escribe como porcentaje con un decimal, como todo porcentaje calculado (ADR 0173). */
export const SHARE_SHAPE: ValueFormat = {
  kind: "percent",
  decimals: 1,
  compact: false,
};

/** Los decimales de la fracción que corresponden al porcentaje con los de `SHARE_SHAPE`. */
const FRACTION_DIGITS = 3;
/** La mayor parte escrita que no es el todo: 99,9 %. */
const BELOW_WHOLE = 1 - 10 ** -FRACTION_DIGITS;

/**
 * La parte como se lee: redondeada como se escribe, salvo que una parte que no es el todo nunca se
 * lee «100,0 %» (al lado de otra que diría «0,1 %», sumarían más de lo que hay). 99,96 % se lee
 * «99,9 %». Lo que no es un número finito se devuelve igual.
 */
export function shownShare(share: number): number {
  const rounded = roundAsWritten(share, FRACTION_DIGITS);
  return share < 1 && rounded >= 1 ? BELOW_WHOLE : rounded;
}
