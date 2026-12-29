/**
 * Does this MariaDB calculate a formula correctly? (ADR 0270)
 *
 * What a formula names goes through a `JSON_TABLE` that looks at the outer row, and there are versions
 * that there give something else without warning: the first row's for all, or doubled backslashes. No
 * list of versions is kept: before the first formula the server itself is asked to pass some known
 * values through there, with the same templates and the session settings. If any does not come back the
 * same, the formula does not run.
 */
import { SourceError } from "@mixto/connectors";
import { MARIADB_FORMULAS, MARIADB_VALUE_TYPES, NAMES_A_VALUE } from "./formulas";

/** Whether the query brings a formula that names some value. */
export function namesValues(sql: string): boolean {
  return sql.includes(NAMES_A_VALUE);
}

const fill = (template: string, ...values: readonly string[]) =>
  template.replace(/\{(\d)\}/g, (slot, at) => values[Number(at)] ?? slot);
const named = (
  value: string,
  type: keyof typeof MARIADB_VALUE_TYPES,
  alias: string,
  body: string,
) => fill(MARIADB_FORMULAS.once, value, body, alias, MARIADB_VALUE_TYPES[type]);

/**
 * A text written by its bytes: that way it does not depend on how the server reads quotes and
 * backslashes.
 */
const text = (value: string) =>
  fill(MARIADB_FORMULAS.text, `X'${Buffer.from(value, "utf8").toString("hex")}'`);
/** Texts that differ from each other, also only by case, and with everything a JSON writes apart. */
const TEXTS = ["ab", "AB", "", null, 'a\\b"c', "\\\\", "a/b\n\t\u0001", "ñ 😀 "] as const;
const ROWS = TEXTS.map((value, at) =>
  [
    `SELECT ${value === null ? "NULL" : text(value)} AS t`,
    `CAST('${at % 2 === 0 ? "" : "-"}${at}2345678901234567890123456.${"1234567890".repeat(3)}1234567${at}' AS DECIMAL(65,38)) AS n`,
    `CAST('${at}.1' AS DOUBLE) / 3 AS f`,
    `CAST('203${at}-02-1${at}' AS DATE) AS d`,
    `CAST('203${at}-02-1${at} 10:20:30.12345${at}' AS DATETIME(6)) AS m`,
  ].join(", "),
).join(" UNION ALL ");

const digits = MARIADB_FORMULAS.short_float;
const CHECKS = [
  `${named("TRIM(r.t)", "text", "a", "a.v")} <=> TRIM(r.t)`,
  `${named("r.t", "text", "a", named("CONCAT(a.v, 'x')", "text", "b", "CONCAT(b.v, a.v)"))} <=> CONCAT(r.t, 'x', r.t)`,
  `${named("r.n + 0", "decimal", "a", "a.v")} <=> r.n`,
  `${named("r.f * 1", "float", "a", "a.v")} <=> r.f`,
  `${named(fill(digits, "r.f"), "float", "a", "a.v")} <=> ${fill(digits, "r.f")}`,
  `${named("r.d", "date", "a", "a.v")} <=> r.d`,
  `${named("r.m", "datetime", "a", "a.v")} <=> r.m`,
];
/** One row per text and a one for each value that came back the same. */
export const FORMULA_CHECK_SQL = `SELECT ${CHECKS.map((check) => `(${check})`).join(", ")} FROM (${ROWS}) AS r`;

const LACKS_FUNCTION: ReadonlySet<string> = new Set(["syntax", "permission"]);

/**
 * Whether the server answers correctly. One that does not know some of the functions is no good either. It
 * says so in two ways: that it does not exist or, to a read-only account, that it has no permission to run it
 * (it looks for it among those of the database). The question reads no table: there is no other permission
 * that could be missing here. If the failure is another (it went down, the deadline was not enough), it is
 * not known, and it comes out as what it is.
 */
export async function calculatesFormulas(
  ask: (sql: string) => Promise<readonly (readonly unknown[])[]>,
): Promise<boolean> {
  try {
    const rows = await ask(FORMULA_CHECK_SQL);
    return (
      rows.length === TEXTS.length && rows.every((row) => row.every((same) => Number(same) === 1))
    );
  } catch (error) {
    if (error instanceof SourceError && LACKS_FUNCTION.has(error.errorClass)) return false;
    throw error;
  }
}

/** The formula does not run: this server would give another figure. */
export function cannotCalculate(version: string): SourceError {
  return new SourceError("configuration", "The server cannot calculate formulas", {
    sourceMessage:
      `Este servidor (${version}) da resultados equivocados en las fórmulas, por una falla de esa versión ya corregida en las más nuevas: hay que actualizarlo. Lo demás funciona igual. / ` +
      `This server (${version}) gives wrong results in formulas, because of a fault of that version that newer ones have fixed: it has to be updated. Everything else works.`,
  });
}
