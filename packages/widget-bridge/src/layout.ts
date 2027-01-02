/**
 * How the way is laid out in the room there is: lying, one cause for each line, or standing when they
 * are dates and there is room for each one. What goes out first is what the drawing already says.
 */
import type { Planned } from "@mixto/widgets-kit/parts/columns";
import { needs, planned, widthOf } from "@mixto/widgets-kit/parts/columns";
import { inLines } from "@mixto/widgets-kit/parts/lines";
import type { Reading } from "@mixto/widgets-kit/parts/reading";
import type { Letter, Room } from "@mixto/widgets-kit/parts/room";
import { HEAD, lowest, type RowSize, rowFor } from "@mixto/widgets-kit/parts/rows";
import type { BridgeColumn, BridgeOptions } from "./options";
import {
  type Cause,
  type Gathered,
  type Inside,
  isDated,
  levelsOf,
  type Path,
  type Step,
} from "./path";
import { STRONGER } from "./place";
import type { BridgeSayer, Line } from "./say";
import { type Scale, scaleOf } from "./scale";

/** In pixels: the line under each row, and between a name and the drawing. */
export const RULE = 1;
const AFTER_NAME = 8;
/** What opens a line goes before its name: the same place in all of them. */
export const OPENER = 16;
/** A second line of a name, in the space unit. */
export const SECOND = 4.5;
/** What the names may take, from the least to the most; over that they go in two lines. */
const LEAST_NAME = 82;
const NAME_SHARE = 0.36;
const WORD_SHARE = 0.45;
/** What is left for the drawing, or a column goes out: the way itself, and a figure at each end. */
const LEAST_DRAWING = 130;
const LEAST_WAY = 90;
const DRAWING_SHARE = 0.36;
/** What a figure may take at each end of the drawing. */
const END_SHARE = 0.2;
const GATHERED_SHARE = 0.34;
/** With fewer lines than these for the causes, the scale leaves them its place. */
const FEWEST = 4;
/** What goes out first: what was before is said by the change, and how much it is now by the ends. */
const SPARED: readonly BridgeColumn[] = ["before", "part", "value", "percent"];

/** What one that stands takes at least, and how much of it is its block. */
const LEAST_STANDING = 30;
const NAMED_STANDING = 62;
/** A word of a name is not cut, up to this much: then some are gathered before that. */
const MOST_NAMED = 96;

export type Row =
  | { readonly kind: "start" }
  | { readonly kind: "step"; readonly step: Step; readonly open: boolean }
  | { readonly kind: "inside"; readonly of: Cause; readonly one: Inside }
  | { readonly kind: "fewer" }
  | { readonly kind: "end" };

export interface Lying {
  readonly kind: "lying";
  readonly rows: readonly Row[];
  /** A name in the lines it takes: one, or two. */
  readonly linesIn: (name: string) => readonly string[];
  readonly size: RowSize;
  readonly columns: readonly Planned<BridgeColumn>[];
  /** The line over them says the scale and what each column is. */
  readonly headed: boolean;
  readonly scrolls: boolean;
  /** Something can be opened: every name leaves its place before it. */
  readonly opens: boolean;
  /** What its names are of fits over them. */
  readonly titled: boolean;
  readonly long: number;
  readonly scale: Scale;
}

export interface Standing {
  readonly kind: "standing";
  readonly steps: readonly Step[];
  /** What each end takes, what each step does, and how thick its block is. */
  readonly end: number;
  readonly each: number;
  readonly thick: number;
  readonly names: readonly (readonly string[])[];
  readonly lines: number;
  /** Under each name, how much it is now; `null`, there is no room for them. */
  readonly figures: readonly string[] | null;
  /** What writes how much each one moved: round, if they only fit like that. */
  readonly moved: (delta: number) => string;
  /** Where the drawing ends and the names start. */
  readonly floor: number;
  readonly width: number;
  readonly height: number;
  /** From the floor up. */
  readonly scale: Scale;
}
export type Layout = Lying | Standing;

