/**
 * The heat map options, read in the browser without Zod. The lists and limits are the same ones the
 * schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  MAX_WORD,
  option,
  SCALE_TONES,
  SIDE_TONES,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { intOf, numberOf } from "@mixto/widgets-kit/parts";

/**
 * What the color says: the higher, the stronger; on which side of a value each one is; or only what
 * goes past a value. `auto`: both sides of zero if there is something on both, and if not, how high.
 */
export const PAINTS = ["auto", "more", "sides", "under"] as const;
export type Paint = (typeof PAINTS)[number];

/** What each cell is compared with to give it its color: the whole map, or only its row. */
export const AGAINST = ["map", "row"] as const;
export type Against = (typeof AGAINST)[number];

/** Where the color scale starts from: the lowest value, or zero. */
export const SCALE_FROM = ["min", "zero"] as const;
export type ScaleFrom = (typeof SCALE_FROM)[number];

/** One of the two sides of a value. */
export const SIDES = ["under", "over"] as const;
export type Side = (typeof SIDES)[number];

/** Which cell has a ring around it. */
export const MARKS = ["high", "low", "none"] as const;
export type Mark = (typeof MARKS)[number];

/**
 * What can be said above the map: how many cells go past the value that splits and how many do not,
 * the highest, the lowest, and what everything comes to.
 */
export const FACTS = ["past", "rest", "high", "low", "whole"] as const;
export type FactKey = (typeof FACTS)[number];
/** What one says when it has just been added, until something else is chosen. */
export const NEW_FACT: FactKey = "high";
/** There may be one more than once, with another name. */
export const MAX_FACTS = 8;

export interface FactChoice {
  readonly says: FactKey;
  /** Empty, as the map calls it in each language. */
  readonly name: string;
  /** Under the figure: where it is, or how much of everything. */
  readonly detail: boolean;
}

/** The value written in each cell: if it fits in all of them, or never. */
export const FIGURES = ["fit", "none"] as const;
export type Figures = (typeof FIGURES)[number];

/** Of what there is a total, or an average: of each row, of each column, of both or of none. */
export const SUMS = ["both", "rows", "columns", "none"] as const;
export type Sums = (typeof SUMS)[number];

/** Which names are written: those of the rows, of the columns, of both or of none. */
export const NAMED = ["both", "rows", "columns", "none"] as const;
export type Named = (typeof NAMED)[number];

/** Which rows go first. */
export const ORDERS = ["given", "figure"] as const;
export type Order = (typeof ORDERS)[number];

/** How many columns and rows are drawn at most: those that follow are not drawn, and it is said. */
export const MIN_SIDE = 2;
export const MAX_COLUMNS = 60;
export const MAX_ROWS = 40;

export interface HeatmapOptions extends ValueForm {
  readonly paint: Paint;
  readonly against: Against;
  readonly scaleFrom: ScaleFrom;
  /** The value that tells the two sides apart; `null`, one that comes from the data. */
  readonly limit: number | null;
  /** Of what goes past a value, which side is painted. */
  readonly painted: Side;
  /** The color of what is higher: the higher, the stronger. */
  readonly color: (typeof SCALE_TONES)[number];
  /** That of what goes past a value, when only that is painted. */
  readonly paintedColor: (typeof SIDE_TONES)[number];
  /** Those of the two sides of a value. */
  readonly underColor: (typeof SIDE_TONES)[number];
  readonly overColor: (typeof SIDE_TONES)[number];
  readonly mark: Mark;
  /** What is said above the map, in its order. */
  readonly facts: readonly FactChoice[];
  readonly figures: Figures;
  readonly sums: Sums;
  /** What a whole row comes to is called; empty, its total or its average. */
  readonly sumsName: string;
  /** Beside each total, how long it is among the others. Only of what is added. */
  readonly showBars: boolean;
  readonly names: Named;
  /** The color scale, with its lowest and highest value. */
  readonly showScale: boolean;
  readonly order: Order;
  readonly maxColumns: number;
  readonly maxRows: number;
  readonly showCard: boolean;
  /** In the card: what its row and its column are like, and how far the cell is from them. */
  readonly showUsual: boolean;
  /** In that of a whole row or column: its part of the total, and its highest and its lowest. */
  readonly showShare: boolean;
  readonly showEnds: boolean;
}

const said = (says: FactKey): FactChoice => ({ says, name: "", detail: true });

export const DEFAULT_OPTIONS: HeatmapOptions = {
  ...DEFAULT_FORM,
  paint: "auto",
  against: "map",
  scaleFrom: "min",
  limit: null,
  painted: "under",
  color: "scale",
  paintedColor: "low",
  underColor: "low",
  overColor: "high",
  mark: "high",
  facts: [said("past"), said("high"), said("low"), said("whole")],
  figures: "fit",
  sums: "both",
  sumsName: "",
  showBars: true,
  names: "both",
  showScale: true,
  order: "given",
  // A month of days by the hours of the day fits whole.
  maxColumns: 31,
  maxRows: 24,
  showCard: true,
  showUsual: true,
  showShare: true,
  showEnds: true,
};

const wordOf = (given: unknown): string =>
  typeof given === "string" && given.length <= MAX_WORD ? given : "";

/** One that says something there is no figure for is left out, and not the whole list. */
function factsOf(given: unknown, from: readonly FactChoice[]): readonly FactChoice[] {
  if (!Array.isArray(given)) return from;
  return given.slice(0, MAX_FACTS).flatMap((one) => {
    if (one === null || typeof one !== "object") return [];
    const asked = option(one, "says") ?? NEW_FACT;
    const says = FACTS.find((fact) => fact === asked);
    if (says === undefined) return [];
    return [{ says, name: wordOf(option(one, "name")), detail: flag(option(one, "detail"), true) }];
  });
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): HeatmapOptions {
  const from = DEFAULT_OPTIONS;
  const read = (name: keyof HeatmapOptions) => option(options, name);
  return {
    ...formOf(options),
    paint: choice(PAINTS, read("paint"), from.paint),
    against: choice(AGAINST, read("against"), from.against),
    scaleFrom: choice(SCALE_FROM, read("scaleFrom"), from.scaleFrom),
    limit: numberOf(read("limit")),
    painted: choice(SIDES, read("painted"), from.painted),
    color: choice(SCALE_TONES, read("color"), from.color),
    paintedColor: choice(SIDE_TONES, read("paintedColor"), from.paintedColor),
    underColor: choice(SIDE_TONES, read("underColor"), from.underColor),
    overColor: choice(SIDE_TONES, read("overColor"), from.overColor),
    mark: choice(MARKS, read("mark"), from.mark),
    facts: factsOf(read("facts"), from.facts),
    figures: choice(FIGURES, read("figures"), from.figures),
    sums: choice(SUMS, read("sums"), from.sums),
    sumsName: wordOf(read("sumsName")),
    showBars: flag(read("showBars"), from.showBars),
    names: choice(NAMED, read("names"), from.names),
    showScale: flag(read("showScale"), from.showScale),
    order: choice(ORDERS, read("order"), from.order),
    maxColumns: intOf(read("maxColumns"), MIN_SIDE, MAX_COLUMNS, from.maxColumns),
    maxRows: intOf(read("maxRows"), MIN_SIDE, MAX_ROWS, from.maxRows),
    showCard: flag(read("showCard"), from.showCard),
    showUsual: flag(read("showUsual"), from.showUsual),
    showShare: flag(read("showShare"), from.showShare),
    showEnds: flag(read("showEnds"), from.showEnds),
  };
}
