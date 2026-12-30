/**
 * The legend of a chart, in HTML (ADR 0194): each name with the swatch of its color. It goes
 * outside the canvas so that it breaks into lines in a narrow cell, is read whole (`PART_NAME`) and
 * a screen reader finds it. The colors are those of the theme's chart palette, in the same order
 * the layer hands them out and starting over when they run out.
 */
import { ACCENTS, type Accent } from "./choices";
import { PART_NAME } from "./name";
import type { SeriesTone } from "./series";

/**
 * The fill of each color of the categorical palette, in its order (`legend.test.tsx` compares it).
 */
export const PALETTE_FILLS = [
  "bg-chart-1",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
  "bg-chart-5",
  "bg-chart-6",
] as const;

/** The fill of the color the layer gives the series or data number `index`. */
export function paletteFill(index: number): string {
  return PALETTE_FILLS[index % PALETTE_FILLS.length] ?? PALETTE_FILLS[0];
}

/**
 * `details` goes with each name with what the widget wants to say of that part (its value, its
 * share of the total), in the same order; `null` or nothing, only the name. With `list` one part
 * goes per line, with its detail aligned to the right, as in a short table.
 */
export function ChartLegend({
  names,
  details = [],
  list = false,
  lines,
  colors = [],
  arrivals,
}: {
  names: readonly string[];
  details?: readonly (string | null)[];
  list?: boolean;
  /** For lines: each swatch is a short stroke, drawn as its series is (ADR 0296). */
  lines?: readonly (SeriesTone | undefined)[];
  /** The color each one asked for, in the same order; `undefined`, that of its place (ADR 0329). */
  colors?: readonly (Accent | undefined)[];
  /** Where the drawing gets to each part, from 0 to 1: its line arrives with it (ADR 0305). */
  arrivals?: readonly number[];
}) {
  // Two series can be called the same: each one's key is its name and how many times it already
  // came up.
  const seen = new Map<string, number>();
  const items = names.map((name, index) => {
    const times = seen.get(name) ?? 0;
    seen.set(name, times + 1);
    const detail = details[index] ?? null;
    const tone = lines?.[index];
    const color = colors[index];
    const fill = paletteFill(color === undefined ? index : ACCENTS.indexOf(color));
    const swatch =
      lines === undefined
        ? `size-2 shrink-0 rounded-pill ${fill}`
        : tone === "target"
          ? "w-3 shrink-0 border-t-thick border-dashed border-chart-guide"
          : `h-0.5 w-3 shrink-0 rounded-pill ${tone === "muted" ? "bg-chart-muted" : fill}`;
    return { key: `${name}\u0000${times}`, name, detail, swatch, at: arrivals?.[index] };
  });
  return (
    <ul
      className={`m-0 flex min-w-0 list-none gap-x-3 p-0 ${list ? "flex-col gap-y-2" : "flex-wrap gap-y-1"}`}
    >
      {items.map((item) => (
        <li
          key={item.key}
          data-enter={item.at === undefined ? undefined : "column"}
          data-enter-at={item.at}
          className="flex min-w-0 items-center gap-2"
        >
          <span aria-hidden="true" className={item.swatch} />
          <span className={PART_NAME}>{item.name}</span>
          {item.detail === null ? null : (
            <span
              className={`numeric shrink-0 text-caption text-muted-foreground ${list ? "ml-auto" : ""}`}
            >
              {item.detail}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