export interface Asked {
  readonly reading: Reading;
  readonly chosen: BridgeOptions;
  readonly say: BridgeSayer;
  /** The way with no more than so many lines; `null`, all of them. */
  readonly pathWith: (limit: number | null) => Path;
  readonly room: Room;
  /** In pixels. */
  readonly unit: number;
  /** What was gathered is seen, and which causes are open. */
  readonly open: boolean;
  readonly inside: ReadonlySet<string>;
}

const widest = (texts: readonly string[], letter: Letter): number =>
  Math.max(0, ...texts.map(letter.widthOf));

/**
 * What several add and what they take, the sides that are read as something: one that is written as zero
 * says nothing, and it is not drawn either. With neither of them, there is only what they come to.
 */
export function sidesOf(
  { up, down }: Pick<Gathered, "up" | "down">,
  { moved }: Pick<BridgeSayer, "moved">,
): { readonly up: string | null; readonly down: string | null } {
  const none = moved(0);
  const told = (delta: number) => (delta === 0 || moved(delta) === none ? null : moved(delta));
  return { up: told(up), down: told(down) };
}

/** What a step says of how much it moved: of several, what they add and what they take. */
export function figuresOf(step: Step | Inside, say: Pick<BridgeSayer, "moved">): string {
  if (!("kind" in step) || step.kind !== "gathered") return say.moved(step.delta);
  const { up, down } = sidesOf(step, say);
  return [up, down].filter((text) => text !== null).join("  ") || say.moved(0);
}

/** Of a cause with a single thing in it that has no name, seeing it says nothing else. */
const hasInside = ({ inside }: Cause): boolean =>
  inside.some(({ one }) => one !== null && one.name !== null);

/** Whether there is something to see in a step, with what was chosen. */
export const opensWith =
  ({ showInside }: Pick<BridgeOptions, "showInside">) =>
  (step: Step): boolean =>
    step.kind === "cause"
      ? showInside && hasInside(step)
      : step.kind === "gathered"
        ? step.opens
        : step.folded > 0;

/** The least a way asks for to be read, with its scale: both ends and a few causes. */
export const leastTall = (chosen: BridgeOptions, unit: number): number =>
  HEAD.units * unit + (2 + FEWEST) * (lowest(chosen.rows).units * unit + RULE);

export function layoutBridge(asked: Asked): Layout {
  return standingOf(asked) ?? lyingOf(asked);
}

/** How many lines there may be: as many as somebody said, or as many as fit. */
const mostOf = ({ maxSteps }: BridgeOptions, count: number) => Math.min(count, maxSteps ?? count);

