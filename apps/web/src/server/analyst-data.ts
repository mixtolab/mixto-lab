/**
 * The page as the analyst reads it: plain text with every figure written the way the screen writes
 * it (ADR 0300). It is what leaves the installation, and the only source a reply may quote.
 */

import type { PageVariableValue, PageWidget } from "@mixto/core";
import {
  type FormatEnvironment,
  type FormatReason,
  formatResultText,
  resolveFormat,
  tolerantFormatter,
} from "@mixto/core/format";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { relativeChange, slotIndex, toNumber } from "@mixto/widgets-kit/numbers";
import type { WithheldFromAgent } from "@/lib/viewer/protocol";

const MAX_ROWS = 40;
const MAX_CHARS = 40_000;
/** From here up a screen may write a figure short, so both forms are sent. */
const SHORT_FROM = 10_000;

export interface ReadWidget {
  readonly title: string;
  readonly result: WidgetResult;
  /** What the connection does not give an agent of this result. */
  readonly withheld?: WithheldFromAgent | undefined;
}

/** A filter in use. Without `value`, it is only said that there is one. */
export interface ReadFilter {
  readonly label: string;
  readonly value: string | null;
}

export interface PageReading {
  readonly name: string;
  readonly period: { readonly from: string; readonly to: string } | null;
  /** The other filters in use. */
  readonly filters: readonly ReadFilter[];
  readonly widgets: readonly ReadWidget[];
}

export interface DataText {
  readonly text: string;
  /** Some rows did not fit. */
  readonly cut: boolean;
}

/** A value of the data cannot close the block it travels in, or add lines to it. */
const inline = (text: string) => text.replace(/\s+/g, " ").replace(/[<>]/g, " ").trim();

/** Cells and filters write the same number in more than one way: "120.00" and 120. */
function sameCell(cell: unknown, value: string | number | boolean): boolean {
  if (cell === null || cell === undefined) return false;
  if (typeof value === "number") return toNumber(cell) === value;
  return String(cell) === String(value);
}

/**
 * The value of a filter, if it may leave: only when the analyst already got it as data. A filter
 * is chosen from a column, by a control or by a click on a row, and that column can be sensitive
 * or come from a connection that gives agents nothing. So every widget that writes the variable
 * has to have been read with that column in it, and each chosen value has to be in one of them.
 * What the person typed, or what nobody can trace to a column, does not leave.
 *
 * `read` holds the main result of each widget the analyst could read.
 */
export function filterValue(
  name: string,
  value: PageVariableValue,
  widgets: readonly PageWidget[],
  read: ReadonlyMap<string, WidgetResult>,
): string | null {
  const chosen = Array.isArray(value) ? value : [value];
  const cells: unknown[] = [];
  let writers = 0;
  for (const widget of widgets) {
    for (const action of widget.interactions ?? []) {
      if (action.action !== "set_variable" || action.variable !== name) continue;
      writers += 1;
      const result = read.get(widget.id);
      if (result === undefined) return null;
      const field = action.from?.field;
      const at =
        field === undefined
          ? slotIndex(result, "value")
          : result.columns.findIndex((column) => column.name === field);
      const column = result.columns[at];
      if (column === undefined || column.masked === true) return null;
      for (const [index, row] of result.rows.entries()) {
        if (index !== result.restRow) cells.push(row[at]);
      }
    }
  }
  if (writers === 0 || chosen.length === 0) return null;
  const texts: string[] = [];
  for (const one of chosen) {
    if (typeof one !== "string" && typeof one !== "number" && typeof one !== "boolean") return null;
    if (!cells.some((cell) => sameCell(cell, one))) return null;
    texts.push(String(one));
  }
  return texts.join(", ");
}

