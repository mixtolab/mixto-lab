/**
 * In which pieces a column with an order is cut to draw it and to look at some of its rows (ADR
 * 0392). The edges are the ones a person would write: round numbers, whole weeks or months, hours.
 * Each piece goes from its edge up to the next one, without it.
 */
import type { DatasetColumnType } from "@mixto/core";
import { addPeriods, type FormulaPeriod, periodStart } from "@mixto/core/formula";
import { zoneClock } from "@mixto/core/zone-clock";

/** How many bars fit in the narrowest column and can still be told apart. */
export const SKETCH_BARS = 24;

/** What the edges are written with. */
export interface PieceRules {
  /** For a moment of the world: its days are those of this zone. Without it, UTC. */
  readonly timeZone?: string | undefined;
  /** 1 Monday … 7 Sunday. */
  readonly weekStart?: number | undefined;
}

export type PieceUnit = "number" | FormulaPeriod | "clock";

/** A place in the order of the column, as its source writes it. */
export type PieceEdge = string | number;

export interface Pieces {
  readonly unit: PieceUnit;
  /** Where each one starts. */
  readonly edges: readonly PieceEdge[];
  /** Where the last one ends; `null` if there is nothing after it. */
  readonly end: PieceEdge | null;
  /** In which piece a value falls, with its place. */
  readonly of: (place: number, value: unknown) => number;
}

const DAY = 86_400_000;
const DAY_SECONDS = 86_400;
/** Steps of a clock, in seconds: the ones its face has. */
const CLOCK = [1, 5, 15, 30, 60, 300, 900, 1800, 3600, 10_800];
const PERIODS: readonly FormulaPeriod[] = ["day", "week", "month", "quarter", "year"];
const YEARS = [2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];

const two = (value: number): string => String(value).padStart(2, "0");
const isoDay = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10);
const dayOf = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY;

/** With the edges in order, the last one that is not after the value. */
function finder(
  edges: readonly number[],
  written: readonly PieceEdge[],
): (place: number, value: unknown) => number {
  return (place, value) => {
    let low = 0;
    let high = edges.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((edges[middle] ?? 0) <= place) low = middle;
      else high = middle - 1;
    }
    return low > 0 && edges[low] === place && isLess(value, written[low]) ? low - 1 : low;
  };
}

/** Up to here, two numbers that are not the same have different places. */
const TOLD_APART = 15;
const DIGITS = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i;

/**
 * Whether a number is less than another one with its same place. A source has numbers with more
 * digits than a place: a code of eighteen is rounded, and could fall in the piece that is not.
 */
export function isLess(value: unknown, than: unknown): boolean {
  if (typeof value !== "string" || value.length <= TOLD_APART) return false;
  const [one, other] = [DIGITS.exec(value), DIGITS.exec(String(than))];
  if (one === null || other === null) return false;
  const scaleOf = ([, , , decimals = "", power = "0"]: RegExpExecArray) =>
    decimals.length - Number(power);
  const scale = Math.max(scaleOf(one), scaleOf(other));
  const whole = (parts: RegExpExecArray) => {
    const [, sign = "", units = "", decimals = ""] = parts;
    return BigInt(`${sign}${units}${decimals}${"0".repeat(scale - scaleOf(parts))}`);
  };
  return whole(one) < whole(other);
}

const pieces = (
  unit: PieceUnit,
  places: readonly number[],
  write: (place: number) => PieceEdge,
  end: number | null,
): Pieces => {
  const edges = places.map(write);
  return { unit, edges, end: end === null ? null : write(end), of: finder(places, edges) };
};

// ── Numbers ────────────────────────────────────────────────────────────────────────────

/** `null` if the numbers are so large that one and the next are the same. */
function numbers(low: number, high: number, min: unknown, whole: boolean): Pieces | null {
  const first = Math.floor(Math.log10((high - low) / SKETCH_BARS));
  for (let power = whole ? Math.max(0, first) : first; ; power += 1) {
    for (const times of [1, 2, 5]) {
      // A division of whole numbers gives the same number that its decimals are read as.
      const edge = (at: number) =>
        power < 0 ? (at * times) / 10 ** -power : at * times * 10 ** power;
      const pieceOf = (value: number) => {
        const near = Math.floor(value / edge(1));
        return edge(near + 1) <= value ? near + 1 : edge(near) > value ? near - 1 : near;
      };
      const [start, to] = [pieceOf(low), pieceOf(high)];
      const from = edge(start) === low && isLess(min, edge(start)) ? start - 1 : start;
      if (to - from >= SKETCH_BARS) continue;
      const places = Array.from({ length: to - from + 1 }, (_, at) => edge(from + at));
      const end = edge(to + 1);
      const apart = [...places, end].every(
        (one, at, all) => at === 0 || one > (all[at - 1] ?? one),
      );
      return apart && end > high ? pieces("number", places, (place) => place, end) : null;
    }
  }
}

// ── Days ───────────────────────────────────────────────────────────────────────────────

