/**
 * Comparing values of common types with what is expected. Almost all are compared as they are,
 * because each type has only one way of travelling. Decimal does not: it keeps the source's
 * decimals (`1.50` and `1.5` are the same number), so it is compared by its value.
 */
import type { CommonType, CommonValue } from "../values";

/** A decimal without zeros that say nothing: `-001.500` becomes `-1.5`, and `-0.0` becomes `0`. */
function normalDecimal(text: string): string {
  const negative = text.startsWith("-");
  const digits = negative || text.startsWith("+") ? text.slice(1) : text;
  const [whole = "", fraction = ""] = digits.split(".");
  const integer = whole.replace(/^0+(?=\d)/, "") || "0";
  const decimals = fraction.replace(/0+$/, "");
  const body = decimals === "" ? integer : `${integer}.${decimals}`;
  return negative && body !== "0" ? `-${body}` : body;
}

/** A JSON always written the same: the keys of each object in order. */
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

/** A value to show in the report, short and without line breaks. */
export function shown(value: unknown): string {
  let text: string;
  try {
    text = typeof value === "bigint" ? `${value}n` : (JSON.stringify(value) ?? String(value));
  } catch {
    text = String(value);
  }
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

/** The number of a row, however it comes: the suite uses it to know which rows arrived. */
export function idOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}
