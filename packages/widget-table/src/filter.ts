/**
 * The search box, the column filters and «only the chosen ones» of the table (ADR 0241). They
 * belong to whoever looks: they work on the rows that already arrived and ask nothing of the
 * server.
 */
import type { WidgetColumn } from "@mixto/widgets";
import { partKey, placeIn } from "@mixto/widgets-kit/parts";
import { isMissing, isNumeric, numeric } from "./rows";

/** With more distinct values than this, a text column is filtered by typing. */
export const MAX_CHOICES = 30;

export type Filter =
  | { readonly kind: "choices"; readonly values: ReadonlySet<string> }
  | { readonly kind: "text"; readonly text: string }
  /** What is written in the fields, in the form the column is read (a percentage, in points). */
  | { readonly kind: "range"; readonly min: string; readonly max: string }
  /** Dates `YYYY-MM-DD`, as a date field gives them. */
  | { readonly kind: "dates"; readonly from: string; readonly to: string };

export type FilterKind = Filter["kind"];

export interface Choice {
  /** With its type (`partKey`): a missing value and an empty text are two choices (ADR 0324). */
  readonly key: string;
  readonly value: unknown;
}

/**
 * The distinct values of a column, or `null` if they are too many: in the order its model says for them
 * (ADR 0462), and if it says none, as they appear. The rows may come by a figure, and then the days of the
 * week would be listed by how much was sold.
 */
export function distinctValues(
  rows: readonly (readonly unknown[])[],
  at: number,
  column?: WidgetColumn,
  max: number = MAX_CHOICES,
): Choice[] | null {
  const seen = new Map<string, unknown>();
  for (const row of rows) {
    const value = row[at];
    const key = partKey(value);
    if (seen.has(key)) continue;
    if (seen.size === max) return null;
    seen.set(key, value);
  }
  const place = placeIn(column);
  const choices = Array.from(seen, ([key, value]) => ({ key, value }));
  return place === null ? choices : choices.sort((a, b) => place(a.value) - place(b.value));
}

/** How a column is filtered according to its type. A date with time is filtered by what is read. */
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

/** Without accents or case: it is found however it is typed. */
export function fold(text: string, locale: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase(locale);
}

/** A column as it is read in the table. */
export interface ReadColumn {
  readonly at: number;
  readonly write: (value: unknown) => string;
  /** Everything a row says in it, when it is not only its value (ADR 0400). */
  readonly words?: ((row: readonly unknown[], index: number) => string) | undefined;
}

export interface ColumnFilter extends ReadColumn {
  readonly filter: Filter;
  /** The figure a row says in it, when it is not its value (ADR 0400). */
  readonly figure?: ((row: readonly unknown[], index: number) => number | null) | undefined;
  /** By how much what is written is divided to compare it with the value: 100 in a percentage. */
  readonly scale: number;
}

function matches(
  { at, filter, scale, write, figure }: ColumnFilter,
  row: readonly unknown[],
  index: number,
  locale: string,
): boolean {
  const value = row[at];
  switch (filter.kind) {
    case "choices":
      return filter.values.has(partKey(value));
    case "text":
      return fold(write(value), locale).includes(fold(filter.text.trim(), locale));
    case "range": {
      const number = figure ? (figure(row, index) ?? Number.NaN) : numeric(value);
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
  /** 1 in the rows that are seen. */
  readonly mask: Uint8Array;
  readonly count: number;
}

export interface Criteria {
  readonly filters: readonly ColumnFilter[];
  /** What was typed in the search box and the columns searched. */
  readonly search: string;
  readonly columns: readonly ReadColumn[];
  /** Only these rows, or `null` for all. */
  readonly only: ReadonlySet<number> | null;
  readonly locale: string;
  /**
   * What is already written of each row: writing a value costs and the search box asks for it many
   * times.
   */
  readonly written: (string | undefined)[];
}

/** The rows that meet everything, or `null` if nothing is set and all are seen. */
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
    if (!active.every((each) => matches(each, row, i, locale))) continue;
    if (terms.length > 0) {
      let text = written[i];
      if (text === undefined) {
        // The break between columns keeps a word from matching astride two.
        text = columns
          .map((col) => fold(col.words ? col.words(row, i) : col.write(row[col.at]), locale))
          .join("\n");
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
