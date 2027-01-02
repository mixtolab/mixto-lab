/** How a column writes its values, the same in its table and in whatever says something of it. */
import type { DatasetColumn } from "@mixto/core";
import {
  type FormatEnvironment,
  type FormatOverride,
  type FormattedColumn,
  resolveFormat,
  tolerantFormatter,
} from "@mixto/core/format";
import { formulaDivides } from "@mixto/core/formula";
import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import { evened } from "@mixto/widgets-kit/even";
import { cellView } from "@/lib/grid-cells";
import { cellsOf, type TableRows } from "./table-rows";

/**
 * As the column says it is seen or, without saying it, as its type is written. What has no shape (a
 * text) or does not fit in it is left as it arrives.
 */
export function writerOf(
  column: FormattedColumn,
  environment: FormatEnvironment,
  override: FormatOverride = {},
): (value: unknown) => string {
  const format = resolveFormat(column, override);
  const write = format === null ? null : tolerantFormatter(environment).of(format);
  return (value) => {
    const written = write?.(value);
    return written?.ok ? written.text : cellView(value, column.type).text;
  };
}

type Table = Pick<TableRows, "columns" | "rows" | "own">;

/** With how many of its first values it is known how many decimals the figures of a division need. */
const EVEN_SAMPLE = 200;

/** How a column is written among these rows: the figures of a division, all of them with the same decimals. */
export function writerIn(
  table: Table,
  at: number,
  column: DatasetColumn,
  environment: FormatEnvironment,
): (value: unknown) => string {
  if (column.formula === undefined || !formulaDivides(column.formula, () => false)) {
    return writerOf(column, environment);
  }
  const cells = cellsOf(table, at);
  const first = Array.from({ length: Math.min(EVEN_SAMPLE, table.rows.length) }, (_, row) =>
    cells(row),
  );
  return writerOf(
    evened({ ...column, label: undefined, divided: true }, DEFAULT_FORM, first),
    environment,
  );
}

/** A value of the column as it is seen today: the first one there is. */
export function exampleOf(
  table: Table | null,
  shown: readonly DatasetColumn[],
  column: DatasetColumn,
  environment: FormatEnvironment,
): string | null {
  const at = shown.indexOf(column);
  if (table === null || at < 0) return null;
  const cells = cellsOf(table, at);
  for (let row = 0; row < table.rows.length; row += 1) {
    const value = cells(row);
    if (value !== null && value !== undefined) {
      return writerIn(table, at, column, environment)(value);
    }
  }
  return null;
}
