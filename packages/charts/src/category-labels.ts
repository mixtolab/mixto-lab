/**
 * The names of a category axis (ADR 0241 and 0339). By default the library hides those that do not
 * fit and bars are left without a name, cuts the last one at the edge of the canvas and, on the
 * vertical axis, the start of a long one.
 *
 * - **Names.** If whole they do not run into the next one, all are written. If they do, a long one
 *   goes on in another line, as many as there is height for, and what is still left over is cut at
 *   its end with «…» (the tooltip says it whole). Without room for each, one out of every few is
 *   written, with the room of those few.
 * - **Dates.** A cut date says nothing and one out of every eighteen falls anywhere: when not all
 *   fit, those that start a week, a month, a quarter or a year are written, the finest that fit.
 * - What is written never leaves the canvas.
 */
import { REST, type Rest } from "./declared";
import { writtenNames } from "./value-format";

/** Above this number of names not all are written, even if they fit: they would not be readable. */
const MAX_NAMED = 30;
/** With less width than this per category, a cut name says nothing. */
const MIN_BAND = 44;
const GAP = 4;
/** The most that names take of the chart: of its height, below; of its width, at the side. */
const MOST_BELOW = 0.35;
const MOST_ASIDE = 0.4;
const MAX_LINES = 4;
/** How a date arrives at the axis (ISO 8601). */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const DAY = 86_400_000;

type Dict = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// An alias and not an interface: the library receives any object with text keys.
export type CategoryLabels = Record<string, unknown>;

export interface LabelMeasures {
  /** At which pixel category number `index` of that axis ended up. */
  readonly positionOf: (index: number, axis: "xAxis" | "yAxis") => unknown;
  /** How wide a name written with the axis font is. */
  readonly widthOf: (text: string) => number;
  readonly width: number;
  readonly height: number;
  /** The height of a line of text. */
  readonly line: number;
  /** First day of the week of the workspace: 1 Monday ... 7 Sunday. */
  readonly weekStart: number;
}

/** `text` with «…» at its end, in no more than `room`. */
function cut(text: string, room: number, widthOf: LabelMeasures["widthOf"]): string {
  let kept = [...text];
  while (kept.length > 1 && widthOf(`${kept.join("").trimEnd()}…`) > room) kept = kept.slice(0, -1);
  return `${kept.join("").trimEnd()}…`;
}

/** A name in as many lines as it needs, up to `lines`; what does not fit is cut at its end. */
export function wrapName(
  name: string,
  room: number,
  lines: number,
  widthOf: LabelMeasures["widthOf"],
): string {
  if (widthOf(name) <= room) return name;
  const written: string[] = [];
  const words = name.split(/\s+/).filter((word) => word !== "");
  for (const [index, word] of words.entries()) {
    const last = written.at(-1);
    const joined = last === undefined ? word : `${last} ${word}`;
    if (last !== undefined && widthOf(joined) <= room) {
      written[written.length - 1] = joined;
      continue;
    }
    if (written.length === lines) {
      written[lines - 1] = cut([last, ...words.slice(index)].join(" "), room, widthOf);
      break;
    }
    if (widthOf(word) <= room) {
      written.push(word);
      continue;
    }
    // A word that does not fit on its own line is cut, and the rest of the name goes with it.
    written.push(cut(words.slice(index).join(" "), room, widthOf));
    break;
  }
  return written.join("\n");
}

/** The names an axis writes, by their place. */
function named(texts: readonly string[], every: number, lineHeight: number | null) {
  return {
    axisLabel: {
      interval: every - 1,
      lineHeight,
      alignMinLabel: null,
      alignMaxLabel: null,
      ...writtenNames(texts),
    },
  };
}

/** Fewer marks than these say too little of the stretch between them. */
const FEW = 3;

/** The places written of an axis of dates. `loose`: the first one starts nothing and may give way. */
interface Places {
  readonly at: readonly number[];
  readonly loose: boolean;
}

/**
 * Which dates start something, in the order they are tried: the finest first, except that a month
 * goes before two weeks if there are months enough.
 */
function starts(dates: readonly Date[], weekStart: number): Places[] {
  const week = (date: Date) => Math.floor((date.getTime() / DAY + 4 - weekStart) / 7);
  const month = (date: Date) => date.getUTCFullYear() * 12 + date.getUTCMonth();
  const every = (unit: (date: Date) => number, many: number): Places => {
    const of = (date: Date) => Math.floor(unit(date) / many);
    const [first] = dates;
    return {
      at: dates.flatMap((date, index) => {
        const before = dates[index - 1];
        return before === undefined || of(before) !== of(date) ? [index] : [];
      }),
      loose: first !== undefined && of(first) === of(new Date(first.getTime() - DAY)),
    };
  };
  const months = every(month, 1);
  return [
    every(week, 1),
    ...(months.at.length < FEW ? [every(week, 2)] : []),
    months,
    ...[3, 6, 12].map((many) => every(month, many)),
  ];
}

const everyFew = (count: number, few: number) =>
  Array.from({ length: Math.ceil(count / few) }, (_, index) => index * few);

