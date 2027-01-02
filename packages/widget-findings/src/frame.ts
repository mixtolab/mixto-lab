/**
 * Where everything of the drawing goes (ADR 0411): the whole history of one, and the window from the
 * last time something like it happened until now. Nothing is drawn here: only worked out, in pixels.
 */
import type { News, Series } from "./news";
import type { FindingsOptions } from "./options";
import { type Proof, proofOf } from "./proof";
import type { Times } from "./steps";

/** Only what is written in the drawing, so that it can be worked out without a page. */
export interface FrameSayer {
  readonly measured: (one: Series, at: number) => string;
  readonly goal: (one: Series, at: number) => string;
  readonly change: (value: number) => string;
  readonly ticks: (values: readonly number[]) => (value: number) => string;
  readonly tick: (at: number, withYear: boolean) => string;
  readonly year: (at: number) => string;
  readonly now: string;
  readonly on: (at: number) => string;
  readonly name: (one: Series) => string;
  readonly span: (news: News) => string;
  readonly missing: string;
}

export interface FrameAsked {
  readonly one: Series;
  readonly news: News | null;
  readonly times: Times;
  readonly chosen: Pick<
    FindingsOptions,
    "showWindow" | "showBefore" | "showLevel" | "showGoal" | "showGrid"
  >;
  readonly say: FrameSayer;
  readonly width: number;
  readonly height: number;
  /** Where what is written in the cell starts. */
  readonly inset: number;
  readonly widthOf: (text: string) => number;
}

export interface Written {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  /** What is of now is read first. */
  readonly strong: boolean;
  /** When the line gets to it, from 0 to 1. */
  readonly at: number;
}
export interface Dot {
  readonly x: number;
  readonly y: number;
  readonly at: number;
}
export interface GoalDot extends Dot {
  readonly met: boolean;
  readonly inWindow: boolean;
  readonly isNow: boolean;
}

export interface Frame {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  /** How wide the place of each time is. */
  readonly slot: number;
  readonly x: (at: number) => number;
  readonly y: (value: number) => number;
  readonly grid: readonly { readonly y: number; readonly text: string }[];
  readonly dates: readonly Written[];
  readonly window: { readonly from: number; readonly to: number } | null;
  /** The place of the figure that did not come. */
  readonly gone: { readonly from: number; readonly to: number } | null;
  readonly line: string;
  /** The same from where the window starts, and what is under it. */
  readonly inside: string;
  readonly area: string;
  readonly goal: string;
  readonly rival: string;
  readonly level: string;
  /** Steps that are heavier: those of now, and the one that got as far. */
  readonly steps: readonly {
    readonly path: string;
    readonly isNow: boolean;
    readonly at: number;
  }[];
  /** From what it is compared with to where it is, when that is not the one before. */
  readonly reach: string;
  readonly rings: readonly Dot[];
  readonly goals: readonly GoalDot[];
  readonly now: Dot | null;
  readonly labels: readonly Written[];
}

type Box = readonly [left: number, top: number, right: number, bottom: number];
type Spot = readonly [x: number, y: number, side: "start" | "middle" | "end"];

/** In pixels. */
const ABOVE = { said: 24, quiet: 12 } as const;
const DATES = 22;
/** From the base of a letter to the top of it, and what goes under it. */
const LETTER = { up: 11, down: 3 } as const;
const TICK_AIR = 12;
const DATE_ROOM = 64;
const AFTER_NOW = 10;
/** Every how many pixels the line is looked at. */
const TRACE = 4;
/** What it costs to go to the next place, or to be pushed away from it, beside covering a line. */
const LESS = 0.35;
/** Over how much of a line the goal may still be written, in those same steps. */
const GOAL_OVER = 7;
/** Narrower than this, the goal of each time would be a stain. */
const LEAST_SLOT = { goal: 7, step: 9 } as const;
/** A bit of air over and under the line. */
const AIR = { over: 0.13, under: 0.1 } as const;

