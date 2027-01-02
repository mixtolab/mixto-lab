/**
 * The scatter options, read in the browser without Zod. The lists and limits are the same ones the
 * schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  MAX_WORD,
  option,
  SIDE_TONES,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { intOf, numberOf, textOf } from "@mixto/widgets-kit/parts";

/**
 * What is usual here, which is what tells apart what goes out of it: what one measure makes expect
 * of the other, where most of them are, the four parts two lines leave, or nothing.
 */
export const NORMALS = ["follow", "center", "corners", "none"] as const;
export type Normal = (typeof NORMALS)[number];

/** How what is expected goes: a line, a curve, or whichever follows them more closely. */
export const SHAPES = ["auto", "line", "curve"] as const;
export type Shape = (typeof SHAPES)[number];

/** Of whom it is: one for all of them, or each group its own. */
export const WHOSE = ["all", "group"] as const;
export type Whose = (typeof WHOSE)[number];

export const BANDS = ["narrow", "medium", "wide"] as const;
export type Band = (typeof BANDS)[number];

/** From how many points what is usual is said: with fewer, one more would move it. */
export const MIN_LEAST = 5;
export const MAX_LEAST = 500;

/** Where the line that splits an axis in two goes: the quadrants come from there. */
export const LINES = ["average", "median", "value", "none"] as const;
export type Line = (typeof LINES)[number];

/** The four quadrants, by their corner. */
export const QUADRANTS = ["topRight", "topLeft", "bottomLeft", "bottomRight"] as const;
export type Quadrant = (typeof QUADRANTS)[number];
/** The one that matters, if any. */
export const STARS = ["none", ...QUADRANTS] as const;
export type Star = (typeof STARS)[number];

export const QUADRANT_NAME_MAX = 30;

/** What is written beside a point that goes out of the usual. */
export const LABELS = ["both", "name", "none"] as const;
export type Labels = (typeof LABELS)[number];
export const MIN_LABELS = 1;
export const MAX_LABELS = 60;

/**
 * What can be said above the drawing: how many go out of the usual, the one that does the most,
 * whether the two measures go together, how much one moves with the other, the middle one of each
 * measure, and how many there are.
 */
export const FACTS = ["out", "most", "together", "slope", "typical", "count"] as const;
export type FactKey = (typeof FACTS)[number];
export const NEW_FACT: FactKey = "out";
/** There may be one more than once, with another name. */
export const MAX_FACTS = 8;
export interface FactChoice {
  readonly says: FactKey;
  /** Empty, as the scatter calls it in each language. */
  readonly name: string;
  /** Beside the figure: out of how many, or how far. */
  readonly detail: boolean;
}

/** Where the list of the points goes. Without room at its side it goes under the drawing. */
export const LISTS = ["beside", "under", "none"] as const;
export type ListPlace = (typeof LISTS)[number];

/** Whether each group has its own color. `auto`: while there are up to three. */
export const TINTS = ["auto", "always", "never"] as const;
export type Tint = (typeof TINTS)[number];

/** How the groups are said: a table with the figures of each one, a line with their names, or not. */
export const GROUPS = ["table", "row", "none"] as const;
export type Groups = (typeof GROUPS)[number];

/**
 * What is said of each group, in its order: how many there are, where each one of them falls, how
 * many go out of the usual, and the middle one of each measure and of the difference.
 */
export const GROUP_FIGURES = ["count", "strip", "out", "x", "y", "gap"] as const;
export type GroupFigure = (typeof GROUP_FIGURES)[number];
export const NEW_GROUP_FIGURE: GroupFigure = "count";
export interface GroupFigureChoice {
  readonly says: GroupFigure;
  readonly name: string;
}
export const GROUP_ORDERS = ["out", "count", "given"] as const;
export type GroupOrder = (typeof GROUP_ORDERS)[number];

/** How an axis goes: the same distance is the same amount, or the same number of times. */
export const SCALES = ["even", "times"] as const;
export type AxisScale = (typeof SCALES)[number];

/** What is so far that the others would end up together: at the edge with its figure, or in its place. */
export const FARS = ["edge", "stretch"] as const;
export type Far = (typeof FARS)[number];

export const SIZES = ["small", "medium", "large"] as const;
export type Size = (typeof SIZES)[number];

/** How many points are drawn at most: those that follow are not drawn, and it is said. */
export const MIN_POINTS = 10;
export const MAX_POINTS = 5000;
/** How many groups are told apart at most; those past it are gathered into «Otros». */
export const MIN_GROUPS = 2;
export const MAX_GROUPS = 12;

type Side = (typeof SIDE_TONES)[number];

