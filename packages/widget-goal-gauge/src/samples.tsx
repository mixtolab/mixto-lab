/** The colors of what is drawn of a goal, and the sample of each one beside what it is called. */
import { ACCENT_FILL } from "@mixto/widgets-kit/bar";
import { ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import type { FigureTone } from "@mixto/widgets-kit/plot-columns";
import type { GoalOptions } from "./options";
import type { Standing } from "./pace";

/** The color of what is done. */
export interface Hue {
  readonly fill: string;
  readonly stroke: string;
}

/** `null`: it is not of how the goal ends, like a date among others. */
export function hueOf(standing: Pick<Standing, "met"> | null, chosen: GoalOptions): Hue {
  if (standing && chosen.target === "limit") {
    // Going over is not a taste: it is what the limit is there for.
    if (!standing.met) return { fill: "fill-danger", stroke: "stroke-danger" };
  } else if (standing?.met && chosen.highlightReached) {
    return { fill: "fill-success", stroke: "stroke-success" };
  }
  return { fill: ACCENT_FILL[chosen.accent], stroke: ACCENT_STROKE[chosen.accent] };
}

/** What goes over the goal: for, or against if it was a limit. */
export const extraOf = ({ target }: GoalOptions): string =>
  target === "limit" ? "fill-danger" : "fill-success";

export const TONE_FILL: Readonly<Record<FigureTone, string>> = {
  up: "fill-trend-up",
  down: "fill-trend-down",
  quiet: "fill-muted-foreground",
  plain: "fill-foreground",
};
export const TONE_STROKE: Readonly<Record<FigureTone, string>> = {
  up: "stroke-trend-up",
  down: "stroke-trend-down",
  quiet: "stroke-muted-foreground",
  plain: "stroke-foreground",
};

/** How see-through each part is over the card. */
export const SOFT = "opacity-35";
export const EXTRA = "opacity-50";
/** The strokes of what is not a figure: the goal, and an even pace. */
export const GOAL_LINE = "stroke-foreground/70 stroke-(length:--mx-stroke-spark)";
export const GOAL_DASH = "5 4";
export const EVEN_LINE = "stroke-chart-guide/75 stroke-(length:--mx-stroke-spark)";
export const AHEAD_DASH = "2.5 5.5";
export const LEFT_LINE = "stroke-muted-foreground stroke-(length:--mx-border-thin)";
export const LEFT_DASH = "3 2.5";

/** The mark of the goal across what is full. */
export const GOAL_MARK = "stroke-(length:--mx-border-thick) stroke-foreground";

/** A piece of line, or of what is full. */
export type LineKind = "line" | "ahead" | "even" | "goal";
export type BoxKind = "done" | "soon" | "extra" | "left" | "rest";
export type SampleKind = LineKind | BoxKind;

const isLine = (kind: SampleKind): kind is LineKind =>
  kind === "line" || kind === "ahead" || kind === "even" || kind === "goal";

/** A square of `BOX` pixels with what a part is full of, to go inside a drawing. */
export const BOX = 10;
export function BoxMark({ kind, hue, chosen }: { kind: BoxKind; hue: Hue; chosen: GoalOptions }) {
  const how = {
    done: hue.fill,
    soon: `${hue.fill} ${SOFT}`,
    extra: `${extraOf(chosen)} ${EXTRA}`,
    rest: "fill-chart-track",
    left: `fill-none ${LEFT_LINE}`,
  }[kind];
  return (
    <path
      d="M2 .5H8A1.5 1.5 0 0 1 9.5 2V8A1.5 1.5 0 0 1 8 9.5H2A1.5 1.5 0 0 1 .5 8V2A1.5 1.5 0 0 1 2 .5Z"
      strokeDasharray={kind === "left" ? "2 1.5" : undefined}
      className={how}
    />
  );
}

/** A small piece of what is drawn. */
export function Sample({ kind, hue, chosen }: { kind: SampleKind; hue: Hue; chosen: GoalOptions }) {
  if (!isLine(kind)) {
    return (
      <svg aria-hidden="true" viewBox={`0 0 ${BOX} ${BOX}`} className="size-2.5 shrink-0">
        <BoxMark kind={kind} hue={hue} chosen={chosen} />
      </svg>
    );
  }
  const own = `${hue.stroke} stroke-(length:--mx-stroke-line)`;
  return (
    <svg aria-hidden="true" viewBox="0 0 18 8" className="h-2 w-4.5 shrink-0 fill-none">
      <path
        d="M1 4H17"
        strokeLinecap={kind === "ahead" ? "round" : undefined}
        strokeDasharray={kind === "ahead" ? "2.5 4" : undefined}
        className={{ even: EVEN_LINE, goal: GOAL_MARK, line: own, ahead: own }[kind]}
      />
    </svg>
  );
}
