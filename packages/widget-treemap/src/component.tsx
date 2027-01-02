import type { WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { chartShape } from "@mixto/widgets-kit/chart-shape";
import { chartPicks, pointSelection } from "@mixto/widgets-kit/control";
import { columnLabel } from "@mixto/widgets-kit/name";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { treemapOption } from "./chart";
import { readTreemap } from "./model";
import { readOptions } from "./options";

/**
 * The treemap (ADR 0193): the parts of a total, in one or two levels, with the area of each
 * according to its value. Each rectangle says its value, its share of the total or only its name
 * (ADR 0204); the tooltip always says the value. What is not greater than zero is not drawn and it
 * is said. States are drawn by the viewer; every text comes from the language keys, every number
 * from the format function and every color from the theme (ADR 0173 and 0194).
 */
export default function Treemap({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.treemap");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const model = useMemo(
    () => (data ? readTreemap(data, chosen.maxItems) : null),
    [data, chosen.maxItems],
  );
  const others = shared("others");
  const option = useMemo(() => {
    if (!model) return null;
    const writeGroup = write.of(model.groupColumn);
    const writeItem = write.of(model.itemColumn);
    // The largest thing the chart writes: a group in its tooltip or, with one level, a rectangle.
    const written =
      model.levels === 2
        ? model.groups.map((group) => group.value)
        : model.groups.flatMap((group) => group.leaves.map((leaf) => leaf.value));
    const largest = Math.max(0, ...written);
    return treemapOption(
      model,
      {
        groups: model.groups.map((group) => (group.rest ? others : writeGroup(group.name))),
        leaves: model.groups.map((group) =>
          group.leaves.map((leaf) => (leaf.rest ? others : writeItem(leaf.name))),
        ),
      },
      { value: shared("value"), label: columnLabel(model.valueColumn, null) },
      // What does not add up to the whole has no share, and only its name is said (ADR 0403).
      !model.adds && chosen.labels === "share" ? "name" : chosen.labels,
      chartShape(model.valueColumn, chosen, largest),
    );
  }, [model, write, others, shared, chosen]);
  // With interactions in `select`, a rectangle is chosen with a click (ADR 0195 and 0205): it emits
  // its row and, as value, the value field. A group and «Otros» have no row and are not chosen.
  const field = data?.main.slots.value?.[0];
  const selection = pointSelection(interactions);
  // The chart says in its accessible name that it is chosen with a click or a tap, not with the
  // keyboard (ADR 0205): the screen reader reads it on arriving.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  const onPick = chartPicks(selection, () => field);
  if (!model || !option) return null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {model.groups.length === 0 ? (
        <p className="m-0 text-caption text-muted-foreground">{t("nothing")}</p>
      ) : (
        <WidgetChart
          option={option}
          label={chartLabel(t(model.adds ? "label" : "labelApart"))}
          locale={locale}
          format={format}
          onPick={onPick}
        />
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
            value: write.value(model.valueColumn, chosen)(-model.below.value),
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
