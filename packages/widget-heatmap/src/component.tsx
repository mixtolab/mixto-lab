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
 * El mapa de calor (ADR 0193): una medida en el cruce de dos dimensiones, con su color en la escala
 * secuencial del tema. Lo que no se dibuja (filas sin valor, cruces repetidos, columnas y filas
 * pasado el tope) se dice debajo. Los estados los dibuja el visor; todo texto sale de las claves
 * de idioma, todo número de la función de formato y todo color del tema (ADR 0173 y 0194).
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
  // Con interacciones en `select`, una celda se elige con un clic (ADR 0195 y 0205): emite su fila
  // y, como valor, el campo del valor.
  const field = data?.main.slots.value?.[0];
  const selection = pointSelection(interactions);
  // El gráfico dice en su nombre accesible que se elige con un clic o un toque, no con el
  // teclado (ADR 0205): el lector de pantalla lo lee al llegar.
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
