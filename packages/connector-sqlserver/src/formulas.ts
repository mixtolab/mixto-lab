/**
 * Las operaciones de una fórmula en SQL Server (ADR 0228, punto 9, y ADR 0291).
 *
 * Un `decimal` guarda 38 cifras. Al sumar o multiplicar, el servidor le saca decimales al resultado sin
 * avisar si no le caben. Por eso todo número exacto va siempre en el mismo tipo, 20 cifras enteras y 18
 * decimales: sumar dos da otro igual, y uno que no cabe hace fallar la consulta. Un producto se arma por
 * partes (`multiply`).
 *
 * Una condición no es un valor: `flag` y `condition` pasan de una al otro. Y al comparar dos textos el
 * servidor ignora los espacios del final, así que se comparan con algo detrás (`grouping.distinctText`).
 *
 * Faltan `upper` y `lower`, porque el servidor deja igual letras como `ß`, e `instant_clock`, porque sus zonas
 * horarias tienen otros nombres.
 */
import type { ExactNumbers, SourceFormulas } from "@mixto/connectors";

/** Una cifra entera menos de las que caben: las partes de un producto tienen que caber también. */
export const EXACT_NUMBERS = { whole: 19, decimals: 18 } as const satisfies ExactNumbers;

const EXACT = "decimal(38,18)";
/** El texto como `grouping.exactText`. */
export const EXACT_COLLATION = "Latin1_General_100_BIN2";
const text = (value: string) => `CAST(${value} AS nvarchar(max)) COLLATE ${EXACT_COLLATION}`;
/** Con esta intercalación, una letra fuera del plano básico es una sola. */
const LETTERS = "COLLATE Latin1_General_100_CI_AS_SC";

/** La consulta falla, y solo si se llega a calcular esa fila: `why` no es un número. */
const failing = (why: string, type: string) =>
  `CAST(CAST(CONCAT(N'no cabe: ', ${why}) AS int) AS ${type})`;

// ── El producto de dos exactos ──

const whole = (value: string) => `CAST(ROUND(${value}, 0, 1) AS decimal(19,0))`;
const fraction = (value: string) => `CAST(${value} - ROUND(${value}, 0, 1) AS decimal(18,18))`;
/** Dos de hasta nueve cifras enteras y nueve decimales: el producto cabe entero. */
const isShort = (value: string) => `${value} = ROUND(${value}, 9) AND ABS(${value}) < 1000000000`;
const shortened = (value: string) => `CAST(${value} AS decimal(18,9))`;
/** Lo que sale de multiplicar las dos partes decimales tiene 36: si no caben en 18, falla. */
const SMALL_PRODUCT = `${fraction("{0}")} * ${fraction("{1}")}`;
const LONG_PRODUCT =
  `CAST(${whole("{0}")} * ${whole("{1}")} AS ${EXACT}) + ` +
  `CAST(${whole("{0}")} * ${fraction("{1}")} AS ${EXACT}) + ` +
  `CAST(${fraction("{0}")} * ${whole("{1}")} AS ${EXACT}) + CAST(${SMALL_PRODUCT} AS ${EXACT})`;

// ── Las 15 cifras de un aproximado ──
//
// `CONVERT(…, 3)` da 17 cifras, que bastan para saber a cuál de 15 redondear, salvo si las dos últimas
// son un 50: el número puede estar justo en la mitad o un poco a un lado. Ahí se compara el doble del
// número con el impar que está en la mitad, con un producto y su error exacto (Dekker).

//
// Cada paso va dentro de un `MAX`, que es el de un solo valor: sin él, el servidor copia cada cuenta en todos los
// lugares que la usan (`once`), y pocas comparaciones ya no le caben.

/** `from` con el producto `p` de `a` y `b`, y las mitades de cada uno (`i`, `o`), que se multiplican sin error. */
const product = (from: string, alias: string) =>
  `(SELECT *, a * b AS p, 134217729 * a - (134217729 * a - a) AS i, ` +
  `134217729 * b - (134217729 * b - b) AS o FROM ${from}) AS ${alias}`;
/** Lo que le falta a `p` para ser el producto exacto. */
const LOST = "(i * o - p + i * (b - o) + (a - i) * o + (a - i) * (b - o))";
/** Una potencia de cinco, exacta hasta 22. */
const power5 = (exponent: string) => `CAST(POWER(CAST(5 AS decimal(38,0)), ${exponent}) AS float)`;
/** Desde 23 la potencia va en dos: primero lo que pasa de 22, y su error se suma al final. */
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
/** El número como `q`, de 15 cifras, por diez elevado a `-j`. */
const FIFTEEN_PARTS =
  "(SELECT MAX(q) AS q, MAX(j) AS j FROM " +
  `(SELECT c.n + CASE WHEN c.r <> 50 THEN c.r / 50 ELSE ${TIE} END AS q, c.j FROM ` +
  "(SELECT MAX(x) AS x, MAX(h / 100) AS n, MAX(h % 100) AS r, MAX(14 - z) AS j FROM " +
  "(SELECT x, CAST(STUFF(LEFT(s, 18), 2, 1, '') AS bigint) AS h, CAST(SUBSTRING(s, 20, 5) AS int) AS z FROM " +
  "(SELECT ABS({0}) AS x, CONVERT(varchar(30), ABS({0}), 3) AS s) AS a) AS b) AS c) AS k) AS k";
