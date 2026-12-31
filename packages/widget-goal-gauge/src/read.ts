/**
 * From the rows of a result to what is known of its goal (ADR 0367). Which figures add up, what the
 * goal of a row is of and until when it goes come from the columns and from what whoever builds the
 * page chose, never from what they are about.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { canTotal, decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";
import { addsUp } from "@mixto/widgets-kit/goal";
import { slotIndex, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import type { GoalOptions } from "./options";
import { type Level, levelOf, type Run, runOf, type Standing, standingOf } from "./pace";
import { type GoalDates, goalDates } from "./steps";

/** Why there is nothing to say of a goal. */
export type Unknown = "noGoal" | "noValue" | "otherUnit" | "cut";

interface Known {
  readonly column: WidgetColumn | undefined;
  readonly axis: WidgetColumn | undefined;
}

export type Reading =
  | (Known & {
      readonly kind: "run";
      readonly of: Run;
      readonly dates: GoalDates;
      readonly values: readonly (number | null)[];
    })
  | (Known & {
      readonly kind: "level";
      readonly of: Level;
      readonly dates: GoalDates;
      readonly values: readonly (number | null)[];
    })
  | (Known & {
      readonly kind: "single";
      readonly of: Standing;
      /** Each figure as it came, by its number: a text may bring more digits than a number keeps. */
      readonly came: ReadonlyMap<number, unknown>;
    })
  | (Known & {
      readonly kind: "none";
      readonly why: Unknown;
      readonly value: number | null;
      /** The one that cannot be compared, with its own column to write it. */
      readonly goal: { readonly column: WidgetColumn | undefined; readonly value: unknown } | null;
    });

/** The last figure there is, of rows already in order. */
const lastOf = (values: readonly (number | null)[]) =>
  values.findLast((value) => value !== null) ?? null;

const totalOf = (values: readonly (number | null)[]) => {
  const known = values.filter((value) => value !== null);
  if (known.length === 0) return null;
  return toDecimals(
    known.reduce((all, value) => all + value, 0),
    decimalsIn(known),
  );
};

/** What a single row brings, before being a number. Several are added up, and none is written. */
function cameIn(
  rows: WidgetResult["rows"],
  places: { readonly value: number; readonly goal: number },
): ReadonlyMap<number, unknown> {
  const [row, another] = rows;
  const came = new Map<number, unknown>();
  if (row === undefined || another !== undefined) return came;
  for (const at of [places.value, places.goal]) {
    const number = at < 0 ? null : toNumber(row[at]);
    if (number !== null) came.set(number, row[at]);
  }
  return came;
}

/** Whether each row brings the goal of its own date. */
function eachRow(column: WidgetColumn | undefined, chosen: GoalOptions, adds: boolean): boolean {
  if (chosen.goalRows !== "auto") return chosen.goalRows === "each";
  // The largest or the average goal of a date is that of all of them, written in every row.
  return !adds || column?.agg === undefined || canTotal(column);
}

export function readGoal(
  main: WidgetResult,
  chosen: GoalOptions,
  weekStart: number,
  comparable: Writers["comparable"],
): Reading {
  const place = { value: slotIndex(main, "value"), goal: slotIndex(main, "goal") };
  const axisAt = slotIndex(main, "axis");
  const column = main.columns[place.value];
  const goalColumn = main.columns[place.goal];
  const known: Known = { column, axis: main.columns[axisAt] };
  const rows = main.rows.filter((_, row) => row !== main.restRow);
  const cells = (at: number) => rows.map((row) => (at < 0 ? null : toNumber(row[at])));
  const [values, goals] = [cells(place.value), cells(place.goal)];
  const adds = addsUp(column);
  const none = (why: Unknown, goal: unknown = null): Reading => ({
    ...known,
    kind: "none",
    why,
    value: adds ? totalOf(values) : lastOf(values),
    goal: goal === null ? null : { column: goalColumn, value: goal },
  });
  // Without all the rows, a total would be that of some of them.
  if (axisAt >= 0 && main.truncated) return none("cut");
  const given = goals.some((goal) => goal !== null);
  if (given && !comparable(column, goalColumn)) return none("otherUnit", lastOf(goals));

  const each = given && eachRow(goalColumn, chosen, adds);
  const keys = axisAt < 0 ? [] : rows.map((row) => row[axisAt]);
  // The goal of dates that did not come is not known: with one per date, they go up to the last. And
  // what is looked at one by one has nothing to say of them, unless they are asked for.
  const until = adds
    ? each
      ? "data"
      : chosen.until
    : chosen.until === "auto"
      ? "data"
      : chosen.until;
  const dates = goalDates(keys, until, weekStart);
  if (dates) {
    const rowOf = new Map(keys.map((key, row) => [key, row]));
    const onDates = (some: readonly (number | null)[]) =>
      dates.days.map((day) => some[rowOf.get(day) ?? -1] ?? null);
    const [dated, datedGoals] = [onDates(values), onDates(goals)];
    const asked = {
      values: dated,
      goals: each ? datedGoals : null,
      goal: lastOf(datedGoals) ?? chosen.goal,
      target: chosen.target,
      close: chosen.close,
    };
    const run = adds ? runOf(asked) : null;
    if (run) return { ...known, kind: "run", of: run, dates, values: dated };
    const level = adds ? null : levelOf(asked);
    if (level) return { ...known, kind: "level", of: level, dates, values: dated };
  }
  const done = adds ? totalOf(values) : lastOf(values);
  const goal = (each && adds ? totalOf(goals) : lastOf(goals)) ?? chosen.goal;
  const standing = standingOf(done, goal, chosen.target);
  if (standing) return { ...known, kind: "single", of: standing, came: cameIn(rows, place) };
  return none(done === null ? "noValue" : "noGoal");
}
