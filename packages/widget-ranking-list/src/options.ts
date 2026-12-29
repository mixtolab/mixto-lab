/**
 * The ranking list options, read in the browser without Zod. The lists are the same ones the schema
 * of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";

/** How many lines the list shows: what can be read at a glance, and its cap. */
export const MIN_LIMIT = 3;
export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 10;

export interface RankingOptions extends ValueForm {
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
}

export const DEFAULT_OPTIONS: RankingOptions = {
  ...formOf(undefined),
  limit: DEFAULT_LIMIT,
  showPosition: true,
  showBar: true,
  showChange: true,
  showShare: true,
  showTotal: true,
  goodWhen: "up",
  accent: "chart1",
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
  return {
    ...formOf(options),
    limit: limitOf(option(options, "limit")),
    showPosition: flag(option(options, "showPosition"), DEFAULT_OPTIONS.showPosition),
    showBar: flag(option(options, "showBar"), DEFAULT_OPTIONS.showBar),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    showShare: flag(option(options, "showShare"), DEFAULT_OPTIONS.showShare),
    showTotal: flag(option(options, "showTotal"), DEFAULT_OPTIONS.showTotal),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), DEFAULT_OPTIONS.goodWhen),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
  };
}
