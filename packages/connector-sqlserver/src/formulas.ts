/**
 * The operations of a formula in SQL Server (ADR 0228, point 9, and ADR 0291).
 *
 * A `decimal` holds 38 digits. On adding or multiplying, the server removes decimals from the result without
 * warning if they do not fit. That is why every exact number always goes in the same type, 20 integer digits
 * and 18 decimals: adding two gives another one the same, and one that does not fit makes the query fail. A
 * product is assembled by parts (`multiply`).
 *
 * A condition is not a value: `flag` and `condition` go from one to the other. And on comparing two texts the
 * server ignores trailing spaces, so they are compared with something behind (`grouping.distinctText`).
 *
 * `upper` and `lower` are missing, because the server leaves letters like `ß` the same, and `instant_clock`,
 * because its time zones have other names.
 */
import type { ExactNumbers, SourceFormulas } from "@mixto/connectors";

/** One integer digit fewer than fit: the parts of a product have to fit too. */
export const EXACT_NUMBERS = { whole: 19, decimals: 18 } as const satisfies ExactNumbers;

const EXACT = "decimal(38,18)";
/** The text as `grouping.exactText`. */
export const EXACT_COLLATION = "Latin1_General_100_BIN2";
const text = (value: string) => `CAST(${value} AS nvarchar(max)) COLLATE ${EXACT_COLLATION}`;
/** With this collation, a letter outside the basic plane is a single one. */
const LETTERS = "COLLATE Latin1_General_100_CI_AS_SC";

/** The query fails, and only if that row gets to be calculated: `why` is not a number. */
const failing = (why: string, type: string) =>
  `CAST(CAST(CONCAT(N'no cabe: ', ${why}) AS int) AS ${type})`;

// ── The product of two exact ones ──

const whole = (value: string) => `CAST(ROUND(${value}, 0, 1) AS decimal(19,0))`;
const fraction = (value: string) => `CAST(${value} - ROUND(${value}, 0, 1) AS decimal(18,18))`;
/** Two of up to nine integer digits and nine decimals: the product fits whole. */
const isShort = (value: string) => `${value} = ROUND(${value}, 9) AND ABS(${value}) < 1000000000`;
const shortened = (value: string) => `CAST(${value} AS decimal(18,9))`;
/**
 * What comes out of multiplying the two decimal parts has 36: if they do not fit in 18, it fails.
 */
const SMALL_PRODUCT = `${fraction("{0}")} * ${fraction("{1}")}`;
const LONG_PRODUCT =
  `CAST(${whole("{0}")} * ${whole("{1}")} AS ${EXACT}) + ` +
  `CAST(${whole("{0}")} * ${fraction("{1}")} AS ${EXACT}) + ` +
  `CAST(${fraction("{0}")} * ${whole("{1}")} AS ${EXACT}) + CAST(${SMALL_PRODUCT} AS ${EXACT})`;

// ── The 15 digits of an approximate one ──
//
// `CONVERT(…, 3)` gives 17 digits, which are enough to know which of 15 to round to, except if the
// last two are a 50: the number may be exactly in the middle or a bit to one side. There the double of
// the number is compared with the odd number in the middle, with a product and its exact error
// (Dekker).

// Each step goes inside a `MAX`, which is that of a single value: without it, the server copies each
// calculation in all the places that use it (`once`), and a few comparisons no longer fit.

/**
 * `from` with the product `p` of `a` and `b`, and the halves of each one (`i`, `o`), which multiply without
 * error.
 */
const product = (from: string, alias: string) =>
  `(SELECT *, a * b AS p, 134217729 * a - (134217729 * a - a) AS i, ` +
  `134217729 * b - (134217729 * b - b) AS o FROM ${from}) AS ${alias}`;
/** What `p` lacks to be the exact product. */
const LOST = "(i * o - p + i * (b - o) + (a - i) * o + (a - i) * (b - o))";
/** A power of five, exact up to 22. */
const power5 = (exponent: string) => `CAST(POWER(CAST(5 AS decimal(38,0)), ${exponent}) AS float)`;
/** From 23 the power goes in two: first what goes beyond 22, and its error is added at the end. */
const TIE_FROM =
  "(SELECT MAX(j) AS j, MAX(a) AS a, MAX(m) AS m, MAX(b) AS b FROM " +
  "(SELECT c.j, c.x * POWER(CAST(2 AS float), c.j + 1) AS a, CAST(2 * c.n + 1 AS float) AS m, " +
  `${power5("CASE WHEN c.j > 22 THEN c.j - 22 ELSE 0 END")} AS b) AS d) AS d`;
