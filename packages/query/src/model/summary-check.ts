/**
 * Whether the copy of a summary gives the same as the copy of its detail (ADR 0307). It is asked
 * once, on saving the copy: `summary.ts` then trusts what the summary declares.
 *
 * Both tables are grouped by the columns the summary declares it groups by, with the counts it
 * declares, and the two results are compared: a group only one of them has, or a figure that is not
 * the same, is a difference. The summary is grouped too because that is how the engine reads it: it
 * can bring rows finer than what it declares, and its figures are always added up.
 *
 * - What is compared is what the engine lets answer, read with its same functions
 *   (`readDeclaration`, `countFits`): a column it never reads cannot give a wrong figure, and is not
 *   looked at.
 * - A date is cut as the engine cuts it. An instant goes to its day with the same reader and the same
 *   edges written in the statement, not with the zone rules of the database: at a midnight that
 *   repeats they do not give the same day.
 * - Everything is compared exactly. There is no tolerance to choose: a floating point column is not
 *   added from a summary.
 */
import {
  type CommonType,
  type QueryParam,
  quoteIdentifier,
  type Row,
  type SourceFormulas,
  type SqlDialect,
} from "@mixto/connectors";
import { AppError, type DatasetColumn, type DatasetSummaryOf, isAppError } from "@mixto/core";
import { dayNumber, fromDayNumber, isCalendarDate } from "../dates";
import { countFits, countKey, cutRules, readDeclaration, type SummaryColumn } from "./summary";
import {
  dateLiteral,
  dayStartLiteral,
  labelTree,
  MODEL_MAX_PERIODS,
  type PeriodLevel,
  periodStart,
} from "./time";

type NamedType = Pick<DatasetColumn, "name" | "type">;

/** A saved copy, where the statement reads it. */
export interface CheckedCopy {
  /** How a statement names its table, or the query over it that delivers its rows. */
  readonly from: string;
  /** The values of `from`, which goes once in each statement. */
  readonly params?: readonly QueryParam[] | undefined;
  /** Its columns as they were saved. */
  readonly columns: readonly { readonly name: string; readonly type: CommonType }[];
  /** The columns its published version declares: with them the engine decides what it answers. */
  readonly published: readonly NamedType[];
}

export interface SummaryCheck {
  readonly dialect: SqlDialect;
  readonly summaryOf: DatasetSummaryOf;
  readonly summary: CheckedCopy;
  readonly detail: CheckedCopy;
  /** Runs a statement where both tables are, and delivers its rows in their common form. */
  readonly read: (sql: string, params?: readonly QueryParam[]) => Promise<readonly Row[]>;
}

export interface SummaryProblem {
  /** The column of the summary. */
  readonly column: string;
  /** `groups_differ`: it has other groups than the detail. `figure_differs`: another figure. */
  readonly problem: "groups_differ" | "figure_differs";
}

export type SummaryVerdict =
  | { readonly kind: "same" }
  | { readonly kind: "different"; readonly problems: readonly SummaryProblem[] }
  /**
   * It cannot be said. `not_used`: with what it declares, the engine never answers with it.
   * `too_many_periods`: its dates fall in more periods than a statement can carry.
   */
  | { readonly kind: "unchecked"; readonly why: "not_used" | "too_many_periods" };

/** How many figures go in each statement: a database admits so many columns, and a summary more. */
const FIGURES_PER_STATEMENT = 200;
/** Up to how many different days of an instant are read to know in which periods it falls. */
const DAYS_MAX = 10 * MODEL_MAX_PERIODS;

/** A column to group by, read on each side. */
interface Key {
  readonly column: string;
  readonly detail: string;
  readonly summary: string;
}

/** A figure, read on each side. `null`: there is nothing to read, the rows are counted. */
interface Figure {
  readonly column: string;
  readonly detail: { readonly value: string | null; readonly gather: Gather };
  readonly summary: { readonly value: string; readonly gather: Gather };
}
/** How the values of a group are gathered. */
type Gather = (value: string) => string;

class TooManyPeriods extends Error {}

