/**
 * The table options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same (ADR 0173 and 0191).
 */
import {
  ACCENTS,
  type Accent,
  ABBREVIATE as ANY_ABBREVIATE,
  choice,
  decimalsOf,
  FORMATS,
  type FormatChoice,
  flag,
  GOOD_WHEN,
  type GoodWhen,
  option,
} from "@mixto/widgets-kit/choices";
import { type NameLook, readLooks } from "@mixto/widgets-kit/names";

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
export const DISPLAYS_V5 = [...DISPLAYS_V3, "tile", "avatar"] as const;
/**
 * Since version 6 (ADR 0311): `glyph` and `square`, a name with its drawing or only its color; and
 * `balance`, the row over time as small columns, up or down from zero.
 */
export const DISPLAYS_V6 = [...DISPLAYS_V5, "glyph", "square", "balance"] as const;
/** Since version 8 (ADR 0399): `plain`, only the value, also in the column that would carry a bar. */
export const DISPLAYS = [...DISPLAYS_V6, "plain"] as const;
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

/** How the table looks: with a line between columns, or only between rows and with more air. */
/** When a figure is written short. `fit`: in the compact look, if the columns do not fit whole. */
export const ABBREVIATE = ["fit", ...ANY_ABBREVIATE] as const;
export type Shorten = (typeof ABBREVIATE)[number];

export const LOOKS_V6 = ["lines", "plain"] as const;
/**
 * Since version 9 (ADR 0450): `compact`, where many rows and columns fit and the column they are
 * sorted by is the one that is seen first.
 */
export const LOOKS = ["compact", ...LOOKS_V6] as const;
export type TableLook = (typeof LOOKS)[number];

/** What touching a row does. `auto`: what the page says and, if it says nothing, it opens. */
export const TOUCHES = ["auto", "open", "filter", "nothing"] as const;
export type Touch = (typeof TOUCHES)[number];

/** When the search is there. `auto`: with more rows than are seen at a glance. */
export const SEARCHES = ["auto", "always", "never"] as const;
export type Search = (typeof SEARCHES)[number];
/** Up to how many rows are seen at a glance. */
export const AT_A_GLANCE = 12;

/**
 * What is told of a figure besides itself, on pointing at it or opening its row, and of a column on
 * pointing at its name (`high`, `low`, `missing`).
 */
export const FACTS = [
  "before",
  "change",
  "left",
  "rank",
  "median",
  "share",
  "high",
  "low",
  "missing",
] as const;
export type Fact = (typeof FACTS)[number];
export interface FactChoice {
  readonly says: Fact;
  /** What it is called. Empty: the word of the table. */
  readonly name: string;
}

/** What of a column the rows are sorted by: its figure, or how much it changed. */
export const SORTS_OF = ["value", "change"] as const;
export type SortOf = (typeof SORTS_OF)[number];

/** What a column says when it is compared with another period. */
export const SHOWS = ["both", "value", "change"] as const;
export type Shows = (typeof SHOWS)[number];

/**
 * How a change is said. `auto`: in percent, and between two percentages in points. `percent`: always
 * as a part of what it was. `difference`: what there is between one and the other.
 */
export const CHANGES_AS = ["auto", "percent", "difference"] as const;
export type ChangeAs = (typeof CHANGES_AS)[number];

/** How wide a column is. `auto`: what its longest value asks for. */
export const WIDTHS = ["auto", "narrow", "medium", "wide"] as const;
export type Width = (typeof WIDTHS)[number];

/** How much room each row has. `auto`: that of the look of the table. */
export const ROW_SPACES = ["auto", "tight", "loose"] as const;
export type RowSpace = (typeof ROW_SPACES)[number];

/** Which way the rows go when the page opens. */
export const DIRECTIONS = ["ascending", "descending"] as const;
export type Direction = (typeof DIRECTIONS)[number];

