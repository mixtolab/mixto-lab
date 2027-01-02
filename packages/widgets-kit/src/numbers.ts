/**
 * What a widget does with the numbers that reach it. Values travel as they come (a decimal figure
 * arrives as text) and are written with the product's format function (ADR 0164): here they are
 * only read, compared and placed in a slot. What is calculated (a change, a progress) is decided
 * with the number as it ends up written, not with the one the calculation gave: the arrow, the
 * color and the met goal say the same as the text (ADR 0184).
 */

import { SHARE_SHAPE, shownShare } from "@mixto/charts/share";
import {
  type FormatOverride,
  formatResultText,
  resolveFormat,
  roundAsWritten,
  sameMagnitude,
  tolerantFormatter,
  type ValueFormat,
} from "@mixto/core/format";
import type { WidgetColumn, WidgetFormat, WidgetResult } from "@mixto/widgets";
import type { ValueForm } from "./choices";
import { type PeriodText, periodText } from "./period";

// With the point and the figures that follow it in a separate group: with `\d+\.?\d*` a long text
// that is not a number jams the page (ADR 0231).
const NUMBER_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** A number, or `null` if the value is not one. A `NaN` or an infinity are not numbers here. */
export function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && NUMBER_TEXT.test(value.trim())) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

/** The place of the column that a field of a slot takes, or -1 if the slot does not have it. */
export function slotIndex(result: WidgetResult, slot: string, position = 0): number {
  const name = result.slots[slot]?.[position];
  return name === undefined ? -1 : result.columns.findIndex((column) => column.name === name);
}

/** The value of a field of a slot in the first row. `undefined` if there is no slot or row. */
export function firstValue(result: WidgetResult, slot: string, position = 0): unknown {
  const index = slotIndex(result, slot, position);
  return index < 0 ? undefined : result.rows[0]?.[index];
}

/**
 * The value a field is compared with in a row, if the shape was compared (ADR 0264): `null` if
 * there is no data on the other side. `undefined` if that field was not compared.
 */
export function comparedValue(result: WidgetResult, row: number, name: string): unknown {
  const comparison = result.comparison;
  if (comparison === undefined || "failed" in comparison) return undefined;
  const at = comparison.measures.indexOf(name);
  return at < 0 ? undefined : (comparison.values[row]?.[at] ?? null);
}

/**
 * Whether each side of the comparison is all there is to look at, and so is in the rows (ADR 0471):
 * then a row with no figure on one side had nothing, and is not a datum still to come. Not so while
 * the period goes on and is compared with a whole one, nor if a part of the other is in no row.
 */
export function isSettled(result: WidgetResult): boolean {
  const comparison = result.comparison;
  if (comparison === undefined || "failed" in comparison) return false;
  const { periods, complete } = comparison;
  return (
    complete === true && periods !== null && (!periods.inProgress || periods.samePoint === true)
  );
}

/** Whether a part of the other period is in no row: what the rows add up to is not its total. */
export function isShortOfThen(result: WidgetResult): boolean {
  const comparison = result.comparison;
  return comparison !== undefined && !("failed" in comparison) && comparison.complete === false;
}

/** The shape asked to be compared and it could not be: the widget says so. */
export const comparisonFailed = (result: WidgetResult): boolean =>
  result.comparison !== undefined && "failed" in result.comparison;

/**
 * The current period of the comparison is not over yet (ADR 0162): the change is shown without
 * saying whether it is good or bad.
 */
export const comparisonPending = (result: WidgetResult): boolean =>
  result.comparison !== undefined &&
  !("failed" in result.comparison) &&
  result.comparison.periods?.inProgress === true;

/**
 * The change of `current` with respect to `base`, as a fraction. Without a base (or base zero),
 * `null`.
 */
export function relativeChange(current: number | null, base: number | null): number | null {
  if (current === null || base === null || base === 0) return null;
  const change = (current - base) / Math.abs(base);
  return Number.isFinite(change) ? change : null;
}

/**
 * The change between two percentages, in percentage points: from 24.4 % to 23.8 % is −0.6 points.
 * Between two rates it is said this way; «it fell 2.5 %» reads as if the rate were another.
 */
export function pointChange(current: number | null, base: number | null): number | null {
  if (current === null || base === null) return null;
  const change = (current - base) * 100;
  return Number.isFinite(change) ? change : null;
}

/**
 * How much of the goal was met, as a fraction. A goal that is not greater than zero does not serve.
 */
export function goalProgress(value: number | null, goal: number | null): number | null {
  if (value === null || goal === null || goal <= 0) return null;
  const progress = value / goal;
  return Number.isFinite(progress) ? progress : null;
}

