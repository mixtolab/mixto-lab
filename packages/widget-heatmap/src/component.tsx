import type { WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { chartShape } from "@mixto/widgets-kit/chart-shape";
import { useChartTheme } from "@mixto/widgets-kit/chart-theme";
import { chartPicks, pointSelection } from "@mixto/widgets-kit/control";
import { columnLabel } from "@mixto/widgets-kit/name";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { heatmapOption } from "./chart";
import { readHeatmap } from "./model";
import { readOptions } from "./options";

/**
 * The heat map (ADR 0193): a measure at the crossing of two dimensions, with its color on the
 * theme's sequential scale. What is not drawn (rows without value, repeated crossings, columns and
 * rows past the cap) is said below. States are drawn by the viewer; every text comes from the
 * language keys, every number from the format function and every color from the theme (ADR 0173 and
 * 0194).
 */
export default function Heatmap({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.heatmap");
  const shared = useTranslations("widgets.shared");
  const theme = useChartTheme();
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const model = useMemo(
    () =>
      data ? readHeatmap(data.main, chosen.scaleFrom, chosen.maxColumns, chosen.maxRows) : null,
    [data, chosen.scaleFrom, chosen.maxColumns, chosen.maxRows],
  );
  const option = useMemo(() => {
    if (!model) return null;
    const writeX = write.of(model.xColumn);
    const writeY = write.of(model.yColumn);
    const largest = Math.max(Math.abs(model.min ?? 0), Math.abs(model.max ?? 0));
    return heatmapOption(
      model,
      {
        xs: model.xs.map((x) => writeX(x)),
        ys: model.ys.map((y) => writeY(y)),
        seriesName: columnLabel(model.valueColumn, shared("value")),
      },
      chosen.showValues,
      chosen.showScale,
      chartShape(model.valueColumn, chosen, largest),
      { space: theme.space, letter: theme.font.size },
    );
  }, [model, write, shared, chosen, theme]);
  // With interactions in `select`, a cell is chosen with a click (ADR 0195 and 0205): it emits its
  // row and, as value, the value field.
  const field = data?.main.slots.value?.[0];
  const selection = pointSelection(interactions);
  // The chart says in its accessible name that it is chosen with a click or a tap, not with the
  // keyboard (ADR 0205): the screen reader reads it on arriving.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  const onPick = chartPicks(selection, () => field);
  if (!model || !option) return null;
  const notes = [
    model.skipped > 0 ? t("skipped", { count: model.skipped }) : null,
    model.repeated > 0 ? t("repeated", { count: model.repeated }) : null,
    model.hiddenColumns > 0 ? t("hiddenColumns", { count: model.hiddenColumns }) : null,
    model.hiddenRows > 0 ? t("hiddenRows", { count: model.hiddenRows }) : null,
  ].filter((note) => note !== null);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {model.cells.length === 0 ? (
        <p className="m-0 text-caption text-muted-foreground">{t("nothing")}</p>
      ) : (
        <WidgetChart
          option={option}
          label={chartLabel(t("label"))}
          locale={locale}
          format={format}
          onPick={onPick}
        />
      )}
      {notes.map((note) => (
        <p key={note} className="m-0 text-caption text-muted-foreground">
          {note}
        </p>
      ))}
    </div>
  );
}
