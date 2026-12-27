import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { pointSelection } from "@mixto/widgets-kit/control";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import {
  partsOf,
  type SeriesPlan,
  seriesFields,
  seriesOption,
  seriesPick,
} from "@mixto/widgets-kit/series";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { type BarOptions, readOptions } from "./options";

/** Qué se dibuja: una serie de barras por columna de `values`. */
export function barPlan(main: WidgetResult, chosen: BarOptions): SeriesPlan {
  return {
    axis: "axis",
    series: partsOf(main, "values", chosen.names, {
      type: "bar",
      projection: null,
      valueAxis: 0,
      stack: chosen.stacked ? "values" : null,
      area: false,
    }),
    valueAxes: [{ slot: "values", form: chosen.form }],
    horizontal: chosen.horizontal,
    marks: chosen.marks,
  };
}

/**
 * Barras (ADR 0192): el gráfico llena la celda y la leyenda va arriba, con los nombres enteros.
 * Los estados los dibuja el visor; los colores y el estilo de las marcas, la capa con el tema; los
 * números, la función de formato (ADR 0194).
 */
export default function BarChart({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.barChart");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const main = data?.main;
  const plan = useMemo(() => (main ? barPlan(main, chosen) : null), [main, chosen]);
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
      {chosen.showLegend && names.length > 1 ? <ChartLegend names={names} /> : null}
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
