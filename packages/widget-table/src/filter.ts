/**
 * El buscador, los filtros por columna y «solo las elegidas» de la tabla (ADR 0241). Son de quien
 * mira: trabajan sobre las filas que ya llegaron y no piden nada al servidor.
 */
import type { WidgetColumn } from "@mixto/widgets";
import { isMissing, isNumeric, numeric } from "./rows";

/** Con más valores distintos que esto, una columna de texto se filtra escribiendo. */
export const MAX_CHOICES = 30;

export type Filter =
  | { readonly kind: "choices"; readonly values: ReadonlySet<string> }
  | { readonly kind: "text"; readonly text: string }
  /** Lo escrito en los campos, en la forma en que se lee la columna (un porcentaje, en puntos). */
  | { readonly kind: "range"; readonly min: string; readonly max: string }
  /** Fechas `AAAA-MM-DD`, como las da un campo de fecha. */
  | { readonly kind: "dates"; readonly from: string; readonly to: string };

export type FilterKind = Filter["kind"];

export interface Choice {
  readonly key: string;
  readonly value: unknown;
}

/** La llave de un valor: lo que se compara al elegirlo de una lista. */
export const choiceKey = (value: unknown): string => (isMissing(value) ? "" : String(value));

/** Los valores distintos de una columna en el orden en que aparecen, o `null` si son demasiados. */
export function distinctValues(
  rows: readonly (readonly unknown[])[],
  at: number,
  max: number = MAX_CHOICES,
): Choice[] | null {
  const seen = new Map<string, unknown>();
  for (const row of rows) {
    const value = row[at];
    const key = choiceKey(value);
    if (seen.has(key)) continue;
    if (seen.size === max) return null;
    seen.set(key, value);
  }
  return Array.from(seen, ([key, value]) => ({ key, value }));
}

/** Cómo se filtra una columna según su tipo. Una fecha con hora se filtra por lo que se lee. */
export function filterKind(column: WidgetColumn, choices: readonly Choice[] | null): FilterKind {
  if (isNumeric(column)) return "range";
  if (column.type === "date") return "dates";
  if (column.type === "datetime") return "text";
  return choices && choices.length > 0 ? "choices" : "text";
}

export function isActive(filter: Filter): boolean {
  switch (filter.kind) {
    case "choices":
      return filter.values.size > 0;
    case "text":
      return filter.text.trim() !== "";
    case "range":
      return filter.min.trim() !== "" || filter.max.trim() !== "";
    case "dates":
      return filter.from !== "" || filter.to !== "";
  }
}

/** Sin tildes ni mayúsculas: se busca igual como se escriba. */
export function fold(text: string, locale: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase(locale);
}

/** Una columna tal como se lee en la tabla. */
export interface ReadColumn {
  readonly at: number;
  readonly write: (value: unknown) => string;
}

export interface ColumnFilter extends ReadColumn {
  readonly filter: Filter;
  /** Por cuánto se divide lo escrito para compararlo con el valor: 100 en un porcentaje. */
  readonly scale: number;
}

function matches(
  { at, filter, scale, write }: ColumnFilter,
  row: readonly unknown[],
  locale: string,
): boolean {
  const value = row[at];
  switch (filter.kind) {
    case "choices":
      return filter.values.has(choiceKey(value));
    case "text":
      return fold(write(value), locale).includes(fold(filter.text.trim(), locale));
    case "range": {
      const number = numeric(value);
      if (Number.isNaN(number)) return false;
      const min = numeric(filter.min);
      const max = numeric(filter.max);
      return (
        (Number.isNaN(min) || number >= min / scale) && (Number.isNaN(max) || number <= max / scale)
      );
    }
    case "dates": {
      if (isMissing(value)) return false;
      const day = String(value).slice(0, 10);
      return (filter.from === "" || day >= filter.from) && (filter.to === "" || day <= filter.to);
    }
  }
}

export interface Matching {
  /** 1 en las filas que se ven. */
  readonly mask: Uint8Array;
  readonly count: number;
}

export interface Criteria {
  readonly filters: readonly ColumnFilter[];
  /** Lo que se escribió en el buscador y las columnas donde se busca. */
  readonly search: string;
  readonly columns: readonly ReadColumn[];
  /** Solo estas filas, o `null` para todas. */
  readonly only: ReadonlySet<number> | null;
  readonly locale: string;
  /** Lo ya escrito de cada fila: escribir un valor cuesta y el buscador lo pide muchas veces. */
  readonly written: (string | undefined)[];
}

/** Las filas que cumplen todo, o `null` si no hay nada puesto y se ven todas. */
export function matching(
  rows: readonly (readonly unknown[])[],
  { filters, search, columns, only, locale, written }: Criteria,
): Matching | null {
  const active = filters.filter((each) => isActive(each.filter));
  const terms = fold(search, locale).split(/\s+/).filter(Boolean);
  if (active.length === 0 && terms.length === 0 && only === null) return null;
  const mask = new Uint8Array(rows.length);
  let count = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || (only && !only.has(i))) continue;
    if (!active.every((each) => matches(each, row, locale))) continue;
    if (terms.length > 0) {
      let text = written[i];
      if (text === undefined) {
        // El salto entre columnas impide que una palabra calce a caballo de dos.
        text = columns.map((col) => fold(col.write(row[col.at]), locale)).join("\n");
        written[i] = text;
      }
      const found = text;
      if (!terms.every((term) => found.includes(term))) continue;
    }
    mask[i] = 1;
    count += 1;
  }
  return { mask, count };
}
