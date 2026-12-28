/**
 * ¿Este MariaDB calcula bien una fórmula? (ADR 0270)
 *
 * Lo que una fórmula nombra pasa por un `JSON_TABLE` que mira la fila de afuera, y hay versiones que ahí
 * dan otra cosa sin avisar: lo de la primera fila para todas, o las barras invertidas dobles. No se
 * lleva una lista de versiones: antes de la primera fórmula se le pide al propio servidor que pase por
 * ahí unos valores conocidos, con las mismas plantillas y los ajustes de la sesión. Si alguno no vuelve
 * igual, la fórmula no corre.
 */
import { SourceError } from "@mixto/connectors";
import { MARIADB_FORMULAS, MARIADB_VALUE_TYPES, NAMES_A_VALUE } from "./formulas";

/** Si la consulta trae una fórmula que nombra algún valor. */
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

/** Un texto escrito por sus bytes: así no depende de cómo lee el servidor las comillas y las barras. */
const text = (value: string) =>
  fill(MARIADB_FORMULAS.text, `X'${Buffer.from(value, "utf8").toString("hex")}'`);
/** Textos distintos entre sí, también solo por las mayúsculas, y con todo lo que un JSON escribe aparte. */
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
/** Una fila por cada texto y un uno por cada valor que volvió igual. */
export const FORMULA_CHECK_SQL = `SELECT ${CHECKS.map((check) => `(${check})`).join(", ")} FROM (${ROWS}) AS r`;

const LACKS_FUNCTION: ReadonlySet<string> = new Set(["syntax", "permission"]);

/**
 * Si el servidor responde bien. Uno que no conoce alguna de las funciones tampoco sirve. Lo dice de dos
 * maneras: que no existe o, a una cuenta que solo lee, que no tiene permiso para correrla (la busca entre las
 * de la base). La pregunta no lee ninguna tabla: aquí no hay otro permiso que falte. Si la falla es otra (se
 * cayó, no alcanzó el plazo), no se sabe, y sale como lo que es.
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

/** La fórmula no corre: este servidor daría otra cifra. */
export function cannotCalculate(version: string): SourceError {
  return new SourceError("configuration", "The server cannot calculate formulas", {
    sourceMessage:
      `Este servidor (${version}) da resultados equivocados en las fórmulas, por una falla de esa versión ya corregida en las más nuevas: hay que actualizarlo. Lo demás funciona igual. / ` +
      `This server (${version}) gives wrong results in formulas, because of a fault of that version that newer ones have fixed: it has to be updated. Everything else works.`,
  });
}
