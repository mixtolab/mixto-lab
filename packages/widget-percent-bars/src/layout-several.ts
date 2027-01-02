/**
 * How several bars take their room. Lying down, each one is a line with its name, its bar and its
 * figures: first go out the figures that can be spared, then the smallest parts and bars are gathered.
 * Standing, they are as many as there are, because dates are not gathered.
 */
import { needs, type Planned, planned, widthOf } from "@mixto/widgets-kit/parts/columns";
import { tellsApart } from "@mixto/widgets-kit/parts/lines";
import { type Arranged, arrange, type Part, type Reading } from "@mixto/widgets-kit/parts/reading";
import type { Room } from "@mixto/widgets-kit/parts/room";
import { HEAD, lowest, type RowSize, rowFor } from "@mixto/widgets-kit/parts/rows";
import type { Sayer } from "@mixto/widgets-kit/parts/say";
import { type Bar, type Crossing, cellOf, crossed } from "./crossing";
import { widthFor } from "./heights";
import { PAD } from "./inside";
import {
  type BarsOrder,
  type FigureKey,
  MAX_BARS,
  MAX_SERIES,
  type PercentBarsOptions,
} from "./options";
import type { BarsSayer } from "./say-several";
import type { Shaped } from "./shape";

/** In the space unit: before a bar, the least it is, and the most of the width that its name takes. */
export const BEFORE_BAR = 3;
const LEAST_BAR = 32;
/** What is left of it for two names to be told apart: a bar that nobody knows whose it is says less. */
const SPARED_BAR = 24;
const BAR_SHARE = 0.4;
const NAME_SHARE = 0.36;
/** In pixels, over the bars: between two names, and the mark of the one that goes first. */
export const BETWEEN_NAMES = 12;
export const NAME_MARK = 13;
const MOST_LINES = 2;
/** With room for fewer bars than these, all of them together do not take the place of one. */
const FEW_BARS = 4;
/** In pixels: between what is written in a bar and the end of its stretch. */
const CLEAR = 5;
/** In the space unit: under the names, and what a bar that stands takes at least. */
const UNDER_NAMES = 1.5;
const THIN_BAR = 1;
const NAMED_BAR = 11;
/** What goes out first when there is no room. */
const SPARED: readonly FigureKey[] = ["before", "percent", "change", "value", "whole"];
export const SORTED: readonly FigureKey[] = ["value", "whole", "points"];

export interface SeveralLayout {
  readonly upright: boolean;
  /** The parts that are drawn in each bar, and what the last one of them gathers. */
  readonly arranged: Arranged;
  readonly subject: string;
  readonly crossing: Crossing;
  readonly says: BarsSayer;
  /** All of them together have a bar: with little height, they are a figure in the title. */
  readonly withWhole: boolean;
  /**
   * Where the names of the parts go: in the head of the bars; from the edge of the cell, if they
   * need more; or in lines of their own over all of it.
   */
  readonly names: "head" | "wide" | "above" | null;
  /** Where the share of the first one goes: in its stretch or, if it does not fit, before the bar. */
  readonly share: "inside" | "beside" | null;
  readonly columns: readonly Planned<FigureKey>[];
  readonly long: number;
  readonly row: RowSize;
  /** The class that cuts the names, when they do not fit whole. */
  readonly nameBox: string | null;
  readonly scrolls: boolean;
}

export interface SeveralAsked {
  readonly shaped: Shaped;
  readonly reading: Reading;
  readonly chosen: PercentBarsOptions;
  readonly say: Sayer;
  readonly room: Room;
  readonly unit: number;
  /** The part a person put first by touching its name. */
  readonly first: string | null;
  readonly order: BarsOrder;
  readonly open: boolean;
  /** What a bar is called, to order them by it. */
  readonly nameOf: (bar: Bar) => string;
  readonly saysOf: (crossing: Crossing, subject: string, named: string) => BarsSayer;
}

/** Whether the bars are dates: they go standing, in their order. */
export const areDates = ({ cells }: Shaped): boolean => {
  const column = cells?.columns.find(({ name }) => name === cells.slots.within?.[0]);
  return column?.type === "date" || column?.type === "datetime";
};