const round = (value: number) => Math.round(value * 10) / 10;
const clamp = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));
const isKnown = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined;

/** Round figures between two, about as many as asked. */
export function ticksOf(from: number, to: number, count: number): readonly number[] {
  const rough = (to - from) / Math.max(1, count);
  if (!(rough > 0) || !Number.isFinite(rough)) return [];
  const power = 10 ** Math.floor(Math.log10(rough));
  const part = rough / power;
  const step = (part < 1.5 ? 1 : part < 3.5 ? 2 : part < 7.5 ? 5 : 10) * power;
  const first = Math.ceil(from / step - 1e-9);
  const last = Math.floor(to / step + 1e-9);
  return Array.from({ length: last - first + 1 }, (_, at) => (first + at) * step);
}

/** Every how many dates one is written, for them to fall where somebody would look for them. */
const ROUND_DATES: Readonly<Partial<Record<Times["step"], readonly number[]>>> = {
  month: [1, 2, 3, 6, 12, 24],
  quarter: [1, 2, 4, 8, 20],
  year: [1, 2, 5, 10, 20, 50],
  day: [1, 2, 7, 14, 28],
};

/** The number of a date among those of its kind: that way January and 2020 are written. */
function numberOf({ step, moments }: Times, at: number): number {
  const day = moments[at]?.from ?? "";
  const [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1];
  if (step === "year") return year;
  if (step === "month") return year * 12 + month;
  return step === "quarter" ? year * 4 + Math.floor(month / 3) : at;
}

