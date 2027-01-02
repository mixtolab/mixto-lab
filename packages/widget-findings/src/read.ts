/**
 * The data of the piece as what happened to each one (ADR 0411): its figures each time, those of all
 * together, and what is out of the ordinary. Nothing is written here: that is for `say.ts`.
 */
import type { WidgetColumn, WidgetData, WidgetResult } from "@mixto/widgets";
import { canGather, decimalsIn, gather, toDecimals } from "@mixto/widgets-kit/columns";
import { addsUp } from "@mixto/widgets-kit/goal";
import { relativeChange, slotIndex, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import { partKey, slotColumn, valuesAsTheyGo } from "@mixto/widgets-kit/parts";
import { type WholeKind, wholeOf } from "@mixto/widgets-kit/wholes";
import { ENOUGH, type Given, type News, ranked, type Series, seriesOf, toldOf } from "./news";
import type { FindingsOptions, NewsKind, Often } from "./options";
import { baseOf, datesIn, keyOf, type Times, timesOf } from "./steps";

/** The whole of each time, which the source is asked for when adding up the rows does not give it. */
export const WHOLE = "all";

/** How often something may happen to one and still be told. */
const OFTEN: Readonly<Record<Often, number>> = { rare: 0.1, some: 0.25, more: 0.5, all: 1 };

export interface Total {
  readonly series: Series;
  readonly kind: WholeKind;
  /** Those that did not come the last time: without them it is not compared with anything. */
  readonly missing: readonly Series[];
}

export interface Reading {
  readonly member: WidgetColumn | undefined;
  readonly value: WidgetColumn | undefined;
  readonly goal: WidgetColumn | undefined;
  readonly axis: WidgetColumn | undefined;
  /** There is a goal, and it is in another currency or unit. */
  readonly goalApart: boolean;
  readonly times: Times;
  readonly series: readonly Series[];
  readonly total: Total | null;
  /**
   * Why nothing is told of anybody: there are so `few` times that nobody knows what is usual, or only
   * a `part` of what was chosen came, and what is not whole is compared with nothing.
   */
  readonly untold: "few" | "part" | null;
}

export interface Told {
  readonly one: Series;
  readonly news: readonly [News, ...News[]];
}

/** What is told, in its order, and those nothing happened to. */
export interface Edition {
  readonly told: readonly Told[];
  readonly quiet: readonly Series[];
}

export interface Surroundings {
  readonly weekStart: number;
  readonly timeZone?: string | undefined;
  readonly today?: string | undefined;
}

interface Cells {
  readonly who: unknown;
  readonly row: number;
  /** What came for each time: more than one when they are put together. */
  readonly value: unknown[][];
  readonly goal: unknown[][];
}

const lists = (length: number): unknown[][] => Array.from({ length }, () => []);

/** The figure of some rows, as it came if there is only one. */
function figureOf(column: WidgetColumn | undefined, values: readonly unknown[]): unknown {
  const some = values.filter((value) => toNumber(value) !== null);
  if (some.length < 2) return some[0] ?? null;
  return canGather(column) ? gather(column, some, { from: 0, to: some.length - 1 }) : some.at(-1);
}

const numbers = (raw: readonly unknown[]) => raw.map((value) => toNumber(value));

const sum = (values: readonly unknown[]): number =>
  toDecimals(
    values.reduce<number>((all, value) => all + (toNumber(value) ?? 0), 0),
    decimalsIn(values),
  );

interface Places {
  readonly member: number;
  readonly axis: number;
  readonly value: number;
  readonly goal: number;
}

const placesOf = (result: WidgetResult): Places => ({
  member: slotIndex(result, "member"),
  axis: slotIndex(result, "axis"),
  value: slotIndex(result, "value"),
  goal: slotIndex(result, "goal"),
});

export function readFindings(
  data: WidgetData,
  chosen: Pick<FindingsOptions, "every" | "against" | "running" | "goalIs" | "showTotal">,
  comparable: Writers["comparable"],
  { weekStart, timeZone, today }: Surroundings,
): Reading {
  const { main } = data;
  const at = placesOf(main);
  const columns = {
    member: main.columns[at.member],
    value: main.columns[at.value],
    goal: main.columns[at.goal],
    axis: main.columns[at.axis],
  };
  // The same figure is not its own goal: it would always be met.
  const hasGoal = at.goal >= 0 && at.goal !== at.value;
  const goalApart = hasGoal && !comparable(columns.value, columns.goal);
  const goalAt = hasGoal && !goalApart ? at.goal : -1;
  const rows = main.rows.flatMap((cells, row) => (row === main.restRow ? [] : [{ cells, row }]));
  const before = main.before;
  const times = timesOf({
    dates: at.axis < 0 ? [] : rows.map(({ cells }) => cells[at.axis]),
    level: chosen.every,
    gathers: canGather(columns.value) && (goalAt < 0 || canGather(columns.goal)),
    weekStart,
    timeZone,
    from: before?.current.from,
    until: before?.current.to,
    since: before?.from,
    today,
    running: chosen.running,
  });
  const count = times.moments.length;
  const isPart = times.chosen === "part";
  const base = baseOf(times, chosen.against);
  const rules = {
    base: isPart ? base.map((one, at) => (at === count - 1 ? null : one)) : base,
    goalIs: chosen.goalIs,
  };

  const found = new Map<string, Cells>();
  // Nothing came of what was chosen: what came from before is not told in its place.
  for (const { cells, row } of times.chosen === "none" ? [] : rows) {
    const time = times.placeOf.get(keyOf(cells[at.axis]));
    if (time === undefined) continue;
    const who = at.member < 0 ? null : (cells[at.member] ?? null);
    const key = partKey(who);
    const one = found.get(key) ?? { who, row, value: lists(count), goal: lists(count) };
    found.set(key, one);
    one.value[time]?.push(cells[at.value]);
    if (goalAt >= 0) one.goal[time]?.push(cells[goalAt]);
  }
  const given = (cells: Pick<Cells, "who" | "row" | "value" | "goal">, place: number): Given => {
    const raw = cells.value.map((values) => figureOf(columns.value, values));
    const rawGoals = cells.goal.map((values) => figureOf(columns.goal, values));
    const { who, row } = cells;
    return { who, row, at: place, raw, rawGoals, values: numbers(raw), goals: numbers(rawGoals) };
  };
  // As they come, which is the order their model says for them if it says one (ADR 0462).
  const names = valuesAsTheyGo(main, slotColumn(main, "member"), slotColumn(main, "axis"));
  const inOrder = [...names.keys()].flatMap((key) => found.get(key) ?? []);
  const series = ranked(inOrder.map((cells, place) => seriesOf(given(cells, place), rules)));
  const total =
    chosen.showTotal && series.length > 1
      ? totalOf(data, series, times, columns, goalAt >= 0, (one) => seriesOf(one, rules))
      : null;
  return {
    ...columns,
    goal: goalAt < 0 ? undefined : columns.goal,
    goalApart,
    times,
    series,
    total,
    untold: isPart ? "part" : count < ENOUGH ? "few" : null,
  };
}

/** Only what is of the days that were chosen, for what says nothing of how it went. */
export function onlyChosen(main: WidgetResult, timeZone: string | undefined): WidgetResult {
  const axis = slotIndex(main, "axis");
  if (!main.before || axis < 0) return main;
  const dates = main.rows.map((row) => row[axis]);
  const chosen = datesIn(dates, main.before.current, timeZone);
  const isChosen = (_: unknown, at: number) => at !== main.restRow && chosen.has(keyOf(dates[at]));
  return { ...main, rows: main.rows.filter(isChosen), restRow: null };
}

/** All of them together: what they add up to or, if that says nothing, what the source says. */
function totalOf(
  data: WidgetData,
  series: readonly Series[],
  times: Times,
  columns: Pick<Reading, "value" | "goal">,
  hasGoal: boolean,
  make: (given: Given) => Series,
): Total | null {
  const whole = wholeOf(data, WHOLE, "value", { by: "axis" });
  const goal = hasGoal ? wholeOf(data, WHOLE, "goal", { by: "axis" }) : null;
  const adds = whole.adds && addsUp(columns.value);
  const source = data.wholes?.[WHOLE] ?? null;
  if (!adds && source === null) return null;
  const fromSource = (slot: "value" | "goal") => {
    const out = lists(times.moments.length);
    if (!source) return out.map(() => null);
    const [axis, figure] = [slotIndex(source, "axis"), slotIndex(source, slot)];
    for (const row of source.rows) {
      const time = times.placeOf.get(keyOf(row[axis]));
      if (time !== undefined) out[time]?.push(row[figure]);
    }
    return out.map((values) => figureOf(columns[slot], values));
  };
  const added = (of: "raw" | "rawGoals") =>
    times.moments.map((_, at) => {
      const there = series.filter(({ values }) => values[at] !== null);
      const values = there.map((one) => one[of][at]);
      // A goal that somebody does not have is not the goal of all of them.
      const isWhole = values.length > 0 && values.every((value) => toNumber(value) !== null);
      return isWhole ? sum(values) : null;
    });
  const raw = adds ? added("raw") : fromSource("value");
  const goalAdds = goal?.adds === true && addsUp(columns.goal);
  const rawGoals = !goal ? raw.map(() => null) : goalAdds ? added("rawGoals") : fromSource("goal");
  const made = make({
    who: null,
    at: -1,
    row: -1,
    raw,
    rawGoals,
    values: numbers(raw),
    goals: numbers(rawGoals),
  });
  const missing = series.filter(({ news }) => news.some(({ kind }) => kind === "gone"));
  const last = raw.length - 1;
  return {
    kind: adds ? "total" : whole.kind,
    missing,
    series:
      missing.length === 0
        ? made
        : {
            ...made,
            news: [],
            changes: made.changes.map((change, at) => (at === last ? null : change)),
          },
  };
}

/** How much one changed at a time, as a part of what it was. */
export function shareAt({ values, changes, base }: Series, at: number): number | null {
  const before = base[at] ?? null;
  return before === null || changes[at] === null
    ? null
    : relativeChange(values[at] ?? null, values[before] ?? null);
}

export function editionOf(
  { series, total, untold, times }: Reading,
  { news, often, order }: Pick<FindingsOptions, "news" | "often" | "order">,
  /** A change is told by how much, and not by which part. */
  byAmount: boolean,
): Edition {
  const last = times.moments.length - 1;
  const asked = new Map<NewsKind, number>();
  for (const [place, { says }] of news.entries()) if (!asked.has(says)) asked.set(says, place);
  const kinds = new Set(asked.keys());
  const told: Told[] = [];
  const quiet: Series[] = [];
  for (const one of total ? [total.series, ...series] : series) {
    const [first, ...rest] = untold ? [] : toldOf(one, OFTEN[often], kinds);
    if (first) told.push({ one, news: [first, ...rest] });
    else if (one.at >= 0) quiet.push(one);
  }
  const moved = ({ one }: Told) =>
    Math.abs((byAmount ? one.changes[last] : shareAt(one, last)) ?? 0);
  const size = ({ one }: Told) => Math.abs(one.values[last] ?? 0);
  const place = ({ news: [{ kind }] }: Told) => asked.get(kind) ?? 0;
  const byRare = (a: Told, b: Told) => a.news[0].rare - b.news[0].rare || moved(b) - moved(a);
  const sorts: Readonly<Record<FindingsOptions["order"], (a: Told, b: Told) => number>> = {
    rare: byRare,
    change: (a, b) => moved(b) - moved(a),
    size: (a, b) => size(b) - size(a),
    listed: (a, b) => place(a) - place(b) || byRare(a, b),
  };
  return { told: told.sort(sorts[order]), quiet };
}
