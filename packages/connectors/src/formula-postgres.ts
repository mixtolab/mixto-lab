/**
 * The operations of a formula in Postgres (ADR 0228, point 9). Here and not in its connector
 * because the store of copies also uses them, which lives in the app database and knows no
 * connectors.
 *
 * A template that looks right usually fails at an edge: the whole list is tested against a real
 * database, with random formulas and comparing with the server's calculation.
 */
import type { SourceFormulas } from "./manifest";

/** The months since year 0. */
const months = (date: string) =>
  `(CAST(EXTRACT(YEAR FROM ${date}) AS integer) * 12 + CAST(EXTRACT(MONTH FROM ${date}) AS integer) - 1)`;
/** The weeks since year 0001, which starts on a Monday. */
const weeks = (date: string, shift: string) => `((${date} - DATE '0001-01-01' + ${shift}) / 7)`;
/** The days that go from the first of the week: 0 to 6. */
const intoWeek = (date: string, shift: string) =>
  `MOD(CAST(EXTRACT(ISODOW FROM ${date}) AS integer) - 1 + ${shift}, 7)`;
// `date_trunc` of a date would go through the session's zone: that is why it is removed first.
const start = (period: string) => `CAST(date_trunc('${period}', CAST({0} AS timestamp)) AS date)`;
const firstOfMonth = "make_date(CAST({0} AS integer), CAST({1} AS integer), 1)";

export const POSTGRES_FORMULAS = {
  exact: "CAST({0} AS numeric)",
  float: "CAST({0} AS double precision)",
  // The server takes an approximate to `numeric` by its 15 digits.
  fifteen: "CAST({0} AS numeric)",
  text: `(CAST({0} AS text) COLLATE "C")`,
  divide: "({0} / NULLIF({1}, 0))",
  // With `OFFSET 0` the inner table is not flattened.
  once: "(SELECT {1} FROM (SELECT {0} AS v OFFSET 0) AS {2})",
  barrier: "{0}\nOFFSET 0",

  round: "ROUND({0}, {1})",
  floor: "FLOOR({0})",
  ceiling: "CEILING({0})",
  truncate: "TRUNC({0})",
  whole: "CAST({0} AS integer)",

  concat: "({0} || {1})",
  length: "CHAR_LENGTH({0})",
  left: "LEFT({0}, {1})",
  right: "RIGHT({0}, {1})",
  mid: "SUBSTRING({0} FROM {1} FOR {2})",
  // The "C" collation only changes letters without an accent.
  upper: `(UPPER({0} COLLATE "und-x-icu") COLLATE "C")`,
  lower: `(LOWER({0} COLLATE "und-x-icu") COLLATE "C")`,
  contains: "(POSITION({1} IN {0}) > 0)",
  starts_with: "(LEFT({0}, CHAR_LENGTH({1})) = {1})",
  replace: "REPLACE({0}, {1}, {2})",
  // A text that is not a number: the conversion fails only if it gets to be done.
  too_long: "CAST(CAST('formula_text_too_long ' || {0} AS integer) AS text)",

  instant_clock:
    "CASE WHEN {0} AT TIME ZONE {1} BETWEEN TIMESTAMP '0001-01-01 00:00:00' " +
    "AND TIMESTAMP '9999-12-31 23:59:59.999999' THEN {0} AT TIME ZONE {1} END",
  clock_date: "CAST({0} AS date)",
  clock_hour: "EXTRACT(HOUR FROM {0})",
  year: "EXTRACT(YEAR FROM {0})",
  quarter: "EXTRACT(QUARTER FROM {0})",
  month: "EXTRACT(MONTH FROM {0})",
  day: "EXTRACT(DAY FROM {0})",
  weekday: `(${intoWeek("{0}", "{1}")} + 1)`,
  // The first `CASE` ensures the month exists before building it; the second, that it has that day.
  make_date:
    "CASE WHEN {0} = TRUNC({0}) AND {0} BETWEEN 1 AND 9999 AND {1} = TRUNC({1}) AND {1} BETWEEN 1 AND 12 " +
    `AND {2} = TRUNC({2}) THEN CASE WHEN {2} BETWEEN 1 AND EXTRACT(DAY FROM ${firstOfMonth} ` +
    `+ INTERVAL '1 month' - INTERVAL '1 day') THEN ${firstOfMonth} + (CAST({2} AS integer) - 1) END END`,
  week_start:
    `CASE WHEN {0} - DATE '0001-01-01' >= ${intoWeek("{0}", "{1}")} ` +
    `THEN {0} - ${intoWeek("{0}", "{1}")} END`,
  month_start: start("month"),
  quarter_start: start("quarter"),
  year_start: start("year"),
  // Whether the result fits is looked at before adding: the sum itself can fail.
  add_days: "CASE WHEN ({0} - DATE '0001-01-01') + {1} BETWEEN 0 AND 3652058 THEN {0} + {1} END",
  add_months:
    `CASE WHEN ${months("{0}")} + {1} BETWEEN 12 AND 119999 ` +
    "THEN CAST(CAST({0} AS timestamp) + make_interval(months => {1}) AS date) END",
  diff_days: "({1} - {0})",
  diff_weeks: `(${weeks("{1}", "{2}")} - ${weeks("{0}", "{2}")})`,
  diff_months: `(${months("{1}")} - ${months("{0}")})`,
  diff_quarters: `(${months("{1}")} / 3 - ${months("{0}")} / 3)`,
  diff_years: "(EXTRACT(YEAR FROM {1}) - EXTRACT(YEAR FROM {0}))",
} as const satisfies SourceFormulas;
