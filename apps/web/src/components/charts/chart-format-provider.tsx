"use client";

/**
 * El idioma, la zona horaria y la moneda **del espacio** para los gráficos (ADR 0164), y el día en
 * que empieza su semana, con el que caen las marcas de un eje de tiempo (ADR 0169). Llegan con la
 * pantalla. Va aparte de `chart-format.tsx` y no importa nada que forme valores: lo monta el
 * armazón, que está en la carga inicial de todas las pantallas del espacio (ADR 0166).
 */
import type { FormatEnvironment } from "@mixto/core/format";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { engineLocale } from "@/lib/engine-locale";

export type ChartFormatEnvironment = FormatEnvironment & {
  /** 1 lunes ... 7 domingo. */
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
  /** El idioma del espacio: con él se escribe si el navegador no trae `locale`. */
  fallbackLocale: string;
  timeZone: string;
  currency: string;
  /** 1 lunes ... 7 domingo. */
  weekStart: number;
  children: ReactNode;
}) {
  const environment = useMemo(
    () => ({ locale: engineLocale(locale, fallbackLocale), timeZone, currency, weekStart }),
    [locale, fallbackLocale, timeZone, currency, weekStart],
  );
  return <Environment.Provider value={environment}>{children}</Environment.Provider>;
}

export function useChartFormatEnvironment(): ChartFormatEnvironment {
  const environment = useContext(Environment);
  if (!environment) throw new Error("useChartValues needs a ChartFormatProvider");
  return environment;
}
