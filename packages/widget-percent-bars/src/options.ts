/**
 * The options of the 100 % bars, read in the browser without Zod: those of its parts and their list,
 * those of the bars and what is said of each one. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import { choice, flag, option } from "@mixto/widgets-kit/choices";
import {
  countOf,
  type FactChoice,
  itemsOf,
  LIST_DEFAULTS,
  type ListOptions,
  PARTS_DEFAULTS,
  type PartsOptions,
  readListOptions,
  readPartsOptions,
  wordOf,
} from "@mixto/widgets-kit/parts/options";

/** Lying down the name of each bar is read whole; dates go standing, one after the other. */
export const ORIENTATIONS = ["auto", "horizontal", "vertical"] as const;
export type Orientation = (typeof ORIENTATIONS)[number];

export const THICKNESSES = ["thin", "medium", "thick"] as const;
export type Thickness = (typeof THICKNESSES)[number];

/** What the strong color of a single bar tells apart. */
export const SAYS = ["change", "half", "none"] as const;
export type Says = (typeof SAYS)[number];

/** And that of several: how far each one is from all of them, or from how it was. */
export const AGAINST = ["none", "whole", "change"] as const;
export type Against = (typeof AGAINST)[number];

export const STRENGTHS = ["soft", "full"] as const;
export type Strength = (typeof STRENGTHS)[number];

/** The parts they are not compared by: pale behind the first one, or each one in its own color. */
export const OTHERS = ["pale", "full"] as const;
export type Others = (typeof OTHERS)[number];

/** What is written in each stretch: what it is called and all its figures, or only its name. */
export const WRITES = ["auto", "all", "name", "none"] as const;
export type Writes = (typeof WRITES)[number];

/** What goes in the list: all of them, or only those that do not say their figures in the bar. */
export const LISTS = ["auto", "all", "missing"] as const;
export type Lists = (typeof LISTS)[number];

/** The share written inside each bar: that of the part they are compared by, those of all or none. */
export const SHARES = ["first", "all", "none"] as const;
export type Shares = (typeof SHARES)[number];

/** What goes first. `auto`: dates as they come, and the rest by how much of them the part is. */
export const BAR_ORDERS = [
  "auto",
  "share",
  "least",
  "largest",
  "smallest",
  "given",
  "name",
  "up",
  "down",
] as const;
export type BarsOrder = (typeof BAR_ORDERS)[number];

/** What is said of each bar, beside it. */
export const FIGURES = ["value", "before", "whole", "points", "change", "percent"] as const;
export type FigureKey = (typeof FIGURES)[number];
export const NEW_FIGURE: FigureKey = "before";
export const MAX_FIGURES = 6;
export interface FigureChoice {
  readonly says: FigureKey;
  /** Empty, as the widget calls it in each language. */
  readonly name: string;
}

export const MIN_BARS = 2;
export const MAX_BARS = 50;
/** How many measures can be put side by side. */
export const MAX_SERIES = 12;

export interface PercentBarsOptions extends PartsOptions, ListOptions {
  readonly orientation: Orientation;
  readonly thickness: Thickness;
  readonly says: Says;
  readonly against: Against;
  /** With `none` in either of them, the whole of its color or a soft one. */
  readonly strength: Strength;
  readonly others: Others;
  readonly writes: Writes;
  readonly lists: Lists;
  readonly shares: Shares;
  /** The part all the bars start with, as it comes; empty, the largest. */
  readonly subject: string;
  readonly barsOrder: BarsOrder;
  /** Without a number, as many as fit. */
  readonly maxBars: number | null;
  readonly figures: readonly FigureChoice[];
  /** All of them together in a bar, before the others. */
  readonly showWhole: boolean;
  /** Its share, crossing all the bars. */
  readonly showLine: boolean;
  /** The names of the parts, over the bars: touching one puts it first. */
  readonly showNames: boolean;
}

const figure = (says: FigureKey): FigureChoice => ({ says, name: "" });

const fact = (says: FactChoice["says"]): FactChoice => ({ says, name: "", detail: true });

export const DEFAULT_OPTIONS: PercentBarsOptions = {
  ...PARTS_DEFAULTS,
  ...LIST_DEFAULTS,
  // How many are under the total is what is left of those over it.
  facts: [fact("up"), fact("down"), fact("half"), fact("over")],
  orientation: "auto",
  thickness: "medium",
  says: "change",
  against: "whole",
  strength: "soft",
  others: "pale",
  writes: "auto",
  lists: "auto",
  shares: "first",
  subject: "",
  barsOrder: "auto",
  maxBars: null,
  figures: [figure("value"), figure("whole"), figure("points")],
  showWhole: true,
  showLine: true,
  showNames: true,
};

/** What the viewer delivers already validated, with its own value if one is missing. */
export function readOptions(options: unknown): PercentBarsOptions {
  const of = DEFAULT_OPTIONS;
  const pick = <T extends string>(list: readonly T[], name: string, fallback: T): T =>
    choice(list, option(options, name), fallback);
  const yes = (name: string, fallback: boolean) => flag(option(options, name), fallback);
  return {
    ...readPartsOptions(options, of),
    ...readListOptions(options),
    orientation: pick(ORIENTATIONS, "orientation", of.orientation),
    thickness: pick(THICKNESSES, "thickness", of.thickness),
    says: pick(SAYS, "says", of.says),
    against: pick(AGAINST, "against", of.against),
    strength: pick(STRENGTHS, "strength", of.strength),
    others: pick(OTHERS, "others", of.others),
    writes: pick(WRITES, "writes", of.writes),
    lists: pick(LISTS, "lists", of.lists),
    shares: pick(SHARES, "shares", of.shares),
    subject: wordOf(option(options, "subject")),
    barsOrder: pick(BAR_ORDERS, "barsOrder", of.barsOrder),
    maxBars: countOf(option(options, "maxBars"), MIN_BARS, MAX_BARS),
    figures:
      itemsOf(option(options, "figures"), MAX_FIGURES)?.map((item) => ({
        says: choice(FIGURES, option(item, "says"), NEW_FIGURE),
        name: wordOf(option(item, "name")),
      })) ?? of.figures,
    showWhole: yes("showWhole", of.showWhole),
    showLine: yes("showLine", of.showLine),
    showNames: yes("showNames", of.showNames),
  };
}

// Those of version 1, which are still read to bring it up to this one.
export const ORIENTATIONS_BEFORE = ["horizontal", "vertical"] as const;
export const BEFORE = { categories: 12, series: 6, minCategories: 2, maxCategories: 50 } as const;
