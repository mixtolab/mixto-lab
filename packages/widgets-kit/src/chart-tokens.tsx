"use client";

/**
 * Los tokens del tema para los gráficos (ADR 0142 y 0194), aparte de `chart-theme.ts`: el armazón
 * del espacio usa solo esto, así que ninguna pantalla carga lo que arma el tema de un gráfico si
 * no dibuja uno (ADR 0166, el peso del visor). Aquí no se importa ningún valor de `@mixto/core`.
 *
 * Vive en la pieza común porque lo leen la app y los widgets, y nadie importa la app: el contrato
 * de un widget (`WidgetViewProps`) no trae el tema, que llega por este contexto.
 *
 * La superficie dice sobre qué fondo va el gráfico (`CHART_SURFACES` de `@mixto/core`). La declara
 * quien pinta ese fondo, junto a su clase: la celda de un widget es una tarjeta. Sin declarar, el
 * gráfico va sobre la página.
 */
import type { ChartSurface, ThemeTokens } from "@mixto/core";
import { createContext, type ReactNode } from "react";

export const ChartTokens = createContext<ThemeTokens | null>(null);

export function ChartThemeProvider({
  tokens,
  children,
}: {
  tokens: ThemeTokens;
  children: ReactNode;
}) {
  return <ChartTokens.Provider value={tokens}>{children}</ChartTokens.Provider>;
}

export const ChartSurfaceContext = createContext<ChartSurface>("page");

export function ChartSurfaceProvider({
  surface,
  children,
}: {
  surface: ChartSurface;
  children: ReactNode;
}) {
  return <ChartSurfaceContext.Provider value={surface}>{children}</ChartSurfaceContext.Provider>;
}
