import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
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
import { type ComboOptions, readOptions } from "./options";

/**
 * What is drawn: first the bars, on the left axis, and then the lines, on the right one, each with
 * its projection if it has one. The marks go on the first bar and an annotation names its series by
 * the place in that order.
 */
export function comboPlan(
  main: WidgetResult,
  chosen: ComboOptions,
  withCalculation?: NameWithCalculation,
): SeriesPlan {
  const projections = main.slots.projection?.length ?? 0;
  const bars = partsOf(main, "bars", chosen.barNames, {
    type: "bar",
    projection: null,
    valueAxis: 0,
    stack: chosen.stacked ? "bars" : null,
    area: false,
  });
  const lines = partsOf(main, "lines", chosen.lineNames, {
    type: "line",
    projection: null,
    valueAxis: 1,
    stack: null,
    area: false,
  }).map((part) => (part.position < projections ? { ...part, projection: "projection" } : part));
  return {
    axis: "axis",
    series: tellApart(main, [...bars, ...lines], withCalculation),
    valueAxes: [
      { slot: "bars", form: chosen.leftForm },
      { slot: "lines", form: chosen.rightForm },
    ],
    horizontal: false,
    marks: chosen.marks,
    smooth: chosen.smooth,
  };
}

/**
 * The two-axis combo (ADR 0192): the chart fills the cell and the legend goes on top, with whole
 * names. States are drawn by the viewer; colors, the dotting of the projection and mark style, by
 * the layer with the theme; numbers, by the format function (ADR 0194).
 */
export default function ComboChart({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.comboChart");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const main = data?.main;
  const plan = useMemo(
    () =>
      main
        ? comboPlan(main, chosen, (name, agg) => shared("seriesCalculation", { name, agg }))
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
      {chosen.showLegend && names.length > 1 ? <ChartLegend names={names} /> : null}
      {plan.series.some((part) => part.projection !== null) ? (
        <p className="m-0 text-caption text-muted-foreground">{t("projected")}</p>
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
