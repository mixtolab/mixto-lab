/**
 * The ranking list options, read in the browser without Zod. The lists are the same ones the schema
 * of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DIFFERENCES,
  type Differences,
  decimalsOf,
  FORMATS,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  readWords,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { type NameLook, readLooks } from "@mixto/widgets-kit/names";

/** How many lines the list shows: what can be read at a glance, and its cap. */
export const MIN_LIMIT = 3;
export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 10;

/**
 * How each line looks. `lines`: one line per name, with its bar and its figures in columns (version
 * 4, ADR 0366). `bars`: its place, and its bar below. `compact`: one line per name, with the color of
 * what it belongs to and its second figure beside it (version 3, ADR 0311).
 */
export const LOOKS_BEFORE = ["bars", "compact"] as const;
export const LOOKS = ["lines", ...LOOKS_BEFORE] as const;
export type RankingLook = (typeof LOOKS)[number];

/** What goes first. `given`: as it arrives, which is also how it goes when not all of it arrived. */
export const ORDERS = ["highest", "lowest", "given"] as const;
export type RankingOrder = (typeof ORDERS)[number];

/** Where the bar of each line goes. `auto`: beside the name if it fits, and behind it if not. */
export const BAR_PLACES = ["auto", "beside", "behind", "none"] as const;
export type BarPlace = (typeof BAR_PLACES)[number];

/** Which bars go in full color: those that make half (or the ones under zero, or the first), or all. */
export const STRONG_BARS = ["main", "all", "none"] as const;
export type StrongBars = (typeof STRONG_BARS)[number];

export const ROW_HEIGHTS = ["normal", "tight"] as const;
export type RowHeight = (typeof ROW_HEIGHTS)[number];

export interface RankingOptions extends ValueForm {
  readonly look: RankingLook;
  /** How each name of the list, of its groups and of its heading looks. */
  readonly names: readonly NameLook[];
  /** The value carries its sign also when it is positive: what is over or short of something. */
  readonly signed: boolean;
  /** How the second figure is written. */
  readonly detailFormat: ValueForm["format"];
  readonly detailDecimals: number | null;
  /** How many lines are shown, from the first one that arrives. */
  readonly limit: number;
  /** The place of each line (1, 2, 3…). */
  readonly showPosition: boolean;
  /** The bar of each value against the largest of the list. */
  readonly showBar: boolean;
  /** The change of each value, if the `against` slot brings something to compare it with. */
  readonly showChange: boolean;
  /** Each entry's share of the total, and the total below, when the value can be added up. */
  readonly showShare: boolean;
  readonly showTotal: boolean;
  readonly goodWhen: GoodWhen;
  readonly accent: Accent;
  // From here on, of the look `lines`, and the order, which is of all of them (version 4).
  readonly order: RankingOrder;
  readonly barPlace: BarPlace;
  readonly strongBars: StrongBars;
  readonly rowHeight: RowHeight;
  /** What is said large over the list: its total, how many make half of it, what changed the most. */
  readonly showSummary: boolean;
  /** A line under the last of those that make half of the total. */
  readonly showHalf: boolean;
  /** How many places each one went up or down. */
  readonly showMoved: boolean;
  readonly differences: Differences;
  /** Those of the percentages; `null`, one. */
  readonly changeDecimals: number | null;
  /** A mark in the bar where it was before. */
  readonly showBase: boolean;
  /** What it is compared with is called; empty, as it comes. */
  readonly comparedName: string;
  readonly showPeriods: boolean;
  readonly judgeOpenPeriod: boolean;
  /** What is said of a line on pointing at it. */
  readonly showCard: boolean;
}

export const DEFAULT_OPTIONS: RankingOptions = {
  ...formOf(undefined),
  look: "lines",
  names: [],
  signed: false,
  detailFormat: "auto",
  detailDecimals: null,
  limit: DEFAULT_LIMIT,
  showPosition: true,
  showBar: true,
  showChange: true,
  showShare: true,
  showTotal: true,
  goodWhen: "neither",
  accent: "chart1",
  order: "highest",
  barPlace: "auto",
  strongBars: "main",
  rowHeight: "normal",
  showSummary: true,
  showHalf: true,
  showMoved: true,
  differences: "percent",
  changeDecimals: null,
  showBase: true,
  comparedName: "",
  showPeriods: true,
  judgeOpenPeriod: false,
  showCard: true,
};

function limitOf(value: unknown): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_LIMIT &&
    value <= MAX_LIMIT
    ? value
    : DEFAULT_OPTIONS.limit;
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): RankingOptions {
  const yes = (
    key:
      | "showSummary"
      | "showHalf"
      | "showMoved"
      | "showBase"
      | "showPeriods"
      | "judgeOpenPeriod"
      | "showCard",
  ) => flag(option(options, key), DEFAULT_OPTIONS[key]);
  return {
    ...formOf(options),
    look: choice(LOOKS, option(options, "look"), DEFAULT_OPTIONS.look),
    names: readLooks(option(options, "names")),
    signed: flag(option(options, "signed"), DEFAULT_OPTIONS.signed),
    detailFormat: choice(FORMATS, option(options, "detailFormat"), DEFAULT_OPTIONS.detailFormat),
    detailDecimals: decimalsOf(option(options, "detailDecimals")),
    limit: limitOf(option(options, "limit")),
    showPosition: flag(option(options, "showPosition"), DEFAULT_OPTIONS.showPosition),
    showBar: flag(option(options, "showBar"), DEFAULT_OPTIONS.showBar),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    showShare: flag(option(options, "showShare"), DEFAULT_OPTIONS.showShare),
    showTotal: flag(option(options, "showTotal"), DEFAULT_OPTIONS.showTotal),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), DEFAULT_OPTIONS.goodWhen),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
    order: choice(ORDERS, option(options, "order"), DEFAULT_OPTIONS.order),
    barPlace: choice(BAR_PLACES, option(options, "barPlace"), DEFAULT_OPTIONS.barPlace),
    strongBars: choice(STRONG_BARS, option(options, "strongBars"), DEFAULT_OPTIONS.strongBars),
    rowHeight: choice(ROW_HEIGHTS, option(options, "rowHeight"), DEFAULT_OPTIONS.rowHeight),
    showSummary: yes("showSummary"),
    showHalf: yes("showHalf"),
    showMoved: yes("showMoved"),
    differences: choice(DIFFERENCES, option(options, "differences"), DEFAULT_OPTIONS.differences),
    changeDecimals: decimalsOf(option(options, "changeDecimals")),
    showBase: yes("showBase"),
    comparedName: readWords(options).compared,
    showPeriods: yes("showPeriods"),
    judgeOpenPeriod: yes("judgeOpenPeriod"),
    showCard: yes("showCard"),
  };
}
