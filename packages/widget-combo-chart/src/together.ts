/**
 * What two measures have to do with each other (ADR 0361), said in one figure that whoever looks can
 * count by hand on the chart: over dates, in how many steps they went the same way or opposite ways;
 * over names, which one is the highest of the line and whether its bar is the lowest. It is not a
 * correlation, which takes explaining, and it never says that one causes the other.
 */
import { dayByDay } from "@mixto/widgets-kit/columns";
import { startsOf } from "@mixto/widgets-kit/gathered";
import { toNumber } from "@mixto/widgets-kit/numbers";

/** What goes from one row to the next one, when it is always the same. */
export type Step = "day" | "week" | "month" | "year" | "other";

export type Relation =
  | {
      readonly kind: "moves";
      readonly way: "opposite" | "same";
      /** The rows where they went that way. */
      readonly rows: readonly number[];
      /** Of how many steps: those where both are known on each side. */
      readonly of: number;
      readonly step: Step;
    }
  | {
      readonly kind: "highest";
      readonly rows: readonly [number];
      /** Its bar is the lowest one too. */
      readonly lowest: boolean;
    };

const DAY = 86_400_000;

/** How far each date is from the one before. */
export function stepOf(keys: readonly unknown[]): Step {
  if (keys.length < 2) return "other";
  const starts = startsOf(keys);
  if (starts !== null) return starts;
  if (dayByDay(keys)) return "day";
  const days = keys.map((key) => Date.parse(`${String(key).slice(0, 10)}T00:00:00Z`) / DAY);
  return days.every((day, at) => at === 0 || day - (days[at - 1] ?? 0) === 7) ? "week" : "other";
}

function movesOf(
  keys: readonly unknown[],
  bars: readonly (number | null)[],
  line: readonly (number | null)[],
): Relation | null {
  const [opposite, same]: [number[], number[]] = [[], []];
  let of = 0;
  for (let row = 1; row < keys.length; row += 1) {
    const [bar, barBefore] = [bars[row] ?? null, bars[row - 1] ?? null];
    const [point, pointBefore] = [line[row] ?? null, line[row - 1] ?? null];
    if (bar === null || barBefore === null || point === null || pointBefore === null) continue;
    of += 1;
    // One that stays where it was goes neither way: it counts as a step and in no side.
    const way = Math.sign(bar - barBefore) * Math.sign(point - pointBefore);
    if (way < 0) opposite.push(row);
    if (way > 0) same.push(row);
  }
  const rows = opposite.length > same.length ? opposite : same;
  // Of a single step there is nothing that repeats, and as often one way as the other is neither.
  if (of < 2 || opposite.length === same.length) return null;
  const way = rows === opposite ? "opposite" : "same";
  return { kind: "moves", way, rows, of, step: stepOf(keys) };
}

function highestOf(
  bars: readonly (number | null)[],
  line: readonly (number | null)[],
  rest: number | null,
): Relation | null {
  // All the others together are not one more of them.
  const known = line.flatMap((value, row) => (value === null || row === rest ? [] : [row]));
  const [first, second] = known;
  if (first === undefined || second === undefined) return null;
  const top = known.reduce((best, row) => ((line[row] ?? 0) > (line[best] ?? 0) ? row : best));
  // If they are all the same, none is the highest.
  if (known.every((row) => line[row] === line[top])) return null;
  const own = bars[top] ?? null;
  const others = bars.filter((value, row) => value !== null && row !== top && row !== rest);
  const lowest = own !== null && others.length > 0 && others.every((value) => Number(value) > own);
  return { kind: "highest", rows: [top], lowest };
}

/** What there is to say of them, or `null` if there is nothing. Only what already happened counts. */
export function relationOf({
  keys,
  dated,
  bars,
  line,
  rest,
}: {
  readonly keys: readonly unknown[];
  readonly dated: boolean;
  readonly bars: readonly unknown[];
  readonly line: readonly unknown[];
  /** The row that gathers the others, if there is one. */
  readonly rest: number | null;
}): Relation | null {
  const [own, other] = [bars.map(toNumber), line.map(toNumber)];
  return dated ? movesOf(keys, own, other) : highestOf(own, other, rest);
}
