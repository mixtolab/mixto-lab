/**
 * The options of a chart describe data and layout. The style belongs to the layer: an option that
 * brings a color, a font or a font size is rejected on drawing it (ADR 0142). How values are
 * written, too: the option brings no functions or templates, it only says with `valueFormat` which
 * shape of the single function each axis, series or scale uses (ADR 0164).
 */
import {
  DATASET_COLUMN_MAX_DECIMALS,
  DATASET_COLUMN_UNIT_MAX_LENGTH,
  DATE_STYLES,
  DURATION_UNITS,
  TIME_STYLES,
  VALUE_FORMAT_KINDS,
} from "@mixto/core";
import { type BarPieces, drawPieces, inBarColumns, PIECE_KINDS } from "./bar-pieces";
import { barsLie } from "./bar-shape";
import { comparesOne, inColumns, type PlotColumns, readBeside } from "./columns";
import { AREA_STRENGTHS, type DeclaredTones, drawDeclared, LINE_WEIGHTS } from "./declared";
import { halosOf } from "./halo";
import { addedInView } from "./in-view";
import { marginsProblem } from "./margins";
import { isRow } from "./pick";
import { isReach, reached } from "./reach";
import { checkTimeAxes } from "./time-axis";
import { bindValues, type ChartValues } from "./value-format";

/** The series types the layer draws. `modules.ts` loads them and the drawing test walks them. */
export const CHART_SERIES_TYPES = [
  "line",
  "bar",
  "scatter",
  "pie",
  "funnel",
  "heatmap",
  "boxplot",
  "radar",
  "treemap",
  "sankey",
  "tree",
] as const;
export type ChartSeriesType = (typeof CHART_SERIES_TYPES)[number];

/** A chart option, with the shape of the library minus everything that is style. */
export type ChartOption = Readonly<Record<string, unknown>> & {
  readonly series: ReadonlyArray<Readonly<Record<string, unknown>> & { type: ChartSeriesType }>;
};

/** An option the layer does not draw. `path` says where what is too much is. */
export class ChartOptionError extends Error {
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(`chart option ${path}: ${reason}`);
    this.name = "ChartOptionError";
  }
}

/** By the shape of the name: everything the library uses for colors, fonts and their sizes. */
const STYLE_KEY = /color|colour|style|font|shadow/i;
const STYLE_KEYS = new Set([
  "rich",
  "fill",
  "stroke",
  "inRange",
  "outOfRange",
  "darkMode",
  "extraCssText",
  "renderMode",
  "className",
]);
/** Other ways of delivering whole options, which would skip what the layer fixes. */
const ROOT_KEYS = new Set(["baseOption", "media", "options", "timeline", "useUTC"]);
/**
 * Everything that in the library decides how a value is written: `formatter`, `valueFormatter`,
 * `labelFormatter`, `pageFormatter`, `itemNameFormatter` and their decimals (`precision`,
 * `labelPrecision`, `percentPrecision`). It does not matter whether it is a function or a text
 * template.
 */
const FORMATTING_KEY = /formatter|precision/i;
/** The only places where an option declares a shape. */
const DECLARATION = /^(?:(?:xAxis|yAxis|visualMap)(?:\[\d+\])?|series\[\d+\])\.valueFormat$/;
/** Which color of the palette a series takes, from 0 (ADR 0329). It is a place, never a color. */
const PALETTE_PLACE = /^series\[\d+\]\.palettePlace$/;
/** What a series declares with a yes or a no, and `declared.ts` draws (ADR 0194). */
const FLAG =
  /^series\[\d+\]\.(?:projected|compared|unseen|muted|goalLine|bySign|lastValue|dashed|everyPoint|stems|halo|spacer|shareStack|markArea\.filled)$/;
const FLAG_KEYS = new Set([
  "projected",
  "compared",
  "unseen",
  "muted",
  "goalLine",
  "bySign",
  "lastValue",
  "dashed",
  "everyPoint",
  "stems",
  "halo",
  "spacer",
  "shareStack",
  "filled",
]);
/** Which colors a bar takes by its side of zero (ADR 0336): going up may be good or bad. */
const UP_IS = ["good", "bad"] as const;
const UP_IS_PATH = /^series\[\d+\]\.upIs$/;
/**
 * The category that gathers the ones that are not drawn one by one («Others»), by its place on the
 * axis, and how it is drawn: in gray or like the others.
 */
