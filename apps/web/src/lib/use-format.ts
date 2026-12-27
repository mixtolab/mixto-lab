"use client";

import { useLocale, useTimeZone, useTranslations } from "next-intl";
import { createContext, createElement, type ReactNode, useContext, useMemo } from "react";
import { type AppFormat, appFormat, screenLocale } from "./format";

/** El formato regional del espacio que se está mirando; fuera de un espacio, ninguno. */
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
 * El formato en un componente de cliente. La zona horaria es la que pone el proveedor de textos:
 * dentro de un espacio, la de su ajuste (`app/w/[slug]/layout.tsx`).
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
