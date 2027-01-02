/**
 * The positions of a page grid, as CSS rules (ADR 0166). The content policy blocks the `style`
 * attribute (ADR 0058), so they go in a `<style>` tag with a nonce. The widths where the layout
 * changes come from the theme's `breakpointScale`, the only list (a `@media` query cannot read a
 * variable). The row height and the gap come from the theme's spacing scale.
 */
import { breakpointScale, PAGE_GRID_COLUMNS, PAGE_NAME_PATTERN } from "@mixto/core";
import type { ViewBox, ViewFrame, ViewWidget } from "./model";

/**
 * The minimum height of a grid row, in steps of the spacing scale: 64 px with the factory unit,
 * which is 4 (ADR 0410). It is a minimum: what needs more takes it.
 */
export const GRID_ROW_STEPS = 16;
/** The space between cells, in steps of the spacing scale. */
export const GRID_GAP_STEPS = 4;

/** From which width each breakpoint applies; the phone applies from zero. */
export const GRID_BREAKPOINTS = {
  tablet: breakpointScale.md,
  desktop: breakpointScale.lg,
} as const;

/**
 * Those of the editor preview. The published page decides its layout by the window width; the preview
 * only has the space the gallery leaves it. With the same widths it would show the phone one on a
 * computer, so it switches to the desktop one earlier (ADR 0236).
 */
export const PREVIEW_BREAKPOINTS = { tablet: breakpointScale.sm, desktop: breakpointScale.sm };

const steps = (n: number) => `calc(var(--spacing) * ${n})`;

/**
 * The minimum height of a box of `h` rows. The cell sets it, not the row: a row left empty (a
 * hidden widget) closes by itself, and the loading silhouette already takes the final size.
 */
const minHeight = (h: number) => steps(h * GRID_ROW_STEPS + (h - 1) * GRID_GAP_STEPS);

/**
 * A cell without a card (a control, ADR 0292) does not take the minimum height of its row: it
 * measures what its chip measures, and a filter row is left the height of a field. Neither does a
 * sentence over the page (ADR 0311).
 */
function place(id: string, box: ViewBox, frame: ViewFrame, inside: boolean): string {
  const height = frame === "bare" || frame === "text" ? "" : `;min-height:${minHeight(box.h)}`;
  const rule = `[data-mx-cell="${id}"]{grid-column:${box.x + 1}/span ${box.w};grid-row:${box.y + 1}/span ${box.h}${height}}`;
  // An area may run its cells as a line (the filter bar), where the position in the grid means
  // nothing: the same reading order, rows first, is what places them there.
  return inside
    ? `${rule}[data-mx-cell="${id}"]{order:${box.y * PAGE_GRID_COLUMNS + box.x}}`
    : rule;
}

const isBox = (box: ViewBox): boolean => Object.values(box).every((n) => Number.isInteger(n));

/**
 * The rules of a page. An id or a box that does not have the document's shape is not written (the
 * document already validates them): nothing that is interpolated can get out of the rule.
 */
export function gridCss(
  widgets: readonly (Pick<ViewWidget, "id" | "layout"> & {
    readonly frame?: ViewFrame;
    readonly parent?: ViewWidget["parent"];
    readonly beside?: ViewWidget["beside"];
  })[],
  /**
   * With a name, the breakpoints look at the width of that container and not that of the window:
   * the editor preview looks like the page in a space of that width (ADR 0236).
   */
  container?: string,
  /** From which widths the layout changes. */
  breakpoints: Readonly<Record<keyof typeof GRID_BREAKPOINTS, number>> = GRID_BREAKPOINTS,
): string {
  const from = (width: number) =>
    container === undefined
      ? `@media (min-width:${width}px)`
      : `@container ${container} (min-width:${width}px)`;
  const safe = widgets.filter(
    (w) => PAGE_NAME_PATTERN.test(w.id) && Object.values(w.layout).every(isBox),
  );
  // The controls that go on the line of a container (ADR 0421) leave their rows, and the gaps
  // between them: what was under them goes up.
  const bar = safe.find((w) => w.beside !== undefined);
  const lent = new Set(bar?.beside);
  const rules = (breakpoint: "phone" | "tablet" | "desktop") => {
    const up = bar?.layout[breakpoint].y ?? 0;
    return safe
      .filter((w) => !lent.has(w.id))
      .map((w) => {
        const box = w.layout[breakpoint];
        const inside = w.parent != null;
        return place(w.id, inside ? box : { ...box, y: box.y - up }, w.frame ?? "card", inside);
      })
      .join("");
  };
  return [
    `[data-mx-grid]{display:grid;grid-template-columns:repeat(${PAGE_GRID_COLUMNS},minmax(0,1fr));grid-auto-rows:minmax(0,auto);gap:${steps(GRID_GAP_STEPS)}}`,
    rules("phone"),
    `${from(breakpoints.tablet)}{${rules("tablet")}}`,
    `${from(breakpoints.desktop)}{${rules("desktop")}}`,
  ].join("\n");
}
