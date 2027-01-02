import type { ChartPick } from "@mixto/charts";
import type { WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { chartPicks, type PointSelection, pointSelection } from "@mixto/widgets-kit/control";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import { columnLabel } from "@mixto/widgets-kit/name";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { percentBarsOption } from "./chart";
import { type PercentBarsModel, readPercentBars } from "./model";
import { readOptions } from "./options";

/**
 * The click on the 100 % bars (ADR 0205). A segment of a single row is chosen and emits its row
 * and, as value, the field of its measure: without the series slot, each series is a measure; with
 * it, all add the first. A whole category (`series: null`) is chosen only without the series slot,
 * when the layer finds that all its segments are the same row. With the slot each segment is
 * another row, and a segment without a row (several rows, or «Otros») does not say which: the layer
 * would deliver the row of the only segment that declares it, that of a series nobody touched.
 */
export function percentBarsPicks(
  model: PercentBarsModel | null,
  fields: readonly string[],
  selection: PointSelection | null,
): ((pick: ChartPick) => void) | undefined {
  const picks = chartPicks(selection, (at) => {
    const series = model?.series[at];
    return series ? fields[series.measure] : undefined;
  });
  if (!picks || model?.seriesColumn === undefined) return picks;
  return (pick) => {
    if (pick.series !== null) picks(pick);
  };
}

/**
 * The 100 % bars (ADR 0193): each bar is a category and its segments, the share of each series. A
 * negative value does not compose: it enters no bar and it is said. States are drawn by the viewer;
 * every text comes from the language keys, every number from the format function and every color
 * from the theme (ADR 0173 and 0194).
 */
export default function PercentBars({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.percentBars");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const model = useMemo(
    () => (data ? readPercentBars(data, chosen.maxCategories, chosen.maxSeries) : null),
    [data, chosen.maxCategories, chosen.maxSeries],
  );
  const others = shared("others");
  const seriesNames = useMemo(() => {
    if (!model) return [];
    const writeSeries = write.of(model.seriesColumn);
    // A series that is a measure is called like its column for whoever looks; without a label, by
    // its place, never by the technical name (ADR 0193).
    return model.series.map((series, index) =>
      series.rest
        ? others
        : series.fromMeasure
          ? columnLabel(series.column, shared("seriesNumber", { number: index + 1 }))
          : writeSeries(series.name),
    );
  }, [model, write, others, shared]);
  const option = useMemo(() => {
    if (!model) return null;
    const writeCategory = write.of(model.categoryColumn);
    const categories = model.categories.map((category) =>
      category.rest ? others : writeCategory(category.name),
    );
    return percentBarsOption(model, categories, seriesNames, chosen.orientation, chosen.showLabels);
  }, [model, write, others, seriesNames, chosen.orientation, chosen.showLabels]);
  const selection = pointSelection(interactions);
  // Without a series dimension, each series is a measure: in different currencies or units they do
  // not make a whole, and no share can be said.
  const mixed =
    model !== null &&
    !write.comparable(...model.series.filter((s) => s.fromMeasure).map((s) => s.column));
  // The chart says in its accessible name that it is chosen with a click or a tap, not with the
  // keyboard (ADR 0205): the screen reader reads it on arriving.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  const onPick = percentBarsPicks(model, data?.main.slots.values ?? [], selection);
  if (!model || !option) return null;
  if (mixed) {
    return <p className="m-0 text-body text-muted-foreground">{t("otherUnit")}</p>;
  }
  if (model.apart && model.categories.length > 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("apart")}</p>;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {model.categories.length === 0 || model.series.length === 0 ? (
        <p className="m-0 text-caption text-muted-foreground">{t("nothing")}</p>
      ) : (
        <>
          {chosen.showLegend ? <ChartLegend names={seriesNames} /> : null}
          <WidgetChart
            option={option}
            label={chartLabel(t("label"))}
            locale={locale}
            format={format}
            onPick={onPick}
          />
        </>
      )}
      {model.over > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {shared("partsOver", { count: model.over })}
        </p>
      ) : null}
      {model.negatives > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t("negatives", { count: model.negatives })}
        </p>
      ) : null}
    </div>
  );
}
