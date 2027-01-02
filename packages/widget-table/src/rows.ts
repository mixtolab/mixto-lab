/**
 * What the table does with its rows without drawing anything: sorting them, grouping them,
 * splitting them into pages and deciding which are seen (ADR 0191). Everything works with indexes
 * over the rows as they arrived: with 100,000 rows none is copied and no object is built per row.
 */
import { withoutEndingZeros } from "@mixto/core/format";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { partKey, placeIn } from "@mixto/widgets-kit/parts";
import type { ColumnOptions, MarkIcon, MarkTone, Rule, RuleTone } from "./options";

export type SortDirection = "ascending" | "descending";
export interface Sort {
  /** The place of the column in the result. */
  readonly column: number;
  readonly direction: SortDirection;
}

const NUMERIC_TYPES: ReadonlySet<string> = new Set(["integer", "decimal", "float"]);
export const isNumeric = (column: WidgetColumn | undefined): boolean =>
  column !== undefined && NUMERIC_TYPES.has(column.type);

/**
 * The number of a cell, only to compare and measure (never to write it: that is done by the format
 * function with the value as it arrived). What is not a number gives `NaN`.
 */
export function numeric(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value !== "string" || value.trim() === "") return Number.NaN;
  const number = Number(value);
  return Number.isFinite(number) ? number : Number.NaN;
}

const DECIMAL = /^([+-]?)(\d*)\.?(\d*)$/;

/**
 * Compares two numbers written as decimal text without going through `Number`: two figures of more
 * than 15 digits that `Number` leaves equal still have an order. What is not a plain decimal (a
 * notation with exponent) is compared as text.
 */
export function compareDecimalText(a: string, b: string): number {
  const x = DECIMAL.exec(a.trim());
  const y = DECIMAL.exec(b.trim());
  if (!x || !y) return a < b ? -1 : a > b ? 1 : 0;
  const parts = (found: RegExpExecArray) => {
    const whole = (found[2] ?? "").replace(/^0+/, "");
    const fraction = withoutEndingZeros(found[3] ?? "");
    const zero = whole === "" && fraction === "";
    return { negative: found[1] === "-" && !zero, whole, fraction };
  };
  const p = parts(x);
  const q = parts(y);
  if (p.negative !== q.negative) return p.negative ? -1 : 1;
  const magnitude =
    p.whole.length !== q.whole.length
      ? p.whole.length - q.whole.length
      : p.whole !== q.whole
        ? p.whole < q.whole
          ? -1
          : 1
        : p.fraction === q.fraction
          ? 0
          : p.fraction < q.fraction
            ? -1
            : 1;
  return p.negative ? -magnitude : magnitude;
}

export const isMissing = (value: unknown) => value === null || value === undefined || value === "";

/**
 * In which language text is sorted: that of the workspace, not according to how numbers are
 * written.
 */
export function sortLocaleOf(environment: {
  readonly locale: string;
  readonly language?: string | undefined;
}): string {
  return environment.language ?? environment.locale;
}

/**
 * The order of the rows `among` by a column, as indexes. What is missing always goes at the end,
 * whether the order goes up or down; two equal rows stay as they arrived. Numbers are sorted by
 * their value (and, if `Number` does not tell them apart, by their decimal text); dates arrive in
 * ISO and are sorted as text; text, with the rules of the workspace language, unless its model says in
 * which order its values go.
 */
export function sortRows(
  rows: readonly (readonly unknown[])[],
  column: WidgetColumn | undefined,
  sort: Sort,
  locale: string,
  among?: Uint32Array,
): Uint32Array {
  const order = among ? among.slice() : Uint32Array.from({ length: rows.length }, (_, i) => i);
  const at = sort.column;
  const sign = sort.direction === "ascending" ? 1 : -1;
  const missing = new Uint8Array(rows.length);
  for (const i of order) missing[i] = isMissing(rows[i]?.[at]) ? 1 : 0;
  /** What its model says of the order of its values rules over how they are written. */
  const place = placeIn(column);
  let compare: (a: number, b: number) => number;
  if (place === null && isNumeric(column)) {
    const keys = new Float64Array(rows.length);
    for (const i of order) {
      keys[i] = numeric(rows[i]?.[at]);
      if (Number.isNaN(keys[i])) missing[i] = 1;
    }
    compare = (a, b) => {
      const difference = (keys[a] ?? 0) - (keys[b] ?? 0);
      if (difference !== 0) return difference;
      const x = rows[a]?.[at];
      const y = rows[b]?.[at];
      return typeof x === "string" && typeof y === "string" && x !== y
        ? compareDecimalText(x, y)
        : 0;
    };
  } else if (place !== null) {
    compare = (a, b) => place(rows[a]?.[at]) - place(rows[b]?.[at]);
  } else if (column?.type === "text") {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    compare = (a, b) => collator.compare(String(rows[a]?.[at]), String(rows[b]?.[at]));
  } else {
    compare = (a, b) => {
      const x = rows[a]?.[at];
      const y = rows[b]?.[at];
      if (typeof x === "boolean" && typeof y === "boolean") return Number(x) - Number(y);
      const s = String(x);
      const u = String(y);
      return s < u ? -1 : s > u ? 1 : 0;
    };
  }
  return order.sort((a, b) => {
    const gone = (missing[a] ?? 0) - (missing[b] ?? 0);
    if (gone !== 0) return gone;
    return sign * compare(a, b) || a - b;
  });
}

