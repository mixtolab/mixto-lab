/** How a column writes its values, the same in its table and in whatever says something of it. */
import {
  type FormatEnvironment,
  type FormatOverride,
  type FormattedColumn,
  resolveFormat,
  tolerantFormatter,
} from "@mixto/core/format";
import { cellView } from "@/lib/grid-cells";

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

/** A value of the column as it is seen today: the first one there is. */
export function exampleOf<C extends FormattedColumn>(
  last: { readonly rows: readonly (readonly unknown[])[] } | null,
  shown: readonly C[],
  column: C,
  environment: FormatEnvironment,
): string | null {
  const at = shown.indexOf(column);
  const value = last?.rows.find((row) => row[at] !== null && row[at] !== undefined)?.[at];
  return value === undefined ? null : writerOf(column, environment)(value);
}
