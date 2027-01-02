/**
 * How the scatter takes its room (ADR 0413). The drawing is what it is for: when the cell is not
 * tall enough, the table of the groups and the list give way first, each one down to what still
 * says something, and only then the drawing. Heights are those of classes, in the space unit.
 */
import { textScale } from "@mixto/core";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { type Head, headOf } from "./heads";
import type { Groups, ScatterOptions } from "./options";
import { quietOf, quietSaid } from "./quiet";
import type { Point, Reading } from "./read";
import { HEAD_ROW, LIST_PAD, ROW, TALL_HEAD, TALL_USUAL, TOUCH_ROW, USUAL_ROW } from "./rows";
import { cornerOf, type Sayer } from "./say";

/** Under this width the list goes under the drawing and everything is said with less. */
const SMALL = 520;
const MIDDLE = 860;
/** From here on the list goes beside the drawing: with less, each one would have half of nothing. */
const BESIDE = 640;
/** From here on there is room for which place each one has. */
const ROOMY = 1000;
/** Under the drawing, the two measures of each one fit from here. */
const BOTH_UNDER = 300;

/** How tall the drawing is when nobody says how much room there is, and the least it can be. */
const PLOTS = { small: 69, middle: 78, full: 84 } as const;
export const LEAST_PLOT = 44;
/** The names of the groups in a line. */
export const GROUP_LINE = { units: 9, row: "h-9" } as const;
/** What is left of the list when there is no room for it: how many more there are, to open it. */
export const LIST_LINE = { units: 9, row: "h-9" } as const;
const GROUP_ROW = ROW.units;
export const GROUPS_PAD = 1.5;
/** With a table this short it is better to read their names in a line. */
const LEAST_GROUPS = 3;
/** One of them, and how many more there are. */
const LEAST_ROWS = 2;
const MOST_ROWS = 5;

/** The widths the list can take, from the narrowest. */
const LIST_WIDTHS = [
  { units: 48, width: "w-48" },
  { units: 54, width: "w-54" },
  { units: 60, width: "w-60" },
  { units: 66, width: "w-66" },
  { units: 72, width: "w-72" },
  { units: 78, width: "w-78" },
  { units: 84, width: "w-84" },
  { units: 90, width: "w-90" },
  { units: 96, width: "w-96" },
  { units: 102, width: "w-102" },
  { units: 108, width: "w-108" },
  { units: 114, width: "w-114" },
  { units: 120, width: "w-120" },
  { units: 128, width: "w-128" },
  { units: 136, width: "w-136" },
] as const;
const WIDEST = LIST_WIDTHS[LIST_WIDTHS.length - 1] ?? LIST_WIDTHS[0];
/** Between the drawing and the list: where the band goes from one to the other. */
export const GUTTER = { units: 6, pad: "pl-6" } as const;
/** The list never has more than this part of the cell. */
const LIST_SHARE = 0.5;
/** Between a figure and the next, and what the name leaves free at its start. */
const FIGURE_AIR = 12;
const NAME_AIR = 10;
/** The dot of a color before a name, with its air. */
const SWATCH = 14;
const NAME_ROOM = { least: 104, middle: 150, full: 190 } as const;

/** A name of a row is written larger than a figure of the drawing, which is what is measured with. */
const BODY = textScale.body.size / textScale.caption.size;

export interface Columns {
  readonly both: boolean;
  readonly ranks: boolean;
  readonly gap: boolean;
}

