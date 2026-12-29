import { formatResultText, resolveFormat, tolerantFormatter } from "@mixto/core/format";
import type { WidgetColumn, WidgetFormat, WidgetViewProps } from "@mixto/widgets";
import { type ReactNode, useMemo } from "react";

/** How each value of a column is written. The shape is prepared once, not per cell. */
function writers(
  columns: readonly WidgetColumn[],
  { environment, reasonText }: WidgetFormat,
): readonly ((value: unknown) => string)[] {
  const formatter = tolerantFormatter(environment);
  return columns.map((column) => {
    const shape = resolveFormat(column);
    // Text, boolean, JSON and binary have no shape: they are shown as they come.
    if (shape === null) {
      return (value) => (value === null ? reasonText("missing") : String(value));
    }
    const write = formatter.of(shape);
    return (value) => formatResultText(write(value), reasonText);
  });
}

/**
 * It draws the rows that reach it, written with the product's format function (ADR 0164) and the
 * workspace settings. The mark below is looked for by the tests to know whether this chunk was
 * loaded (ADR 0166).
 */
export default function TestValue({ data, format }: WidgetViewProps<ReactNode>) {
  const columns = data?.main.columns;
  const write = useMemo(() => writers(columns ?? [], format), [columns, format]);
  if (!data) return null;
  const { rows } = data.main;
  return (
    <table data-mx-marker="mx-marca-prueba-valor" className="w-full text-body">
      <thead>
        <tr>
          {data.main.columns.map((column) => (
            <th key={column.name} scope="col" className="text-left font-strong">
              {column.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows have no identifier.
          <tr key={i}>
            {data.main.columns.map((column, j) => (
              <td key={column.name} className="text-muted-foreground">
                {write[j]?.(row[j])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