/** Where the total goes: under the rows, or over them. */
export const TOTALS_PLACES = ["end", "start"] as const;
export type TotalsPlace = (typeof TOTALS_PLACES)[number];

/** Cap of the views of a table. */
export const MAX_VIEWS = 5;
/** How far the bar of a progress may go: this many times its goal. */
export const MAX_UP_TO = 10;

export interface Rule {
  readonly when: RuleWhen;
  readonly value: number;
  readonly tone: RuleTone;
  /** What a status says when the rule is met. Empty: the value. */
  readonly label: string;
}

/** Some of the rows, with a name: those whose `column` meets a condition (ADR 0311). */
export interface TableView {
  readonly label: string;
  /** The place of the column in the `columns` slot. */
  readonly column: number;
  readonly when: RuleWhen;
  readonly value: number;
}

/** How an exact value of a status column looks: whoever builds the page chooses it. */
export interface Mark {
  /** The value as it comes in the data; empty, what is missing. */
  readonly value: string;
  readonly tone: MarkTone;
  readonly icon: MarkIcon;
}

/** What the person sets of a column. They go in the order of the `columns` slot. */
export interface ColumnOptions {
  /** Its name. Empty: that of its field. */
  readonly label: string;
  /** What it has in common with those beside it, written over them once. */
  readonly group: string;
  readonly format: FormatChoice;
  /** `null`: those of the dataset column. */
  readonly decimals: number | null;
  readonly display: Display;
  readonly align: Align;
  /** Which field of the `against` slot it is compared with (its place). `null`: with none. */
  readonly against: number | null;
  readonly goodWhen: GoodWhen;
  /** Compared with another period: its figure, how much it changed, or both. */
  readonly shows: Shows;
  readonly changeAs: ChangeAs;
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
  /** How each name looks, in `tile`, `glyph` and `square`. */
  readonly names: readonly NameLook[];
  /** The value carries its sign also when it is positive. */
  readonly signed: boolean;
  /** The column whose value the rules look at (its place). `null`: this one. */
  readonly toneBy: number | null;
  /**
   * How far the bar of a progress goes, in times its goal: with more than 1 there is room for what
   * went over, and a mark where the goal is. `null`: up to the goal.
   */
  readonly upTo: number | null;
  readonly width: Width;
  /** Its total is written in the row of totals, and its subtotal in that of each group. */
  readonly total: boolean;
}

export const DEFAULT_COLUMN: ColumnOptions = {
  label: "",
  group: "",
  format: "auto",
  decimals: null,
  display: "auto",
  align: "auto",
  against: null,
  goodWhen: "up",
  shows: "both",
  changeAs: "auto",
  accent: "chart1",
  rules: [],
  hidden: false,
  marks: [],
  full: null,
  names: [],
  signed: false,
  toneBy: null,
  upTo: null,
  width: "auto",
  total: true,
};

