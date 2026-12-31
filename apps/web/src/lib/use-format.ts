"use client";

import { useLocale, useTimeZone, useTranslations } from "next-intl";
import { createContext, createElement, type ReactNode, useContext, useMemo } from "react";
import { type AppFormat, appFormat } from "./format";
import { screenLocale } from "./screen-locale";

/** The regional format of the workspace being looked at; outside a workspace, none. */
const FormatRegion = createContext<string | null>(null);

export function FormatRegionProvider({
  region,
  children,
}: {
  region: string | null;
  children?: ReactNode;
}) {
  return createElement(FormatRegion.Provider, { value: region }, children);
}

/**
 * The format in a client component. The time zone is that set by the text provider: inside a
 * workspace, that of its setting (`app/w/[slug]/layout.tsx`).
 */
export function useAppFormat(): AppFormat {
  const uiLocale = useLocale();
  const region = useContext(FormatRegion);
  const timeZone = useTimeZone();
  const reasons = useTranslations("format.reasons");
  return useMemo(
    () =>
      appFormat({ locale: screenLocale(uiLocale, region), timeZone }, (reason) => reasons(reason)),
    [uiLocale, region, timeZone, reasons],
  );
}
