/**
 * What a person chooses of some parts, whatever they are drawn as: what is compared, what is said
 * over them, the columns of their table, what is inside each one, their colors and their card. Read
 * in the browser without Zod: the lists and limits are the same ones `schema.ts` uses, and a test
 * checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  MAX_DECIMALS,
  MAX_WORD,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { type NameLook, readLooks } from "@mixto/widgets-kit/names";
import { intOf, textOf } from "@mixto/widgets-kit/parts";
import { INNER_ORDERS, type InnerOrder, ORDERS, type Order } from "./reading";

/** How a change is said beside the whole. */
export const CHANGES = ["percent", "amount", "both", "none"] as const;
export type ChangeSaid = (typeof CHANGES)[number];

/** What can be said over them. Of what does not add up, only which are over the whole and under it. */
export const FACTS = ["up", "down", "largest", "half", "over", "under"] as const;
export type FactKey = (typeof FACTS)[number];
export const NEW_FACT: FactKey = "largest";
export const MAX_FACTS = 8;
export interface FactChoice {
  readonly says: FactKey;
  /** Empty, as the widget calls it in each language. */
  readonly name: string;
  /** Beside the name of the part, its figure. */
  readonly detail: boolean;
}

/** The columns of the table. */
export const COLUMNS = ["value", "before", "share", "change", "percent"] as const;
export type ColumnKey = (typeof COLUMNS)[number];
export const NEW_COLUMN: ColumnKey = "before";
export const MAX_COLUMNS = 6;
export interface ColumnChoice {
  readonly says: ColumnKey;
  /** Empty, the dates of each period or what it is. */
  readonly name: string;
}

export const HEIGHTS = ["tight", "roomy"] as const;
export type RowHeight = (typeof HEIGHTS)[number];

/** What goes before each name: itself as it is drawn, its color or nothing. */
export const MARKS = ["piece", "dot", "none"] as const;
export type Mark = (typeof MARKS)[number];

/** One color, or one of each part. */
export const PAINTS = ["one", "many"] as const;
export type Paint = (typeof PAINTS)[number];

/** How many lines there are at most; without a number, as many as fit. */
export const MIN_PARTS = 2;
export const MAX_PARTS = 24;

/** How many of what is inside them. */
export const MAX_INNER = 24;

export interface PartsOptions extends ValueForm {
  /** How the figure of now is called; empty, its dates or the name of the measure. */
  readonly nowName: string;
  /** And that of what it is compared with. */
  readonly comparedName: string;
  readonly showPeriods: boolean;
  readonly goodWhen: GoodWhen;
  readonly judgeOpenPeriod: boolean;
  /** Those of the percentage of a change; `null`, automatic. */
  readonly changeDecimals: number | null;
  readonly showTotal: boolean;
  /** Empty: «Total», or what it is. */
  readonly totalLabel: string;
  readonly totalChange: ChangeSaid;
  readonly facts: readonly FactChoice[];
  readonly showList: boolean;
  readonly columns: readonly ColumnChoice[];
  readonly rows: RowHeight;
  readonly order: Order;
  readonly maxParts: number | null;
  /** What several parts together are called; empty, «Otras». */
  readonly restName: string;
  /** And those there were before and are not there now; empty, «Ya no están». */
  readonly goneName: string;
  readonly mark: Mark;
  /** What is inside each part, when there is a second dimension. */
  readonly showWithin: boolean;
  /** Empty, «Mayores cambios» or «Los mayores». */
  readonly withinName: string;
  readonly withinOrder: InnerOrder;
  /** Without a number, as many as fit. */
  readonly withinRows: number | null;
  readonly paint: Paint;
  readonly accent: Accent;
  readonly names: readonly NameLook[];
  readonly showCard: boolean;
  readonly cardBefore: boolean;
  readonly cardChange: boolean;
  readonly cardShare: boolean;
  /** How much of what the whole changed is of the part. */
  readonly cardPart: boolean;
}

const fact = (says: FactKey): FactChoice => ({ says, name: "", detail: true });
const column = (says: ColumnKey): ColumnChoice => ({ says, name: "" });

