/**
 * The options of the bridge, read in the browser without Zod. The lists and limits are the same ones
 * the schema of `index.ts` uses; `options.test.ts` checks that both give the same. How its parts are
 * named, compared and written is read as in the other widgets of parts.
 */
import { choice, flag, option } from "@mixto/widgets-kit/choices";
import {
  countOf,
  HEIGHTS,
  itemsOf,
  PARTS_DEFAULTS,
  type PartsOptions,
  type RowHeight,
  readPartsOptions,
  wordOf,
} from "@mixto/widgets-kit/parts/options";
import { SERIES_COLORS } from "@mixto/widgets-kit/series";
import type { SubtotalChoice } from "./path";

/** Which causes go first; `auto`, dates and steps as they come and the rest by how much they weigh. */
export const ORDERS = ["auto", "size", "up", "down", "given", "name"] as const;
export type BridgeOrder = (typeof ORDERS)[number];

export const DIRECTIONS = ["auto", "lying", "standing"] as const;
export type Direction = (typeof DIRECTIONS)[number];

/** Whether the scale has zero in it. */
export const FROM_ZERO = ["auto", "always", "never"] as const;
export type FromZero = (typeof FROM_ZERO)[number];

/** Which ones have the whole of their color. */
export const FULL = ["largest", "all", "none"] as const;
export type Full = (typeof FULL)[number];

/** What is said of each cause beside its name. */
export const COLUMNS = ["value", "before", "percent", "part"] as const;
export type BridgeColumn = (typeof COLUMNS)[number];
export const NEW_COLUMN: BridgeColumn = "before";
export const MAX_COLUMNS = 4;
export interface ColumnChoice {
  readonly says: BridgeColumn;
  /** Empty, the dates of each period or what it is. */
  readonly name: string;
}

export const MIN_STEPS = 2;
export const MAX_STEPS = 24;
export const MAX_SUBTOTALS = 8;
export const MAX_AFTER = 200;

export type SeriesColor = (typeof SERIES_COLORS)[number];

export interface BridgeOptions extends PartsOptions {
  readonly order: BridgeOrder;
  /** What does not fit goes in one line, that can be opened. */
  readonly gather: boolean;
  /** Without a number, as many as fit. */
  readonly maxSteps: number | null;
  /** What is inside each cause can be seen. */
  readonly showInside: boolean;
  readonly subtotals: readonly SubtotalChoice[];
  readonly direction: Direction;
  /** What goes from one end to the other, painted behind the causes. */
  readonly showBand: boolean;
  readonly showLinks: boolean;
  readonly rows: RowHeight;
  /** `auto`: by whether it is good. */
  readonly upColor: SeriesColor;
  readonly downColor: SeriesColor;
  readonly full: Full;
  readonly fromZero: FromZero;
  readonly showScale: boolean;
  readonly showChange: boolean;
  readonly showPercent: boolean;
  readonly showSums: boolean;
  /** Empty: «Suben» and «Bajan», or «Suman» and «Restan». */
  readonly upName: string;
  readonly downName: string;
  readonly columns: readonly ColumnChoice[];
  /** From how much to how much it went, in the details. */
  readonly cardFigures: boolean;
}

export const DEFAULT_OPTIONS: BridgeOptions = {
  ...PARTS_DEFAULTS,
  order: "auto",
  gather: true,
  maxSteps: null,
  showInside: true,
  subtotals: [],
  direction: "auto",
  showBand: true,
  showLinks: true,
  rows: "tight",
  upColor: "auto",
  downColor: "auto",
  full: "largest",
  fromZero: "auto",
  showScale: true,
  showChange: true,
  showPercent: true,
  showSums: true,
  upName: "",
  downName: "",
  columns: [
    { says: "value", name: "" },
    { says: "percent", name: "" },
  ],
  cardFigures: true,
};

/** What the viewer delivers already validated, with its own value if one is missing. */
export function readOptions(options: unknown): BridgeOptions {
  const of = DEFAULT_OPTIONS;
  const pick = <T extends string>(list: readonly T[], name: string, fallback: T): T =>
    choice(list, option(options, name), fallback);
  const yes = (name: string, fallback: boolean) => flag(option(options, name), fallback);
  return {
    ...readPartsOptions(options, of),
    order: pick(ORDERS, "order", of.order),
    gather: yes("gather", of.gather),
    maxSteps: countOf(option(options, "maxSteps"), MIN_STEPS, MAX_STEPS),
    showInside: yes("showInside", of.showInside),
    subtotals:
      itemsOf(option(options, "subtotals"), MAX_SUBTOTALS)?.map((item) => {
        const after = option(item, "after");
        return {
          after: typeof after === "string" ? after : "",
          name: wordOf(option(item, "name")),
        };
      }) ?? of.subtotals,
    direction: pick(DIRECTIONS, "direction", of.direction),
    showBand: yes("showBand", of.showBand),
    showLinks: yes("showLinks", of.showLinks),
    rows: pick(HEIGHTS, "rows", of.rows),
    upColor: pick(SERIES_COLORS, "upColor", of.upColor),
    downColor: pick(SERIES_COLORS, "downColor", of.downColor),
    full: pick(FULL, "full", of.full),
    fromZero: pick(FROM_ZERO, "fromZero", of.fromZero),
    showScale: yes("showScale", of.showScale),
    showChange: yes("showChange", of.showChange),
    showPercent: yes("showPercent", of.showPercent),
    showSums: yes("showSums", of.showSums),
    upName: wordOf(option(options, "upName")),
    downName: wordOf(option(options, "downName")),
    columns:
      itemsOf(option(options, "columns"), MAX_COLUMNS)?.map((item) => ({
        says: choice(COLUMNS, option(item, "says"), NEW_COLUMN),
        name: wordOf(option(item, "name")),
      })) ?? of.columns,
    cardFigures: yes("cardFigures", of.cardFigures),
  };
}