export interface ScatterOptions {
  readonly normal: Normal;
  readonly shape: Shape;
  readonly whose: Whose;
  readonly band: Band;
  readonly least: number;
  readonly showLine: boolean;
  readonly normalColor: Side;
  readonly xLine: Line;
  readonly yLine: Line;
  /** Where the line with `value` goes. Without a number, that axis has no line. */
  readonly xValue: number | null;
  readonly yValue: number | null;
  /** The name of each quadrant; `null`: without name. */
  readonly topRight: string | null;
  readonly topLeft: string | null;
  readonly bottomLeft: string | null;
  readonly bottomRight: string | null;
  /** In each corner, how many points fall in it. */
  readonly showCounts: boolean;
  readonly star: Star;
  readonly starColor: Side;
  readonly labels: Labels;
  /** Of how many points the name is written, if there is room for it. */
  readonly maxLabels: number;
  /** A line from each one that goes out to what was expected of it. */
  readonly showStems: boolean;
  readonly overColor: Side;
  readonly underColor: Side;
  readonly facts: readonly FactChoice[];
  readonly list: ListPlace;
  /** In the list, the two measures of each one and not only how far it is. */
  readonly showBoth: boolean;
  readonly showRanks: boolean;
  readonly showSearch: boolean;
  /** What the points are called; empty, points. */
  readonly pointsName: string;
  readonly size: Size;
  readonly maxPoints: number;
  readonly tint: Tint;
  readonly groups: Groups;
  readonly groupFigures: readonly GroupFigureChoice[];
  readonly groupOrder: GroupOrder;
  /** Over the groups, all of them as one more. */
  readonly showAll: boolean;
  readonly maxGroups: number;
  /** What each measure is called; empty, as its column. */
  readonly xName: string;
  readonly yName: string;
  readonly xScale: AxisScale;
  readonly yScale: AxisScale;
  readonly far: Far;
  readonly showGrid: boolean;
  readonly xFormat: ValueForm["format"];
  readonly xDecimals: ValueForm["decimals"];
  readonly xAbbreviate: ValueForm["abbreviate"];
  readonly yFormat: ValueForm["format"];
  readonly yDecimals: ValueForm["decimals"];
  readonly yAbbreviate: ValueForm["abbreviate"];
  readonly showCard: boolean;
  /** In the card: the middle one of each measure, which place it has and what was expected of it. */
  readonly showUsual: boolean;
  readonly showPlace: boolean;
  readonly showExpected: boolean;
}

const said = (says: FactKey): FactChoice => ({ says, name: "", detail: true });
const told = (says: GroupFigure): GroupFigureChoice => ({ says, name: "" });

export const DEFAULT_OPTIONS: ScatterOptions = {
  normal: "follow",
  shape: "auto",
  whose: "all",
  band: "medium",
  // Measured: with 10 points the band comes out between 0.4 and 1.3 times as wide as it is; with 30,
  // between 0.7 and 1.2.
  least: 30,
  showLine: true,
  normalColor: "chart1",
  xLine: "average",
  yLine: "average",
  xValue: null,
  yValue: null,
  topRight: null,
  topLeft: null,
  bottomLeft: null,
  bottomRight: null,
  showCounts: true,
  star: "topRight",
  starColor: "chart3",
  labels: "both",
  maxLabels: 8,
  showStems: true,
  overColor: "chart3",
  underColor: "chart3",
  facts: [said("out"), said("most"), said("together")],
  list: "beside",
  showBoth: true,
  showRanks: true,
  showSearch: true,
  pointsName: "",
  size: "medium",
  maxPoints: MAX_POINTS,
  tint: "auto",
  groups: "table",
  groupFigures: GROUP_FIGURES.map(told),
  groupOrder: "out",
  showAll: true,
  maxGroups: MAX_GROUPS,
  xName: "",
  yName: "",
  xScale: "even",
  yScale: "even",
  far: "edge",
  showGrid: true,
  xFormat: DEFAULT_FORM.format,
  xDecimals: DEFAULT_FORM.decimals,
  xAbbreviate: DEFAULT_FORM.abbreviate,
  yFormat: DEFAULT_FORM.format,
  yDecimals: DEFAULT_FORM.decimals,
  yAbbreviate: DEFAULT_FORM.abbreviate,
  showCard: true,
  showUsual: true,
  showPlace: true,
  showExpected: true,
};

const wordOf = (given: unknown): string =>
  typeof given === "string" && given.length <= MAX_WORD ? given : "";

/** One that says something there is no figure for is left out, and not the whole list. */
function listOf<T extends string, One>(
  given: unknown,
  says: readonly T[],
  usual: T,
  most: number,
  from: readonly One[],
  one: (says: T, given: object) => One,
): readonly One[] {
  if (!Array.isArray(given)) return from;
  return given.slice(0, most).flatMap((item) => {
    if (item === null || typeof item !== "object") return [];
    const asked = option(item, "says") ?? usual;
    const found = says.find((known) => known === asked);
    return found === undefined ? [] : [one(found, item)];
  });
}