/** In how many lines some names go, one beside another. */
function linesOf(names: readonly string[], width: number, { caption }: Room["letters"]): number {
  let [lines, at] = [1, NAME_MARK];
  for (const name of names) {
    const own = caption.widthOf(name) * 1.06;
    if (at > NAME_MARK && at + own > width) {
      lines += 1;
      at = NAME_MARK;
    }
    at += own + BETWEEN_NAMES;
  }
  return lines;
}

/** The parts with the one they are compared by among those that keep their name. */
function keeping(reading: Reading, limit: number, key: string | null): Reading {
  const at = reading.parts.findIndex((part) => part.key === key);
  const part = reading.parts[at];
  const last = Math.max(0, limit - 2);
  if (!part || at <= last) return reading;
  const others = reading.parts.filter((one) => one !== part);
  return { ...reading, parts: [...others.slice(0, last), part, ...others.slice(last)] };
}

export function layoutSeveral(asked: SeveralAsked): SeveralLayout {
  const { shaped, reading, chosen, say, room, unit, first, order, open, saysOf } = asked;
  const { width, height, inset, letters } = room;
  const dates = areDates(shaped);
  const upright = chosen.orientation === "auto" ? dates : chosen.orientation === "vertical";
  const text = width - 2 * inset;
  const row = lowest(chosen.rows);
  const rowHeight = row.units * unit;
  const given = chosen.subject.trim();
  const known = (key: string | null) => reading.parts.find((part) => part.key === key);
  const wanted =
    known(first) ?? reading.parts.find((part) => given !== "" && say.name(part) === given) ?? null;
  const way = order === "auto" ? (dates || upright ? "given" : "share") : order;

  const withParts = (limit: number) => {
    const arranged = arrange(keeping(reading, limit, wanted?.key ?? null), {
      limit,
      order: chosen.order,
      nameOf: say.name,
    });
    const shown = arranged.shown.filter(({ kind }) => kind !== "gone");
    const own: Arranged = { shown, hidden: arranged.hidden };
    const held = (part: Part | null | undefined) =>
      part && shown.some(({ key }) => key === part.key) ? part : undefined;
    const subject =
      held(wanted) ??
      (first === "rest" ? shown.find(({ key }) => key === "rest") : undefined) ??
      held(reading.parts[0]) ??
      shown[0];
    const key = subject?.key ?? "";
    const named = subject ? say.name(subject) : "";
    const crossing = (limit: number) =>
      crossed(shaped, reading, own, {
        limit,
        order: way,
        subject: key,
        nameOf: asked.nameOf,
      });
    return { arranged: own, subject: key, named, crossing, names: shown.map(say.name) };
  };
  const parts = Math.min(
    chosen.maxParts ?? MAX_SERIES,
    reading.parts.length + (reading.rest ? 1 : 0),
  );

  if (upright) return standing();
  return lying();

  function lying(): SeveralLayout {
    const attempt = (limit: number) => {
      const some = withParts(limit);
      const every = some.crossing(Number.POSITIVE_INFINITY);
      const says = saysOf(every, some.subject, some.named);
      const rows = [...(every.whole ? [every.whole] : []), ...every.bars];
      const told = rows.map((bar) => ({ bar, cell: cellOf(bar, some.subject) }));
      const longest = Math.max(0, ...rows.map((bar) => needs(says.name(bar), 1, letters.row)));
      const most = Math.max(NAME_SHARE * text, 16 * unit);
      // A name is cut for the bar to have its room, and never so much that two read the same.
      const spare = text / unit - BEFORE_BAR - SPARED_BAR;
      const isTold = (units: number) => tellsApart(rows.map(says.name), units * unit, letters.row);
      const box = longest > most ? widthFor(most / unit, spare, isTold) : null;
      const name = box ? box.units * unit : longest;
      const choices = planned(chosen.figures, told, says, letters, unit, SPARED, SORTED);
      const left = (columns: readonly Planned<FigureKey>[]) =>
        text - name - BEFORE_BAR * unit - widthOf(columns, unit);
      const least = Math.max(LEAST_BAR * unit, BAR_SHARE * text);
      const columns =
        [...choices, []].find((some) => left(some) >= least) ??
        ([] as readonly Planned<FigureKey>[]);
      const whole = Math.max(SPARED_BAR * unit, left(columns));
      const written = Math.max(
        0,
        ...told.map(({ cell }) => letters.small.widthOf(says.share(cell))),
      );
      const shares = told.flatMap(({ cell }) => (cell?.share ? [cell.share] : []));
      // All of them are written at the same place: what does not fit in one does not go in any.
      const fits = PAD + written + CLEAR <= Math.min(1, ...shares) * whole;
      const share = chosen.shares === "none" ? null : fits ? "inside" : "beside";
      const long = share === "beside" ? whole - written - BEFORE_BAR * unit : whole;
      const inHead = linesOf(some.names, long, letters);
      const over = linesOf(some.names, text, letters);
      const wide = linesOf(some.names, text - widthOf(columns, unit), letters);
      const where = inHead === 1 ? "head" : wide === 1 ? "wide" : "above";
      const names = chosen.showNames ? where : null;
      const lines = names === "above" ? over : 0;
      return { ...some, every, columns, long, share, names, lines, box } as const;
    };
    let found = attempt(parts);
    for (let limit = parts - 1; limit > 1 && chosen.maxParts === null; limit -= 1) {
      if (found.lines <= MOST_LINES) break;
      found = attempt(limit);
    }
    const isIn = found.names === "head" || found.names === "wide";
    const headed = isIn || found.columns.length > 0;
    const above = found.lines === 0 ? 0 : found.lines * letters.caption.line + UNDER_NAMES * unit;
    const free = height - above - (headed ? HEAD.units * unit : 0);
    const capacity = Math.max(1, Math.floor(free / rowHeight));
    const count = Math.min(found.every.bars.length, FEW_BARS);
    const withWhole = chosen.showWhole && found.every.whole !== null && (open || capacity > count);
    const fixed = withWhole ? 1 : 0;
    const limit = open
      ? Number.POSITIVE_INFINITY
      : Math.min(MAX_BARS, chosen.maxBars ?? Math.max(1, capacity - fixed));
    const crossing = found.crossing(limit);
    const rows = crossing.bars.length + fixed;
    return {
      upright: false,
      arranged: found.arranged,
      subject: found.subject,
      crossing,
      says: saysOf(crossing, found.subject, found.named),
      withWhole,
      names: found.names,
      share: found.share,
      columns: found.columns,
      long: found.long,
      row: rowFor(chosen.rows, rows, free, unit),
      nameBox: found.box?.box ?? null,
      scrolls: rows * rowHeight > free + 1,
    };
  }

  function standing(): SeveralLayout {
    let some = withParts(parts);
    const isLong = () => linesOf(some.names, text, letters) > MOST_LINES;
    for (let limit = parts - 1; limit > 1 && chosen.maxParts === null; limit -= 1) {
      if (!chosen.showNames || !isLong()) break;
      some = withParts(limit);
    }
    const lines = chosen.showNames ? linesOf(some.names, text, letters) : 0;
    const names = lines === 0 ? 0 : lines * letters.caption.line + UNDER_NAMES * unit;
    const most = Math.max(2, Math.floor(text / ((dates ? THIN_BAR : NAMED_BAR) * unit)));
    const crossing = some.crossing(chosen.maxBars ?? (dates ? most : Math.min(most, MAX_BARS)));
    return {
      upright: true,
      arranged: some.arranged,
      subject: some.subject,
      crossing,
      says: saysOf(crossing, some.subject, some.named),
      withWhole: false,
      names: chosen.showNames ? "above" : null,
      share: chosen.shares === "none" ? null : "inside",
      columns: [],
      long: Math.max(8 * unit, height - names),
      row,
      nameBox: null,
      scrolls: false,
    };
  }
}
