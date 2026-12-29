// Only types are imported: this runs in the browser, and the grid's rules would bring the theme along.
import type { ViewWidget } from "./model";

/**
 * What goes inside an area, in the order it is read on a desktop. The keyboard follows the document,
 * so the document follows the positions too.
 */
export function inReadingOrder<T extends Pick<ViewWidget, "layout">>(widgets: readonly T[]): T[] {
  return [...widgets].sort(
    (a, b) => a.layout.desktop.y - b.layout.desktop.y || a.layout.desktop.x - b.layout.desktop.x,
  );
}
