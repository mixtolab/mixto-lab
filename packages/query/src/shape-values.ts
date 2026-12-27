/**
 * Los valores con que trabaja el motor de forma (ADR 0160): cómo se leen `integer` y `decimal` (la
 * aritmética exacta está en `@mixto/core/exact`), la llave que dice cuándo dos valores son el mismo, y el orden de cada tipo común.
 *
 * Un `decimal` viaja como texto y un `integer` grande también (`@mixto/connectors`).
 */
import type { CommonType, CommonValue, JsonValue } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { compareExact, type Exact } from "@mixto/core/exact";

export * from "@mixto/core/exact";

const EXACT_TEXT = /^-?\d+(?:\.\d+)?$/;

/**
 * Lo guardado no tiene la forma de su tipo: la caché solo revisa el ancho de cada fila. Es una
 * falla interna, nunca un cero ni un `NaN`. El mensaje no lleva el valor.
 */
export function badValue(type: CommonType): AppError {
  return new AppError("internal", `A result value does not match its column type (${type})`);
}

/** Un `integer` o un `decimal` en su forma común. */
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
 * La llave de un valor dentro de su columna: dos valores son el mismo si, y solo si, su llave lo
 * es. `1.5` y `1.50` son uno; dos objetos JSON con las claves en otro orden, también. El texto va
 * tal cual: no se juntan mayúsculas, acentos ni espacios. `null` para el nulo.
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

/** Un valor no nulo, preparado una vez para compararlo muchas. */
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
 * Un `datetime` sin su `Z`. Como texto, `…:00.5Z` quedaría antes que `…:00Z`; sin la `Z`, el
 * orden del texto es el del tiempo, porque la fracción no lleva ceros al final.
 */
export const clockOf = (datetime: string): string =>
  datetime.endsWith("Z") ? datetime.slice(0, -1) : datetime;

/**
 * El orden de un tipo, o `null` si no tiene (`json` y `binary`). El texto se ordena con el idioma
 * del espacio; lo que ese idioma da por igual se desempata por sus códigos, así el orden es total.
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
