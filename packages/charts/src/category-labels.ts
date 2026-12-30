/**
 * The names of a category axis (ADR 0241). By default the library hides those that do not fit and
 * bars are left without a name. If whole they do not run into the next one, all are written. If
 * they do and there is room, the long one is cut with "…" (the tooltip on hover says it whole).
 * Without room for each, one out of every few is written, with the room of those few: the library
 * measured the names whole and, with long ones on a phone, could leave the axis without any. Short
 * names and dates are left to the library: a cut date says nothing.
 */
/** Above this number not all are written, even if they fit: they would not be readable. */
const MAX_NAMED = 30;
/** With less width than this per category, a cut name says nothing. */
const MIN_BAND = 44;
const GAP = 4;
/** How a date arrives at the axis (ISO 8601). */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// An alias and not an interface: the library receives any object with text keys.
export type CategoryLabels = {
  readonly xAxis: {
    readonly axisLabel: {
      readonly interval: number | "auto";
      readonly overflow: "truncate" | "none";
      readonly width: number | null;
    };
  };
};

export interface LabelMeasures {
  /** At which pixel category number `index` ended up. */
  readonly positionOf: (index: number) => unknown;
  /** How wide a name written with the axis font is. */
  readonly widthOf: (text: string) => number;
}

/**
 * What is added to the option of an already drawn chart, or `null` if it has no category axis at
 * the bottom. The stretch of each name is measured on the drawing, so it already discounts what the
 * side axes take up, whether figures or long names (a heat map). It works both ways: when the
 * canvas narrows it returns the default.
 */
export function categoryLabels(
  option: Readonly<Record<string, unknown>>,
  { positionOf, widthOf }: LabelMeasures,
): CategoryLabels | null {
  const axis: unknown = option.xAxis;
  if (!isRecord(axis) || axis.type !== "category" || !Array.isArray(axis.data)) return null;
  const count = axis.data.length;
  if (count < 2) return null;
  const first = positionOf(0);
  const second = positionOf(1);
  if (typeof first !== "number" || typeof second !== "number") return null;
  const band = Math.floor(Math.abs(second - first));
  // Without measurements (a canvas without width) there is nothing to adjust.
  if (!Number.isFinite(band) || band <= 0) return null;

  const values = axis.data.map((item: unknown) => (isRecord(item) ? item.value : item));
  const format = isRecord(axis.axisLabel) ? axis.axisLabel.formatter : undefined;
  const widths = values.map((value, index) =>
    widthOf(String(typeof format === "function" ? format(value, index) : value)),
  );
  // Those at the ends, besides, cannot stick out much from their stretch: they would go off the
  // canvas.
  const ends = Math.max(widths[0] ?? 0, widths[count - 1] ?? 0);
  const whole =
    ends <= band + 2 * GAP &&
    widths.every((width, i) => i === 0 || ((widths[i - 1] ?? 0) + width) / 2 + GAP <= band);

  const dates = values.every((value) => typeof value === "string" && ISO_DATE.test(value));
  const short = dates || widths.every((width) => width <= MIN_BAND);
  if (count > MAX_NAMED && short) return null;
  if (whole && count <= MAX_NAMED) return labels(0, "none", null);
  if (short && (dates || band < MIN_BAND)) return labels("auto", "none", null);
  const every = Math.ceil(MIN_BAND / band);
  return labels(every - 1, "truncate", every * band - GAP);
}

function labels(
  interval: number | "auto",
  overflow: "truncate" | "none",
  width: number | null,
): CategoryLabels {
  return { xAxis: { axisLabel: { interval, overflow, width } } };
}
