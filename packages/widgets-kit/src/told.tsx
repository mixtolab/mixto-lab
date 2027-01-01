/**
 * Something a widget found in its own figures, said large beside them (ADR 0361 and 0366). When it is
 * about some of what is drawn, choosing it tells apart which.
 */
import type { ReactNode } from "react";
import { FIGURE_TONES, type FigureTone } from "./plot-columns";

export interface Finding {
  readonly label: string;
  readonly figure: string;
  /** What the figure counts, or its value; empty, nothing. */
  readonly unit: string;
  readonly tone?: FigureTone | undefined;
  /** Beside the figure: in which part of what is drawn it is. */
  readonly tag?: ReactNode;
  /** The sample of what it is of, as it is drawn. */
  readonly swatch?: ReactNode;
}

/** From how many letters a figure is a name that would take several lines at the size of a number. */
const LONG = 24;

export function Told({
  said,
  marked,
  onMark,
  hint,
  small = false,
  under = false,
}: {
  said: Finding;
  marked: boolean;
  /** `null`: there is nothing to tell apart. */
  onMark: (() => void) | null;
  /** What choosing it does. */
  hint: string;
  /** Beside one that rules: its figure is not as large. */
  small?: boolean;
  /** What the figure is of goes in a line of its own under it, and not beside it. */
  under?: boolean;
}) {
  const inside = (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
        {said.swatch}
        <span className="min-w-0 truncate">{said.label}</span>
      </span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span
          className={`numeric line-clamp-2 min-w-0 break-words font-figure text-foreground ${said.figure.length > LONG ? "text-heading" : small ? "text-body-large" : "text-display-small"}`}
        >
          {said.figure}
        </span>
        {said.tag}
        {said.unit === "" || under ? null : (
          <span
            className={`numeric ${small ? "text-caption" : "text-body"} ${FIGURE_TONES[said.tone ?? "quiet"]}`}
          >
            {said.unit}
          </span>
        )}
      </span>
      {under && said.unit !== "" ? (
        <span
          className={`numeric block min-w-0 truncate text-caption ${FIGURE_TONES[said.tone ?? "quiet"]}`}
        >
          {said.unit}
        </span>
      ) : null}
    </>
  );
  if (!onMark) return <div className="min-w-0">{inside}</div>;
  return (
    <button
      type="button"
      aria-pressed={marked}
      title={hint}
      onClick={onMark}
      className="-mx-2 -my-1 min-w-0 cursor-pointer rounded-theme border-0 bg-transparent px-2 py-1 text-left hover:bg-muted aria-pressed:bg-primary/10"
    >
      {inside}
    </button>
  );
}
