import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { pointSelection } from "@mixto/widgets-kit/control";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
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
import { comparedName } from "./compared-name";
import { type LineOptions, readOptions } from "./options";

/** What is drawn: one line per column of `values`, with its projection if it has one. */
export function linePlan(
  main: WidgetResult,
  chosen: LineOptions,
  withCalculation?: NameWithCalculation,
): SeriesPlan {
  // Each projection continues the value in its same place; a value without a pair goes without it.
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
    series: tellApart(main, parts, withCalculation).map((part) => ({
      ...part,
      tone: chosen.styles[part.position],
      color: chosen.colors[part.position],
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
 * Line and area (ADR 0192): the chart fills the cell and the legend goes on top, with whole names.
 * States are drawn by the viewer; colors, the dotting of the projection and mark style, by the
 * layer with the theme; numbers, by the format function (ADR 0194).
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
  // Each series with its comparison carries the name of what it is against (ADR 0264).
  const plan = useMemo(() => {
    if (!main) return null;
    const drawn = linePlan(main, chosen, (name, agg) => shared("seriesCalculation", { name, agg }));
    const { comparison } = main;
    const writeDay = write.of({ name: "from", type: "date", role: null });
    const day = (value: string | undefined) => (value === undefined ? "" : writeDay(value));
    // Without `compared`, the comparison line is not drawn.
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
      {chosen.showLegend && names.length > 1 ? (
        <ChartLegend
          names={names}
          lines={plan.series.map((part) => part.tone)}
          colors={plan.series.map((part) => part.color)}
        />
      ) : null}
      {plan.series.some((part) => part.projection !== null) ? (
        <p className="m-0 text-caption text-muted-foreground">{t("projected")}</p>
      ) : null}
      {/* Without the compared line there is nothing to give the dates of. */}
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
