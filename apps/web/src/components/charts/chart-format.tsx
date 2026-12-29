"use client";

/**
 * How the app charts write their numbers and dates (ADR 0164): the single function, with the
 * language, time zone and currency **of the workspace**, which arrive with the screen. What cannot
 * be written is said with the `format.reasons` keys, in the screen language. The marks of a time
 * axis fall in that same zone, with weeks from the day the workspace says (ADR 0169). The common
 * piece builds it, the same as for a widget (ADR 0194).
 */
import type { ChartValues } from "@mixto/charts";
import { useChartValues as useValues } from "@mixto/widgets-kit/chart";
import { useTranslations } from "next-intl";
import { useChartFormatEnvironment } from "./chart-format-provider";

/**
 * It is the same object while the format and texts do not change: a screen that is requested again
 * does not build the chart again.
 */
export function useChartValues(): ChartValues {
  return useValues(useChartFormatEnvironment(), useTranslations("format.reasons"));
}