interface Calendar {
  readonly unit: FormulaPeriod;
  readonly starts: readonly string[];
  /** The start of what would come next; `null` after the last year that can be written. */
  readonly next: string | null;
}

function calendar(low: string, high: string, weekStart: number): Calendar | null {
  const walk = (unit: FormulaPeriod, start: string | null, step: number): Calendar | null => {
    const starts: string[] = [];
    let next = start;
    while (next !== null && next <= high) {
      if (starts.push(next) > SKETCH_BARS) return null;
      next = addPeriods(next, step, unit);
    }
    return { unit, starts, next };
  };
  for (const unit of PERIODS) {
    const found = walk(unit, periodStart(low, unit, weekStart) ?? low, 1);
    if (found !== null) return found;
  }
  for (const step of YEARS) {
    const year = Math.max(1, Math.floor(Number(low.slice(0, 4)) / step) * step);
    const found = walk("year", `${String(year).padStart(4, "0")}-01-01`, step);
    if (found !== null) return found;
  }
  return null;
}

function days(low: number, high: number, weekStart: number): Pieces | null {
  const found = calendar(isoDay(low), isoDay(high), weekStart);
  if (found === null) return null;
  const end = found.next === null ? null : dayOf(found.next);
  return pieces(found.unit, found.starts.map(dayOf), isoDay, end);
}

// ── Hours ──────────────────────────────────────────────────────────────────────────────

/** The places of a clock between two, from `zero`, or `null` if they would be too many. */
function clock(low: number, high: number, zero: number): { places: number[]; end: number } | null {
  for (const step of CLOCK) {
    const [from, to] = [Math.floor((low - zero) / step), Math.floor((high - zero) / step)];
    if (to - from >= SKETCH_BARS) continue;
    const places = Array.from({ length: to - from + 1 }, (_, at) => zero + (from + at) * step);
    return { places, end: zero + (to + 1) * step };
  }
  return null;
}

function times(low: number, high: number): Pieces | null {
  const found = clock(low, high, 0);
  if (found === null) return null;
  const write = (place: number) =>
    `${two(Math.floor(place / 3600))}:${two(Math.floor(place / 60) % 60)}:${two(place % 60)}`;
  return pieces("clock", found.places, write, found.end >= DAY_SECONDS ? null : found.end);
}

function moments(low: number, high: number, instant: boolean, rules: PieceRules): Pieces | null {
  const zone = instant ? zoneClock(rules.timeZone ?? "UTC") : null;
  const dateAt = (place: number) => zone?.dateAt(place) ?? isoDay(Math.floor(place / DAY));
  const startOf = (date: string) => zone?.startOfDay(dayOf(date)) ?? dayOf(date) * DAY;
  const write = (place: number) => {
    const text = new Date(place).toISOString().replace(".000Z", "Z");
    return instant ? text : text.slice(0, -1);
  };
  const found = clock(low / 1000, high / 1000, startOf(dateAt(low)) / 1000);
  if (found !== null) {
    return pieces(
      "clock",
      found.places.map((place) => place * 1000),
      write,
      found.end * 1000,
    );
  }
  const by = calendar(dateAt(low), dateAt(high), rules.weekStart ?? 1);
  if (by === null) return null;
  return pieces(by.unit, by.starts.map(startOf), write, by.next === null ? null : startOf(by.next));
}

// ── All of them ────────────────────────────────────────────────────────────────────────

/** Whether a moment says where in the world it is. */
export const isInstant = (value: unknown): boolean => String(value).endsWith("Z");

/** Where a value is in the order of its type; `null` if it is in none. */
export function placeOf(value: unknown, type: DatasetColumnType): number | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value);
  const at =
    type === "date"
      ? dayOf(text.slice(0, 10))
      : type === "datetime"
        ? // A time of no place in particular is read as it is written, wherever it is looked at from.
          Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(text.slice(10)) ? text : `${text}Z`)
        : type === "time"
          ? secondsOf(text)
          : Number(value);
  return Number.isFinite(at) ? at : null;
}

const secondsOf = (time: string): number => {
  const [hours, minutes, seconds = "0"] = time.split(":");
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
};

/** How the values between two are cut; `null` if they cannot be told apart. */
export function piecesOf(
  type: DatasetColumnType,
  [low, min]: readonly [place: number, value: unknown],
  high: number,
  rules: PieceRules = {},
): Pieces | null {
  const edge = typeof min === "number" ? min : String(min);
  // All of them the same: from that one on, which is all there is.
  const next = type === "date" || (type === "integer" && Number.isSafeInteger(low + 1));
  if (low === high && !next) {
    const unit = type === "datetime" || type === "time" ? "clock" : "number";
    return { unit, edges: [edge], end: null, of: () => 0 };
  }
  switch (type) {
    case "integer":
      return low === high
        ? pieces("number", [low], (place) => place, low + 1)
        : numbers(low, high, min, true);
    case "date":
      return days(low, high, rules.weekStart ?? 1);
    case "datetime":
      return moments(low, high, isInstant(min), rules);
    case "time":
      return times(low, high);
    default:
      return numbers(low, high, min, false);
  }
}
