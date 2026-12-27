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
 * El clic en las barras al 100 % (ADR 0205). Un tramo de una sola fila se elige y emite su fila y,
 * como valor, el campo de su medida: sin la ranura de series, cada serie es una medida; con ella,
 * todas suman la primera. Una categoría entera (`series: null`) solo se elige sin la ranura de
 * series, cuando la capa encuentra que todos sus tramos son la misma fila. Con la ranura cada
 * tramo es otra fila, y un tramo sin fila (varias filas, o «Otros») no dice de cuál: la capa
 * entregaría la fila del único tramo que la declara, la de una serie que nadie tocó.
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
 * Las barras al 100 % (ADR 0193): cada barra es una categoría y sus tramos, la parte de cada serie.
 * Un valor negativo no compone: no entra a ninguna barra y se dice. Los estados los dibuja el
 * visor; todo texto sale de las claves de idioma, todo número de la función de formato y todo
 * color del tema (ADR 0173 y 0194).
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
    () => (data ? readPercentBars(data.main, chosen.maxCategories, chosen.maxSeries) : null),
    [data, chosen.maxCategories, chosen.maxSeries],
  );
  const others = shared("others");
  const seriesNames = useMemo(() => {
    if (!model) return [];
    const writeSeries = write.of(model.seriesColumn);
    // Una serie que es una medida se llama como su columna para quien mira; sin rótulo, por su
    // lugar, nunca con el nombre técnico (ADR 0193).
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
  // Sin dimensión de series, cada serie es una medida: en monedas o unidades distintas no hacen un
  // todo, y ninguna parte se puede decir.
  const mixed =
    model !== null &&
    !write.comparable(...model.series.filter((s) => s.fromMeasure).map((s) => s.column));
  // El gráfico dice en su nombre accesible que se elige con un clic o un toque, no con el
  // teclado (ADR 0205): el lector de pantalla lo lee al llegar.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  const onPick = percentBarsPicks(model, data?.main.slots.values ?? [], selection);
  if (!model || !option) return null;
  if (mixed) {
    return <p className="m-0 text-body text-muted-foreground">{t("otherUnit")}</p>;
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
      {model.negatives > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t("negatives", { count: model.negatives })}
        </p>
      ) : null}
    </div>
  );
}