/** What is known of a column after looking at all its rows once. */
export interface ColumnStats {
  /**
   * The row with the number of the largest size, and that size. -1 and 0 if the column has no
   * numbers.
   */
  readonly widestNumber: number;
  readonly maxAbs: number;
  /** The row with the longest text, or -1. */
  readonly longestText: number;
}

/** One pass over the column: the base of the bars and the rows that fix the column width. */
export function columnStats(
  rows: readonly (readonly unknown[])[],
  at: number,
  asNumber: boolean,
): ColumnStats {
  let widestNumber = -1;
  let maxAbs = 0;
  let longestText = -1;
  let longest = -1;
  for (let i = 0; i < rows.length; i += 1) {
    const value = rows[i]?.[at];
    if (isMissing(value)) continue;
    const length = typeof value === "string" ? value.length : String(value).length;
    if (length > longest) {
      longest = length;
      longestText = i;
    }
    if (!asNumber) continue;
    const size = Math.abs(numeric(value));
    if (size > maxAbs || (widestNumber < 0 && size === 0)) {
      maxAbs = size;
      widestNumber = i;
    }
  }
  return { widestNumber, maxAbs, longestText };
}

/** Whether a number meets a condition. */
export function meets(
  { when, value: limit }: Pick<Rule, "when" | "value">,
  number: number,
): boolean {
  switch (when) {
    case "above":
      return number > limit;
    case "atLeast":
      return number >= limit;
    case "below":
      return number < limit;
    case "atMost":
      return number <= limit;
  }
}

/** The first rule the value meets, or `null`. */
export function ruleOf(rules: readonly Rule[], value: unknown): Rule | null {
  if (rules.length === 0) return null;
  const number = numeric(value);
  return Number.isNaN(number) ? null : (rules.find((rule) => meets(rule, number)) ?? null);
}

/** The tone of the first rule the value meets, or `null`. */
export const ruleTone = (rules: readonly Rule[], value: unknown): RuleTone | null =>
  ruleOf(rules, value)?.tone ?? null;

/** The rows of a view: those whose value in its column meets its condition. */
export function viewRows(
  rows: readonly (readonly unknown[])[],
  at: number,
  view: Pick<Rule, "when" | "value">,
): ReadonlySet<number> {
  const found = new Set<number>();
  for (const [i, row] of rows.entries()) {
    const number = numeric(row[at]);
    if (!Number.isNaN(number) && meets(view, number)) found.add(i);
  }
  return found;
}

/**
 * How a value of a status column looks: what the page says for that exact value and, if it does not
 * name it, the tone of its rules. Nothing comes from the column name or from what the text says.
 */
export function markOf(
  column: Pick<ColumnOptions, "marks" | "rules">,
  value: unknown,
): { readonly tone: MarkTone; readonly icon: MarkIcon } {
  const key = isMissing(value) ? "" : String(value);
  const mark = column.marks.find((entry) => entry.value === key);
  if (mark) return mark;
  return { tone: ruleTone(column.rules, value) ?? "neutral", icon: "dot" };
}