const TIE_REST =
  `(SELECT MAX(j) AS j, MAX(a) AS x, MAX(m) AS m, MAX(${LOST}) AS e, ` +
  "MAX(CASE WHEN j < 0 THEN m ELSE p END) AS a, " +
  `MAX(${power5("CASE WHEN j > 22 THEN 22 ELSE ABS(j) END")}) AS b FROM ${product(TIE_FROM, "e")}) AS f`;
const TIE =
  "(SELECT CASE WHEN t > 0 OR (t = 0 AND c.n % 2 = 1) THEN 1 ELSE 0 END FROM (SELECT " +
  `MAX(CASE WHEN j < 0 THEN x - p - ${LOST} ELSE p - m + ${LOST} + e * b END) AS t ` +
  `FROM ${product(TIE_REST, "g")}) AS h)`;
/** The number as `q`, of 15 digits, times ten to the power of `-j`. */
const FIFTEEN_PARTS =
  "(SELECT MAX(q) AS q, MAX(j) AS j FROM " +
  `(SELECT c.n + CASE WHEN c.r <> 50 THEN c.r / 50 ELSE ${TIE} END AS q, c.j FROM ` +
  "(SELECT MAX(x) AS x, MAX(h / 100) AS n, MAX(h % 100) AS r, MAX(14 - z) AS j FROM " +
  "(SELECT x, CAST(STUFF(LEFT(s, 18), 2, 1, '') AS bigint) AS h, CAST(SUBSTRING(s, 20, 5) AS int) AS z FROM " +
  "(SELECT ABS({0}) AS x, CONVERT(varchar(30), ABS({0}), 3) AS s) AS a) AS b) AS c) AS k) AS k";
/**
 * Written with its 18 decimals. A very small one has more: it moves away from zero in the last one.
 */
const FIFTEEN_DIGITS =
  "(SELECT CONCAT('0000000000000000000', CASE WHEN j <= 18 THEN q WHEN j > 36 THEN 1 " +
  "ELSE (q - 1) / POWER(CAST(10 AS bigint), j - 18) + 1 END, " +
  `REPLICATE('0', CASE WHEN j < 18 THEN 18 - j ELSE 0 END)) AS w FROM ${FIFTEEN_PARTS}) AS w`;
const fifteen = (result: string, largest: string, type: string) =>
  `CASE WHEN {0} = 0 THEN CAST(0 AS ${type}) WHEN ABS({0}) >= 1e-29 AND ABS({0}) < ${largest} ` +
  `THEN (SELECT ${result}) ` +
  `WHEN {0} IS NOT NULL THEN ${failing("{0}", type)} END`;

// ── Dates ──

/** The days since 0001-01-01, which is a Monday. */
const days = (date: string) => `DATEDIFF(day, CAST('0001-01-01' AS date), ${date})`;
/** The days that go from the first of the week: 0 to 6. */
const intoWeek = (date: string, shift: string) => `((${days(date)} + ${shift}) % 7)`;
const weeks = (date: string, shift: string) => `((${days(date)} + ${shift}) / 7)`;
/** The months since year 0. */
const months = (date: string) => `(YEAR(${date}) * 12 + MONTH(${date}) - 1)`;
const monthStart = "DATEADD(day, 1 - DAY({0}), {0})";
const isWhole = (value: string, from: number, to: number) =>
  `${value} = ROUND(${value}, 0, 1) AND ${value} BETWEEN ${from} AND ${to}`;
const padded = (value: string, size: number) =>
  `RIGHT(CONCAT('000', CAST(${value} AS int)), ${size})`;

