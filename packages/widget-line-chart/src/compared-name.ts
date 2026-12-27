/**
 * Cómo se nombra la línea de la comparación (ADR 0264). Aparte del componente para probarlo con lo
 * que de verdad entrega el servidor.
 */
import type { WidgetComparison, WidgetResult } from "@mixto/widgets";
import { columnLabel } from "@mixto/widgets-kit/name";

export interface ComparedName {
  /** La clave bajo `widgets.shared.comparedName`: nunca una que no sea cierta. */
  readonly kind: WidgetComparison["against"]["kind"] | "other";
  /** El de la medida contra la que se compara; vacío en lo demás. */
  readonly name: string;
}

export function comparedName(
  comparison: WidgetComparison,
  main: WidgetResult,
  showPeriods: boolean,
): ComparedName {
  const { kind, field } = comparison.against;
  if (kind === "measure") {
    // Sin rótulo, por su campo: así se nombra también su propia serie.
    const column = main.columns.find((c) => c.name === field);
    const name = columnLabel(column, field ?? null);
    return name === null ? { kind: "other", name: "" } : { kind, name };
  }
  // Un tramo suelto o un calendario propio solo se pueden decir por sus fechas.
  const dated = kind === "shift" || kind === "calendar";
  if (dated && !(showPeriods && comparison.periods?.comparison)) return { kind: "other", name: "" };
  return { kind, name: "" };
}
