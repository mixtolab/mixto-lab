/**
 * How far a plot goes from the edges of its box, when whoever builds the page says so (ADR 0339).
 * A side nobody wrote keeps the room the layer leaves: that of the box plus one theme space unit,
 * or, in a plot with columns, what its table needs.
 */
import { chartScale } from "@mixto/core";
import { PLOT_TOP, type PlotColumns } from "./columns";

const SIDES = ["top", "right", "bottom", "left"] as const;
type Side = (typeof SIDES)[number];

export type PlotMargins = Readonly<Record<Side, number | null>> & {
  /** What the box already keeps at its sides and at its bottom before the drawing, in pixels. */
  readonly inset: number;
  /**
   * Where the plot itself starts, with its scale in that room, instead of its scale at `left`: two
   * drawings one under the other start at the same place, as long as the figures of each scale fit
   * in it: one that does not moves its plot, and is never cut.
   */
  readonly start?: number | undefined;
};

export type PlotEdges = Readonly<Record<Side, number>>;

/** Of the box, what two margins facing each other can take: the drawing always has some room. */
const MARGIN_SHARE = 0.6;

/** Two margins facing each other, both smaller if they would leave no drawing. */
function facing(one: number, other: number, room: number): [number, number] {
  const most = room * MARGIN_SHARE;
  const asked = one + other;
  return asked <= most ? [one, other] : [(one * most) / asked, (other * most) / asked];
}

/** Where the drawing starts at each side of a box of that size. */
export function plotEdges(
  { inset, start, ...given }: PlotMargins,
  columns: PlotColumns | undefined,
  space: number,
  box: { readonly width: number; readonly height: number },
  /** What the layer already keeps in a plot with columns: it depends on what it draws. */
  kept: Partial<PlotEdges> = {},
): PlotEdges {
  // A line at the very bottom is seen whole; a bar that stands on it is not cut.
  const line = chartScale.lineWidth / 2;
  const own: PlotEdges = columns
    ? { top: PLOT_TOP, right: 0, bottom: line, ...kept, left: columns.start }
    : { top: space, right: inset + space, bottom: inset + space, left: inset + space };
  const [top, bottom] = facing(
    given.top ?? own.top,
    Math.max(Math.min(line, own.bottom), given.bottom ?? own.bottom),
    box.height,
  );
  // The table with the same columns already split its width: here it is not moved.
  if (columns) return { top, bottom, left: columns.start, right: given.right ?? own.right };
  const [left, right] = facing(
    start ?? given.left ?? own.left,
    given.right ?? own.right,
    box.width,
  );
  return { top, right, bottom, left };
}

/**
 * What is written around a plot that says where it starts takes its room from inside the box, and
 * the plot does not move if it fits: up to `bottom` from its edge.
 */
export const outerRoom = (
  { start, bottom }: PlotMargins,
  columns: PlotColumns | undefined,
): Readonly<Record<string, unknown>> => {
  if (start === undefined && columns?.categories !== true) return {};
  const line = chartScale.lineWidth / 2;
  return {
    outerBoundsMode: "auto",
    outerBounds: { left: 0, right: 0, top: 0, bottom: bottom ?? 0 },
    ...(bottom === null ? {} : { bottom: Math.max(line, bottom) }),
  };
};

/** Why some margins cannot be drawn, or `null`. */
export function marginsProblem(margins: unknown): string | null {
  const isRoom = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (typeof margins !== "object" || margins === null) return "says its room in pixels";
  const given = margins as Record<string, unknown>;
  if (!isRoom(given.inset)) return "says in `inset` what the box keeps, in pixels";
  if (given.start !== undefined && !isRoom(given.start)) return "says `start` in pixels";
  const wrong = SIDES.find((side) => given[side] !== null && !isRoom(given[side]));
  return wrong === undefined ? null : `says \`${wrong}\` in pixels, or null for the layer's own`;
}
