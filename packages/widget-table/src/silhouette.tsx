/**
 * The outline the figures of a column draw behind them (ADR 0450): only in the column the rows are
 * sorted by, and from row to row without gaps, so that where the list falls is seen at a glance. With
 * room it has a lane of its own, at the left of the figures, and an edge; without it, it is only a
 * tint: no line crosses a figure.
 */
import { ACCENT_FILL } from "@mixto/widgets-kit/bar";
import { ACCENT_STROKE, type Accent } from "@mixto/widgets-kit/choices";
import type { TableColumn } from "./cell";
import { type Facts, figureAt, outlineOf } from "./facts";
import { toneOf } from "./tone";

/** How much room a lane needs at the left of the figures to have an edge. */
const LANE = 44;
/** What separates it from the widest figure. */
const AIR = 10;

interface Paint {
  readonly fill: string;
  readonly stroke: string;
}

export interface Outlined {
  readonly col: TableColumn;
  /** Where the figure of a row falls, from 0 to 100; `null` if it has none. */
  readonly at: (row: readonly unknown[], index: number) => number | null;
  readonly base: number;
  readonly paint: (row: readonly unknown[], index: number) => Paint;
  /** The goal or the limit that crosses all the rows, and what it is. */
  readonly mark: { readonly at: number; readonly text: string } | null;
  /** It says how much something changed: without a lane of its own it is not drawn. */
  readonly onlyRoomy: boolean;
}

/** Where it goes in its cell, in the units of the widths (`fit.ts`). */
export interface Lane {
  readonly left: number;
  readonly width: number;
  readonly roomy: boolean;
}

const QUIET: Paint = { fill: "fill-muted-foreground", stroke: "stroke-muted-foreground" };
const BETTER: Paint = { fill: "fill-trend-up", stroke: "stroke-trend-up" };
const WORSE: Paint = { fill: "fill-trend-down", stroke: "stroke-trend-down" };

/** A goal or a limit is called what the data or the page calls it; without a name, it is its figure. */
const named = (of: { readonly label?: string | undefined } | undefined, figure: string) =>
  of?.label ? `${of.label} ${figure}` : figure;

/** The outline of a column: from its goal if it has one, and with the colors of a change if it is one. */
export function outlined(
  col: TableColumn,
  facts: Facts,
  accent: Accent,
  /** How a goal that was met is written. */
  met: string,
  pending: boolean,
): Outlined {
  const own: Paint = { fill: ACCENT_FILL[accent], stroke: ACCENT_STROKE[accent] };
  const goal = col.own.display === "progress";
  const changes = col.change !== null;
  const limit = goal || changes || col.toneAt !== col.at ? undefined : col.own.rules[0];
  const outline = outlineOf(facts, goal ? 1 : 0, limit?.value ?? null);
  const paint = (figure: number | null): Paint => {
    if (figure === null) return QUIET;
    if (goal) return figure < 1 ? QUIET : own;
    if (!changes) return own;
    const tone = toneOf(figure, pending ? "neither" : col.own.goodWhen);
    return tone === "better" ? BETTER : tone === "worse" ? WORSE : QUIET;
  };
  const lowest = facts.sorted[0] ?? 0;
  return {
    col,
    base: outline.base,
    at: (row, index) => {
      const figure = figureAt(col, row, index);
      return figure === null ? null : outline.at(figure);
    },
    paint: (row, index) => paint(figureAt(col, row, index)),
    mark: goal
      ? { at: outline.base, text: named(col.againstColumn, met) }
      : limit
        ? {
            at: outline.at(limit.value),
            text: named({ label: limit.label }, col.write(limit.value)),
          }
        : changes && lowest < 0
          ? { at: outline.base, text: "" }
          : null,
    onlyRoomy: changes,
  };
}

/** Where the outline of a column goes; `null` if there is no room for it. */
export function laneOf(
  outline: Outlined,
  { left, room, widest }: { readonly left: number; readonly room: number; readonly widest: number },
): Lane | null {
  const lane = room - widest - AIR;
  if (lane >= LANE) return { left, width: lane, roomy: true };
  // A tint goes a bit past the last digit, so that it does not end against it.
  return outline.onlyRoomy ? null : { left, width: room + 3, roomy: false };
}

const DASHES = "3 3";
/** It covers the line between two rows, so that it goes on from one to the other. */
const ROW_AND_LINE = "h-[calc(100%+var(--mx-border-thin))]";

/** The stretch of a row: what is filled, its edge, and the step to the row that follows. */
export function OutlineStretch({
  outline,
  lane,
  across,
  row,
  index,
  next,
}: {
  outline: Outlined;
  /** `undefined`: it is not known yet how wide the table is. */
  lane: Lane | undefined;
  /** How wide the cell is, in what the lane is measured in. */
  across: number;
  row: readonly unknown[];
  index: number;
  /** Where the row that follows falls; `null` if it is not a row, or has no figure. */
  next: number | null;
}) {
  const at = outline.at(row, index);
  const { fill, stroke } = outline.paint(row, index);
  const roomy = lane?.roomy ?? false;
  // Without a place of its own it takes the whole cell.
  const { left, width } = lane ?? { left: 0, width: across };
  const x = (percent: number) => left + (percent / 100) * width;
  return (
    <svg
      aria-hidden="true"
      data-outline=""
      viewBox={`0 0 ${across} 1`}
      preserveAspectRatio="none"
      data-enter="line"
      className={`pointer-events-none absolute inset-x-0 top-0 block w-full overflow-visible ${ROW_AND_LINE}`}
    >
      {at === null ? null : (
        <path
          d={`M${x(outline.base)} 0H${x(at)}V1H${x(outline.base)}z`}
          className={`${fill} ${roomy ? "opacity-13" : "opacity-17"}`}
        />
      )}
      {at === null || !roomy ? null : (
        <path
          d={`M${x(at)} 0V1${next === null ? "" : `H${x(next)}`}`}
          vectorEffect="non-scaling-stroke"
          className={`fill-none stroke-(length:--mx-stroke-line) opacity-60 ${stroke}`}
        />
      )}
      {outline.mark === null || !roomy ? null : (
        <path
          d={`M${x(outline.mark.at)} 0V1`}
          vectorEffect="non-scaling-stroke"
          strokeDasharray={DASHES}
          className="fill-none stroke-(length:--mx-border-thin) stroke-foreground opacity-55"
        />
      )}
    </svg>
  );
}
