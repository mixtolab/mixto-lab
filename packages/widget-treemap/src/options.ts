/**
 * The options of the treemap, read in the browser without Zod: those of its parts, and what each
 * rectangle and each title say. The lists and limits are the same ones the schema of `index.ts`
 * uses; `options.test.ts` checks that both give the same.
 */
import { choice, flag, option } from "@mixto/widgets-kit/choices";
import {
  COLUMNS,
  type ColumnKey,
  countOf,
  itemsOf,
  PARTS_DEFAULTS,
  type PartsOptions,
  readPartsOptions,
} from "@mixto/widgets-kit/parts/options";

/** What the strong color tells apart. */
export const SAYS = ["change", "half", "none"] as const;
export type Says = (typeof SAYS)[number];

export const STRENGTHS = ["soft", "full"] as const;
export type Strength = (typeof STRENGTHS)[number];

/** What is said of each one, under its name or beside its title. */
export const FIGURES = COLUMNS;
export type FigureKey = ColumnKey;
export const NEW_FIGURE: FigureKey = "share";
export const MAX_FIGURES = 5;
export interface FigureChoice {
  readonly says: FigureKey;
}

export const MIN_ITEMS = 2;
export const MAX_ITEMS = 200;

export interface TreemapOptions extends PartsOptions {
  readonly says: Says;
  /** With `none`, the whole of its color or a soft one. */
  readonly strength: Strength;
  readonly figures: readonly FigureChoice[];
  readonly titles: readonly FigureChoice[];
  /** The ones that are too small to say their name go under one title. */
  readonly gather: boolean;
  /** Without a number, all of them. */
  readonly maxParts: number | null;
}

export const DEFAULT_OPTIONS: TreemapOptions = {
  ...PARTS_DEFAULTS,
  says: "change",
  strength: "soft",
  figures: [{ says: "value" }, { says: "change" }],
  titles: [{ says: "value" }, { says: "percent" }],
  gather: true,
  maxParts: null,
};

/** What the viewer delivers already validated, with its own value if one is missing. */
export function readOptions(options: unknown): TreemapOptions {
  const of = DEFAULT_OPTIONS;
  const figures = (name: string, fallback: readonly FigureChoice[]) =>
    itemsOf(option(options, name), MAX_FIGURES)?.map((item) => ({
      says: choice(FIGURES, option(item, "says"), NEW_FIGURE),
    })) ?? fallback;
  return {
    ...readPartsOptions(options, of),
    says: choice(SAYS, option(options, "says"), of.says),
    strength: choice(STRENGTHS, option(options, "strength"), of.strength),
    figures: figures("figures", of.figures),
    titles: figures("titles", of.titles),
    gather: flag(option(options, "gather"), of.gather),
    maxParts: countOf(option(options, "maxParts"), MIN_ITEMS, MAX_ITEMS),
  };
}

// Those of version 1, which are still read to bring it up to this one.
export const LABELS_BEFORE = ["value", "share", "name"] as const;
export const ITEMS_BEFORE = 30;
