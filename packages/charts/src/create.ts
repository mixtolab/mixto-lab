/**
 * A chart on screen. Whoever uses it gives it data and the active theme; it never sees the library.
 */
import { chartAfterFonts, type FontFaceLike } from "./fonts";
import { chartAfterModules } from "./on-demand";
import { keepOnScreen, screenDensity } from "./on-screen";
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
  /** The pixels it was made with: the library looks at those of the screen only once, on loading. */
  let density = 0;
  const open = (complete: ChartSettings) => {
    density = screenDensity();
    return openChart(element, complete, { renderer: "canvas", devicePixelRatio: density }).handle;
  };
  const chart = chartAfterFonts(
    settings,
    (ready) =>
      chartAfterModules(ready, open, undefined, undefined, () => density !== screenDensity()),
    pageFaces,
  );
  const forget = keepOnScreen(element, chart.repaint);
  return {
    ...chart,
    dispose() {
      forget();
      chart.dispose();
    },
  };
}
