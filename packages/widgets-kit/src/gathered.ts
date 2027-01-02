/**
 * The rows that go together in each column of bars (ADR 0336): each one on its own, or the days of a
 * week or of a month as the calendar cuts them, so that a column can be opened into its days. A
 * figure is only gathered when its calculation allows it (`columns.ts`).
 */
import type { WidgetResult } from "@mixto/widgets";
import { type ColumnGroup, canGather, dayByDay, gather } from "./columns";
import { comparedValue, isSettled, toNumber } from "./numbers";

export const COLUMN_LEVELS = ["row", "week", "month"] as const;
export type ColumnLevel = (typeof COLUMN_LEVELS)[number];

const DAY_MS = 86_400_000;
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** What a day shares with those of its same week or month. `weekStart`: 1, Monday; 7, Sunday. */
function placeOf(day: string, level: ColumnLevel, weekStart: number): string {
  if (level === "month") return day.slice(0, 7);
  if (level === "row") return day;
  const days = time(day) / DAY_MS;
  // The first of January of 1970 was a Thursday.
  return String(Math.floor((days + 4 - weekStart) / 7));
}

/**
 * What each date starts, when it is not only a day: each one the first of its own month, or of its
 * own year. An axis says the same of them (`category-labels.ts`).
 */
export function startsOf(keys: readonly unknown[]): "month" | "year" | null {
  if (keys.length < 2) return null;
  const starts = (end: string, digits: number) =>
    keys.every((key) => typeof key === "string" && key.endsWith(end)) &&
    new Set(keys.map((key) => String(key).slice(0, digits))).size === keys.length;
  if (starts("-01-01", 4)) return "year";
  return starts("-01", 7) ? "month" : null;
}

/** The rows that go together, or `null` if these dates cannot be gathered that way. */
export function calendarGroups(
  keys: readonly unknown[],
  level: ColumnLevel,
  weekStart: number,
): readonly ColumnGroup[] | null {
  if (level === "row") return keys.map((_, at) => ({ from: at, to: at }));
  if (!dayByDay(keys)) return null;
  const groups: { from: number; to: number }[] = [];
  let before: string | null = null;
  for (const [at, key] of keys.entries()) {
    const place = placeOf(String(key), level, weekStart);
    const last = groups.at(-1);
    if (last && place === before) last.to = at;
    else groups.push({ from: at, to: at });
    before = place;
  }
  // One column says nothing that the figure over it does not.
  return groups.length > 1 ? groups : null;
}

/** The levels whose columns can be made with these rows, from the most detailed. */
export function levelsOf(
  keys: readonly unknown[],
  gathers: boolean,
  weekStart: number,
): readonly { readonly level: ColumnLevel; readonly groups: readonly ColumnGroup[] }[] {
  return COLUMN_LEVELS.flatMap((level) => {
    if (level !== "row" && !gathers) return [];
    const groups = calendarGroups(keys, level, weekStart);
    return groups ? [{ level, groups }] : [];
  });
}

/**
 * What some rows are compared with, as one: only if each row with a value has something to be
 * compared with. With a part of it missing, the level drawn would not be that of the whole. With both
 * sides `settled`, a row without a figure had nothing and the level is of all there was (ADR 0471).
 */
export function gatherBase(
  column: WidgetResult["columns"][number] | undefined,
  values: readonly unknown[],
  base: readonly unknown[],
  group: ColumnGroup,
  settled = false,
): unknown {
  if (group.from === group.to) return base[group.from] ?? null;
  if (settled) return gather(column, base, group);
  const paired = base.map((value, row) => (toNumber(values[row]) === null ? null : value));
  for (let row = group.from; row <= group.to; row += 1) {
    if (toNumber(values[row]) !== null && toNumber(base[row]) === null) return null;
  }
  return gather(column, paired, group);
}

/** The result with a row per group, or `null` if one of its measures cannot be gathered. */
export function gatherRows(
  main: WidgetResult,
  groups: readonly ColumnGroup[],
): WidgetResult | null {
  if (
    groups.length === main.rows.length &&
    groups.every(({ from, to }, at) => from === at && to === at)
  ) {
    return main;
  }
  const alone = groups.every(({ from, to }) => from === to);
  const measured = (at: number) => main.columns[at]?.role === "measure";
  if (!alone && main.columns.some((column, at) => measured(at) && !canGather(column))) return null;
  const valuesOf = main.columns.map((_, at) => main.rows.map((row) => row[at]));
  const rows = groups.map((group) =>
    main.columns.map((column, at) =>
      measured(at) ? gather(column, valuesOf[at] ?? [], group) : main.rows[group.from]?.[at],
    ),
  );
  const { comparison } = main;
  const settled = isSettled(main);
  const rest = main.restRow;
  const restRow =
    rest === null ? -1 : groups.findIndex(({ from, to }) => from === rest && to === rest);
  return {
    ...main,
    rows,
    restRow: restRow < 0 ? null : restRow,
    comparison:
      comparison === undefined || "failed" in comparison
        ? comparison
        : {
            ...comparison,
            values: groups.map((group) =>
              comparison.measures.map((name) => {
                const at = main.columns.findIndex((column) => column.name === name);
                const base = main.rows.map((_, row) => comparedValue(main, row, name));
                return gatherBase(main.columns[at], valuesOf[at] ?? [], base, group, settled);
              }),
            ),
          },
  };
}

/** Only some of the rows, in the order given: those of a column that was opened, or sorted. */
export const pickRows = (main: WidgetResult, rows: readonly number[]): WidgetResult =>
  gatherRows(
    main,
    rows.map((row) => ({ from: row, to: row })),
  ) ?? main;

/** The rows in the order of a measure; the one that gathers the others stays last. */
export function sortedBy(
  main: WidgetResult,
  values: readonly unknown[],
  down: boolean,
): readonly number[] {
  const place = (row: number) => {
    const known = toNumber(values[row]);
    return known === null ? null : down ? -known : known;
  };
  return main.rows
    .map((_, row) => row)
    .sort((a, b) => {
      if (a === main.restRow || b === main.restRow) return a === main.restRow ? 1 : -1;
      const [one, other] = [place(a), place(b)];
      if (one === null || other === null) return Number(one === null) - Number(other === null);
      return one - other;
    });
}
