/**
 * The values the shape engine works with (ADR 0160): how `integer` and `decimal` are read (the exact
 * arithmetic is in `@mixto/core/exact`), the key that says when two values are the same, and the order of
 * each common type.
 *
 * A `decimal` travels as text and a large `integer` too (`@mixto/connectors`).
 */
import type { CommonType, CommonValue, JsonValue } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { compareExact, type Exact } from "@mixto/core/exact";

export * from "@mixto/core/exact";

const EXACT_TEXT = /^-?\d+(?:\.\d+)?$/;

/**
 * What is stored does not have the shape of its type: the cache only checks the width of each row.
 * It is an internal failure, never a zero or a `NaN`. The message does not carry the value.
 */
export function badValue(type: CommonType): AppError {
  return new AppError("internal", `A result value does not match its column type (${type})`);
}

/** An `integer` or a `decimal` in its common form. */
export function parseExact(type: CommonType, value: CommonValue): Exact {
  if (typeof value === "number") {
    if (type === "integer" && Number.isSafeInteger(value)) {
      return { coefficient: BigInt(value), scale: 0 };
    }
    throw badValue(type);
  }
  if (typeof value !== "string" || !EXACT_TEXT.test(value)) throw badValue(type);
  const dot = value.indexOf(".");
  if (dot === -1) return { coefficient: BigInt(value), scale: 0 };
  return {
    coefficient: BigInt(value.slice(0, dot) + value.slice(dot + 1)),
    scale: value.length - dot - 1,
  };
}

export function floatOf(value: CommonValue): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw badValue("float");
  return value;
}

function stableJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as { readonly [key: string]: JsonValue };
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key] ?? null)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The key of a value inside its column: two values are the same if, and only if, their key is.
 * `1.5` and `1.50` are one; two JSON objects with the keys in another order, too. Text goes as is:
 * case, accents and spaces are not merged. `null` for null.
 */
export function valueKey(type: CommonType, value: CommonValue): string | null {
  if (value === null) return null;
  if (type === "json") return stableJson(value);
  if (type === "decimal") {
    if (typeof value !== "string") throw badValue(type);
    const trimmed = value.includes(".") ? value.replace(/\.?0+$/, "") : value;
    return trimmed === "-0" ? "0" : trimmed;
  }
  if (typeof value === "object") throw badValue(type);
  return String(value);
}

/** A non-null value, prepared once to compare it many times. */
export type Sortable = Exact | number | string;

export interface Ordering {
  prepare(value: NonNullable<CommonValue>): Sortable;
  compare(a: Sortable, b: Sortable): number;
}

const compareCodes = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const compareNumbers = (a: Sortable, b: Sortable): number => Number(a) - Number(b);

function textOf(type: CommonType, value: CommonValue): string {
  if (typeof value !== "string") throw badValue(type);
  return value;
}

/**
 * A `datetime` without its `Z`. As text, `…:00.5Z` would sort before `…:00Z`; without the `Z`, the
 * order of the text is that of time, because the fraction carries no trailing zeros.
 */
export const clockOf = (datetime: string): string =>
  datetime.endsWith("Z") ? datetime.slice(0, -1) : datetime;

/**
 * The order of a type, or `null` if it has none (`json` and `binary`). Text is ordered with the
 * workspace's language; what that language gives as equal is broken by its codes, so the order is
 * total.
 */
export function orderingOf(type: CommonType, collator: Intl.Collator): Ordering | null {
  switch (type) {
    case "integer":
    case "decimal":
      return {
        prepare: (value) => parseExact(type, value),
        compare: (a, b) => compareExact(a as Exact, b as Exact),
      };
    case "float":
      return { prepare: floatOf, compare: compareNumbers };
    case "boolean":
      return {
        prepare: (value) => {
          if (typeof value !== "boolean") throw badValue(type);
          return value ? 1 : 0;
        },
        compare: compareNumbers,
      };
    case "text":
      return {
        prepare: (value) => textOf(type, value),
        compare: (a, b) =>
          collator.compare(a as string, b as string) || compareCodes(a as string, b as string),
      };
    case "date":
    case "time":
      return {
        prepare: (value) => textOf(type, value),
        compare: (a, b) => compareCodes(a as string, b as string),
      };
    case "datetime":
      return {
        prepare: (value) => clockOf(textOf(type, value)),
        compare: (a, b) => compareCodes(a as string, b as string),
      };
    case "json":
    case "binary":
      return null;
  }
}