function lyingOf(asked: Asked, leaves = false): Lying {
  const { reading, chosen, say, pathWith, room, unit, open, inside } = asked;
  const { width, height, inset, letters } = room;
  const all = pathWith(null);
  const text = width - 2 * inset;
  const gathers = chosen.gather && !isDated(reading);
  const causes = all.steps.filter((step) => step.kind === "cause");
  const canOpen = opensWith(chosen);
  const insideNames = chosen.showInside
    ? causes.flatMap((cause) => cause.inside.map(say.name))
    : [];
  const names = [
    ...(all.compares ? [say.start] : []),
    say.end,
    ...all.steps.map(say.name),
    ...insideNames,
  ];
  const low = lowest(chosen.rows);
  const ends = all.compares ? 2 : 1;
  const least = (low.units * unit + RULE) * (ends + Math.min(FEWEST, all.steps.length));
  const headed = height >= least + HEAD.units * unit;
  const opens = leaves || all.steps.some(canOpen);
  const before = opens ? OPENER : 0;

  // A name takes what it needs, up to a part of the cell: over that, it goes in two lines.
  const words = names.flatMap((name) => name.split(/\s+/));
  const most = Math.max(
    LEAST_NAME,
    Math.min(widest(words, letters.row), WORD_SHARE * text - before),
    NAME_SHARE * text - before,
  );
  const inRoom = Math.min(Math.ceil(widest(names, letters.row)), Math.floor(most));
  const linesIn = (name: string) => inLines(name, inRoom, letters.row);
  const nameWidth = Math.ceil(widest(names.flatMap(linesIn), letters.row));

  const lines: readonly Line[] = [...all.steps, ...causes.flatMap(({ inside: own }) => own)];
  const plans = planned<BridgeColumn, Line>(chosen.columns, lines, say, letters, unit, SPARED, []);
  const left = text - before - nameWidth - AFTER_NAME;
  const figure = letters.caption;
  const beside =
    widest(
      causes.map((step) => figuresOf(step, say)),
      figure,
    ) + 10;
  const enough = Math.max(LEAST_DRAWING, DRAWING_SHARE * text, LEAST_WAY + 2 * beside);
  const columns = plans.find((plan) => left - widthOf(plan, unit) >= enough) ?? [];
  const long = Math.max(1, left - widthOf(columns, unit));

  const tallOf = (size: RowSize, name: string) =>
    (size.units + (linesIn(name).length > 1 ? SECOND : 0)) * unit + RULE;
  const stepsTall = ({ steps }: Path, size: RowSize) =>
    steps.reduce((sum, step) => sum + tallOf(size, say.name(step)), 0);
  const endsTall = (size: RowSize) =>
    (all.compares ? tallOf(size, say.start) : 0) + tallOf(size, say.end) - RULE;
  const body = height - (headed ? HEAD.units * unit : 0);
  const fold = (): Path => {
    if (!gathers) return all;
    let limit = mostOf(chosen, all.steps.length);
    let found = limit < all.steps.length ? pathWith(limit) : all;
    while (limit > 2 && stepsTall(found, low) + endsTall(low) > body) {
      limit -= 1;
      found = pathWith(limit);
    }
    return found;
  };
  const folded = fold();
  const path = open ? all : folded;
  const isFolded = folded !== all;
  // What opens what was gathered needs its place too, and how many are gathered is only known here.
  if (!opens && folded.steps.some(canOpen)) return lyingOf(asked, true);

  const rows: readonly Row[] = [
    ...(path.compares ? [{ kind: "start" } as const] : []),
    ...path.steps.flatMap((step): readonly Row[] => {
      const isOpen = step.kind === "cause" && canOpen(step) && inside.has(step.key);
      return [
        { kind: "step", step, open: isOpen },
        ...(isOpen ? step.inside.map((one) => ({ kind: "inside", of: step, one }) as const) : []),
      ];
    }),
    ...(open && isFolded ? [{ kind: "fewer" } as const] : []),
    { kind: "end" },
  ];
  const nameOf = (row: Row): string =>
    row.kind === "start"
      ? say.start
      : row.kind === "end"
        ? say.end
        : row.kind === "step"
          ? say.name(row.step)
          : row.kind === "inside"
            ? say.name(row.one)
            : "";
  const second = rows.reduce((sum, row) => sum + (linesIn(nameOf(row)).length - 1) * SECOND, 0);
  const size = rowFor(
    chosen.rows,
    rows.length,
    body - second * unit - rows.length * RULE + RULE,
    unit,
  );
  const tall = rows.reduce((sum, row) => sum + tallOf(size, nameOf(row)), 0) - RULE;

  // The scale is that of the whole way, folded and open: opening a cause does not move the others.
  const levels = [...levelsOf(all), ...levelsOf(folded)];
  const own = Math.min(beside, END_SHARE * long);
  const scaleWith = (after: number) =>
    scaleOf(levels, { fromZero: chosen.fromZero, long, before: own, after });
  const scale = scaleWith(own);
  const gathered = folded.steps.find((step) => step.kind === "gathered");
  const wide = gathered ? figure.widthOf(figuresOf(gathered, say)) + 12 : 0;
  // Its two figures go beside it, and they are as long as two.
  const isTight =
    gathered !== undefined &&
    scale.at(gathered.from + gathered.up) + wide > long &&
    scale.at(Math.min(gathered.from, gathered.to)) < wide;
  return {
    kind: "lying",
    rows,
    linesIn,
    size,
    columns,
    headed: headed && (chosen.showScale || columns.length > 0),
    scrolls: tall > body + 1,
    opens,
    titled: letters.caption.widthOf(say.of.part) <= before + nameWidth,
    long,
    scale: isTight ? scaleWith(Math.min(wide, GATHERED_SHARE * long)) : scale,
  };
}

