"use client";

/**
 * The active theme for charts (ADR 0142 and 0194). The tokens arrive from the server with the
 * screen (`chart-tokens.tsx`): on changing workspace or asking for it again the new ones arrive,
 * without reloading. The mode is looked at in the document, which the account menu changes
 * instantly, and in the system preference: a chart is drawn on canvas and does not read CSS
 * variables, so it needs to know it. The mode rule is that of the selectors of the theme sheet
 * (`themeCss`, in the app), and the app's `chart-mode.test.ts` compares the two.
 */
import { type ChartTheme, chartTheme, type ThemeMode } from "@mixto/core";
import { useContext, useMemo, useSyncExternalStore } from "react";
import { ChartSurfaceContext, ChartTokens } from "./chart-tokens";

export const DARK_QUERY = "(prefers-color-scheme: dark)";

export function effectiveMode(dataMode: string | null, systemDark: boolean): ThemeMode {
  return dataMode === "dark" || (dataMode === "system" && systemDark) ? "dark" : "light";
}

function subscribeToMode(changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributeFilter: ["data-mode"] });
  const system = window.matchMedia(DARK_QUERY);
  system.addEventListener("change", changed);
  return () => {
    observer.disconnect();
    system.removeEventListener("change", changed);
  };
}

const currentThemeMode = () =>
  effectiveMode(
    document.documentElement.getAttribute("data-mode"),
    window.matchMedia(DARK_QUERY).matches,
  );

/** On the server no chart is drawn: the value only serves to hydrate. */
const serverThemeMode = (): ThemeMode => "light";

/**
 * The active chart theme, on the surface where the chart goes. It is the same object while its
 * values do not change.
 */
export function useChartTheme(): ChartTheme {
  const tokens = useContext(ChartTokens);
  if (!tokens) throw new Error("useChartTheme needs a ChartThemeProvider");
  const surface = useContext(ChartSurfaceContext);
  const mode = useSyncExternalStore(subscribeToMode, currentThemeMode, serverThemeMode);
  const written = JSON.stringify(chartTheme(tokens, mode, surface));
  return useMemo(() => JSON.parse(written) as ChartTheme, [written]);
}
