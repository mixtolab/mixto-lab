"use client";

/**
 * El tema activo para los gráficos (ADR 0142 y 0194). Los tokens llegan del servidor con la
 * pantalla (`chart-tokens.tsx`): al cambiar de espacio o al pedirla de nuevo llegan los nuevos, sin
 * recargar. El modo se mira en el documento, que el menú de la cuenta cambia al instante, y en la
 * preferencia del sistema: un gráfico se dibuja en lienzo y no lee las variables CSS, así que
 * necesita saberlo. La regla del modo es la de los selectores de la hoja del tema (`themeCss`, en
 * la app), y `chart-mode.test.ts` de la app compara las dos.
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

/** En el servidor no se dibuja ningún gráfico: el valor solo sirve para hidratar. */
const serverThemeMode = (): ThemeMode => "light";

/**
 * El tema de gráficos activo, sobre la superficie donde va el gráfico. Es el mismo objeto mientras
 * sus valores no cambien.
 */
export function useChartTheme(): ChartTheme {
  const tokens = useContext(ChartTokens);
  if (!tokens) throw new Error("useChartTheme needs a ChartThemeProvider");
  const surface = useContext(ChartSurfaceContext);
  const mode = useSyncExternalStore(subscribeToMode, currentThemeMode, serverThemeMode);
  const written = JSON.stringify(chartTheme(tokens, mode, surface));
  return useMemo(() => JSON.parse(written) as ChartTheme, [written]);
}
