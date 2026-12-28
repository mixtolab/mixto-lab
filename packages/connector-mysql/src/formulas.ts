/**
 * Las operaciones de una fórmula en MySQL (ADR 0228, punto 9, y ADR 0266).
 *
 * Un `DECIMAL` guarda 65 cifras, 30 de ellas decimales. Lo que no cabe se recorta sin avisar: los
 * decimales de un producto, y las cifras enteras al pasar por una tabla de paso. Por eso cada cuenta
 * exacta se mira (`fits`, `multiply`), y si no cabe la consulta falla.
 *
 * Faltan `upper` y `lower`, porque MySQL deja igual letras como `ß`, e `instant_clock`, porque
 * `CONVERT_TZ` devuelve sin convertir una fecha que queda fuera de su rango y pide tablas de zonas que
 * el servidor puede no traer.
 */
import type { ExactNumbers, SourceFormulas, ValueTypes } from "@mixto/connectors";

export const MYSQL_EXACT_NUMBERS = { whole: 35, decimals: 30 } as const satisfies ExactNumbers;

/** El número más grande sin decimales que cabe. Uno recortado queda por encima. */
const LARGEST = "9".repeat(MYSQL_EXACT_NUMBERS.whole);
/** La consulta falla, y solo si se llega a calcular esa fila. `why` es cero o más. */
const failing = (why: string, type: string) => `CAST(EXP(1000 + ${why}) AS ${type})`;
const noRoom = (value: string) => failing(`ABS(${value})`, "DECIMAL(65,0)");

/** Los decimales de un número sin contar los ceros del final. Sumarle `0.0` le pone el punto. */
const decimalsOf = (value: string) =>
  `CHAR_LENGTH(TRIM(TRAILING '0' FROM SUBSTRING_INDEX(CAST(${value} + 0.0 AS CHAR), '.', -1)))`;

// ── El producto de dos exactos ──
//
// MySQL multiplica en nueve grupos de nueve cifras. Si los dos números ocupan más, le saca grupos de
// decimales a cada uno antes de multiplicar, aunque el resultado quepa.

/**
 * Hasta 15 decimales. Un resultado de 35 cifras enteras ocupa cinco grupos a lo más, y quedan cuatro
 * de decimales: dos para cada número, que son 18. Lo que MySQL saca ahí son ceros.
 */
const short = (value: string) => `${value} = ROUND(${value}, 15)`;
/**
 * Uno más largo se multiplica por partes, enteras y decimales, que sí ocupan nueve grupos o menos. Las
 * partes pasan por una tabla de paso para soltar los ceros de adelante, y las decimales se quedan con
 * los decimales que de verdad tienen.
 */
const LONG_PRODUCT =
  `(SELECT p.aw * p.bw + p.aw * p.bf + p.af * p.bw + ROUND(p.af, p.ad) * ROUND(p.bf, p.bd) FROM ` +
  "(SELECT TRUNCATE({0}, 0) AS aw, {0} - TRUNCATE({0}, 0) AS af, " +
  "TRUNCATE({1}, 0) AS bw, {1} - TRUNCATE({1}, 0) AS bf, " +
  `${decimalsOf("{0}")} AS ad, ${decimalsOf("{1}")} AS bd LIMIT 1) AS p)`;

// ── Las 15 cifras de un aproximado ──

const power10 = (exponent: string) => `CAST(CONCAT('1e', ${exponent}) AS DECIMAL(65,0))`;
const shifted = (bits: string) => `CAST(1 << ${bits} AS DECIMAL(65,0))`;
/** Dos elevado a algo entre 0 y 180, exacto: `POW` da un aproximado. */
const power2 = (exponent: string) =>
  `${shifted(`LEAST(${exponent}, 60)`)} * ${shifted(`LEAST(GREATEST(${exponent} - 60, 0), 60)`)} * ` +
  shifted(`GREATEST(${exponent} - 120, 0)`);
