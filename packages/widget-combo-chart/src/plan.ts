/**
 * What is drawn (ADR 0361): the bars and the lines, each in a drawing of its own or all in one, with
 * the same columns. It says nothing of what the data is about: whether it is over dates or names, and
 * which colors and rules each one takes, comes from the result and from what the page chose.
 */
import type { WidgetResult } from "@mixto/widgets";
import { ACCENTS, type Accent } from "@mixto/widgets-kit/choices";
import { decimalsIn, stackColumn, toDecimals } from "@mixto/widgets-kit/columns";
import type { Contrast, Measure } from "@mixto/widgets-kit/figures";
import { measureOf, sidesOf } from "@mixto/widgets-kit/figures";
import { barSample, lineSample, pointSample } from "@mixto/widgets-kit/legend";
import { comparedValue, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import {
  type NameWithCalculation,
  type OnAxis,
  partsOf,
  type SeriesPart,
  type SeriesPlan,
  tellApart,
} from "@mixto/widgets-kit/series";
import type { ComboOptions } from "./options";

export interface ComboParts {
  readonly bars: readonly SeriesPart[];
  readonly lines: readonly SeriesPart[];
}

/** Whether the axis is of dates: only between two dates something happened. */
export const isDated = (main: WidgetResult): boolean => {
  const type = measureOf(main, "axis", 0).column?.type;
  return type === "date" || type === "datetime";
};

/**
 * The bars and then the lines, each with the color of its place among all of them: wherever it is
 * drawn, it is the one the panel shows.
 */
export function partsFor(
  main: WidgetResult,
  chosen: ComboOptions,
  withCalculation?: NameWithCalculation,
): ComboParts {
  const projections = main.slots.projection?.length ?? 0;
  const joined = chosen.join === "always" || (chosen.join === "dates" && isDated(main));
  const common = { projection: null, area: false };
  const bars = partsOf(main, "bars", chosen.barNames, {
    ...common,
    type: "bar",
    valueAxis: 0,
    stack: chosen.stacked ? "bars" : null,
  });
  const lines = partsOf(main, "lines", chosen.lineNames, {
    ...common,
    type: "line",
    valueAxis: 1,
    stack: null,
  }).map((part) => ({
    ...part,
    ...(part.position < projections ? { projection: "projection" } : {}),
    ...(joined ? {} : { stems: true }),
  }));
  const named = tellApart(main, [...bars, ...lines], withCalculation).map((part, place) => {
    const asked = part.type === "bar" ? chosen.barColors : chosen.lineColors;
    return { ...part, color: asked[part.position] ?? ACCENTS[place % ACCENTS.length] };
  });
  return { bars: named.slice(0, bars.length), lines: named.slice(bars.length) };
}

const colorOf = (part: SeriesPart): Accent => part.color ?? ACCENTS[0];

/** A sample of a measure, as it is drawn. */
export const sampleOf = (part: SeriesPart): string =>
  part.type === "bar"
    ? barSample(colorOf(part))
    : part.stems
      ? pointSample(colorOf(part))
      : lineSample({ color: colorOf(part) });

/** What several bars add up to, row by row: what is not known is not counted as zero. */
export function sumOf(measures: readonly (readonly unknown[])[]): readonly unknown[] {
  const [first = []] = measures;
  return first.map((_, row) => {
    const known = measures.map((values) => values[row]).filter((one) => toNumber(one) !== null);
    if (known.length < 2) return known[0] ?? null;
    const total = known.reduce<number>((sum, one) => sum + (toNumber(one) ?? 0), 0);
    return toDecimals(total, decimalsIn(known));
  });
}

/** The measure that is said large and looked at beside the line. */
export interface Main {
  /** `null`, the total of all the bars. */
  readonly part: SeriesPart | null;
  readonly own: Measure;
  readonly contrast: Contrast | null;
}

/** What a measure is compared with: the same of another period. */
export function contrastIn(
  main: WidgetResult,
  part: SeriesPart,
  period: { readonly name: string; readonly lead: string } | null,
): Contrast | null {
  const field = main.slots[part.slot]?.[part.position] ?? "";
  const values = main.rows.map((_, row) => comparedValue(main, row, field));
  if (!period || values.every((value) => toNumber(value) === null)) return null;
  const { column } = measureOf(main, part.slot, part.position);
  return {
    key: `${part.slot}:compared`,
    ...period,
    ...sidesOf(main),
    position: null,
    column,
    values,
  };
}

/** What the bars are looked at by: what they add up to if they are one total, or the first one. */
export function mainBars(
  main: WidgetResult,
  bars: readonly SeriesPart[],
  chosen: ComboOptions,
  period: { readonly name: string; readonly lead: string } | null,
  comparable: Writers["comparable"],
): Main | null {
  const [first] = bars;
  if (!first) return null;
  const all = bars.map((part) => measureOf(main, part.slot, part.position));
  const whole = chosen.stacked && bars.length > 1 && comparable(...all.map(({ column }) => column));
  const one = contrastIn(main, first, period);
  if (!whole) {
    return { part: first, own: measureOf(main, first.slot, first.position), contrast: one };
  }
  const bases = bars.map((part) => contrastIn(main, part, period));
  // With one missing, the total would be compared with less. One that had nothing is not missing.
  const values = sumOf(bases.map((base) => base?.values ?? [])).map((value, row) =>
    one?.settled !== true &&
    bases.some((base, at) => toNumber(base?.values[row]) === null && has(all[at], row))
      ? null
      : value,
  );
  return {
    part: null,
    own: {
      column: stackColumn(all.map(({ column }) => column)),
      values: sumOf(all.map((measure) => measure.values)),
    },
    contrast: one && bases.every((base) => base !== null) ? { ...one, values } : null,
  };
}

const has = (own: Measure | undefined, row: number) => toNumber(own?.values[row]) !== null;

export interface DrawnAsked {
  readonly main: WidgetResult;
  readonly parts: ComboParts;
  readonly chosen: ComboOptions;
  /** The rows whose bar goes in full color. */
  readonly full: readonly number[];
  readonly restName: string;
  /** How what each one is compared with is called, or `null` if nothing is compared. */
  readonly compared: ((name: string) => string) | null;
}

const NONE = { references: [], valueBands: [], periodBands: [], annotations: [] };

/** The bars, as strong as they go and with the level of each one they are compared with. */
function barsDrawn({ main, parts, chosen, full, compared }: DrawnAsked): readonly SeriesPart[] {
  const several = parts.bars.length > 1 && chosen.stacked;
  const { comparedColor } = chosen.look;
  return parts.bars.map((part) => {
    const field = main.slots[part.slot]?.[part.position] ?? "";
    const against = main.rows.map((_, row) => toNumber(comparedValue(main, row, field)));
    // A part of a total starts where another one ends: its level would be over nothing.
    const level = compared !== null && !several && against.some((value) => value !== null);
    const pieces =
      chosen.fill === "full" && !level
        ? undefined
        : {
            ...(level
              ? {
                  against,
                  kind: "level" as const,
                  place: comparedColor && ACCENTS.indexOf(comparedColor),
                }
              : {}),
            full: chosen.fill === "full" ? (true as const) : full,
          };
    return { ...part, pieces, compared: compared?.(part.name) };
  });
}

function linesDrawn({ parts, compared }: DrawnAsked): readonly SeriesPart[] {
  // With one line, its color says which is which: what it is compared with goes in gray.
  const one = parts.lines.length === 1;
  return parts.lines.map((part) => ({
    ...part,
    compared: compared?.(part.name),
    comparedQuiet: one,
  }));
}

/** Everything in one drawing: the bars on the left axis and the lines on the right one. */
export function overPlan(asked: DrawnAsked): SeriesPlan {
  const { chosen, parts, restName } = asked;
  const { leftAxes, rightAxes, look } = chosen;
  const stands = parts.lines.some(({ stems }) => stems);
  return {
    axis: "axis",
    series: [
      ...barsDrawn(asked),
      ...linesDrawn(asked).map((part) => ({ ...part, halo: chosen.lineHalo || undefined })),
    ],
    valueAxes: [
      { slot: "bars", form: chosen.leftForm },
      {
        slot: "lines",
        form: chosen.rightForm,
        own: {
          minimum: rightAxes.minimum,
          maximum: rightAxes.maximum,
          title: rightAxes.valueTitle,
          // What stands on a stem says how much it is by its height.
          fromZero: stands || chosen.lineStart === "zero",
        },
      },
    ],
    horizontal: false,
    marks: chosen.marks,
    smooth: chosen.smooth,
    look,
    // The ends of the bars say up to where they go at least: one that is cut says another amount.
    axes: { ...leftAxes, minimum: null, maximum: null },
    ...(leftAxes.minimum === null && leftAxes.maximum === null
      ? {}
      : { reach: { from: leftAxes.minimum, to: leftAxes.maximum } }),
    // Among soft bars, a gray one says that it is not one more of them.
    rest: { name: restName, drawn: chosen.fill === "soft" ? "muted" : "bar" },
    pointed: chosen.showCard,
  };
}

const onFirst = <Mark extends OnAxis>(marks: readonly Mark[], axis: 0 | 1): readonly Mark[] =>
  marks.filter((mark) => (mark.axis ?? 0) === axis).map((mark) => ({ ...mark, axis: undefined }));

/** One of the two, in a drawing of its own. What was put on its axis, or on one of it, goes along. */
export function stripPlan(asked: DrawnAsked, which: "bars" | "lines"): SeriesPlan {
  const { chosen, parts } = asked;
  const bars = which === "bars";
  const axis = bars ? 0 : 1;
  const before = bars ? 0 : parts.bars.length;
  const own = (bars ? barsDrawn(asked) : linesDrawn(asked)).map((part) => ({
    ...part,
    valueAxis: 0 as const,
  }));
  const { marks } = chosen;
  const plan = overPlan(asked);
  const stands = parts.lines.some(({ stems }) => stems);
  return {
    ...plan,
    series: own,
    valueAxes: [
      bars ? { slot: "bars", form: chosen.leftForm } : { slot: "lines", form: chosen.rightForm },
    ],
    marks: {
      ...NONE,
      references: onFirst(marks.references, axis),
      valueBands: onFirst(marks.valueBands, axis),
      // What happened, happened to both.
      periodBands: marks.periodBands,
      annotations: marks.annotations.flatMap((note) => {
        const series = note.series - before;
        return series < 0 || series >= own.length ? [] : [{ ...note, series }];
      }),
    },
    ...(bars
      ? {}
      : {
          axes: chosen.rightAxes,
          reach: undefined,
          fromZero: stands || chosen.lineStart === "zero",
        }),
  };
}