type Say = (index: number, leads: boolean) => string;

interface Placed {
  readonly texts: ReadonlyMap<number, string>;
  /** The first starts where its bar is, and the last ends there, instead of leaving the canvas. */
  readonly alignMinLabel: "left" | null;
  readonly alignMaxLabel: "right" | null;
}

/**
 * The places that are written of these, or `null` if they run into each other. The one that gathers
 * the others (`rest`) is always written, and whoever is in its way is not.
 */
function placed(
  places: readonly number[],
  say: Say,
  { positionOf, widthOf, width }: LabelMeasures,
  rest: number | null = null,
): Placed | null {
  const texts = new Map<number, string>();
  let [alignMinLabel, alignMaxLabel]: [Placed["alignMinLabel"], Placed["alignMaxLabel"]] = [
    null,
    null,
  ];
  const spanOf = (index: number, text: string) => {
    const at = Number(positionOf(index, "xAxis"));
    const wide = widthOf(text);
    return { at, left: at - wide / 2, right: at + wide / 2, wide };
  };
  let limit = Number.POSITIVE_INFINITY;
  if (rest !== null) {
    const { at, left, right, wide } = spanOf(rest, say(rest, false));
    if (right > width) alignMaxLabel = "right";
    limit = right > width ? at - wide : left;
  }
  let edge = Number.NEGATIVE_INFINITY;
  for (const index of places) {
    if (index === rest) continue;
    const text = say(index, texts.size === 0);
    let { at, left, right, wide } = spanOf(index, text);
    if (Number.isNaN(at)) return null;
    if (texts.size === 0 && left < 0) {
      // Only the first of the axis can be moved.
      if (index !== 0) continue;
      alignMinLabel = "left";
      [left, right] = [at, at + wide];
    }
    if (right > width || right + GAP > limit) break;
    if (left < edge + GAP) return null;
    edge = right;
    texts.set(index, text);
  }
  if (rest !== null) texts.set(rest, say(rest, false));
  return { texts, alignMinLabel, alignMaxLabel };
}

/** The dates of the axis below. A row without a date is only written if all are. */
function datesBelow(
  values: readonly unknown[],
  say: Say,
  measures: LabelMeasures,
  rest: number | null,
): CategoryLabels {
  const count = values.length;
  const at: number[] = [];
  const dates: Date[] = [];
  for (const [index, value] of values.entries()) {
    const [, year, month, day] = ISO_DATE.exec(String(value)) ?? [];
    if (year === undefined) continue;
    at.push(index);
    dates.push(new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))));
  }
  const inOrder = (sign: number) =>
    dates.every((date, i) => i === 0 || sign * (date.getTime() - Number(dates[i - 1])) > 0);
  const few = (from: number, to: number): Places[] =>
    Array.from({ length: Math.max(0, to - from) }, (_, i) => ({
      at: everyFew(at.length, from + i),
      loose: false,
    }));
  const candidates = [
    ...few(1, 4),
    ...(inOrder(1) || inOrder(-1) ? starts(dates, measures.weekStart) : []),
    ...few(4, at.length + 1),
  ];
  const all = placed(everyFew(count, 1), say, measures, rest);
  if (all?.texts.size === count) return chosen(all, count);
  // First with marks enough; if there is no way, with those that fit.
  for (const least of [Math.min(FEW, at.length), 1]) {
    for (const { at: some, loose } of candidates) {
      const places = some.map((place) => at[place] ?? 0);
      // The first bar rarely starts anything: if its date is in the way, it gives way.
      for (const tried of loose ? [places, places.slice(1)] : [places]) {
        const fit = placed(tried, say, measures, rest);
        if (fit && fit.texts.size - (rest === null ? 0 : 1) >= least) return chosen(fit, count);
      }
    }
  }
  return chosen({ texts: new Map(), alignMinLabel: null, alignMaxLabel: null }, count);
}

function chosen(
  { texts, ...align }: Placed,
  count: number,
  lineHeight: number | null = null,
): CategoryLabels {
  const all = Array.from({ length: count }, (_, index) => texts.get(index) ?? "");
  return {
    axisLabel: {
      interval: (index: number) => texts.has(index),
      lineHeight,
      ...align,
      ...writtenNames(all),
    },
  };
}

/**
 * What is added to the option so that the axis below writes no name yet. The library narrows the
 * plot for a long name at an end, and how much room there is for each has to be measured without
 * them.
 */
export function withoutNames({ xAxis }: Dict): CategoryLabels {
  if (!isRecord(xAxis) || xAxis.type !== "category") return {};
  return { xAxis: { axisLabel: { interval: 0, ...writtenNames([]) } } };
}

/**
 * What is added to the option of an already drawn chart, or `null` if it has no category axis. The
 * stretch of each name is measured on the drawing, so it already discounts what the other axis
 * takes up. It works both ways: when the canvas narrows, what fitted before is cut.
 */
