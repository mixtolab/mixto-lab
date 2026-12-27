import { formatResultText, resolveFormat, tolerantFormatter } from "@mixto/core/format";
import type { WidgetColumn, WidgetFormat, WidgetViewProps } from "@mixto/widgets";
import { type ReactNode, useMemo } from "react";

/** Cómo se escribe cada valor de una columna. La forma se prepara una vez, no por celda. */
function writers(
  columns: readonly WidgetColumn[],
  { environment, reasonText }: WidgetFormat,
): readonly ((value: unknown) => string)[] {
  const formatter = tolerantFormatter(environment);
  return columns.map((column) => {
    const shape = resolveFormat(column);
    // Texto, booleano, JSON y binario no tienen forma: se muestran como vienen.
    if (shape === null) {
      return (value) => (value === null ? reasonText("missing") : String(value));
    }
    const write = formatter.of(shape);
    return (value) => formatResultText(write(value), reasonText);
  });
}

/**
 * Dibuja las filas que le llegan, escritas con la función de formato del producto (ADR 0164) y
 * los ajustes del espacio. La marca de abajo la buscan las pruebas para saber si este trozo se
 * cargó (ADR 0166).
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
          // biome-ignore lint/suspicious/noArrayIndexKey: las filas no tienen identificador.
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