export const PARTS_DEFAULTS: PartsOptions = {
  ...DEFAULT_FORM,
  nowName: "",
  comparedName: "",
  showPeriods: true,
  // Whether going up is good depends on what it is about: whoever builds the page says it.
  goodWhen: "neither",
  judgeOpenPeriod: false,
  changeDecimals: null,
  showTotal: true,
  totalLabel: "",
  totalChange: "percent",
  facts: [fact("up"), fact("down"), fact("half"), fact("over"), fact("under")],
  showList: true,
  columns: [column("value"), column("share"), column("change"), column("percent")],
  rows: "tight",
  order: "largest",
  maxParts: null,
  restName: "",
  goneName: "",
  mark: "piece",
  showWithin: true,
  withinName: "",
  withinOrder: "change",
  withinRows: null,
  paint: "one",
  accent: "chart1",
  names: [],
  showCard: true,
  cardBefore: true,
  cardChange: true,
  cardShare: true,
  cardPart: true,
};

const itemsOf = (value: unknown, max: number): readonly unknown[] | null =>
  Array.isArray(value) && value.length <= max ? value : null;
const word = (value: unknown): string => textOf(value, MAX_WORD)?.trim() ?? "";
/** A whole number, or none. */
const countOf = (value: unknown, min: number, max: number): number | null => {
  const found = intOf(value, min, max, -1);
  return found < 0 ? null : found;
};

/** What the viewer delivers already validated, with its own value if one is missing. */
export function readPartsOptions(options: unknown): PartsOptions {
  const of = PARTS_DEFAULTS;
  const given = (name: keyof PartsOptions) => option(options, name);
  const pick = <T extends string>(list: readonly T[], name: keyof PartsOptions, fallback: T): T =>
    choice(list, given(name), fallback);
  const yes = (name: keyof PartsOptions, fallback: boolean) => flag(given(name), fallback);
  return {
    ...formOf(options),
    nowName: word(given("nowName")),
    comparedName: word(given("comparedName")),
    showPeriods: yes("showPeriods", of.showPeriods),
    goodWhen: pick(GOOD_WHEN, "goodWhen", of.goodWhen),
    judgeOpenPeriod: yes("judgeOpenPeriod", of.judgeOpenPeriod),
    changeDecimals: countOf(given("changeDecimals"), 0, MAX_DECIMALS),
    showTotal: yes("showTotal", of.showTotal),
    totalLabel: word(given("totalLabel")),
    totalChange: pick(CHANGES, "totalChange", of.totalChange),
    facts:
      itemsOf(given("facts"), MAX_FACTS)?.map((item) => ({
        says: choice(FACTS, option(item, "says"), NEW_FACT),
        name: word(option(item, "name")),
        detail: flag(option(item, "detail"), true),
      })) ?? of.facts,
    showList: yes("showList", of.showList),
    columns:
      itemsOf(given("columns"), MAX_COLUMNS)?.map((item) => ({
        says: choice(COLUMNS, option(item, "says"), NEW_COLUMN),
        name: word(option(item, "name")),
      })) ?? of.columns,
    rows: pick(HEIGHTS, "rows", of.rows),
    order: pick(ORDERS, "order", of.order),
    maxParts: countOf(given("maxParts"), MIN_PARTS, MAX_PARTS),
    restName: word(given("restName")),
    goneName: word(given("goneName")),
    mark: pick(MARKS, "mark", of.mark),
    showWithin: yes("showWithin", of.showWithin),
    withinName: word(given("withinName")),
    withinOrder: pick(INNER_ORDERS, "withinOrder", of.withinOrder),
    withinRows: countOf(given("withinRows"), 1, MAX_INNER),
    paint: pick(PAINTS, "paint", of.paint),
    accent: pick(ACCENTS, "accent", of.accent),
    names: readLooks(given("names")),
    showCard: yes("showCard", of.showCard),
    cardBefore: yes("cardBefore", of.cardBefore),
    cardChange: yes("cardChange", of.cardChange),
    cardShare: yes("cardShare", of.cardShare),
    cardPart: yes("cardPart", of.cardPart),
  };
}
