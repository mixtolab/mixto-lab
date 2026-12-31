/**
 * What series widgets share (task 14 of F2, ADR 0192): reading the result as an axis of categories
 * or time with one or more series, and building the chart option with the marks the person asks for
 * on them (reference lines, bands and annotations). It is the same in line, bars and combo: each
 * widget says which series go and of which kind, and here the rest is built. It carries no Zod: the
 * browser reads it. The schema of the marks is in `series-schema.ts`.
 *
 * None of this writes style: the colors, thicknesses and dotting of a projection are set by the
 * layer with the theme (ADR 0194). The numbers of the axis and the tooltip come from the format
 * function with the shape each axis declares (`valueFormat`).
 */
import type { BarPieces, ChartOption, ChartPick, RestDrawn } from "@mixto/charts";
import { resolveFormat, sameMagnitude, type ValueFormat } from "@mixto/core/format";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { ACCENTS, type Accent, choice, flag, LINE_BEND, option, type ValueForm } from "./choices";
import type { PointSelection } from "./control";
import { columnLabel } from "./name";
import { ABBREVIATE_FROM, comparedValue, slotIndex, toNumber } from "./numbers";

/** Cap of series of a series widget: the `max` of its measure slots. */
export const MAX_SERIES = 6;
/** Cap of each list of marks. */
export const MAX_MARKS = 6;
/** Maximum length of the name the person gives a mark. */
export const MAX_MARK_LABEL = 40;
/**
 * How the value of a reference line comes out: written by the person or calculated from the series.
 */