export function frameOf(asked: FrameAsked): Frame {
  const { one, news, times, chosen, say, width, height, inset, widthOf } = asked;
  const { values, goals, changes, base, met } = one;
  const last = values.length - 1;
  const proof: Proof | null = news && proofOf(one, news);
  const rival = news?.kind === "first" ? (news.from ?? null) : null;
  const hasGoal = chosen.showGoal && goals.some(isKnown);

  const all = [values, hasGoal ? goals : [], rival?.values ?? []].flat().filter(isKnown);
  let [low, high] = [Math.min(...all), Math.max(...all)];
  if (low === high) {
    low -= Math.abs(low) * 0.1 || 1;
    high += Math.abs(high) * 0.1 || 1;
  }
  const size = high - low;
  // What never goes under zero starts at zero, and not under it.
  const floor = low >= 0 && low - size * AIR.under < 0 ? 0 : low - size * AIR.under;
  const ceiling = high + size * AIR.over;

  const steps = chosen.showGrid ? ticksOf(floor, ceiling, height < 150 ? 2 : 3) : [];
  const writeTick = say.ticks(steps);
  const tickTexts = steps.map(writeTick);
  const nowText = isKnown(values[last]) ? say.measured(one, last) : "";
  const left = chosen.showGrid
    ? inset + Math.ceil(Math.max(0, ...tickTexts.map(widthOf))) + TICK_AIR
    : inset;
  const right =
    width - (nowText === "" ? inset : Math.ceil(widthOf(nowText)) + AFTER_NOW + inset / 2);
  const top = chosen.showWindow ? ABOVE.said : ABOVE.quiet;
  const bottom = height - DATES;
  const slot = (right - left) / Math.max(1, last + 1);
  const x = (at: number) => left + slot * (at + 0.5);
  const y = (value: number) => bottom - ((value - floor) / (ceiling - floor || 1)) * (bottom - top);
  const placeOf = (at: number) => round(clamp((x(at) - left) / (right - left || 1), 0, 1));

  const pathOf = (of: readonly (number | null)[], from = 0) => {
    let path = "";
    let isOn = false;
    of.forEach((value, at) => {
      if (at < from) return;
      // What is not whole is not compared with what is: joined to it, it would look like a fall.
      if (at === last && times.chosen === "part") isOn = false;
      if (value !== null) path += `${isOn ? "L" : "M"}${round(x(at))} ${round(y(value))}`;
      isOn = value !== null;
    });
    return path;
  };

  const from = proof ? x(proof.start) : x(last);
  const to = Math.max(x(last), from + 2);
  const level = chosen.showLevel && proof?.level != null ? y(proof.level) : null;

  const taken: Box[] = [];
  const labels: Written[] = [];
  /** Where the lines go, to write over them as little as possible. */
  const trace = [
    ...(level === null
      ? []
      : Array.from(
          { length: Math.ceil((to - from) / TRACE) },
          (_, part) => [from + part * TRACE, level] as const,
        )),
    ...[values, hasGoal ? goals : []].flatMap((line) =>
      line.flatMap((value, at) => {
        if (value === null) return [];
        const next = line[at + 1] ?? value;
        // By how long it is drawn: a steep one covers as much as a flat one.
        const parts = Math.max(1, Math.ceil(Math.hypot(slot, y(next) - y(value)) / TRACE));
        return Array.from(
          { length: parts },
          (_, part) =>
            [x(at) + (slot * part) / parts, y(value + ((next - value) * part) / parts)] as const,
        );
      }),
    ),
  ];
  /** Where it covers the least; over the most it may, it is not written. */
  const put = (
    spots: readonly Spot[],
    text: string,
    strong: boolean,
    at: number,
    most = Number.POSITIVE_INFINITY,
  ) => {
    const wide = widthOf(text);
    let best: { readonly cost: number; readonly box: Box } | null = null;
    for (const [place, [spotX, spotY, side]] of spots.entries()) {
      const start = spotX - (side === "end" ? wide : side === "middle" ? wide / 2 : 0);
      const from = clamp(start, left, Math.max(left, width - wide - 6));
      const box: Box = [from - 2, spotY - LETTER.up, from + wide + 2, spotY + LETTER.down];
      const isOut = box[1] < top || box[3] > bottom + 1;
      const isOver = taken.some(
        (other) => box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1],
      );
      if (isOut || isOver) continue;
      const covered = trace.filter(
        ([lineX, lineY]) =>
          lineX > box[0] && lineX < box[2] && lineY > box[1] - 1 && lineY < box[3] + 1,
      ).length;
      const moved = Math.abs(from - start) / TRACE;
      const cost = covered + moved * LESS + place * LESS;
      if (!best || cost < best.cost) best = { cost, box };
    }
    if (!best || best.cost > most) return;
    taken.push(best.box);
    labels.push({
      x: round(best.box[0] + 2),
      y: round(best.box[3] - LETTER.down),
      text,
      strong,
      at,
    });
  };

  const isGone = proof?.gone === true;
  const hasWindow = chosen.showWindow && proof !== null && news !== null && !isGone;
  const span = hasWindow ? say.span(news) : "";
  if (span !== "") {
    const wide = widthOf(span);
    const fits = to - from > wide + 4;
    const at = fits ? from : Math.max(left, from - wide - 7);
    const line = fits ? top - 8 : top + 7;
    labels.push({ x: round(at), y: round(line), text: span, strong: true, at: 1 });
    taken.push([at - 2, line - LETTER.up, at + wide + 2, line + LETTER.down]);
  }
  const gone = isGone
    ? { from: round(x(last) - Math.max(8, slot / 2)), to: round(x(last) + Math.max(8, slot / 2)) }
    : null;
  if (gone) {
    const at = gone.from - 7 - widthOf(say.missing);
    labels.push({ x: round(at), y: top + LETTER.up, text: say.missing, strong: true, at: 1 });
    taken.push([at - 2, top, gone.from, top + LETTER.up + LETTER.down]);
  }

  // Where it is now is always written, beside it.
  const now = isKnown(values[last])
    ? { x: round(x(last)), y: round(y(values[last])), at: 1 }
    : null;
  if (now) {
    const at = now.x + AFTER_NOW;
    labels.push({ x: at, y: round(now.y + 4.5), text: nowText, strong: true, at: 1 });
    taken.push([now.x + 6, now.y - 9, width, now.y + 7]);
  }

  const near = base.every((before, at) => before === null || before === at - 1);
  const heavy: { path: string; isNow: boolean; at: number }[] = [];
  const rings: Dot[] = [];
  let reach = "";
  const pointAt = (at: number): Dot | null => {
    const value = values[at];
    return isKnown(value) ? { x: round(x(at)), y: round(y(value)), at: placeOf(at) } : null;
  };
  const stepAt = (at: number) => {
    const before = base[at];
    const [a, b] = [isKnown(before) ? pointAt(before) : null, pointAt(at)];
    return a && b ? ([a, b] as const) : null;
  };
  const stepLine = (at: number, isNow: boolean) => {
    const ends = stepAt(at);
    if (!ends) return;
    const [a, b] = ends;
    heavy.push({ path: `M${a.x} ${a.y}L${b.x} ${b.y}`, isNow, at: placeOf(at) });
  };
  const stepText = (at: number, text: string, strong: boolean) => {
    const ends = stepAt(at);
    if (!ends) return;
    const [a, b] = ends;
    const [midX, midY] = near ? [(a.x + b.x) / 2, (a.y + b.y) / 2] : [b.x, b.y];
    const [over, under] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    put(
      [
        [midX - 7, midY - 2, "end"],
        [midX + 7, midY + 12, "start"],
        [midX + 7, midY - 2, "start"],
        [midX - 7, midY + 12, "end"],
        [midX, over - 9, "middle"],
        [midX, under + 17, "middle"],
        [midX - 12, over - 4, "end"],
        [midX + 12, under + 12, "start"],
        [midX - 10, over - 9, "start"],
        [midX + 4, over - 9, "end"],
      ],
      text,
      strong,
      placeOf(at),
    );
  };

  const nowSteps = proof?.steps ?? [];
  for (const at of nowSteps) {
    const change = changes[at];
    if (!isKnown(change)) continue;
    if (near) {
      if (slot > LEAST_SLOT.step || at === last) stepLine(at, true);
    } else if (at === last) {
      const ends = stepAt(at);
      if (ends) {
        reach = `M${ends[0].x} ${ends[0].y}H${ends[1].x}V${ends[1].y}`;
        rings.push(ends[0]);
      }
    }
    const text = say.change(change);
    if (at === last || (near && slot >= widthOf(text) * 0.62)) stepText(at, text, true);
  }
  const other = chosen.showBefore ? (proof?.other ?? null) : null;
  if (other) {
    const point = pointAt(other.at);
    const change = changes[other.at];
    const when = say.on(other.at);
    if (other.is === "change" && isKnown(change)) {
      if (near) stepLine(other.at, false);
      else if (point) rings.push(point);
      stepText(other.at, `${say.change(change)} ${when}`, false);
    } else if (point) {
      rings.push(point);
      const isHigh = news?.kind === "highest";
      const [first, second] = isHigh ? [-9, 18] : [18, -9];
      put(
        [
          [point.x, point.y + first, "middle"],
          [point.x - 9, point.y + 4, "end"],
          [point.x + 9, point.y + 4, "start"],
          [point.x, point.y + second, "middle"],
          [point.x + 9, point.y + 18, "start"],
          [point.x + 9, point.y - 8, "start"],
          [point.x - 9, point.y + 18, "end"],
          [point.x - 9, point.y - 8, "end"],
        ],
        `${say.measured(one, other.at)} ${when}`,
        false,
        point.at,
      );
    }
  }
  if (hasGoal) {
    const first = goals.find(isKnown) ?? 0;
    const at = goals.findLastIndex(isKnown);
    const line = y(first);
    // Anywhere along it, and the further left the better.
    const ways = [0, 0.25, 0.5, 0.75].flatMap((part) => {
      const along = left + (right - left) * part;
      return [line - 5, line + 13].map((goalY): Spot => [along, goalY, "start"]);
    });
    // It is also said beside the drawing.
    put(ways, say.goal(one, at), false, 0, GOAL_OVER);
  }
  if (rival) {
    const at = rival.values.findLastIndex(isKnown);
    const middle = Math.round(last / 2);
    const end = y(rival.values[at] ?? 0);
    put(
      [
        [x(last) - 10, end + 15, "end"],
        [x(last) - 10, end - 7, "end"],
        [x(middle), y(rival.values[middle] ?? rival.values[at] ?? 0) - 8, "middle"],
      ],
      say.name(rival),
      false,
      1,
    );
  }

  const inside = values.flatMap((value, at) =>
    hasWindow && at >= proof.start && value !== null
      ? [{ x: round(x(at)), y: round(y(value)) }]
      : [],
  );
  const [firstIn, lastIn] = [inside[0], inside.at(-1)];
  return {
    width,
    height,
    left,
    right,
    top,
    bottom,
    slot,
    x,
    y,
    grid: steps.map((value, at) => ({ y: round(y(value)), text: tickTexts[at] ?? "" })),
    dates: datesOf(asked, { x, left, slot }),
    window: hasWindow ? { from: round(from), to: round(to) } : null,
    gone,
    line: pathOf(values),
    inside: proof && !isGone ? pathOf(values, proof.start) : "",
    area:
      firstIn && lastIn && inside.length > 1
        ? `M${firstIn.x} ${bottom}${inside.map((at) => `L${at.x} ${at.y}`).join("")}L${lastIn.x} ${bottom}Z`
        : "",
    goal: hasGoal ? pathOf(goals) : "",
    rival: rival ? pathOf(rival.values) : "",
    level: level === null ? "" : `M${round(from)} ${round(level)}H${round(to)}`,
    steps: heavy,
    reach,
    rings,
    goals:
      chosen.showGoal && proof?.goal
        ? values.flatMap((value, at) => {
            const isMet = met[at];
            const isNow = at === last;
            if (value === null || isMet == null || (slot < LEAST_SLOT.goal && !isNow)) return [];
            const inWindow = at >= proof.from;
            return [
              { x: round(x(at)), y: round(y(value)), at: placeOf(at), met: isMet, inWindow, isNow },
            ];
          })
        : [],
    now,
    labels,
  };
}