/** What a table does not say by itself, so the model does not take a part for the whole. */
function notesOf({ result, withheld }: ReadWidget): string[] {
  const { rows, restRow, rowsBeforeLimit } = result;
  const notes: string[] = [];
  const shown = rows.length - (restRow === null ? 0 : 1);
  if (rowsBeforeLimit > shown) {
    notes.push(
      `(only the first ${shown} of ${rowsBeforeLimit} rows${restRow === null ? "" : "; the row of all the others adds up the remaining ones"})`,
    );
  }
  if (withheld !== undefined && withheld.groups > 0) {
    notes.push(
      `(${withheld.groups} more rows exist and are not given to you: any of them can be the largest or the smallest. Do not say which row is first or last, nor how many there are)`,
    );
  }
  if (withheld !== undefined && withheld.values > 0) {
    notes.push(`(${withheld.values} figures exist and are not given to you: they are not zero)`);
  }
  if (withheld?.rest === true) notes.push("(the total of the others is not given to you)");
  return notes;
}

export function dataText(
  reading: PageReading,
  environment: FormatEnvironment,
  reasonText: (reason: FormatReason) => string,
): DataText {
  const formatter = tolerantFormatter(environment);
  const written = (column: WidgetColumn, value: unknown): string => {
    if (value === null || value === undefined) return "-";
    const full = resolveFormat(column);
    if (full === null) return inline(String(value));
    const text = formatResultText(formatter.of(full)(value), reasonText);
    const number = toNumber(value);
    if (number === null || Math.abs(number) < SHORT_FROM) return inline(text);
    const short = resolveFormat(column, { compact: true });
    if (short === null) return inline(text);
    const shortText = formatResultText(formatter.of(short)(value), reasonText);
    return inline(shortText === text ? text : `${text} (${shortText})`);
  };
  const date = (value: string) =>
    formatResultText(formatter.of({ kind: "date", dateStyle: "medium" })(value), reasonText);
  const change = formatter.of({ kind: "percent", decimals: 1, compact: false, signed: true });
  const range = (dates: { from: string; to: string }) => `${date(dates.from)} - ${date(dates.to)}`;

  let cut = false;
  const lines = [`PAGE: ${inline(reading.name)}`];
  if (reading.period !== null) lines.push(`PERIOD: ${range(reading.period)}`);
  for (const { label, value } of reading.filters) {
    lines.push(
      `FILTER ${inline(label)}: ${value === null ? "(in use; its value is not given to you)" : inline(value)}`,
    );
  }
  for (const widget of reading.widgets) {
    const { title, result } = widget;
    const { columns, rows, comparison, restRow } = result;
    const notes = notesOf(widget);
    if (rows.length === 0 && notes.length === 0) continue;
    lines.push("", `## ${inline(title)}`);
    lines.push(columns.map((column) => inline(column.label ?? column.name)).join(" | "));
    const compared = comparison !== undefined && !("failed" in comparison) ? comparison : undefined;
    for (const [index, row] of rows.slice(0, MAX_ROWS).entries()) {
      // The row of the rest has no name of its own: its key comes empty.
      const restAt =
        index === restRow
          ? columns.findIndex((c, at) => c.agg === undefined && row[at] == null)
          : -1;
      const cells = columns.map((column, at) => {
        if (column.masked === true) return "(not given to you)";
        if (at === restAt) return "(all the others together)";
        const cell = written(column, row[at]);
        const measure = compared?.measures.indexOf(column.name) ?? -1;
        if (compared === undefined || measure < 0) return cell;
        const before = compared.values[index]?.[measure] ?? null;
        const moved = relativeChange(toNumber(row[at]), toNumber(before));
        const percent = moved === null ? "" : `, ${formatResultText(change(moved), reasonText)}`;
        return `${cell} [before ${written(column, before)}${percent}]`;
      });
      lines.push(cells.join(" | "));
    }
    if (rows.length > MAX_ROWS || result.truncated) {
      cut = true;
      lines.push("(these are not all the rows)");
    }
    lines.push(...notes);
    const periods = compared?.periods;
    if (periods?.comparison != null) {
      lines.push(`("before" is ${range(periods.comparison)})`);
      if (periods.inProgress) lines.push("(the current period has not ended)");
    }
  }
  const text = lines.join("\n");
  if (text.length <= MAX_CHARS) return { text, cut };
  const kept = text.slice(0, text.lastIndexOf("\n", MAX_CHARS));
  return { text: `${kept}\n(the page has more, not given to you)`, cut: true };
}
