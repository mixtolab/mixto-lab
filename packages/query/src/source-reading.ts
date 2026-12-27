/**
 * Lo que comparten las dos maneras de leer una fuente: la que junta un resultado con sus límites
 * (`executeQuery`) y la que lo pasa por lotes a quien lo guarda (`streamQuery`, ADR 0269).
 * Comprobar lo que va y lo que vuelve, y no esperar a un conector que no responde. No sale del
 * paquete.
 */
import {
  type CommonType,
  isCommonType,
  isCommonValue,
  PARAM_TYPES,
  type QueryParam,
  type Row,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";

export function invalidResult(problem: string): AppError {
  return new AppError("internal", `The connector returned a result that is not valid: ${problem}`, {
    details: { reason: "invalid_result" },
  });
}

/** Espera la promesa hasta que la señal se active; después la deja correr sola. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Cada valor que va a la fuente se comprueba antes de mandarlo, aunque venga del analizador. */
export function assertParams(params: readonly QueryParam[]): void {
  for (const param of params) {
    const known = (PARAM_TYPES as readonly string[]).includes(param.type);
    if (!known || !isCommonValue(param.type, param.value)) {
      throw new AppError("internal", "A value of the query does not have its common form", {
        details: { reason: "invalid_parameter_value" },
      });
    }
  }
}

export function checkColumns(columns: unknown): CommonType[] {
  if (!Array.isArray(columns)) throw invalidResult("columns");
  return columns.map((column: unknown) => {
    if (column === null || typeof column !== "object") throw invalidResult("columns");
    const { name, type } = column as { name?: unknown; type?: unknown };
    if (typeof name !== "string" || !isCommonType(type)) throw invalidResult("columns");
    return type;
  });
}

export function checkRow(row: unknown, types: readonly CommonType[]): Row {
  if (!Array.isArray(row) || row.length !== types.length) throw invalidResult("row length");
  types.forEach((type, index) => {
    if (!isCommonValue(type, row[index])) throw invalidResult(`value of type ${type}`);
  });
  return row;
}

export const reported = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
