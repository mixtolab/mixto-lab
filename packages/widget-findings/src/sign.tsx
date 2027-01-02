/** What tells each thing that may happen from the others before it is read (ADR 0411). */
import type { NewsKind } from "./options";

const GOAL = "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z";

const SIGNS: Readonly<Record<NewsKind, string>> = {
  highest: "M5 3h14M12 20V8M7 13l5-5 5 5",
  lowest: "M5 21h14M12 4v12M7 11l5 5 5-5",
  rise: "M4 18l6-6 4 3 6-9M15 6h5v5",
  fall: "M4 6l6 6 4-3 6 9M15 18h5v-5",
  up: "M7 12l5-5 5 5M7 18l5-5 5 5",
  down: "M7 6l5 5 5-5M7 12l5 5 5-5",
  broke: "M4 17L12 8l8 10M20 12v6h-6",
  back: "M4 7l8 9 8-10M20 12V6h-6",
  still: "M5 9h14M5 15h14",
  gone: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12h8",
  new: "M12 5v14M5 12h14",
  first: "M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3",
  missed: GOAL,
  reached: GOAL,
  missing: GOAL,
  reaching: GOAL,
  never: GOAL,
  always: GOAL,
};

export function Sign({ kind }: { kind: NewsKind }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0 stroke-muted-foreground stroke-(length:--mx-border-thick)"
    >
      <path d={SIGNS[kind]} />
    </svg>
  );
}
