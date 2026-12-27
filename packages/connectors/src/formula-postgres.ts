/**
 * Las operaciones de una fórmula en Postgres (ADR 0228, punto 9). Aquí y no en su conector porque
 * también las usa el almacén de copias, que vive en la base de la app y no conoce conectores.
 *
 * Una plantilla que se ve bien suele fallar en una orilla: toda la lista se prueba contra una base
 * de verdad, con fórmulas al azar y comparando con el cálculo del servidor.
 */
import type { SourceFormulas } from "./manifest";

/** Los meses desde el año 0. */
const months = (date: string) =>
  `(CAST(EXTRACT(YEAR FROM ${date}) AS integer) * 12 + CAST(EXTRACT(MONTH FROM ${date}) AS integer) - 1)`;
/** Las semanas desde el año 0001, que empieza un lunes. */
const weeks = (date: string, shift: string) => `((${date} - DATE '0001-01-01' + ${shift}) / 7)`;
/** Los días que van desde el primero de la semana: 0 a 6. */
const intoWeek = (date: string, shift: string) =>
  `MOD(CAST(EXTRACT(ISODOW FROM ${date}) AS integer) - 1 + ${shift}, 7)`;
// `date_trunc` de una fecha pasaría por la zona de la sesión: por eso se le quita antes.
const start = (period: string) => `CAST(date_trunc('${period}', CAST({0} AS timestamp)) AS date)`;
const firstOfMonth = "make_date(CAST({0} AS integer), CAST({1} AS integer), 1)";

export const POSTGRES_FORMULAS = {
  exact: "CAST({0} AS numeric)",
  float: "CAST({0} AS double precision)",
  // El servidor pasa un aproximado a `numeric` por sus 15 cifras.
  fifteen: "CAST({0} AS numeric)",
  text: `(CAST({0} AS text) COLLATE "C")`,
  divide: "({0} / NULLIF({1}, 0))",
  // Con `OFFSET 0` la tabla de adentro no se deshace.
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
  // La intercalación "C" solo cambia las letras sin tilde.
  upper: `(UPPER({0} COLLATE "und-x-icu") COLLATE "C")`,
  lower: `(LOWER({0} COLLATE "und-x-icu") COLLATE "C")`,
  contains: "(POSITION({1} IN {0}) > 0)",
  starts_with: "(LEFT({0}, CHAR_LENGTH({1})) = {1})",
  replace: "REPLACE({0}, {1}, {2})",
  // Un texto que no es un número: la conversión falla solo si se llega a hacer.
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
  // El primer `CASE` asegura que el mes exista antes de armarlo; el segundo, que tenga ese día.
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
  // Si el resultado cabe se mira antes de sumar: la suma misma puede fallar.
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
