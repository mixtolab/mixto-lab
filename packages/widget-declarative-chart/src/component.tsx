import { DataState } from "@mixto/ui";
import type { WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { pointSelection } from "@mixto/widgets-kit/control";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import { seriesFields, seriesPick } from "@mixto/widgets-kit/series";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { compileSpec } from "./compile";
import { readOptions } from "./options";

/**
 * El gráfico declarativo (ADR 0210). Si la especificación no se puede dibujar con lo que llegó, la
 * celda muestra el estado de error del catálogo (D5) con el campo y el porqué, y no dibuja nada a
 * medias. Los colores y las marcas los pone la capa con el tema; los números, la función de
 * formato. Con dos capas o más siempre va la leyenda (reglas de los gráficos, ADR 0198).
 */
export default function DeclarativeChart({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.declarativeChart");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const main = data?.main;
  const { currency } = format.environment;
  const compiled = useMemo(
    () => (main ? compileSpec(main, chosen, options, currency) : null),
    [main, chosen, options, currency],
  );
  const selection = pointSelection(interactions);
  if (!main || !compiled) return null;
  if (!compiled.ok) {
    const { reason, field, params } = compiled.problem;
    return (
      <DataState
        kind="error"
        fill
        title={t("problemTitle")}
        body={t(`problems.${reason}`, { ...params, field })}
      />
    );
  }
  const { plan, option } = compiled;
  const names = plan.series.map((part) => part.name);
  const onPick = seriesPick(selection, seriesFields(main, plan));
  // Hasta la tarea 22 el gráfico no se elige con el teclado, y el nombre lo dice.
  const label = t("label", { series: names.join(", ") });
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {names.length > 1 ? <ChartLegend names={names} /> : null}
      <WidgetChart
        option={option}
        label={selection ? shared("pickByPointer", { chart: label }) : label}
        locale={locale}
        format={format}
        onPick={onPick}
      />
    </div>
  );
}
