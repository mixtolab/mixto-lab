/**
 * The operations of a formula in MySQL (ADR 0228, point 9, and ADR 0266).
 *
 * A `DECIMAL` holds 65 digits, 30 of them decimals. What does not fit is trimmed without warning: the
 * decimals of a product, and the integer digits on passing through an intermediate table. That is why
 * each exact calculation is looked at (`fits`, `multiply`), and if it does not fit the query fails.
 *
 * `upper` and `lower` are missing, because MySQL leaves letters like `ß` the same, and
 * `instant_clock`, because `CONVERT_TZ` returns without converting a date that falls outside its range
 * and asks for zone tables the server may not bring.
 */
import type { ExactNumbers, SourceFormulas, ValueTypes } from "@mixto/connectors";

export const MYSQL_EXACT_NUMBERS = { whole: 35, decimals: 30 } as const satisfies ExactNumbers;

/** The largest number without decimals that fits. A trimmed one ends up above it. */
const LARGEST = "9".repeat(MYSQL_EXACT_NUMBERS.whole);
/** The query fails, and only if that row gets to be calculated. `why` is zero or more. */
const failing = (why: string, type: string) => `CAST(EXP(1000 + ${why}) AS ${type})`;
const noRoom = (value: string) => failing(`ABS(${value})`, "DECIMAL(65,0)");

/** The decimals of a number without counting the trailing zeros. Adding `0.0` puts the point in. */
const decimalsOf = (value: string) =>
  `CHAR_LENGTH(TRIM(TRAILING '0' FROM SUBSTRING_INDEX(CAST(${value} + 0.0 AS CHAR), '.', -1)))`;

// ── The product of two exact ones ──
//
// MySQL multiplies in nine groups of nine digits. If the two numbers take up more, it removes
// decimal groups from each one before multiplying, even if the result fits.

/**
 * Up to 15 decimals. A result of 35 integer digits takes up five groups at most, and four of
 * decimals are left: two for each number, which is 18. What MySQL removes there are zeros.
 */
const short = (value: string) => `${value} = ROUND(${value}, 15)`;
/**
 * A longer one is multiplied by parts, integers and decimals, which do take up nine groups or fewer.
 * The parts go through an intermediate table to drop the leading zeros, and the decimal ones keep the
 * decimals they really have.
 */
const LONG_PRODUCT =
  `(SELECT p.aw * p.bw + p.aw * p.bf + p.af * p.bw + ROUND(p.af, p.ad) * ROUND(p.bf, p.bd) FROM ` +
  "(SELECT TRUNCATE({0}, 0) AS aw, {0} - TRUNCATE({0}, 0) AS af, " +
  "TRUNCATE({1}, 0) AS bw, {1} - TRUNCATE({1}, 0) AS bf, " +
  `${decimalsOf("{0}")} AS ad, ${decimalsOf("{1}")} AS bd LIMIT 1) AS p)`;

// ── The 15 digits of an approximate one ──

const power10 = (exponent: string) => `CAST(CONCAT('1e', ${exponent}) AS DECIMAL(65,0))`;
const shifted = (bits: string) => `CAST(1 << ${bits} AS DECIMAL(65,0))`;
/** Two to the power of something between 0 and 180, exact: `POW` gives an approximate one. */
const power2 = (exponent: string) =>
  `${shifted(`LEAST(${exponent}, 60)`)} * ${shifted(`LEAST(GREATEST(${exponent} - 60, 0), 60)`)} * ` +
  shifted(`GREATEST(${exponent} - 120, 0)`);
/**
 * An approximate one as `q` times ten to the power of `-j`, with `q` of 15 digits, and a tie to the even
 * digit. The calculation goes in exact integers: the approximate one is an integer times a power of two,
 * and it is divided by the corresponding power of ten. `LOG10` may overshoot by one: there a digit would
 * be missing, and `s` is shifted.
 */
