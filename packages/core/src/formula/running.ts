/**
 * La suma corrida de `RUNNING` (ADR 0228, punto 6, con la regla del ADR 0160): un vacío no suma, y antes
 * del primer valor el acumulado es vacío. La lleva quien tiene las filas de la respuesta en orden.
 */
import { AppError } from "../errors";
import { AVERAGE_EXTRA_DECIMALS } from "../exact";
import type { FormulaValue } from "./catalog";
import { add, type Exact, finite, pow10, round, toFloat } from "./numbers";

/**
 * Sumar cocientes con divisores distintos agranda la fracción en cada fila: en mil filas pasaría el tope
 * de cifras. Desde aquí se redondea, con decimales de sobra para que no se note al escribirla.
 */
const LARGE_DIVISOR = pow10(200);
const SPARE_DECIMALS = 40;

function compact(sum: Exact): Exact {
  if (sum.d <= LARGE_DIVISOR) return sum;
  // Sin una división de por medio sobran decimales para todos los suyos: ese queda exacto.
  const places = sum.scale + AVERAGE_EXTRA_DECIMALS + SPARE_DECIMALS;
  return { ...round(sum, places), scale: sum.scale };
}

/** Un acumulado nuevo: cada llamada suma el valor de una fila y devuelve lo que va. */
export function runningTotal(): (value: FormulaValue) => FormulaValue {
  let exact: Exact | null = null;
  let float: number | null = null;
  let lost = 0;
  return (value) => {
    if (typeof value === "string" || typeof value === "boolean") {
      throw new AppError("internal", "Only numbers can be accumulated");
    }
    if (typeof value === "number") {
      // Suma compensada (Neumaier), como en el motor de forma.
      const before: number = float ?? 0;
      const next = before + value;
      lost += Math.abs(before) >= Math.abs(value) ? before - next + value : value - next + before;
      float = next;
    } else if (value !== null) exact = compact(exact === null ? value : add(exact, value));
    if (float === null) return exact;
    const rest = exact === null ? 0 : toFloat(exact);
    return rest === null ? null : finite(float + lost + rest);
  };
}
