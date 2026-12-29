/**
 * The naming rules of the store, which hold for any implementation. Each one may add its own (the
 * Postgres one reserves some names).
 *
 * A table or column name is typed by the person in the query, so it is stored as is, with capitals
 * and spaces, and the store always quotes it. What is not accepted:
 * - empty, or more than 63 bytes in UTF-8: longer, the database would trim it without warning and
 *   two different names would end up being the same;
 * - with control characters or line separators: they are not seen, and cannot be written in a
 *   one-line query;
 * - two columns with the same name in a table.
 */
import { isCommonType } from "@mixto/connectors";
import { AppError, MATERIALIZATION_MAX_COLUMNS, MATERIALIZATION_NAME_MAX_BYTES } from "@mixto/core";
import type { StoreColumn } from "./types";

/** Why a name is no good. It goes in the error's `details.problem`. */
export type NameProblem = "empty" | "too_long" | "control_character" | "reserved" | "duplicate";

// Control characters (both blocks), line and paragraph separators, and lone half characters (which
// cannot be stored as text without changing them).
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/** The problem of a name, or `null` if it is good. */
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

/** Checks the name of a table. `reserved` says which names the implementation does not accept. */
export function checkTableName(
  name: string,
  reserved: (name: string) => boolean = () => false,
): void {
  const problem = nameProblem(name) ?? (reserved(name) ? "reserved" : null);
  if (problem !== null) throw invalid("invalid_table_name", { problem });
}

/**
 * Checks the columns of a table: at least one, at most the cap, each name valid and not repeated,
 * and each type one of the ten common ones. The error says which one failed by its position, never
 * by its name: the name comes from the source.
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
