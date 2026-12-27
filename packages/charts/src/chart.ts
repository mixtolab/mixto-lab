/** Un gráfico en pantalla. Quien lo usa le da datos y el tema activo; nunca ve la librería. */
import type { ChartTheme } from "@mixto/core";
import { roundStackEnds } from "./bar-shape";
import { categoryLabels } from "./category-labels";
import { chartAfterFonts, type FontFaceLike } from "./fonts";
import { init, textWidth } from "./lib";
import { type ChartOption, drawableOption } from "./option";
import { type ChartPick, listenPicks } from "./pick";
import { sameOption, snapshot } from "./same-option";
import { chartStyle } from "./style";
import type { ChartValues } from "./value-format";

export type ChartLanguage = "es" | "en";

export interface ChartSettings {
  theme: ChartTheme;
  option: ChartOption;
  language: ChartLanguage;
  /** Cómo se escriben los números y las fechas: la función de formato del espacio. */
  values: ChartValues;
  /** Falso cuando la persona pide menos movimiento: el gráfico no se anima. */
  motion: boolean;
  /**
   * Cada clic en un punto con fila declarada (`row`), o en una categoría de un gráfico con aviso
   * por eje (`pick.ts`, ADR 0205). Sin ella, el gráfico no escucha clics.
   */
  onPick?: ((pick: ChartPick) => void) | undefined;
}

export interface ChartHandle {
  /**
   * Cambia los datos. Reemplaza la opción entera: lo que no viene, se va. Con la misma opción de
   * antes no hace nada.
   */
  setOption(option: ChartOption): void;
  /** Redibuja con otro tema, con los mismos datos y sin recargar. */
  setTheme(theme: ChartTheme): void;
  /** Mide de nuevo su caja. */
  resize(): void;
  dispose(): void;
}

/** La opción tal como se entrega a la librería, con la punta de cada pila de barras. */
function finished(settings: ChartSettings, option: ChartOption) {
  return roundStackEnds(drawableOption(option, settings.motion, settings.values));
}

/**
 * La parte común de `createChart` y de las pruebas del dibujo, que además necesitan la instancia
 * de la librería para mirar lo pintado. No sale por `index.ts`.
 */
export function openChart(
  element: HTMLElement | null,
  settings: ChartSettings,
  surface: Parameters<typeof init>[2],
) {
  const locale = settings.language === "es" ? "ES" : "EN";
  // Primero se revisa la opción: una que no se dibuja no deja un gráfico a medias en la página.
  const option = finished(settings, settings.option);
  const chart = init(element, chartStyle(settings.theme), { ...surface, locale });
  chart.setOption(option);
  let drawn = settings.option;
  let shown = option;
  let { font } = settings.theme;
  /**
   * Cuántos nombres caben en el eje depende del ancho y de la letra: se ajusta al dibujar, al
   * volver a medir y al cambiar de tema (que es también cuando llega la letra).
   */
  const fitLabels = () => {
    const labels = categoryLabels(shown, {
      positionOf: (index) => chart.convertToPixel({ xAxisIndex: 0 }, index),
      widthOf: (text) => textWidth(text, `${font.size}px ${font.family}`),
    });
    if (labels) chart.setOption(labels);
  };
  fitLabels();
  if (settings.onPick) listenPicks(chart, () => drawn, settings.onPick);
  let current = snapshot(settings.option);
  const handle: ChartHandle = {
    setOption(next) {
      if (sameOption(current, next)) return;
      shown = finished(settings, next);
      chart.setOption(shown, { notMerge: true });
      current = snapshot(next);
      drawn = next;
      fitLabels();
    },
    setTheme(theme) {
      chart.setTheme(chartStyle(theme));
      font = theme.font;
      fitLabels();
    },
    resize() {
      chart.resize();
      fitLabels();
    },
    dispose() {
      chart.dispose();
    },
  };
  return { chart, handle };
}

/** Las caras de letra que declara la página. */
function pageFaces() {
  const faces: FontFaceLike[] = [];
  document.fonts.forEach((face) => {
    faces.push(face);
  });
  return faces;
}

/**
 * Un gráfico dibujado en lienzo dentro de `element`, que tiene que tener ancho y alto. Se dibuja
 * cuando la letra del tema está cargada (`fonts.ts`); el manejo se entrega al instante.
 */
export function createChart(element: HTMLElement, settings: ChartSettings): ChartHandle {
  return chartAfterFonts(
    settings,
    (ready) => openChart(element, ready, { renderer: "canvas" }).handle,
    pageFaces,
  );
}
