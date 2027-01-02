import type { WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { chartShape, largestOf } from "@mixto/widgets-kit/chart-shape";
import { chartPicks, pointSelection } from "@mixto/widgets-kit/control";
import { countUp } from "@mixto/widgets-kit/entrance";
import { Figure } from "@mixto/widgets-kit/figure";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import { columnLabel } from "@mixto/widgets-kit/name";
import { writers as makeWriters, toNumber } from "@mixto/widgets-kit/numbers";
import { written } from "@mixto/widgets-kit/parts";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { donutOption } from "./chart";
import { readDonut } from "./model";
import { readOptions } from "./options";

/**
 * The size of the total by how many characters it has: a long one is written smaller in a small ring,
 * whose side is the width of the cell these sizes look at.
 */
const totalSize = ({ length }: string): string => {
  if (length <= 6) return "text-title";
  return length <= 8
    ? "text-support @cell-sm:text-title"
    : "text-support @cell-sm:text-body @cell-md:text-title";
};

/**
 * The donut (ADR 0193): the parts of a total, with the total in the hole and, beside it, the list
 * of parts with their value and their share of the total. What does not add up (an average, a ratio)
 * has in the hole what the source says of everything, and no shares (ADR 0403). What is not greater
 * than zero is not drawn and it is said; what is below zero is still in the total. States are drawn by the viewer; every text comes from the language keys,
 * every number from the format function and every color from the theme (ADR 0173 and 0194).
 */
export default function Donut({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.donut");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const model = useMemo(
    () => (data ? readDonut(data, chosen.maxSlices) : null),
    [data, chosen.maxSlices],
  );
  const others = shared("others");
  const names = useMemo(() => {
    if (!model) return [];
    const writeName = write.of(model.categoryColumn);
    return model.slices.map((slice) => (slice.rest ? others : writeName(slice.name)));
  }, [model, write, others]);
  const seriesName = columnLabel(model?.valueColumn, shared("value"));
  // A single shape for the value of a part, by the largest thing the chart writes (the biggest
  // part, in its tooltip): the list writes it the same as the tooltip (ADR 0193). The total in the
  // hole is another figure and goes with its own shape.
  const shape = useMemo(
    () =>
      model
        ? chartShape(model.valueColumn, chosen, largestOf(model.slices.map((s) => s.value)))
        : null,
    [model, chosen],
  );
  const option = useMemo(
    () => (model ? donutOption(model, names, seriesName, chosen.shape, shape) : null),
    [model, names, seriesName, chosen.shape, shape],
  );
  // With interactions in `select`, a part is chosen with a click (ADR 0195 and 0205): it emits its
  // row and, as value, the field the donut draws. «Otros» has no row and is not chosen.
  const field = data?.main.slots.value?.[0];
  const selection = pointSelection(interactions);
  // The chart says in its accessible name that it is chosen with a click or a tap, not with the
  // keyboard (ADR 0205): the screen reader reads it on arriving.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  const onPick = chartPicks(selection, () => field);
  if (!model || !option) return null;
  const writeValue = write.inShape(shape);
  const writeTotal = write.value(model.valueColumn, chosen);
  // The same rule with which the layer writes a share on the canvas (ADR 0204).
  const share = write.share;
  const details = model.slices.map((slice) => {
    const value = writeValue(slice.raw);
    // What does not add up to the whole has no share: the value is not said as if it were one.
    if (slice.share === null) {
      return chosen.legendValues === "both" || chosen.legendValues === "value" ? value : null;
    }
    const part = share(slice.share);
    const said = { both: t("legend", { value, share: part }), value, share: part, none: null };
    return said[chosen.legendValues];
  });
  // Each line of the list arrives when the ring gets to its part.
  let turned = 0;
  const arrivals = model.slices.map((slice) => {
    const at = turned;
    turned += slice.turn;
    return at;
  });
  // One the source could not give leaves the hole empty: another figure there would be a wrong one.
  const showTotal =
    chosen.showTotal &&
    chosen.shape === "donut" &&
    model.slices.length > 0 &&
    toNumber(model.whole) !== null;

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {model.slices.length === 0 ? (
        <p className="m-0 text-caption text-muted-foreground">{t("nothing")}</p>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 @cell-lg:flex-row">
          <div className="relative flex min-h-0 min-w-0 flex-1">
            <WidgetChart
              option={option}
              label={chartLabel(t(model.adds ? "label" : "labelApart"))}
              locale={locale}
              format={format}
              onPick={onPick}
            />
            {showTotal ? (
              <p className="pointer-events-none absolute inset-0 m-0 flex items-center justify-center text-center">
                <span className="@container flex aspect-square h-full max-w-full flex-col items-center justify-center">
                  <Figure
                    text={writeTotal(model.whole)}
                    count={countUp(model.whole, writeTotal)}
                    size={`${totalSize(writeTotal(model.whole))} font-emphasis`}
                    wholeUnit
                  />
                  <span className="text-caption text-muted-foreground">
                    {written(chosen.totalLabel) ?? shared("whole", { kind: model.kind })}
                  </span>
                </span>
              </p>
            ) : null}
          </div>
          {chosen.showLegend ? (
            <div className="min-w-0 @cell-lg:w-1/2 @cell-lg:self-center">
              <ChartLegend names={names} details={details} arrivals={arrivals} list />
            </div>
          ) : null}
        </div>
      )}
      {model.over > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {shared("partsOver", { count: model.over })}
        </p>
      ) : null}
      {model.below.count > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {shared("partsBelow", {
            count: model.below.count,
            value: writeTotal(-model.below.value),
          })}
        </p>
      ) : null}
      {model.skipped > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t("skipped", { count: model.skipped })}
        </p>
      ) : null}
    </div>
  );
}