export interface Layout {
  readonly size: "small" | "middle" | "full";
  /** The list is beside the drawing; if not, under it. */
  readonly aside: boolean;
  /** There is a list: somebody asked for it and there is room. */
  readonly listed: boolean;
  /** There is no room for it, and its line stays: without it nobody could get to the others. */
  readonly folded: boolean;
  readonly listWidth: (typeof LIST_WIDTHS)[number];
  readonly columns: Columns;
  /** How the name of a measure goes over its figures, in the list and in the table. */
  readonly headOf: (title: string) => Head;
  /** A name takes two lines. */
  readonly isLong: (point: Point) => boolean;
  readonly row: typeof ROW | typeof TOUCH_ROW;
  readonly head: typeof HEAD_ROW | typeof TALL_HEAD;
  readonly usual: typeof USUAL_ROW | typeof TALL_USUAL;
  /** How much the list has under the drawing, and what the groups take, in units. */
  readonly listRoom: number;
  readonly groups: Groups;
  /** How many lines of the table are for groups, with the one that says how many more there are. */
  readonly groupRows: number;
  readonly groupUnits: number;
  /** All the groups were asked for, and there was no room for them. */
  readonly grown: boolean;
  /** How tall the drawing is, in units. */
  readonly plot: number;
  /** How tall all of it has to be, in units: the cell grows if it is not. */
  readonly least: number;
}

const atLeast = (wanted: number, space: number) =>
  LIST_WIDTHS.find(({ units }) => units * space >= wanted) ?? WIDEST;

