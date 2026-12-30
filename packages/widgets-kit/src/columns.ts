/**
 * What is written in the columns of a plot (ADR 0335): which rows go together in each one when they
 * do not all fit, and what their figures are then. A figure is only gathered from others when its
 * calculation allows it: a sum of sums is a sum, but the average of two averages is not the average
 * of the two days.
 */
import type { WidgetColumn } from "@mixto/widgets";
import { decimalsIn, toDecimals, toNumber } from "./numbers";

/** The rows of a column, from the first to the last. */
export interface ColumnGroup {
  readonly from: number;
  readonly to: number;
}

const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const dayOf = (value: unknown): Date | null => {
  if (typeof value !== "string" || !DATE.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Whether the dates are days one after the other, checked one by one. It is all that can be known
 * without being told what each date stands for (ADR 0330): the first of each month may be a month or
 * a single day, so those are never gathered.
 */
export function dayByDay(keys: readonly unknown[]): boolean {
  const dates = keys.map(dayOf);
  return (
    dates.length > 1 &&
    dates.every((date, at) => {
      const before = dates[at - 1];
      if (date === null) return false;
      return at === 0 || (!!before && date.getTime() - before.getTime() === DAY_MS);
    })
  );
}

/** How many days go together, from the least to the most. */
const DAYS = [1, 7, 14, 28] as const;
const ALONE = [1] as const;

export const sizesOf = (daily: boolean, gathers: boolean): readonly number[] =>
  daily && gathers ? DAYS : ALONE;

const split = (count: number, size: number): ColumnGroup[] =>
  Array.from({ length: Math.ceil(count / size) }, (_, at) => ({
    from: at * size,
    to: Math.min(count, (at + 1) * size) - 1,
  }));

/** The air at each side of a figure. */
const AIR = 3;

/**
 * The groups of the smallest size whose texts fit, or `null` if none does: half a figure reads as
 * another. The rows left over at the end go with the last group if they do not fit on their own;
 * each column says its first and its last date.
 */
export function fitGroups({
  count,
  width,
  sizes,
  widest,
}: {
  readonly count: number;
  /** The width of all the columns. */
  readonly width: number;
  readonly sizes: readonly number[];
  /** How wide is the widest text of each group. */
  readonly widest: (groups: readonly ColumnGroup[]) => readonly number[];
}): readonly ColumnGroup[] | null {
  if (count === 0) return null;
  const each = width / count;
  const fit = (groups: readonly ColumnGroup[]) => {
    const needs = widest(groups);
    return groups.map(({ from, to }, at) => (to - from + 1) * each >= (needs[at] ?? 0) + AIR * 2);
  };
  for (const size of sizes) {
    if (size > 1 && size >= count) break;
    const groups = split(count, size);
    const fits = fit(groups);
    if (fits.every(Boolean)) return groups;
    const last = groups.at(-1);
    const before = groups.at(-2);
    if (!last || !before || last.to - last.from + 1 === size) continue;
    if (!fits.slice(0, -1).every(Boolean)) continue;
    const joined = [...groups.slice(0, -2), { from: before.from, to: last.to }];
    if (fit(joined).every(Boolean)) return joined;
  }
  return null;
}

/** With the decimals of what is added: a sum of prices does not end in 0.30000000000000004. */
const add = (values: readonly number[]) =>
  toDecimals(
    values.reduce((sum, value) => sum + value, 0),
    decimalsIn(values),
  );
const GATHER: Partial<
  Record<NonNullable<WidgetColumn["agg"]>, (values: readonly number[]) => number>
> = {
  sum: add,
  count: add,
  count_rows: add,
  min: (values) => Math.min(...values),
  max: (values) => Math.max(...values),
};

/** Whether the figures of a column can be gathered into one without asking for them again. */
export const canGather = (column: WidgetColumn | undefined): boolean =>
  column?.agg !== undefined && GATHER[column.agg] !== undefined;

/** Whether what is gathered is a total: a sum or a count, and not the largest of all. */
export const canTotal = (column: WidgetColumn | undefined): boolean =>
  column?.agg !== undefined && GATHER[column.agg] === add;

const within = <T>(values: readonly T[], { from, to }: ColumnGroup) => values.slice(from, to + 1);

/**
 * The figure of some rows. A single one goes as it arrived; without any value, or with several that
 * cannot be gathered, `null`.
 */
export function gather(
  column: WidgetColumn | undefined,
  values: readonly unknown[],
  group: ColumnGroup,
): unknown {
  const known = within(values, group).filter((value) => toNumber(value) !== null);
  if (known.length === 0) return null;
  if (group.from === group.to) return known[0];
  const how = column?.agg === undefined ? undefined : GATHER[column.agg];
  return how ? how(known.map((value) => toNumber(value) ?? 0)) : null;
}

/** The two figures of some rows, only of those that have both: a day that is not over is not less. */
export function gatherPair(
  column: WidgetColumn | undefined,
  values: readonly unknown[],
  base: readonly unknown[],
  group: ColumnGroup,
): { readonly value: unknown; readonly base: unknown } {
  const both = values.map((value, row) => toNumber(value) !== null && toNumber(base[row]) !== null);
  const only = (given: readonly unknown[]) => given.map((value, row) => (both[row] ? value : null));
  return { value: gather(column, only(values), group), base: gather(column, only(base), group) };
}

/** Which days of the week are told apart behind the figures: whoever builds the page says it. */
export const SHADED_DAYS = [
  "none",
  "saturday_sunday",
  "friday_saturday",
  "thursday_friday",
  "sunday",
  "friday",
] as const;
export type ShadedDays = (typeof SHADED_DAYS)[number];
const WEEKDAYS: Readonly<Record<ShadedDays, readonly number[]>> = {
  none: [],
  saturday_sunday: [6, 0],
  friday_saturday: [5, 6],
  thursday_friday: [4, 5],
  sunday: [0],
  friday: [5],
};

export function isShaded(days: ShadedDays, key: unknown): boolean {
  const date = dayOf(key);
  return date !== null && WEEKDAYS[days].includes(date.getUTCDay());
}
