/**
 * Las reglas de los nombres del almacén, que valen para cualquier implementación. Cada una puede
 * sumar las suyas (la de Postgres reserva algunos nombres).
 *
 * Un nombre de tabla o de columna lo escribe la persona en la consulta, así que se guarda tal
 * cual, con mayúsculas y espacios, y el almacén lo cita siempre. Lo que no se acepta:
 * - vacío, o de más de 63 bytes en UTF-8: más largo, la base lo recortaría sin avisar y dos
 *   nombres distintos terminarían siendo el mismo;
 * - con caracteres de control o separadores de línea: no se ven, y no se pueden escribir en una
 *   consulta de una línea;
 * - dos columnas con el mismo nombre en una tabla.
 */
import { isCommonType } from "@mixto/connectors";
import { AppError, MATERIALIZATION_MAX_COLUMNS, MATERIALIZATION_NAME_MAX_BYTES } from "@mixto/core";
import type { StoreColumn } from "./types";

/** Por qué no sirve un nombre. Va en `details.problem` del error. */
export type NameProblem = "empty" | "too_long" | "control_character" | "reserved" | "duplicate";

// Caracteres de control (los dos bloques), los separadores de línea y de párrafo, y los medios
// caracteres sueltos (que no se pueden guardar como texto sin cambiarlos).
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/** El problema de un nombre, o `null` si sirve. */
export function nameProblem(name: unknown): NameProblem | null {
  if (typeof name !== "string" || name.length === 0) return "empty";
  if (CONTROL.test(name)) return "control_character";
  if (Buffer.byteLength(name, "utf8") > MATERIALIZATION_NAME_MAX_BYTES) return "too_long";
  return null;
}

function invalid(reason: string, details: Record<string, unknown>): AppError {
  return new AppError("validation_failed", "The name of a table or column is not valid", {
    details: { reason, ...details },
  });
}

/** Revisa el nombre de una tabla. `reserved` dice qué nombres no acepta la implementación. */
export function checkTableName(
  name: string,
  reserved: (name: string) => boolean = () => false,
): void {
  const problem = nameProblem(name) ?? (reserved(name) ? "reserved" : null);
  if (problem !== null) throw invalid("invalid_table_name", { problem });
}

/**
 * Revisa las columnas de una tabla: al menos una, a lo más el tope, cada nombre válido y sin
 * repetirse, y cada tipo uno de los diez comunes. El error dice cuál falló por su posición,
 * nunca por su nombre: el nombre viene de la fuente.
 */
export function checkColumns(
  columns: readonly StoreColumn[],
  reserved: (name: string) => boolean = () => false,
): void {
  if (!Array.isArray(columns) || columns.length === 0) {
    throw invalid("invalid_columns", { problem: "empty" });
  }
  if (columns.length > MATERIALIZATION_MAX_COLUMNS) {
    throw invalid("invalid_columns", { problem: "too_many", max: MATERIALIZATION_MAX_COLUMNS });
  }
  const seen = new Set<string>();
  columns.forEach((column, index) => {
    const problem =
      nameProblem(column.name) ??
      (reserved(column.name) ? "reserved" : null) ??
      (seen.has(column.name) ? "duplicate" : null);
    if (problem !== null) throw invalid("invalid_columns", { problem, column: index });
    if (!isCommonType(column.type)) {
      throw invalid("invalid_columns", { problem: "unknown_type", column: index });
    }
    seen.add(column.name);
  });
}