/**
 * Un aproximado como `q` por diez elevado a `-j`, con `q` de 15 cifras, y un empate a la cifra par. La
 * cuenta va en enteros exactos: el aproximado es un entero por una potencia de dos, y se divide por la
 * potencia de diez que corresponde. `LOG10` puede pasarse en uno: ahí faltaría una cifra, y se corre `s`.
 */
const FIFTEEN_PARTS =
  "(SELECT c.n * c.s DIV c.d + (2 * MOD(c.n * c.s, c.d) + MOD(c.n * c.s DIV c.d, 2) > c.d) AS q, " +
  "IF(c.s = 1, c.j, c.j + 1) AS j FROM " +
  `(SELECT b.n, b.d, b.j, IF(b.n < b.d * 100000000000000, 10, 1) AS s FROM ` +
  `(SELECT CAST(a.x * POW(2, a.p) AS SIGNED) * ${power2("GREATEST(-a.p, 0)")} * ${power10("GREATEST(a.j, 0)")} AS n, ` +
  `${power2("GREATEST(a.p, 0)")} * ${power10("GREATEST(-a.j, 0)")} AS d, a.j FROM ` +
  "(SELECT ABS({0}) AS x, 53 - FLOOR(LOG2(ABS({0}))) AS p, 14 - FLOOR(LOG10(ABS({0}))) AS j LIMIT 1) AS a " +
  "LIMIT 1) AS b LIMIT 1) AS c LIMIT 1) AS e";
/** Fuera de ahí la cuenta de arriba no cabe. Ningún dato se acerca. */
const fifteen = (result: string, largest: string, type: string) =>
  `CASE WHEN {0} = 0 THEN CAST(0 AS ${type}) WHEN ABS({0}) >= 1e-29 AND ABS({0}) < ${largest} ` +
  `THEN (SELECT ${result} FROM ${FIFTEEN_PARTS}) ` +
  `WHEN {0} IS NOT NULL THEN ${failing("1 / ABS({0}) + ABS({0})", type)} END`;

// ── Fechas ──

/** Los días desde el 0001-01-01, que es un lunes. */
const days = (date: string) => `(TO_DAYS(${date}) - 366)`;
/** Los días que van desde el primero de la semana: 0 a 6. */
const intoWeek = (date: string, shift: string) => `MOD(WEEKDAY(${date}) + ${shift}, 7)`;
const weeks = (date: string, shift: string) => `(${days(date)} + ${shift}) DIV 7`;
/** Los meses desde el año 0. `YEAR` no tiene signo, y restar bajo cero fallaría. */
const months = (date: string) => `(CAST(YEAR(${date}) AS SIGNED) * 12 + MONTH(${date}) - 1)`;
const monthStart = "DATE_SUB({0}, INTERVAL DAY({0}) - 1 DAY)";
const firstOfMonth =
  "CAST(CONCAT(LPAD(CAST({0} AS SIGNED), 4, '0'), '-', LPAD(CAST({1} AS SIGNED), 2, '0'), '-01') AS DATE)";

