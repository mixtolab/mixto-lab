/**
 * Comparar valores de tipos comunes con lo esperado. Casi todos se comparan tal cual, porque
 * cada tipo tiene una sola forma de viajar. El decimal no: conserva los decimales de la fuente
 * (`1.50` y `1.5` son el mismo número), así que se compara por su valor.
 */
import type { CommonType, CommonValue } from "../values";

/** Un decimal sin ceros que no dicen nada: `-001.500` queda `-1.5`, y `-0.0` queda `0`. */
function normalDecimal(text: string): string {
  const negative = text.startsWith("-");
  const digits = negative || text.startsWith("+") ? text.slice(1) : text;
  const [whole = "", fraction = ""] = digits.split(".");
  const integer = whole.replace(/^0+(?=\d)/, "") || "0";
  const decimals = fraction.replace(/0+$/, "");
  const body = decimals === "" ? integer : `${integer}.${decimals}`;
  return negative && body !== "0" ? `-${body}` : body;
}

/** Un JSON escrito siempre igual: las claves de cada objeto en orden. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(Reflect.get(value, key))}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sameCommonValue(type: CommonType, actual: unknown, expected: CommonValue): boolean {
  if (expected === null || actual === null) return actual === expected;
  switch (type) {
    case "decimal":
      return (
        typeof actual === "string" &&
        typeof expected === "string" &&
        normalDecimal(actual) === normalDecimal(expected)
      );
    case "json":
      return stableJson(actual) === stableJson(expected);
    default:
      return actual === expected;
  }
}

/** Un valor para mostrar en el informe, corto y sin saltos de línea. */
export function shown(value: unknown): string {
  let text: string;
  try {
    text = typeof value === "bigint" ? `${value}n` : (JSON.stringify(value) ?? String(value));
  } catch {
    text = String(value);
  }
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

/** El número de una fila, venga como venga: la suite lo usa para saber qué filas llegaron. */
export function idOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}