export const SQLSERVER_FORMULAS = {
  exact: `CAST({0} AS ${EXACT})`,
  float: "CAST({0} AS float)",
  // With the sign in front the type would change: it goes in the text.
  fifteen: fifteen(
    `CAST(IIF({0} < 0, '-', '') + STUFF(w, LEN(w) - 17, 0, '.') AS ${EXACT}) FROM ${FIFTEEN_DIGITS}`,
    "1e19",
    EXACT,
  ),
  short_float: fifteen(
    `CAST(CONCAT(IIF({0} < 0, '-', ''), k.q, 'e', -k.j) AS float) FROM ${FIFTEEN_PARTS}`,
    "1e36",
    "float",
  ),
  text: `(${text("{0}")})`,
  divide: "({0} / NULLIF({1}, 0))",
  // Without the maximum of that single value, the server copies the expression in each place that uses
  // it: with eight one inside another it runs out of memory.
  once: "(SELECT {1} FROM (SELECT MAX(w) AS v FROM (SELECT {0} AS w) AS w) AS {2})",
  // With a cap the server passes nothing from outside to inside. One in percent it ignores.
  barrier: "SELECT TOP (9223372036854775807) b.*\nFROM (\n{0}\n) AS b",
  fits: `CAST({0} AS ${EXACT})`,
  multiply:
    `CASE WHEN ${isShort("{0}")} AND ${isShort("{1}")} ` +
    `THEN CAST(${shortened("{0}")} * ${shortened("{1}")} AS ${EXACT}) ` +
    `WHEN CAST(CAST(${SMALL_PRODUCT} AS decimal(19,18)) AS decimal(37,36)) = ${SMALL_PRODUCT} ` +
    `THEN ${LONG_PRODUCT} WHEN {0} IS NOT NULL AND {1} IS NOT NULL THEN ${failing("{0}", EXACT)} END`,
  condition: "({0} = 1)",
  flag: "CAST(CASE WHEN {0} THEN 1 WHEN NOT {0} THEN 0 END AS bit)",

  round: "ROUND({0}, {1})",
  floor: "FLOOR({0})",
  ceiling: "CEILING({0})",
  truncate: "ROUND({0}, 0, 1)",
  whole: "CAST({0} AS int)",

  concat: "({0} + {1})",
  // `TRIM` is not in all versions, and these two remove only spaces.
  trim: "LTRIM(RTRIM({0}))",
  // `LEN` does not count trailing spaces.
  length: `(LEN(({0} + N'.') ${LETTERS}) - 1)`,
  left: `(LEFT({0} ${LETTERS}, {1}) COLLATE ${EXACT_COLLATION})`,
  right: `(RIGHT({0} ${LETTERS}, {1}) COLLATE ${EXACT_COLLATION})`,
  mid: `(SUBSTRING({0} ${LETTERS}, {1}, {2}) COLLATE ${EXACT_COLLATION})`,
  // Looking for a text without letters gives zero, and every text contains it.
  contains: "(CHARINDEX({1}, {0}) > 0 OR (DATALENGTH({1}) = 0 AND {0} IS NOT NULL))",
  starts_with: "(LEFT({0}, DATALENGTH({1}) / 2) + N'.' = {1} + N'.')",
  replace: "REPLACE({0}, {1}, {2})",
  too_long: `(${failing("{0}", "nvarchar(max)")} COLLATE ${EXACT_COLLATION})`,

  clock_date: "CAST({0} AS date)",
  clock_hour: "DATEPART(hour, {0})",
  year: "YEAR({0})",
  quarter: "DATEPART(quarter, {0})",
  month: "MONTH({0})",
  day: "DAY({0})",
  weekday: `(${intoWeek("{0}", "{1}")} + 1)`,
  // A day that month does not have gives empty.
  make_date:
    `CASE WHEN ${isWhole("{0}", 1, 9999)} AND ${isWhole("{1}", 1, 12)} AND ${isWhole("{2}", 1, 31)} ` +
    `THEN TRY_CONVERT(date, ${padded("{0}", 4)} + ${padded("{1}", 2)} + ${padded("{2}", 2)}, 112) END`,
  week_start:
    `CASE WHEN ${days("{0}")} >= ${intoWeek("{0}", "{1}")} ` +
    `THEN DATEADD(day, -${intoWeek("{0}", "{1}")}, {0}) END`,
  month_start: monthStart,
  quarter_start: `DATEADD(month, -((MONTH({0}) - 1) % 3), ${monthStart})`,
  year_start: "DATEFROMPARTS(YEAR({0}), 1, 1)",
  // Whether the result fits is looked at before: outside its dates, the server fails.
  add_days: `CASE WHEN ${days("{0}")} + {1} BETWEEN 0 AND 3652058 THEN DATEADD(day, {1}, {0}) END`,
  add_months: `CASE WHEN ${months("{0}")} + {1} BETWEEN 12 AND 119999 THEN DATEADD(month, {1}, {0}) END`,
  // The three count the changes of month, of quarter and of year, not the ones completed.
  diff_days: "DATEDIFF(day, {0}, {1})",
  diff_weeks: `(${weeks("{1}", "{2}")} - ${weeks("{0}", "{2}")})`,
  diff_months: "DATEDIFF(month, {0}, {1})",
  diff_quarters: "DATEDIFF(quarter, {0}, {1})",
  diff_years: "DATEDIFF(year, {0}, {1})",
} as const satisfies SourceFormulas;
