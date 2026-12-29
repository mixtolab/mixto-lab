import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { pointSelection } from "@mixto/widgets-kit/control";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import {
  partsOf,
  type SeriesPlan,
  seriesFields,
  seriesOption,
  seriesPick,
} from "@mixto/widgets-kit/series";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { comparedName } from "./compared-name";
import { type LineOptions, readOptions } from "./options";

/** Qué se dibuja: una línea por columna de `values`, con su proyección si la tiene. */
export function linePlan(main: WidgetResult, chosen: LineOptions): SeriesPlan {
  // Cada proyección continúa el valor que ocupa su mismo lugar; un valor sin pareja va sin ella.
  const projections = main.slots.projection?.length ?? 0;
  const parts = partsOf(main, "values", chosen.names, {
    type: "line",
    projection: null,
    valueAxis: 0,
    stack: chosen.area === "stacked" ? "values" : null,
    area: chosen.area !== "none",
  });
  return {
    axis: "axis",
    series: parts.map((part) => ({
      ...part,
      tone: chosen.styles[part.position],
      projection: part.position < projections ? "projection" : part.projection,
    })),
    valueAxes: [{ slot: "values", form: chosen.form }],
    horizontal: false,
    marks: chosen.marks,
    endValues: chosen.endValues,
    // A stack is read by its height, so it keeps its zero.
    fromZero: chosen.fromZero || chosen.area === "stacked",
  };
}

/**
 * Línea y área (ADR 0192): el gráfico llena la celda y la leyenda va arriba, con los nombres
 * enteros. Los estados los dibuja el visor; los colores, el punteado de la proyección y el estilo
 * de las marcas, la capa con el tema; los números, la función de formato (ADR 0194).
 */
export default function LineChart({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.lineChart");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const main = data?.main;
  const write = useMemo(() => makeWriters(format), [format]);
  // Cada serie con su comparación lleva el nombre de contra qué es (ADR 0264).
  const plan = useMemo(() => {
    if (!main) return null;
    const drawn = linePlan(main, chosen);
    const { comparison } = main;
    const writeDay = write.of({ name: "from", type: "date", role: null });
    const day = (value: string | undefined) => (value === undefined ? "" : writeDay(value));
    // Sin `compared`, la línea de la comparación no se dibuja.
    if (!chosen.showCompared || comparison === undefined || "failed" in comparison) return drawn;
    const { kind, name } = comparedName(comparison, main, chosen.showPeriods);
    const from = day(comparison.periods?.comparison?.from);
    const to = day(comparison.periods?.comparison?.to);
    return {
      ...drawn,
      series: drawn.series.map((part) => ({
        ...part,
        compared: shared(`comparedName.${kind}`, { series: part.name, from, to, name }),
      })),
    };
  }, [main, chosen, shared, write]);
  const { currency } = format.environment;
  const option = useMemo(
    () => (main && plan ? seriesOption(main, plan, currency) : null),
    [main, plan, currency],
  );
  // Con interacciones en `select`, un punto o una categoría se elige con un clic (ADR 0205).
  const selection = pointSelection(interactions);
  const onPick = main && plan ? seriesPick(selection, seriesFields(main, plan)) : undefined;
  // Hasta la tarea 22 el gráfico no se elige con el teclado, y el nombre lo dice.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  if (!plan || !option) return null;
  const names = plan.series.map((part) => part.name);
  if (names.length === 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {chosen.showLegend && names.length > 1 ? (
        <ChartLegend names={names} lines={plan.series.map((part) => part.tone)} />
      ) : null}
      {plan.series.some((part) => part.projection !== null) ? (
        <p className="m-0 text-caption text-muted-foreground">{t("projected")}</p>
      ) : null}
      {/* Sin la línea comparada no hay de qué dar las fechas. */}
      {main && chosen.showCompared ? (
        <ComparisonNote result={main} write={write} t={shared} showPeriods={chosen.showPeriods} />
      ) : null}
      <WidgetChart
        option={option}
        label={chartLabel(t("label", { series: names.join(", ") }))}
        locale={locale}
        format={format}
        onPick={onPick}
      />
    </div>
  );
}