/** Lo que se escribe igual en los dos servidores. */
const SHARED = {
  exact: "CAST({0} AS DECIMAL(65,0))",
  float: "CAST({0} AS DOUBLE)",
  divide: "({0} / NULLIF({1}, 0))",
  barrier: "{0}\nLIMIT 18446744073709551615",
  // Una columna lógica son bits, y una comparación, un entero.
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
  // El primer `CASE` asegura que el mes exista antes de armarlo; el segundo, que tenga ese día.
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
  // Si el resultado cabe se mira antes: fuera de sus fechas, MySQL no siempre entrega vacío.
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
  // Uno muy chico tiene más decimales de los que caben: se aleja del cero en el último.
  fifteen: fifteen(
    "SIGN({0}) * IF(e.j <= 30, e.q * CAST(CONCAT('1e', -e.j) AS DECIMAL(65,30)), " +
      `CEILING(e.q / ${power10("e.j - 30")}) * CAST('1e-30' AS DECIMAL(65,30)))`,
    "1e35",
    "DECIMAL(65,30)",
  ),
  short_float: fifteen("SIGN({0}) * CAST(CONCAT(e.q, 'e', -e.j) AS DOUBLE)", "1e45", "DOUBLE"),
  text: "(CONVERT({0} USING utf8mb4) COLLATE utf8mb4_0900_bin)",
  // Con `LIMIT` la tabla de adentro no se deshace.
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
// Una tabla de paso no puede mirar la fila de afuera, así que lo que se nombra pasa por un JSON: es lo
// único que puede. Y ahí hay que decir de qué tipo es.

/**
 * Con 38 decimales, que es lo que guarda, quedan 27 cifras enteras. Se prometen 30: es lo que
 * admite un número escrito (`parameterTypes`), y hasta donde un producto siempre cabe. Una suma con más
 * también sale exacta.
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

/** Un aproximado escrito con 15 cifras. Un empate va a la cifra par, y uno vacío da cero: se mira antes. */
const fifteenDigits = "SFORMAT('{:.14e}', {0})";
/** El más grande que cabe con 15 cifras, también después de redondearlo. */
const MARIADB_FIFTEEN = `${"9".repeat(15)}e${MARIADB_EXACT_NUMBERS.whole - 15}`;

/** Con esto empieza todo lo que se nombra: por aquí se reconoce para revisar antes el servidor (`formula-check.ts`). */
export const NAMES_A_VALUE = "JSON_TABLE(COALESCE(JSON_ARRAY(";

export const MARIADB_FORMULAS = {
  ...SHARED,
  // Uno más grande no cabe. A uno de menos de 1e-24 le quedan menos de 15 cifras: son 38 decimales.
  fifteen:
    `CASE WHEN {0} = 0 THEN CAST(0 AS DECIMAL(65,38)) ` +
    `WHEN ABS({0}) >= 1e-${MARIADB_EXACT_NUMBERS.decimals - 1} AND ABS({0}) <= ${MARIADB_FIFTEEN} ` +
    `THEN CAST(${fifteenDigits} AS DECIMAL(65,38)) ` +
    `WHEN {0} IS NOT NULL THEN ${failing("1 / ABS({0}) + ABS({0})", "DECIMAL(65,38)")} END`,
  short_float: `CASE WHEN {0} IS NOT NULL THEN CAST(${fifteenDigits} AS DOUBLE) END`,
  text: "(CONVERT({0} USING utf8mb4) COLLATE utf8mb4_nopad_bin)",
  // `JSON_ARRAY` da vacío, callado, si el texto no le cabe: así falla. Un número exacto que no cabe se
  // recorta al más grande, que ya no pasa `fits`.
  once: `(SELECT {1} FROM ${NAMES_A_VALUE}{0}), 'x'), '$[*]' COLUMNS (v {3} PATH '$')) AS {2})`,
  fits:
    `CASE WHEN ABS({0}) <= ${MARIADB_LARGEST} THEN {0} ` +
    `WHEN {0} IS NOT NULL THEN ${noRoom("{0}")} END`,
  // Con hasta 30 decimales entre los dos, y sin los ceros del final, el producto cabe en los nueve grupos.
  multiply:
    `CASE WHEN ${short("{0}")} AND ${short("{1}")} THEN {0} * {1} ` +
    `WHEN ${decimalsOf("{0}")} + ${decimalsOf("{1}")} <= ${MARIADB_EXACT_NUMBERS.decimals} ` +
    `THEN ROUND({0}, ${decimalsOf("{0}")}) * ROUND({1}, ${decimalsOf("{1}")}) ` +
    `WHEN {0} IS NOT NULL AND {1} IS NOT NULL THEN ${noRoom("{0}")} END`,
  // Si no encuentra `{1}`, MariaDB devuelve el texto aunque `{2}` esté vacío.
  replace: "CASE WHEN {2} IS NOT NULL THEN REPLACE({0}, {1}, {2}) END",
} as const satisfies SourceFormulas;