export interface TableOptions {
  readonly look: TableLook;
  /** The names of the columns are drawn; if not, only a screen reader says them. */
  readonly showHeader: boolean;
  /** Whoever looks goes from one to another; the first one opens. */
  readonly views: readonly TableView[];
  readonly columns: readonly ColumnOptions[];
  readonly abbreviate: Shorten;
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
  readonly totalsPlace: TotalsPlace;
  /** What the total is called. Empty: «Total», and which one it is while something is filtered. */
  readonly totalsName: string;
  /** The column the rows start sorted by (its place). `null`: as they arrive. */
  readonly sortBy: number | null;
  readonly sortDirection: Direction;
  readonly sortOf: SortOf;
  readonly rowSpace: RowSpace;
  readonly touch: Touch;
  /** Each row starts with the initials of a name, to find it before reading it. */
  readonly initials: boolean;
  /** The column whose name they are of (its place). `null`: the first one. */
  readonly initialsOf: number | null;
  /** Behind the column the rows are sorted by goes the outline its figures draw. */
  readonly silhouette: boolean;
  readonly silhouetteColor: Accent;
  /** A card follows the pointer, with what is told of each figure. */
  readonly showCard: boolean;
  /** What is told, in its order. What is not here is not said. */
  readonly facts: readonly FactChoice[];
  /** One row yes and one no carry a tint. */
  readonly striped: boolean;
  /** The name of a group says how many rows it has. */
  readonly groupCount: boolean;
  /** Each column's name carries the icon of what it holds. */
  readonly headerIcons: boolean;
  /** The sparklines of the rows curve between their points. */
  readonly smooth: boolean;
  /** Whoever looks can hide and show columns. */
  readonly chooseColumns: boolean;
  /** The groups start open. */
  readonly expanded: boolean;
  /** Whoever looks can search the rows. */
  readonly search: Search;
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
  look: "compact",
  showHeader: true,
  views: [],
  columns: [],
  // In a table figures are compared between rows: whole while there is room for them.
  abbreviate: "fit",
  rows: "scroll",
  pageSize: DEFAULT_PAGE_SIZE,
  height: "medium",
  phone: "cards",
  pinFirst: true,
  sortable: true,
  showTotals: true,
  totalsPlace: "start",
  totalsName: "",
  sortBy: null,
  sortDirection: "descending",
  sortOf: "value",
  rowSpace: "auto",
  touch: "auto",
  initials: true,
  initialsOf: null,
  silhouette: true,
  silhouetteColor: "chart1",
  showCard: true,
  facts: FACTS.map((says) => ({ says, name: "" })),
  striped: false,
  groupCount: true,
  headerIcons: true,
  smooth: true,
  chooseColumns: true,
  expanded: false,
  search: "auto",
  columnFilters: true,
  selectable: false,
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
    label: text(option(given, "label"), ""),
  };
}

function readView(given: unknown): TableView | null {
  const value = option(given, "value");
  const column = whole(option(given, "column"), 0, MAX_COLUMNS - 1);
  const label = text(option(given, "label"), "");
  if (typeof value !== "number" || !Number.isFinite(value) || column === null || label === "") {
    return null;
  }
  return { label, column, when: choice(RULE_WHEN, option(given, "when"), "above"), value };
}

function readMark(given: unknown): Mark | null {
  // Left out, it is the one of what is missing.
  const value = option(given, "value") ?? "";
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
  const upTo = option(given, "upTo");
  return {
    label: text(option(given, "label"), DEFAULT_COLUMN.label),
    group: text(option(given, "group"), DEFAULT_COLUMN.group),
    format: choice(FORMATS, option(given, "format"), DEFAULT_COLUMN.format),
    decimals: decimalsOf(option(given, "decimals")),
    display: choice(DISPLAYS, option(given, "display"), DEFAULT_COLUMN.display),
    align: choice(ALIGNS, option(given, "align"), DEFAULT_COLUMN.align),
    against: whole(option(given, "against"), 0, MAX_COLUMNS - 1),
    goodWhen: choice(GOOD_WHEN, option(given, "goodWhen"), DEFAULT_COLUMN.goodWhen),
    shows: choice(SHOWS, option(given, "shows"), DEFAULT_COLUMN.shows),
    changeAs: choice(CHANGES_AS, option(given, "changeAs"), DEFAULT_COLUMN.changeAs),
    accent: choice(ACCENTS, option(given, "accent"), DEFAULT_COLUMN.accent),
    rules: Array.isArray(rules)
      ? rules.slice(0, MAX_RULES).flatMap((rule) => readRule(rule) ?? [])
      : DEFAULT_COLUMN.rules,
    hidden: flag(option(given, "hidden"), DEFAULT_COLUMN.hidden),
    marks: Array.isArray(marks)
      ? marks.slice(0, MAX_MARKS).flatMap((mark) => readMark(mark) ?? [])
      : DEFAULT_COLUMN.marks,
    full: typeof full === "number" && Number.isFinite(full) && full > 0 ? full : null,
    names: readLooks(option(given, "names")),
    signed: flag(option(given, "signed"), DEFAULT_COLUMN.signed),
    toneBy: whole(option(given, "toneBy"), 0, MAX_COLUMNS - 1),
    upTo: typeof upTo === "number" && upTo >= 1 && upTo <= MAX_UP_TO ? upTo : null,
    width: choice(WIDTHS, option(given, "width"), DEFAULT_COLUMN.width),
    total: flag(option(given, "total"), DEFAULT_COLUMN.total),
  };
}

