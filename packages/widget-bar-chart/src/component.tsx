import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CellAside } from "@mixto/widgets-kit/cell-head";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { pointSelection } from "@mixto/widgets-kit/control";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import {
  type NameWithCalculation,
  partsOf,
  type SeriesPlan,
  seriesFields,
  seriesOption,
  seriesPick,
  tellApart,
} from "@mixto/widgets-kit/series";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { type BarOptions, readOptions } from "./options";

/** What is drawn: one series of bars per column of `values`. */
export function barPlan(
  main: WidgetResult,
  chosen: BarOptions,
  withCalculation?: NameWithCalculation,
): SeriesPlan {
  const parts = partsOf(main, "values", chosen.names, {
    type: "bar",
    projection: null,
    valueAxis: 0,
    stack: chosen.stacked ? "values" : null,
    area: false,
    bySign: chosen.bySign,
  });
  return {
    axis: "axis",
    series: tellApart(main, parts, withCalculation),
    valueAxes: [{ slot: "values", form: chosen.form }],
    horizontal: chosen.horizontal,
    marks: chosen.marks,
    showValueAxis: chosen.showValueAxis,
  };
}

/**
 * Bars (ADR 0192): the chart fills the cell and the legend goes on top, with whole names. States
 * are drawn by the viewer; colors and mark style, by the layer with the theme; numbers, by the
 * format function (ADR 0194).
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
  const plan = useMemo(
    () =>
      main
        ? barPlan(main, chosen, (name, agg) => shared("seriesCalculation", { name, agg }))
        : null,
    [main, chosen, shared],
  );
  const { currency } = format.environment;
  const option = useMemo(
    () => (main && plan ? seriesOption(main, plan, currency) : null),
    [main, plan, currency],
  );
  // With interactions in `select`, a point or a category is chosen with a click (ADR 0205).
  const selection = pointSelection(interactions);
  const onPick = main && plan ? seriesPick(selection, seriesFields(main, plan)) : undefined;
  // Until task 22 the chart is not chosen with the keyboard, and the name says so.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  if (!plan || !option) return null;
  const names = plan.series.map((part) => part.name);
  if (names.length === 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {chosen.note === "" ? null : (
        <CellAside>
          <span className="text-caption text-muted-foreground">{chosen.note}</span>
        </CellAside>
      )}
      {chosen.showLegend && names.length > 1 ? <ChartLegend names={names} /> : null}
      <WidgetChart
        option={option}
        label={chartLabel(t("label", { series: names.join(", ") }))}
        locale={locale}
        format={format}
        onPick={onPick}
        low={!chosen.showValueAxis}
      />
    </div>
  );
}
