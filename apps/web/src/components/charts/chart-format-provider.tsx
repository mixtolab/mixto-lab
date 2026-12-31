"use client";

/**
 * The format, time zone and currency **of the workspace** for charts (ADR 0164), with the words of a
 * date in the screen language (ADR 0372), and the day its week starts, on which the marks of a time axis fall (ADR 0169). They arrive with the screen. It
 * goes apart from `chart-format.tsx` and imports nothing that forms values: the shell mounts it,
 * which is in the initial load of all the workspace screens (ADR 0166).
 */
import type { FormatEnvironment } from "@mixto/core/format";
import { useLocale } from "next-intl";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { engineLocale } from "@/lib/engine-locale";
import { screenLocale } from "@/lib/screen-locale";

export type ChartFormatEnvironment = FormatEnvironment & {
  /** 1 Monday ... 7 Sunday. */
  readonly weekStart: number;
};

const Environment = createContext<ChartFormatEnvironment | null>(null);

export function ChartFormatProvider({
  locale,
  fallbackLocale,
  timeZone,
  currency,
  weekStart,
  children,
}: {
  locale: string;
  /** The workspace language: it is written with it if the browser does not bring `locale`. */
  fallbackLocale: string;
  timeZone: string;
  currency: string;
  /** 1 Monday ... 7 Sunday. */
  weekStart: number;
  children: ReactNode;
}) {
  const uiLocale = useLocale();
  const environment = useMemo(() => {
    const own = engineLocale(locale, fallbackLocale);
    return { locale: own, words: screenLocale(uiLocale, own), timeZone, currency, weekStart };
  }, [locale, fallbackLocale, uiLocale, timeZone, currency, weekStart]);
  return <Environment.Provider value={environment}>{children}</Environment.Provider>;
}

export function useChartFormatEnvironment(): ChartFormatEnvironment {
  const environment = useContext(Environment);
  if (!environment) throw new Error("useChartValues needs a ChartFormatProvider");
  return environment;
}
