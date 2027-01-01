/**
 * The heat map options, read in the browser without Zod. The lists and limits are the same ones the
 * schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  option,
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

/** The value written in each cell: if it fits in all of them, or never. */
export const FIGURES = ["fit", "none"] as const;
export type Figures = (typeof FIGURES)[number];

/** Of what there is a total, or an average: of each row, of each column, of both or of none. */
export const SUMS = ["both", "rows", "columns", "none"] as const;
export type Sums = (typeof SUMS)[number];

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
  /** Of the two sides of a value, which one is red. */
  readonly red: Side;
  readonly mark: Mark;
  readonly showSummary: boolean;
  readonly figures: Figures;
  readonly sums: Sums;
  /** The color scale, with its lowest and highest value. */
  readonly showScale: boolean;
  readonly order: Order;
  readonly maxColumns: number;
  readonly maxRows: number;
  readonly showCard: boolean;
}

export const DEFAULT_OPTIONS: HeatmapOptions = {
  ...DEFAULT_FORM,
  paint: "auto",
  against: "map",
  scaleFrom: "min",
  limit: null,
  painted: "under",
  red: "under",
  mark: "high",
  showSummary: true,
  figures: "fit",
  sums: "both",
  showScale: true,
  order: "given",
  // A month of days by the hours of the day fits whole.
  maxColumns: 31,
  maxRows: 24,
  showCard: true,
};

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
    red: choice(SIDES, read("red"), from.red),
    mark: choice(MARKS, read("mark"), from.mark),
    showSummary: flag(read("showSummary"), from.showSummary),
    figures: choice(FIGURES, read("figures"), from.figures),
    sums: choice(SUMS, read("sums"), from.sums),
    showScale: flag(read("showScale"), from.showScale),
    order: choice(ORDERS, read("order"), from.order),
    maxColumns: intOf(read("maxColumns"), MIN_SIDE, MAX_COLUMNS, from.maxColumns),
    maxRows: intOf(read("maxRows"), MIN_SIDE, MAX_ROWS, from.maxRows),
    showCard: flag(read("showCard"), from.showCard),
  };
}