export const REST_DRAWN = ["muted", "bar"] as const;
export type RestDrawn = (typeof REST_DRAWN)[number];
const REST_PATH = /^[xy]Axis\.rest$/;
const REACH_PATH = /^[xy]Axis(?:\[\d+\])?\.reach$/;
/**
 * What the label of each mark of a series says (ADR 0204): its value, its share of the whole or
 * only its name. It is the only declaration that is not a yes or a no: they are three different
 * things. The same declaration holds for every module that accepts it; each one says of which whole
 * a mark is part (`LABEL_SHOWS_BY_TYPE`).
 */
export const LABEL_SHOWS = ["value", "share", "name"] as const;
export type LabelShows = (typeof LABEL_SHOWS)[number];
const LABEL_SHOWS_PATH = /^series\[\d+\]\.labelShows$/;
const WHOLE_VALUE_PATH = /^series\[\d+\]\.wholeValue$/;
/**
 * What each module accepts. A rectangle is part of the root of the tree; a segment of a stacked
 * bar, of its stack in that category (that is why it asks for `stack`). A bar has no name other
 * than its category, which is already on the axis: it does not say only the name.
 */
const LABEL_SHOWS_BY_TYPE: Partial<Record<ChartSeriesType, readonly LabelShows[]>> = {
  treemap: LABEL_SHOWS,
  bar: ["value", "share"],
};
/**
 * Where the fixed value of a reference line or an annotation (`xAxis`, `yAxis`) comes from: a
 * person put it (`entered`) or it came from a calculation of the widget, like an average
 * (`computed`). The layer cannot know it by looking at the number, and on that depends how it
 * writes it (`value-format.ts`): what was put, as the person put it; what was calculated, like the
 * pointer. A mark the library calculates (`type: "average"`) does not declare it: it is a
 * calculation.
 */
export const MARK_VALUE_IS = ["entered", "computed"] as const;
export type MarkValueIs = (typeof MARK_VALUE_IS)[number];
const MARK_VALUE_IS_PATH = /^series\[\d+\]\.(?:markLine|markPoint)\.data\[\d+\]\.valueIs$/;
/** What bars are measured against (`bar-pieces.ts`). */
const PIECES_PATH = /^series\[\d+\]\.pieces$/;
const PIECES_KEYS = new Set([
  "against",
  "kind",
  "place",
  "bad",
  "full",
  "strength",
  "quietUnder",
  "open",
]);
const STRENGTHS = ["soft", "part", "behind"] as const;

function checkPieces(value: unknown, path: string): void {
  if (!isRecord(value)) throw new ChartOptionError(path, "says what its bars are measured against");
  for (const key of Object.keys(value)) {
    if (!PIECES_KEYS.has(key)) throw new ChartOptionError(`${path}.${key}`, "is not of a bar");
  }
  const { against, kind, place, bad, full, strength, quietUnder, open } = value as Record<
    keyof BarPieces,
    unknown
  >;
  const places = (given: unknown) => Array.isArray(given) && given.every(isRow);
  const amounts = (given: unknown) =>
    Array.isArray(given) && given.every((one) => one === null || Number.isFinite(one));
  const wrong =
    (against !== undefined && !amounts(against) && "against") ||
    (kind !== undefined && !among(PIECE_KINDS, kind) && "kind") ||
    (place !== undefined && !isRow(place) && "place") ||
    (full !== undefined && full !== true && !places(full) && "full") ||
    (bad !== undefined && typeof bad !== "boolean" && "bad") ||
    (strength !== undefined && !among(STRENGTHS, strength) && "strength") ||
    (quietUnder !== undefined && typeof quietUnder !== "boolean" && "quietUnder") ||
    (open !== undefined && !places(open) && "open");
  if (wrong) throw new ChartOptionError(`${path}.${wrong}`, "cannot be read");
}

/** What a line chooses from a closed list of the layer (ADR 0339). */
const LINE_CHOICE = /^series\[\d+\]\.(?:weight|areaStrength)$/;
const LINE_CHOICES: Readonly<Record<string, readonly string[]>> = {
  weight: Object.keys(LINE_WEIGHTS),
  areaStrength: Object.keys(AREA_STRENGTHS),
};
/** The name a line says on its first stretch, in a plot with columns (`columns.ts`). */
const LEAD_NAME_PATH = /^series\[\d+\]\.leadName$/;
/**
 * The row of a piece of data (`pick.ts`, ADR 0205): it goes on a data item of a series, also on a
 * node, a flow or a child of a tree.
 */
