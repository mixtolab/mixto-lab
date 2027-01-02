/**
 * The layer does not measure text with a theme font that has not loaded yet. The drawing library
 * keeps the measurements for each font string and offers no way to erase them: a single measurement
 * taken with the fallback stays for the whole page, even if the real one arrives later.
 *
 * That is why, before the first drawing and each font change its files are waited for. And if one
 * has to draw without them (the load failed, or did not finish in the deadline), it is drawn with
 * the list **without** those families: it is another string, so its measurements are those of what
 * is seen and the theme string is left unmeasured. If the font arrives later, it is redrawn with it
 * and only then measured. That holds however late it arrives: the deadline only decides when to
 * stop waiting (ADR 0142).
 */
import type { ChartHandle, ChartSettings } from "./open";
import { checkChartOption } from "./option";

/** What is used of a `document.fonts` face. */
export interface FontFaceLike {
  readonly family: string;
  /** `unloaded`, `loading`, `loaded` or `error`. */
  readonly status: string;
  load(): Promise<unknown>;
}

/** How long it waits, at most, before drawing with the fallback font. */
export const FONT_WAIT_MS = 3000;

/** What is drawn with if no family of the list can be used: the CSS generic one. */
export const LAST_RESORT_FAMILY = "sans-serif";

/** A family of the list: in quotes (which may carry commas) or loose words. */
const FAMILY = /"[^"]*"|'[^']*'|[^,"']+/g;

const bare = (family: string) =>
  family
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .toLowerCase();

function familiesOf(list: string): string[] {
  return (list.match(FAMILY) ?? []).map((f) => f.trim()).filter((f) => f !== "");
}

/** The faces declared on the page for a family. A system font has none. */
function facesOf(family: string, faces: readonly FontFaceLike[]): FontFaceLike[] {
  return faces.filter((face) => bare(face.family) === bare(family));
}

/**
 * The list one can draw with now: without the families that have some face not loaded. All the
 * faces of the family are asked for, not only those a text asks for: one that arrived later
 * (another weight, another character range) would leave measurements taken without it.
 */
export function drawableFamily(list: string, faces: readonly FontFaceLike[]): string {
  const all = familiesOf(list);
  const usable = all.filter((family) =>
    facesOf(family, faces).every((face) => face.status === "loaded"),
  );
  if (usable.length === all.length) return list;
  return usable.length > 0 ? usable.join(", ") : LAST_RESORT_FAMILY;
}

/**
 * Asks for the faces missing from the list and tells when all finished, well or badly. Null if none
 * is missing: a face that already failed is not asked for again.
 */
export function pendingFonts(list: string, faces: readonly FontFaceLike[]): Promise<void> | null {
  const missing = familiesOf(list)
    .flatMap((family) => facesOf(family, faces))
    .filter((face) => face.status === "unloaded" || face.status === "loading");
  if (missing.length === 0) return null;
  return Promise.allSettled(missing.map((face) => face.load())).then(() => {});
}

/**
 * A chart that is drawn when its font is there. The handle is delivered at once: what arrives while
 * waiting (other data, another theme, releasing it) is applied on drawing. While the font of a new
 * theme is awaited, the previous drawing stays on screen.
 */
export function chartAfterFonts(
  settings: ChartSettings,
  open: (settings: ChartSettings) => ChartHandle,
  faces: () => readonly FontFaceLike[],
  waitMs: number = FONT_WAIT_MS,
): ChartHandle {
  // An option that cannot be drawn is rejected when asked for, not when the font arrives.
  checkChartOption(settings.option);
  let latest = settings;
  let chart: ChartHandle | null = null;
  let disposed = false;
  /** Each drawing request; the arrival of a font is only good for the last one. */
  let turn = 0;
  /**
   * The theme font being waited for or that was waited for, and whether it already stopped being
   * waited for.
   */
  let asked: string | null = null;
  let gaveUp = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const paint = () => {
    const family = drawableFamily(latest.theme.font.family, faces());
    const theme = { ...latest.theme, font: { ...latest.theme.font, family } };
    if (chart) chart.setTheme(theme);
    else chart = open({ ...latest, theme });
  };
  const stopWaiting = () => {
    clearTimeout(timer);
    gaveUp = true;
  };

  const show = () => {
    const mine = ++turn;
    const list = latest.theme.font.family;
    const pending = pendingFonts(list, faces());
    if (!pending) {
      asked = list;
      stopWaiting();
      paint();
      return;
    }
    if (list !== asked) {
      // A new font: it is waited for, with a single deadline for it. Another theme change with the
      // same font does not start it again, so the chart cannot be left waiting forever.
      asked = list;
      gaveUp = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        gaveUp = true;
        paint();
      }, waitMs);
    } else if (gaveUp) {
      paint();
    }
    void pending.then(() => {
      if (disposed || mine !== turn) return;
      stopWaiting();
      paint();
    });
  };

  show();
  return {
    setOption(option) {
      checkChartOption(option);
      latest = { ...latest, option };
      chart?.setOption(option);
    },
    setTheme(theme) {
      latest = { ...latest, theme };
      show();
    },
    resize() {
      chart?.resize();
    },
    repaint() {
      chart?.repaint();
    },
    point(index) {
      chart?.point(index);
    },
    heightOf: (value) => chart?.heightOf(value) ?? null,
    valueAt: (height) => chart?.valueAt(height) ?? null,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      chart?.dispose();
      chart = null;
    },
  };
}
