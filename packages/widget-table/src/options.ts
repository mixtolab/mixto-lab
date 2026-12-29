/**
 * The table options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same (ADR 0173 and 0191).
 */
import {
  ABBREVIATE,
  type Abbreviate,
  ACCENTS,
  type Accent,
  choice,
  decimalsOf,
  FORMATS,
  type FormatChoice,
  flag,
  GOOD_WHEN,
  type GoodWhen,
  option,
} from "@mixto/widgets-kit/choices";

/** Cap of columns of a table: the `max` of the `columns` slot. */
export const MAX_COLUMNS = 30;
/** Maximum length of the name the person gives a column. */
export const MAX_LABEL_LENGTH = 60;
/** Cap of conditional formatting rules of a column. */
export const MAX_RULES = 4;
/** Rows per page: the least and the most that can be asked for. */
export const MIN_PAGE_SIZE = 5;
export const MAX_PAGE_SIZE = 500;
export const DEFAULT_PAGE_SIZE = 25;

/**
 * How a cell is drawn. `auto`: the written value. `bar`: the value and a bar against the largest of
 * its column. `change`: the change against its comparison measure. `link`: a link. `trend`: the
 * row's sparkline (additional `trend` shape).
 */
export const DISPLAYS_V1 = ["auto", "bar", "change", "link", "trend"] as const;
/**
 * Since version 3 (ADR 0243): `status`, the value as a status, and `progress`, how much was
 * advanced.
 */
export const DISPLAYS_V3 = [...DISPLAYS_V1, "status", "progress"] as const;
/** Since version 5 (ADR 0296): `tile` and `avatar`, a name with its mark. */
export const DISPLAYS = [...DISPLAYS_V3, "tile", "avatar"] as const;
export type Display = (typeof DISPLAYS)[number];

/** The tone of a status: the theme's status ones, or none. */
export const MARK_TONES = ["neutral", "success", "warning", "danger"] as const;
export type MarkTone = (typeof MARK_TONES)[number];

/** The icons a status can carry: a closed list of the app's set. */
export const MARK_ICONS = [
  "dot",
  "check",
  "success",
  "alert",
  "danger",
  "clock",
  "info",
  "minus",
  "arrowUp",
  "arrowDown",
  "lock",
  "close",
] as const;
export type MarkIcon = (typeof MARK_ICONS)[number];

/** Cap of values with their own status of a column, and the length of each one. */
export const MAX_MARKS = 30;
export const MAX_MARK_LENGTH = 200;

/** Which way it aligns. `auto`: numbers to the right, the rest to the left. */
export const ALIGNS = ["auto", "start", "end"] as const;
export type Align = (typeof ALIGNS)[number];

/** When a conditional formatting rule is met, against its value. */
export const RULE_WHEN = ["above", "atLeast", "below", "atMost"] as const;
export type RuleWhen = (typeof RULE_WHEN)[number];

/** The tone a rule sets: a theme status color, never a free one. */
export const RULE_TONES = ["success", "warning", "danger"] as const;
export type RuleTone = (typeof RULE_TONES)[number];

/** How rows are gone through: all with scrolling (only the visible ones are drawn) or by pages. */
export const ROW_MODES = ["scroll", "pages"] as const;
export type RowMode = (typeof ROW_MODES)[number];

/** The maximum height of the scrolling area. */
export const HEIGHTS = ["short", "medium", "tall"] as const;
export type Height = (typeof HEIGHTS)[number];

/** The table on a phone (D4): one card per row, or the table with the first column fixed. */
export const PHONE_MODES = ["cards", "pinned"] as const;
export type PhoneMode = (typeof PHONE_MODES)[number];

export interface Rule {
  readonly when: RuleWhen;
  readonly value: number;
  readonly tone: RuleTone;
}

/** How an exact value of a status column looks: whoever builds the page chooses it. */
export interface Mark {
  /** The value as it comes in the data; empty, what is missing. */
  readonly value: string;
  readonly tone: MarkTone;
  readonly icon: MarkIcon;
}

/** What the person adjusts of a column. They go in the order of the `columns` slot. */
export interface ColumnOptions {
  /** Its name. Empty: that of its field. */
  readonly label: string;
  readonly format: FormatChoice;
  /** `null`: those of the dataset column. */
  readonly decimals: number | null;
  readonly display: Display;
  readonly align: Align;
  /** Which field of the `against` slot it is compared with (its place). `null`: with none. */
  readonly against: number | null;
  readonly goodWhen: GoodWhen;
  /** The color of the bar and of the sparkline, within the theme palette. */
  readonly accent: Accent;
  /** Conditional formatting: the first rule that is met wins. */
  readonly rules: readonly Rule[];
  /** Starts hidden; whoever looks can show it if the table lets columns be chosen. */
  readonly hidden: boolean;
  /**
   * The states of `status`, by value; what is not there uses the rules, or is left without tone.
   */
  readonly marks: readonly Mark[];
  /**
   * In `progress` without comparison: the value that is 100 %. `null`: 1 (the data is already a
   * fraction).
   */
  readonly full: number | null;
}

export const DEFAULT_COLUMN: ColumnOptions = {
  label: "",
  format: "auto",
  decimals: null,
  display: "auto",
  align: "auto",
  against: null,
  goodWhen: "up",
  accent: "chart1",
  rules: [],
  hidden: false,
  marks: [],
  full: null,
};

