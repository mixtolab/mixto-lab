import type { WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { chartShape, largestOf } from "@mixto/widgets-kit/chart-shape";
import { chartPicks, pointSelection } from "@mixto/widgets-kit/control";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import { columnLabel } from "@mixto/widgets-kit/name";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import { written } from "@mixto/widgets-kit/parts";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { donutOption } from "./chart";
import { readDonut } from "./model";
import { readOptions } from "./options";

/**
 * La dona (ADR 0193): las partes de un total, con el total en el hueco y, al lado, la lista de
 * partes con su valor y su parte del total. Lo que no es mayor que cero no se dibuja y se dice.
 * Los estados los dibuja el visor; todo texto sale de las claves de idioma, todo número de la
 * función de formato y todo color del tema (ADR 0173 y 0194).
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
    () => (data ? readDonut(data.main, chosen.maxSlices) : null),
    [data, chosen.maxSlices],
  );
  const others = shared("others");
  const names = useMemo(() => {
    if (!model) return [];
    const writeName = write.of(model.categoryColumn);
    return model.slices.map((slice) => (slice.rest ? others : writeName(slice.name)));
  }, [model, write, others]);
  const seriesName = columnLabel(model?.valueColumn, shared("value"));
  // Una sola forma para el valor de una parte, por lo mayor que el gráfico escribe (la parte más
  // grande, en su aviso): la lista la escribe igual que el aviso (ADR 0193). El total del hueco es
  // otra cifra y va con su propia forma.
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
  // Con interacciones en `select`, una parte se elige con un clic (ADR 0195 y 0205): emite su fila
  // y, como valor, el campo que dibuja la dona. «Otros» no tiene fila y no se elige.
  const field = data?.main.slots.value?.[0];
  const selection = pointSelection(interactions);
  // El gráfico dice en su nombre accesible que se elige con un clic o un toque, no con el
  // teclado (ADR 0205): el lector de pantalla lo lee al llegar.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  const onPick = chartPicks(selection, () => field);
  if (!model || !option) return null;
  const writeValue = write.inShape(shape);
  const writeTotal = write.value(model.valueColumn, chosen);
  // La misma regla con que la capa escribe una parte en el lienzo (ADR 0204).
  const share = write.share;
  const details = model.slices.map((slice) => {
    const value = writeValue(slice.raw);
    const part = share(slice.share);
    const said = { both: t("legend", { value, share: part }), value, share: part, none: null };
    return said[chosen.legendValues];
  });
  const showTotal = chosen.showTotal && chosen.shape === "donut" && model.slices.length > 0;

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {model.slices.length === 0 ? (
        <p className="m-0 text-caption text-muted-foreground">{t("nothing")}</p>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 @cell-lg:flex-row">
          <div className="relative flex min-h-0 min-w-0 flex-1">
            <WidgetChart
              option={option}
              label={chartLabel(t("label"))}
              locale={locale}
              format={format}
              onPick={onPick}
            />
            {showTotal ? (
              <p className="pointer-events-none absolute inset-0 m-0 flex flex-col items-center justify-center text-center">
                <span className="numeric font-emphasis text-title text-foreground">
                  {writeTotal(model.rawTotal)}
                </span>
                <span className="text-caption text-muted-foreground">
                  {written(chosen.totalLabel) ?? t("total")}
                </span>
              </p>
            ) : null}
          </div>
          {chosen.showLegend ? (
            <div className="min-w-0 @cell-lg:w-1/2 @cell-lg:self-center">
              <ChartLegend names={names} details={details} list />
            </div>
          ) : null}
        </div>
      )}
      {model.skipped > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t("skipped", { count: model.skipped })}
        </p>
      ) : null}
    </div>
  );
}