function readFacts(given: unknown): readonly FactChoice[] {
  if (!Array.isArray(given)) return DEFAULT_OPTIONS.facts;
  return given.slice(0, FACTS.length).flatMap((one) => {
    const says = FACTS.find((fact) => fact === option(one, "says"));
    return says ? [{ says, name: text(option(one, "name"), "") }] : [];
  });
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): TableOptions {
  const columns = option(options, "columns");
  const views = option(options, "views");
  return {
    look: choice(LOOKS, option(options, "look"), DEFAULT_OPTIONS.look),
    showHeader: flag(option(options, "showHeader"), DEFAULT_OPTIONS.showHeader),
    views: Array.isArray(views)
      ? views.slice(0, MAX_VIEWS).flatMap((view) => readView(view) ?? [])
      : DEFAULT_OPTIONS.views,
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
    totalsPlace: choice(TOTALS_PLACES, option(options, "totalsPlace"), DEFAULT_OPTIONS.totalsPlace),
    totalsName: text(option(options, "totalsName"), DEFAULT_OPTIONS.totalsName),
    sortBy: whole(option(options, "sortBy"), 0, MAX_COLUMNS - 1),
    sortDirection: choice(
      DIRECTIONS,
      option(options, "sortDirection"),
      DEFAULT_OPTIONS.sortDirection,
    ),
    sortOf: choice(SORTS_OF, option(options, "sortOf"), DEFAULT_OPTIONS.sortOf),
    touch: choice(TOUCHES, option(options, "touch"), DEFAULT_OPTIONS.touch),
    initials: flag(option(options, "initials"), DEFAULT_OPTIONS.initials),
    initialsOf: whole(option(options, "initialsOf"), 0, MAX_COLUMNS - 1),
    silhouette: flag(option(options, "silhouette"), DEFAULT_OPTIONS.silhouette),
    silhouetteColor: choice(
      ACCENTS,
      option(options, "silhouetteColor"),
      DEFAULT_OPTIONS.silhouetteColor,
    ),
    showCard: flag(option(options, "showCard"), DEFAULT_OPTIONS.showCard),
    facts: readFacts(option(options, "facts")),
    rowSpace: choice(ROW_SPACES, option(options, "rowSpace"), DEFAULT_OPTIONS.rowSpace),
    striped: flag(option(options, "striped"), DEFAULT_OPTIONS.striped),
    groupCount: flag(option(options, "groupCount"), DEFAULT_OPTIONS.groupCount),
    headerIcons: flag(option(options, "headerIcons"), DEFAULT_OPTIONS.headerIcons),
    smooth: flag(option(options, "smooth"), DEFAULT_OPTIONS.smooth),
    chooseColumns: flag(option(options, "chooseColumns"), DEFAULT_OPTIONS.chooseColumns),
    expanded: flag(option(options, "expanded"), DEFAULT_OPTIONS.expanded),
    search: choice(SEARCHES, option(options, "search"), DEFAULT_OPTIONS.search),
    columnFilters: flag(option(options, "columnFilters"), DEFAULT_OPTIONS.columnFilters),
    selectable: flag(option(options, "selectable"), DEFAULT_OPTIONS.selectable),
    bars: flag(option(options, "bars"), DEFAULT_OPTIONS.bars),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    showPeriods: flag(option(options, "showPeriods"), DEFAULT_OPTIONS.showPeriods),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), DEFAULT_OPTIONS.judgeOpenPeriod),
  };
}
