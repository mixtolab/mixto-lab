import type { WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";

/** The bar's area: the viewer already drew what goes inside, each in its cell. */
export const FILTERS = "filters";

/**
 * The viewer hands an area over as a grid. Here it runs as a line instead: each cell takes its own
 * width, in the document's order. Where there is room for several, the ones that do not fit go on to
 * another line (ADR 0468): out of sight, a mouse cannot reach them and nothing says they are there. On a
 * phone, where each one would take a line, the line scrolls sideways with a finger. The padding keeps the
 * focus ring of a filter from being cut by the scroll.
 *
 * Each cell is positioned so that what it hides or lays over itself (a title for screen readers,
 * the input over a choice) stays inside the line: an absolute box with no positioned parent is not
 * cut by the scroll and widens the whole page.
 *
 * It goes by its own width. Lent to the line of some tabs (ADR 0421) it is as wide as what it holds, so
 * that line is the one measured: one that measures itself has no width of its own to give.
 *
 * `display` and `gap` are marked important: the grid's own rules come in a `<style>` outside any
 * layer, which otherwise wins over every utility.
 */
const ROW = [
  "[[data-mx-grid]>[data-mx-cell]>&]:@container",
  "[&>[data-mx-grid]]:-m-1 [&>[data-mx-grid]]:flex! [&>[data-mx-grid]]:flex-nowrap",
  "[&>[data-mx-grid]]:items-center [&>[data-mx-grid]]:gap-2! [&>[data-mx-grid]]:overflow-x-auto",
  "[&>[data-mx-grid]]:p-1 [&>[data-mx-grid]>*]:shrink-0 [&>[data-mx-grid]>*]:relative",
  "@cell-xl:[&>[data-mx-grid]]:flex-wrap @cell-xl:[&>[data-mx-grid]]:overflow-x-visible",
  "@cell-xl:[&>[data-mx-grid]>*]:max-w-full",
].join(" ");

export default function FilterBarWidget({ areas }: WidgetViewProps<ReactNode>) {
  return <div className={`min-w-0 ${ROW}`}>{areas[FILTERS] ?? null}</div>;
}