export const REFERENCE_KINDS = ["value", "average", "median", "min", "max"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/** The two value axes of a chart that has two: the mark of the left one says nothing. */
export const MARK_SIDES = ["left", "right"] as const;

/** The value axis a line or a band is measured on, when it is not the first one (ADR 0348). */
export interface OnAxis {
  readonly axis?: 1 | undefined;
}

const onAxis = (given: unknown): OnAxis => (option(given, "axis") === "right" ? { axis: 1 } : {});

/** A reference line on a value axis (a goal, an average). */
export interface ReferenceLine extends OnAxis {
  readonly label: string;
  readonly kind: ReferenceKind;
  /** The value, only with `kind: "value"`. */
  readonly value: number | null;
}

/** A band on the value axis: a healthy range, an alert zone. */
export interface ValueBand extends OnAxis {
  readonly label: string;
  readonly from: number;
  readonly to: number;
}

/** A band on the category or time axis: a campaign, a long holiday. */
export interface PeriodBand {
  readonly label: string;
  /** The axis value where it starts and where it ends, written as it comes in the result. */
  readonly from: string;
  readonly to: string;
}

/** An annotation: a name on the point of a series. */
export interface Annotation {
  readonly label: string;
  /** The axis value of the point, written as it comes in the result. */
  readonly at: string;
  /** The series, by its place (from 0) in the order the widget draws them. */
  readonly series: number;
}

export interface Marks {
  readonly references: readonly ReferenceLine[];
  readonly valueBands: readonly ValueBand[];
  readonly periodBands: readonly PeriodBand[];
  readonly annotations: readonly Annotation[];
}

export const NO_MARKS: Marks = { references: [], valueBands: [], periodBands: [], annotations: [] };

const text = (value: unknown): string =>
  typeof value === "string" ? value.slice(0, MAX_MARK_LABEL) : "";
const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const listOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value.slice(0, MAX_MARKS) : [];

/**
 * The marks the viewer delivers already validated. What does not serve is left out, not invented.
 */
export function readMarks(options: unknown): Marks {
  const references = listOf(option(options, "references")).flatMap((given) => {
    const kind = choice(REFERENCE_KINDS, option(given, "kind"), "value");
    const value = finite(option(given, "value"));
    if (kind === "value" && value === null) return [];
    const label = text(option(given, "label"));
    return [{ label, kind, value: kind === "value" ? value : null, ...onAxis(given) }];
  });
  const valueBands = listOf(option(options, "valueBands")).flatMap((given) => {
    const from = finite(option(given, "from"));
    const to = finite(option(given, "to"));
    return from === null || to === null
      ? []
      : [{ label: text(option(given, "label")), from, to, ...onAxis(given) }];
  });
  const periodBands = listOf(option(options, "periodBands")).flatMap((given) => {
    const from = option(given, "from");
    const to = option(given, "to");
    return typeof from === "string" && typeof to === "string" && from !== "" && to !== ""
      ? [{ label: text(option(given, "label")), from, to }]
      : [];
  });
  const annotations = listOf(option(options, "annotations")).flatMap((given) => {
    const at = option(given, "at");
    const series = option(given, "series") ?? 0;
    return typeof at === "string" && at !== "" && Number.isInteger(series) && Number(series) >= 0
      ? [{ label: text(option(given, "label")), at, series: Number(series) }]
      : [];
  });
  return { references, valueBands, periodBands, annotations };
}

/** How a line is told apart from the ones that carry the data itself (ADR 0296). */
export const SERIES_TONES = ["solid", "muted", "target"] as const;
export type SeriesTone = Exclude<(typeof SERIES_TONES)[number], "solid">;

/** The color of a series: that of its place, or one of the theme's palette (ADR 0329). */
export const SERIES_COLORS = ["auto", ...ACCENTS] as const;

/** The colors the person gave the series of a slot, in their order; `undefined`, that of its place. */
export function readColors(options: unknown, key: string): readonly (Accent | undefined)[] {
  const given = option(options, key);
  return Array.isArray(given)
    ? given.slice(0, MAX_SERIES).map((color) => ACCENTS.find((accent) => accent === color))
    : [];
}

/** How thick the lines are, how much their fill is seen and how a comparison is drawn (ADR 0339). */
export const LINE_THICKNESSES = ["thin", "normal", "thick"] as const;
export type LineThickness = (typeof LINE_THICKNESSES)[number];
export const FILL_STRENGTHS = ["soft", "medium", "strong"] as const;
export type FillStrength = (typeof FILL_STRENGTHS)[number];
export const COMPARED_STROKES = ["solid", "dashed"] as const;
export type ComparedStroke = (typeof COMPARED_STROKES)[number];

/** How the lines of a widget look, all of them. */
export interface LineLook {
  readonly thickness: LineThickness;
  readonly strength: FillStrength;
  /** Each value has its point, and not only the last. */
  readonly points: boolean;
  /** The color of what they are compared with; `undefined`, a gray or that of its line. */
  readonly comparedColor?: Accent | undefined;
  readonly comparedStroke: ComparedStroke;
}

/** Maximum length of the title of an axis. */
export const MAX_AXIS_TITLE = 60;

/** What a person says of the two axes, over what the data gives (ADR 0339). */
export interface AxesChoice {
  /** Where the value axis starts and ends; `null`, where the data asks for. */
  readonly minimum: number | null;
  readonly maximum: number | null;
  readonly valueTitle: string;
  readonly showCategories: boolean;
  readonly categoryTitle: string;
  readonly gridLines: boolean;
}

/**
 * How much a person leaves from the edge of its card to a drawing. They are steps of the theme and
 * not pixels: they grow and shrink with it (`MARGIN_WIDTHS` of `plot-columns.tsx`).
 */
export const MARGIN_STEPS = ["none", "tiny", "small", "medium", "large", "huge"] as const;
export type MarginStep = (typeof MARGIN_STEPS)[number];
export const MARGINS = ["auto", ...MARGIN_STEPS] as const;

/** What goes at each side of a drawing; `null`, as it comes. */
export interface Around<Room> {
  readonly top: Room | null;
  readonly right: Room | null;
  readonly bottom: Room | null;
  readonly left: Room | null;
}
export type MarginsChoice = Around<MarginStep>;

/** Whether somebody said how far the drawing goes from the edges of its card. */
export const isRoomy = (margins: MarginsChoice): boolean =>
  Object.values(margins).some((side) => side !== null);

export function readMargins(options: unknown): MarginsChoice {
  const side = (key: string) => MARGIN_STEPS.find((step) => step === option(options, key)) ?? null;
  return {
    top: side("marginTop"),
    right: side("marginRight"),
    bottom: side("marginBottom"),
    left: side("marginLeft"),
  };
}

export function readAxes(options: unknown): AxesChoice {
  const minimum = finite(option(options, "axisMin"));
  const maximum = finite(option(options, "axisMax"));
  // An axis that ends before it starts says nothing: it goes where the data asks for.
  const upsideDown = minimum !== null && maximum !== null && minimum >= maximum;
  const title = (key: string) => {
    const given = option(options, key);
    return typeof given === "string" ? given.trim().slice(0, MAX_AXIS_TITLE) : "";
  };
  return {
    minimum: upsideDown ? null : minimum,
    maximum: upsideDown ? null : maximum,
    valueTitle: title("valueTitle"),
    showCategories: flag(option(options, "showCategories"), true),
    categoryTitle: title("categoryTitle"),
    gridLines: flag(option(options, "gridLines"), true),
  };
}

/** A series the widget asks to draw. */
export interface SeriesPart {
  readonly type: "line" | "bar";
  /** The name the person sees: that of the option or that of its column. */
  readonly name: string;
  /** The slot and the place in it of its column. */
  readonly slot: string;
  readonly position: number;
  /** The slot of its projection, which is paired by place; `null` without projection. */
  readonly projection: string | null;
  /** 0, the left axis (or the bottom one, sideways); 1, the right one. */
  readonly valueAxis: 0 | 1;
  /** Series with the same stack add up one on top of another. */
  readonly stack: string | null;
  /** Fill under the line. */
  readonly area: boolean;
  /**
   * On a line: a quiet gray to compare against, or a dashed goal, gray too unless it asks for a
   * color. Absent, its theme color.
   */
  readonly tone?: SeriesTone | undefined;
  /** The color of the palette it takes. Absent, that of its place; a line with a tone has none. */
  readonly color?: Accent | undefined;
  /** On bars without a stack: the colors of up and down, by the side of zero (ADR 0311). */
  readonly bySign?: boolean | undefined;
  /** With `bySign`: what goes up is bad, and takes the color of going down (ADR 0336). */
  readonly upIsBad?: boolean | undefined;
  /** On bars that stand: what each one is measured against and how strong it goes (ADR 0336). */
  readonly pieces?: BarPieces | undefined;
  /**
   * The name its comparison period is drawn with, if the result brings it. On bars, which paint it
   * in themselves, it is only said when they are pointed at.
   */
  readonly compared?: string | undefined;
  /**
   * On a line: the bars before it already say it in themselves, so it is not drawn and it is only
   * said when they are pointed at (ADR 0336).
   */
  readonly unseen?: boolean | undefined;
  /** On a line: its points are not joined, and each one stands on a stem from zero (ADR 0361). */
  readonly stems?: boolean | undefined;
  /** On a line that goes over bars: the ground is seen around it (ADR 0361). */
  readonly halo?: boolean | undefined;
  /** In a plot with columns, the name the line says on its first stretch (ADR 0339). */
  readonly lead?: string | undefined;
  /** The same for its comparison. */
  readonly comparedLead?: string | undefined;
  /** Its comparison goes in gray and fills like it: with one line, the color says which is which. */
  readonly comparedQuiet?: boolean | undefined;
}

/** The shape of a value axis: that of its first column, with what the person fixed. */
export interface ValueAxisPlan {
  readonly slot: string;
  readonly form: ValueForm;
  /** What is said of the second axis: what a plan says of its axes is about the first one. */
  readonly own?:
    | (Pick<AxesChoice, "minimum" | "maximum"> & {
        readonly title: string;
        readonly fromZero: boolean;
      })
    | undefined;
}

export interface SeriesPlan {
  /** The slot of the category or time axis. */
  readonly axis: string;
  readonly series: readonly SeriesPart[];
  readonly valueAxes: readonly [ValueAxisPlan] | readonly [ValueAxisPlan, ValueAxisPlan];
  /** Bars sideways: the categories go from top to bottom. */
  readonly horizontal: boolean;
  readonly marks: Marks;
  /** Write each line's last value at its end (ADR 0296). */
  readonly endValues?: boolean | undefined;
  /** `false`: the value axis fits the data instead of starting at zero. Only for lines. */
  readonly fromZero?: boolean | undefined;
  /** `false`: neither the value axis nor its lines are drawn; the pointer still says each value. */
  readonly showValueAxis?: boolean | undefined;
  /** How far the value axis goes at least, if whoever builds the page says it (ADR 0336). */
  readonly reach?: { readonly from: number | null; readonly to: number | null } | undefined;
  /** The plot shares its columns with its figures: how much is before the first one (ADR 0339). */
  readonly columns?:
    | {
        readonly start: number;
        readonly inset: number;
        readonly scale?: boolean | undefined;
        /** How it is said where the values begin, with `{value}` in it. */
        readonly begins?: string | undefined;
        /** Its lines start at the first column, and not in the room of the names. */
        readonly within?: boolean | undefined;
        /** The names of the categories go under the drawing. */
        readonly categories?: boolean | undefined;
      }
    | undefined;
  /** The category that gathers the others: what it is called and how its bar goes (ADR 0336). */
  readonly rest?: { readonly name: string; readonly drawn: RestDrawn | "none" } | undefined;
  /** The room around a drawing that goes up to the edges of its card, in pixels (ADR 0339). */
  readonly margins?:
    | (Around<number> & {
        readonly inset: number;
        /** Where the plot itself starts, with its scale in that room (ADR 0361). */
        readonly start?: number | undefined;
      })
    | undefined;
  /**
   * On a time axis: it goes from half a step before the first instant to half a step after the last
   * one, whatever is drawn. Two drawings of the same rows then share their instants (ADR 0361).
   */
  readonly sameInstants?: boolean | undefined;
  /** What a person says of the axes; of those of values, of the first one (`own`, the second). */
  readonly axes?: AxesChoice | undefined;
  /** How its lines look. Without it, as the layer draws them. */
  readonly look?: LineLook | undefined;
  /** `false`: nothing opens on pointing at a category; it is still marked. */
  readonly pointed?: boolean | undefined;
  /** The lines curve between their points, without going over or under them. */
  readonly smooth?: boolean | undefined;
}

const ends = ({ from, to }: NonNullable<SeriesPlan["reach"]>) => ({
  ...(from === null ? {} : { from }),
  ...(to === null ? {} : { to }),
});

/** The name of the others, told apart from a value of the column that is called the same. */
function restName(name: string, keys: readonly unknown[]): string {
  let own = name;
  while (keys.some((key) => written(key) === own)) own = `${own} …`;
  return own;
}

/** The place of a column in the result, or `-1` if the slot does not have it. */
const at = (result: WidgetResult, slot: string, position: number) =>
  (result.slots[slot]?.length ?? 0) > position ? slotIndex(result, slot, position) : -1;

/** What the layer understands as «no data» in a category (the layer's `value-format.ts`). */
const NO_CATEGORY = "-";

/** How the category axis goes: dates without time as categories, instants on a time axis. */
function categoryAxis(column: WidgetColumn | undefined) {
  if (column?.type === "datetime") return { kind: "time" as const, shape: shape(column, {}) };
  if (column?.type === "date") return { kind: "category" as const, shape: shape(column, {}) };
  return { kind: "category" as const, shape: null };
}

function shape(
  column: WidgetColumn | undefined,
  override: Parameters<typeof resolveFormat>[1],
): ValueFormat | null {
  return column ? resolveFormat(column, override) : null;
}

/** A column without what says what it is in: for the axis that gathers several things. */
const unnamed = (column: WidgetColumn | undefined): WidgetColumn | undefined =>
  column && { ...column, format: undefined, currency: undefined, unit: undefined };

/** The shape of a value axis. It abbreviates like the figure of an indicator (`writers.value`). */
function valueShape(
  column: WidgetColumn | undefined,
  form: ValueForm,
  largest: number,
): ValueFormat | null {
  const compact =
    form.abbreviate === "always" || (form.abbreviate === "auto" && largest >= ABBREVIATE_FROM);
  return shape(column, {
    ...(form.format === "auto" ? {} : { kind: form.format }),
    ...(form.decimals === null ? (compact ? { decimals: null } : {}) : { decimals: form.decimals }),
    compact,
  });
}

/** The shape of each value in the tooltip: whole, without abbreviating. */
function pointShape(column: WidgetColumn | undefined, form: ValueForm): ValueFormat | null {
  return shape(column, {
    ...(form.format === "auto" ? {} : { kind: form.format }),
    ...(form.decimals === null ? {} : { decimals: form.decimals }),
    compact: false,
  });
}

/** The axis value as the person writes it in a mark: the text the result brings. */
const written = (raw: unknown): string =>
  raw === null || raw === undefined ? "" : typeof raw === "string" ? raw : String(raw);

/**
 * The chart option. Rows go in the order they arrive: the order is decided by the shape. A row
 * without a value on the axis is drawn as «no data», it is not lost.
 */
export function seriesOption(
  result: WidgetResult,
  plan: SeriesPlan,
  currency?: string | undefined,
): ChartOption {
  const axisAt = at(result, plan.axis, 0);
  const axisColumn = result.columns[axisAt];
  const category = categoryAxis(axisColumn);
  const rows = result.rows;
  const keys = rows.map((row) => row[axisAt]);
  const time = category.kind === "time";
  const instants = keys.map((key) => {
    const parsed = typeof key === "string" ? Date.parse(key) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : null;
  });
  // The others are not a value of the column: without a name of their own they read as one missing.
  const restAt = plan.rest && !time ? result.restRow : null;
  const categories = keys.map((key, row) =>
    row === restAt
      ? restName(plan.rest?.name ?? "", keys)
      : key === null || key === undefined || key === ""
        ? NO_CATEGORY
        : written(key),
  );
  const xOf = (index: number) => (time ? instants[index] : categories[index]);

  const columnsOf = (slot: string) => {
    const index = at(result, slot, 0);
    return index < 0 ? undefined : result.columns[index];
  };
  const columnAt = (slot: string | null, position: number) =>
    slot === null ? undefined : result.columns[at(result, slot, position)];
  /** Are the columns these parts draw in the same currency or unit? */
  const together = (parts: readonly SeriesPart[]) =>
    sameMagnitude(
      parts.flatMap((part) => [
        columnAt(part.slot, part.position),
        columnAt(part.projection, part.position),
      ]),
      currency,
    );
  // A stack that would join distinct currencies or units is not stacked: its height would say
  // nothing.
  const parts = plan.series.map((part) => {
    if (part.stack === null) return part;
    const pile = plan.series.filter(
      (other) => other.stack === part.stack && other.valueAxis === part.valueAxis,
    );
    return together(pile) ? part : { ...part, stack: null };
  });
  /**
   * Where each drawn series ends in a row: its value or, in a stack, the sum the library builds
   * (`samesign`: each value is added on the previous series of its stack whose total has its sign).
   * It goes in the order of the option: each real one and, behind it, its projection.
   */
  const reached = (row: readonly unknown[]) => {
    const drawn: { order: number; projected: boolean; pile: string | null; top: number | null }[] =
      [];
    for (const [order, part] of parts.entries()) {
      for (const [slot, projected] of [
        [part.slot, false],
        [part.projection, true],
      ] as const) {
        if (slot === null) continue;
        const index = at(result, slot, part.position);
        if (projected && index < 0) continue;
        const pile =
          part.stack === null ? null : projected ? projectionStack(part.stack) : part.stack;
        const value = index < 0 ? null : toNumber(row[index]);
        let top = value;
        if (value !== null && pile !== null) {
          for (const below of [...drawn].reverse()) {
            if (below.pile !== pile || below.top === null) continue;
            const axisOf = parts[below.order]?.valueAxis;
            if (axisOf !== part.valueAxis) continue;
            if ((value >= 0 && below.top > 0) || (value <= 0 && below.top < 0)) {
              top = value + below.top;
              break;
            }
          }
        }
        drawn.push({ order, projected, pile, top });
      }
    }
    return drawn;
  };
  /** The largest value an axis reaches, to know whether it is abbreviated: in a stack, its sum. */
  const largest = (axis: 0 | 1) => {
    let top = 0;
    for (const row of rows) {
      for (const one of reached(row)) {
        if (one.top === null || parts[one.order]?.valueAxis !== axis) continue;
        top = Math.max(top, Math.abs(one.top));
      }
    }
    return top;
  };

  const pointsOf = (index: number): (number | null)[] =>
    rows.map((row) => (index < 0 ? null : toNumber(row[index])));
  /**
   * Each point carries its row (`row`, ADR 0205): by it it is chosen on clicking. On a time axis a
   * row without an instant is not drawn, so the place of the point is not the row. A point without
   * a value carries it too: its category is still that row.
   */
  const pair = (values: readonly (number | null)[], unplaced?: ReadonlySet<number>) => {
    const point = (value: unknown, row: number) => {
      const known = values[row];
      if (!unplaced?.has(row) || known === null || known === undefined) return { value, row };
      return { value: time ? [instants[row], null] : null, said: known, row };
    };
    return time
      ? values.flatMap((value, row) => {
          const instant = instants[row];
          return instant === null || instant === undefined ? [] : [point([instant, value], row)];
        })
      : values.map(point);
  };
  /**
   * The rows where a line of a stack has no place: one it goes on top of has no value there, and has
   * one before and after. How high it goes is not known, and drawn on the ones that are left it
   * would fall as if the missing one were zero.
   */
  const withoutPlace = (order: number): ReadonlySet<number> => {
    const part = parts[order];
    const found = new Set<number>();
    if (!part || part.stack === null || part.type !== "line") return found;
    for (const below of parts.slice(0, order)) {
      if (below.stack !== part.stack || below.valueAxis !== part.valueAxis) continue;
      const values = pointsOf(at(result, below.slot, below.position));
      const first = values.findIndex((value) => value !== null);
      const last = values.findLastIndex((value) => value !== null);
      for (let row = first + 1; row < last; row += 1) if (values[row] === null) found.add(row);
    }
    return found;
  };

  const { comparedColor, comparedStroke } = plan.look ?? {};
  const series: DrawnSeries[] = [];
  const firstOnAxis = new Map<0 | 1, number>();
  /**
   * Where the real series of each part ended up in the option: a projection adds another behind.
   */
  const placed: number[] = [];
  parts.forEach((part, order) => {
    const index = at(result, part.slot, part.position);
    const column = result.columns[index];
    const real = pointsOf(index);
    const own = plan.valueAxes[part.valueAxis];
    const valueFormat = pointShape(column, own?.form ?? DEFAULT_SERIES_FORM);
    const projectedAt = projectionAt(result, part);
    const projected = projectedAt < 0 ? null : pointsOf(projectedAt);
    // The projection starts at the last real point: the line is not cut between the two.
    let last = -1;
    for (const [i, value] of real.entries()) if (value !== null) last = i;
    const tone = {
      ...(part.unseen ? { compared: true, unseen: true } : {}),
      ...(part.tone === "muted" || part.unseen ? { muted: true } : {}),
      ...(part.tone === "target" ? { goalLine: true } : {}),
    };
    /** Points on stems have no stroke of their own to choose. */
    const joined = part.type === "line" && !part.stems;
    const stroke = joined ? strokeOf(plan.look) : {};
    const curved = plan.smooth && joined ? CURVE : {};
    const base = {
      type: part.type,
      name: part.name,
      ...curved,
      ...stroke,
      ...(plan.look?.points && joined ? { everyPoint: true } : {}),
      ...(part.stems && part.type === "line" ? { stems: true } : {}),
      ...(part.halo && joined ? { halo: true } : {}),
      ...(plan.valueAxes.length > 1
        ? { [plan.horizontal ? "xAxisIndex" : "yAxisIndex"]: part.valueAxis }
        : {}),
      ...(part.stack === null ? {} : { stack: part.stack }),
      // Only the data itself is filled under.
      ...(part.area && part.tone === undefined ? { areaStyle: {} } : {}),
      ...tone,
      ...(part.color === undefined ? {} : { palettePlace: ACCENTS.indexOf(part.color) }),
      ...(part.bySign && part.stack === null
        ? { bySign: true, ...(part.upIsBad ? { upIs: "bad" } : {}) }
        : {}),
      ...(plan.endValues && part.tone !== "target" ? { lastValue: true } : {}),
      ...(valueFormat ? { valueFormat } : {}),
    };
    const unplaced = new Set(withoutPlace(order));
    // Its figure is said, but as long as all the others it would leave each of them without room.
    if (restAt !== null && plan.rest?.drawn === "none" && part.type === "bar") unplaced.add(restAt);
    const drawn: DrawnSeries = {
      ...base,
      ...(part.pieces && !plan.horizontal ? { pieces: part.pieces } : {}),
      ...(part.lead === undefined ? {} : { leadName: part.lead }),
      data: pair(real, unplaced),
    };
    if (!firstOnAxis.has(part.valueAxis)) firstOnAxis.set(part.valueAxis, order);
    placed.push(series.length);
    series.push(drawn);
    if (projected) {
      const projectedColumn = result.columns[projectedAt];
      // Only in the same currency or unit does the projection start from the last real one and is
      // written like it.
      const joins = sameMagnitude([column, projectedColumn], currency);
      const continued = projected.map((value, i) =>
        i < last
          ? null
          : i === last && joins
            ? // Points that are not joined have nothing to go on from.
              part.stems
              ? null
              : (real[i] ?? null)
            : value,
      );
      const otherFormat = joins
        ? null
        : pointShape(projectedColumn, own?.form ?? DEFAULT_SERIES_FORM);
      // In a stack, the projections stack among themselves: over the real one it would be counted
      // twice.
      series.push({
        ...base,
        ...(otherFormat ? { valueFormat: otherFormat } : {}),
        ...(part.stack === null ? {} : { stack: projectionStack(part.stack) }),
        projected: true,
        data: pair(continued),
      });
    }
    // Right behind its own: the layer gives it its color by that place.
    const name = comparedName(result, part);
    if (name !== null) {
      const field = result.slots[part.slot]?.[part.position] ?? "";
      series.push({
        type: "line",
        name,
        ...(plan.valueAxes.length > 1
          ? { [plan.horizontal ? "xAxisIndex" : "yAxisIndex"]: part.valueAxis }
          : {}),
        ...(valueFormat ? { valueFormat } : {}),
        ...curved,
        ...stroke,
        ...(comparedColor === undefined ? tone : { palettePlace: ACCENTS.indexOf(comparedColor) }),
        ...(comparedStroke === "dashed" ? { dashed: true } : {}),
        ...(part.type === "bar" ? { muted: true, unseen: true } : {}),
        ...(part.comparedQuiet
          ? {
              ...(comparedColor === undefined ? { muted: true } : {}),
              ...(part.area && part.stack === null ? { areaStyle: {} } : {}),
            }
          : {}),
        ...(part.comparedLead === undefined ? {} : { leadName: part.comparedLead }),
        ...(part.stems && part.type === "line" ? { stems: true } : {}),
        compared: true,
        data: pair(rows.map((_, row) => toNumber(comparedValue(result, row, field)))),
      });
    }
  });

  const valuesOf = (order: number) => {
    const part = parts[order];
    const values = part ? pointsOf(at(result, part.slot, part.position)) : [];
    return values.filter((value, row): value is number => value !== null && row !== restAt);
  };
  addMarks(series, plan, {
    first: firstOnAxis.get(0) ?? 0,
    second: firstOnAxis.get(1) ?? null,
    keyOf: (raw) => {
      const index = keys.findIndex((key) => written(key) === raw);
      return index < 0 ? null : xOf(index);
    },
    valueOf: (order, raw) => {
      const row = rows[keys.findIndex((key) => written(key) === raw)];
      // In a stack the point goes where its segment ends, not at the height of its value.
      const drawn = row ? reached(row).find((one) => one.order === order && !one.projected) : null;
      return drawn?.top ?? null;
    },
    seriesAt: (order) => placed[order] ?? -1,
    // All the others together are not one more of those an average is of.
    valuesOf: restAt === null ? null : valuesOf,
  });

  const categoryAxisOption = time
    ? {
        type: "time",
        ...(category.shape ? { valueFormat: category.shape } : {}),
        ...(plan.sameInstants ? halfStepAround(instants) : {}),
      }
    : {
        type: "category",
        data: categories,
        ...(category.shape ? { valueFormat: category.shape } : {}),
        ...(restAt === null || plan.rest === undefined || plan.rest.drawn === "none"
          ? {}
          : { rest: { at: restAt, drawn: plan.rest.drawn } }),
        ...(plan.horizontal ? { inverse: true } : {}),
      };
  const { axes } = plan;
  const titled = (title: string | undefined) =>
    title ? { name: title, nameLocation: "middle" } : {};
  const categoriesShown = {
    ...categoryAxisOption,
    ...titled(axes?.categoryTitle),
    ...(axes?.showCategories === false
      ? { axisLabel: { show: false }, axisTick: { show: false } }
      : {}),
  };
  const valueAxes = plan.valueAxes.map((axis, i) => {
    // An axis with series in different currencies or units names none: each series says its own in
    // the tooltip.
    const one = together(parts.filter((part) => part.valueAxis === i));
    const shown = valueShape(
      one ? columnsOf(axis.slot) : unnamed(columnsOf(axis.slot)),
      one ? axis.form : { ...axis.form, format: "number" },
      largest(i === 0 ? 0 : 1),
    );
    const said = i > 0 ? axis.own : axes && { ...axes, title: axes.valueTitle };
    // With two value axes, the grid is that of the first: two grids do not coincide and one does
    // not know which to look at (ADR 0215).
    return {
      type: "value",
      ...(plan.showValueAxis === false ? { show: false } : {}),
      ...((axis.own?.fromZero ?? plan.fromZero) === false ? { scale: true } : {}),
      ...(shown ? { valueFormat: shown } : {}),
      ...(i === 0 && plan.reach ? { reach: ends(plan.reach) } : {}),
      ...(i > 0 || axes?.gridLines === false ? { splitLine: { show: false } } : {}),
      ...(said
        ? {
            ...titled(said.title),
            ...(said.minimum === null ? {} : { min: said.minimum }),
            ...(said.maximum === null ? {} : { max: said.maximum }),
          }
        : {}),
    };
  });
  const values = valueAxes.length === 1 ? valueAxes[0] : valueAxes;
  return {
    ...(plan.columns ? { columns: plan.columns } : {}),
    ...(plan.margins ? { margins: plan.margins } : {}),
    // A click picks the category the tooltip is on: without its text, it still has to be there.
    tooltip: { trigger: "axis", ...(plan.pointed === false ? { showContent: false } : {}) },
    ...(plan.horizontal
      ? { xAxis: values, yAxis: categoriesShown }
      : { xAxis: categoriesShown, yAxis: values }),
    series,
  };
}

/** From half the shortest step before the first instant to half of it after the last one. */
function halfStepAround(instants: readonly (number | null)[]) {
  const known = instants.filter((one): one is number => one !== null).sort((a, b) => a - b);
  const steps = known.flatMap((one, at) => {
    const step = one - (known[at - 1] ?? one);
    return step > 0 ? [step] : [];
  });
  const [first, last] = [known[0], known.at(-1)];
  if (first === undefined || last === undefined || steps.length === 0) return {};
  const half = Math.min(...steps) / 2;
  return { min: first - half, max: last + half, containShape: false };
}

/** The name of the comparison series of a part, or `null` if it carries none. */
function comparedName(result: WidgetResult, part: SeriesPart): string | null {
  const field = result.slots[part.slot]?.[part.position];
  if (part.compared === undefined || field === undefined) return null;
  // Without comparing (or without being able to), there is no value to ask for: `undefined`,
  // whether there are rows or not.
  return comparedValue(result, 0, field) === undefined ? null : part.compared;
}

/** The place of the column of a part's projection, or `-1` if it does not have it. */
const projectionAt = (result: WidgetResult, part: SeriesPart) =>
  part.projection === null ? -1 : at(result, part.projection, part.position);

/**
 * The field each series of the option draws, in its order: that of its column. A projection says
 * that of the series it continues: the person sees a single series, with its dotted stretch, and
 * what they choose is that measure (ADR 0192, «The click on a point or on a category»).
 * It goes in the same order as `seriesOption`.
 */
export function seriesFields(result: WidgetResult, plan: SeriesPlan): readonly string[] {
  return plan.series.flatMap((part) => {
    const field = result.slots[part.slot]?.[part.position] ?? "";
    const times =
      1 + (projectionAt(result, part) < 0 ? 0 : 1) + (comparedName(result, part) === null ? 0 : 1);
    return Array.from({ length: times }, () => field);
  });
}

/**
 * The click on a series chart, or `undefined` if the document gives `select` no interactions (ADR
 * 0205): then the layer does not listen. On a point, the row and the field of its series; on a
 * whole category, only the row. A series that is not in `fields` chooses nothing: a field that is
 * not known is not written.
 */
export function seriesPick(
  selection: PointSelection | null,
  fields: readonly string[],
): ((pick: ChartPick) => void) | undefined {
  if (!selection) return undefined;
  return (pick) => {
    if (pick.series === null) {
      selection.pick(pick.row);
      return;
    }
    const field = fields[pick.series];
    if (field !== undefined && field !== "") selection.pick(pick.row, field);
  };
}

/** What a person chose of the stroke and the fill of the lines, as the layer names it. */
const strokeOf = (look: LineLook | undefined) => ({
  ...(look && look.thickness !== "normal" ? { weight: look.thickness } : {}),
  ...(look && look.strength !== "soft" ? { areaStrength: look.strength } : {}),
});

/** A curve that keeps to its points: between two of them it never goes over or under both. */
const CURVE = { smooth: LINE_BEND, smoothMonotone: "x" };

/** The stack of the projections of a stack: apart, so as not to add on top of the real series. */
const projectionStack = (stack: string) => `${stack}:projection`;

/** A series already built: the library's shape, with the type the layer asks for. */
type DrawnSeries = Record<string, unknown> & { type: SeriesPart["type"] };

const DEFAULT_SERIES_FORM: ValueForm = { format: "auto", decimals: null, abbreviate: "auto" };

interface MarkPlace {
  /** The part the lines and bands go on: the first of the left axis. */
  readonly first: number;
  /** The part those of the right axis go on: its first; `null` if nothing is drawn on it. */
  readonly second: number | null;
  /** The axis value of a row, by how the person writes it; `null` if there is no such row. */
  readonly keyOf: (raw: string) => unknown;
  readonly valueOf: (order: number, raw: string) => number | null;
  readonly seriesAt: (order: number) => number;
  /** What a calculated line of a part is of, when it is not all that is drawn. */
  readonly valuesOf: ((order: number) => readonly number[]) | null;
}

/** What a reference line is worth when it comes from the values; `null` without any. */
export function referenceOf(
  kind: Exclude<ReferenceKind, "value">,
  values: readonly number[],
): number | null {
  if (values.length === 0) return null;
  if (kind === "min") return Math.min(...values);
  if (kind === "max") return Math.max(...values);
  if (kind === "average") return values.reduce((sum, value) => sum + value, 0) / values.length;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const [before = 0, own = 0] = [sorted[middle - 1], sorted[middle]];
  return sorted.length % 2 === 1 ? own : (before + own) / 2;
}

/**
 * The marks go on the series with the library's shape, without style (ADR 0194, point 4). A band or
 * an annotation that names an axis value the result does not bring is not drawn: where it would go
 * is not invented. A line of `kind: "value"` was written by the person in the options and declares
 * it (`valueIs: "entered"`); the calculation ones are `type`, which the library calculates. Bands
 * only say their name and annotations go in `coord`, on a data point: they declare nothing.
 */
function addMarks(series: DrawnSeries[], plan: SeriesPlan, place: MarkPlace): void {
  const { marks, horizontal } = plan;
  const valueKey = horizontal ? "xAxis" : "yAxis";
  const categoryKey = horizontal ? "yAxis" : "xAxis";
  const named = (label: string) => (label === "" ? {} : { name: label });
  /** The lines and bands measured on one axis go on its series: the library takes its scale. */
  const put = (order: number, axis: 1 | undefined, periods: readonly unknown[]) => {
    const lines = marks.references
      .filter((line) => line.axis === axis)
      .flatMap((line): Record<string, unknown>[] => {
        const name = named(line.label);
        if (line.kind === "value") return [{ ...name, [valueKey]: line.value, valueIs: "entered" }];
        if (place.valuesOf === null) return [{ ...name, type: line.kind }];
        const value = referenceOf(line.kind, place.valuesOf(order));
        return value === null ? [] : [{ ...name, [valueKey]: value, valueIs: "computed" }];
      });
    const areas = [
      ...marks.valueBands
        .filter((band) => band.axis === axis)
        .map((band) => [
          { ...named(band.label), [valueKey]: Math.min(band.from, band.to) },
          { [valueKey]: Math.max(band.from, band.to) },
        ]),
      ...periods,
    ];
    const target = series[place.seriesAt(order)];
    if (target && lines.length > 0) target.markLine = { data: lines };
    if (target && areas.length > 0) target.markArea = { data: areas };
  };
  // A band over the categories belongs to no value axis: it goes with those of the first.
  const periods = marks.periodBands.flatMap((band) => {
    const from = place.keyOf(band.from);
    const to = place.keyOf(band.to);
    return from === null || to === null
      ? []
      : [[{ ...named(band.label), [categoryKey]: from }, { [categoryKey]: to }]];
  });
  put(place.first, undefined, periods);
  // Without a series on the right axis there is no scale to measure them on: they are not drawn.
  if (place.second !== null) put(place.second, 1, []);
  const points = new Map<number, Record<string, unknown>[]>();
  for (const note of marks.annotations) {
    const key = place.keyOf(note.at);
    const value = place.valueOf(note.series, note.at);
    if (key === null || value === null || note.series >= plan.series.length) continue;
    const coord = horizontal ? [value, key] : [key, value];
    const list = points.get(note.series) ?? [];
    list.push({ ...named(note.label), coord });
    points.set(note.series, list);
  }
  for (const [order, data] of points) {
    const owner = series[place.seriesAt(order)];
    if (owner) owner.markPoint = { data };
  }
}

/** Maximum length of the name the person gives a series. */
export const MAX_SERIES_NAME = 60;

/** The names the person gave the series of a slot, in their order. */
export function readNames(options: unknown, key: string): readonly string[] {
  const given = option(options, key);
  return Array.isArray(given)
    ? given.slice(0, MAX_SERIES).map((name) => (typeof name === "string" ? name : ""))
    : [];
}

const columnOf = (result: WidgetResult, slot: string, position: number) =>
  result.columns[at(result, slot, position)];

/** The parts of a measure slot: one per column, with its name. */
export function partsOf(
  result: WidgetResult,
  slot: string,
  names: readonly string[],
  part: Omit<SeriesPart, "name" | "slot" | "position">,
): SeriesPart[] {
  return (result.slots[slot] ?? []).slice(0, MAX_SERIES).map((field, position) => ({
    ...part,
    name: names[position] || columnLabel(columnOf(result, slot, position), field),
    slot,
    position,
  }));
}

/** Writes the name of a column with the calculation it comes from: «Temperature (maximum)». */
export type NameWithCalculation = (name: string, agg: Calculation) => string;
type Calculation = Exclude<NonNullable<WidgetColumn["agg"]>, "value">;

/**
 * Two series of the same column (its lowest and its highest) have the same label: each one says its
 * calculation. If that does not tell them apart either, the technical name does, which is unique.
 * The name a person gave is not touched.
 */
export function tellApart(
  result: WidgetResult,
  parts: readonly SeriesPart[],
  withCalculation?: NameWithCalculation,
): SeriesPart[] {
  const repeated = (list: readonly SeriesPart[], { name }: SeriesPart) =>
    list.filter((part) => part.name === name).length > 1;
  const columnFor = (part: SeriesPart) => columnOf(result, part.slot, part.position);
  const labelled = (part: SeriesPart) => part.name === columnLabel(columnFor(part), null);
  const said = parts.map((part) => {
    const agg = columnFor(part)?.agg;
    if (!labelled(part) || !repeated(parts, part)) return part;
    if (!withCalculation || agg === undefined || agg === "value") return part;
    return { ...part, name: withCalculation(part.name, agg) };
  });
  return said.map((part, index) => {
    const original = parts[index];
    const column = columnFor(part);
    return original && column && labelled(original) && repeated(said, part)
      ? { ...part, name: column.name }
      : part;
  });
}
