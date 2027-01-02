/**
 * From the rows of a result to where each figure is in its range (ADR 0376). A date per row is one
 * thing along the time; a name per row, several things at once; without either, a single figure. The
 * limits come with each row or are written by hand, and what the data is about is never asked.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { type DateStep, evenDates, isDay, numberOf } from "@mixto/widgets-kit/date-steps";
import { slotIndex, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import { placeIn } from "@mixto/widgets-kit/parts";
import type { BulletOptions } from "./options";
import { type Judged, judge, type Zone, type ZoneNames, zonesBetween, zonesByHand } from "./zones";

/** How many limits may come with the data. */
export const MAX_LIMITS = 3;

/** A figure in its zones: its own ones, or those of all. */
export interface Placed {
  readonly value: number | null;
  readonly zones: readonly Zone[];
  readonly goal: number | null;
  /** Where it is; `null` without a figure or without zones. */
  readonly judged: Judged | null;
}

export interface Listed extends Placed {
  readonly key: string;
  /** Its name as it came. */
  readonly name: unknown;
}

interface Known {
  readonly column: WidgetColumn | undefined;
  readonly axis: WidgetColumn | undefined;
  /** Each figure as it came, by its number: a text may bring more digits than a number keeps. */
  readonly came: ReadonlyMap<number, unknown>;
  /** The zones are the same everywhere: their limits are said once. */
  readonly even: boolean;
  /** Only some of the rows arrived. */
  readonly cut: boolean;
}

export type Reading =
  | (Known & {
      readonly kind: "dates";
      /** How long each date lasts; `null` if they are not even, or if they are instants. */
      readonly step: DateStep | null;
      /** What each one is called: a day, an hour or, if they are not even, a measurement. */
      readonly lasts: DateStep | "hour" | "other";
      readonly keys: readonly unknown[];
      readonly places: readonly Placed[];
      /** The last date with a figure. */
      readonly now: number;
    })
  | (Known & {
      readonly kind: "names";
      readonly label: WidgetColumn | undefined;
      readonly rows: readonly Listed[];
      /** The date of what is said of them, if all are of the same one. */
      readonly when: unknown;
    })
  | (Known & { readonly kind: "one"; readonly place: Placed; readonly when: unknown })
  | { readonly kind: "none"; readonly why: "noValue" | "otherUnit" };

const WEEK = 7;
const weekdayOf = (day: string) => ((numberOf(day) % WEEK) + WEEK) % WEEK;

/**
 * The dates one after another, with those that did not come. A day of the week that never comes is
 * not missing: nothing is measured on it. And if most of them did not come they are not one per day,
 * but loose dates: each one goes beside the next.
 */
function datesOf(
  keys: readonly unknown[],
): { readonly step: DateStep; readonly days: readonly string[] } | null {
  const all = evenDates(keys);
  if (!all) return null;
  if (all.step !== "day") return keys.length * 2 < all.days.length ? null : all;
  const known = new Set(keys.filter(isDay).map(weekdayOf));
  const days =
    all.days.length < WEEK * 2 ? all.days : all.days.filter((day) => known.has(weekdayOf(day)));
  return keys.length * 2 < days.length ? null : { step: all.step, days };
}

const HOUR = 3_600_000;

/** One hour after another, with none missing: only then an instant is said to last one. */
function areHours(keys: readonly unknown[]): boolean {
  const times = keys.map((key) => (typeof key === "string" ? Date.parse(key) : Number.NaN));
  return times.every((time, at) => at === 0 || time - (times[at - 1] ?? Number.NaN) === HOUR);
}

const sameZones = (a: readonly Zone[], b: readonly Zone[]) =>
  a.length === b.length && a.every(({ from }, at) => from === b[at]?.from);