/**
 * The decimals of every percentage the widget calculates: the change and the progress (ADR 0173).
 */
export const COMPUTED_DECIMALS = 1;

/**
 * The progress of a goal as it is written, in a fraction. It is rounded like every percentage,
 * except that a progress that did not reach the goal is never written «100,0 %»: with one decimal,
 * 99.96 % is read «99,9 %». That way `reached` and the text do not contradict each other: «100,0 %»
 * or more is the goal met.
 */
export function shownProgress(progress: number): { shown: number; reached: boolean } {
  const reached = progress >= 1;
  const rounded = roundAsWritten(progress, COMPUTED_DECIMALS + 2);
  // The largest written progress that does not reach: 1 − 0.001 with one percentage decimal.
  const below = 1 - 10 ** -(COMPUTED_DECIMALS + 2);
  return { shown: reached || rounded < 1 ? rounded : below, reached };
}

/** From which size a value is abbreviated on its own: from a million up (`1,2 M`). */
export const ABBREVIATE_FROM = 1_000_000;

/**
 * The same form for all the figures of a list or a column (ADR 0311). With `auto`, if the largest
 * reaches a million they are all abbreviated: «4.6M» over «862K», and not over «861,881». Whoever
 * fixed the decimals was thinking of the whole number: abbreviated, the rule of the format function
 * holds, so that «2.7M» and «2.5M» do not both read «3M».
 */
export function oneForm(form: ValueForm, values: readonly unknown[]): ValueForm {
  if (form.abbreviate !== "auto") return form;
  const largest = values.reduce<number>((max, value) => {
    const number = toNumber(value);
    return number === null ? max : Math.max(max, Math.abs(number));
  }, 0);
  return largest >= ABBREVIATE_FROM
    ? { ...form, abbreviate: "always", decimals: null }
    : { ...form, abbreviate: "never" };
}

/**
 * Is this value written abbreviated? With `auto`, from a million: below it fits whole in the
 * narrowest card and reads better (`182.430`, not `182,4 mil`). What is not a number is not
 * abbreviated.
 */
export function abbreviates(form: ValueForm, value: unknown): boolean {
  if (form.abbreviate !== "auto") return form.abbreviate === "always";
  const number = toNumber(value);
  return number !== null && Math.abs(number) >= ABBREVIATE_FROM;
}

export interface Writers {
  /** Joins the elements of a list as the workspace language does: «a, b y c». */
  readonly list: (items: readonly string[]) => string;
  /** A short period of two calendar days, as the workspace writes its dates: «14–20 dic». */
  readonly range: (from: string, to: string, withYear?: boolean) => string;
  /** A period on its own, as short as it can be said: «2025», «ene–mar 2025» (`period.ts`). */
  readonly period: (from: string, to: string) => PeriodText;
  /** Writes a value of this column, with its shape (the dataset setting, and the change on top). */
  readonly of: (
    column: WidgetColumn | undefined,
    override?: FormatOverride,
  ) => (value: unknown) => string;
  /**
   * Writes a value of this column as the person asks: shape, decimals and abbreviation. `signed`:
   * a positive value carries its sign too, because it says how much is over something.
   */
  readonly value: (
    column: WidgetColumn | undefined,
    form: ValueForm,
    signed?: boolean,
  ) => (value: unknown) => string;
  /**
   * Writes with an already resolved shape, the same one given to the chart layer (`chartShape`):
   * what the widget writes in HTML next to the chart says each value the same as its tooltip.
   * `null` (a column without shape) leaves it as it comes.
   */
  readonly inShape: (shape: ValueFormat | null) => (value: unknown) => string;
  /**
   * The progress of a goal, of a fraction, ready to show (`74,9 %`): `shown` is what the text says,
   * as a fraction, and `reached`, whether the goal was met. «100,0 %» only with the goal met
   * (`shownProgress`).
   */
  readonly progress: (progress: number) => {
    readonly shown: number;
    readonly reached: boolean;
    readonly text: string;
  };
  /**
   * The share of a whole, of a fraction (`24,0 %`), with the same rule with which the layer writes
   * the share on the canvas (`@mixto/charts/share`, ADR 0204): what the widget writes outside the
   * chart says the same as the chart.
   */
  readonly share: (share: number) => string;
  /** Are the figures of these columns in the same thing, and can they be added or compared? */
  readonly comparable: (...columns: readonly (WidgetColumn | undefined)[]) => boolean;
  /** Is this column, with what the person asks, written as a percentage? */
  readonly isPercent: (column: WidgetColumn | undefined, form: ValueForm) => boolean;
  /** Is it written as an amount of money? Its decimals are those of its currency. */
  readonly isMoney: (column: WidgetColumn | undefined, form: ValueForm) => boolean;
  /**
   * The change of `value` against `base`, ready to show: relative (`+6,2 %`) or, if the value is a
   * percentage, in points (`−0,6`, to which whoever draws adds the unit). `change` is the change as
   * it ends up written: what rounds to zero is zero, and its arrow and color are those of «no
   * change», like its text (`0,0 %`). `baseColumn` is that of `base`: if it is in another currency
   * or unit, there is no change. `decimals`: those of a relative change, in a narrow column.
   */
  readonly change: (
    column: WidgetColumn | undefined,
    form: ValueForm,
    value: unknown,
    base: unknown,
    baseColumn?: WidgetColumn | undefined,
    decimals?: number | undefined,
  ) => { readonly change: number | null; readonly text: string; readonly points: boolean };
}