export async function checkSummary(input: SummaryCheck): Promise<SummaryVerdict> {
  const declared = readDeclaration({
    summaryOf: input.summaryOf,
    columns: input.summary.published,
  });
  if (declared === null) return { kind: "unchecked", why: "not_used" };
  const problems: SummaryProblem[] = [];
  const keys: Key[] = [];
  try {
    for (const [source, own] of declared.columns) {
      const key = await keyOf(input, source, own);
      if (key === "different") problems.push({ column: own.column, problem: "groups_differ" });
      else if (key !== null) keys.push(key);
    }
  } catch (error) {
    if (error instanceof TooManyPeriods) return { kind: "unchecked", why: "too_many_periods" };
    throw error;
  }
  const figures: Figure[] = [];
  for (const rule of input.summaryOf.columns) {
    if (rule.kind === "group") continue;
    // Of two columns that bring the same count, the engine reads one.
    if (declared.counts.get(countKey(rule.kind, rule.source)) !== rule.column) continue;
    const figure = figureOf(input, rule);
    if (figure === "different") problems.push({ column: rule.column, problem: "figure_differs" });
    else if (figure !== null) figures.push(figure);
  }
  if (problems.length > 0) return { kind: "different", problems };

  // At least one statement: the groups are compared even without figures.
  for (let from = 0; from === 0 || from < figures.length; from += FIGURES_PER_STATEMENT) {
    const some = figures.slice(from, from + FIGURES_PER_STATEMENT);
    const [row] = await input.read(comparison(input, keys, some), input.detail.params);
    if (row === undefined || row.length !== some.length + 1) {
      throw new AppError("internal", "The comparison of the summary did not answer");
    }
    if (from === 0 && Number(row[0] ?? 0) > 0) {
      problems.push(...keys.map(({ column }) => ({ column, problem: "groups_differ" as const })));
    }
    some.forEach(({ column }, i) => {
      if (Number(row[i + 1] ?? 0) > 0) problems.push({ column, problem: "figure_differs" });
    });
  }
  return problems.length > 0 ? { kind: "different", problems } : { kind: "same" };
}

// ── What is compared ──────────────────────────────────────────────────────────────────

const NUMBERS: ReadonlySet<CommonType> = new Set(["integer", "decimal", "float"]);
const EXACT: ReadonlySet<CommonType> = new Set(["integer", "decimal"]);
/** The types with a smallest and a largest that every database knows. */
const ORDERED: ReadonlySet<CommonType> = new Set([...NUMBERS, "date", "datetime", "time"]);

const typeIn = (columns: readonly { name: string; type: CommonType }[], name: string) =>
  columns.find((column) => column.name === name)?.type;

const castTo = (dialect: SqlDialect, type: "decimal" | "float" | "date") => (value: string) => {
  const fallback = { decimal: "numeric", float: "double precision", date: "date" };
  return `CAST(${value} AS ${dialect.parameterTypes?.[type] ?? fallback[type]})`;
};

/** How two saved columns are put in one same form to be compared, or `null` if they cannot be. */
function alike(
  dialect: SqlDialect,
  one: CommonType | undefined,
  other: CommonType | undefined,
): Gather | null {
  if (one === undefined || other === undefined) return null;
  if (EXACT.has(one) && EXACT.has(other)) return castTo(dialect, "decimal");
  if (NUMBERS.has(one) && NUMBERS.has(other)) return castTo(dialect, "float");
  if (one !== other) return null;
  // As text: an instant and a clock time are not the same even if they read alike.
  if (one === "datetime") return (value) => `CAST(${value} AS text)`;
  return (value) => value;
}

/**
 * A column the summary groups by. `null`: the engine does not read it, so it does not separate
 * groups. `different`: it was not even saved as the same thing.
 */
async function keyOf(
  input: SummaryCheck,
  source: string,
  own: SummaryColumn,
): Promise<Key | "different" | null> {
  const { dialect, detail, summary } = input;
  // Nobody can ask for a column the detail does not publish.
  if (typeIn(detail.published, source) === undefined) return null;
  const from = typeIn(detail.columns, source);
  const to = typeIn(summary.columns, own.column);
  const quoted = quoteIdentifier(dialect, source);
  const saved = quoteIdentifier(dialect, own.column);
  if (own.kind === "same") {
    const form = alike(dialect, from, to);
    if (form === null) return "different";
    return { column: own.column, detail: form(quoted), summary: form(saved) };
  }
  if (to !== "date") return "different";
  const key = (cut: string): Key => ({ column: own.column, detail: cut, summary: saved });
  const { zone } = own.cut;
  if (from === "date") return zone === null ? key(calendarCut(dialect, own, quoted)) : null;
  if (from !== "datetime") return "different";
  const [range] = await input.read(`SELECT MIN(${quoted}) FROM ${detail.from}`, detail.params);
  const first = range?.[0] ?? null;
  // Without any value, all its rows go in the group without a date.
  if (first === null) return key(castTo(dialect, "date")("NULL"));
  // An instant is cut in a zone and a clock time in none: otherwise the engine does not read it.
  const instant = String(first).endsWith("Z");
  if (instant !== (zone !== null)) return null;
  if (zone === null) return key(calendarCut(dialect, own, castTo(dialect, "date")(quoted)));
  return key(await instantCut(input, own, quoted, zone));
}

