"use client";

import type { ChartOption } from "@mixto/charts";
import { ChartCanvas } from "@mixto/widgets-kit/chart";
import { useLocale } from "next-intl";
import { useChartValues } from "./chart-format";

/**
 * A chart on a screen of the app, with its name in view. The drawing is that of the common piece
 * (`ChartCanvas`, ADR 0194), the same one widgets use: it receives data and layout in `option`,
 * which is built once per data change (`useMemo`); the colors, the font and its size are set by the
 * layer with the active theme, and numbers and dates are written with the workspace format. The box
 * is defined by `className`, which has to give it height.
 */
export function Chart({
  option,
  label,
  className,
}: {
  option: ChartOption;
  /** The name of the chart for whoever does not see it. */
  label: string;
  className: string;
}) {
  const locale = useLocale();
  const values = useChartValues();
  return (
    <figure aria-label={label} className="flex min-w-0 flex-col gap-2">
      <figcaption className="text-body font-emphasis">{label}</figcaption>
      <ChartCanvas option={option} values={values} locale={locale} className={className} />
    </figure>
  );
}
