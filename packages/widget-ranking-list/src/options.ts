/**
 * The ranking list options, read in the browser without Zod. The lists are the same ones the schema
 * of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  decimalsOf,
  FORMATS,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { type NameLook, readLooks } from "@mixto/widgets-kit/names";

/** How many lines the list shows: what can be read at a glance, and its cap. */
export const MIN_LIMIT = 3;
export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 10;

/**
 * How each line looks. `bars`: its place and its bar. `compact`: one line per name, with the color of
 * what it belongs to and its second figure beside it (version 3, ADR 0307).
 */
export const LOOKS = ["bars", "compact"] as const;
export type RankingLook = (typeof LOOKS)[number];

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
}

export const DEFAULT_OPTIONS: RankingOptions = {
  ...formOf(undefined),
  look: "bars",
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
  };
}