export function categoryLabels(option: Dict, measures: LabelMeasures): CategoryLabels | null {
  const below = labelsBelow(option.xAxis, measures);
  const aside = labelsAside(option.yAxis, measures);
  return below || aside
    ? { ...(below ? { xAxis: below } : {}), ...(aside ? { yAxis: aside } : {}) }
    : null;
}

interface Named {
  readonly values: readonly unknown[];
  readonly say: Say;
  /** The pixels of each category. */
  readonly band: number;
  /** The one that gathers the others. */
  readonly rest: number | null;
}

function readNames(axis: unknown, key: "xAxis" | "yAxis", measures: LabelMeasures): Named | null {
  if (!isRecord(axis) || axis.show === false) return null;
  if (axis.type !== "category" || !Array.isArray(axis.data)) return null;
  const first = measures.positionOf(0, key);
  const second = axis.data.length > 1 ? measures.positionOf(1, key) : 0;
  if (typeof first !== "number" || typeof second !== "number") return null;
  const size = key === "xAxis" ? measures.width : measures.height;
  // A single category takes the whole axis: twice what is left on its shorter side.
  const band = axis.data.length > 1 ? Math.abs(second - first) : 2 * Math.min(first, size - first);
  // Without measurements (a canvas without width) there is nothing to adjust.
  if (!Number.isFinite(band) || band <= 0) return null;
  const values = axis.data.map((item: unknown) => (isRecord(item) ? item.value : item));
  const format = isRecord(axis.axisLabel) ? axis.axisLabel.formatter : undefined;
  const say: Say = (index, leads) =>
    String(typeof format === "function" ? format(values[index], index, { leads }) : values[index]);
  return { values, say, band, rest: (axis[REST] as Rest | undefined)?.at ?? null };
}

function labelsBelow(given: unknown, measures: LabelMeasures): CategoryLabels | null {
  const read = readNames(given, "xAxis", measures);
  if (!read) return null;
  const { values, say, rest } = read;
  const { widthOf, height, width, line } = measures;
  const count = values.length;
  const dates = values.filter((value) => typeof value === "string" && ISO_DATE.test(value));
  // One without a date, and what gathers the others, do not make it an axis of names.
  if (dates.length > 0 && dates.length >= count - 2) return datesBelow(values, say, measures, rest);
  const names = values.map((_, index) => say(index, false));
  const nameOf = (index: number) => names[index] ?? "";
  const { band } = read;
  const all = placed(everyFew(count, 1), nameOf, measures);
  const moved = all?.alignMinLabel || all?.alignMaxLabel;
  if (all && !moved && all.texts.size === count && count <= MAX_NAMED) return named(names, 1, null);
  const short = names.every((name) => widthOf(name) <= MIN_BAND);
  if (short && (band < MIN_BAND || count > MAX_NAMED)) {
    for (let few = 1; few <= count; few += 1) {
      const some = placed(everyFew(count, few), nameOf, measures, rest);
      if (some) return chosen(some, count);
    }
  }
  const widest = (name: string) => Math.max(0, ...name.split(/\s+/).map(widthOf));
  // If not all are written, those that are have room for their longest word.
  const word = Math.min(width / FEW, Math.max(MIN_BAND, ...names.map(widest)));
  const every = band >= MIN_BAND ? 1 : Math.ceil((word + GAP) / band);
  const lines = Math.min(MAX_LINES, Math.max(1, Math.floor((height * MOST_BELOW) / line)));
  const room = every * band - GAP;
  const roomOf = (index: number) => {
    // A word a little wider than its stretch is not cut if the names beside it leave it room.
    const own = widest(nameOf(index));
    const at = Number(measures.positionOf(index, "xAxis"));
    const canvas = 2 * Math.min(at, width - at);
    const beside = [index - every, index + every].map((one) => Math.min(room, widest(nameOf(one))));
    const free = Math.min(canvas, ...beside.map((one) => 2 * room - one));
    return own > room && own <= free ? own : Math.min(room, canvas);
  };
  const written = names.map((name, index) => wrapName(name, roomOf(index), lines, widthOf));
  if (every > 1 && rest !== null) {
    const widthOfLines = (name: string) => Math.max(0, ...name.split("\n").map(widthOf));
    const own = { ...measures, widthOf: widthOfLines };
    const some = placed(everyFew(count, every), (index) => written[index] ?? "", own, rest);
    if (some) return chosen(some, count, line);
  }
  return named(written, every, written.some((name) => name.includes("\n")) ? line : null);
}

/** The names of an axis that goes from top to bottom, beside bars that lie. */
function labelsAside(given: unknown, measures: LabelMeasures): CategoryLabels | null {
  const read = readNames(given, "yAxis", measures);
  if (!read) return null;
  const { values, say, band } = read;
  const { widthOf, width, line } = measures;
  const every = Math.max(1, Math.ceil(line / band));
  const lines = Math.min(MAX_LINES, Math.max(1, Math.floor((every * band) / line)));
  const written = values.map((_, index) =>
    wrapName(say(index, index === 0), width * MOST_ASIDE, lines, widthOf),
  );
  return named(written, every, written.some((name) => name.includes("\n")) ? line : null);
}
