/**
 * What fails in the Postgres store, taken to the seven error classes of a source
 * (`@mixto/connectors`). For the engine, the store is one more source: a badly written query comes
 * out as `syntax`, reading what is not of the workspace as `permission`, and so on.
 *
 * The fixed message is ours and repeats nothing of what was sent. The database's original goes
 * apart (`sourceMessage`), and only whoever can edit the query sees it. The same code table as the
 * Postgres connector (ADR 0026).
 */
import { isSourceError, SourceError, type SourceErrorClass } from "@mixto/connectors";
import { isAppError } from "@mixto/core";

/** The five-character code (SQLSTATE) of an error the server answered. */
export function sqlStateOf(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const code: unknown = Reflect.get(error, "code");
  const severity: unknown = Reflect.get(error, "severity");
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && typeof severity === "string"
    ? code
    : undefined;
}

interface Classified {
  readonly errorClass: SourceErrorClass;
  readonly message: string;
}

function byStateCode(code: string): Classified {
  if (code === "28P01" || code === "28000") {
    return { errorClass: "authentication", message: "The store rejected the credential" };
  }
  if (code === "42501") {
    return { errorClass: "permission", message: "The query is not allowed to read that" };
  }
  // 25006: writing in a read-only transaction. 25001: changing its mode.
  if (code === "25006" || code === "25001") {
    return { errorClass: "permission", message: "The store is read-only for queries" };
  }
  if (code === "57014") return { errorClass: "timeout", message: "The query took too long" };
  if (code === "55P03") return { errorClass: "timeout", message: "The table was busy" };
  if (code === "40001" || code === "40P01") {
    return { errorClass: "unavailable", message: "The store could not finish the query" };
  }
  if (code.startsWith("53") || code.startsWith("54")) {
    return { errorClass: "limit_exceeded", message: "The store ran out of a resource" };
  }
  if (code.startsWith("08") || code.startsWith("57P") || code.startsWith("58")) {
    return { errorClass: "unavailable", message: "The store is not available" };
  }
  if (/^(42|22|2F|0A|44|26|34|3F)/.test(code)) {
    return { errorClass: "syntax", message: "The store could not run the query" };
  }
  return { errorClass: "unavailable", message: "The store failed" };
}

/**
 * The mark of an error because the query names a table (42P01) or a schema (3F000) that the
 * connection does not have. Each file connection has its own tables (ADR 0064): a query that names
 * another connection's table falls here, and the screen can say why. The mark goes apart because
 * the source error has its fixed shape (seven classes, without a reason of its own); the same one
 * in each copy of this module, like that of `SourceError`.
 */
const MISSING_TABLE = Symbol.for("mixto.platform.storeMissingTable");

/**
 * Whether the error is the store's because the query names a table that the connection does not
 * have.
 */
export function isStoreMissingTable(error: unknown): boolean {
  return error !== null && typeof error === "object" && Reflect.get(error, MISSING_TABLE) === true;
}

/**
 * Turns any failure into a source error. What is already an app error (a name that is no good, a
 * row without its shape) passes as is. The server error is not kept as the cause: it brings fields
 * with data (the detail of a row) that no one should drag through the log.
 */
export function toStoreError(error: unknown): Error {
  if (isSourceError(error) && error instanceof SourceError) return error;
  if (isAppError(error)) return error;
  const text = error instanceof Error ? error.message : "The store failed";
  const state = sqlStateOf(error);
  const { errorClass, message } =
    state !== undefined
      ? byStateCode(state)
      : { errorClass: "unavailable" as const, message: "The store is not available" };
  const converted = new SourceError(errorClass, message, { sourceMessage: text });
  if (state === "42P01" || state === "3F000") {
    Object.defineProperty(converted, MISSING_TABLE, { value: true });
  }
  return converted;
}

/** The connection to the store was lost. */
export function lostConnection(): SourceError {
  return new SourceError("unavailable", "The connection to the store was lost");
}
