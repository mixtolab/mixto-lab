/**
 * Lo que un widget dice de su comparación (ADR 0264): contra qué fechas es, si el período actual
 * todavía no termina, o que no se pudo. Un período en curso se compara con el otro entero (ADR
 * 0162): sin decirlo, una venta pareja se leería como una caída.
 *
 * Los textos llegan en el idioma de la persona, y las fechas se escriben como las del espacio.
 * Comparar contra otra medida no tiene períodos: no hay nada que decir.
 */
import type { WidgetResult } from "@mixto/widgets";
import type { Writers } from "./numbers";

export interface ComparisonNoteProps {
  readonly result: WidgetResult;
  readonly write: Writers;
  /** Los textos comunes de los widgets (`widgets.shared`). */
  readonly t: (
    key: "compareFailed" | "comparedPeriod" | "comparedInProgress",
    values?: { readonly from: string; readonly to: string },
  ) => string;
  readonly className?: string | undefined;
  /** Quien arma la página puede no decir las fechas. Que no se pudo comparar se dice siempre. */
  readonly showPeriods?: boolean | undefined;
}

export function ComparisonNote({
  result,
  write,
  t,
  className = "",
  showPeriods = true,
}: ComparisonNoteProps) {
  const comparison = result.comparison;
  if (comparison === undefined) return null;
  let text: string;
  if ("failed" in comparison) text = t("compareFailed");
  else {
    if (!showPeriods) return null;
    const range = comparison.periods?.comparison;
    if (range === undefined || range === null) return null;
    const writeDay = write.of({ name: "from", type: "date", role: null });
    text = t(comparison.periods?.inProgress ? "comparedInProgress" : "comparedPeriod", {
      from: writeDay(range.from),
      to: writeDay(range.to),
    });
  }
  return <p className={`m-0 text-caption text-muted-foreground ${className}`}>{text}</p>;
}
