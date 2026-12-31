/**
 * A chart on screen. Whoever uses it gives it data and the active theme; it never sees the library.
 */
import { chartAfterFonts, type FontFaceLike } from "./fonts";
import { chartAfterModules } from "./on-demand";
import { type ChartHandle, type ChartSettings, openChart } from "./open";

/** The font faces the page declares. */
function pageFaces() {
  const faces: FontFaceLike[] = [];
  document.fonts.forEach((face) => {
    faces.push(face);
  });
  return faces;
}

/**
 * A chart drawn on a canvas inside `element`, which has to have width and height. It is drawn when
 * the theme font is loaded (`fonts.ts`) and so are the modules of its option (`modules.ts`); the
 * handle is delivered at once.
 */
export function createChart(element: HTMLElement, settings: ChartSettings): ChartHandle {
  return chartAfterFonts(
    settings,
    (ready) =>
      chartAfterModules(
        ready,
        (complete) => openChart(element, complete, { renderer: "canvas" }).handle,
      ),
    pageFaces,
  );
}
