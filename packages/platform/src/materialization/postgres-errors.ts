/**
 * Lo que falla en el almacén de Postgres, llevado a las siete clases de error de una fuente
 * (`@mixto/connectors`). Para el motor, el almacén es una fuente más: una consulta mal escrita
 * sale como `syntax`, leer lo que no es del espacio como `permission`, y así.
 *
 * El mensaje fijo es nuestro y no repite nada de lo que se mandó. El original de la base va
 * aparte (`sourceMessage`), y solo lo ve quien puede editar la consulta. La misma tabla de
 * códigos que el conector de Postgres (ADR 0026).
 */
import { isSourceError, SourceError, type SourceErrorClass } from "@mixto/connectors";
import { isAppError } from "@mixto/core";

/** El código de cinco caracteres (SQLSTATE) de un error que contestó el servidor. */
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
  // 25006: escribir en una transacción de solo lectura. 25001: cambiarle el modo.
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
 * La marca de un error porque la consulta nombra una tabla (42P01) o un esquema (3F000) que la
 * conexión no tiene. Cada conexión de archivos tiene sus propias tablas (ADR 0064): una consulta
 * que nombra la tabla de otra conexión cae aquí, y la pantalla puede decir por qué. La marca va
 * aparte porque el error de la fuente tiene su forma fija (siete clases, sin motivo propio); la
 * misma en cada copia de este módulo, como la de `SourceError`.
 */
const MISSING_TABLE = Symbol.for("mixto.platform.storeMissingTable");

/** Si el error es del almacén porque la consulta nombra una tabla que la conexión no tiene. */
export function isStoreMissingTable(error: unknown): boolean {
  return error !== null && typeof error === "object" && Reflect.get(error, MISSING_TABLE) === true;
}

/**
 * Convierte cualquier falla en un error de la fuente. Lo que ya es un error de la app (un nombre
 * que no sirve, una fila sin su forma) pasa tal cual. No se guarda el error del servidor como
 * causa: trae campos con datos (el detalle de una fila) que nadie debe arrastrar por el registro.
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

/** La conexión con el almacén se perdió. */
export function lostConnection(): SourceError {
  return new SourceError("unavailable", "The connection to the store was lost");
}
