/**
 * Something a widget found in its own figures, said large beside them (ADR 0361 and 0366). When it is
 * about some of what is drawn, choosing it tells apart which.
 */
import { FIGURE_TONES, type FigureTone } from "./plot-columns";

export interface Finding {
  readonly label: string;
  readonly figure: string;
  /** What the figure counts, or its value; empty, nothing. */
  readonly unit: string;
  readonly tone?: FigureTone | undefined;
}

/** From how many letters a figure is a name that would take several lines at the size of a number. */
const LONG = 24;

export function Told({
  said,
  marked,
  onMark,
  hint,
}: {
  said: Finding;
  marked: boolean;
  /** `null`: there is nothing to tell apart. */
  onMark: (() => void) | null;
  /** What choosing it does. */
  hint: string;
}) {
  const inside = (
    <>
      <span className="block min-w-0 truncate text-caption text-muted-foreground">
        {said.label}
      </span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span
          className={`numeric line-clamp-2 min-w-0 break-words font-figure text-foreground ${said.figure.length > LONG ? "text-heading" : "text-display-small"}`}
        >
          {said.figure}
        </span>
        {said.unit === "" ? null : (
          <span className={`numeric text-body ${FIGURE_TONES[said.tone ?? "quiet"]}`}>
            {said.unit}
          </span>
        )}
      </span>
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
