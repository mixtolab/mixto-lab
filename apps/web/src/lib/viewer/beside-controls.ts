import { PAGE_GRID_COLUMNS } from "@mixto/core";
import type { ViewWidget } from "./model";
import { inReadingOrder } from "./reading-order";

/**
 * Lends to a container the controls that go on the line of its bar, instead of in a row of their
 * own (ADR 0421): all that is over it are controls, its type says that they fit (`fits`) and it
 * takes the whole width. Otherwise each one stays where its author put it.
 */
export function lendControls(
  widgets: readonly ViewWidget[],
  fits: ReadonlySet<string>,
): readonly ViewWidget[] {
  const ordered = inReadingOrder(widgets.filter((widget) => widget.parent === null));
  const at = ordered.findIndex((widget) => widget.frame !== "bare");
  const bar = ordered[at];
  if (at < 1 || bar === undefined || !fits.has(bar.id)) return widgets;
  const controls = ordered.slice(0, at);
  const rest = ordered.slice(at + 1);
  // On each screen: one that reaches beside it is not over it, and nothing else may be before it.
  const over = (["phone", "tablet", "desktop"] as const).every((screen) => {
    const { x, w, y } = bar.layout[screen];
    return (
      x === 0 &&
      w === PAGE_GRID_COLUMNS &&
      controls.every(({ layout }) => layout[screen].y + layout[screen].h <= y) &&
      rest.every(({ layout }) => layout[screen].y >= y)
    );
  });
  if (!over) return widgets;
  const beside = controls.map((control) => control.id);
  return widgets.map((widget) => (widget === bar ? { ...widget, beside } : widget));
}