/** In pixels: between two names, and over and under what is written at the foot. */
const BETWEEN = 6;
const FOOT = 6;
/** What is left over the highest figure and under the lowest one. */
const AROUND = 18;
const MOST_THICK = 44;
const THICK_SHARE = 0.66;

function standingOf({ reading, chosen, say, pathWith, room, open }: Asked): Standing | null {
  const dated = isDated(reading);
  if (chosen.direction === "lying") return null;
  // What is inside a cause is only seen in lines.
  const nests = chosen.showInside && reading.arrived.inner.length > 0;
  if (chosen.direction === "auto" && (!dated || nests)) return null;
  const { width: whole, height, inset, letters } = room;
  const width = whole - 2 * inset;
  const all = pathWith(null);
  const { caption, small } = letters;
  const ends = [
    ...(all.compares ? [{ name: say.start, level: all.start }] : []),
    { name: say.end, level: all.end },
  ];
  const end = Math.ceil(
    Math.max(
      ...ends.map(({ level }) => small.widthOf(say.level(level.raw))),
      ...ends.map(({ name }) => needs(name, 2, caption)),
    ) +
      2 * BETWEEN,
  );
  const between = width - end * ends.length;
  const words = all.steps.flatMap((step) => say.name(step).split(/\s+/));
  const named = Math.min(MOST_NAMED, widest(words, caption) + BETWEEN + 1);
  const leastWith = (moved: BridgeSayer["moved"]) =>
    Math.max(
      dated ? LEAST_STANDING : Math.max(NAMED_STANDING, named),
      widest(
        all.steps.map((step) => figuresOf(step, { moved })),
        caption,
      ) *
        STRONGER +
        BETWEEN,
    );
  const fitting = (moved: BridgeSayer["moved"]) => Math.floor(between / leastWith(moved));
  // All of them in sight say more than one decimal of each.
  const isBrief = say.round !== null && fitting(say.moved) < all.steps.length;
  const told = isBrief && say.round ? say.round : say;
  const fits = fitting(told.moved);
  const most = mostOf(chosen, fits);
  const gathers = chosen.gather && !dated;
  // Opened, or without gathering, all of them have to fit: if not, they go lying, where there is room.
  if (all.steps.length > fits && (open || !gathers || fits < 2)) return null;
  const path = all.steps.length > most && gathers && !open ? pathWith(Math.max(2, most)) : all;
  const { steps } = path;
  if (steps.length === 0) return null;
  const each = between / steps.length;
  const names = steps.map((step) => inLines(say.name(step), each - BETWEEN, caption));
  const lines = Math.max(1, ...names.map((name) => name.length));
  const nows = chosen.columns.some(({ says }) => says === "value")
    ? [say.now, told.now].map((now) => steps.map(now))
    : [];
  const figures =
    nows.find((texts) => texts.some((text) => text !== "") && widest(texts, caption) + 2 <= each) ??
    null;
  const floor = height - FOOT - caption.line * (lines + (figures ? 1 : 0));
  if (floor < 3 * AROUND) return null;
  return {
    kind: "standing",
    steps,
    end,
    each,
    thick: Math.min(MOST_THICK, each * THICK_SHARE),
    names,
    lines,
    figures,
    moved: told.moved,
    floor,
    width,
    height,
    scale: scaleOf([...levelsOf(all), ...levelsOf(path)], {
      fromZero: chosen.fromZero,
      long: floor,
      before: AROUND,
      after: AROUND,
    }),
  };
}
