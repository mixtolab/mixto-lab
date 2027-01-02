/**
 * The decimals of a column of figures, the same for its rows and its totals (ADR 0455). They are read one
 * under the other: with those of each value, 1.1 over 0.979 does not say which one is larger. A list of
 * names with their figure is a column too (ADR 0474).
 */
import { DATASET_COLUMN_MAX_DECIMALS, resolveFormat, roundAsWritten } from "@mixto/core/format";
import type { WidgetColumn } from "@mixto/widgets";
import type { ValueForm } from "./choices";
import { decimalsIn } from "./columns";
import { abbreviates, oneForm, toNumber, type Writers } from "./numbers";

/** Of a figure that comes out of a division, as when it is written alone (ADR 0261). */
const SHORT_DECIMALS = 2;
/** The significant digits of a number that a computer keeps whole: what goes after them is noise. */
const SURE_DIGITS = 15;

/** The decimals a value needs to be written whole, without the zeros that end it. */
function brought(value: unknown): number {
  if (Number.isInteger(value)) return 0;
  if (typeof value === "number") return decimalsIn([Number(value.toPrecision(SURE_DIGITS))]);
  const [, decimals = ""] = /\.(\d+)$/.exec(String(value).trim()) ?? [];
  return decimals.replace(/0+$/, "").length;
}

/** Not with `Math.max(...)`: a table may have more rows than arguments a function takes. */
const most = (numbers: readonly number[]) => numbers.reduce((max, one) => Math.max(max, one), 0);

/** As many as its largest figure takes, and one more if that keeps another from being read as zero. */
function shortOf(sizes: readonly number[]): number {
  const largest = most(sizes);
  const own =
    largest >= 1 || largest === 0
      ? SHORT_DECIMALS
      : SHORT_DECIMALS - Math.floor(Math.log10(largest));
  const zero = (size: number, decimals: number) => roundAsWritten(size, decimals) === 0;
  const lost = sizes.some((size) => size > 0 && zero(size, own) && !zero(size, own + 1));
  return lost ? own + 1 : own;
}

const kindOf = (form: ValueForm) => (form.format === "auto" ? {} : { kind: form.format });

/**
 * The column with the decimals that all its figures are written with. Who chose them rules, in the dataset
 * or in the widget, and those of an amount are of its currency. They are of the whole figure: those of a
 * shortened one are in `evenWriter`.
 */
export function evened(
  column: WidgetColumn,
  form: ValueForm,
  values: readonly unknown[],
): WidgetColumn {
  if (form.decimals !== null || (column.decimals ?? null) !== null) return column;
  const kind = resolveFormat(column, kindOf(form))?.kind;
  if (kind !== "number" && kind !== "percent") return column;
  const figures = values.filter((value) => toNumber(value) !== null);
  if (figures.length === 0) return column;
  // What is read of a fraction is a percentage, with two decimals less.
  const places = kind === "percent" ? 2 : 0;
  const whole = most(figures.map((value) => brought(value) - places));
  const decimals = column.divided
    ? Math.min(
        whole,
        shortOf(figures.map((value) => Math.abs(toNumber(value) ?? 0) * 10 ** places)),
      )
    : whole;
  return { ...column, decimals: Math.min(decimals, DATASET_COLUMN_MAX_DECIMALS) };
}

/** No language shortens it, and it has no decimals: there is nothing to look at in how it is written. */
const isSmallWhole = (value: unknown) =>
  Number.isInteger(Number(value)) && Math.abs(Number(value)) < 1000;

/**
 * Writes the figures of a column, and those it shortens with the same decimals too: one if any of them has
 * it («40.0M» over «29.9M»), and none if all are round. `values` are all those of the column.
 */
export function evenWriter(
  write: Pick<Writers, "value">,
  column: WidgetColumn | undefined,
  form: ValueForm,
  values: readonly unknown[],
  signed = false,
): (value: unknown) => string {
  const each = write.value(column, form, signed);
  if (!column || form.decimals !== null || form.abbreviate === "never") return each;
  const shape = resolveFormat(column, { ...kindOf(form), compact: true });
  // A year or a code is never shortened.
  if (shape === null || !("compact" in shape) || !shape.compact) return each;
  const shortened = (value: unknown) => toNumber(value) !== null && abbreviates(form, value);
  const all = (decimals: number) =>
    write.value(column, { ...form, abbreviate: "always", decimals }, signed);
  const round = all(0);
  // Each figure is looked at once: writing the same ones again takes half a second in a long table.
  const even = [...new Set(values)].some(
    (value) => shortened(value) && !isSmallWhole(value) && each(value) !== round(value),
  )
    ? all(1)
    : round;
  return (value) => (shortened(value) ? even(value) : each(value));
}

/** What writes the figures of a list, and the difference each one has with what it is compared with. */
export interface ListWriter {
  /** The column with the decimals of the list: for what is written of it in another way. */
  readonly column: WidgetColumn | undefined;
  readonly form: ValueForm;
  readonly value: (value: unknown) => string;
  readonly difference: (amount: unknown) => string;
}

/**
 * The same size and the same decimals for all the figures of a list (ADR 0474). `values` are those that
 * are read together, and `differences` those of each one, which are a column of their own.
 */
export function listWriter(
  write: Pick<Writers, "value">,
  column: WidgetColumn | undefined,
  chosen: ValueForm,
  values: readonly unknown[],
  differences: readonly unknown[] = [],
  signed = false,
): ListWriter {
  const own = column && evened(column, { ...chosen, abbreviate: "never" }, values);
  const form = oneForm(chosen, values);
  return {
    column: own,
    form,
    value: evenWriter(write, own, form, values, signed),
    difference: evenWriter(write, own, form, differences, true),
  };
}