/** Escrito con sus 18 decimales. Uno muy chico tiene más: se aleja del cero en el último. */
const FIFTEEN_DIGITS =
  "(SELECT CONCAT('0000000000000000000', CASE WHEN j <= 18 THEN q WHEN j > 36 THEN 1 " +
  "ELSE (q - 1) / POWER(CAST(10 AS bigint), j - 18) + 1 END, " +
  `REPLICATE('0', CASE WHEN j < 18 THEN 18 - j ELSE 0 END)) AS w FROM ${FIFTEEN_PARTS}) AS w`;
const fifteen = (result: string, largest: string, type: string) =>
  `CASE WHEN {0} = 0 THEN CAST(0 AS ${type}) WHEN ABS({0}) >= 1e-29 AND ABS({0}) < ${largest} ` +
  `THEN (SELECT ${result}) ` +
  `WHEN {0} IS NOT NULL THEN ${failing("{0}", type)} END`;

// ── Fechas ──

/** Los días desde el 0001-01-01, que es un lunes. */
const days = (date: string) => `DATEDIFF(day, CAST('0001-01-01' AS date), ${date})`;
/** Los días que van desde el primero de la semana: 0 a 6. */
const intoWeek = (date: string, shift: string) => `((${days(date)} + ${shift}) % 7)`;
const weeks = (date: string, shift: string) => `((${days(date)} + ${shift}) / 7)`;
/** Los meses desde el año 0. */
const months = (date: string) => `(YEAR(${date}) * 12 + MONTH(${date}) - 1)`;
const monthStart = "DATEADD(day, 1 - DAY({0}), {0})";
const isWhole = (value: string, from: number, to: number) =>
  `${value} = ROUND(${value}, 0, 1) AND ${value} BETWEEN ${from} AND ${to}`;
const padded = (value: string, size: number) =>
  `RIGHT(CONCAT('000', CAST(${value} AS int)), ${size})`;

export const SQLSERVER_FORMULAS = {
  exact: `CAST({0} AS ${EXACT})`,
  float: "CAST({0} AS float)",
  // Con el signo por delante el tipo cambiaría: va en el texto.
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
  // Sin el máximo de ese único valor, el servidor copia la expresión en cada lugar que la usa: con ocho
  // una dentro de otra se le acaba la memoria.
  once: "(SELECT {1} FROM (SELECT MAX(w) AS v FROM (SELECT {0} AS w) AS w) AS {2})",
  // Con un tope el servidor no pasa nada de afuera hacia adentro. Uno en por ciento lo ignora.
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
  // `TRIM` no está en todas las versiones, y estas dos quitan solo espacios.
  trim: "LTRIM(RTRIM({0}))",
  // `LEN` no cuenta los espacios del final.
  length: `(LEN(({0} + N'.') ${LETTERS}) - 1)`,
  left: `(LEFT({0} ${LETTERS}, {1}) COLLATE ${EXACT_COLLATION})`,
  right: `(RIGHT({0} ${LETTERS}, {1}) COLLATE ${EXACT_COLLATION})`,
  mid: `(SUBSTRING({0} ${LETTERS}, {1}, {2}) COLLATE ${EXACT_COLLATION})`,
  // Buscar un texto sin letras da cero, y todo texto lo contiene.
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
  // Un día que ese mes no tiene da vacío.
  make_date:
    `CASE WHEN ${isWhole("{0}", 1, 9999)} AND ${isWhole("{1}", 1, 12)} AND ${isWhole("{2}", 1, 31)} ` +
    `THEN TRY_CONVERT(date, ${padded("{0}", 4)} + ${padded("{1}", 2)} + ${padded("{2}", 2)}, 112) END`,
  week_start:
    `CASE WHEN ${days("{0}")} >= ${intoWeek("{0}", "{1}")} ` +
    `THEN DATEADD(day, -${intoWeek("{0}", "{1}")}, {0}) END`,
  month_start: monthStart,
  quarter_start: `DATEADD(month, -((MONTH({0}) - 1) % 3), ${monthStart})`,
  year_start: "DATEFROMPARTS(YEAR({0}), 1, 1)",
  // Si el resultado cabe se mira antes: fuera de sus fechas, el servidor falla.
  add_days: `CASE WHEN ${days("{0}")} + {1} BETWEEN 0 AND 3652058 THEN DATEADD(day, {1}, {0}) END`,
  add_months: `CASE WHEN ${months("{0}")} + {1} BETWEEN 12 AND 119999 THEN DATEADD(month, {1}, {0}) END`,
  // Las tres cuentan los cambios de mes, de trimestre y de año, no los que se cumplen.
  diff_days: "DATEDIFF(day, {0}, {1})",
  diff_weeks: `(${weeks("{1}", "{2}")} - ${weeks("{0}", "{2}")})`,
  diff_months: "DATEDIFF(month, {0}, {1})",
  diff_quarters: "DATEDIFF(quarter, {0}, {1})",
  diff_years: "DATEDIFF(year, {0}, {1})",
} as const satisfies SourceFormulas;
