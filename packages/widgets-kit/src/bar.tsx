/**
 * The bar of a value against the largest of its group (ADR 0191): the table's bar cell and each
 * line of the ranking list use it. Its length comes from the data as it comes, without `style`: it
 * is a drawing that stretches, with the filled part painted in the color of the theme palette.
 */
import type { Accent } from "./choices";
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
