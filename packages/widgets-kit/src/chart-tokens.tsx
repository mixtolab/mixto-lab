"use client";

/**
 * The theme tokens for charts (ADR 0142 and 0194), apart from `chart-theme.ts`: the workspace frame
 * uses only this, so no screen loads what builds a chart's theme if it draws none (ADR 0166, the
 * viewer's weight). No value of `@mixto/core` is imported here.
 *
 * It lives in the common piece because the app and the widgets read it, and nobody imports the app:
 * a widget's contract (`WidgetViewProps`) does not bring the theme, which arrives through this
 * context.
 *
 * The surface says which background the chart goes on (`CHART_SURFACES` of `@mixto/core`). Whoever
 * paints that background declares it, next to its class: a widget's cell is a card. Without
 * declaring, the chart goes on the page.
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