const FIFTEEN_PARTS =
  "(SELECT c.n * c.s DIV c.d + (2 * MOD(c.n * c.s, c.d) + MOD(c.n * c.s DIV c.d, 2) > c.d) AS q, " +
  "IF(c.s = 1, c.j, c.j + 1) AS j FROM " +
  `(SELECT b.n, b.d, b.j, IF(b.n < b.d * 100000000000000, 10, 1) AS s FROM ` +
  `(SELECT CAST(a.x * POW(2, a.p) AS SIGNED) * ${power2("GREATEST(-a.p, 0)")} * ${power10("GREATEST(a.j, 0)")} AS n, ` +
  `${power2("GREATEST(a.p, 0)")} * ${power10("GREATEST(-a.j, 0)")} AS d, a.j FROM ` +
  "(SELECT ABS({0}) AS x, 53 - FLOOR(LOG2(ABS({0}))) AS p, 14 - FLOOR(LOG10(ABS({0}))) AS j LIMIT 1) AS a " +
  "LIMIT 1) AS b LIMIT 1) AS c LIMIT 1) AS e";
/** Outside of there the calculation above does not fit. No data comes close. */
const fifteen = (result: string, largest: string, type: string) =>
  `CASE WHEN {0} = 0 THEN CAST(0 AS ${type}) WHEN ABS({0}) >= 1e-29 AND ABS({0}) < ${largest} ` +
  `THEN (SELECT ${result} FROM ${FIFTEEN_PARTS}) ` +
  `WHEN {0} IS NOT NULL THEN ${failing("1 / ABS({0}) + ABS({0})", type)} END`;

// ── Dates ──

/** The days since 0001-01-01, which is a Monday. */
const days = (date: string) => `(TO_DAYS(${date}) - 366)`;
/** The days that go from the first of the week: 0 to 6. */
const intoWeek = (date: string, shift: string) => `MOD(WEEKDAY(${date}) + ${shift}, 7)`;
const weeks = (date: string, shift: string) => `(${days(date)} + ${shift}) DIV 7`;
/** The months since year 0. `YEAR` is unsigned, and subtracting below zero would fail. */
const months = (date: string) => `(CAST(YEAR(${date}) AS SIGNED) * 12 + MONTH(${date}) - 1)`;
const monthStart = "DATE_SUB({0}, INTERVAL DAY({0}) - 1 DAY)";
const firstOfMonth =
  "CAST(CONCAT(LPAD(CAST({0} AS SIGNED), 4, '0'), '-', LPAD(CAST({1} AS SIGNED), 2, '0'), '-01') AS DATE)";