const ROW = /^series\[\d+\]\.(?:data|nodes|links|edges)(?:\[\d+\](?:\.children)?)*\[\d+\]\.row$/;
/** `colorBy` says how the palette is handed out (by series or by data item); it is not a color. */
const ALLOWED = new Set(["colorBy"]);
/** An option is a short tree: deeper than this is an object that contains itself. */
const MAX_DEPTH = 24;
const NUMBER_KEYS = ["kind", "decimals", "compact"];

/** The keys of each shape that may be left out. */
const OPTIONAL_KEYS: Partial<Record<(typeof VALUE_FORMAT_KINDS)[number], readonly string[]>> = {
  number: ["signed", "short", "unit", "grouping"],
  percent: ["signed", "short"],
  currency: ["signed", "currency"],
};

/** The keys of each shape that always go. */
const SHAPE_KEYS: Record<(typeof VALUE_FORMAT_KINDS)[number], readonly string[]> = {
  number: NUMBER_KEYS,
  percent: NUMBER_KEYS,
  currency: NUMBER_KEYS,
  bytes: ["kind"],
  date: ["kind", "dateStyle"],
  datetime: ["kind", "dateStyle", "timeStyle"],
  time: ["kind", "timeStyle"],
  duration: ["kind", "unit"],
};

const among = (list: readonly string[], value: unknown) =>
  typeof value === "string" && list.includes(value);

const SHAPE_VALUES: Record<string, (value: unknown) => boolean> = {
  kind: (value) => among(VALUE_FORMAT_KINDS, value),
  decimals: (value) =>
    value === null ||
    (Number.isInteger(value) &&
      (value as number) >= 0 &&
      (value as number) <= DATASET_COLUMN_MAX_DECIMALS),
  compact: (value) => typeof value === "boolean",
  signed: (value) => value === undefined || typeof value === "boolean",
  short: (value) => value === undefined || typeof value === "boolean",
  dateStyle: (value) => among(DATE_STYLES, value),
  timeStyle: (value) => among(TIME_STYLES, value),
  unit: (value) => among(DURATION_UNITS, value),
  currency: (value) => value === undefined || isCurrencyCode(value),
  grouping: (value) => value === undefined || typeof value === "boolean",
};

const isCurrencyCode = (value: unknown) => typeof value === "string" && /^[A-Z]{3}$/.test(value);

/** The unit of a number is text of whoever edits the dataset; that of a duration, from a list. */
const isUnitText = (value: unknown) =>
  value === undefined ||
  (typeof value === "string" && value !== "" && value.length <= DATASET_COLUMN_UNIT_MAX_LENGTH);

