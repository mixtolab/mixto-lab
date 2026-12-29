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
 * The declarative chart (ADR 0210). If the specification cannot be drawn with what arrived, the
 * cell shows the catalog's error state (D5) with the field and the why, and draws nothing halfway.
 * Colors and marks are set by the layer with the theme; numbers, by the format function. With two
 * layers or more the legend always goes (chart rules, ADR 0198).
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
  // Until task 22 the chart is not chosen with the keyboard, and the name says so.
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
