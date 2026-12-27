/** Mide cuánto tarda un dibujo: desde que se pide hasta el cuadro siguiente al aviso de término. */
import { type ChartId, type Library, modeFor, type Renderer } from "./charts";
import { datasets } from "./data";
import { MESSAGES } from "./i18n";
import { type Extras, mountChart } from "./mount";
import { galleryTheme } from "./theme";
import { chartTokens } from "./tokens";

const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

async function draw(library: Library, chart: ChartId, renderer: Renderer, extras: Extras) {
  const element = document.getElementById("bench");
  if (!element) throw new Error("missing target");
  const data = datasets();
  const context = {
    data,
    messages: MESSAGES.es,
    language: "es" as const,
    tokens: chartTokens(galleryTheme(), modeFor(chart, "light")),
    compact: false,
  };
  await nextFrame();
  const start = performance.now();
  await mountChart(library, element, chart, context, renderer, extras);
  // Leer un píxel obliga a terminar lo que el lienzo tenía pendiente.
  element.querySelector("canvas")?.getContext("2d")?.getImageData(0, 0, 1, 1);
  await nextFrame();
  return performance.now() - start;
}

declare global {
  interface Window {
    __bench?: typeof draw;
  }
}

window.__bench = draw;