/**
 * The formatters of a screen. Building them is the expensive part: it is done once, not per value.
 */
export function writers({ environment, reasonText }: WidgetFormat): Writers {
  const formatter = tolerantFormatter(environment);
  const inShape: Writers["inShape"] = (shape) => {
    // Without a column or without a shape (text, boolean): it is shown as it comes.
    if (shape === null) {
      return (value) =>
        value === null || value === undefined ? reasonText("missing") : String(value);
    }
    const write = formatter.of(shape);
    return (value) => formatResultText(write(value), reasonText);
  };
  const of: Writers["of"] = (column, override = {}) =>
    inShape(column ? resolveFormat(column, override) : null);
  const kindOf = (column: WidgetColumn | undefined, form: ValueForm) =>
    column
      ? (resolveFormat(column, form.format === "auto" ? {} : { kind: form.format })?.kind ?? null)
      : null;
  const relativeWith = (decimals: number) =>
    formatter.of({ kind: "percent", decimals, compact: false, signed: true });
  const relative = relativeWith(COMPUTED_DECIMALS);
  const relatives = new Map([[COMPUTED_DECIMALS, relative]]);
  const points = formatter.of({
    kind: "number",
    decimals: COMPUTED_DECIMALS,
    compact: false,
    signed: true,
  });
  const share = formatter.of({
    kind: "percent",
    decimals: COMPUTED_DECIMALS,
    compact: false,
    signed: false,
  });
  const partOf = formatter.of(SHARE_SHAPE);
  const comparable: Writers["comparable"] = (...columns) =>
    sameMagnitude(columns, environment.currency);
  return {
    comparable,
    list: (items) => formatter.list(items),
    range: (from, to, withYear) => formatter.dateRange(from, to, withYear),
    period: (from, to) => periodText({ from, to }, environment),
    of,
    inShape,
    isPercent: (column, form) => kindOf(column, form) === "percent",
    isMoney: (column, form) => kindOf(column, form) === "currency",
    change(column, form, value, base, baseColumn, decimals = COMPUTED_DECIMALS) {
      const inPoints = kindOf(column, form) === "percent";
      const other = comparable(column, baseColumn) ? toNumber(base) : null;
      const change = inPoints
        ? pointChange(toNumber(value), other)
        : relativeChange(toNumber(value), other);
      const inRelative = relatives.get(decimals) ?? relativeWith(decimals);
      relatives.set(decimals, inRelative);
      const write = inPoints ? points : inRelative;
      const places = inPoints ? COMPUTED_DECIMALS : decimals + 2;
      // A percentage carries two more decimals than its fraction: 0.0004 is 0.04 %, which is written
      // 0.0 %.
      const written = change === null ? null : roundAsWritten(change, places);
      return {
        change: written,
        text: formatResultText(write(change), reasonText),
        points: inPoints,
      };
    },
    value(column, form, signed = false) {
      const base: FormatOverride = {
        ...(signed ? { signed } : {}),
        ...(form.format === "auto" ? {} : { kind: form.format }),
        ...(form.decimals === null ? {} : { decimals: form.decimals }),
      };
      const whole = of(column, { ...base, compact: false });
      // The column's decimals are those of the whole number: those of the cent or the unit, not
      // those of the million. Applied to the abbreviated figure, 1,500,000 with zero decimals would
      // read «2 M». Abbreviated and without decimals the person fixes, the rule of the format
      // function holds (at most one).
      const short = of(column, {
        ...base,
        compact: true,
        ...(form.decimals === null ? { decimals: null } : {}),
      });
      return (value) => (abbreviates(form, value) ? short(value) : whole(value));
    },
    share: (part) => formatResultText(partOf(shownShare(part)), reasonText),
    progress(progress) {
      const { shown, reached } = shownProgress(progress);
      return { shown, reached, text: formatResultText(share(shown), reasonText) };
    },
  };
}
