"use client";

/** How the widgets of a screen write their values: with the settings of the workspace. */
import type { WidgetFormat, WidgetFormatEnvironment } from "@mixto/widgets";
import { useLocale, useTranslations } from "next-intl";
import { useMemo } from "react";
import { engineLocale } from "./engine-locale";
import { screenLocale } from "./screen-locale";

/**
 * `fallbackLocale`: the workspace language, to write with it if the browser does not bring the
 * chosen format. The words of a date go in the screen language (ADR 0372). It returns the same
 * object while nothing changes: a component does not prepare its shapes again.
 */
export function useWidgetFormat(
  { locale, timeZone, currency, weekStart }: WidgetFormatEnvironment,
  fallbackLocale: string,
): WidgetFormat {
  const reasons = useTranslations("format.reasons");
  const uiLocale = useLocale();
  return useMemo(() => {
    const own = engineLocale(locale, fallbackLocale);
    return {
      environment: {
        locale: own,
        words: screenLocale(uiLocale, own),
        timeZone,
        currency,
        weekStart,
        language: fallbackLocale,
      },
      reasonText: (reason) => reasons(reason),
    };
  }, [locale, fallbackLocale, uiLocale, timeZone, currency, weekStart, reasons]);
}