/** How the figures of one of the two measures are written. */
export const formOfAxis = (chosen: ScatterOptions, axis: "x" | "y"): ValueForm => ({
  format: chosen[`${axis}Format`],
  decimals: chosen[`${axis}Decimals`],
  abbreviate: chosen[`${axis}Abbreviate`],
});

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): ScatterOptions {
  const from = DEFAULT_OPTIONS;
  const read = (name: keyof ScatterOptions) => option(options, name);
  const name = (key: Quadrant) => textOf(read(key), QUADRANT_NAME_MAX);
  const sideOf = (key: "normalColor" | "starColor" | "overColor" | "underColor") =>
    choice(SIDE_TONES, read(key), from[key]);
  const form = (axis: "x" | "y") =>
    formOf({
      format: read(`${axis}Format`),
      decimals: read(`${axis}Decimals`),
      abbreviate: read(`${axis}Abbreviate`),
    });
  const [x, y] = [form("x"), form("y")];
  return {
    normal: choice(NORMALS, read("normal"), from.normal),
    shape: choice(SHAPES, read("shape"), from.shape),
    whose: choice(WHOSE, read("whose"), from.whose),
    band: choice(BANDS, read("band"), from.band),
    least: intOf(read("least"), MIN_LEAST, MAX_LEAST, from.least),
    showLine: flag(read("showLine"), from.showLine),
    normalColor: sideOf("normalColor"),
    xLine: choice(LINES, read("xLine"), from.xLine),
    yLine: choice(LINES, read("yLine"), from.yLine),
    xValue: numberOf(read("xValue")),
    yValue: numberOf(read("yValue")),
    topRight: name("topRight"),
    topLeft: name("topLeft"),
    bottomLeft: name("bottomLeft"),
    bottomRight: name("bottomRight"),
    showCounts: flag(read("showCounts"), from.showCounts),
    star: choice(STARS, read("star"), from.star),
    starColor: sideOf("starColor"),
    labels: choice(LABELS, read("labels"), from.labels),
    maxLabels: intOf(read("maxLabels"), MIN_LABELS, MAX_LABELS, from.maxLabels),
    showStems: flag(read("showStems"), from.showStems),
    overColor: sideOf("overColor"),
    underColor: sideOf("underColor"),
    facts: listOf(read("facts"), FACTS, NEW_FACT, MAX_FACTS, from.facts, (says, one) => ({
      says,
      name: wordOf(option(one, "name")),
      detail: flag(option(one, "detail"), true),
    })),
    list: choice(LISTS, read("list"), from.list),
    showBoth: flag(read("showBoth"), from.showBoth),
    showRanks: flag(read("showRanks"), from.showRanks),
    showSearch: flag(read("showSearch"), from.showSearch),
    pointsName: wordOf(read("pointsName")),
    size: choice(SIZES, read("size"), from.size),
    maxPoints: intOf(read("maxPoints"), MIN_POINTS, MAX_POINTS, from.maxPoints),
    tint: choice(TINTS, read("tint"), from.tint),
    groups: choice(GROUPS, read("groups"), from.groups),
    groupFigures: listOf(
      read("groupFigures"),
      GROUP_FIGURES,
      NEW_GROUP_FIGURE,
      GROUP_FIGURES.length,
      from.groupFigures,
      (says, one) => ({ says, name: wordOf(option(one, "name")) }),
    ),
    groupOrder: choice(GROUP_ORDERS, read("groupOrder"), from.groupOrder),
    showAll: flag(read("showAll"), from.showAll),
    maxGroups: intOf(read("maxGroups"), MIN_GROUPS, MAX_GROUPS, from.maxGroups),
    xName: wordOf(read("xName")),
    yName: wordOf(read("yName")),
    xScale: choice(SCALES, read("xScale"), from.xScale),
    yScale: choice(SCALES, read("yScale"), from.yScale),
    far: choice(FARS, read("far"), from.far),
    showGrid: flag(read("showGrid"), from.showGrid),
    xFormat: x.format,
    xDecimals: x.decimals,
    xAbbreviate: x.abbreviate,
    yFormat: y.format,
    yDecimals: y.decimals,
    yAbbreviate: y.abbreviate,
    showCard: flag(read("showCard"), from.showCard),
    showUsual: flag(read("showUsual"), from.showUsual),
    showPlace: flag(read("showPlace"), from.showPlace),
    showExpected: flag(read("showExpected"), from.showExpected),
  };
}