export function readRange(
  main: WidgetResult,
  chosen: BulletOptions,
  comparable: Writers["comparable"],
  names: ZoneNames,
  /** What the zones at each side of a goal are called, when it is the only limit there is. */
  goalNames: ZoneNames,
): Reading {
  const at = {
    value: slotIndex(main, "value"),
    goal: slotIndex(main, "goal"),
    label: slotIndex(main, "label"),
    axis: slotIndex(main, "axis"),
  };
  const limitsAt = Array.from({ length: MAX_LIMITS }, (_, place) =>
    slotIndex(main, "ranges", place),
  ).filter((place) => place >= 0);
  const column = main.columns[at.value];
  const rows = main.rows.filter((_, row) => row !== main.restRow);
  if (
    [...limitsAt, at.goal].some((place) => place >= 0 && !comparable(column, main.columns[place]))
  )
    return { kind: "none", why: "otherUnit" };

  const came = new Map<number, unknown>();
  const cell = (row: WidgetResult["rows"][number] | undefined, place: number) => {
    const number = place < 0 ? null : toNumber(row?.[place]);
    if (number !== null) came.set(number, row?.[place]);
    return number;
  };
  // From the lowest, whatever the order in which their columns were chosen: the first row with all of
  // them says it.
  const full = rows.find((row) => limitsAt.every((place) => toNumber(row[place]) !== null));
  const ordered = full
    ? [...limitsAt].sort((a, b) => (toNumber(full[a]) ?? 0) - (toNumber(full[b]) ?? 0))
    : limitsAt;
  const byHand = zonesByHand(chosen.zones, names);
  const placeOf = (row: WidgetResult["rows"][number]): Placed => {
    const value = cell(row, at.value);
    const goal = cell(row, at.goal) ?? chosen.goal;
    const limits = ordered.map((place) => cell(row, place));
    const between =
      limits.length > 0 ? zonesBetween(limits, chosen.zones, chosen.goodWhen, names) : null;
    // A goal on its own is the limit; beside others, it is only a mark.
    const lone = limits.length === 0 && byHand.length === 0 && goal !== null;
    const zones =
      between ??
      (lone
        ? zonesBetween([goal], [], chosen.goodWhen, goalNames)
        : limits.length
          ? null
          : byHand) ??
      [];
    return {
      value,
      zones,
      goal: lone ? null : goal,
      judged: value === null ? null : judge(zones, value),
    };
  };
  const known = (places: readonly Placed[]): Known => {
    const some = places.filter(({ zones }) => zones.length > 0);
    const [first] = some;
    return {
      column,
      axis: main.columns[at.axis],
      came,
      even: first !== undefined && some.every(({ zones }) => sameZones(zones, first.zones)),
      cut: main.truncated,
    };
  };
  const last = <T extends Placed>(places: readonly T[]) =>
    places.findLastIndex(({ value }) => value !== null);
  /** The rows by their date, from the first one. An instant written as text goes in its order too. */
  const byDate = (some: readonly WidgetResult["rows"][number][]) =>
    [...some].sort((a, b) => {
      const [one, other] = [String(a[at.axis] ?? ""), String(b[at.axis] ?? "")];
      return one < other ? -1 : one > other ? 1 : 0;
    });

  if (at.label >= 0) {
    const groups = new Map<string, WidgetResult["rows"][number][]>();
    for (const [index, row] of rows.entries()) {
      // Without a date, two rows with the same name are two things.
      const key = `${String(row[at.label])}${at.axis < 0 ? `·${index}` : ""}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const listed = [...groups].map(([key, own]) => {
      const sorted = at.axis < 0 ? own : byDate(own);
      const places = sorted.map(placeOf);
      const index = Math.max(0, last(places));
      const place = places[index] ?? { value: null, zones: [], goal: null, judged: null };
      return {
        row: { ...place, key, name: own[0]?.[at.label] } satisfies Listed,
        when: at.axis < 0 ? null : sorted[index]?.[at.axis],
      };
    });
    if (listed.length === 0) return { kind: "none", why: "noValue" };
    const all = listed.map(({ row }) => row);
    const [first] = listed;
    return {
      ...known(all),
      kind: "names",
      label: main.columns[at.label],
      rows: all,
      when: listed.every(({ when }) => when === first?.when) ? (first?.when ?? null) : null,
    };
  }

  if (at.axis >= 0 && rows.length > 1) {
    const sorted = byDate(rows.filter((row) => row[at.axis] !== null));
    const keys = sorted.map((row) => row[at.axis]);
    const dates = main.columns[at.axis]?.type === "date" ? datesOf(keys) : null;
    const places = sorted.map(placeOf);
    const now = last(places);
    if (now < 0) return { kind: "none", why: "noValue" };
    if (!dates) {
      const lasts = main.columns[at.axis]?.type === "datetime" && areHours(keys) ? "hour" : "other";
      return { ...known(places), kind: "dates", step: null, lasts, keys, places, now };
    }
    const rowOf = new Map(keys.map((key, row) => [key, row]));
    // Over a date that did not come, the limits are still those of the one before.
    let before: Placed | undefined = places[0];
    const whole = dates.days.map((day): Placed => {
      const own = places[rowOf.get(day) ?? -1];
      if (own) before = own;
      return (
        own ?? { value: null, zones: before?.zones ?? [], goal: before?.goal ?? null, judged: null }
      );
    });
    return {
      ...known(places),
      kind: "dates",
      step: dates.step,
      lasts: dates.step,
      keys: dates.days,
      places: whole,
      now: last(whole),
    };
  }

  const places = rows.map(placeOf);
  const index = places.findIndex(({ value }) => value !== null);
  const place = places[index];
  if (!place) return { kind: "none", why: "noValue" };
  return { ...known([place]), kind: "one", place, when: rows[index]?.[at.axis] ?? null };
}

/** How many dates in a row, up to the last one, it has been in its range or out of it. */
export function streakOf(places: readonly Placed[]): number {
  const known = places.flatMap(({ judged }) => (judged ? [judged.off] : []));
  const now = known.at(-1);
  const before = known.findLastIndex((off) => off !== now);
  return known.length - 1 - before;
}

/** How far out of its range, as a part of what that range takes: what tells apart who is worse. */
export function farnessOf({ judged, zones }: Placed): number {
  if (!judged?.off) return 0;
  const good = zones.findIndex(({ key }) => key === judged.home?.key);
  const [from, to] = [zones[good]?.from, zones[good + 1]?.from];
  const wide =
    from !== undefined && to !== undefined && Number.isFinite(from) && Number.isFinite(to)
      ? to - from
      : Math.abs(judged.edge ?? 0);
  return Math.abs(judged.out) / (wide || 1);
}

/** The place of the date that was the furthest from its range; `null` if none was out of it. */
export function farthestOf(places: readonly Placed[]): number | null {
  let far = 0;
  let found: number | null = null;
  for (const [at, { judged }] of places.entries()) {
    if (judged && Math.abs(judged.out) > far) {
      far = Math.abs(judged.out);
      found = at;
    }
  }
  return found;
}

/** The names in the order asked for, and only those asked for. By name is as their model says, if it does. */
export function listOf(
  { rows, label }: Pick<Extract<Reading, { kind: "names" }>, "rows" | "label">,
  { order, shown }: Pick<BulletOptions, "order" | "shown">,
  nameOf: (row: Listed) => string,
  locale: string,
): readonly Listed[] {
  const some = shown === "out" ? rows.filter(({ judged }) => judged?.off) : rows;
  if (order === "name") {
    const place = placeIn(label);
    if (place !== null) return [...some].sort((a, b) => place(a.name) - place(b.name));
    const { compare } = new Intl.Collator(locale, { numeric: true });
    return [...some].sort((a, b) => compare(nameOf(a), nameOf(b)));
  }
  if (order === "given") return some;
  // Among those in their range, and among those with no figure, as they came.
  const rank = (row: Listed) => (row.judged?.off ? 2 : row.value === null ? 0 : 1);
  return [...some].sort((a, b) => rank(b) - rank(a) || farnessOf(b) - farnessOf(a));
}