export function layoutOf({
  reading,
  chosen,
  say,
  loud,
  room: { width, inset, widthOf },
  space,
  height,
  open,
}: {
  reading: Reading;
  chosen: ScatterOptions;
  say: Sayer;
  loud: readonly Point[];
  room: Pick<PlotRoom, "width" | "inset" | "widthOf">;
  space: number;
  /** What the cell leaves for all of it, in pixels; `null`, nobody has measured it. */
  height: number | null;
  /** All the groups were asked for: they take the room they need, and the cell grows. */
  open: boolean;
}): Layout {
  const { kind, groups, points } = reading;
  const size = width < SMALL ? "small" : width < MIDDLE ? "middle" : "full";
  const asked = chosen.list !== "none" && points.length > 1;
  const aside = asked && chosen.list === "beside" && width >= BESIDE;
  const body = (text: string) => widthOf(text) * BODY;

  // How wide the list is: its longest name up to a point, and the figures that were asked for.
  const gap = kind === "follow";
  const seen = [...loud, ...points.slice(0, 40)];
  const widest = (write: (point: Point) => string) =>
    Math.max(0, ...seen.map((point) => body(write(point))));
  const headOfTitle = (title: string) => headOf(title, space, widthOf);
  const headed = (title: string, figures: number) =>
    Math.max(figures, headOfTitle(title).across) + FIGURE_AIR;
  const measures =
    headed(say.x.title, widest(say.x.bareOf)) + headed(say.y.title, widest(say.y.bareOf));
  const ranks = 2 * headed(say.t("place"), widthOf(say.t("ordinal", { place: points.length })));
  const gaps = gap
    ? headed(
        say.t("difference"),
        widest((point) => say.bareGap(point.gap ?? 0)),
      )
    : 0;
  const single = gap ? gaps : Math.max(widest(say.x.of), widest(say.y.of)) + FIGURE_AIR;
  const names = Math.max(
    ...(loud.length > 0 ? loud : points.slice(0, 20)).map(({ name }) => body(name)),
    0,
  );
  // What goes over the names: one of these is over those that go out, and it may need two lines.
  const over =
    kind === "corners" && chosen.star !== "none"
      ? [cornerOf(say.t, chosen, chosen.star)]
      : kind === "follow"
        ? [say.t("moreThanExpected"), say.t("lessThanExpected")]
        : [];
  const headRoom = Math.max(0, ...over.map((one) => Math.ceil(widthOf(one)) + SWATCH));
  const nameRoom = Math.max(
    NAME_ROOM.least,
    Math.min(names + 4, size === "full" ? NAME_ROOM.full : NAME_ROOM.middle),
    Math.min(headRoom, NAME_ROOM.full),
  );
  const around = NAME_AIR + inset + (aside ? GUTTER.units * space : 0);
  const canBoth = chosen.showBoth && (aside ? size === "full" : width > BOTH_UNDER);
  const ways: readonly (Columns & { readonly figures: number })[] = [
    ...(canBoth && chosen.showRanks && width >= ROOMY
      ? [{ both: true, ranks: true, gap, figures: measures + ranks + gaps }]
      : []),
    ...(canBoth ? [{ both: true, ranks: false, gap, figures: measures + gaps }] : []),
  ];
  const tight = { both: false, ranks: false, gap, figures: single };
  const most = aside ? width * LIST_SHARE : width;
  const way = ways.find(({ figures }) => NAME_ROOM.least + figures + around <= most) ?? tight;
  // Those that are usual are said in a line, which is read whole too.
  const { figure } = quietOf(reading, chosen, say);
  const quiet =
    body(quietSaid(reading, say, points.length)) + (figure === "" ? 0 : body(figure) + FIGURE_AIR);
  const needed = Math.max(nameRoom + way.figures, kind === "few" || kind === "none" ? 0 : quiet);
  const listWidth = atLeast(Math.min(needed + around, most), space);
  const left = (aside ? listWidth.units * space : width) - way.figures - around;

  const row = size === "small" ? TOUCH_ROW : ROW;
  const isHeadLong =
    (way.both && [say.x.title, say.y.title].some((one) => headOfTitle(one).width !== null)) ||
    over.some((one) => widthOf(one) + SWATCH > left);
  const head = isHeadLong ? TALL_HEAD : HEAD_ROW;
  const usual = kind === "center" && chosen.whose === "all" && way.both ? TALL_USUAL : USUAL_ROW;

  // What each one asks for, and what it gives.
  const plot = PLOTS[size];
  const canGroup = groups.length > 1 && chosen.groups !== "none";
  const listOf = (lines: number) =>
    LIST_PAD * 2 + head.units + HEAD_ROW.units + usual.units + lines * row.units;
  const tableOf = (lines: number) =>
    GROUPS_PAD * 2 + TALL_HEAD.units + (chosen.showAll ? GROUP_ROW : 0) + lines * GROUP_ROW;
  // The line over each one is one more pixel.
  const hairline = 1 / space;
  const leastGroups = Math.min(LEAST_GROUPS, groups.length);
  let as: Groups = canGroup ? chosen.groups : "none";
  let lines = asked && !aside ? Math.min(MOST_ROWS, points.length) : 0;
  let folded = false;
  let groupRows = groups.length;
  const listUnits = () => (lines > 0 ? listOf(lines) + hairline : folded ? LIST_LINE.units : 0);
  const groupUnits = () =>
    as === "table" ? tableOf(groupRows) + hairline : as === "row" ? GROUP_LINE.units : 0;
  const given = height === null ? Number.POSITIVE_INFINITY : height / space - plot;
  while (listUnits() + groupUnits() > given) {
    const shorter = as === "table" && groupRows > leastGroups;
    if (shorter && (lines <= LEAST_ROWS || tableOf(groupRows) >= listOf(lines))) groupRows -= 1;
    else if (lines > LEAST_ROWS) lines -= 1;
    else if (shorter) groupRows -= 1;
    else if (as === "table") {
      // Their names in a line leave room again for what the list had already given.
      as = "row";
      lines = asked && !aside ? Math.min(MOST_ROWS, points.length) : 0;
    } else if (lines > 0) {
      lines = 0;
      folded = true;
    } else break;
  }
  const listRoom = listUnits();
  const closed = groupUnits();
  const grown = open && as === "table" && groupRows < groups.length;
  // All of them, and the line that leaves them as they were.
  if (grown) groupRows = groups.length + 1;
  const taken = height === null ? plot + listRoom + closed : height / space;

  return {
    size,
    aside,
    listed: aside || lines > 0,
    folded,
    listWidth,
    columns: way,
    isLong: ({ name }) => body(name) > left,
    headOf: headOfTitle,
    row,
    head,
    usual,
    listRoom,
    groups: as,
    groupRows,
    groupUnits: groupUnits(),
    plot: taken - listRoom - closed,
    grown,
    least: grown
      ? taken + groupUnits() - closed
      : LEAST_PLOT + (canGroup ? GROUP_LINE.units : 0) + (folded ? LIST_LINE.units : 0),
  };
}