function template(dialect: SqlDialect, name: keyof SourceFormulas): string {
  const found = dialect.formulas?.[name];
  if (found === undefined) {
    throw new AppError("internal", `The store does not know how to write ${name}`);
  }
  return found;
}

/** An operation of the dialect with its slots filled. */
const fill = (dialect: SqlDialect, name: keyof SourceFormulas, ...args: readonly string[]) =>
  template(dialect, name).replace(/\{(\d)\}/g, (_, slot: string) => args[Number(slot)] ?? "NULL");

type Periods = SummaryColumn & { kind: "periods" };

/** The first day of the period a date falls in. It is only calendar: no zone takes part. */
function calendarCut(dialect: SqlDialect, own: Periods, day: string): string {
  const { cut } = own;
  /** The periods of a year that starts `months` after January. */
  const shifted = (name: "quarter_start" | "year_start", months: number) => {
    if (months === 0) return fill(dialect, name, day);
    const back = fill(dialect, "add_months", day, String(-months));
    return fill(dialect, "add_months", fill(dialect, name, back), String(months));
  };
  switch (cut.grain) {
    case "day":
      return day;
    case "week":
      return fill(dialect, "week_start", day, String((8 - cut.weekStart) % 7));
    case "month":
      return fill(dialect, "month_start", day);
    case "quarter":
      return shifted("quarter_start", (cut.yearStartMonth - 1) % 3);
    case "year":
      return shifted("year_start", cut.yearStartMonth - 1);
  }
}

/**
 * The first day of the period an instant falls in, in a zone, with the edges written as the engine
 * writes them. Only those of the periods that have rows are: a date far from the others (a year 1 or
 * 9999 put in the place of an empty one) does not make it write all the ones in between.
 */
async function instantCut(
  { dialect, detail, read }: SummaryCheck,
  own: Periods,
  quoted: string,
  zone: string,
): Promise<string> {
  const universal = fill(dialect, "clock_date", fill(dialect, "instant_clock", quoted, "'UTC'"));
  const rows = await read(
    `SELECT DISTINCT ${universal} AS d FROM ${detail.from} WHERE ${quoted} IS NOT NULL LIMIT ${DAYS_MAX + 1}`,
    detail.params,
  );
  if (rows.length > DAYS_MAX) throw new TooManyPeriods();
  const level: PeriodLevel = own.cut.grain;
  const rules = cutRules(own);
  const starts = new Set<string>();
  for (const [day] of rows) {
    if (!isCalendarDate(day)) continue;
    // In a zone it is, at most, the day before or the day after that of UTC.
    for (const shift of [-1, 0, 1]) {
      const start = startOf(dayNumber(day) + shift, level, rules);
      if (start !== null) starts.add(start);
    }
  }
  const ordered = [...starts].sort();
  if (ordered.length > MODEL_MAX_PERIODS) throw new TooManyPeriods();
  if (ordered.length === 0) return castTo(dialect, "date")("NULL");
  const labels = ordered.map((day) => dateLiteral(dialect, day));
  // Before the second one, the first; between two that do not touch there are no rows.
  const edges = ordered.slice(1).map((day) => dayStartLiteral(dialect, day, "instant", zone));
  return `CASE WHEN ${quoted} IS NOT NULL THEN ${labelTree(quoted, edges, labels)} END`;
}

/** The start of the period of a day, or `null` if it falls outside the calendar. */
function startOf(
  day: number,
  level: PeriodLevel,
  rules: ReturnType<typeof cutRules>,
): string | null {
  try {
    return periodStart(fromDayNumber(day), level, rules);
  } catch (error) {
    if (isAppError(error) && error.details.reason === "date_out_of_range") return null;
    throw error;
  }
}