/** What is written the same in both servers. */
const SHARED = {
  exact: "CAST({0} AS DECIMAL(65,0))",
  float: "CAST({0} AS DOUBLE)",
  divide: "({0} / NULLIF({1}, 0))",
  barrier: "{0}\nLIMIT 18446744073709551615",
  // A logical column is bits, and a comparison, an integer.
  condition: "({0} <> 0)",

  round: "ROUND({0}, {1})",
  floor: "FLOOR({0})",
  ceiling: "CEILING({0})",
  truncate: "TRUNCATE({0}, 0)",
  whole: "CAST({0} AS SIGNED)",

  concat: "CONCAT({0}, {1})",
  length: "CHAR_LENGTH({0})",
  left: "LEFT({0}, {1})",
  right: "RIGHT({0}, {1})",
  mid: "SUBSTRING({0}, {1}, {2})",
  contains: "(LOCATE({1}, {0}) > 0)",
  starts_with: "(LEFT({0}, CHAR_LENGTH({1})) = {1})",
  replace: "REPLACE({0}, {1}, {2})",
  too_long: failing("{0}", "CHAR"),

  clock_date: "CAST({0} AS DATE)",
  clock_hour: "HOUR({0})",
  year: "YEAR({0})",
  quarter: "QUARTER({0})",
  month: "MONTH({0})",
  day: "DAY({0})",
  weekday: `(${intoWeek("{0}", "{1}")} + 1)`,
  // The first `CASE` ensures the month exists before building it; the second, that it has that day.
  make_date:
    "CASE WHEN {0} = TRUNCATE({0}, 0) AND {0} BETWEEN 1 AND 9999 AND {1} = TRUNCATE({1}, 0) " +
    "AND {1} BETWEEN 1 AND 12 AND {2} = TRUNCATE({2}, 0) " +
    `THEN CASE WHEN {2} BETWEEN 1 AND DAY(LAST_DAY(${firstOfMonth})) ` +
    `THEN DATE_ADD(${firstOfMonth}, INTERVAL CAST({2} AS SIGNED) - 1 DAY) END END`,
  week_start:
    `CASE WHEN ${days("{0}")} >= ${intoWeek("{0}", "{1}")} ` +
    `THEN DATE_SUB({0}, INTERVAL ${intoWeek("{0}", "{1}")} DAY) END`,
  month_start: monthStart,
  quarter_start: `DATE_SUB(${monthStart}, INTERVAL MOD(MONTH({0}) - 1, 3) MONTH)`,
  year_start: "DATE_SUB({0}, INTERVAL DAYOFYEAR({0}) - 1 DAY)",
  // Whether the result fits is looked at before: outside its dates, MySQL does not always return
  // empty.
  add_days: `CASE WHEN ${days("{0}")} + {1} BETWEEN 0 AND 3652058 THEN DATE_ADD({0}, INTERVAL {1} DAY) END`,
  add_months: `CASE WHEN ${months("{0}")} + {1} BETWEEN 12 AND 119999 THEN DATE_ADD({0}, INTERVAL {1} MONTH) END`,
  diff_days: "DATEDIFF({1}, {0})",
  diff_weeks: `(${weeks("{1}", "{2}")} - ${weeks("{0}", "{2}")})`,
  diff_months: `(${months("{1}")} - ${months("{0}")})`,
  diff_quarters: `(${months("{1}")} DIV 3 - ${months("{0}")} DIV 3)`,
  diff_years: "(CAST(YEAR({1}) AS SIGNED) - CAST(YEAR({0}) AS SIGNED))",
} as const;

export const MYSQL_FORMULAS = {
  ...SHARED,
  // A very small one has more decimals than fit: it moves away from zero in the last one.
  fifteen: fifteen(
    "SIGN({0}) * IF(e.j <= 30, e.q * CAST(CONCAT('1e', -e.j) AS DECIMAL(65,30)), " +
      `CEILING(e.q / ${power10("e.j - 30")}) * CAST('1e-30' AS DECIMAL(65,30)))`,
    "1e35",
    "DECIMAL(65,30)",
  ),
  short_float: fifteen("SIGN({0}) * CAST(CONCAT(e.q, 'e', -e.j) AS DOUBLE)", "1e45", "DOUBLE"),
  text: "(CONVERT({0} USING utf8mb4) COLLATE utf8mb4_0900_bin)",
  // With `LIMIT` the inner table is not flattened away.
  once: "(SELECT {1} FROM (SELECT {0} AS v LIMIT 1) AS {2})",
  fits:
    `CASE WHEN ABS({0}) <= ${LARGEST} THEN {0} ` + `WHEN {0} IS NOT NULL THEN ${noRoom("{0}")} END`,
  multiply:
    `CASE WHEN ${short("{0}")} AND ${short("{1}")} THEN {0} * {1} ` +
    `WHEN ${decimalsOf("{0}")} + ${decimalsOf("{1}")} <= ${MYSQL_EXACT_NUMBERS.decimals} THEN ${LONG_PRODUCT} ` +
    `WHEN {0} IS NOT NULL AND {1} IS NOT NULL THEN ${noRoom("{0}")} END`,
} as const satisfies SourceFormulas;

// ── MariaDB (ADR 0270) ──
//
// An intermediate table cannot look at the outer row, so what is named goes through a JSON: it is the
// only thing that can. And there one has to say what type it is.

