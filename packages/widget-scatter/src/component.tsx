import type { ChartPick } from "@mixto/charts";
import type { WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { chartShape, largestOf } from "@mixto/widgets-kit/chart-shape";
import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import { chartPicks, type PointSelection, pointSelection } from "@mixto/widgets-kit/control";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import { columnLabel } from "@mixto/widgets-kit/name";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import { written } from "@mixto/widgets-kit/parts";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { scatterOption } from "./chart";
import { readScatter } from "./model";
import { QUADRANTS, type Quadrant, readOptions } from "./options";

/**
 * The click on a point (ADR 0195 and 0205): it emits only its row. A point is two measures, not
 * one, and neither of the two is «what was chosen»: it sends neither the x field nor the y one.
 */
export function scatterPicks(
  selection: PointSelection | null,
): ((pick: ChartPick) => void) | undefined {
  return chartPicks(selection, () => undefined);
}

/**
 * The scatter with quadrants (ADR 0193): one point per row with its two measures, one color per
 * group and two lines that split the drawing in four. Each quadrant can carry a name, and below it
 * is counted how many points fall in each one. What is not drawn (rows without their two measures,
 * points past the cap) is said below. States are drawn by the viewer; every text comes from the
 * language keys, every number from the format function and every color from the theme (ADR 0173 and
 * 0194).
 */
export default function Scatter({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.scatter");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const model = useMemo(
    () =>
      data
        ? readScatter(
            data.main,
            {
              x: { line: chosen.xLine, value: chosen.xValue },
              y: { line: chosen.yLine, value: chosen.yValue },
            },
            chosen.maxPoints,
            chosen.maxGroups,
          )
        : null,
    [data, chosen],
  );
  const others = shared("others");
  const groupNames = useMemo(() => {
    if (!model) return [];
    const writeGroup = write.of(model.groupColumn);
    return model.groups.map((group) =>
      group.rest
        ? others
        : model.groupColumn
          ? writeGroup(group.name)
          : columnLabel(model.yColumn, shared("value")),
    );
  }, [model, write, others, shared]);
  const option = useMemo(() => {
    if (!model) return null;
    const writeLabel = write.of(model.labelColumn);
    const points = model.groups.flatMap((group) => group.points);
    return scatterOption(
      model,
      {
        groups: groupNames,
        points: model.groups.map((group) =>
          group.points.map((point) =>
            model.labelColumn && point.label !== null && point.label !== undefined
              ? writeLabel(point.label)
              : null,
          ),
        ),
        quadrants: {
          topRight: written(chosen.topRight),
          topLeft: written(chosen.topLeft),
          bottomLeft: written(chosen.bottomLeft),
          bottomRight: written(chosen.bottomRight),
        },
      },
      {
        x: chartShape(
          model.xColumn,
          { ...DEFAULT_FORM, decimals: chosen.xDecimals },
          largestOf(points.map((point) => point.x)),
        ),
        y: chartShape(
          model.yColumn,
          { ...DEFAULT_FORM, decimals: chosen.yDecimals },
          largestOf(points.map((point) => point.y)),
        ),
      },
    );
  }, [model, write, groupNames, chosen]);
  const selection = pointSelection(interactions);
  // The chart says in its accessible name that it is chosen with a click or a tap, not with the
  // keyboard (ADR 0205): the screen reader reads it on arriving.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  const onPick = scatterPicks(selection);
  if (!model || !option) return null;
  const quadrantName = (quadrant: Quadrant) =>
    written(chosen[quadrant]) ?? t(`quadrants.${quadrant}`);
  const { counts } = model;
  const notes = [
    model.skipped > 0 ? t("skipped", { count: model.skipped }) : null,
    model.hidden > 0 ? t("hidden", { count: model.hidden }) : null,
  ].filter((note) => note !== null);
  const showLegend = chosen.showLegend && model.groupColumn !== undefined && model.drawn > 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {model.drawn === 0 ? (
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
      {showLegend ? <ChartLegend names={groupNames} /> : null}
      {chosen.showCounts && counts && model.drawn > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-caption text-muted-foreground">
          {QUADRANTS.map((quadrant) => (
            <li key={quadrant}>
              {t("count", { name: quadrantName(quadrant), count: counts[quadrant] })}
            </li>
          ))}
        </ul>
      ) : null}
      {notes.map((note) => (
        <p key={note} className="m-0 text-caption text-muted-foreground">
          {note}
        </p>
      ))}
    </div>
  );
}
