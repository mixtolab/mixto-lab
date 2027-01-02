/**
 * What a canvas needs to still be seen, and a drawing of the page does not: a browser lets go of
 * what was drawn on one that nobody is looking at, and on coming back leaves it blank until it is drawn on again; and it
 * has the pixels of the screen it was made on, not those of the one it is moved to.
 */

/** How many pixels of the screen go in one of the page. Less than one each is never drawn. */
export const screenDensity = (): number => Math.max(1, window.devicePixelRatio || 1);

/** Calls each time the page goes to a screen with other pixels, or is zoomed. It returns how to stop. */
function watchDensity(changed: () => void): () => void {
  let query: MediaQueryList | null = null;
  const again = () => {
    watch();
    changed();
  };
  // It only says that it is no longer this one: for the next change, the new one is asked about.
  const watch = () => {
    query?.removeEventListener("change", again);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", again);
  };
  watch();
  return () => query?.removeEventListener("change", again);
}

/** Calls `repaint` each time what is in the canvases of `element` may not be seen. It returns how to stop. */
export function keepOnScreen(element: HTMLElement, repaint: () => void): () => void {
  const turned = () => {
    if (document.visibilityState === "visible") repaint();
  };
  document.addEventListener("visibilitychange", turned);
  // It does not bubble: it is heard on its way down to the canvas.
  element.addEventListener("contextrestored", repaint, { capture: true });
  const forget = watchDensity(repaint);
  return () => {
    document.removeEventListener("visibilitychange", turned);
    element.removeEventListener("contextrestored", repaint, { capture: true });
    forget();
  };
}
