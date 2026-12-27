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
 * El clic en un punto (ADR 0195 y 0205): emite solo su fila. Un punto son dos medidas, no una, y
 * ninguna de las dos es «lo elegido»: no manda el campo de x ni el de y.
 */
export function scatterPicks(
  selection: PointSelection | null,
): ((pick: ChartPick) => void) | undefined {
  return chartPicks(selection, () => undefined);
}

/**
 * La dispersión con cuadrantes (ADR 0193): un punto por fila con sus dos medidas, un color por
 * grupo y dos líneas que parten el dibujo en cuatro. Cada cuadrante puede llevar nombre, y debajo
 * se cuenta cuántos puntos caen en cada uno. Lo que no se dibuja (filas sin sus dos medidas,
 * puntos pasado el tope) se dice debajo. Los estados los dibuja el visor; todo texto sale de las
 * claves de idioma, todo número de la función de formato y todo color del tema (ADR 0173 y 0194).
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
  // El gráfico dice en su nombre accesible que se elige con un clic o un toque, no con el
  // teclado (ADR 0205): el lector de pantalla lo lee al llegar.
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
