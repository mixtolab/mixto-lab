/**
 * The legend of a chart, in HTML (ADR 0194): each name with the swatch of its color. It goes
 * outside the canvas so that it breaks into lines in a narrow cell, is read whole (`PART_NAME`) and
 * a screen reader finds it. The colors are those of the theme's chart palette, in the same order
 * the layer hands them out and starting over when they run out.
 */
import { ACCENTS, type Accent, type Tone } from "./choices";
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

/** The fill of each color a scale may have, in its strongest shade. */
export const TONE_FILLS: Readonly<Record<Tone, string>> = {
  scale: "bg-chart-sequential-4",
  low: "bg-chart-diverging-1",
  high: "bg-chart-diverging-5",
  chart1: "bg-chart-1",
  chart2: "bg-chart-2",
  chart3: "bg-chart-3",
  chart4: "bg-chart-4",
  chart5: "bg-chart-5",
  chart6: "bg-chart-6",
};

const accentAt = (index: number): Accent => ACCENTS[index % ACCENTS.length] ?? ACCENTS[0];

/** The same colors in the stroke of a dashed line. */
const PALETTE_BORDERS = [
  "border-chart-1",
  "border-chart-2",
  "border-chart-3",
  "border-chart-4",
  "border-chart-5",
  "border-chart-6",
] as const;

/** The two grays of a line: what is compared against and a goal (ADR 0296). */
const GRAY_FILLS = { muted: "bg-chart-muted", guide: "bg-chart-guide" } as const;
const GRAY_BORDERS = { muted: "border-chart-muted", guide: "border-chart-guide" } as const;

/**
 * A sample of a line, drawn as the layer draws it: with its color, in the gray of what is compared
 * against, or dashed. A dashed one is longer: in less, a browser draws a single stroke.
 */
export function lineSample({
  tone,
  color,
  dashed = tone === "target",
  inColumns = false,
}: {
  readonly tone?: SeriesTone | undefined;
  /** Without one, the gray of its tone. */
  readonly color?: Accent | undefined;
  readonly dashed?: boolean | undefined;
  /** Its plot shares its columns with its figures: there the layer writes every gray darker. */
  readonly inColumns?: boolean;
}): string {
  const place = color === undefined || tone === "muted" ? null : ACCENTS.indexOf(color);
  const gray = tone === "target" || inColumns ? "guide" : "muted";
  if (dashed) {
    const stroke = place === null ? GRAY_BORDERS[gray] : PALETTE_BORDERS[place];
    return `w-5 shrink-0 border-t-thick border-dashed ${stroke}`;
  }
  return `h-0.5 w-3 shrink-0 rounded-pill ${place === null ? GRAY_FILLS[gray] : paletteFill(place)}`;
}

/** A sample of points that are not joined. */
export const pointSample = (color: Accent): string =>
  `size-2 shrink-0 rounded-pill ${paletteFill(ACCENTS.indexOf(color))}`;

/** A sample of what is an area and not a stroke: a bar, or a part of one. */
export const barSample = (color: Accent): string =>
  `size-2 shrink-0 rounded-theme-small ${paletteFill(ACCENTS.indexOf(color))}`;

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
  inColumns = false,
  arrivals,
}: {
  names: readonly string[];
  details?: readonly (string | null)[];
  list?: boolean;
  /** For lines: each swatch is a short stroke, drawn as its series is (ADR 0296). */
  lines?: readonly (SeriesTone | undefined)[];
  /** The color each one asked for, in the same order; `undefined`, that of its place (ADR 0329). */
  colors?: readonly (Accent | undefined)[];
  /** For lines: their plot shares its columns with their figures (`lineSample`). */
  inColumns?: boolean;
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
    // Without a color of its own, that of its place: only a goal goes without any.
    const color = colors[index] ?? (tone === undefined ? accentAt(index) : undefined);
    const swatch =
      lines === undefined
        ? `size-2 shrink-0 rounded-pill ${paletteFill(ACCENTS.indexOf(color ?? accentAt(index)))}`
        : lineSample({ tone, color, inColumns });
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