/**
 * With 38 decimals, which is what it holds, 27 integer digits are left. 30 are promised: it is what a
 * written number admits (`parameterTypes`), and up to where a product always fits. A sum with more also
 * comes out exact.
 */
export const MARIADB_EXACT_NUMBERS = { whole: 27, decimals: 30 } as const satisfies ExactNumbers;
const MARIADB_LARGEST = "9".repeat(MARIADB_EXACT_NUMBERS.whole);

export const MARIADB_VALUE_TYPES = {
  integer: "BIGINT",
  decimal: "DECIMAL(65,38)",
  float: "DOUBLE",
  boolean: "BIGINT",
  text: "LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_nopad_bin",
  date: "DATE",
  datetime: "DATETIME(6)",
} as const satisfies ValueTypes;

/**
 * An approximate one written with 15 digits. A tie goes to the even digit, and an empty one gives zero: it
 * is looked at before.
 */
const fifteenDigits = "SFORMAT('{:.14e}', {0})";
/** The largest that fits with 15 digits, also after rounding it. */
const MARIADB_FIFTEEN = `${"9".repeat(15)}e${MARIADB_EXACT_NUMBERS.whole - 15}`;

/**
 * Everything that is named starts with this: it is recognized by it to check the server beforehand
 * (`formula-check.ts`).
 */
export const NAMES_A_VALUE = "JSON_TABLE(COALESCE(JSON_ARRAY(";

export const MARIADB_FORMULAS = {
  ...SHARED,
  // A larger one does not fit. One of less than 1e-24 is left with fewer than 15 digits: they are
  // 38 decimals.
  fifteen:
    `CASE WHEN {0} = 0 THEN CAST(0 AS DECIMAL(65,38)) ` +
    `WHEN ABS({0}) >= 1e-${MARIADB_EXACT_NUMBERS.decimals - 1} AND ABS({0}) <= ${MARIADB_FIFTEEN} ` +
    `THEN CAST(${fifteenDigits} AS DECIMAL(65,38)) ` +
    `WHEN {0} IS NOT NULL THEN ${failing("1 / ABS({0}) + ABS({0})", "DECIMAL(65,38)")} END`,
  short_float: `CASE WHEN {0} IS NOT NULL THEN CAST(${fifteenDigits} AS DOUBLE) END`,
  text: "(CONVERT({0} USING utf8mb4) COLLATE utf8mb4_nopad_bin)",
  // `JSON_ARRAY` gives empty, silently, if the text does not fit in it: that way it fails. An exact
  // number that does not fit is trimmed to the largest, which no longer passes `fits`.
  once: `(SELECT {1} FROM ${NAMES_A_VALUE}{0}), 'x'), '$[*]' COLUMNS (v {3} PATH '$')) AS {2})`,
  fits:
    `CASE WHEN ABS({0}) <= ${MARIADB_LARGEST} THEN {0} ` +
    `WHEN {0} IS NOT NULL THEN ${noRoom("{0}")} END`,
  // With up to 30 decimals between the two, and without the trailing zeros, the product fits in the nine
  // groups.
  multiply:
    `CASE WHEN ${short("{0}")} AND ${short("{1}")} THEN {0} * {1} ` +
    `WHEN ${decimalsOf("{0}")} + ${decimalsOf("{1}")} <= ${MARIADB_EXACT_NUMBERS.decimals} ` +
    `THEN ROUND({0}, ${decimalsOf("{0}")}) * ROUND({1}, ${decimalsOf("{1}")}) ` +
    `WHEN {0} IS NOT NULL AND {1} IS NOT NULL THEN ${noRoom("{0}")} END`,
  // If it does not find `{1}`, MariaDB returns the text even if `{2}` is empty.
  replace: "CASE WHEN {2} IS NOT NULL THEN REPLACE({0}, {1}, {2}) END",
} as const satisfies SourceFormulas;
