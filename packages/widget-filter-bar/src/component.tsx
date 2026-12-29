import type { WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";

/** The bar's area: the viewer already drew what goes inside, each in its cell. */
export const FILTERS = "filters";

/**
 * The viewer hands an area over as a grid. Here it runs as a line instead: each cell takes its own
 * width, in the document's order, and the line scrolls sideways when the screen is narrow. The
 * padding keeps the focus ring of a filter from being cut by the scroll.
 *
 * Each cell is positioned so that what it hides or lays over itself (a title for screen readers,
 * the input over a choice) stays inside the line: an absolute box with no positioned parent is not
 * cut by the scroll and widens the whole page.
 *
 * `display` and `gap` are marked important: the grid's own rules come in a `<style>` outside any
 * layer, which otherwise wins over every utility.
 */
const ROW = [
  "[&>[data-mx-grid]]:-m-1 [&>[data-mx-grid]]:flex! [&>[data-mx-grid]]:flex-nowrap",
  "[&>[data-mx-grid]]:items-center [&>[data-mx-grid]]:gap-2! [&>[data-mx-grid]]:overflow-x-auto",
  "[&>[data-mx-grid]]:p-1 [&>[data-mx-grid]>*]:shrink-0 [&>[data-mx-grid]>*]:relative",
].join(" ");

export default function FilterBarWidget({ areas }: WidgetViewProps<ReactNode>) {
  return <div className={`min-w-0 ${ROW}`}>{areas[FILTERS] ?? null}</div>;
}