/** A figure the summary brings. `null`: the engine does not read it. */
function figureOf(
  { dialect, detail, summary }: SummaryCheck,
  rule: Exclude<DatasetSummaryOf["columns"][number], { kind: "group" }>,
): Figure | "different" | null {
  const { column, kind, source } = rule;
  const own = typeIn(summary.published, column);
  const published = source === null ? "integer" : typeIn(detail.published, source);
  if (published === undefined || !countFits(kind, published, own)) return null;
  const from = source === null ? undefined : typeIn(detail.columns, source);
  const to = typeIn(summary.columns, column);
  const value = source === null ? null : quoteIdentifier(dialect, source);
  const saved = quoteIdentifier(dialect, column);
  const exact = castTo(dialect, "decimal");
  if (kind === "count") {
    if (to === undefined || !EXACT.has(to)) return "different";
    if (source !== null && from === undefined) return "different";
    return {
      column,
      detail: { value, gather: (one) => exact(`COUNT(${one})`) },
      // Without rows, or without any value, the engine reads a zero.
      summary: { value: saved, gather: (one) => exact(`COALESCE(SUM(${one}), 0)`) },
    };
  }
  if (from === undefined || to === undefined || value === null) return "different";
  if (kind === "sum") {
    if (!EXACT.has(from) || !EXACT.has(to)) return "different";
    const gather: Gather = (one) => exact(`SUM(${one})`);
    return { column, detail: { value, gather }, summary: { value: saved, gather } };
  }
  const form = ORDERED.has(from) ? alike(dialect, from, to) : null;
  if (form === null) return "different";
  const gather: Gather = (one) => form(`${kind === "min" ? "MIN" : "MAX"}(${one})`);
  return { column, detail: { value, gather }, summary: { value: saved, gather } };
}

// ── The statement ──────────────────────────────────────────────────────────────────────

/**
 * One row: whether some group is on one side only and, for each figure, whether in some group of
 * both it is not the same (1) or not (0; null without any group). Each side has a group at most once,
 * so of a figure there are two values: they are the same if both are missing, or if neither is and
 * the smallest is the largest.
 */
function comparison(
  { detail, summary }: SummaryCheck,
  keys: readonly Key[],
  figures: readonly Figure[],
): string {
  const side = (
    from: string,
    keyOfSide: (key: Key) => string,
    figureOfSide: (figure: Figure) => { value: string | null; gather: Gather },
  ) => {
    const read = figures.map(figureOfSide);
    const inside = [
      "1 AS one",
      ...keys.map((key, i) => `${keyOfSide(key)} AS k${i}`),
      ...read.flatMap(({ value }, i) => (value === null ? [] : [`${value} AS v${i}`])),
    ];
    const delivered = [
      "1 AS one",
      ...keys.map((_, i) => `s.k${i} AS k${i}`),
      ...read.map(({ value, gather }, i) => `${gather(value === null ? "*" : `s.v${i}`)} AS m${i}`),
    ];
    return `SELECT ${delivered.join(", ")} FROM (SELECT ${inside.join(", ")} FROM ${from}) s${grouped("s")}`;
  };
  // Without columns to group by, each side is one row, also without rows underneath.
  const grouped = (alias: string) =>
    keys.length === 0 ? "" : ` GROUP BY ${keys.map((_, i) => `${alias}.k${i}`).join(", ")}`;
  const pairs = [
    "COUNT(u.one) AS sides",
    ...figures.map(
      (_, i) => `COUNT(u.m${i}) AS c${i}, MIN(u.m${i}) AS a${i}, MAX(u.m${i}) AS b${i}`,
    ),
  ];
  const flags = [
    "MAX(CASE WHEN g.sides <> 2 THEN 1 ELSE 0 END)",
    ...figures.map(
      (_, i) =>
        `MAX(CASE WHEN g.sides = 2 AND (g.c${i} = 1 OR g.a${i} <> g.b${i}) THEN 1 ELSE 0 END)`,
    ),
  ];
  const both = [
    side(
      detail.from,
      (key) => key.detail,
      (figure) => figure.detail,
    ),
    side(
      summary.from,
      (key) => key.summary,
      (figure) => figure.summary,
    ),
  ];
  return `SELECT ${flags.join(", ")} FROM (SELECT ${pairs.join(", ")} FROM (${both.join(" UNION ALL ")}) u${grouped("u")}) g`;
}