/** The address of a link if it is safe to open (http or https), or `null`. */
export function safeLink(value: unknown): string | null {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// ── The total of some rows ────────────────────────────────────────────────────────────

/** How some rows of a column are gathered so that they say the same as the server total. */
export type Combine = "sum" | "min" | "max";

/**
 * How to calculate here the total of some rows (ADR 0243), according to how the server total comes
 * out and how the column comes out. `null`: it cannot be done (an average, a distinct count, or a
 * column that does not say where it comes from), and the table does not invent a number.
 */
export function combineOf(total: WidgetColumn["agg"], column: WidgetColumn["agg"]): Combine | null {
  if (total === "sum") return column === "value" || column === "sum" ? "sum" : null;
  if (total === "count" || total === "count_rows") {
    return column === "count" || column === "count_rows" ? "sum" : null;
  }
  if (total === "min" || total === "max") {
    return column === "value" || column === total ? total : null;
  }
  return null;
}

/**
 * The total of the rows marked in `mask` (all those `among` names, without it): `null` if none has
 * a value, and `undefined` if something that is not a number keeps it from being calculated.
 */
export function combineRows(
  rows: readonly (readonly unknown[])[],
  at: number,
  how: Combine,
  among: Uint32Array | null,
  mask: Uint8Array | null,
): number | null | undefined {
  let total: number | null = null;
  const size = among ? among.length : rows.length;
  for (let i = 0; i < size; i += 1) {
    const row = among ? (among[i] ?? 0) : i;
    if (mask && mask[row] !== 1) continue;
    const value = rows[row]?.[at];
    if (isMissing(value)) continue;
    const number = numeric(value);
    if (Number.isNaN(number)) return undefined;
    if (total === null) total = number;
    else if (how === "sum") total += number;
    else total = how === "min" ? Math.min(total, number) : Math.max(total, number);
  }
  return total;
}

// ── Groups ───────────────────────────────────────────────────────────────────────────

export interface Group {
  /** The key with its type (`partKey`): what gathers the rows. */
  readonly key: string;
  /** The value of the key as it arrived, to write it. */
  readonly value: unknown;
  /** Its row in the `groups` shape (the subtotals), or -1 if that shape does not bring it. */
  readonly summary: number;
  /** Its rows in the main shape, in the order they arrived. */
  readonly rows: Uint32Array;
}

/**
 * The rows of the main shape, gathered by the value of their key column. The groups go in the order
 * of the `groups` shape; a key that shape does not bring stays at the end, with its rows and
 * without subtotals: no row is lost.
 */
export function groupRows(
  rows: readonly (readonly unknown[])[],
  keyAt: number,
  summary: WidgetResult,
  summaryKeyAt: number,
): Group[] {
  const members = new Map<string, number[]>();
  const sample = new Map<string, unknown>();
  for (let i = 0; i < rows.length; i += 1) {
    const value = rows[i]?.[keyAt];
    const key = partKey(value);
    const list = members.get(key);
    if (list) list.push(i);
    else {
      members.set(key, [i]);
      sample.set(key, value);
    }
  }
  const groups: Group[] = [];
  const seen = new Set<string>();
  summary.rows.forEach((row, i) => {
    const key = partKey(row[summaryKeyAt]);
    if (seen.has(key)) return;
    seen.add(key);
    groups.push({
      key,
      value: row[summaryKeyAt],
      summary: i,
      rows: Uint32Array.from(members.get(key) ?? []),
    });
  });
  for (const [key, list] of members) {
    if (!seen.has(key))
      groups.push({ key, value: sample.get(key), summary: -1, rows: Uint32Array.from(list) });
  }
  return groups;
}

/**
 * What is drawn, in order: a number from 0 up is a row of the main shape; a negative one, the
 * header of the group `-(n + 1)`.
 */
export function groupEntries(
  groups: readonly Group[],
  order: readonly number[],
  open: ReadonlySet<string>,
  sorted: (rows: Uint32Array) => Uint32Array,
): Int32Array {
  // What `order` names is counted: an order that leaves a group out leaves no empty entries.
  let size = 0;
  for (const g of order) {
    const group = groups[g];
    if (group) size += 1 + (open.has(group.key) ? group.rows.length : 0);
  }
  const entries = new Int32Array(size);
  let at = 0;
  for (const g of order) {
    const group = groups[g];
    if (!group) continue;
    entries[at] = -(g + 1);
    at += 1;
    if (!open.has(group.key)) continue;
    entries.set(sorted(group.rows), at);
    at += group.rows.length;
  }
  return entries;
}

// ── Pages and window ────────────────────────────────────────────────────────────────

/**
 * The rows that fit in a scrolling stretch. A box cannot measure just any height: the browser has a
 * cap, and past that cap the last rows are not reached. With this cap of rows the `tabla-100k` run
 * reaches the last one (ADR 0191). With more rows, the table goes on in the next stretch.
 */
export const MAX_WINDOW_ROWS = 100_000;
/** Margin rows drawn above and below what is seen. */
export const OVERSCAN = 12;
/** Every how many rows of scrolling it is drawn again: half the margin. */
export const WINDOW_STEP = 6;
/** The rows drawn before knowing how much the visible area measures. */
export const FIRST_PAINT_ROWS = 40;

/** The stretch `page` (from 1) of `total` rows: from which row to which row it goes. */
export function pageSlice(total: number, pageSize: number, page: number) {
  const size = Math.max(1, Math.trunc(pageSize));
  const pageCount = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pageCount);
  const from = (current - 1) * size;
  return { page: current, pageCount, from, to: Math.min(total, from + size) };
}

/**
 * Which rows of a stretch are drawn according to how much was scrolled. Everything goes in rows:
 * `first` is the first one seen and `visible`, how many fit. The start moves `WINDOW_STEP` rows at
 * a time, so a short scroll does not draw again.
 */
export function rowWindow(total: number, first: number, visible: number) {
  const top = Math.min(Math.max(0, Math.trunc(first) || 0), Math.max(0, total - 1));
  const snapped = top - (top % WINDOW_STEP);
  const start = Math.max(0, snapped - OVERSCAN);
  const end = Math.min(total, snapped + WINDOW_STEP + Math.max(1, Math.ceil(visible)) + OVERSCAN);
  return { start, end: Math.max(start, end) };
}