/** A whole shape and without extra keys: through it nothing can be slipped into the library. */
function checkShape(shape: unknown, path: string): void {
  if (!isRecord(shape) || !among(VALUE_FORMAT_KINDS, shape.kind)) {
    throw new ChartOptionError(path, "is not a value format");
  }
  const keys = SHAPE_KEYS[shape.kind as keyof typeof SHAPE_KEYS];
  const optional = OPTIONAL_KEYS[shape.kind as keyof typeof SHAPE_KEYS] ?? [];
  for (const key of Object.keys(shape)) {
    if (!keys.includes(key) && !optional.includes(key)) {
      throw new ChartOptionError(`${path}.${key}`, "is not part of this value format");
    }
  }
  for (const key of [...keys, ...optional]) {
    const valid = key === "unit" && shape.kind === "number" ? isUnitText : SHAPE_VALUES[key];
    if (!valid?.(shape[key])) {
      throw new ChartOptionError(`${path}.${key}`, "is not a valid value");
    }
  }
  if (shape.kind === "datetime" && shape.dateStyle === "weekday") {
    throw new ChartOptionError(`${path}.dateStyle`, "a weekday format has no time");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Places where the keys are names the data brings and not library options: the rows of a dataset,
 * with the source's columns, and the legend selection, with the series names. They are not looked
 * at there.
 */
const DATA_KEYED = /^(dataset(\[\d+\])?\.source|legend(\[\d+\])?\.selected)$/;

/**
 * The keys that choose the figure of a mark: `symbol` (also that of a reference line, which goes as
 * a list, one end for each side), `itemSymbol` and `icon` (legend, pointer handle).
 */
const SYMBOL_KEY = /(?:symbol|icon)$/i;
/** The positions of a reference line's label that fall outside the grid. */
const OUTSIDE_LINE = new Set(["start", "end"]);

/**
 * A figure is the name of one of the library's or a path (`path://`), and it is painted with the
 * theme. A hollow one carries a fixed fill of the library, an image (`image://`) brings its own
 * colors, and a function could return either of the two (review, ADR 0194).
 */
function checkSymbol(value: unknown, path: string): void {
  const shapes = Array.isArray(value) ? value : [value];
  for (const shape of shapes) {
    if (typeof shape === "function") {
      throw new ChartOptionError(path, "a symbol is named with text");
    }
    // A yes or a no (`showSymbol`) chooses no figure.
    if (typeof shape !== "string") continue;
    if (shape.startsWith("empty")) {
      throw new ChartOptionError(path, "hollow symbols have a fixed fill");
    }
    if (/^image:\/\//i.test(shape)) {
      throw new ChartOptionError(path, "an image symbol brings its own colors");
    }
  }
}

function walk(value: unknown, path: string, depth: number): void {
  if (depth > MAX_DEPTH) throw new ChartOptionError(path, "too deep");
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) walk(item, `${path}[${index}]`, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    const here = path === "" ? key : `${path}.${key}`;
    if (DATA_KEYED.test(here)) continue;
    if (key === "valueFormat") {
      if (!DECLARATION.test(here)) {
        throw new ChartOptionError(here, "goes on an axis, a series or a visual map");
      }
      checkShape(inner, here);
      continue;
    }
    // The click picks the category the tooltip placed (`pick.ts`): the tooltip has to follow the
    // cursor and the click, and the layer fixes that.
    if (key === "triggerOn") {
      throw new ChartOptionError(here, "the layer opens the tooltip on move and on click");
    }
    if (key === "row") {
      if (!ROW.test(here)) throw new ChartOptionError(here, "a row goes on a data point");
      if (!isRow(inner)) throw new ChartOptionError(here, "is a row index from zero");
      continue;
    }
    if (FLAG_KEYS.has(key)) {
      if (!FLAG.test(here)) {
        throw new ChartOptionError(
          here,
          "goes on a series (projected, compared, muted, goalLine, bySign, lastValue, dashed, everyPoint, stems, halo, spacer, shareStack) or on its markArea",
        );
      }
      if (typeof inner !== "boolean") throw new ChartOptionError(here, "is true or false");
      continue;
    }
    if (key === "upIs") {
      if (!UP_IS_PATH.test(here)) throw new ChartOptionError(here, "goes on a series");
      if (!among(UP_IS, inner)) throw new ChartOptionError(here, `is one of ${UP_IS.join(", ")}`);
      continue;
    }
    if (key === "rest") {
      if (!REST_PATH.test(here)) throw new ChartOptionError(here, "goes on a category axis");
      if (!isRecord(inner) || !isRow(inner.at) || !among(REST_DRAWN, inner.drawn)) {
        throw new ChartOptionError(here, `is a place (at) and one of ${REST_DRAWN.join(", ")}`);
      }
      continue;
    }
    if (key === "reach") {
      if (!REACH_PATH.test(here)) throw new ChartOptionError(here, "goes on a value axis");
      if (!isReach(inner)) throw new ChartOptionError(here, "is up to where it goes (from, to)");
      continue;
    }
    if (key === "pieces") {
      if (!PIECES_PATH.test(here)) throw new ChartOptionError(here, "goes on a series");
      checkPieces(inner, here);
      continue;
    }
    if (key === "leadName") {
      if (!LEAD_NAME_PATH.test(here)) throw new ChartOptionError(here, "goes on a series");
      if (typeof inner !== "string") throw new ChartOptionError(here, "is a text");
      continue;
    }
    const choices = Object.hasOwn(LINE_CHOICES, key) ? LINE_CHOICES[key] : undefined;
    if (choices) {
      if (!LINE_CHOICE.test(here)) throw new ChartOptionError(here, "goes on a series");
      if (!among(choices, inner)) {
        throw new ChartOptionError(here, `is one of ${choices.join(", ")}`);
      }
      continue;
    }
    if (key === "palettePlace") {
      if (!PALETTE_PLACE.test(here)) throw new ChartOptionError(here, "goes on a series");
      if (!isRow(inner)) throw new ChartOptionError(here, "is a place of the palette, from zero");
      continue;
    }
    if (key === "valueIs") {
      if (!MARK_VALUE_IS_PATH.test(here)) {
        throw new ChartOptionError(here, "goes on a reference line or an annotation");
      }
      if (!among(MARK_VALUE_IS, inner)) {
        throw new ChartOptionError(here, `is one of ${MARK_VALUE_IS.join(", ")}`);
      }
      continue;
    }
    if (key === "labelShows") {
      if (!LABEL_SHOWS_PATH.test(here)) throw new ChartOptionError(here, "goes on a series");
      if (!among(LABEL_SHOWS, inner)) {
        throw new ChartOptionError(here, `is one of ${LABEL_SHOWS.join(", ")}`);
      }
      continue;
    }
    if (key === "wholeValue") {
      if (!WHOLE_VALUE_PATH.test(here)) throw new ChartOptionError(here, "goes on a series");
      if (inner !== null && !Number.isFinite(inner)) {
        throw new ChartOptionError(here, "is a number, or null if it is not known");
      }
      continue;
    }
    if (FORMATTING_KEY.test(key)) {
      throw new ChartOptionError(here, "values are written by the layer: declare a valueFormat");
    }
    // `areaStyle: {}` is how the library asks to fill under a line; empty styles nothing.
    if (key === "areaStyle" && isRecord(inner) && Object.keys(inner).length === 0) continue;
    if (!ALLOWED.has(key) && (STYLE_KEY.test(key) || STYLE_KEYS.has(key))) {
      throw new ChartOptionError(here, "colors, fonts and text sizes come from the theme");
    }
    // Outside the grid nobody keeps room for the label of a reference line: the edge of the canvas
    // cuts it. It goes inside (`style.ts`), and an option cannot take it out.
    if (key === "position" && OUTSIDE_LINE.has(String(inner)) && /(^|\.)markLine\./.test(here)) {
      throw new ChartOptionError(here, "a reference line label goes inside the plot");
    }
    // The figure is checked and, like any other key, also what hangs from it.
    if (SYMBOL_KEY.test(key)) checkSymbol(inner, here);
    walk(inner, here, depth + 1);
  }
}

/** Throws `ChartOptionError` if the option brings something the layer does not draw. */
export function checkChartOption(option: ChartOption): void {
  for (const key of Object.keys(option)) {
    if (ROOT_KEYS.has(key)) throw new ChartOptionError(key, "is not supported");
  }
  if (option.tooltip !== undefined && !isRecord(option.tooltip)) {
    throw new ChartOptionError("tooltip", "must be an object");
  }
  const known: readonly string[] = CHART_SERIES_TYPES;
  for (const [index, series] of option.series.entries()) {
    if (!known.includes(series.type)) {
      throw new ChartOptionError(`series[${index}].type`, `unknown type ${String(series.type)}`);
    }
  }
  walk(option, "", 0);
  for (const [index, series] of option.series.entries()) checkDeclared(series, `series[${index}]`);
  checkStacks(option);
  checkTimeAxes(option);
  checkColumns(option);
  checkMargins(option);
}

type Series = ChartOption["series"][number];

/** A data item that can be shared out: a number that is not negative, or a missing one. */
const partable = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "-" ||
  (typeof value === "number" && Number.isFinite(value) && value >= 0);

/** The nodes of a tree whose value cannot be shared out, with their path. */
function unpartableNode(nodes: unknown, path: string): string | null {
  if (!Array.isArray(nodes)) return null;
  for (const [index, node] of nodes.entries()) {
    const here = `${path}[${index}]`;
    const value: unknown = isRecord(node) ? node.value : node;
    const first: unknown = Array.isArray(value) ? value[0] : value;
    if (!partable(first)) return `${here}.value`;
    const below = isRecord(node) ? unpartableNode(node.children, `${here}.children`) : null;
    if (below) return below;
  }
  return null;
}

/**
 * The label says what the module accepts. With the share, each data item has to be able to be part
 * of a whole: a number that is not negative. A text ("60") would leave the whole without a count
 * and no mark would say its share, without notice.
 */
function checkLabelShows(series: Series, path: string): void {
  const says = series.labelShows;
  if (series.wholeValue !== undefined) {
    if (series.type !== "treemap") {
      throw new ChartOptionError(`${path}.wholeValue`, "goes on a treemap");
    }
    if (says === "share") {
      throw new ChartOptionError(`${path}.labelShows`, "there is no share of what is not a sum");
    }
  }
  if (says === undefined) return;
  const accepted = LABEL_SHOWS_BY_TYPE[series.type];
  if (!accepted || !among(accepted, says)) {
    throw new ChartOptionError(
      `${path}.labelShows`,
      `a ${series.type} label cannot show ${String(says)}`,
    );
  }
  if (says !== "share") return;
  if (series.type === "bar" && (typeof series.stack !== "string" || series.stack === "")) {
    throw new ChartOptionError(`${path}.labelShows`, "a bar is a share of its stack: it needs one");
  }
  if (series.type === "treemap") {
    const bad = unpartableNode(series.data, `${path}.data`);
    if (bad) throw new ChartOptionError(bad, "a share is of a number that is not negative");
  }
  // The segments of a bar are checked by `checkStacks`, with its whole stack.
}

/**
 * Each fixed value of a line or an annotation says where it comes from (`valueIs`), and a mark the
 * library calculates does not say otherwise: it already is a calculation. What is not a fixed value
 * (a point in `coord`) does not either: its label does not write a value (ADR 0194, point 4).
 */
function checkMarkValues(series: Series, path: string): void {
  for (const kind of ["markLine", "markPoint"] as const) {
    const items: unknown = isRecord(series[kind]) ? series[kind].data : undefined;
    if (!Array.isArray(items)) continue;
    for (const [at, item] of items.entries()) {
      if (!isRecord(item)) continue;
      const here = `${path}.${kind}.data[${at}]`;
      if (item.type !== undefined) {
        if (item.valueIs !== undefined) {
          throw new ChartOptionError(`${here}.valueIs`, "the library computes this mark");
        }
        continue;
      }
      const fixed = item.xAxis !== undefined || item.yAxis !== undefined;
      // A point in `coord` goes over a data item and its label does not write the value: there is
      // nothing to declare.
      if (!fixed && item.valueIs !== undefined) {
        throw new ChartOptionError(
          `${here}.valueIs`,
          "only a fixed value (xAxis, yAxis) says this",
        );
      }
      if (fixed && item.valueIs === undefined) {
        throw new ChartOptionError(
          `${here}.valueIs`,
          "a fixed value says whether it was entered or computed",
        );
      }
    }
  }
}

/** A mark the library calculates (`type: "average"`) over the data of a series. */
function computedMark(series: Series): string | null {
  for (const kind of ["markLine", "markPoint"] as const) {
    const items: unknown = isRecord(series[kind]) ? series[kind].data : undefined;
    if (!Array.isArray(items)) continue;
    for (const [at, item] of items.entries()) {
      if (isRecord(item) && item.type !== undefined) return `${kind}.data[${at}].type`;
    }
  }
  return null;
}

/**
 * The stacks of bars that say shares: the one a series labels with its share
 * (`labelShows: "share"`) and the one drawn in shares (`shareStack`, each bar reaches 100% and the
 * data is still the value). The whole of a segment is its entire stack, so the check is of the
 * entire stack: in each of its series, each data item is a number that is not negative, loose or
 * with its row (`{ value, row }`, ADR 0205); a text or a pair would count zero in the whole and a
 * segment would say a false 100%. All the series of the stack declare `shareStack` or none, it
 * carries no base (`spacer`) and calculates no marks: it would calculate them over the drawn
 * shares.
 */
function checkStacks(option: ChartOption): void {
  const stacks = new Map<string, Array<{ series: Series; path: string }>>();
  for (const [index, series] of option.series.entries()) {
    const path = `series[${index}]`;
    const stack = series.type === "bar" && typeof series.stack === "string" ? series.stack : "";
    if (series.shareStack === true && stack === "") {
      throw new ChartOptionError(`${path}.shareStack`, "only stacked bars are drawn in shares");
    }
    if (stack === "") continue;
    stacks.set(stack, [...(stacks.get(stack) ?? []), { series, path }]);
  }
  for (const members of stacks.values()) {
    const drawnInShares = members.some(({ series }) => series.shareStack === true);
    const saysShares = members.some(({ series }) => series.labelShows === "share");
    for (const { series, path } of members) {
      if (drawnInShares && series.shareStack !== true) {
        throw new ChartOptionError(`${path}.shareStack`, "every series of a stack says the same");
      }
    }
    if (!drawnInShares && !saysShares) continue;
    for (const { series, path } of members) {
      if (drawnInShares && series.spacer === true) {
        throw new ChartOptionError(`${path}.spacer`, "a stack drawn in shares holds nothing up");
      }
      const computed = drawnInShares ? computedMark(series) : null;
      if (computed) {
        throw new ChartOptionError(
          `${path}.${computed}`,
          "a stack drawn in shares computes no mark",
        );
      }
      // A base is not a segment: it does not make up the whole (`value-format.ts`).
      if (series.spacer === true) continue;
      const data: unknown = series.data;
      const items: readonly unknown[] = Array.isArray(data) ? data : [];
      for (const [at, item] of items.entries()) {
        if (!partable(isRecord(item) ? item.value : item)) {
          throw new ChartOptionError(
            `${path}.data[${at}]`,
            "a stack that shows shares takes numbers that are not negative",
          );
        }
      }
    }
  }
}

const isRoom = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

function checkMargins({ margins }: ChartOption): void {
  const problem = margins === undefined ? null : marginsProblem(margins);
  if (problem !== null) throw new ChartOptionError("margins", problem);
}

/**
 * A plot that shares its columns with a table has one column per category, all as wide: one axis of
 * categories at the bottom and one of values, with lines or bars.
 */
function checkColumns(option: ChartOption): void {
  const { columns } = option;
  const measured = option.series.findIndex(({ pieces }) => pieces !== undefined);
  if (measured >= 0 && barsLie(option)) {
    throw new ChartOptionError(`series[${measured}].pieces`, "only bars that stand take this");
  }
  if (columns === undefined) return;
  if (!isRecord(columns) || !isRoom(columns.start) || !isRoom(columns.inset)) {
    throw new ChartOptionError("columns", "says its room in pixels: start and inset");
  }
  if (columns.scale !== undefined && typeof columns.scale !== "boolean") {
    throw new ChartOptionError("columns.scale", "is true or false");
  }
  if (columns.begins !== undefined && typeof columns.begins !== "string") {
    throw new ChartOptionError("columns.begins", "is a text with {value} in it");
  }
  if (columns.categories !== undefined && typeof columns.categories !== "boolean") {
    throw new ChartOptionError("columns.categories", "is true or false");
  }
  if (columns.within !== undefined && typeof columns.within !== "boolean") {
    throw new ChartOptionError("columns.within", "is true or false");
  }
  const values = [option.yAxis].flat();
  if (
    !isRecord(option.xAxis) ||
    option.xAxis.type !== "category" ||
    values.length > 2 ||
    !values.every(isRecord)
  ) {
    throw new ChartOptionError("columns", "takes one category axis and one or two of values");
  }
  if (option.series.some(({ type }) => type !== "line" && type !== "bar")) {
    throw new ChartOptionError("columns", "takes lines and bars");
  }
}

/** The category name and those of the five values of a box, from minimum to maximum. */
const BOX_NAMES = 6;

/**
 * Each declaration goes where the layer knows how to draw it, and what the layer does not know how
 * to correct does not pass.
 */
function checkDeclared(series: Series, path: string): void {
  if (series.projected === true && series.type !== "line") {
    throw new ChartOptionError(`${path}.projected`, "only a line can be a projection");
  }
  if (series.compared === true && (series.type !== "line" || series.projected === true)) {
    throw new ChartOptionError(
      `${path}.compared`,
      "only a line that is not a projection can be one",
    );
  }
  if (series.unseen === true && series.compared !== true) {
    throw new ChartOptionError(`${path}.unseen`, "only a comparison is said without being drawn");
  }
  if (series.pieces !== undefined && series.type !== "bar") {
    throw new ChartOptionError(`${path}.pieces`, "only bars are measured this way");
  }
  for (const flag of [
    "muted",
    "goalLine",
    "lastValue",
    "leadName",
    "weight",
    "dashed",
    "everyPoint",
    "areaStrength",
    "stems",
    "halo",
  ] as const) {
    if (series[flag] !== undefined && series[flag] !== false && series.type !== "line") {
      throw new ChartOptionError(`${path}.${flag}`, "only a line takes this");
    }
  }
  if (series.palettePlace !== undefined && series.type !== "line" && series.type !== "bar") {
    throw new ChartOptionError(`${path}.palettePlace`, "only a line or a bar takes this");
  }
  if (series.bySign === true && (series.type !== "bar" || series.stack !== undefined)) {
    throw new ChartOptionError(`${path}.bySign`, "only bars without a stack take this");
  }
  if (series.upIs !== undefined && series.bySign !== true) {
    throw new ChartOptionError(`${path}.upIs`, "only bars colored by their sign take this");
  }
  checkLabelShows(series, path);
  checkMarkValues(series, path);
  if (series.spacer === true) {
    if (series.type !== "bar" || typeof series.stack !== "string" || series.stack === "") {
      throw new ChartOptionError(`${path}.spacer`, "only stacked bars can hold up another series");
    }
    // With a name it would appear in the legend, and there it cannot be turned off without writing
    // the whole list.
    if (series.name !== undefined) {
      throw new ChartOptionError(`${path}.name`, "a spacer has no name");
    }
  }
  // A radar goes without symbols if the option does not ask for one (`style.ts`), and the library
  // draws the label of each value over its symbol: without it, the label does not appear and
  // nothing would say so.
  if (series.type === "radar") {
    const symbol = series.symbol ?? "none";
    for (const [key, label] of [
      ["label", series.label],
      ["emphasis.label", (series.emphasis as { label?: unknown } | undefined)?.label],
    ] as const) {
      const shown = (label as { show?: unknown } | undefined)?.show === true;
      if (shown && symbol === "none") {
        throw new ChartOptionError(`${path}.${key}`, "a radar label sits on its symbol");
      }
    }
  }
  // The default names of the five values of a box are in fixed English.
  if (series.type === "boxplot") {
    const names = series.dimensions;
    const named =
      Array.isArray(names) &&
      names.length === BOX_NAMES &&
      names.every((name) => typeof name === "string" && name !== "");
    if (!named) {
      throw new ChartOptionError(
        `${path}.dimensions`,
        "a boxplot names its category and its five values",
      );
    }
  }
}

/**
 * When the tooltip opens: on moving the cursor and on clicking. A click on a category picks the one
 * the tooltip placed on that same click (`pick.ts`, ADR 0205); it is not left to whatever the
 * library brings by default.
 */
export const TOOLTIP_TRIGGER = "mousemove|click";

/** How a chart is drawn the first time, when whoever shows it sets the pace (ADR 0302). */
export interface DrawMotion {
  /** In milliseconds. */
  readonly duration: number;
  /** A CSS `cubic-bezier(…)`. */
  readonly easing: string;
}

/** The axes with how far each one goes, whether there is one or two on a side. */
function axesReached(option: Record<string, unknown>): Record<string, unknown> {
  const sides = (["xAxis", "yAxis"] as const).filter((side) => option[side] !== undefined);
  return Object.fromEntries(
    sides.map((side) => {
      const axis = option[side] as Record<string, unknown> | Record<string, unknown>[];
      return [side, Array.isArray(axis) ? axis.map(reached) : reached(axis)];
    }),
  );
}

/**
 * The option the library receives. The tooltip always goes as drawn text (`richText`): the HTML one
 * writes `style` attributes, which the app's content policy blocks.
 */
export function drawableOption(
  option: ChartOption,
  motion: boolean | DrawMotion,
  values: ChartValues,
  tones?: DeclaredTones,
): Record<string, unknown> {
  checkChartOption(option);
  const { columns, margins: _byTheBox, ...plain } = option;
  const written = bindValues(plain as ChartOption, values);
  // In each series and not only in the whole option: a line brings a pace of its own from the
  // library, which beats that of the option. Before what the series says, which may set its own.
  const pace =
    typeof motion === "object"
      ? { animationDuration: motion.duration, animationEasing: motion.easing }
      : {};
  // With its figures in columns, or beside that of its only line, what it is compared with is read
  // and not only felt: it goes in the gray of what is written, which is seen over the fill.
  const beside = columns === undefined && comparesOne(written.series as readonly unknown[]);
  const drawn =
    tones && (beside || columns !== undefined) ? { ...tones, muted: tones.guide } : tones;
  const sideways = barsLie(written);
  const bound: Record<string, unknown> & { series: Record<string, unknown>[] } = {
    ...pace,
    ...written,
    series: (written.series as Record<string, unknown>[]).map((one) => ({
      ...pace,
      ...(tones
        ? drawPieces(
            beside && one.compared === true
              ? readBeside(drawDeclared(one, drawn, sideways))
              : drawDeclared(one, drawn, sideways),
            tones,
            columns !== undefined,
          )
        : drawDeclared(one)),
    })),
  };
  if (tones) {
    bound.series.push(...halosOf(option.series, bound.series.slice(), tones.ground));
  }
  bound.series.push(...addedInView(option));
  const placed =
    columns === undefined || !tones
      ? bound
      : (inBarColumns(
          inColumns(bound, columns as PlotColumns, tones.ground),
          columns as PlotColumns,
        ) as typeof bound);
  const tooltip = placed.tooltip as Record<string, unknown> | undefined;
  return {
    ...placed,
    ...axesReached(placed),
    // Between one value and another of the summary goes a semicolon: the comma is the decimal of
    // many languages.
    aria: { enabled: true, label: { data: { separator: { middle: "; " } } } },
    // Without motion, not in a series either: the rectangle tree brings the animation on by default
    // in the series, and that beats what the whole option says.
    ...(motion
      ? {}
      : {
          animation: false,
          series: placed.series.map((series) => ({
            ...series,
            animation: false,
          })),
        }),
    ...(tooltip === undefined
      ? {}
      : { tooltip: { ...tooltip, renderMode: "richText", triggerOn: TOOLTIP_TRIGGER } }),
  };
}