/** The dates that fit under it, each one where somebody would look for it, and always that of now. */
function datesOf(
  { times, say, width, height, widthOf }: FrameAsked,
  { x, left, slot }: Pick<Frame, "x" | "left" | "slot">,
): readonly Written[] {
  const last = times.moments.length - 1;
  const line = height - 6;
  const wide = widthOf(say.now);
  const nowX = clamp(x(last) - wide / 2, left, Math.max(left, width - wide - 4));
  const wanted = Math.max(1, Math.ceil(DATE_ROOM / slot));
  const every = ROUND_DATES[times.step]?.find((count) => count >= wanted) ?? wanted;
  const years = new Set(times.moments.map((_, at) => say.year(at)));
  // The year is said where it starts, and once if they are all of the same one.
  let year =
    years.size > 1 || times.step === "month" || times.step === "quarter" ? "" : say.year(0);
  let end = Number.NEGATIVE_INFINITY;
  const dates: Written[] = [];
  for (let at = 0; at < last; at += 1) {
    if (numberOf(times, at) % every !== 0) continue;
    const isNew = say.year(at) !== year;
    const text = say.tick(at, isNew);
    const size = widthOf(text);
    const from = Math.max(left, x(at) - size / 2);
    if (from < end + 8 || from + size > nowX - 8) continue;
    end = from + size;
    year = say.year(at);
    dates.push({ x: round(from), y: line, text, strong: false, at: round(at / Math.max(1, last)) });
  }
  return [...dates, { x: round(nowX), y: line, text: say.now, strong: true, at: 1 }];
}
