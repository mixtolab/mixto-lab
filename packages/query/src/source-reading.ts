/**
 * What the two ways of reading a source share: the one that gathers a result with its limits
 * (`executeQuery`) and the one that passes it in batches to whoever saves it (`streamQuery`, ADR
 * 0269). Checking what goes and what comes back, and not waiting for a connector that does not
 * answer. It does not leave the package.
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

/** Waits for the promise until the signal is activated; afterwards it lets it run alone. */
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

/**
 * Each value that goes to the source is checked before sending it, even if it comes from the
 * parser.
 */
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
