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
 * El árbol de rectángulos (ADR 0193): las partes de un total, en uno o dos niveles, con el área de
 * cada una según su valor. Cada rectángulo dice su valor, su parte del total o solo su nombre
 * (ADR 0204); el aviso dice siempre el valor. Lo que no es mayor que cero no se dibuja y se dice.
 * Los estados los dibuja el visor; todo texto sale de las claves de idioma, todo número de la
 * función de formato y todo color del tema (ADR 0173 y 0194).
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
    () => (data ? readTreemap(data.main, chosen.maxItems) : null),
    [data, chosen.maxItems],
  );
  const others = shared("others");
  const option = useMemo(() => {
    if (!model) return null;
    const writeGroup = write.of(model.groupColumn);
    const writeItem = write.of(model.itemColumn);
    // Lo mayor que el gráfico escribe: un grupo en su aviso o, con un nivel, un rectángulo.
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
      chosen.labels,
      chartShape(model.valueColumn, chosen, largest),
    );
  }, [model, write, others, shared, chosen]);
  // Con interacciones en `select`, un rectángulo se elige con un clic (ADR 0195 y 0205): emite su
  // fila y, como valor, el campo del valor. Un grupo y «Otros» no tienen fila y no se eligen.
  const field = data?.main.slots.value?.[0];
  const selection = pointSelection(interactions);
  // El gráfico dice en su nombre accesible que se elige con un clic o un toque, no con el
  // teclado (ADR 0205): el lector de pantalla lo lee al llegar.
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
          label={chartLabel(t("label"))}
          locale={locale}
          format={format}
          onPick={onPick}
        />
      )}
      {model.skipped > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t("skipped", { count: model.skipped })}
        </p>
      ) : null}
    </div>
  );
}