export interface TableOptions {
  readonly columns: readonly ColumnOptions[];
  readonly abbreviate: Abbreviate;
  readonly rows: RowMode;
  readonly pageSize: number;
  readonly height: Height;
  readonly phone: PhoneMode;
  /** The first column stays in sight on scrolling sideways. */
  readonly pinFirst: boolean;
  /** Whoever looks can sort by a column. */
  readonly sortable: boolean;
  /** The totals row, if the page brings the additional `totals` shape. */
  readonly showTotals: boolean;
  /** Each column's name carries the icon of what it holds. */
  readonly headerIcons: boolean;
  /** Whoever looks can hide and show columns. */
  readonly chooseColumns: boolean;
  /** The groups start open. */
  readonly expanded: boolean;
  /** Whoever looks can search the rows. */
  readonly search: boolean;
  /** Whoever looks can filter by column. */
  readonly columnFilters: boolean;
  /** Whoever looks can choose rows. */
  readonly selectable: boolean;
  /** The first measure column without another form asked for carries its bar. */
  readonly bars: boolean;
  /** Figures compared with another period say how much they changed. */
  readonly showChange: boolean;
  /** Say which dates it compares with, and judge the change with the unfinished period. */
  readonly showPeriods: boolean;
  readonly judgeOpenPeriod: boolean;
}

export const DEFAULT_OPTIONS: TableOptions = {
  columns: [],
  // In a table figures are compared between rows: whole, not abbreviated.
  abbreviate: "never",
  rows: "scroll",
  pageSize: DEFAULT_PAGE_SIZE,
  height: "medium",
  phone: "cards",
  pinFirst: true,
  sortable: true,
  showTotals: true,
  headerIcons: true,
  chooseColumns: true,
  expanded: false,
  search: true,
  columnFilters: true,
  selectable: true,
  bars: true,
  showChange: true,
  showPeriods: true,
  judgeOpenPeriod: false,
};

const text = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback);

function whole(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

function readRule(given: unknown): Rule | null {
  const value = option(given, "value");
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return {
    when: choice(RULE_WHEN, option(given, "when"), "above"),
    value,
    tone: choice(RULE_TONES, option(given, "tone"), "success"),
  };
}

function readMark(given: unknown): Mark | null {
  const value = option(given, "value");
  if (typeof value !== "string" || value.length > MAX_MARK_LENGTH) return null;
  return {
    value,
    tone: choice(MARK_TONES, option(given, "tone"), "neutral"),
    icon: choice(MARK_ICONS, option(given, "icon"), "dot"),
  };
}

function readColumn(given: unknown): ColumnOptions {
  const rules = option(given, "rules");
  const marks = option(given, "marks");
  const full = option(given, "full");
  return {
    label: text(option(given, "label"), DEFAULT_COLUMN.label),
    format: choice(FORMATS, option(given, "format"), DEFAULT_COLUMN.format),
    decimals: decimalsOf(option(given, "decimals")),
    display: choice(DISPLAYS, option(given, "display"), DEFAULT_COLUMN.display),
    align: choice(ALIGNS, option(given, "align"), DEFAULT_COLUMN.align),
    against: whole(option(given, "against"), 0, MAX_COLUMNS - 1),
    goodWhen: choice(GOOD_WHEN, option(given, "goodWhen"), DEFAULT_COLUMN.goodWhen),
    accent: choice(ACCENTS, option(given, "accent"), DEFAULT_COLUMN.accent),
    rules: Array.isArray(rules)
      ? rules.slice(0, MAX_RULES).flatMap((rule) => readRule(rule) ?? [])
      : DEFAULT_COLUMN.rules,
    hidden: flag(option(given, "hidden"), DEFAULT_COLUMN.hidden),
    marks: Array.isArray(marks)
      ? marks.slice(0, MAX_MARKS).flatMap((mark) => readMark(mark) ?? [])
      : DEFAULT_COLUMN.marks,
    full: typeof full === "number" && Number.isFinite(full) && full > 0 ? full : null,
  };
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): TableOptions {
  const columns = option(options, "columns");
  return {
    columns: Array.isArray(columns)
      ? columns.slice(0, MAX_COLUMNS).map(readColumn)
      : DEFAULT_OPTIONS.columns,
    abbreviate: choice(ABBREVIATE, option(options, "abbreviate"), DEFAULT_OPTIONS.abbreviate),
    rows: choice(ROW_MODES, option(options, "rows"), DEFAULT_OPTIONS.rows),
    pageSize:
      whole(option(options, "pageSize"), MIN_PAGE_SIZE, MAX_PAGE_SIZE) ?? DEFAULT_OPTIONS.pageSize,
    height: choice(HEIGHTS, option(options, "height"), DEFAULT_OPTIONS.height),
    phone: choice(PHONE_MODES, option(options, "phone"), DEFAULT_OPTIONS.phone),
    pinFirst: flag(option(options, "pinFirst"), DEFAULT_OPTIONS.pinFirst),
    sortable: flag(option(options, "sortable"), DEFAULT_OPTIONS.sortable),
    showTotals: flag(option(options, "showTotals"), DEFAULT_OPTIONS.showTotals),
    headerIcons: flag(option(options, "headerIcons"), DEFAULT_OPTIONS.headerIcons),
    chooseColumns: flag(option(options, "chooseColumns"), DEFAULT_OPTIONS.chooseColumns),
    expanded: flag(option(options, "expanded"), DEFAULT_OPTIONS.expanded),
    search: flag(option(options, "search"), DEFAULT_OPTIONS.search),
    columnFilters: flag(option(options, "columnFilters"), DEFAULT_OPTIONS.columnFilters),
    selectable: flag(option(options, "selectable"), DEFAULT_OPTIONS.selectable),
    bars: flag(option(options, "bars"), DEFAULT_OPTIONS.bars),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    showPeriods: flag(option(options, "showPeriods"), DEFAULT_OPTIONS.showPeriods),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), DEFAULT_OPTIONS.judgeOpenPeriod),
  };
}
