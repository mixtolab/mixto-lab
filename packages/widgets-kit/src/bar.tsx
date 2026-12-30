/**
 * The bar of a value against the largest of its group (ADR 0191): the table's bar cell and each
 * line of the ranking list use it. Its length comes from the data as it comes, without `style`: it
 * is a drawing that stretches, with the filled part painted in the color of the theme palette.
 */
import { ACCENT_STROKE, type Accent } from "./choices";
import { toNumber } from "./numbers";

/** The fill of each palette color. */
export const ACCENT_FILL: Readonly<Record<Accent, string>> = {
  chart1: "fill-chart-1",
  chart2: "fill-chart-2",
  chart3: "fill-chart-3",
  chart4: "fill-chart-4",
  chart5: "fill-chart-5",
  chart6: "fill-chart-6",
};

/** The largest size (without sign) among the values that are numbers; 0 if there is none. */
export function maxAbsOf(values: Iterable<unknown>): number {
  let max = 0;
  for (const value of values) {
    const size = Math.abs(toNumber(value) ?? 0);
    if (size > max) max = size;
  }
  return max;
}

/** How much of the bar a value takes, from 0 to 100, against the largest of its group. */
export function barShare(value: unknown, maxAbs: number): number {
  const number = toNumber(value);
  if (number === null || !(maxAbs > 0)) return 0;
  return Math.min(100, Math.round((Math.abs(number) / maxAbs) * 1000) / 10);
}

/**
 * The bar. `className` gives it its size with theme measures; it is an ornament: the value goes written
 * beside it.
 */
export function Bar({
  share,
  accent,
  className,
  fill,
}: {
  /** From 0 to 100 (`barShare`). */
  share: number;
  accent: Accent;
  className: string;
  /** The fill when it is not the accent one: a theme status color. */
  fill?: string | undefined;
}) {
  return (
    <svg
      aria-hidden="true"
      data-share={share}
      viewBox="0 0 100 1"
      preserveAspectRatio="none"
      className={`shrink-0 rounded-theme bg-muted ${className}`}
    >
      <path data-enter="bar" d={`M0 0h${share}v1H0z`} className={fill ?? ACCENT_FILL[accent]} />
    </svg>
  );
}

/**
 * The bar of a progress with room past its goal (ADR 0307): it goes up to `upTo` times the goal and
 * a mark says where the goal is, so what went over is seen going over. It is drawn with strokes, which
 * keep their thickness when the drawing stretches.
 */
export function GoalBar({
  progress,
  upTo,
  accent,
  stroke,
  className,
}: {
  /** How much of the goal was made: 1 is the goal. */
  progress: number;
  upTo: number;
  accent: Accent;
  /** The color when it is not the accent one. */
  stroke?: string | undefined;
  className: string;
}) {
  const at = (share: number) => Math.round((Math.max(0, Math.min(share, upTo)) / upTo) * 1000) / 10;
  const goal = at(1);
  const line = { fill: "none", vectorEffect: "non-scaling-stroke" } as const;
  return (
    <svg
      aria-hidden="true"
      data-share={at(progress)}
      viewBox="0 0 100 10"
      preserveAspectRatio="none"
      className={`overflow-visible ${className}`}
    >
      <path
        {...line}
        d="M0 5h100"
        strokeLinecap="round"
        className="stroke-muted stroke-(length:--spacing)"
      />
      {progress > 0 ? (
        <path
          {...line}
          data-enter="bar"
          d={`M0 5h${at(progress)}`}
          strokeLinecap="round"
          className={`stroke-(length:--spacing) ${stroke ?? ACCENT_STROKE[accent]}`}
        />
      ) : null}
      {upTo > 1 ? (
        <>
          <path {...line} d={`M${goal} 0v10`} className="stroke-card stroke-(length:--spacing)" />
          <path
            {...line}
            d={`M${goal} 0v10`}
            className="stroke-muted-foreground stroke-(length:--mx-stroke-spark)"
          />
        </>
      ) : null}
    </svg>
  );
}
