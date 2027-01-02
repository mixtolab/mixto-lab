/**
 * Whether the rows of a widget add up to what the source says of all of them (ADR 0403). The sum of
 * some averages is not the average of everything, and a person counted in two rows is one person: a
 * figure for the whole is the one the source gave, and a share is only said of what adds up to it.
 */
import type { WidgetColumn, WidgetData, WidgetResult } from "@mixto/widgets";
import { canTotal, decimalsIn, toDecimals } from "./columns";
import type { WholeFigure } from "./figures";
import { comparedValue, toNumber } from "./numbers";
import { cell, partKey, slotColumn } from "./parts";

/** The word that goes with the figure of a whole: how it was put together. */
export type WholeKind = "total" | "average" | "min" | "max" | "other";

export interface Whole {
  /** The rows are parts of it: they can be added up, and each one has a share. */
  readonly adds: boolean;
  /**
   * What the source says of everything, as it arrived. `undefined`: it was not asked for, because the
   * sum of the rows gives it. `null`: it is not known, and nothing is said in its place.
   */
  readonly figure: unknown;
  readonly kind: WholeKind;
}

type Aggregation = NonNullable<WidgetColumn["agg"]>;

const KINDS: Partial<Record<Aggregation, WholeKind>> = {
  sum: "total",
  count: "total",
  count_rows: "total",
  avg: "average",
  min: "min",
  max: "max",
};
/** These are never the sum of their parts, even when one row makes it look so. */
const NEVER: ReadonlySet<Aggregation> = new Set(["avg", "min", "max"]);

/** What a sum in floating point may be off by, as a share of what was added. */
const NOISE = 1e-9;

interface Sum {
  value: number;
  /** What was added without its sign: the noise goes with it. */
  size: number;
  rows: number;
}

/** What the rows of each key add up to. Without `slot`, all of them together. */
function sumsBy(result: WidgetResult, slot: string | null, at: number): ReadonlyMap<string, Sum> {
  const keys = slot === null ? null : slotColumn(result, slot);
  const sums = new Map<string, Sum>();
  for (const row of result.rows) {
    const number = toNumber(row[at]);
    const key = keys === null ? "" : partKey(cell(row, keys));
    const sum = sums.get(key) ?? { value: 0, size: 0, rows: 0 };
    sums.set(key, sum);
    if (number === null) continue;
    sum.value += number;
    sum.size += Math.abs(number);
    sum.rows += 1;
  }
  return sums;
}

/** Whether both say the same of every key. */
function match(rows: ReadonlyMap<string, Sum>, whole: ReadonlyMap<string, Sum>): boolean {
  return [...rows].every(([key, { value, size }]) => {
    const told = whole.get(key);
    return told !== undefined && Math.abs(told.value - value) <= NOISE * Math.max(size, told.size);
  });
}

/**
 * What the source says of the whole `name` of a field, and whether the rows are its parts. `by`: the
 * slot that still cuts it, when there is one whole for each of its values.
 */
export function wholeOf(
  data: WidgetData,
  name: string,
  slot: string,
  { by = null, position = 0 }: { by?: string | null; position?: number } = {},
): Whole {
  const { main } = data;
  const { index, column } = slotColumn(main, slot, position);
  const whole = data.wholes?.[name];
  const told = whole ? slotColumn(whole, slot, position) : null;
  const agg = told?.column?.agg ?? column?.agg;
  const figure =
    whole === undefined || whole === null
      ? whole
      : by === null
        ? cell(whole.rows[0] ?? [], told ?? { index: -1, column })
        : undefined;
  const never = agg !== undefined && NEVER.has(agg);
  const kind = agg === undefined ? "other" : (KINDS[agg] ?? "other");
  const apart = { adds: false, figure: figure ?? null, kind };
  const parts = { adds: true, figure: undefined, kind: "total" } as const;
  if (never) return apart;
  if (canTotal(column)) return parts;
  // Nobody asked the source: a ratio is known not to add up, and of the rest there is no sign.
  if (whole === undefined) return column?.divided ? apart : parts;
  if (whole === null || told === null) return apart;
  const rows = sumsBy(main, by, index);
  // An average of several is never above the highest of them, so only one on its own looks like a sum.
  const alone = [...rows.values()].every((sum) => sum.rows < 2);
  if (column?.divided && alone) return apart;
  return match(rows, sumsBy(whole, by, told.index)) ? parts : apart;
}

/**
 * What the source says of the whole `name` for the title of a widget (ADR 0426): a measure of it and
 * what that one is compared with, the other period or another measure of its slot. `undefined`: it
 * was not asked, or the rows that are looked at (`main`) are only some of all. `null`: the source
 * could not say it.
 */
export function wholeFigure(
  { main, wholes }: Pick<WidgetData, "main" | "wholes">,
  name: string,
  part: { readonly slot: string; readonly position: number },
  contrast: { readonly position: number | null } | null,
): WholeFigure | null | undefined {
  const all = main.restRow !== null || main.rowsBeforeLimit <= main.rows.length;
  if (main.truncated || !all) return undefined;
  const whole = wholes?.[name];
  if (whole === undefined || whole === null) return whole;
  const figureOf = (position: number) =>
    cell(whole.rows[0] ?? [], slotColumn(whole, part.slot, position)) ?? null;
  const field = whole.slots[part.slot]?.[part.position] ?? "";
  return {
    value: figureOf(part.position),
    base:
      contrast === null
        ? null
        : contrast.position === null
          ? (comparedValue(whole, 0, field) ?? null)
          : figureOf(contrast.position),
  };
}

/**
 * The figure of several measures in one: what each one is, added up, as in each row of a stack. Before
 * there was something only if all of them had it: with one missing it would be compared with less.
 */
export function wholesTogether(
  figures: readonly (WholeFigure | null | undefined)[],
): WholeFigure | null | undefined {
  const [first] = figures;
  if (figures.length < 2 || first === undefined || first === null) return first;
  const known = figures.filter((one) => one !== null && one !== undefined);
  if (known.length < figures.length) return null;
  const values = known.filter(({ value }) => toNumber(value) !== null);
  const sum = (all: readonly unknown[]) =>
    toDecimals(
      all.reduce<number>((total, one) => total + (toNumber(one) ?? 0), 0),
      decimalsIn(all),
    );
  return {
    value: values.length === 0 ? null : sum(values.map(({ value }) => value)),
    base: values.some(({ base }) => toNumber(base) === null)
      ? null
      : sum(known.map(({ base }) => base)),
  };
}

/** What the source says of each value of the slot `by`, by its key (`partKey`). */
export function wholesBy(
  data: WidgetData,
  name: string,
  slot: string,
  by: string,
): ReadonlyMap<string, unknown> {
  const whole = data.wholes?.[name];
  if (!whole) return new Map();
  const [at, keys] = [slotColumn(whole, slot), slotColumn(whole, by)];
  return new Map(whole.rows.map((row) => [partKey(cell(row, keys)), cell(row, at)]));
}
